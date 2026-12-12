// B2 bench (build-plan "K2 and K3", complexity §2). Three modes, run in this order:
//   npx tsx scripts/bench.ts --probe    K1b on seed/probe-wallets.json → bench/k1b-<date>.json + bench/k1b-rows-<date>.jsonl
//   npx tsx scripts/bench.ts --freeze   K1b verdicts + band → lib/frozen-config.json, hash → bench/PREDICTION.md
//   npx tsx scripts/bench.ts --reproduce --limit 20   the K2 procedure on N positions → bench/reproduce-<UTC>.json (never summary.json)
//   npx tsx scripts/bench.ts --k2       K2 on seed/holdout-wallets.json with the frozen config (refuses on a hash
//                                       mismatch) → bench/positions-<date>.jsonl + bench/summary.json
// Every row: the model (CoinGecko pool depth, spot-anchored, one pool) vs a same-size Jupiter route quote into the
// same exit asset; e = (model − route)/route, proceeds before the network fee. The route never feeds the model.
import "./env";
import { execSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { deepenScan, scanWallet } from "../lib/scan";
import { getKeyUsage, meterSnapshot } from "../lib/cg";
import { appraise, eligiblePools, networkFeeUsd, orient, outTokens } from "../lib/exit-model";
import { deriveBandConfig, headlineBand, quantile, type BandConfig } from "../lib/band";
import { NATIVE_SOL, WSOL_MINT, isExitAsset } from "../lib/mints";
import * as M from "../lib/exit-model";
import type { Appraisal, ClassVerdicts, DexClass, Position } from "../lib/types";
import { FROZEN_CONFIG, HASHED_SOURCES, configHash, predictedHash } from "./config-hash";

const JUP = process.env.JUPITER_BASE_URL ?? "https://lite-api.jup.ag/swap/v1";
const JUP_QUERY = "slippageBps=300 (default routing: multi-hop, all DEXes, no platform fee)";
const CLASSES: DexClass[] = ["cpmm", "clmm", "bin", "curve", "unknown"];
const ALL_VALID: ClassVerdicts = { cpmm: "valid", clmm: "valid", bin: "valid", curve: "valid", unknown: "valid" };
const SIZES = [1, 0.25] as const;

// Pre-registered (docs/MODEL.md "Pre-registered: the per-class test"; build-plan K1b / K2). Not tuned after a run.
const K1B = { minRows: 15, maxMedianAbs: 0.25, maxMedianSigned: 0.1, perClassPerWallet: 15, claimFloorUsd: 1 };
const K2 = { target: 200, passShare: 0.8, agreeWithin: 0.1, claimFloorUsd: 5, perWalletCap: 40, thinShare: 0.02, thinMax: 50, thinMin: 30 };

const date = new Date().toISOString().slice(0, 10);
const tagAt = process.argv.indexOf("--tag");
const TAG = tagAt > 0 ? `-${process.argv[tagAt + 1]}` : "";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const median = (xs: number[]) => quantile(xs, 0.5);
const r4 = (x: number | null | undefined) => (x === null || x === undefined || !Number.isFinite(x) ? null : Math.round(x * 1e4) / 1e4);
const commit = () => {
  try {
    return execSync("git rev-parse --short HEAD").toString().trim();
  } catch {
    return null;
  }
};

// ---------- Jupiter quotes: ≤ ~7/s (K0: 100 per 10 s window), 6 in flight, retry 429/5xx twice ----------
let nextSlot = 0;
async function slot() {
  const now = Date.now();
  const at = Math.max(now, nextSlot);
  nextSlot = at + 140;
  if (at > now) await sleep(at - now);
}
type RouteStatus = "ok" | "no-route" | "unavailable";
interface Route {
  status: RouteStatus;
  outRaw: string | null;
  pools: string[];
  hops: number;
  at: string;
  ms: number;
  http: number;
  error: string | null;
}
let jupCalls = 0;
async function routeQuote(inputMint: string, outputMint: string, amount: string): Promise<Route> {
  for (let attempt = 0; ; attempt++) {
    await slot();
    jupCalls++;
    const t0 = Date.now();
    let http = 0;
    let body: any = {};
    try {
      const res = await fetch(`${JUP}/quote?inputMint=${inputMint}&outputMint=${outputMint}&amount=${amount}&slippageBps=300`, { signal: AbortSignal.timeout(15_000) });
      http = res.status;
      body = await res.json().catch(() => ({}));
    } catch (e) {
      body = { error: String(e).slice(0, 120) };
    }
    const at = new Date().toISOString();
    const ms = Date.now() - t0;
    if (http === 200 && body.outAmount) {
      const pools = (body.routePlan ?? []).map((h: any) => h.swapInfo?.ammKey).filter(Boolean);
      return { status: "ok", outRaw: String(body.outAmount), pools, hops: pools.length, at, ms, http, error: null };
    }
    const err = String(body.errorCode ?? body.error ?? "").slice(0, 120);
    const noRoute = http === 400 && /COULD_NOT_FIND_ANY_ROUTE|NO_ROUTES_FOUND|TOKEN_NOT_TRADABLE|ROUTE_PLAN_DOES_NOT_CONSUME_ALL_THE_AMOUNT|not tradable|No routes found/i.test(err + JSON.stringify(body).slice(0, 300));
    if (noRoute) return { status: "no-route", outRaw: null, pools: [], hops: 0, at, ms, http, error: err };
    if (attempt < 2 && (http === 429 || http >= 500 || http === 0)) {
      await sleep(2000 * (attempt + 1));
      continue;
    }
    return { status: "unavailable", outRaw: null, pools: [], hops: 0, at, ms, http, error: err || `http ${http}` };
  }
}
async function pool<T, R>(items: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) {
        const k = i++;
        out[k] = await fn(items[k]);
      }
    }),
  );
  return out;
}

// ---------- one row ----------
export interface Row {
  mode: "k1b" | "k2";
  wallet: string;
  mint: string;
  symbol: string;
  size: number;
  dex: string;
  dexClass: DexClass;
  pumpswap: boolean;
  pool: string;
  poolReserveUsd: number | null;
  claimShareOfReserve: number | null;
  feePct: number | null;
  feeSource: string | null;
  claimUsd: number;
  modelUsd: number;
  netUsd: number;
  haircut: number | null;
  bucket: string | null;
  eligible: boolean;
  excludedReason: string | null;
  stale: boolean | null;
  anchorRatio: number | null;
  outputMint: string;
  outputLabel: string;
  outPriceUsd: number;
  inRaw: string;
  modelOut: number;
  routeStatus: RouteStatus;
  routeOut: number | null;
  routeUsd: number | null;
  routeUsedModelPool: boolean | null;
  routeHops: number;
  routeError: string | null;
  e: number | null;
  naiveOut: number;
  eNaive: number | null;
  secondPoolUsd: number | null;
  scanFetchedAt: string;
  quoteAt: string;
  lagSec: number;
}

function solPrice(positions: Position[]): number {
  for (const p of positions) if ((p.mint === NATIVE_SOL || p.mint === WSOL_MINT) && p.priceUsd) return p.priceUsd;
  for (const p of positions)
    for (const pl of p.pools) {
      if (pl.quoteMint === WSOL_MINT && pl.quotePriceUsd) return pl.quotePriceUsd;
      if (pl.baseMint === WSOL_MINT && pl.basePriceUsd) return pl.basePriceUsd;
    }
  return 0;
}

interface Pick {
  pos: Position;
  a: Appraisal; // at 100%
  a25: Appraisal;
  outPriceUsd: number;
  naiveFull: number; // naive baseline in output-token units at 100%: claim·(1−f)/outPrice
  secondPoolUsd: number | null;
}

function pick(pos: Position, verdicts: ClassVerdicts, fee: number): Pick | null {
  if (isExitAsset(pos.mint) || pos.priceUsd === null) return null;
  const a = appraise(pos, { fraction: 1, verdicts, networkFeeUsd: fee });
  if (a.outAmountFull === null || !a.pool || !a.outputMint || !a.dexClass) return null;
  const o = orient(a.pool, pos.mint);
  if (!o.ok) return null;
  const a25 = appraise(pos, { fraction: 0.25, verdicts, networkFeeUsd: fee });
  const second = eligiblePools(pos)[1];
  let secondPoolUsd: number | null = null;
  if (second) {
    const o2 = orient(second.pool, pos.mint);
    if (o2.ok) secondPoolUsd = outTokens(pos.balance, o2.side) * o2.side.outPriceUsd;
  }
  const f = o.side.f;
  return { pos, a, a25, outPriceUsd: o.side.outPriceUsd, naiveFull: (a.claimUsd * (1 - f)) / o.side.outPriceUsd, secondPoolUsd };
}

async function quotePick(mode: Row["mode"], wallet: string, p: Pick, size: number, scanAt: string): Promise<Row | null> {
  const a = size === 1 ? p.a : p.a25;
  const inRaw = size === 1 ? p.pos.balanceRaw : (BigInt(p.pos.balanceRaw) / 4n).toString();
  if (inRaw === "0" || a.outAmount === null) return null;
  const q = await routeQuote(p.pos.mint, p.a.outputMint!, inRaw);
  const dec = p.a.outputLabel === "SOL" ? 9 : 6;
  const routeOut = q.outRaw === null ? null : Number(q.outRaw) / 10 ** dec;
  const modelOut = a.outAmount;
  const naiveOut = p.naiveFull * size;
  return {
    mode,
    wallet,
    mint: p.pos.mint,
    symbol: p.pos.symbol,
    size,
    dex: p.a.pool!.dex,
    dexClass: p.a.dexClass!,
    pumpswap: p.a.pool!.dex === "pumpswap",
    pool: p.a.pool!.address,
    poolReserveUsd: p.a.pool!.reserveUsd,
    claimShareOfReserve: p.a.pool!.reserveUsd ? r4(p.a.claimUsd / p.a.pool!.reserveUsd) : null,
    feePct: p.a.pool!.feePct,
    feeSource: p.a.pool!.feeSource,
    claimUsd: +a.claimUsd.toFixed(4),
    modelUsd: +a.usd.toFixed(4),
    netUsd: +a.netUsd.toFixed(4),
    haircut: r4(a.haircut),
    bucket: a.bucket,
    eligible: a.eligible,
    excludedReason: a.excludedReason ?? null,
    stale: a.stale,
    anchorRatio: r4(a.anchorRatio),
    outputMint: p.a.outputMint!,
    outputLabel: p.a.outputLabel!,
    outPriceUsd: p.outPriceUsd,
    inRaw,
    modelOut,
    routeStatus: q.status,
    routeOut,
    routeUsd: routeOut === null ? null : routeOut * p.outPriceUsd,
    routeUsedModelPool: q.status === "ok" ? q.pools.includes(p.a.pool!.address) : null,
    routeHops: q.hops,
    routeError: q.error,
    e: routeOut && routeOut > 0 ? r4(modelOut / routeOut - 1) : null,
    naiveOut,
    eNaive: routeOut && routeOut > 0 ? r4(naiveOut / routeOut - 1) : null,
    secondPoolUsd: size === 1 && p.secondPoolUsd !== null ? +p.secondPoolUsd.toFixed(4) : null,
    scanFetchedAt: scanAt,
    quoteAt: q.at,
    lagSec: Math.round((Date.parse(q.at) - Date.parse(scanAt)) / 1000),
  };
}

async function scan(address: string) {
  const s0 = await scanWallet(address, { fresh: true });
  const s = await deepenScan(s0);
  return s;
}

const stats = (es: number[]) => ({
  n: es.length,
  medianAbs: r4(median(es.map(Math.abs))),
  p90Abs: r4(quantile(es.map(Math.abs), 0.9)),
  medianSigned: r4(median(es)),
  p05: r4(quantile(es, 0.05)),
  p10: r4(quantile(es, 0.1)),
  p25: r4(quantile(es, 0.25)),
  p75: r4(quantile(es, 0.75)),
  p90: r4(quantile(es, 0.9)),
  p95: r4(quantile(es, 0.95)),
  within10: es.length ? r4(es.filter((e) => Math.abs(e) <= 0.1).length / es.length) : null,
});
const routedEs = (rows: Row[]) => rows.filter((r) => r.routeStatus === "ok" && r.e !== null).map((r) => r.e!);

// ---------- K1b ----------
async function probe() {
  const wallets = (JSON.parse(readFileSync("seed/probe-wallets.json", "utf8")).wallets as { address: string }[]).map((w) => w.address).sort();
  const usageBefore = await getKeyUsage().catch(() => null);
  const mark = meterSnapshot().calls;
  const rowsFile = `bench/k1b-rows-${date}${TAG}.jsonl`;
  writeFileSync(rowsFile, "");
  const rows: Row[] = [];
  const perWallet: { wallet: string; positions: number; picked: number; calls: number; error?: string }[] = [];
  for (const w of wallets) {
    const c0 = meterSnapshot().calls;
    try {
      const s = await scan(w);
      const fee = networkFeeUsd(solPrice(s.positions));
      const picks = s.positions.map((p) => pick(p, ALL_VALID, fee)).filter((x): x is Pick => !!x && x.a.claimUsd >= K1B.claimFloorUsd);
      // up to 15 largest positions per class per wallet, so no single wallet fills a class
      const chosen: Pick[] = [];
      for (const c of CLASSES) chosen.push(...picks.filter((p) => p.a.dexClass === c).sort((x, y) => y.a.claimUsd - x.a.claimUsd).slice(0, K1B.perClassPerWallet));
      chosen.sort((x, y) => (x.pos.mint < y.pos.mint ? -1 : 1));
      const jobs = chosen.flatMap((p) => SIZES.map((size) => ({ p, size })));
      const got = (await pool(jobs, 6, (j) => quotePick("k1b", w, j.p, j.size, s.fetchedAt))).filter((r): r is Row => !!r);
      for (const r of got) appendFileSync(rowsFile, JSON.stringify(r) + "\n");
      rows.push(...got);
      perWallet.push({ wallet: w, positions: s.positions.length, picked: chosen.length, calls: meterSnapshot().calls - c0 });
      console.log(`probe ${w.slice(0, 6)}… positions ${s.positions.length} picked ${chosen.length} rows ${got.length} (routed ${got.filter((r) => r.routeStatus === "ok").length})`);
    } catch (e) {
      perWallet.push({ wallet: w, positions: 0, picked: 0, calls: meterSnapshot().calls - c0, error: String(e).slice(0, 160) });
      console.log(`probe ${w.slice(0, 6)}… ERROR ${String(e).slice(0, 120)}`);
    }
  }
  const verdicts = {} as Record<DexClass, "valid" | "model-invalid">;
  const classes: Record<string, unknown> = {};
  for (const c of CLASSES) {
    const bySize: Record<string, unknown> = {};
    let ok = true;
    for (const size of SIZES) {
      const rs = rows.filter((r) => r.dexClass === c && r.size === size);
      const es = routedEs(rs);
      const st = stats(es);
      const pass = es.length >= K1B.minRows && st.medianAbs! <= K1B.maxMedianAbs && st.medianSigned! <= K1B.maxMedianSigned;
      if (!pass) ok = false;
      bySize[String(size * 100)] = {
        ...st,
        sampled: rs.length,
        noRoute: rs.filter((r) => r.routeStatus === "no-route").length,
        unavailable: rs.filter((r) => r.routeStatus === "unavailable").length,
        pass,
        reason: es.length < K1B.minRows ? `only ${es.length} routed (< ${K1B.minRows})` : pass ? "bar met" : "bar missed",
      };
    }
    verdicts[c] = ok ? "valid" : "model-invalid";
    classes[c] = { verdict: verdicts[c], sizes: bySize };
  }
  const strata = (f: (r: Row) => boolean) => Object.fromEntries(SIZES.map((s) => [String(s * 100), stats(routedEs(rows.filter((r) => r.size === s && f(r))))]));
  const out = {
    date,
    ranAt: new Date().toISOString(),
    commit: commit(),
    bar: `per class, at EACH size (100% and 25%): ≥ ${K1B.minRows} routed positions, median |e| ≤ ${K1B.maxMedianAbs * 100}% and signed median e ≤ +${K1B.maxMedianSigned * 100}% → valid; otherwise model-invalid (docs/MODEL.md, pre-registered)`,
    frame: `probe wallets (seed/probe-wallets.json, ${wallets.length}), every non-exit position with a model output and CoinGecko claim ≥ $${K1B.claimFloorUsd}, up to ${K1B.perClassPerWallet} largest per class per wallet; model on the product's scan (step 1 + step 2 deeper pools), all classes computed; route = Jupiter quote, ${JUP_QUERY}`,
    verdicts,
    classes,
    strata: {
      pumpswapInCpmm: strata((r) => r.dexClass === "cpmm" && r.pumpswap),
      cpmmWithoutPumpswap: strata((r) => r.dexClass === "cpmm" && !r.pumpswap),
      routeOtherPool: strata((r) => r.routeUsedModelPool === false),
      routeUsedModelPool: strata((r) => r.routeUsedModelPool === true),
      stale: strata((r) => r.stale === true),
      haircutOver5: strata((r) => (r.haircut ?? 0) > 0.05),
      feeDexDefault: strata((r) => r.feeSource === "dex-default"),
    },
    naiveBaseline: Object.fromEntries(SIZES.map((s) => [String(s * 100), stats(rows.filter((r) => r.size === s && r.eNaive !== null && r.routeStatus === "ok").map((r) => r.eNaive!))])),
    totals: { rows: rows.length, routed: rows.filter((r) => r.routeStatus === "ok").length, noRoute: rows.filter((r) => r.routeStatus === "no-route").length, unavailable: rows.filter((r) => r.routeStatus === "unavailable").length, jupiterCalls: jupCalls, maxLagSec: Math.max(0, ...rows.map((r) => r.lagSec)) },
    coingecko: { calls: meterSnapshot().calls - mark, keyUsage: { before: usageBefore, after: await getKeyUsage().catch(() => null) } },
    perWallet,
    rowsFile,
  };
  writeFileSync(`bench/k1b-${date}${TAG}.json`, JSON.stringify(out, null, 1) + "\n");
  console.log("verdicts", verdicts);
  console.log(`wrote bench/k1b-${date}${TAG}.json + ${rowsFile}`);
}

// ---------- freeze ----------
function freeze(k1bFile: string) {
  if (existsSync(FROZEN_CONFIG) && predictedHash()) throw new Error(`${FROZEN_CONFIG} is already frozen (bench/PREDICTION.md has a hash) — a change is a new dated run, never an edit`);
  const k1b = JSON.parse(readFileSync(k1bFile, "utf8"));
  const verdicts: ClassVerdicts = k1b.verdicts;
  const rows: Row[] = readFileSync(k1b.rowsFile, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const bandRows = rows.filter((r) => r.routeStatus === "ok" && r.e !== null && verdicts[r.dexClass] === "valid").map((r) => ({ dexClass: r.dexClass, size: r.size, e: r.e! }));
  const band = deriveBandConfig(bandRows, k1b.date);
  const cfg = {
    frozenAt: new Date().toISOString(),
    source: k1bFile,
    verdicts,
    band,
    bandRows: "routed K1b rows of valid classes only (a model-invalid class never reaches the stamp)",
    thresholds: { SELLABLE_MAX_HAIRCUT: M.SELLABLE_MAX_HAIRCUT, THIN_MAX_HAIRCUT: M.THIN_MAX_HAIRCUT, DUST_USD: M.DUST_USD, ROUTE_DISAGREE: M.ROUTE_DISAGREE, STALE_SECONDS: M.STALE_SECONDS },
    k1bBar: k1b.bar,
    k2: K2,
  };
  writeFileSync(FROZEN_CONFIG, JSON.stringify(cfg, null, 1) + "\n");
  const hash = configHash();
  // the in-sample expectation, written before K2 so the K2 number can be read against it
  const in100 = rows.filter((r) => r.size === 1 && r.routeStatus === "ok" && r.e !== null && verdicts[r.dexClass] === "valid" && r.eligible && r.claimUsd >= K2.claimFloorUsd);
  const share = in100.length ? in100.filter((r) => Math.abs(r.e!) <= K2.agreeWithin).length / in100.length : null;
  const sellThin = in100.filter((r) => r.bucket === "sellable" || r.bucket === "thin").map((r) => r.e!);
  const md = `# PREDICTION — frozen before the K2 run

config-hash: ${hash}

- Frozen at: ${cfg.frozenAt} (commit before the freeze: ${commit()})
- Hash covers: \`${FROZEN_CONFIG}\` (K1b verdicts, band quantiles, thresholds, K2 frame) + ${HASHED_SOURCES.map((s) => "`" + s + "`").join(", ")}
  (formula, eligibility rule, bucket thresholds, DEX class table, band function). \`scripts/config-hash.ts\` recomputes it;
  \`scripts/bench.ts --k2\` refuses to run on any other hash. A change after this line is a new, dated run; this one stays published.
- K1b source: \`${k1bFile}\` — verdicts: ${CLASSES.map((c) => `${c} **${verdicts[c]}**`).join(", ")}

## The test (build-plan "K2 and K3", verbatim reading)

Holdout wallets (\`seed/holdout-wallets.json\`), sorted by address; per wallet the ${K2.perWalletCap} largest stamp-eligible positions
(eligible pool quoted in SOL/USDC/USDT, a \`valid\` class, CoinGecko claim ≥ $${K2.claimFloorUsd}), in mint order. The first ${K2.target} with a
route are the sample. Agree = |model − route| / route ≤ ${K2.agreeWithin * 100}%, proceeds before the network fee, full balance.
**Pass = ≥ ${K2.passShare * 100}% of ${K2.target} agree (≥ ${K2.target * K2.passShare}).** Fewer than ${K2.target} routed positions after ${15} wallets is not a pass.
Reported, not gated: the unconditional rate (no route = miss), per-class rates, the 25% size, the naive baseline
\`claim · (1 − f)\` overall and on the h > 5% and stale strata, the thin-stratum supplement, wallet-level band coverage, the split upper bound.

## Pre-registered invariant

P95 over-prediction ≤ 25% on Sellable + Thin routed rows (P95 of signed e ≤ +0.25) at 100%.

## What we expect (in-sample, from K1b's probe rows — not a promise)

- K1b probe rows meeting the K2 frame at 100%: n = ${in100.length}; share within 10% = ${share === null ? "n/a" : (share * 100).toFixed(1) + "%"}.
- P95 of signed e on their Sellable + Thin rows: ${sellThin.length ? (quantile(sellThin, 0.95)! * 100).toFixed(1) + "%" : "n/a"} (n = ${sellThin.length}).
- Holdout wallets are out of sample, so K2 may come out lower. Whatever it shows is published.
`;
  writeFileSync("bench/PREDICTION.md", md);
  console.log(`frozen ${FROZEN_CONFIG}; config-hash ${hash}`);
}

// ---------- K2 ----------
async function k2() {
  const frozen = JSON.parse(readFileSync(FROZEN_CONFIG, "utf8"));
  const hash = configHash();
  const want = predictedHash();
  if (!want || want !== hash) throw new Error(`config hash ${hash} does not match bench/PREDICTION.md (${want}) — refusing to run K2`);
  console.log(`K2 with config-hash ${hash}`);
  const verdicts: ClassVerdicts = frozen.verdicts;
  const band: BandConfig = frozen.band;
  const wallets = (JSON.parse(readFileSync("seed/holdout-wallets.json", "utf8")).wallets as { address: string }[]).map((w) => w.address).sort();
  const usageBefore = await getKeyUsage().catch(() => null);
  const mark = meterSnapshot().calls;
  const rowsFile = `bench/positions-${date}.jsonl`;
  writeFileSync(rowsFile, "");
  const all: (Row & { order: number; inK2Frame: boolean; thinCandidate: boolean })[] = [];
  const perWallet: { wallet: string; positions: number; qualifying: number; quoted: number; calls: number; scanSec: number; error?: string }[] = [];
  let order = 0;
  for (const w of wallets) {
    const c0 = meterSnapshot().calls;
    const t0 = Date.now();
    try {
      const s = await scan(w);
      const scanSec = Math.round((Date.now() - t0) / 1000);
      const fee = networkFeeUsd(solPrice(s.positions));
      const quals = s.positions
        .map((p) => pick(p, verdicts, fee))
        .filter((x): x is Pick => !!x && x.a.eligible && !x.a.exitAsset && x.a.classVerdict === "valid" && x.a.claimUsd >= K2.claimFloorUsd);
      const top = new Set(quals.sort((x, y) => y.a.claimUsd - x.a.claimUsd).slice(0, K2.perWalletCap).map((p) => p.pos.mint));
      const thin = (p: Pick) => !!p.a.pool!.reserveUsd && p.a.claimUsd >= K2.thinShare * p.a.pool!.reserveUsd;
      const chosen = quals.filter((p) => top.has(p.pos.mint) || thin(p)).sort((x, y) => (x.pos.mint < y.pos.mint ? -1 : 1));
      // 100% first (the gated size), then 25%, so the gated quotes are the freshest
      const r100 = (await pool(chosen, 6, (p) => quotePick("k2", w, p, 1, s.fetchedAt))).filter((r): r is Row => !!r);
      const r25 = (await pool(chosen, 6, (p) => quotePick("k2", w, p, 0.25, s.fetchedAt))).filter((r): r is Row => !!r);
      for (const r of [...r100, ...r25]) {
        const p = chosen.find((c) => c.pos.mint === r.mint)!;
        const row = { ...r, order: r.size === 1 ? order + r100.indexOf(r) : -1, inK2Frame: top.has(r.mint), thinCandidate: thin(p) };
        all.push(row);
        appendFileSync(rowsFile, JSON.stringify(row) + "\n");
      }
      order += r100.length;
      perWallet.push({ wallet: w, positions: s.positions.length, qualifying: quals.length, quoted: chosen.length, calls: meterSnapshot().calls - c0, scanSec });
      console.log(`k2 ${w.slice(0, 6)}… positions ${s.positions.length} qualifying ${quals.length} quoted ${chosen.length} routed@100 ${r100.filter((r) => r.routeStatus === "ok").length} scan ${scanSec}s`);
    } catch (e) {
      perWallet.push({ wallet: w, positions: 0, qualifying: 0, quoted: 0, calls: meterSnapshot().calls - c0, scanSec: Math.round((Date.now() - t0) / 1000), error: String(e).slice(0, 160) });
      console.log(`k2 ${w.slice(0, 6)}… ERROR ${String(e).slice(0, 120)}`);
    }
  }
  writeFileSync(`bench/summary.json`, JSON.stringify(summarize(all, { hash, band, verdicts, wallets, perWallet, rowsFile, usageBefore, calls: meterSnapshot().calls - mark, usageAfter: await getKeyUsage().catch(() => null) }), null, 1) + "\n");
  console.log("wrote bench/summary.json + " + rowsFile);
}

type K2Row = Row & { order: number; inK2Frame: boolean; thinCandidate: boolean };
export function summarize(all: K2Row[], ctx: any) {
  const agree = (r: Row) => r.routeStatus === "ok" && r.e !== null && Math.abs(r.e) <= K2.agreeWithin;
  const agreeNaive = (r: Row) => r.routeStatus === "ok" && r.eNaive !== null && Math.abs(r.eNaive) <= K2.agreeWithin;
  const frame100 = all.filter((r) => r.size === 1 && r.inK2Frame).sort((a, b) => a.order - b.order);
  // the first 200 routed in the fixed order; "sampled" = every frame position up to and including the 200th routed
  const sample: K2Row[] = [];
  const sampled: K2Row[] = [];
  for (const r of frame100) {
    if (sample.length >= K2.target) break;
    sampled.push(r);
    if (r.routeStatus === "ok" && r.e !== null) sample.push(r);
  }
  const n = sample.length;
  const nAgree = sample.filter(agree).length;
  const pass = n >= K2.target && nAgree >= K2.target * K2.passShare;
  const sampleKeys = new Set(sample.map((r) => r.wallet + r.mint));
  const same25 = all.filter((r) => r.size === 0.25 && sampleKeys.has(r.wallet + r.mint) && r.routeStatus === "ok" && r.e !== null);
  const rate = (rs: Row[], f: (r: Row) => boolean) => ({ n: rs.length, agree: rs.filter(f).length, share: rs.length ? r4(rs.filter(f).length / rs.length) : null });
  const noRoute = sampled.filter((r) => r.routeStatus !== "ok");
  const perClass = Object.fromEntries(CLASSES.map((c) => [c, rate(sample.filter((r) => r.dexClass === c), agree)]));
  const quantiles: Record<string, unknown> = {};
  for (const c of CLASSES) for (const s of SIZES) {
    const es = routedEs(all.filter((r) => r.inK2Frame && r.dexClass === c && r.size === s));
    if (es.length) quantiles[`${c}:${s * 100}`] = stats(es);
  }
  const h5 = sample.filter((r) => (r.haircut ?? 0) > 0.05);
  const stale = sample.filter((r) => r.stale === true);
  const sellThin = sample.filter((r) => r.bucket === "sellable" || r.bucket === "thin").map((r) => r.e!);
  const p95Over = quantile(sellThin, 0.95);
  // thin supplement: thin-candidate positions NOT in the 200, fixed order, up to 50
  const thinRows = all.filter((r) => r.size === 1 && r.thinCandidate && !sampleKeys.has(r.wallet + r.mint)).sort((a, b) => (a.wallet < b.wallet ? -1 : a.wallet > b.wallet ? 1 : a.mint < b.mint ? -1 : 1)).slice(0, K2.thinMax);
  const thinRouted = thinRows.filter((r) => r.routeStatus === "ok" && r.e !== null);
  // wallet-level band coverage (out of sample: band frozen from K1b) and the split upper bound, per holdout wallet,
  // over that wallet's routed K2-frame positions at 100%
  const wallets = [...new Set(all.map((r) => r.wallet))].sort();
  const perWallet = wallets.map((w) => {
    const rs = all.filter((r) => r.wallet === w && r.size === 1 && r.inK2Frame && r.routeStatus === "ok" && r.e !== null);
    const apps = rs.map((r) => ({ eligible: true, exitAsset: false, dexClass: r.dexClass, netUsd: r.netUsd, fraction: 1 }) as unknown as Appraisal);
    const b = rs.length ? headlineBand(apps, ctx.band, rs.reduce((s, r) => s + r.claimUsd, 0)) : null;
    const fee = rs.length ? rs[0].modelUsd - rs[0].netUsd : 0;
    const truth = rs.reduce((s, r) => s + Math.max(0, r.routeUsd! - (r.modelUsd - r.netUsd)), 0);
    const modelNet = rs.reduce((s, r) => s + r.netUsd, 0);
    const split = rs.reduce((s, r) => s + (r.secondPoolUsd ?? 0), 0);
    return {
      wallet: w,
      positions: rs.length,
      modelNetUsd: +modelNet.toFixed(2),
      routeNetUsd: +truth.toFixed(2),
      band: b ? { lo: +b.lo.toFixed(2), hi: +b.hi.toFixed(2) } : null,
      covered: b ? truth >= b.lo - 1e-9 && truth <= b.hi + 1e-9 : null,
      halfWidthUsd: b ? +((b.hi - b.lo) / 2).toFixed(2) : null,
      splitUpperBoundUsd: +split.toFixed(2),
      networkFeeUsd: +fee.toFixed(4),
    };
  });
  const withBand = perWallet.filter((w) => w.covered !== null);
  const mid = (xs: number[]) => median(xs) ?? null;
  const medSplit = mid(perWallet.map((w) => w.splitUpperBoundUsd));
  const medHalf = mid(withBand.map((w) => w.halfWidthUsd!));
  const calls = ctx.perWallet.filter((w: any) => !w.error).map((w: any) => w.calls);
  return {
    date,
    ranAt: new Date().toISOString(),
    commit: commit(),
    configHash: ctx.hash,
    test: `first ${K2.target} stamp-eligible routed positions from holdout wallets (sorted by address; per wallet the ${K2.perWalletCap} largest by claim, in mint order); agree = |model − route|/route ≤ ${K2.agreeWithin * 100}% at 100%, proceeds before the network fee; pass = ≥ ${K2.passShare * 100}%`,
    killTest: { n, agree: nAgree, share: n ? r4(nAgree / n) : null, pass, verdict: pass ? "PASS" : n < K2.target ? `FAIL (n = ${n} < ${K2.target})` : "FAIL" },
    frame: { holdoutWallets: ctx.wallets.length, walletsUsedFor200: new Set(sample.map((r) => r.wallet)).size, sampledPositions: sampled.length, noRoute: noRoute.length, noRouteStatus: { "no-route": noRoute.filter((r) => r.routeStatus === "no-route").length, unavailable: noRoute.filter((r) => r.routeStatus === "unavailable").length } },
    noRouteModelSaid: { positions: noRoute.length, claimUsd: +noRoute.reduce((s, r) => s + r.claimUsd, 0).toFixed(2), modelNetUsd: +noRoute.reduce((s, r) => s + r.netUsd, 0).toFixed(2), buckets: count(noRoute.map((r) => r.bucket ?? "none")) },
    unconditional: { n: sampled.length, agree: sampled.filter(agree).length, share: sampled.length ? r4(sampled.filter(agree).length / sampled.length) : null, note: "every sampled position up to the 200th routed; no route = miss" },
    perClass,
    size25: { ...rate(same25, agree), note: "the same positions at 25% of the balance (reported, not gated)" },
    errors: { at100: stats(sample.map((r) => r.e!)), at25: stats(same25.map((r) => r.e!)) },
    signedQuantilesByClassSize: quantiles,
    baseline: {
      formula: "naive_usd = claim · (1 − f), scored against the same route quotes",
      overall: { model: rate(sample, agree), naive: rate(sample, agreeNaive) },
      haircutOver5: { model: rate(h5, agree), naive: rate(h5, agreeNaive) },
      stale: { model: rate(stale, agree), naive: rate(stale, agreeNaive) },
      modelBeatsNaiveOnH5: h5.length ? h5.filter(agree).length > h5.filter(agreeNaive).length : null,
    },
    strata: {
      routeOtherPool: rate(sample.filter((r) => r.routeUsedModelPool === false), agree),
      routeUsedModelPool: rate(sample.filter((r) => r.routeUsedModelPool === true), agree),
      pumpswap: rate(sample.filter((r) => r.pumpswap), agree),
      byBucket: Object.fromEntries(["sellable", "thin"].map((b) => [b, rate(sample.filter((r) => r.bucket === b), agree)])),
    },
    invariant: { rule: "P95 over-prediction ≤ 25% on Sellable + Thin routed rows (100%)", n: sellThin.length, p95: r4(p95Over), holds: p95Over === null ? null : p95Over <= 0.25 },
    thinSupplement: {
      rule: `claim ≥ ${K2.thinShare * 100}% of the pool's reserve_in_usd, not in the ${K2.target}, same holdout wallets, fixed order, up to ${K2.thinMax}`,
      n: thinRows.length,
      routed: thinRouted.length,
      underSampled: thinRouted.length < K2.thinMin,
      byBucket: Object.fromEntries(["sellable", "thin"].map((b) => [b, stats(thinRouted.filter((r) => r.bucket === b).map((r) => r.e!))])),
      agree: rate(thinRouted, agree),
    },
    bandCoverage: { wallets: withBand.length, covered: withBand.filter((w) => w.covered).length, share: withBand.length ? r4(withBand.filter((w) => w.covered).length / withBand.length) : null, note: "truth = Σ route proceeds − network fee per position over the wallet's routed K2-frame positions; band frozen from K1b" },
    splitUpperBound: { medianWalletUsd: medSplit, medianBandHalfWidthUsd: medHalf, exceedsHalfWidth: medSplit !== null && medHalf !== null ? medSplit > medHalf : null, note: "Σ over positions of the second eligible pool's own single-pool output at full size (complexity §2); not built" },
    perWallet,
    coingecko: { calls: ctx.calls, perScan: { median: mid(calls), max: calls.length ? Math.max(...calls) : null }, keyUsage: { before: ctx.usageBefore, after: ctx.usageAfter } },
    jupiter: { calls: jupCalls, query: JUP_QUERY, maxLagSec: Math.max(0, ...all.map((r) => r.lagSec)), lagOver60: all.filter((r) => r.size === 1 && r.inK2Frame && r.lagSec > 60).length },
    rowsFile: ctx.rowsFile,
    scanWallets: ctx.perWallet,
  };
}
const count = (xs: string[]) => xs.reduce<Record<string, number>>((m, x) => ((m[x] = (m[x] ?? 0) + 1), m), {});

// lib/k2-result.json: the few K2 numbers the product prints (band label, /proof). Generated from bench/summary.json —
// kept out of the frozen config so recording an out-of-sample result never changes the config hash.
function exportResult() {
  const s = JSON.parse(readFileSync("bench/summary.json", "utf8"));
  const out = {
    source: "bench/summary.json",
    date: s.date,
    ranAt: s.ranAt,
    configHash: s.configHash,
    killTest: s.killTest,
    unconditional: { n: s.unconditional.n, agree: s.unconditional.agree, share: s.unconditional.share },
    noRoute: s.frame.noRoute,
    walletsUsedFor200: s.frame.walletsUsedFor200,
    bandCoverage: { wallets: s.bandCoverage.wallets, share: s.bandCoverage.share },
    modelBeatsNaiveOnH5: s.baseline.modelBeatsNaiveOnH5,
    splitExceedsHalfWidth: s.splitUpperBound.exceedsHalfWidth,
  };
  writeFileSync("lib/k2-result.json", JSON.stringify(out, null, 1) + "\n");
  console.log("wrote lib/k2-result.json");
}

// ---------- reproduce (what a judge can run) ----------
// `npx tsx scripts/bench.ts --reproduce --limit 20`: the K2 procedure on the holdout wallets in the same fixed order,
// stopping after N routed positions at 100%. Refuses on a config-hash mismatch like --k2. It writes ONLY
// bench/reproduce-<UTC>.json (+ rows) and never touches bench/summary.json or the committed K2 rows. A sample of N is
// a smoke check of the same code on live data: it is NOT the K2 result (that is the 200 in bench/summary.json).
async function reproduce(limit: number) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new Error("--limit must be an integer from 1 to 200");
  const frozen = JSON.parse(readFileSync(FROZEN_CONFIG, "utf8"));
  const hash = configHash();
  const want = predictedHash();
  if (!want || want !== hash) throw new Error(`config hash ${hash} does not match bench/PREDICTION.md (${want}); refusing to run`);
  const verdicts: ClassVerdicts = frozen.verdicts;
  const wallets = (JSON.parse(readFileSync("seed/holdout-wallets.json", "utf8")).wallets as { address: string }[]).map((w) => w.address).sort();
  const stamp = new Date().toISOString().replace(/[-:]/g, "").slice(0, 15) + "Z";
  const rowsFile = `bench/reproduce-${stamp}.jsonl`;
  writeFileSync(rowsFile, "");
  const mark = meterSnapshot().calls;
  const routed: Row[] = [];
  let sampled = 0;
  let noRoute = 0;
  for (const w of wallets) {
    if (routed.length >= limit) break;
    const s = await scan(w);
    const fee = networkFeeUsd(solPrice(s.positions));
    const quals = s.positions
      .map((p) => pick(p, verdicts, fee))
      .filter((x): x is Pick => !!x && x.a.eligible && !x.a.exitAsset && x.a.classVerdict === "valid" && x.a.claimUsd >= K2.claimFloorUsd);
    const top = quals.sort((x, y) => y.a.claimUsd - x.a.claimUsd).slice(0, K2.perWalletCap).sort((x, y) => (x.pos.mint < y.pos.mint ? -1 : 1));
    for (const p of top) {
      if (routed.length >= limit) break;
      const r = await quotePick("k2", w, p, 1, s.fetchedAt);
      if (!r) continue;
      sampled++;
      appendFileSync(rowsFile, JSON.stringify(r) + "\n");
      if (r.routeStatus === "ok" && r.e !== null) routed.push(r);
      else noRoute++;
    }
    console.log(`reproduce ${w.slice(0, 6)}… routed so far ${routed.length}/${limit}`);
  }
  const es = routed.map((r) => Math.abs(r.e as number)).sort((a, b) => a - b);
  const agree = es.filter((e) => e <= K2.agreeWithin).length;
  const out = {
    what: "bench/summary.json procedure on a limited sample; NOT the K2 result",
    ranAt: new Date().toISOString(),
    configHash: hash,
    limit,
    routed: routed.length,
    noRoute,
    sampled,
    agreeWithin10: agree,
    share: routed.length ? r4(agree / routed.length) : null,
    medianAbs: es.length ? r4(es[Math.floor(es.length / 2)]) : null,
    coingeckoCalls: meterSnapshot().calls - mark,
    rowsFile,
  };
  writeFileSync(rowsFile.replace(".jsonl", ".json"), JSON.stringify(out, null, 1) + "\n");
  console.log(`\nreproduce: ${agree} of ${routed.length} routed positions within 10% of the route (${out.share === null ? "n/a" : (out.share * 100).toFixed(1) + "%"}); ${noRoute} had no route; ${out.coingeckoCalls} CoinGecko calls; config-hash ${hash.slice(0, 8)}…\nwrote ${rowsFile.replace(".jsonl", ".json")}`);
}

const mode = process.argv[2];
if (/bench\.ts$/.test(process.argv[1] ?? ""))
(mode === "--probe" ? probe() : mode === "--freeze" ? Promise.resolve(freeze(process.argv[3] && !process.argv[3].startsWith("--") ? process.argv[3] : `bench/k1b-${date}${TAG}.json`)) : mode === "--k2" ? k2().then(exportResult) : mode === "--reproduce" ? reproduce(Number(process.argv[process.argv.indexOf("--limit") + 1] ?? 20)) : mode === "--export" ? Promise.resolve(exportResult()) : Promise.reject(new Error("usage: bench.ts --probe | --freeze [k1b.json] | --k2"))).catch((e) => {
  console.error(e);
  process.exit(1);
});

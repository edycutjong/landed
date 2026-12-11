// B2 sample (specs: seed-data "The bench sample"). Wallets are chosen ONLY on CoinGecko-reported fields — never on
// model output — and split into PROBE (K1b + any tuning) and HOLDOUT (K2) lists BEFORE any model run.
//   npx tsx scripts/seed.ts            → seed/{probe,holdout,demo}-wallets.json + bench/sample-frame.json
//
// Frame: thin Solana pools from fixed /onchain/pools/megafilter queries → their base tokens' top_traders (by token
// balance) → a free RPC pre-screen (≥ 30 Token-program accounts; it only saves CoinGecko credits) → CoinGecko
// /onchain/wallets/{address}/balances decides: total_holdings ≥ 40 and at least half of the holdings with
// total_reserve_in_usd below $100,000 (a missing reserve is not counted as below).
// Split: qualified wallets ordered by sha256(SPLIT_SALT + address); wallets this project already looked at with the
// model in B0/B1 can only be probe wallets; the first HOLDOUT_MAX of the rest are holdout, the next PROBE_MAX are probe.
//
// v2 (2026-12-12, before any K2 run and before the freeze): v1's 15 holdout wallets held at most 162 non-exit
// positions with CoinGecko value_usd ≥ $5 under the 40-per-wallet cap (balances only, no model) — fewer than the 200
// the test needs, so K2 could not pass by construction. v2 adds ONE CoinGecko-only criterion: ≥ MIN_VALUE5 non-exit
// holdings with value_usd ≥ $5, and widens the token frame. Wallets already in v1's probe list (K1b ran on them) stay
// probe and are never holdout. v1's frame is kept in bench/sample-frame-v1.json.
import "./env";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { isExitAsset } from "../lib/mints";
import { cg, getBalances, getKeyUsage, meterSnapshot } from "../lib/cg";
import { rpc, TOKEN_PROGRAM, TOKEN_2022_PROGRAM, sleep } from "./b0/lib";

export const SPLIT_SALT = "landed-k2-split-v1:";
const HOLDOUT_MAX = 15;

const MIN_HOLDINGS = 40;
const THIN_RESERVE_USD = 100_000;
const PRESCREEN_MIN = 30;
const TRADERS = 50;
const TOKENS_PER_QUERY = 60;
const MIN_VALUE5 = 20;
const PROBE_NEW_MAX = 15;
export const SEED_VERSION = "v2";
// Wallets the model already ran on in B0/B1 (bench/k0-2026-12-11.json sample; Evi9u3/5gCiy3 tuned B1): never holdout.
const SEEN_IN_TUNING = new Set([
  "GMG7x922cTmn8TNHAGJzXVeSineQCKXZ8ztQP5fdPBiV",
  "5gCiy381njT1z7zg7mfcNcWyUe3kkJoDnBBV1Dbs3JAk",
  "FUEL3Te8gvaohxwQMapfMTeJVHh2z1BL9fvTCcHZeYEh",
  "Evi9u3B5E5FhkPecKwn8EJ7GuMWghSBv8aR8sBurbcM2",
  "AYEKbmWce9TQeiakFhDfmLSjWS3XvkW8rEVs4ira9hrM",
  "3bxWw2RwHphDXaKfNq2sqobdbwyxmnQNQqn7DettdNvX",
  "2QfBNK2WDwSLoUQRb1zAnp3KM12N9hQ8q6ApwUMnWW2T",
]);

// Fixed queries (stored in the frame). Two pool ages so both old stale junk and recent launches (curves) appear.
const QUERIES: { name: string; query: Record<string, string | number> }[] = [
  {
    name: "thin-old",
    query: { networks: "solana", pool_created_hour_min: 2160, reserve_in_usd_min: 300, reserve_in_usd_max: 20000, tx_count_max: 20, tx_count_duration: "24h", sort: "reserve_in_usd_asc" },
  },
  {
    name: "thin-mid",
    query: { networks: "solana", pool_created_hour_min: 720, reserve_in_usd_min: 20000, reserve_in_usd_max: 100000, tx_count_max: 100, tx_count_duration: "24h", sort: "reserve_in_usd_asc" },
  },
  {
    name: "thin-recent",
    query: { networks: "solana", pool_created_hour_max: 720, reserve_in_usd_min: 1000, reserve_in_usd_max: 50000, tx_count_max: 50, tx_count_duration: "24h", sort: "reserve_in_usd_asc" },
  },
];
const PAGES = 5;
// v1 probe wallets: K1b already ran on them → probe forever
const V1_PROBE: string[] = existsSync("seed/probe-wallets.json") ? JSON.parse(readFileSync("seed/probe-wallets.json", "utf8")).wallets.map((w: { address: string }) => w.address) : [];
for (const a of V1_PROBE) SEEN_IN_TUNING.add(a);

const strip = (id: string) => id.replace(/^solana_/, "");
const splitKey = (a: string) => createHash("sha256").update(SPLIT_SALT + a).digest("hex");

async function tokenAccountCount(owner: string): Promise<number> {
  let n = 0;
  for (const programId of [TOKEN_PROGRAM, TOKEN_2022_PROGRAM]) {
    const r = await rpc<any>("getTokenAccountsByOwner", [owner, { programId }, { encoding: "base64", dataSlice: { offset: 0, length: 0 } }]);
    const v = r.body.result?.value;
    if (!Array.isArray(v)) return -1;
    n += v.length;
  }
  return n;
}

async function main() {
  const usageBefore = await getKeyUsage().catch(() => null);
  const startedAt = new Date().toISOString();
  const mark = meterSnapshot().calls;

  // 1) thin pools → base tokens, in query/page order
  const tokens: { mint: string; via: string; pool: string; dex: string }[] = [];
  const seenTok = new Set<string>();
  const firstPool: Record<string, string> = {};
  for (const q of QUERIES) {
    let added = 0;
    for (let page = 1; page <= PAGES && added < TOKENS_PER_QUERY; page++) {
      const r: any = await (cg() as any).get("/onchain/pools/megafilter", { query: { ...q.query, page } });
      for (const p of r.data ?? []) {
        if (!firstPool[q.name]) firstPool[q.name] = p.attributes.address;
        const mint = strip(p.relationships.base_token.data.id);
        if (seenTok.has(mint) || added >= TOKENS_PER_QUERY) continue;
        seenTok.add(mint);
        tokens.push({ mint, via: q.name, pool: p.attributes.address, dex: p.relationships.dex.data.id });
        added++;
      }
    }
  }
  console.log(`tokens from megafilter: ${tokens.length}`);

  // 2) top_traders → candidate wallets (first token that surfaced each wallet)
  const candidates = new Map<string, string>();
  let unselected: { address: string; token: string; query: string } | null = null;
  for (const t of tokens) {
    const r: any = await (cg() as any)
      .get(`/onchain/networks/solana/tokens/${t.mint}/top_traders`, { query: { traders: TRADERS, sort: "token_balance_desc" } })
      .catch((e: unknown) => ({ error: String(e) }));
    const traders = r?.data?.attributes?.traders ?? [];
    if (!unselected && t.via === QUERIES[0].name && traders[0]?.address) unselected = { address: traders[0].address, token: t.mint, query: QUERIES[0].name };
    for (const tr of traders) if (tr.address && Number(tr.token_balance) > 0 && !candidates.has(tr.address)) candidates.set(tr.address, t.mint);
  }
  console.log(`candidate wallets: ${candidates.size}`);

  // 3) RPC pre-screen (account count only), then CoinGecko decides. Order by split key so the expensive check runs
  //    in the same order the split will use; stop once both lists can be filled.
  const ordered = [...candidates.keys()].sort((a, b) => (splitKey(a) < splitKey(b) ? -1 : 1));
  const qualified: { address: string; via: string; totalHoldings: number; rowsFetched: number; belowThin: number; value5: number; complete: boolean; splitKey: string }[] = [];
  const rejected: { address: string; reason: string }[] = [];
  let holdoutN = 0;
  let probeN = 0;
  for (const address of ordered) {
    if (holdoutN >= HOLDOUT_MAX && probeN >= PROBE_NEW_MAX) break;
    if (V1_PROBE.includes(address)) continue; // already probe
    const isSeen = SEEN_IN_TUNING.has(address);
    if (address === unselected?.address) continue; // the demo button wallet is never a bench wallet
    const n = await tokenAccountCount(address).catch(() => -1);
    if (n < PRESCREEN_MIN) {
      rejected.push({ address, reason: n < 0 ? "rpc error" : `prescreen ${n} token accounts` });
      continue;
    }
    await sleep(50);
    const b = await getBalances(address).catch(() => null);
    if (!b) {
      rejected.push({ address, reason: "balances error" });
      continue;
    }
    const below = b.rows.filter((r) => r.total_reserve_in_usd !== null && Number(r.total_reserve_in_usd) < THIN_RESERVE_USD).length;
    const value5 = b.rows.filter((r) => !isExitAsset(r.address) && Number(r.value_usd ?? 0) >= 5).length;
    if (b.totalHoldings < MIN_HOLDINGS || below * 2 < b.totalHoldings || value5 < MIN_VALUE5) {
      rejected.push({ address, reason: `holdings ${b.totalHoldings}, below-$100K ${below}, value≥$5 ${value5}` });
      continue;
    }
    qualified.push({ address, via: candidates.get(address)!, totalHoldings: b.totalHoldings, rowsFetched: b.rows.length, belowThin: below, value5, complete: b.complete, splitKey: splitKey(address) });
    if (isSeen || holdoutN >= HOLDOUT_MAX) probeN++;
    // (isSeen wallets from B0/B1 that qualify go to probe)
    else holdoutN++;
    console.log(`qualified ${qualified.length}: ${address.slice(0, 6)}… holdings ${b.totalHoldings} below-$100K ${below}`);
  }

  // 4) split (deterministic, CoinGecko fields only)
  const holdout: typeof qualified = [];
  const probe: typeof qualified = [];
  for (const q of qualified) {
    if (!SEEN_IN_TUNING.has(q.address) && holdout.length < HOLDOUT_MAX) holdout.push(q);
    else if (probe.length < PROBE_NEW_MAX) probe.push(q);
  }
  const v1Probe = existsSync("seed/probe-wallets.json") ? JSON.parse(readFileSync("seed/probe-wallets.json", "utf8")).wallets.map((w: object) => ({ ...w, seed: "v1" })) : [];
  const calls = meterSnapshot().calls - mark;
  const usageAfter = await getKeyUsage().catch(() => null);
  const date = startedAt.slice(0, 10);
  const frame = {
    version: SEED_VERSION,
    revision: "v2 adds: ≥ 20 non-exit holdings with value_usd ≥ $5 (CoinGecko field), 3 queries × up to 60 tokens; v1 (bench/sample-frame-v1.json) could hold at most 162 qualifying positions in its holdout, so 200 was unreachable. Changed before any K2 run and before the config freeze.",
    date,
    startedAt,
    method:
      "megafilter (fixed queries below, pages 1-5, first 60 new base tokens each) → top_traders (traders=50, sort=token_balance_desc, token_balance > 0) → RPC pre-screen ≥ 30 Token+Token-2022 accounts → CoinGecko balances: total_holdings ≥ 40, ≥ half with total_reserve_in_usd < $100,000, and ≥ 20 non-exit holdings with value_usd ≥ $5. No model output used.",
    queries: QUERIES,
    split: `ordered by sha256("${SPLIT_SALT}" + address); wallets seen in B0/B1 tuning or in v1's probe list are probe-only; first ${HOLDOUT_MAX} others → holdout, next ${PROBE_NEW_MAX} → new probe wallets (appended to v1's probe list)`,
    counts: { tokens: tokens.length, candidates: candidates.size, checked: qualified.length + rejected.length, qualified: qualified.length, holdout: holdout.length, probeNew: probe.length, probeV1: v1Probe.length },
    coingeckoCalls: calls,
    keyUsage: { before: usageBefore, after: usageAfter },
    tokens,
    rejected,
  };
  mkdirSync("seed", { recursive: true });
  writeFileSync("seed/holdout-wallets.json", JSON.stringify({ date, version: SEED_VERSION, role: "K2 holdout — never used in K1b or tuning", wallets: holdout }, null, 1) + "\n");
  writeFileSync("seed/probe-wallets.json", JSON.stringify({ date, version: SEED_VERSION, role: "K1b probe + tuning — never in K2", wallets: [...v1Probe, ...probe.map((w) => ({ ...w, seed: SEED_VERSION }))] }, null, 1) + "\n");
  writeFileSync(
    "seed/demo-wallets.json",
    JSON.stringify(
      {
        date,
        unselected: unselected && { ...unselected, criteria: "first trader of the first token of the first page of the fixed thin-old megafilter query; no model filter", query: QUERIES[0].query },
        sampled: null,
        sampledNote: "chosen in B3 from model-shape criteria (seed-data.md item 2); never a bench wallet",
      },
      null,
      1,
    ) + "\n",
  );
  writeFileSync("bench/sample-frame.json", JSON.stringify(frame, null, 1) + "\n");
  console.log(`holdout ${holdout.length} · probe ${probe.length} · CoinGecko calls ${calls}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

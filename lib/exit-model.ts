// The exit model (complexity.md §2). Pure arithmetic on CoinGecko pool data — no I/O, no randomness, runs in the
// browser so the slider is instant and the unit-tested code is the shipped code.
//
// One pool per position: the whole sale goes into the deepest eligible pool (largest reserve_in_usd, across all classes).
// Spot-anchored constant product: keep the other side's reserve y, replace the sold side by the virtual reserve
// x′ = y / p_pool, where p_pool is the pool's own spot price of the sold token in the other token. Then
//   Δeff = Δ·(1 − f),  out = y·Δeff / (x′ + Δeff),  usd = out · price_usd(other side).
import { isExitAsset, isExitQuote, outputAssetFor, BASE_FEE_LAMPORTS, LAMPORTS_PER_SOL } from "./mints";
import type { Appraisal, ClassVerdicts, DexClass, Pool, Position, Quote, SimulationOutcome, StuckReason } from "./types";

export const SELLABLE_MAX_HAIRCUT = 0.05;
export const THIN_MAX_HAIRCUT = 0.9;
export const DUST_USD = 1;
export const ROUTE_DISAGREE = 0.1;
export const STALE_SECONDS = 7 * 86_400;
/**
 * K1b tuning (probe wallets only, before the freeze): a pool whose own price, after its fee, is more than 10% ABOVE
 * CoinGecko's price (basis haircut < −10%) is not trusted as depth. On the probe rows every large over-prediction had
 * this shape (stale or out-of-range pools the route did not use); docs/MODEL.md has the before/after.
 */
export const POOL_ABOVE_PRICE = -0.1;

/** CoinGecko's fee unit is a percent: "0.05" → 0.0005. */
export const feeFraction = (pct: number): number => pct / 100;

export interface Side {
  pool: Pool;
  /** Reserve of the side we receive (UI units). */
  y: number;
  /** Price of the sold token in units of the received token (the pool's own spot). */
  p: number;
  /** Virtual reserve of the sold side: y / p. */
  xVirt: number;
  /** Fee fraction. */
  f: number;
  /** Mint of the side received, and its USD price. */
  outMint: string;
  outPriceUsd: number;
}

export type Orientation = { ok: true; side: Side } | { ok: false; reason: "unresolved" | "zero-reserve" };

/** Orient a pool for selling `mint`: the wallet's token may be the base or the quote side. */
export function orient(pool: Pool, mint: string): Orientation {
  let y: number | null;
  let p: number | null;
  let outMint: string;
  let outPrice: number | null;
  if (pool.baseMint === mint) {
    [y, p, outMint, outPrice] = [pool.quoteReserve, pool.spotQuotePerBase, pool.quoteMint, pool.quotePriceUsd];
  } else if (pool.quoteMint === mint) {
    [y, p, outMint, outPrice] = [pool.baseReserve, pool.spotBasePerQuote, pool.baseMint, pool.basePriceUsd];
  } else return { ok: false, reason: "unresolved" };
  if (y === 0 || pool.reserveUsd === 0) return { ok: false, reason: "zero-reserve" };
  if (y === null || p === null || outPrice === null || pool.feePct === null) return { ok: false, reason: "unresolved" };
  if (!(y > 0) || !(p > 0) || !(outPrice > 0) || pool.feePct < 0 || pool.feePct >= 100) return { ok: false, reason: "unresolved" };
  if (!Number.isFinite(y / p)) return { ok: false, reason: "unresolved" }; // a denormal spot would read as "$0 lands"
  return { ok: true, side: { pool, y, p, xVirt: y / p, f: feeFraction(pool.feePct), outMint, outPriceUsd: outPrice } };
}

/** Received-side tokens for selling `delta` (UI units). Strictly below y; increasing in delta. */
export function outTokens(delta: number, side: Pick<Side, "y" | "xVirt" | "f">): number {
  if (!(delta > 0)) return 0;
  const d = delta * (1 - side.f);
  // y · (d / (x′ + d)): the ratio is ≤ 1 under IEEE rounding, so the output can never exceed the reserve
  return side.y * (d / (side.xVirt + d));
}

/** Pool spot of the sold token in USD. */
export const spotUsd = (side: Pick<Side, "p" | "outPriceUsd">): number => side.p * side.outPriceUsd;

/** Zero-size haircut against CoinGecko's aggregate price: 1 − (1−f)·spot/price (the unit test pins h(Δ→0) to this). */
export const basisHaircut = (side: Pick<Side, "p" | "outPriceUsd" | "f">, priceUsd: number): number =>
  1 - ((1 - side.f) * spotUsd(side)) / priceUsd;

/** Estimated network fee of one sell: 5,000 lamports base + the route's priority fee, at CoinGecko's SOL price. */
export const networkFeeUsd = (solPriceUsd: number, priorityLamports = 0): number =>
  ((BASE_FEE_LAMPORTS + priorityLamports) / LAMPORTS_PER_SOL) * solPriceUsd;

interface Candidate {
  pool: Pool;
  dexClass: DexClass;
  /** A completed launchpad pool whose migrated destination did not come back with data. */
  missingMigration: boolean;
}

/** Launchpad rule: completed → the migrated destination pool is used; not completed → class `curve`. */
export function candidatePools(pos: Position): Candidate[] {
  const byAddr = new Map(pos.pools.map((p) => [p.address, p]));
  const out: Candidate[] = [];
  const used = new Set<string>();
  for (const pool of pos.pools) {
    if (pool.launchpad?.completed) {
      const dest = pool.launchpad.migratedTo ? byAddr.get(pool.launchpad.migratedTo) : undefined;
      if (!dest) out.push({ pool, dexClass: pool.dexClass, missingMigration: true });
      continue; // the destination (if present) is in pos.pools and is added on its own
    }
    if (used.has(pool.address)) continue;
    used.add(pool.address);
    out.push({ pool, dexClass: pool.launchpad && !pool.launchpad.completed ? "curve" : pool.dexClass, missingMigration: false });
  }
  return out;
}

const otherSide = (pool: Pool, mint: string): string | null =>
  pool.baseMint === mint ? pool.quoteMint : pool.quoteMint === mint ? pool.baseMint : null;

/** Eligible pools (other side SOL/wSOL, USDC or USDT), deepest first; ties by address so the order is deterministic. */
export function eligiblePools(pos: Position): Candidate[] {
  return candidatePools(pos)
    .filter((c) => {
      const o = otherSide(c.pool, pos.mint);
      return o !== null && isExitQuote(o);
    })
    .sort((a, b) => (b.pool.reserveUsd ?? -1) - (a.pool.reserveUsd ?? -1) || (a.pool.address < b.pool.address ? -1 : 1));
}

export interface AppraiseContext {
  fraction: number; // φ ∈ (0, 1]
  verdicts: ClassVerdicts;
  networkFeeUsd: number;
  /** Route check at FULL size into the model pool's exit asset (architecture step 6). */
  route?: Quote;
  simulation?: SimulationOutcome;
  nowSec?: number;
}

function base(pos: Position, fraction: number): Appraisal {
  return {
    positionMint: pos.mint,
    fraction,
    claimUsd: 0,
    usd: 0,
    netUsd: 0,
    networkFeeUsd: 0,
    haircut: null,
    outAmount: null,
    outAmountFull: null,
    outputMint: null,
    outputLabel: null,
    bucket: null,
    classVerdict: null,
    dexClass: null,
    eligible: false,
    exitAsset: false,
    pool: null,
    feeFraction: null,
    spotUsd: null,
    basisHaircut: null,
    anchorRatio: null,
    routeBadge: "model only",
    stale: null,
  };
}

function stuck(a: Appraisal, reason: StuckReason): Appraisal {
  return { ...a, eligible: false, bucket: "stuck", excludedReason: "stuck", stuckReason: reason };
}

export function appraise(pos: Position, ctx: AppraiseContext): Appraisal {
  const fraction = Math.min(1, Math.max(0, ctx.fraction));
  const a = base(pos, fraction);
  const claimFull = pos.claimUsd ?? (pos.priceUsd !== null ? pos.balance * pos.priceUsd : null);

  // Exit assets: never sold, the slider never applies, counted at CoinGecko's price on both sides (haircut 0).
  if (isExitAsset(pos.mint)) {
    if (claimFull === null || pos.priceUsd === null || !(pos.priceUsd > 0)) return { ...a, exitAsset: true, excludedReason: "unpriced" };
    return { ...a, exitAsset: true, fraction: 1, claimUsd: claimFull, usd: claimFull, netUsd: claimFull, haircut: 0, bucket: "landed", eligible: true };
  }
  if (claimFull === null || pos.priceUsd === null || !(pos.priceUsd > 0)) return { ...a, excludedReason: "unpriced" };

  a.claimUsd = claimFull * fraction;
  const t = pos.lastTradeAt;
  a.stale = t === null ? null : (ctx.nowSec ?? Math.floor(Date.now() / 1000)) - t > STALE_SECONDS;
  let route = ctx.route;
  if (route && (route.inputMint !== pos.mint || route.inRaw !== pos.balanceRaw)) route = undefined; // another size or token
  if (ctx.route && !route) a.staleQuote = true;
  if (route) a.quote = route;
  if (ctx.simulation?.kind === "token-specific") return stuck(a, "cannot be transferred or sold");

  const noPoolData = (): Appraisal => {
    if (route?.status === "ok") return { ...a, excludedReason: "route-only", routeBadge: "route-checked" };
    if (route?.status === "no-route") return stuck({ ...a, routeBadge: "route-checked" }, "no pool data and no route found");
    return { ...a, excludedReason: "not-appraised", routeBadge: route?.status === "unavailable" ? "route check unavailable" : "model only" };
  };

  const routeStuck = (x: Appraisal, allowAtExit = true): Appraisal | null =>
    route?.status === "no-route"
      ? stuck({ ...x, routeBadge: "route-checked" }, "no route at this size right now")
      : allowAtExit && route?.status === "no-route-at-exit"
        ? stuck({ ...x, routeBadge: "route-checked" }, "no route into the exit asset right now")
        : null;

  if ((pos.poolRefsMissing ?? 0) > 0) return { ...a, excludedReason: "unresolved" }; // a listed pool did not come back
  if (pos.pools.length === 0) return noPoolData();
  const eligible = eligiblePools(pos);
  // Stuck is by mechanism: a route check that found no route at all wins over the other-quote line (a route that exists
  // only into another token is exactly "exit is another token", so no-route-at-exit keeps that line)
  if (eligible.length === 0) return routeStuck(a, false) ?? { ...a, excludedReason: "other-quote" };
  if (eligible.some((c) => c.pool.reserveUsd === null)) return { ...a, excludedReason: "unresolved" }; // cannot rank depth
  if (eligible.some((c) => c.missingMigration)) return { ...a, excludedReason: "unresolved" }; // a migrated pool is missing
  const deepest = eligible[0];
  {
    // output-asset contract, checked before ANY route decision (stuck, badge, compare): a check fetched for another
    // exit asset (e.g. before step 2 changed the model pool) is stale — dropped, never read as "no route"
    const want = outputAssetFor(deepest.pool.baseMint === pos.mint ? deepest.pool.quoteMint : deepest.pool.baseMint);
    if (route && (!want || route.outputMint !== want.mint || (route.status === "ok" && route.outDecimals !== want.decimals))) {
      route = undefined;
      a.quote = undefined;
      a.staleQuote = true;
    }
  }
  a.pool = deepest.pool;
  a.dexClass = deepest.dexClass;
  a.classVerdict = ctx.verdicts[deepest.dexClass];
  const soldReserve = deepest.pool.baseMint === pos.mint ? deepest.pool.baseReserve : deepest.pool.quoteReserve;
  const recvReserve = deepest.pool.baseMint === pos.mint ? deepest.pool.quoteReserve : deepest.pool.baseReserve;
  if (recvReserve === 0 || deepest.pool.reserveUsd === 0) return noPoolData(); // a reported zero, not a missing field
  // unresolved wins (field rule): missing reserve, spot or price data is checked before the class verdict. A missing
  // FEE matters only where dollars are computed, so it is checked by orient() for valid classes.
  const spotField = deepest.pool.baseMint === pos.mint ? deepest.pool.spotQuotePerBase : deepest.pool.spotBasePerQuote;
  const recvPrice = deepest.pool.baseMint === pos.mint ? deepest.pool.quotePriceUsd : deepest.pool.basePriceUsd;
  if (recvReserve === null || spotField === null || recvPrice === null) return { ...a, excludedReason: "unresolved" };
  if (a.classVerdict === "model-invalid") {
    return routeStuck(a) ?? { ...a, excludedReason: "model-invalid", routeBadge: route?.status === "ok" ? "route-checked" : "model only" };
  }
  const o = orient(deepest.pool, pos.mint);
  if (!o.ok) return o.reason === "zero-reserve" ? noPoolData() : { ...a, excludedReason: "unresolved" };

  const side = o.side;
  const out = outputAssetFor(side.outMint);
  if (!out) return { ...a, excludedReason: "other-quote" };
  if (basisHaircut(side, pos.priceUsd) < POOL_ABOVE_PRICE) return { ...a, excludedReason: "pool-above-price", spotUsd: spotUsd(side), basisHaircut: basisHaircut(side, pos.priceUsd) };
  const delta = pos.balance * fraction;
  const outAmt = outTokens(delta, side);
  const outFull = outTokens(pos.balance, side);
  const usd = outAmt * side.outPriceUsd;
  const net = Math.max(0, usd - ctx.networkFeeUsd);
  const h = a.claimUsd > 0 ? 1 - usd / a.claimUsd : null;
  Object.assign(a, {
    usd,
    netUsd: net,
    networkFeeUsd: ctx.networkFeeUsd,
    haircut: h,
    outAmount: outAmt,
    outAmountFull: outFull,
    outputMint: out.mint,
    outputLabel: out.label,
    feeFraction: side.f,
    spotUsd: spotUsd(side),
    basisHaircut: basisHaircut(side, pos.priceUsd),
    anchorRatio: soldReserve && soldReserve > 0 ? side.xVirt / soldReserve : null,
  } satisfies Partial<Appraisal>);

  // Dust: net < $1 leaves the stamp and is summed on its own line (A8) — unless the claim is $1+ and almost nothing
  // lands (h > 90%): that is O10's Thin "almost nothing lands", the loss the slip exists to show, so it stays in.
  if (net < DUST_USD && !(a.claimUsd >= DUST_USD && h !== null && h > THIN_MAX_HAIRCUT)) return { ...a, excludedReason: "dust" };

  // Route check at full size, into the same exit asset (output-asset contract). The route never becomes the figure.
  const r = route;
  if (r) {
    const st = routeStuck(a);
    if (st) return st;
    if (r.status === "unavailable") a.routeBadge = "route check unavailable";
    if (r.status === "ok") {
      const routeOut = r.outRaw === null ? 0 : Number(r.outRaw) / 10 ** r.outDecimals;
      a.errorVsQuote = routeOut > 0 ? (outFull - routeOut) / routeOut : null;
      a.routeBadge = "route-checked";
      if (a.errorVsQuote === null || Math.abs(a.errorVsQuote) > ROUTE_DISAGREE) return { ...a, excludedReason: "route-disagrees" };
    }
  }

  if (a.staleQuote) return { ...a, eligible: true, ...bucketOf(h), routeBadge: "checking" }; // waits for a fresh check
  return { ...a, eligible: true, ...bucketOf(h) };
}

/** Buckets on the pre-fee haircut: Sellable h ≤ 5%; Thin 5% < h ≤ 90% "loses"; h > 90% Thin "almost nothing lands". */
function bucketOf(h: number | null): Pick<Appraisal, "bucket" | "thinLabel"> {
  if (h !== null && h <= SELLABLE_MAX_HAIRCUT) return { bucket: "sellable" };
  if (h !== null && h <= THIN_MAX_HAIRCUT) return { bucket: "thin", thinLabel: "loses" };
  return { bucket: "thin", thinLabel: "almost nothing lands" };
}

/** I7: Sell and Reclaim act only when the connected wallet IS the scanned address; anything else is watch-only. */
export function canAct(connected: string | null | undefined, scanned: string): { canAct: boolean; mode: "act" | "watch-only" } {
  const ok = !!connected && connected === scanned;
  return { canAct: ok, mode: ok ? "act" : "watch-only" };
}

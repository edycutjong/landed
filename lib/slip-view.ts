// The slip's view model, computed in the browser from the server's scan (architecture step 5): the same unit-tested
// lib/exit-model.ts + lib/slip.ts + lib/band.ts with the FROZEN class verdicts and band, so what the slip shows is what
// was benchmarked. Pure: no fetch, no clock except the caller's `nowSec`.
import { appraise, networkFeeUsd } from "./exit-model";
import { headlineBand } from "./band";
import { BAND, VERDICTS } from "./frozen";
import { isExitAsset, outputAssetFor, NATIVE_SOL, WSOL_MINT } from "./mints";
import { summarize } from "./slip";
import type { Appraisal, Band, EmptyAccount, Position, Quote, Scan, SlipSummary } from "./types";

export interface AccountsInfo {
  /** the listed empties (display; may be capped) */
  empties: EmptyAccount[];
  /** totals over EVERY closable empty account (the rent line never uses the capped list) */
  closable?: { lamports: number; count: number };
  /** non-zero token accounts per mint: what a 100% sale's close returns */
  inputAccountLamports: Record<string, { lamports: number; accounts: number }>;
  /** non-zero mints the RPC sees that are not in the scanned CoinGecko list */
  notInList: number;
  totalAccounts: number;
  readAt: string;
}

export interface Row {
  pos: Position;
  a: Appraisal;
}

export interface SlipView {
  rows: Row[];
  summary: SlipSummary;
  band: Band | null;
  solPriceUsd: number | null;
  networkFeeUsd: number;
}

/** SOL price from CoinGecko's own data in this scan: the native/wSOL balance row, else any SOL-quoted pool. */
export function solPriceOf(positions: Position[]): number | null {
  const direct = positions.find((p) => (p.mint === NATIVE_SOL || p.mint === WSOL_MINT) && p.priceUsd)?.priceUsd;
  if (direct) return direct;
  for (const p of positions)
    for (const pl of p.pools) {
      if (pl.quoteMint === WSOL_MINT && pl.quotePriceUsd) return pl.quotePriceUsd;
      if (pl.baseMint === WSOL_MINT && pl.basePriceUsd) return pl.basePriceUsd;
    }
  return null;
}

export function buildView(
  scan: Pick<Scan, "positions" | "beyondCap" | "notScanned"> & { solPriceUsd?: number | null },
  fraction: number,
  quotes: ReadonlyMap<string, Quote>,
  accounts: AccountsInfo | null,
  nowSec?: number,
): SlipView {
  const solPriceUsd = scan.solPriceUsd ?? solPriceOf(scan.positions);
  const fee = solPriceUsd ? networkFeeUsd(solPriceUsd) : 0;
  const rows: Row[] = scan.positions.map((pos) => ({
    pos,
    a: appraise(pos, { fraction, verdicts: VERDICTS, networkFeeUsd: fee, route: quotes.get(pos.mint), nowSec }),
  }));
  const apps = rows.map((r) => r.a);
  const summary = summarize(apps, {
    beyondCap: scan.beyondCap,
    notScanned: scan.notScanned,
    empties: accounts?.closable ? [] : (accounts?.empties ?? []),
    inputAccountLamports: accounts ? new Map(Object.entries(accounts.inputAccountLamports)) : undefined,
  });
  if (accounts?.closable) {
    summary.rentBack.lamports += accounts.closable.lamports;
    summary.rentBack.accounts += accounts.closable.count;
  }
  if (accounts) summary.cgUnpriced += accounts.notInList;
  return { rows, summary, band: headlineBand(apps, BAND, summary.claimTotalUsd), solPriceUsd, networkFeeUsd: fee };
}

export interface QuoteTarget {
  mint: string;
  amount: string;
  outputMint: string;
  stamp: boolean; // contributes to the stamp (checked first)
  claimUsd: number;
}

/**
 * Which positions get a route check, in order: every stamp-contributing position, largest first (spec "Route check"),
 * then positions that only a route can decide (no pool data, model-invalid class, quoted in another token: a route that
 * finds nothing makes them Stuck by mechanism), largest claim first, capped so one scan stays inside the Jupiter budget.
 * Always computed at 100% (the route check compares full size; the slider never re-quotes).
 */
export function quoteTargets(rows: Row[], secondaryCap = 30): QuoteTarget[] {
  const stamp: QuoteTarget[] = [];
  const other: QuoteTarget[] = [];
  for (const { pos, a } of rows) {
    if (isExitAsset(pos.mint) || pos.balanceRaw === "0" || pos.priceUsd === null) continue;
    const claim = pos.claimUsd ?? pos.balance * pos.priceUsd;
    if (a.eligible || a.excludedReason === "route-disagrees" || (a.excludedReason === "stuck" && a.quote)) {
      if (a.outputMint) stamp.push({ mint: pos.mint, amount: pos.balanceRaw, outputMint: a.outputMint, stamp: true, claimUsd: claim });
      continue;
    }
    if (claim < 1) continue; // dust never reaches the route check
    if (a.excludedReason === "not-appraised" || a.excludedReason === "route-only" || a.excludedReason === "other-quote" || a.excludedReason === "model-invalid" || a.excludedReason === "stuck") {
      const other_ = a.pool ? (a.pool.baseMint === pos.mint ? a.pool.quoteMint : a.pool.baseMint) : WSOL_MINT;
      const out = outputAssetFor(other_) ?? outputAssetFor(WSOL_MINT)!;
      other.push({ mint: pos.mint, amount: pos.balanceRaw, outputMint: out.mint, stamp: false, claimUsd: claim });
    }
  }
  stamp.sort((x, y) => y.claimUsd - x.claimUsd);
  other.sort((x, y) => y.claimUsd - x.claimUsd);
  return [...stamp, ...other.slice(0, secondaryCap)];
}

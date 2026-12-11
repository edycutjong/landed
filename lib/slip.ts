// The slip's sums (headline rule I5): stamp, struck claim, gap and haircut are sums over ONE set — scanned ∧ resolved ∧
// stamp-eligible positions (exit assets + Sellable + Thin). Every other position sits on exactly one named line, so
//   included claim + every excluded line's claim = CoinGecko's claim of all scanned positions.
import type { Appraisal, EmptyAccount, Line, SlipSummary } from "./types";

const line = (): Line => ({ n: 0, claimUsd: 0 });

export interface SlipExtras {
  beyondCap: number;
  /** Holdings CoinGecko lists past the balances paging cap (never fetched). */
  notScanned?: number;
  /** Empty token accounts from RPC (Reclaim). Only closable ones count toward the rent line. */
  empties: EmptyAccount[];
  /** Lamports held by the wallet's token account(s) of each mint: a 100% sale of a stamped position empties them. */
  inputAccountLamports?: ReadonlyMap<string, { lamports: number; accounts: number }>;
}

export function summarize(apps: Appraisal[], extras: SlipExtras): SlipSummary {
  const s: SlipSummary = {
    fraction: apps.find((a) => !a.exitAsset)?.fraction ?? 1,
    claimTotalUsd: 0,
    landsTotalUsd: 0,
    gapUsd: 0,
    haircut: null,
    gapSplit: { basisUsd: 0, sizeUsd: 0, staleStratumUsd: 0, lastTradeUnknownUsd: 0 },
    included: 0,
    landedAlready: { n: 0, usd: 0 },
    buckets: { sellable: line(), thin: line(), stuck: line() },
    dust: { n: 0, claimUsd: 0, netUsd: 0 },
    excluded: {
      unpriced: line(),
      unresolved: line(),
      "model-invalid": line(),
      "route-only": line(),
      "route-disagrees": line(),
      "pool-above-price": line(),
      "not-appraised": line(),
      "other-quote": line(),
    },
    couldNotPrice: line(),
    beyondCap: extras.beyondCap,
    notScanned: extras.notScanned ?? 0,
    cgUnpriced: 0,
    routeChecked: { n: 0, of: 0, modelOnlyUsd: 0 },
    rentBack: { lamports: 0, accounts: 0 },
    totalScannedClaimUsd: 0,
  };

  for (const a of apps) {
    s.totalScannedClaimUsd += a.claimUsd;
    if (a.eligible) {
      s.included++;
      s.claimTotalUsd += a.claimUsd;
      s.landsTotalUsd += a.netUsd;
      if (a.exitAsset) {
        s.landedAlready.n++;
        s.landedAlready.usd += a.netUsd;
        continue;
      }
      const b = a.bucket === "sellable" ? s.buckets.sellable : s.buckets.thin;
      b.n++;
      b.claimUsd += a.claimUsd;
      s.gapSplit.basisUsd += a.claimUsd * (a.basisHaircut ?? 0);
      const gap = a.claimUsd - a.netUsd;
      if (a.stale === true) s.gapSplit.staleStratumUsd += gap;
      if (a.stale === null) s.gapSplit.lastTradeUnknownUsd += gap;
      s.routeChecked.of++;
      if (a.routeBadge === "route-checked") s.routeChecked.n++;
      else s.routeChecked.modelOnlyUsd += a.netUsd;
      const acct = a.fraction === 1 ? extras.inputAccountLamports?.get(a.positionMint) : undefined; // only a 100% sale empties it
      if (acct) {
        s.rentBack.lamports += acct.lamports;
        s.rentBack.accounts += acct.accounts;
      }
      continue;
    }
    switch (a.excludedReason) {
      case "dust":
        s.dust.n++;
        s.dust.claimUsd += a.claimUsd;
        s.dust.netUsd += a.netUsd;
        break;
      case "stuck":
        s.buckets.stuck.n++;
        s.buckets.stuck.claimUsd += a.claimUsd;
        break;
      case "beyond-cap":
        break; // never appraised: the count comes from extras.beyondCap
      case undefined:
        throw new Error(`appraisal for ${a.positionMint} is neither included nor excluded`);
      default: {
        const l = s.excluded[a.excludedReason];
        l.n++;
        l.claimUsd += a.claimUsd;
        if (a.excludedReason === "unpriced") s.cgUnpriced++;
        else {
          s.couldNotPrice.n++;
          s.couldNotPrice.claimUsd += a.claimUsd;
        }
      }
    }
  }

  for (const e of extras.empties) {
    if (!e.closable) continue;
    s.rentBack.lamports += e.lamports;
    s.rentBack.accounts++;
  }
  s.gapUsd = s.claimTotalUsd - s.landsTotalUsd;
  s.haircut = s.claimTotalUsd > 0 ? s.gapUsd / s.claimTotalUsd : null;
  s.gapSplit.sizeUsd = s.gapUsd - s.gapSplit.basisUsd; // basis + size = gap, by construction
  return s;
}

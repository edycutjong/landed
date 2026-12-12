// A confirmed transaction → a Receipt (architecture `Receipt`), with the ONE "received" definition (lib/received.ts):
// landed = the output-token delta of the signer's accounts; same-transaction wSOL wrap/unwrap reconstructed; ATA rent and
// the network fee reported beside it, never inside it. For a Reclaim, landed = the lamports the closed accounts held.
import { received, rentFlows, snapshotFromConfirmed, type ConfirmedTxLike } from "./received";
import { WSOL_MINT } from "./mints";

/** K3 pass rule (build-plan "K2 and K3"): |landed − predicted| / predicted ≤ 2%, in the output token's own units. */
export const K3_TOLERANCE = 0.02;

export interface ReceiptRecord {
  signature: string;
  kind: "sell" | "reclaim";
  owner: string;
  outMint: string;
  outDecimals: number;
  /** raw units of outMint (lamports for SOL / Reclaim) */
  predictedOut: string | null;
  routeQuoteOut: string | null;
  routeMinOut: string | null;
  landedOut: string;
  landedOutUi: number;
  networkFeeLamports: number;
  /** net rent: lamports locked into new signer accounts − lamports returned by closed signer accounts (wSOL amounts excluded) */
  ataRentLamports: number;
  rent: { locked: string; returned: string; created: string[]; closed: string[] };
  /** false when the transaction failed on chain (fee spent, nothing swapped): never a K3 verdict, never a miss */
  fill: boolean;
  /** (landed − predicted) / predicted, percent; null without a prediction */
  deltaPct: number | null;
  routeDeltaPct: number | null;
  k3?: { tolerancePct: number; pass: boolean };
  usd: { outPriceUsd: number | null; predicted: number | null; landed: number | null; priceFetchedAt: string | null };
  slot: number;
  time: string | null;
  err: unknown;
}

const abs = (x: bigint) => (x < BigInt(0) ? -x : x);
const pct = (a: bigint, b: bigint) => (b === BigInt(0) ? null : +((Number(a - b) / Number(b)) * 100).toFixed(4));

export function buildReceipt(
  tx: ConfirmedTxLike,
  o: {
    kind: "sell" | "reclaim";
    outMint: string;
    outDecimals: number;
    owner?: string;
    predictedOut?: string | null;
    routeQuoteOut?: string | null;
    routeMinOut?: string | null;
    gateK3?: boolean;
    outPriceUsd?: number | null;
    priceFetchedAt?: string | null;
  },
): ReceiptRecord {
  const { snap, feePayer, feeLamports } = snapshotFromConfirmed(tx);
  const owner = o.owner ?? feePayer;
  if (owner !== feePayer) throw new Error(`owner ${owner} is not the fee payer ${feePayer}; this app's transactions are always signer-paid`);
  const rf = rentFlows(snap, owner);
  const landed = o.kind === "reclaim" ? rf.rentReturned : received(snap, owner, o.outMint, feeLamports);
  const predicted = o.predictedOut != null ? BigInt(o.predictedOut) : null;
  const route = o.routeQuoteOut != null ? BigInt(o.routeQuoteOut) : null;
  const fill = (tx.meta?.err ?? null) === null;
  const deltaPct = predicted !== null && fill ? pct(landed, predicted) : null;
  // the pass test uses exact integer arithmetic (|landed − predicted| · 100 ≤ 2 · predicted), never the rounded percent
  const k3Pass = predicted !== null && predicted > BigInt(0) ? abs(landed - predicted) * BigInt(100) <= BigInt(Math.round(K3_TOLERANCE * 100)) * predicted : false;
  const ui = (x: bigint | null) => (x === null ? null : Number(x) / 10 ** o.outDecimals);
  const price = o.outPriceUsd ?? null;
  return {
    signature: tx.transaction.signatures[0],
    kind: o.kind,
    owner,
    outMint: o.kind === "reclaim" ? WSOL_MINT : o.outMint,
    outDecimals: o.outDecimals,
    predictedOut: predicted?.toString() ?? null,
    routeQuoteOut: route?.toString() ?? null,
    routeMinOut: o.routeMinOut ?? null,
    landedOut: landed.toString(),
    landedOutUi: Number(landed) / 10 ** o.outDecimals,
    networkFeeLamports: Number(feeLamports),
    ataRentLamports: Number(rf.rentLocked - rf.rentReturned),
    rent: { locked: rf.rentLocked.toString(), returned: rf.rentReturned.toString(), created: rf.created, closed: rf.closed },
    fill,
    deltaPct,
    routeDeltaPct: route !== null && fill ? pct(landed, route) : null,
    k3: o.gateK3 && fill && deltaPct !== null ? { tolerancePct: K3_TOLERANCE * 100, pass: k3Pass } : undefined,
    usd: {
      outPriceUsd: price,
      predicted: price !== null && predicted !== null ? +(ui(predicted)! * price).toFixed(6) : null,
      landed: price !== null ? +(ui(landed)! * price).toFixed(6) : null,
      priceFetchedAt: o.priceFetchedAt ?? null,
    },
    slot: tx.slot,
    time: tx.blockTime ? new Date(tx.blockTime * 1000).toISOString() : null,
    err: tx.meta?.err ?? null,
  };
}

/**
 * Whether a signature that getTransaction cannot find can still land. Order matters (QA round 3): the FINALIZED block
 * height must already be past the transaction's lastValidBlockHeight, and only THEN are the signature status and the
 * transaction re-read; "never landed" needs both re-reads empty. Anything else is "retry".
 */
export function expiryVerdict(p: { finalizedHeight: number; lastValidBlockHeight: number; statusAfter: unknown; txAfter: unknown }): "never-landed" | "retry" | "found" {
  if (p.statusAfter || p.txAfter) return "found";
  if (!(p.finalizedHeight > p.lastValidBlockHeight)) return "retry";
  return "never-landed";
}

// Shared types (architecture.md "Data schema"). There is no database: scans are recomputed, receipts and bench rows are files.

export type DexClass = "cpmm" | "clmm" | "bin" | "curve" | "unknown";
export type ClassVerdict = "valid" | "model-invalid";
export type ClassVerdicts = Record<DexClass, ClassVerdict>;

/** Where a pool's fee fraction came from. CoinGecko's `pool_fee_percentage` is null on Solana (null on all 94 day-0 pools and all 149 recorded). */
export type FeeSource = "coingecko" | "onchain" | "dex-default";

export interface Pool {
  address: string;
  dex: string; // GeckoTerminal DEX id, e.g. "raydium"
  dexClass: DexClass;
  name: string | null;
  baseMint: string;
  quoteMint: string;
  /** Reserves in UI units (K1: CoinGecko reports them UI-scaled). null = field missing (→ unresolved, never zero). */
  baseReserve: number | null;
  quoteReserve: number | null;
  /** `base_token_price_quote_token`: quote tokens per 1 base token (the pool's own spot price). */
  spotQuotePerBase: number | null;
  /** `quote_token_price_base_token`: base tokens per 1 quote token. */
  spotBasePerQuote: number | null;
  basePriceUsd: number | null;
  quotePriceUsd: number | null;
  reserveUsd: number | null;
  /** Fee as a PERCENT (CoinGecko's unit: "0.05" = 0.05% → f = 0.0005). null = unknown (→ unresolved). */
  feePct: number | null;
  feeSource: FeeSource | null;
  /** Unix seconds; null = "last trade unknown" (stays eligible). */
  lastTradeAt: number | null;
  launchpad: { completed: boolean; migratedTo: string | null } | null;
}

export interface Position {
  mint: string;
  symbol: string; // display only (I6)
  name: string;
  decimals: number;
  tokenType: "native" | "non_native";
  balanceRaw: string;
  balance: number; // UI units
  priceUsd: number | null; // CoinGecko aggregate price; null = CoinGecko does not price it
  claimUsd: number | null; // CoinGecko value_usd of the whole balance
  cgCoinId: string | null;
  lastTradeAt: number | null;
  /** Rank in CoinGecko's balances list sorted by value_usd desc (0-based). Positions with rank >= scan cap are not modelled. */
  rank: number;
  pools: Pool[];
  /** top_pools references CoinGecko listed but did not return: depth cannot be ranked → unresolved (field rule). */
  poolRefsMissing?: number;
}

export type QuoteStatus = "ok" | "no-route" | "no-route-at-exit" | "unavailable";

export interface Quote {
  inputMint: string;
  outputMint: string;
  inRaw: string;
  outRaw: string | null;
  outDecimals: number;
  outUsd: number | null; // display only
  thresholdOut: string | null; // otherAmountThreshold = "worst case you receive"
  routePools: string[]; // routePlan ammKeys
  fetchedAt: string;
  status: QuoteStatus;
  error?: string;
}

/** Result of simulating a Sell (B4). Only a token-specific failure makes a position Stuck; a generic one never does. */
export interface SimulationOutcome {
  kind: "ok" | "token-specific" | "generic";
  message?: string;
}

export type Bucket = "landed" | "sellable" | "thin" | "stuck";

export type ExcludedReason =
  | "unpriced" // CoinGecko lists the token without a price: counted, never priced
  | "unresolved" // a required field is missing (field rule)
  | "model-invalid" // deepest eligible pool's DEX class failed K1b
  | "route-only" // no CoinGecko pool, but a route exists
  | "route-disagrees" // model vs route differ by > 10% at full size
  | "pool-above-price" // the model pool's own price (after fee) is > 10% above CoinGecko's: depth not trusted (K1b tuning)
  | "not-appraised" // no pool data and no route check
  | "other-quote" // only pools quoted in another token
  | "dust" // net < $1
  | "beyond-cap" // ranked past the scan cap (not modelled)
  | "stuck";

export type StuckReason =
  | "no route at this size right now"
  | "no route into the exit asset right now"
  | "no pool data and no route found"
  | "cannot be transferred or sold";

export type RouteBadge = "route-checked" | "checking" | "route check unavailable" | "model only";

export interface Appraisal {
  positionMint: string;
  fraction: number;
  /** CoinGecko appraisal of the amount considered (the struck figure): fraction·balance·price; exit assets ignore fraction. */
  claimUsd: number;
  /** Pre-network-fee proceeds in USD at the model. */
  usd: number;
  /** max(0, usd − networkFeeUsd); exit assets: = claim. */
  netUsd: number;
  networkFeeUsd: number;
  haircut: number | null; // 1 − usd/claim
  /** Model output in the output asset's UI units at this fraction, and at 100% (the route check compares full size). */
  outAmount: number | null;
  outAmountFull: number | null;
  outputMint: string | null;
  outputLabel: "SOL" | "USDC" | "USDT" | null;
  bucket: Bucket | null;
  thinLabel?: "loses" | "almost nothing lands";
  classVerdict: ClassVerdict | null;
  /** Effective class of the model pool (a launchpad pool that has not completed is `curve`). */
  dexClass: DexClass | null;
  eligible: boolean; // in the I5 set (stamp)
  exitAsset: boolean;
  excludedReason?: ExcludedReason;
  stuckReason?: StuckReason;
  pool: Pool | null;
  feeFraction: number | null;
  /** Pool spot price of the sold token in USD (p_pool · price of the other side). */
  spotUsd: number | null;
  /** Zero-size haircut pinned by the unit test: 1 − (1−f)·spot/price. */
  basisHaircut: number | null;
  /** Diagnostic: x′ / reported sold-side reserve (1 on a true constant-product pool). Bench strata, never the figure. */
  anchorRatio: number | null;
  quote?: Quote;
  /** A route quote was supplied for a different exit asset than the current model pool's (e.g. fetched before step 2
   * found a deeper pool): it is dropped, never compared, and the row waits for a fresh check. */
  staleQuote?: boolean;
  /** (modelOut − routeOut)/routeOut at FULL size (does not move with the slider). */
  errorVsQuote?: number | null;
  routeBadge: RouteBadge;
  stale: boolean | null; // last trade > 7 days; null = unknown
}

export interface EmptyAccount {
  account: string;
  program: string;
  lamports: number;
  closable: boolean;
  reason?: string;
}

export interface Band {
  lo: number;
  hi: number;
  benchDate: string | null;
  label: "likely between" | "bench error range" | null;
  pooled: boolean;
  insideError: boolean; // hi reaches the struck claim → no band label printed
}

export interface Line {
  n: number;
  claimUsd: number;
}

export interface SlipSummary {
  fraction: number;
  claimTotalUsd: number;
  landsTotalUsd: number;
  gapUsd: number;
  haircut: number | null;
  gapSplit: { basisUsd: number; sizeUsd: number; staleStratumUsd: number; lastTradeUnknownUsd: number };
  included: number;
  landedAlready: { n: number; usd: number };
  buckets: { sellable: Line; thin: Line; stuck: Line };
  dust: { n: number; claimUsd: number; netUsd: number };
  excluded: Record<Exclude<ExcludedReason, "dust" | "stuck" | "beyond-cap">, Line>;
  couldNotPrice: Line; // sum of the not-in-strike categories (unresolved, model-invalid, route-only, route-disagrees, pool-above-price, not-appraised, other-quote)
  beyondCap: number;
  /** CoinGecko holdings past the balances paging cap (never fetched): counted as "not scanned". */
  notScanned: number;
  cgUnpriced: number;
  routeChecked: { n: number; of: number; modelOnlyUsd: number };
  rentBack: { lamports: number; accounts: number };
  totalScannedClaimUsd: number;
}

export interface MeterEntry {
  at: string;
  endpoint: string; // path family, addresses replaced by {addr}; never a key
  status: number;
  ms: number;
  cached: boolean;
}

export interface Scan {
  address: string;
  positions: Position[];
  beyondCap: number;
  balancesComplete: boolean; // paged to the end of CoinGecko's list
  totalHoldings: number;
  notScanned: number; // totalHoldings − rows fetched (paging cap reached)
  /** Mints CoinGecko listed past the 150-position scan cap (listed, not modelled): never counted as "not priced". */
  beyondCapMints?: string[];
  /** false when the on-chain fee read failed: fees fell back to DEX defaults or unresolved; such a scan is not cached. */
  feesOnchain: boolean;
  /** step 2 (deeper pool list) has run for the top positions and the other-quote ones */
  deepened: boolean;
  /** step-2 candidates past the per-scan target cap (never looked at; their lines are unchanged) */
  deepenSkipped: number;
  meter: { calls: number; entries: MeterEntry[] };
  /** On a cache hit: the CoinGecko calls the ORIGINAL scan made (this request made none). */
  originalCalls?: number;
  fetchedAt: string;
  cached: boolean;
  cacheBackend: "upstash" | "memory";
}

export interface Receipt {
  signature: string;
  kind: "sell" | "reclaim";
  outMint: string;
  predictedOut: string;
  routeQuoteOut?: string;
  landedOut: string;
  networkFeeLamports: number;
  ataRentLamports: number;
  deltaPct: number;
  usd: { predicted: number | null; landed: number | null };
  slot: number;
  time: string;
}

export interface BenchRow {
  wallet: string;
  role: "probe" | "holdout";
  mint: string;
  dexClass: DexClass;
  size: 1 | 0.25;
  outputMint: string;
  modelOut: string;
  quoteOut: string | null;
  modelUsd: number;
  quoteUsd: number | null;
  errSigned: number | null;
  naiveUsd: number;
  haircut: number | null;
  stale: boolean | null;
  noRoute?: boolean;
  quoteUnavailable?: boolean;
  routeOtherPool?: boolean;
  configHash: string;
}

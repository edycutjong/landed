// CoinGecko client — server-only. The official SDK (@coingecko/coingecko-typescript) makes every call; this module
// injects a metered, rate-limited fetch so each real HTTP request (SDK retries included) is limited and logged.
// The key comes from process.env only and is never logged, returned or sent anywhere but CoinGecko (invariant I4).
import { AsyncLocalStorage } from "node:async_hooks";
import Coingecko from "@coingecko/coingecko-typescript";
import { LimiterBusyError, SlidingWindowLimiter } from "./limiter";
import { redisPipeline } from "./upstash";
import type { MeterEntry } from "./types";

/** This entry's share of the key: <= 100 requests per minute (one hackathon key, 500 rpm, shared by four entries). */
const rpmEnv = Math.floor(Number(process.env.LANDED_CG_RPM ?? 100));
export const CG_RPM = Number.isFinite(rpmEnv) && rpmEnv >= 1 ? Math.min(100, rpmEnv) : 100;
/** Addresses per tokens/multi and pools/multi call (K1 ran at 30). */
export const MULTI_BATCH = 30;
export const BALANCES_PER_PAGE = 100;
/** Balances are paged to the end of CoinGecko's list only to separate "beyond the scan cap" from "not priced". */
export const BALANCES_MAX_PAGES = 10;

const limiter = new SlidingWindowLimiter(CG_RPM, 60_000);
/** When Upstash (the shared counter) is unreachable, each instance also holds itself to a quarter of the budget, so a
 * few concurrent instances cannot multiply the app's rate on the shared key (a2a r03). */
const fallbackLimiter = new SlidingWindowLimiter(Math.max(1, Math.floor(CG_RPM / 4)), 60_000);

/** Per-scan meter: requests made inside `withMeter` are also recorded on that scan's own list (concurrency-safe). */
const scanMeter = new AsyncLocalStorage<MeterEntry[]>();
export async function withMeter<T>(fn: () => Promise<T>): Promise<{ result: T; entries: MeterEntry[] }> {
  const entries: MeterEntry[] = [];
  try {
    const result = await scanMeter.run(entries, fn);
    return { result, entries };
  } catch (e) {
    // the calls made before the failure still happened: hand them to the caller with the error
    throw Object.assign(e instanceof Error ? e : new Error(String(e)), { meterEntries: entries });
  }
}

/** This app's monthly CoinGecko call budget (K0: 100,000 = 75,000 build + 25,000 judging-week reserve). Counted from
 * this app's own calls in Upstash (`landed:rl:cg:mo:<YYYY-MM>`); past it the app says so and stops — never a canned wallet. */
const monthlyEnv = Math.floor(Number(process.env.LANDED_CG_MONTHLY ?? 100_000));
export const CG_MONTHLY = Number.isFinite(monthlyEnv) && monthlyEnv >= 1 ? monthlyEnv : 100_000;
/** The longest one CoinGecko call may wait for a rate slot: the routes must answer inside their 60 s function limit. */
export const CG_MAX_WAIT_MS = 8_000;

export class RateBudgetError extends Error {
  constructor(readonly scope: "minute" | "month" = "minute") {
    super(
      scope === "month"
        ? "This app's CoinGecko budget for the month is spent, so it cannot fetch new data. Cached slips still open."
        : "CoinGecko rate budget for this app is spent for this minute (the key is shared). Try again in a minute.",
    );
  }
}

/** The SDK wraps an error thrown by the injected fetch as APIConnectionError({ cause }): look through the cause chain. */
export function budgetErrorOf(e: unknown): RateBudgetError | null {
  for (let x: unknown = e, i = 0; x && i < 5; x = (x as { cause?: unknown }).cause, i++) if (x instanceof RateBudgetError) return x;
  return null;
}

// ---- call meter: every request this process made (endpoint family only; no key, no address) ----
const RING = 20;
const meterState = { calls: 0, entries: [] as MeterEntry[], waitedMs: 0, crossInstanceWaits: 0 };

export function endpointFamily(url: string): string {
  let path = url;
  try {
    path = new URL(url).pathname;
  } catch {
    /* already a path */
  }
  // any long path segment (an address, or a comma list of them) becomes {addr}: the meter never holds an address
  return path
    .replace(/^\/api\/v3/, "")
    .split("/")
    .map((seg) => (seg.length >= 25 ? "{addr}" : seg))
    .join("/");
}

export function meterSnapshot(): { calls: number; entries: MeterEntry[]; waitedMs: number; crossInstanceWaits: number } {
  return { calls: meterState.calls, entries: [...meterState.entries], waitedMs: meterState.waitedMs, crossInstanceWaits: meterState.crossInstanceWaits };
}

/** Calls made since `mark` (a value returned earlier by meterSnapshot().calls). */
export const callsSince = (mark: number) => meterState.calls - mark;

function record(entry: MeterEntry) {
  scanMeter.getStore()?.push(entry);
  meterState.calls++;
  meterState.entries.push(entry);
  if (meterState.entries.length > RING) meterState.entries.shift();
}

/** Once the budget is found spent, every call in this instance fails at once until this time (no stampede, and the
 * SDK's own retries of the thrown error return immediately instead of waiting again). */
let spentUntil = 0;
let spentScope: "minute" | "month" = "minute";

const monthKey = (now: number) => new Date(now).toISOString().slice(0, 7);

/** Cross-instance budget: a per-minute counter (and this app's monthly counter) in Upstash, shared by this app's
 * instances. If the minute is spent and the next one starts within CG_MAX_WAIT_MS, wait for it once; otherwise fail
 * closed at once (the key is shared by four entries — never overspend it, and answer inside the function limit). */
async function crossInstanceGate(): Promise<void> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const now = Date.now();
    const minute = Math.floor(now / 60_000);
    const r = await redisPipeline([
      ["INCR", `landed:rl:cg:${minute}`],
      ["EXPIRE", `landed:rl:cg:${minute}`, 120],
      ["GET", `landed:rl:cg:${minute - 1}`],
      ["INCR", `landed:rl:cg:mo:${monthKey(now)}`],
      ["EXPIRE", `landed:rl:cg:mo:${monthKey(now)}`, 40 * 86_400],
    ]);
    if (!r) {
      // Upstash unreachable: a quarter of the budget per instance (the in-process limiter alone would allow N × 100)
      try {
        meterState.waitedMs += await fallbackLimiter.acquire(CG_MAX_WAIT_MS);
      } catch (e) {
        if (e instanceof LimiterBusyError) throw new RateBudgetError("minute");
        throw e;
      }
      return;
    }
    if (Number(r[3]) > CG_MONTHLY) {
      meterState.crossInstanceWaits++;
      spentUntil = Date.now() + 60_000; // re-checked each minute (the budget can be raised by env)
      spentScope = "month";
      throw new RateBudgetError("month");
    }
    // sliding-window estimate across the minute boundary: this minute + the unexpired share of the last one, so 100 at
    // :59.9 and 100 at :00.1 cannot both pass (a fixed window alone allows 2 × CG_RPM in a rolling minute)
    const elapsed = (now - minute * 60_000) / 60_000;
    if (Number(r[0]) + Number(r[2] ?? 0) * (1 - elapsed) <= CG_RPM) return;
    meterState.crossInstanceWaits++;
    const toNext = (minute + 1) * 60_000 - Date.now() + 50;
    if (attempt === 0 && toNext <= CG_MAX_WAIT_MS) {
      await new Promise((res) => setTimeout(res, toNext));
      continue;
    }
    spentUntil = (minute + 1) * 60_000;
    spentScope = "minute";
    throw new RateBudgetError("minute");
  }
  spentUntil = (Math.floor(Date.now() / 60_000) + 1) * 60_000;
  spentScope = "minute";
  throw new RateBudgetError("minute");
}

const meteredFetch: typeof fetch = async (input, init) => {
  if (Date.now() < spentUntil) throw new RateBudgetError(spentScope);
  try {
    meterState.waitedMs += await limiter.acquire(CG_MAX_WAIT_MS);
  } catch (e) {
    if (e instanceof LimiterBusyError) throw new RateBudgetError("minute");
    throw e;
  }
  await crossInstanceGate();
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const t0 = performance.now();
  try {
    const res = await fetch(input, { ...init, cache: "no-store" });
    record({ at: new Date().toISOString(), endpoint: endpointFamily(url), status: res.status, ms: Math.round(performance.now() - t0), cached: false });
    return res;
  } catch (err) {
    record({ at: new Date().toISOString(), endpoint: endpointFamily(url), status: 0, ms: Math.round(performance.now() - t0), cached: false });
    throw err;
  }
};

let client: Coingecko | null = null;
export function cg(): Coingecko {
  if (client) return client;
  const key = process.env.COINGECKO_API_KEY;
  if (!key) throw new Error("COINGECKO_API_KEY is not set (server env)");
  client = new Coingecko({
    proAPIKey: key,
    environment: "pro",
    baseURL: process.env.COINGECKO_BASE_URL || undefined,
    fetch: meteredFetch,
    maxRetries: 2, // the SDK backs off on 429/5xx; each retry passes through the limiter and the meter
    timeout: 20_000,
  });
  return client;
}

// ---- the calls the product makes (architecture "Data flow for one scan") ----

export type BalanceRow = {
  address: string;
  balance: string | null;
  balance_raw: string;
  coingecko_coin_id: string | null;
  decimals: number;
  name: string;
  network: string;
  price_usd: string | null;
  symbol: string;
  token_type: string;
  total_reserve_in_usd: string | null;
  value_usd: string | null;
};

export interface BalancesResult {
  rows: BalanceRow[];
  totalHoldings: number;
  totalValueUsd: string | null;
  pages: number;
  /** true when paging reached the end of CoinGecko's list (needed before counting "not priced" vs "not scanned"). */
  complete: boolean;
}

/** Step 1: GET /onchain/wallets/{address}/balances?networks=solana, sorted by value desc, paged to the end (≤ 10 pages). */
export async function getBalances(address: string, maxPages = BALANCES_MAX_PAGES): Promise<BalancesResult> {
  // page 1 tells the total; the remaining pages (≤ maxPages) are fetched in parallel, rows kept in page order
  const fetchPage = (page: number) =>
    cg().onchain.wallets.balances.get(address, { networks: "solana", sort: "value_usd_desc", per_page: BALANCES_PER_PAGE, page });
  const first = await fetchPage(1);
  const a1 = first.data.attributes;
  const total = a1.total_holdings;
  const pageCount = (a1.balances ?? []).length < BALANCES_PER_PAGE ? 1 : Math.min(maxPages, Math.max(1, Math.ceil(total / BALANCES_PER_PAGE)));
  const rest = await Promise.all(Array.from({ length: pageCount - 1 }, (_, i) => fetchPage(i + 2)));
  const rows: BalanceRow[] = [];
  let totalValue: string | null = a1.total_value_usd ?? null;
  for (const r of [first, ...rest]) {
    const a = r.data.attributes;
    totalValue = a.total_value_usd ?? totalValue;
    rows.push(...((a.balances ?? []).filter((b) => b.network === "solana") as BalanceRow[]));
  }
  return { rows, totalHoldings: total, totalValueUsd: totalValue, pages: pageCount, complete: rows.length >= total };
}

function chunk<T>(xs: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

/** JSON:API resource as CoinGecko's on-chain endpoints return it. */
export type Resource = { id: string; type: string; attributes: Record<string, unknown>; relationships?: Record<string, { data: { id: string; type: string } | null }> };

/** Step 3: tokens/multi with top pools, per-side reserves and inactive sources (K1: required for idle tokens). */
export async function getTokensMulti(mints: string[]): Promise<{ data: Resource[]; included: Resource[] }> {
  const rs = await Promise.all(
    chunk([...new Set(mints)], MULTI_BATCH).map(
      (c) =>
        cg().onchain.networks.tokens.multi.getAddresses(c.join(","), {
          network: "solana",
          include: "top_pools",
          include_composition: true,
          include_inactive_source: true,
        }) as unknown as Promise<{ data?: Resource[]; included?: Resource[] }>,
    ),
  );
  return { data: rs.flatMap((r) => r.data ?? []), included: rs.flatMap((r) => r.included ?? []) };
}

/** Step 4: pools/multi with DEX, composition (reserves) and launchpad details. */
export async function getPoolsMulti(pools: string[]): Promise<{ data: Resource[]; included: Resource[] }> {
  const rs = await Promise.all(
    chunk([...new Set(pools)], MULTI_BATCH).map(
      (c) =>
        cg().onchain.networks.pools.multi.getAddresses(c.join(","), {
          network: "solana",
          include: "dex,base_token,quote_token",
          include_composition: true,
        }) as unknown as Promise<{ data?: Resource[]; included?: Resource[] }>,
    ),
  );
  return { data: rs.flatMap((r) => r.data ?? []), included: rs.flatMap((r) => r.included ?? []) };
}

/** Step 2: the deeper pool list of one token (reserve_in_usd only; new pools go through getPoolsMulti for reserves). */
export async function getTokenPools(mint: string): Promise<{ data: Resource[] }> {
  const r = (await cg().onchain.networks.tokens.pools.get(mint, {
    network: "solana",
    include_inactive_source: true,
    include: "dex,base_token,quote_token",
  })) as unknown as { data?: Resource[] };
  return { data: r.data ?? [] };
}

/** GET /key — account-wide (shared by four entries); never attributed to one scan. */
export async function getKeyUsage() {
  return cg().key.get();
}

/** Tests only: forget a spent budget seen earlier in this process. */
export function _resetBudgetState() {
  spentUntil = 0;
  spentScope = "minute";
}

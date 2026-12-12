// Server-only scan (architecture "Data flow for one scan"). scanWallet = steps 1, 3, 4 + the on-chain fee read: what
// the slip paints from. deepenScan = step 2, run after the paint: the deeper pool list of the top 5 positions by claim
// and of every position whose pools have no SOL/USDC/USDT side (tokens/multi returns one top pool per token; a deeper
// eligible pool replaces it). Both cache 10 minutes per address (salted hash); `fresh` bypasses the cache.
import { getBalances, getPoolsMulti, getTokenPools, getTokensMulti, withMeter, type Resource } from "./cg";
import { buildPositions, SCAN_CAP, toPool } from "./normalize";
import { readOnchainFees, rpcConnection } from "./pool-fee-rpc";
import { cacheGet, cacheSet, SCAN_TTL_SECONDS } from "./scan-cache";
import { isExitAsset, isExitQuote } from "./mints";
import type { DecodedFee } from "./pool-fee";
import type { MeterEntry, Pool, Position, Scan } from "./types";

const strip = (id: string) => id.replace(/^solana_/, "");
export const DEEPEN_TOP_N = 5;
const DEEPEN_MAX_TARGETS = 20;

type Cached = Omit<Scan, "address" | "cached" | "cacheBackend">; // the address is never stored in the cache value

function fromCache(address: string, value: Cached, fetchedAt: string, backend: "upstash" | "memory"): Scan {
  // a cache hit made no CoinGecko call: its meter is empty; the original scan's calls are not this request's
  return { ...value, address, fetchedAt, cached: true, cacheBackend: backend, originalCalls: value.originalCalls ?? value.meter.calls, meter: { calls: 0, entries: [] } };
}

/** Cache a scan for what is left of its 10 minutes (a deepened scan keeps its original fetch time and expiry). */
export async function store(scan: Scan, now = Date.now()): Promise<Scan> {
  if (!scan.feesOnchain) return { ...scan, cacheBackend: "memory" }; // a degraded scan is never cached
  const ttl = Math.floor(SCAN_TTL_SECONDS - (now - Date.parse(scan.fetchedAt)) / 1000);
  if (ttl < 1) return scan;
  const { address, cached: _c, cacheBackend: _b, ...value } = scan;
  void _c;
  void _b;
  return { ...scan, cacheBackend: await cacheSet<Cached>("scan", address, value, scan.fetchedAt, ttl, now) };
}

/** True when every pool fee came from CoinGecko or on-chain state (a labelled default degrades the scan). */
export const allFeesOnchain = (positions: Position[]) => !positions.some((p) => p.pools.some((pl) => pl.feeSource === "dex-default"));

async function fees(poolAddresses: string[]): Promise<{ fees: Map<string, DecodedFee>; owners: Map<string, string>; ok: boolean }> {
  if (!poolAddresses.length) return { fees: new Map(), owners: new Map(), ok: true };
  try {
    const r = await readOnchainFees(rpcConnection(), poolAddresses);
    return { fees: r.fees, owners: new Map(r.accounts.map((a) => [a.address, a.owner])), ok: true };
  } catch {
    return { fees: new Map(), owners: new Map(), ok: false };
  }
}

async function poolsWithMigrations(addresses: string[]): Promise<Resource[]> {
  if (!addresses.length) return [];
  const known = new Set(addresses);
  const first = await getPoolsMulti(addresses);
  const migrated = first.data
    .map((p) => (p.attributes.launchpad_details as { migrated_destination_pool_address?: string } | null)?.migrated_destination_pool_address)
    .filter((a): a is string => !!a && !known.has(a));
  return migrated.length ? [...first.data, ...(await getPoolsMulti(migrated)).data] : first.data;
}

/** Single flight per instance (a2a r03): concurrent cold requests for one address share one pipeline. */
const inflight = new Map<string, Promise<Scan>>();

export async function scanWallet(address: string, opts: { fresh?: boolean } = {}): Promise<Scan> {
  if (!opts.fresh) {
    const hit = await cacheGet<Cached>("scan", address);
    if (hit) return fromCache(address, hit.value, hit.fetchedAt, hit.backend);
    const running = inflight.get(address);
    if (running) return running;
  }
  const p = scanFresh(address);
  if (!opts.fresh) {
    inflight.set(address, p);
    p.finally(() => inflight.delete(address)).catch(() => undefined);
  }
  return p;
}

async function scanFresh(address: string): Promise<Scan> {
  const fetchedAt = new Date().toISOString();
  const { result, entries } = await withMeter(async () => {
    const balances = await getBalances(address);
    const merged = buildPositions({ balances: balances.rows, tokens: { data: [], included: [] }, pools: { data: [] } });
    const mints = merged.positions.filter((p) => !isExitAsset(p.mint) && p.priceUsd !== null).map((p) => p.mint);
    const tokens = mints.length ? await getTokensMulti(mints) : { data: [], included: [] };
    const poolIds = [...new Set(tokens.included.filter((r) => r.type === "pool").map((r) => strip(r.id)))];
    // the fee read needs only pool addresses (known from step 3): run it beside pools/multi, then read any pool a
    // migration added
    const [pools, f0] = await Promise.all([poolsWithMigrations(poolIds), fees(poolIds)]);
    const extra = pools.map((p) => p.attributes.address as string).filter((a) => !f0.fees.has(a) && !f0.owners.has(a));
    const f1 = extra.length ? await fees(extra) : { fees: new Map(), owners: new Map(), ok: true };
    const f = { fees: new Map([...f0.fees, ...f1.fees]), owners: new Map([...f0.owners, ...f1.owners]), ok: f0.ok && f1.ok };
    const built = buildPositions({ balances: balances.rows, tokens, pools: { data: pools }, fees: f.fees, owners: f.owners, scanCap: SCAN_CAP });
    return { balances, built, feesOk: f.ok };
  });
  const { balances, built, feesOk } = result;
  return store({
    address,
    positions: built.positions,
    beyondCap: built.beyondCap,
    beyondCapMints: [...new Set(balances.rows.map((r) => (r.token_type === "native" ? "" : r.address)))].filter((m) => m && !built.positions.some((p) => p.mint === m)),
    balancesComplete: balances.complete,
    totalHoldings: balances.totalHoldings,
    notScanned: Math.max(0, balances.totalHoldings - balances.rows.length),
    feesOnchain: feesOk && allFeesOnchain(built.positions),
    deepened: false,
    deepenSkipped: 0,
    meter: { calls: entries.length, entries },
    fetchedAt,
    cached: false,
    cacheBackend: "memory",
  });
}

/**
 * Which positions step 2 looks at: the top N priced non-exit positions by claim, then every priced position whose pools
 * have no SOL/USDC/USDT side or that came back with no pool at all, by claim, up to the per-scan cap.
 */
export function deepenTargets(positions: Position[], topN = DEEPEN_TOP_N): { targets: Position[]; skipped: number } {
  const priced = positions.filter((p) => !isExitAsset(p.mint) && p.priceUsd !== null && (p.claimUsd ?? 0) > 0);
  const byClaim = [...priced].sort((a, b) => (b.claimUsd ?? 0) - (a.claimUsd ?? 0));
  const hasExit = (p: Position) => p.pools.some((pl) => isExitQuote(pl.baseMint === p.mint ? pl.quoteMint : pl.baseMint));
  const wanted = new Map<string, Position>();
  for (const p of byClaim.slice(0, topN)) wanted.set(p.mint, p);
  for (const p of byClaim) if (!hasExit(p)) wanted.set(p.mint, p);
  const all = [...wanted.values()];
  return { targets: all.slice(0, DEEPEN_MAX_TARGETS), skipped: Math.max(0, all.length - DEEPEN_MAX_TARGETS) };
}

export async function deepenScan(scan: Scan, now = Date.now()): Promise<Scan> {
  if (scan.deepened) return scan;
  const positions = scan.positions.map((p) => ({ ...p, pools: [...p.pools] }));
  const { targets, skipped } = deepenTargets(positions);
  const attach = (mint: string, pool: Pool) => {
    const pos = positions.find((p) => p.mint === mint);
    if (pos && !pos.pools.some((x) => x.address === pool.address)) pos.pools.push(pool);
  };
  const work = async (): Promise<boolean> => {
    const wanted = new Map<string, string[]>(); // pool → mints
    for (const t of targets) {
      const known = new Set(t.pools.map((p) => p.address));
      const list = await getTokenPools(t.mint);
      for (const r of list.data) {
        const base = strip(r.relationships?.base_token?.data?.id ?? "");
        const quote = strip(r.relationships?.quote_token?.data?.id ?? "");
        const other = base === t.mint ? quote : quote === t.mint ? base : null;
        const addr = (r.attributes.address as string) ?? strip(r.id);
        if (!other || !isExitQuote(other) || known.has(addr)) continue;
        wanted.set(addr, [...(wanted.get(addr) ?? []), t.mint]);
      }
    }
    if (!wanted.size) return true;
    const res = await poolsWithMigrations([...wanted.keys()]);
    const f = await fees(res.map((p) => p.attributes.address as string));
    if (!f.ok) return false; // new pools without on-chain fees would degrade the scan: keep the painted one instead
    const byAddr = new Map(res.map((r) => [strip(r.id), r]));
    for (const [addr, mints] of wanted) {
      const pool = toPool(byAddr.get(addr), undefined, f.fees, f.owners);
      if (!pool) {
        // listed by CoinGecko as a deeper eligible pool but not returned: depth cannot be ranked → unresolved
        for (const m of mints) {
          const pos = positions.find((p) => p.mint === m);
          if (pos) pos.poolRefsMissing = (pos.poolRefsMissing ?? 0) + 1;
        }
        continue;
      }
      for (const m of mints) attach(m, pool);
      const dest = pool.launchpad?.completed ? pool.launchpad.migratedTo : null;
      const d = dest ? toPool(byAddr.get(dest), undefined, f.fees, f.owners) : null;
      if (d) for (const m of mints) attach(m, d); // a missing destination is caught by the model (missingMigration)
    }
    return true;
  };
  let entries: MeterEntry[] = [];
  let ok = false;
  try {
    const r = await withMeter(work);
    entries = r.entries;
    ok = r.result;
  } catch (e) {
    entries = (e as { meterEntries?: MeterEntry[] }).meterEntries ?? [];
    ok = false; // CoinGecko or RPC failed during step 2: the painted scan stands, marked not deepened
  }
  return store(
    {
      ...scan,
      positions: ok ? positions : scan.positions,
      deepened: ok,
      feesOnchain: scan.feesOnchain && (!ok || allFeesOnchain(positions)),
      deepenSkipped: ok ? skipped : 0,
      // a2a r03: the painted prices still came from the cache (fetchedAt is unchanged), so the slip keeps its "cached"
      // tag even when step 2 made new calls; meter.calls counts this request's calls, originalCalls the slip's total.
      cached: scan.cached,
      originalCalls: scan.cached ? (scan.originalCalls ?? 0) + entries.length : undefined,
      meter: { calls: scan.meter.calls + entries.length, entries: [...scan.meter.entries, ...entries] },
    },
    now,
  );
}

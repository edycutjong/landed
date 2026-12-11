// Server-only scan (architecture "Data flow for one scan"). scanWallet = steps 1, 3, 4 + the on-chain fee read: what
// the slip paints from. deepenScan = step 2, run after the paint: the deeper pool list of the top 5 positions by claim
// and of every position whose pools have no SOL/USDC/USDT side (tokens/multi returns one top pool per token; a deeper
// eligible pool replaces it). Both cache 10 minutes per address (salted hash); `fresh` bypasses the cache.
import { getBalances, getPoolsMulti, getTokenPools, getTokensMulti, withMeter, type Resource } from "./cg";
import { buildPositions, SCAN_CAP, toPool } from "./normalize";
import { readOnchainFees, rpcConnection } from "./pool-fee-rpc";
import { cacheGet, cacheSet } from "./scan-cache";
import { isExitAsset, isExitQuote } from "./mints";
import type { DecodedFee } from "./pool-fee";
import type { MeterEntry, Position, Scan } from "./types";

const strip = (id: string) => id.replace(/^solana_/, "");
export const DEEPEN_TOP_N = 5;
const DEEPEN_MAX_TARGETS = 20;

type Cached = Omit<Scan, "address" | "cached" | "cacheBackend">; // the address is never stored in the cache value

function fromCache(address: string, value: Cached, fetchedAt: string, backend: "upstash" | "memory"): Scan {
  // a cache hit made no CoinGecko call: its meter is empty; the original scan's calls are not this request's
  return { ...value, address, fetchedAt, cached: true, cacheBackend: backend, meter: { calls: 0, entries: [] } };
}

async function store(scan: Scan): Promise<Scan> {
  if (!scan.feesOnchain) return { ...scan, cacheBackend: "memory" }; // a degraded scan is never cached
  const { address, cached: _c, cacheBackend: _b, ...value } = scan;
  void _c;
  void _b;
  return { ...scan, cacheBackend: await cacheSet<Cached>("scan", address, value, scan.fetchedAt) };
}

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

export async function scanWallet(address: string, opts: { fresh?: boolean } = {}): Promise<Scan> {
  if (!opts.fresh) {
    const hit = await cacheGet<Cached>("scan", address);
    if (hit) return fromCache(address, hit.value, hit.fetchedAt, hit.backend);
  }
  const fetchedAt = new Date().toISOString();
  const { result, entries } = await withMeter(async () => {
    const balances = await getBalances(address);
    const merged = buildPositions({ balances: balances.rows, tokens: { data: [], included: [] }, pools: { data: [] } });
    const mints = merged.positions.filter((p) => !isExitAsset(p.mint) && p.priceUsd !== null).map((p) => p.mint);
    const tokens = mints.length ? await getTokensMulti(mints) : { data: [], included: [] };
    const poolIds = [...new Set(tokens.included.filter((r) => r.type === "pool").map((r) => strip(r.id)))];
    const pools = await poolsWithMigrations(poolIds);
    const f = await fees(pools.map((p) => p.attributes.address as string));
    const built = buildPositions({ balances: balances.rows, tokens, pools: { data: pools }, fees: f.fees, owners: f.owners, scanCap: SCAN_CAP });
    return { balances, built, feesOk: f.ok };
  });
  const { balances, built, feesOk } = result;
  return store({
    address,
    positions: built.positions,
    beyondCap: built.beyondCap,
    balancesComplete: balances.complete,
    totalHoldings: balances.totalHoldings,
    notScanned: Math.max(0, balances.totalHoldings - balances.rows.length),
    feesOnchain: feesOk,
    deepened: false,
    meter: { calls: entries.length, entries },
    fetchedAt,
    cached: false,
    cacheBackend: "memory",
  });
}

/** Which positions step 2 looks at: top N priced non-exit positions by claim ∪ positions with pools but no eligible pool. */
export function deepenTargets(positions: Position[], topN = DEEPEN_TOP_N): Position[] {
  const priced = positions.filter((p) => !isExitAsset(p.mint) && p.priceUsd !== null && (p.claimUsd ?? 0) > 0);
  const top = [...priced].sort((a, b) => (b.claimUsd ?? 0) - (a.claimUsd ?? 0)).slice(0, topN);
  const noExit = priced.filter((p) => p.pools.length > 0 && !p.pools.some((pl) => isExitQuote(pl.baseMint === p.mint ? pl.quoteMint : pl.baseMint)));
  const out = new Map<string, Position>();
  for (const p of [...top, ...noExit]) if (out.size < DEEPEN_MAX_TARGETS) out.set(p.mint, p);
  return [...out.values()];
}

export async function deepenScan(scan: Scan): Promise<Scan> {
  if (scan.deepened) return scan;
  const positions = scan.positions.map((p) => ({ ...p, pools: [...p.pools] }));
  const work = async (): Promise<boolean> => {
    const targets = deepenTargets(positions);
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
    const byAddr = new Map(res.map((r) => [strip(r.id), r]));
    for (const [addr, mints] of wanted) {
      const pool = toPool(byAddr.get(addr), undefined, f.fees, f.owners);
      if (!pool) continue;
      for (const m of mints) {
        positions.find((p) => p.mint === m)?.pools.push(pool);
      }
      const dest = pool.launchpad?.completed ? pool.launchpad.migratedTo : null;
      const d = dest ? toPool(byAddr.get(dest), undefined, f.fees, f.owners) : null;
      if (d) for (const m of mints) positions.find((p) => p.mint === m)?.pools.push(d);
    }
    return f.ok; // new pools without on-chain fees would degrade the scan: keep the painted one instead
  };
  let entries: MeterEntry[] = [];
  let ok = false;
  try {
    const r = await withMeter(work);
    entries = r.entries;
    ok = r.result;
  } catch {
    ok = false; // CoinGecko or RPC failed during step 2: the painted scan stands, marked not deepened
  }
  return store({
    ...scan,
    positions: ok ? positions : scan.positions,
    deepened: ok,
    meter: { calls: scan.meter.calls + entries.length, entries: [...scan.meter.entries, ...entries] },
  });
}

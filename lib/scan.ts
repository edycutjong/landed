// Server-only scan (architecture "Data flow for one scan", steps 1, 3 and 4): CoinGecko balances → tokens/multi with top
// pools → pools/multi (DEX, composition, launchpad) → on-chain fee state → typed positions. Cached 10 minutes per
// address (salted hash); `fresh: true` bypasses the cache (the Sell sheet and the K3 CLI).
import { getBalances, getPoolsMulti, getTokensMulti, meterSnapshot } from "./cg";
import { buildPositions, SCAN_CAP } from "./normalize";
import { readOnchainFees, rpcConnection } from "./pool-fee-rpc";
import { cacheGet, cacheSet } from "./scan-cache";
import { isExitAsset } from "./mints";
import type { DecodedFee } from "./pool-fee";
import type { Scan } from "./types";

const strip = (id: string) => id.replace(/^solana_/, "");

export async function scanWallet(address: string, opts: { fresh?: boolean } = {}): Promise<Scan> {
  if (!opts.fresh) {
    const hit = await cacheGet<Scan>("scan", address);
    if (hit) return { ...hit.value, cached: true, fetchedAt: hit.fetchedAt, cacheBackend: hit.backend };
  }
  const mark = meterSnapshot().calls;
  const fetchedAt = new Date().toISOString();

  const balances = await getBalances(address);
  // model the top SCAN_CAP positions; exit assets need no pools
  const merged = buildPositions({ balances: balances.rows, tokens: { data: [], included: [] }, pools: { data: [] } });
  const mints = merged.positions.filter((p) => !isExitAsset(p.mint) && p.priceUsd !== null).map((p) => p.mint);

  const tokens = mints.length ? await getTokensMulti(mints) : { data: [], included: [] };
  const poolIds = new Set(tokens.included.filter((r) => r.type === "pool").map((r) => strip(r.id)));
  let pools = poolIds.size ? await getPoolsMulti([...poolIds]) : { data: [], included: [] };
  const migrated = pools.data
    .map((p) => (p.attributes.launchpad_details as { migrated_destination_pool_address?: string } | null)?.migrated_destination_pool_address)
    .filter((a): a is string => !!a && !poolIds.has(a));
  if (migrated.length) {
    const extra = await getPoolsMulti(migrated);
    pools = { data: [...pools.data, ...extra.data], included: [...pools.included, ...extra.included] };
  }

  // fee state over RPC; if the RPC fails, fees fall back to labelled DEX defaults or leave the position unresolved
  let fees = new Map<string, DecodedFee>();
  let owners = new Map<string, string>();
  try {
    const r = await readOnchainFees(rpcConnection(), pools.data.map((p) => p.attributes.address as string));
    fees = r.fees;
    owners = new Map(r.accounts.map((a) => [a.address, a.owner]));
  } catch {
    /* recorded in the scan as feesOnchain: false */
  }

  const built = buildPositions({ balances: balances.rows, tokens, pools, fees, owners, scanCap: SCAN_CAP });
  const m = meterSnapshot();
  const scan: Scan = {
    address,
    positions: built.positions,
    beyondCap: built.beyondCap,
    balancesComplete: balances.complete,
    meter: { calls: m.calls - mark, entries: m.entries.slice(-(m.calls - mark)) },
    fetchedAt,
    cached: false,
    cacheBackend: "memory",
  };
  scan.cacheBackend = await cacheSet("scan", address, scan, fetchedAt);
  return scan;
}

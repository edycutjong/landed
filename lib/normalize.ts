// CoinGecko JSON → Position / Pool. Pure. Field rule (architecture step 3): a missing number stays null — it is never
// read as zero. The model then marks such a position "unresolved"; only a reported 0 is a zero reserve.
import { dexClassOf } from "./dex-class";
import { resolveFee, type DecodedFee } from "./pool-fee";
import { NATIVE_SOL } from "./mints";
import type { Pool, Position } from "./types";
import type { BalanceRow, Resource } from "./cg";

export const SCAN_CAP = 150;

/** "1.5" → 1.5; null / "" / NaN → null. Never coerces a missing value to 0. */
export function num(x: unknown): number | null {
  if (x === null || x === undefined || x === "") return null;
  const n = typeof x === "number" ? x : Number(x);
  return Number.isFinite(n) ? n : null;
}

const strip = (id: string | undefined | null) => (id ?? "").replace(/^solana_/, "");

/** Pool from a pools/multi resource, filled from the tokens/multi included copy where pools/multi lacks a field. */
export function toPool(
  primary: Resource | undefined,
  secondary: Resource | undefined,
  fees?: ReadonlyMap<string, DecodedFee>,
  owners?: ReadonlyMap<string, string>,
): Pool | null {
  const r = primary ?? secondary;
  if (!r) return null;
  const a = { ...(secondary?.attributes ?? {}), ...stripNulls(primary?.attributes ?? {}) } as Record<string, unknown>;
  const rel = primary?.relationships ?? secondary?.relationships ?? {};
  const address = (a.address as string) ?? strip(r.id);
  const dex = strip(rel.dex?.data?.id) || null;
  const baseMint = strip(rel.base_token?.data?.id);
  const quoteMint = strip(rel.quote_token?.data?.id);
  if (!address || !baseMint || !quoteMint) return null;
  const lp = a.launchpad_details as { completed?: boolean; migrated_destination_pool_address?: string | null } | null | undefined;
  const fee = resolveFee({ address, dex: dex ?? "", feePct: num(a.pool_fee_percentage) }, fees, owners?.get(address));
  return {
    address,
    dex: dex ?? "unknown",
    dexClass: dexClassOf(dex, owners?.get(address)),
    name: (a.name as string) ?? (a.pool_name as string) ?? null,
    baseMint,
    quoteMint,
    baseReserve: num(a.base_token_balance),
    quoteReserve: num(a.quote_token_balance),
    spotQuotePerBase: num(a.base_token_price_quote_token),
    spotBasePerQuote: num(a.quote_token_price_base_token),
    basePriceUsd: num(a.base_token_price_usd),
    quotePriceUsd: num(a.quote_token_price_usd),
    reserveUsd: num(a.reserve_in_usd),
    feePct: fee.pct,
    feeSource: fee.source,
    lastTradeAt: num(a.last_trade_timestamp),
    launchpad: lp && typeof lp.completed === "boolean" ? { completed: lp.completed, migratedTo: lp.migrated_destination_pool_address ?? null } : null,
  };
}

function stripNulls(o: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined));
}

export interface PositionsInput {
  balances: BalanceRow[]; // CoinGecko order: value_usd desc
  tokens: { data: Resource[]; included: Resource[] };
  pools: { data: Resource[] };
  fees?: ReadonlyMap<string, DecodedFee>;
  owners?: ReadonlyMap<string, string>;
  scanCap?: number;
}

/**
 * Rows are merged by mint first (I6: identity is the mint, so a mint can never appear as two positions — the recorded
 * wallets have no duplicate rows, but nothing in the API contract promises one row per mint). The scan cap applies to
 * merged positions.
 */
export function buildPositions(input: PositionsInput): { positions: Position[]; beyondCap: number; totalPositions: number } {
  const cap = input.scanCap ?? SCAN_CAP;
  const merged = new Map<string, Position>();
  for (const b of input.balances) {
    if (b.network !== "solana") continue;
    const mint = b.token_type === "native" ? NATIVE_SOL : b.address;
    const balance = num(b.balance) ?? Number(b.balance_raw) / 10 ** b.decimals;
    const prev = merged.get(mint);
    if (prev) {
      prev.balanceRaw = (BigInt(prev.balanceRaw) + BigInt(b.balance_raw)).toString();
      prev.balance += balance;
      const v = num(b.value_usd);
      prev.claimUsd = prev.claimUsd === null || v === null ? (prev.priceUsd !== null ? prev.balance * prev.priceUsd : null) : prev.claimUsd + v;
      continue;
    }
    merged.set(mint, {
      mint,
      symbol: b.symbol,
      name: b.name,
      decimals: b.decimals,
      tokenType: b.token_type === "native" ? "native" : "non_native",
      balanceRaw: b.balance_raw,
      balance,
      priceUsd: num(b.price_usd),
      claimUsd: num(b.value_usd),
      cgCoinId: b.coingecko_coin_id ?? null,
      lastTradeAt: null,
      rank: merged.size,
      pools: [],
    });
  }
  const all = [...merged.values()];
  all.forEach((p, i) => (p.rank = i));

  const tokenAttr = new Map(input.tokens.data.map((t) => [strip(t.id), t]));
  const includedPools = new Map(input.tokens.included.filter((r) => r.type === "pool").map((r) => [strip(r.id), r]));
  const multiPools = new Map(input.pools.data.map((r) => [strip(r.id), r]));
  const poolCache = new Map<string, Pool | null>();
  const poolOf = (addr: string) => {
    if (!poolCache.has(addr)) poolCache.set(addr, toPool(multiPools.get(addr), includedPools.get(addr), input.fees, input.owners));
    return poolCache.get(addr) ?? null;
  };

  for (const p of all.slice(0, cap)) {
    const t = tokenAttr.get(p.mint);
    if (!t) continue;
    p.lastTradeAt = num(t.attributes.last_trade_timestamp);
    const top = (t.relationships?.top_pools?.data as unknown as { id: string }[] | undefined) ?? [];
    const seen = new Set<string>();
    for (const ref of top) {
      const pool = poolOf(strip(ref.id));
      if (!pool) {
        p.poolRefsMissing = (p.poolRefsMissing ?? 0) + 1;
        continue;
      }
      if (seen.has(pool.address)) continue;
      seen.add(pool.address);
      p.pools.push(pool);
      const dest = pool.launchpad?.completed ? pool.launchpad.migratedTo : null;
      if (dest && !seen.has(dest)) {
        const d = poolOf(dest);
        if (d) {
          seen.add(d.address);
          p.pools.push(d);
        } // a missing destination is caught by the model as missingMigration → unresolved
      }
    }
  }
  return { positions: all.slice(0, cap), beyondCap: Math.max(0, all.length - cap), totalPositions: all.length };
}

// Pool fee fraction. CoinGecko's `pool_fee_percentage` is null on every Solana pool checked (94 in the day-0 probe, all
// 149 recorded pools), so the fee comes from on-chain state — the pool account, its config account, or PumpSwap's one
// global config, chosen by the owning program — else from a per-DEX default that is labelled as such.
// Decoders are pure and unit-tested on recorded account bytes (fixtures/fees/accounts.json), against three pools with
// public fee tiers and each DEX's tier table. (Jupiter's per-hop feeAmount was 0 on every direct route sampled on
// 2026-12-12, so it cannot serve as a cross-check.)
import type { FeeSource, Pool } from "./types";

export const PROGRAMS = {
  orca: "whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc",
  raydiumAmmV4: "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8",
  raydiumClmm: "CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK",
  meteoraDlmm: "LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo",
  raydiumCpmm: "CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C",
  meteoraDammV2: "cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG",
  pumpSwap: "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA",
} as const;

const u16 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
const u32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + b[o + 3] * 0x1000000;
const u64 = (b: Uint8Array, o: number) => {
  const lo = u32(b, o);
  const hi = u32(b, o + 4);
  if (hi > 0x1fffff) throw new Error("u64 exceeds 2^53");
  return hi * 0x100000000 + lo;
};

export interface DecodedFee {
  pct: number; // percent, CoinGecko's unit
  detail: string;
}

/** Orca Whirlpool: fee_rate u16 at byte 45, in hundredths of a basis point (1e6 = 100%). tick_spacing u16 at 41. */
export function decodeWhirlpoolFee(data: Uint8Array): DecodedFee & { feeRate: number; tickSpacing: number } {
  if (data.length < 49) throw new Error("whirlpool account too short");
  const tickSpacing = u16(data, 41);
  const feeRate = u16(data, 45);
  // fee_tier_index_seed (43) ≠ tick spacing marks an adaptive-fee pool: fee_rate is then its base fee only.
  const adaptive = u16(data, 43) !== tickSpacing;
  return {
    feeRate,
    tickSpacing,
    pct: feeRate / 1e4,
    detail: `whirlpool fee_rate ${feeRate}/1e6, tick spacing ${tickSpacing}${adaptive ? " (adaptive-fee pool: base fee only)" : ""}`,
  };
}

/** Raydium AMM v4 (no discriminator, all u64): swapFeeNumerator at 176, swapFeeDenominator at 184. */
export function decodeRaydiumAmmV4Fee(data: Uint8Array): DecodedFee & { num: number; den: number } {
  if (data.length < 192) throw new Error("raydium amm v4 account too short");
  const num = u64(data, 176);
  const den = u64(data, 184);
  if (!den) throw new Error("raydium amm v4 fee denominator 0");
  return { num, den, pct: (num / den) * 100, detail: `amm v4 swap fee ${num}/${den}` };
}

/** Raydium CLMM pool: the AmmConfig account address sits at bytes 9..41 (after discriminator + bump). */
export function raydiumClmmConfigBytes(poolData: Uint8Array): Uint8Array {
  if (poolData.length < 41) throw new Error("raydium clmm pool account too short");
  return poolData.slice(9, 41);
}

/** Raydium CLMM AmmConfig: trade_fee_rate u32 at 47 (denominator 1e6), tick_spacing u16 at 51. */
export function decodeRaydiumClmmConfigFee(data: Uint8Array): DecodedFee & { tradeFeeRate: number; tickSpacing: number } {
  if (data.length < 53) throw new Error("raydium clmm config too short");
  const tradeFeeRate = u32(data, 47);
  const tickSpacing = u16(data, 51);
  return { tradeFeeRate, tickSpacing, pct: tradeFeeRate / 1e4, detail: `clmm config trade_fee_rate ${tradeFeeRate}/1e6, tick spacing ${tickSpacing}` };
}

/** Raydium CPMM pool: AmmConfig address at bytes 8..40. */
export function raydiumCpmmConfigBytes(poolData: Uint8Array): Uint8Array {
  if (poolData.length < 40) throw new Error("raydium cpmm pool account too short");
  return poolData.slice(8, 40);
}

/** Raydium CPMM AmmConfig: trade_fee_rate u64 at 12 (denominator 1e6). */
export function decodeRaydiumCpmmConfigFee(data: Uint8Array): DecodedFee & { tradeFeeRate: number } {
  if (data.length < 20) throw new Error("raydium cpmm config too short");
  const tradeFeeRate = u64(data, 12);
  if (tradeFeeRate >= 1e6) throw new Error("raydium cpmm trade fee out of range");
  return { tradeFeeRate, pct: tradeFeeRate / 1e4, detail: `cpmm config trade_fee_rate ${tradeFeeRate}/1e6` };
}

/**
 * Meteora DAMM v2 pool: base fee cliff_fee_numerator u64 at 8 (denominator 1e9); number_of_period u16 at 22.
 * Only a pool with no fee schedule (number_of_period = 0) has a fixed base fee; a scheduled pool throws → default.
 */
export function decodeDammV2BaseFee(data: Uint8Array): DecodedFee & { cliff: number } {
  if (data.length < 24) throw new Error("damm v2 pool too short");
  const cliff = u64(data, 8);
  const periods = u16(data, 22);
  if (periods !== 0) throw new Error("damm v2 fee schedule active: base fee is time-dependent");
  if (cliff >= 1e9) throw new Error("damm v2 fee out of range");
  return { cliff, pct: cliff / 1e7, detail: `damm v2 base fee ${cliff}/1e9 (dynamic fee not included)` };
}

/**
 * PumpSwap GlobalConfig (PDA "global_config"): lp_fee_basis_points u64 at 40, protocol_fee_basis_points u64 at 48,
 * coin_creator_fee_basis_points u64 at 313. Read 2026-12-12: 20 + 5 + 5 bps. Market-cap fee tiers are not read.
 */
export function decodePumpSwapGlobalFee(data: Uint8Array): DecodedFee & { lp: number; protocol: number; creator: number } {
  if (data.length < 321) throw new Error("pumpswap global config too short");
  const lp = u64(data, 40);
  const protocol = u64(data, 48);
  const creator = u64(data, 313);
  const bps = lp + protocol + creator;
  if (bps > 1000) throw new Error("pumpswap fee out of range");
  return { lp, protocol, creator, pct: bps / 100, detail: `pumpswap global config ${lp}+${protocol}+${creator} bps (market-cap tiers not read)` };
}

/**
 * Meteora DLMM LbPair BASE fee (the variable, volatility-driven part is not included):
 * base_fee_rate = base_factor · bin_step · 10 · 10^base_fee_power_factor, over 1e9.
 * base_factor u16 at 8, base_fee_power_factor u8 at 38, bin_step_seed u16 at 73, bin_step u16 at 80.
 */
export function decodeDlmmBaseFee(data: Uint8Array): DecodedFee & { baseFactor: number; binStep: number; powerFactor: number } {
  if (data.length < 82) throw new Error("dlmm lb pair too short");
  const baseFactor = u16(data, 8);
  const powerFactor = data[38];
  const binStepSeed = u16(data, 73);
  const binStep = u16(data, 80);
  if (binStep !== binStepSeed) throw new Error(`dlmm layout check failed: bin_step ${binStep} ≠ seed ${binStepSeed}`);
  const rate = baseFactor * binStep * 10 * 10 ** powerFactor;
  return { baseFactor, binStep, powerFactor, pct: (rate / 1e9) * 100, detail: `dlmm base fee ${baseFactor}·${binStep}·10·10^${powerFactor}/1e9 (variable fee not included)` };
}

/**
 * Per-DEX defaults, used only when the fee is not read on-chain. Each value states where it came from;
 * `measured` values are fee/in ratios Jupiter reported for direct swaps through that DEX's pools (fixtures/fees/).
 */
export const DEX_DEFAULT_FEE: Readonly<Record<string, { pct: number; source: string; program: string; ownerRequired: boolean }>> = {
  // GeckoTerminal's "raydium" id also covers Raydium CPMM (tiers up to 1%+), so the AMM v4 default needs the owner read
  raydium: { pct: 0.25, source: "Raydium AMM v4 swap fee 25/10000 (read on-chain on all 41 recorded AMM v4 pools)", program: PROGRAMS.raydiumAmmV4, ownerRequired: true },
  // "pumpswap" is one program, so its default also applies when the owner could not be read
  pumpswap: { pct: 0.3, source: "PumpSwap GlobalConfig 20+5+5 bps (read on-chain 2026-12-12; market-cap tiers not read)", program: PROGRAMS.pumpSwap, ownerRequired: false },
};

export interface ResolvedFee {
  pct: number | null;
  source: FeeSource | null;
  detail: string;
}

/** CoinGecko field first (if it ever appears on Solana), then on-chain, then the DEX default; else null → unresolved. */
export function resolveFee(
  pool: Pick<Pool, "address" | "dex" | "feePct">,
  onchain?: ReadonlyMap<string, DecodedFee>,
  owner?: string,
): ResolvedFee {
  if (pool.feePct != null && Number.isFinite(pool.feePct)) return { pct: pool.feePct, source: "coingecko", detail: "pool_fee_percentage" };
  const oc = onchain?.get(pool.address);
  if (oc) return { pct: oc.pct, source: "onchain", detail: oc.detail };
  const d = DEX_DEFAULT_FEE[pool.dex];
  if (d && (owner ? owner === d.program : !d.ownerRequired)) return { pct: d.pct, source: "dex-default", detail: d.source };
  return { pct: null, source: null, detail: "fee unknown" };
}

// Percent → fraction lives in one place: exit-model.ts feeFraction. Byreal (REALQ…) has no decoder: its pools resolve
// only through the CoinGecko field (null on Solana) and are otherwise unresolved — a stated limit.

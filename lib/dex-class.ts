import type { ClassVerdicts, DexClass } from "./types";

// GeckoTerminal Solana DEX id → model class. Hand-written from GET /onchain/networks/solana/dexes (40 ids, 2026-12-11),
// program owners checked live in K1 (bench/k1-dex-classes.json). A test keeps this table equal to that file.
// Note: GeckoTerminal "meteora" is Meteora DLMM (program LBUZKhRx…), a bin AMM — not Meteora's constant-product pools.
export const DEX_CLASS: Readonly<Record<string, DexClass>> = {
  "raydium": "cpmm", // Raydium
  "orca": "clmm", // Orca
  "raydium-clmm": "clmm", // Raydium (CLMM)
  "fluxbeam": "cpmm", // FluxBeam
  "meteora": "bin", // Meteora
  "dexlab": "unknown", // Dexlab
  "daos-fun": "curve", // Daos.fun
  "pumpswap": "cpmm", // PumpSwap
  "virtuals-solana": "unknown", // Virtuals (Solana)
  "boop-fun": "curve", // Boop.fun
  "saros-amm": "cpmm", // Saros AMM
  "meteora-dbc": "curve", // Meteora DBC
  "byreal": "clmm", // Byreal
  "pancakeswap-v3-solana": "clmm", // Pancakeswap V3 (Solana)
  "meteora-damm-v2": "cpmm", // Meteora DAMM V2
  "raydium-launchlab": "curve", // Raydium Launchlab
  "pump-fun": "curve", // Pump.fun
  "saros-dlmm": "bin", // Saros DLMM
  "wavebreak": "unknown", // Wavebreak
  "heaven": "curve", // Heaven
  "token-mill": "curve", // Token Mill
  "defituna": "clmm", // DeFiTuna
  "moonit": "curve", // Moonit
  "humidifi": "unknown", // Humidifi
  "zora": "unknown", // Zora
  "bags-fm": "curve", // Bags.fm
  "moonshot": "curve", // Moonshot
  "clanker-solana": "unknown", // Clanker (Solana)
  "printr-v2": "unknown", // Printr V2
  "manifest": "unknown", // Manifest
  "metadao": "unknown", // MetaDAO
  "zerofi": "unknown", // ZeroFi
  "easya-kickstart": "unknown", // EasyA Kickstart
  "stonkfun": "unknown", // StonkFun
  "letsbonk-fun": "curve", // letsbonk.fun
  "hadron": "unknown", // Hadron
  "memefun": "unknown", // Meme.fun
  "jup-lend-amm": "unknown", // Jup Lend AMM
  "deepswap": "unknown", // DeepSwap
  "meteora-dlmm-pro": "bin", // Meteora DLMM Pro
};

/**
 * Program owner → class. The owner (read over RPC with the fee state) wins over the DEX id: GeckoTerminal's "meteora"
 * id covers both DLMM (bin) and DAMM v1 (Eo7WjK…, constant-product or stable → "unknown"), seen in the 2026-12-12 recording.
 */
export const PROGRAM_CLASS: Readonly<Record<string, DexClass>> = {
  "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8": "cpmm", // Raydium AMM v4
  CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C: "cpmm", // Raydium CPMM
  pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA: "cpmm", // PumpSwap
  cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG: "cpmm", // Meteora DAMM v2
  whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc: "clmm", // Orca Whirlpool
  CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK: "clmm", // Raydium CLMM
  REALQqNEomY6cQGZJUGwywTBD2UmDT32rZcNnfxQ5N2: "clmm", // Byreal
  LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo: "bin", // Meteora DLMM
  "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P": "curve", // pump.fun bonding curve
  dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN: "curve", // Meteora DBC
  LanMV9sAd7wArD4vJFi2qDdfnVhFxYSUg6eADduJ3uj: "curve", // Raydium LaunchLab
  Eo7WjKq67rjJQSZxS6z3YkapzY3eMj6Xy8X5EQVn5UaB: "unknown", // Meteora DAMM v1 (cp or stable)
};

export function dexClassOf(dexId: string | null | undefined, owner?: string | null): DexClass {
  if (owner && PROGRAM_CLASS[owner]) return PROGRAM_CLASS[owner];
  if (!dexId) return "unknown";
  return DEX_CLASS[dexId] ?? "unknown";
}

/**
 * Class verdicts BEFORE K1b (complexity §2): `curve` and `unknown` start model-invalid and become valid only if K1b
 * shows it; cpmm/clmm/bin are provisionally valid until K1b's pre-registered bar (median |e| ≤ 25% and signed
 * median e ≤ +10%, ≥ 15 routed positions per size) replaces these with measured verdicts in B2.
 */
export const PRE_K1B_VERDICTS: Readonly<ClassVerdicts> = {
  cpmm: "valid",
  clmm: "valid",
  bin: "valid",
  curve: "model-invalid",
  unknown: "model-invalid",
};

// The cpmm-only vault-balance diagnostic (build-plan "K2 and K3"): at prediction time, read the pool's own vaults over
// RPC and run the same closed form on them, so a K3 miss can be attributed to data age (CoinGecko's reserves) vs the
// model. Reported beside the gated prediction, never the gate. Only constant-product pools whose vaults ARE the active
// depth are decoded: Raydium AMM v4, Raydium CPMM, PumpSwap. Anything else is "not decoded", said so, never guessed.
//
// Every decode is self-checked: the two vault token accounts must hold exactly the pool's two mints. A layout drift
// therefore fails closed ("layout check failed") instead of producing a wrong number.
import { Connection, PublicKey } from "@solana/web3.js";
import { PROGRAMS } from "./pool-fee";
import { decodeTokenAccount } from "./received";

export interface VaultLayout {
  program: string;
  label: string;
  vaultA: number;
  vaultB: number;
  mintA: number;
  mintB: number;
  /** u64 offsets subtracted from each side (fees owed out of the vault, not tradeable depth) */
  owedA: number[];
  owedB: number[];
  minLen: number;
  /** Measured: does constant product on these vault balances reproduce the pool's own fills? (P1d, sell-cli simulations) */
  depthIsVault: boolean;
  depthNote: string;
}

// Offsets: Raydium AMM v4 LIQUIDITY_STATE_LAYOUT_V4 (baseNeedTakePnl 192, quoteNeedTakePnl 200, baseVault 336,
// quoteVault 368, baseMint 400, quoteMint 432; lib/pool-fee.ts reads swap fee at 176/184 from the same layout);
// Raydium CPMM PoolState (token_0_vault 72, token_1_vault 104, token_0_mint 168, token_1_mint 200,
// protocol_fees_token_0/1 341/349, fund_fees_token_0/1 357/365); PumpSwap Pool (base_mint 43, quote_mint 75,
// pool_base_token_account 139, pool_quote_token_account 171). Verified live by the mint self-check on every read.
export const VAULT_LAYOUTS: Readonly<Record<string, VaultLayout>> = {
  [PROGRAMS.raydiumAmmV4]: { program: PROGRAMS.raydiumAmmV4, label: "raydium amm v4", vaultA: 336, vaultB: 368, mintA: 400, mintB: 432, owedA: [192], owedB: [200], minLen: 464, depthIsVault: true, depthNote: "vault-based prediction = Jupiter route to 0.000% on 2 PEPE simulations (2026-12-12)" },
  [PROGRAMS.raydiumCpmm]: { program: PROGRAMS.raydiumCpmm, label: "raydium cpmm", vaultA: 72, vaultB: 104, mintA: 168, mintB: 200, owedA: [341, 357], owedB: [349, 365], minLen: 373, depthIsVault: true, depthNote: "vault-based prediction = Jupiter route to 0.000% on 3 CAT simulations (2026-12-12)" },
  [PROGRAMS.pumpSwap]: { program: PROGRAMS.pumpSwap, label: "pumpswap", vaultA: 139, vaultB: 171, mintA: 43, mintB: 75, owedA: [], owedB: [], minLen: 203, depthIsVault: false, depthNote: "vault balances are NOT PumpSwap's pricing depth: constant product on them was −7.88% vs the route that the simulation then filled exactly (MOMO, 2026-12-12); P1b's anchor check had 15/19 PumpSwap pools off by > 1%" },
};

const pk = (d: Uint8Array, o: number) => new PublicKey(d.subarray(o, o + 32)).toBase58();
const u64 = (d: Uint8Array, o: number) => new DataView(d.buffer, d.byteOffset, d.byteLength).getBigUint64(o, true);

export type VaultDiag =
  | {
      status: "ok";
      layout: string;
      slot: number;
      /** reserves in raw units of each mint after subtracting fees owed */
      reserves: Record<string, string>;
      vaults: Record<string, string>;
    }
  | { status: "not-decoded" | "layout check failed" | "read failed"; layout: string | null; reason: string };

/** Pure decode from the pool account + its two vault accounts (testable on recorded bytes). */
export function decodeVaultReserves(
  poolOwner: string,
  poolData: Uint8Array,
  vaultAccounts: Record<string, { owner: string; data: Uint8Array } | null>,
): { ok: true; vaults: [string, string]; mints: [string, string]; reserves: [bigint, bigint]; layout: string } | { ok: false; status: "not-decoded" | "layout check failed"; reason: string; layout: string | null } {
  const L = VAULT_LAYOUTS[poolOwner];
  if (!L) return { ok: false, status: "not-decoded", reason: `pool program ${poolOwner} is not a vault-depth constant-product layout`, layout: null };
  if (poolData.length < L.minLen) return { ok: false, status: "layout check failed", reason: `pool account ${poolData.length} B < ${L.minLen}`, layout: L.label };
  const vaults: [string, string] = [pk(poolData, L.vaultA), pk(poolData, L.vaultB)];
  const mints: [string, string] = [pk(poolData, L.mintA), pk(poolData, L.mintB)];
  const res: bigint[] = [];
  for (let i = 0; i < 2; i++) {
    const acc = vaultAccounts[vaults[i]];
    const tok = acc ? decodeTokenAccount(acc.owner, acc.data) : undefined;
    if (!tok) return { ok: false, status: "layout check failed", reason: `vault ${vaults[i]} is not a token account`, layout: L.label };
    if (tok.mint !== mints[i]) return { ok: false, status: "layout check failed", reason: `vault ${vaults[i]} holds ${tok.mint}, pool says ${mints[i]}`, layout: L.label };
    const owed = (i === 0 ? L.owedA : L.owedB).reduce((t, o) => t + u64(poolData, o), BigInt(0));
    if (owed > tok.amount) return { ok: false, status: "layout check failed", reason: `fees owed ${owed} exceed vault ${tok.amount}`, layout: L.label };
    res.push(tok.amount - owed);
  }
  return { ok: true, vaults, mints, reserves: [res[0], res[1]], layout: L.label };
}

/** Reads the pool and its vaults in two RPC calls and decodes them. */
export async function readVaultReserves(conn: Connection, pool: string): Promise<VaultDiag> {
  try {
    const p = await conn.getAccountInfoAndContext(new PublicKey(pool), "confirmed");
    if (!p.value) return { status: "read failed", layout: null, reason: "pool account not found" };
    const owner = p.value.owner.toBase58();
    const L = VAULT_LAYOUTS[owner];
    if (!L) return { status: "not-decoded", layout: null, reason: `pool program ${owner} is not a vault-depth constant-product layout` };
    if (p.value.data.length < L.minLen) return { status: "layout check failed", layout: L.label, reason: `pool account ${p.value.data.length} B` };
    const vaultKeys = [pk(p.value.data, L.vaultA), pk(p.value.data, L.vaultB)];
    const v = await conn.getMultipleAccountsInfoAndContext(vaultKeys.map((k) => new PublicKey(k)), "confirmed");
    const accounts: Record<string, { owner: string; data: Uint8Array } | null> = {};
    vaultKeys.forEach((k, i) => (accounts[k] = v.value[i] ? { owner: v.value[i]!.owner.toBase58(), data: v.value[i]!.data } : null));
    const d = decodeVaultReserves(owner, p.value.data, accounts);
    if (!d.ok) return { status: d.status, layout: d.layout, reason: d.reason };
    return {
      status: "ok",
      layout: d.layout,
      slot: Math.max(p.context.slot, v.context.slot),
      reserves: { [d.mints[0]]: d.reserves[0].toString(), [d.mints[1]]: d.reserves[1].toString() },
      vaults: { [d.mints[0]]: d.vaults[0], [d.mints[1]]: d.vaults[1] },
    };
  } catch (e) {
    return { status: "read failed", layout: null, reason: (e as Error).message.slice(0, 200) };
  }
}

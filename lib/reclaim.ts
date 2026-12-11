// Reclaim planning (I1, before any transaction is built): which of a wallet's token accounts can be closed, from a FRESH
// RPC read (`getTokenAccountsByOwner`, jsonParsed, Token + Token-2022). The simulated post-state check is
// `checkCloses` in lib/build-tx.ts; this file only decides what is planned and names every account it leaves alone.
//
// Closable = amount 0 ∧ token-owner = signer ∧ close authority unset or = signer ∧ not frozen ∧ (Token-2022) no
// withheld transfer fees ∧ no confidential-transfer state. P1a K0 saw the non-closable cases on real wallets: foreign
// close authority ("owner does not match"), withheld transfer fees, frozen.
import { Connection, PublicKey } from "@solana/web3.js";
import { TOKEN_2022_PROGRAM, TOKEN_PROGRAM } from "./mints";

export interface ParsedTokenAccount {
  pubkey: string;
  program: string;
  lamports: number;
  info: {
    mint: string;
    owner: string;
    state: string; // "initialized" | "frozen" | "uninitialized"
    tokenAmount: { amount: string; decimals: number };
    closeAuthority?: string | null;
    delegate?: string | null;
    isNative?: boolean;
    extensions?: Array<{ extension: string; state?: Record<string, unknown> }>;
  };
}

export type NotClosableReason =
  | "holds tokens"
  | "not owned by this wallet"
  | "close authority is another wallet"
  | "frozen"
  | "withheld transfer fees"
  | "confidential transfer state"
  | "not initialized";

export interface ReclaimPlan {
  owner: string;
  closable: Array<{ account: string; program: string; mint: string; lamports: number }>;
  notClosable: Array<{ account: string; mint: string; lamports: number; reason: NotClosableReason }>;
  /** Σ lamports of the closable accounts: the figure Reclaim can return (each account's own lamports, not a rent constant). */
  lamports: number;
  /** Accounts holding a non-zero balance (not empties) — counted, not listed: they are positions, not Reclaim's business. */
  nonEmpty: number;
  readAt: string;
}

const withheld = (ext?: ParsedTokenAccount["info"]["extensions"]): boolean =>
  !!ext?.some((e) => e.extension === "transferFeeAmount" && String(e.state?.withheldAmount ?? "0") !== "0");
const confidential = (ext?: ParsedTokenAccount["info"]["extensions"]): boolean =>
  !!ext?.some((e) => e.extension === "confidentialTransferAccount");

export function whyNotClosable(a: ParsedTokenAccount, owner: string): NotClosableReason | null {
  const i = a.info;
  if (i.state === "uninitialized") return "not initialized";
  if (i.tokenAmount.amount !== "0") return "holds tokens";
  if (i.owner !== owner) return "not owned by this wallet";
  if (i.closeAuthority && i.closeAuthority !== owner) return "close authority is another wallet";
  if (i.state === "frozen") return "frozen";
  if (withheld(i.extensions)) return "withheld transfer fees";
  if (confidential(i.extensions)) return "confidential transfer state";
  return null;
}

export function planReclaim(owner: string, accounts: ParsedTokenAccount[], readAt = new Date().toISOString()): ReclaimPlan {
  const plan: ReclaimPlan = { owner, closable: [], notClosable: [], lamports: 0, nonEmpty: 0, readAt };
  const seen = new Set<string>();
  for (const a of accounts) {
    if (seen.has(a.pubkey)) continue;
    seen.add(a.pubkey);
    const why = whyNotClosable(a, owner);
    if (why === "holds tokens") plan.nonEmpty++;
    else if (why) plan.notClosable.push({ account: a.pubkey, mint: a.info.mint, lamports: a.lamports, reason: why });
    else {
      plan.closable.push({ account: a.pubkey, program: a.program, mint: a.info.mint, lamports: a.lamports });
      plan.lamports += a.lamports;
    }
  }
  // largest first: if a wallet has more empties than one session closes, the most rent comes back first
  plan.closable.sort((x, y) => y.lamports - x.lamports || x.account.localeCompare(y.account));
  return plan;
}

/** Fresh read of every token account (both programs). No cache: I1 requires a read immediately before building. */
export async function readTokenAccounts(conn: Connection, owner: string): Promise<ParsedTokenAccount[]> {
  const out: ParsedTokenAccount[] = [];
  for (const program of [TOKEN_PROGRAM, TOKEN_2022_PROGRAM]) {
    const r = await conn.getParsedTokenAccountsByOwner(new PublicKey(owner), { programId: new PublicKey(program) }, "confirmed");
    for (const v of r.value) {
      const parsed = (v.account.data as { parsed?: { info?: ParsedTokenAccount["info"] } }).parsed;
      if (!parsed?.info) continue;
      out.push({ pubkey: v.pubkey.toBase58(), program, lamports: v.account.lamports, info: parsed.info });
    }
  }
  return out;
}

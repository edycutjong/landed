// The ONE definition of "received" (complexity.md §2 I2, architecture.md `Receipt.landedOut`), shared by the I2 check on a
// simulated transaction (lib/build-tx.ts), the Sell sheet, and scripts/receipt.ts on a confirmed transaction.
//
// Both paths reduce a transaction to the same shape: every account it wrote, before and after, as lamports plus — for
// token accounts — {mint, owner, amount}. Then, for a signer S:
//
//   total(state) = S.lamports + Σ lamports of every token account whose token-owner is S (any mint, wSOL included)
//
// Moving rent into a new S-owned ATA, closing an S-owned account back to S, wrapping and unwrapping SOL all leave
// `total` unchanged. What changes it is SOL arriving from outside (a swap's SOL output), the network fee, and lamports
// leaving S's accounts for someone else. So:
//
//   output = SOL (native or wSOL):   received = Δtotal + fee
//   output = an SPL token (USDC…):   received = Σ Δamount over S's token accounts of that mint (closed = 0, created from 0)
//
// ATA rent and the network fee are therefore excluded by construction, and a same-transaction wSOL wrap/unwrap is
// reconstructed (the fixture where a pre-existing 21.8-wSOL ATA is closed into native lamports reads as 978 lamports
// received, not 21.8 SOL). Rent is reported beside it, never inside it.
import { PublicKey } from "@solana/web3.js";
import { TOKEN_2022_PROGRAM, TOKEN_PROGRAM, WSOL_MINT } from "./mints";

export interface TokenState {
  mint: string;
  owner: string;
  amount: bigint;
  program: string;
  /** Authorities that can move or close the account without the owner (decoded from RPC bytes; absent in old fixtures). */
  delegate?: string | null;
  delegatedAmount?: bigint;
  closeAuthority?: string | null;
}

export interface AccountState {
  lamports: bigint;
  /** Present when the account is an initialized SPL Token / Token-2022 account. */
  token?: TokenState;
  /** The program that owns the account and its data length (decoded from RPC bytes; absent in old fixtures). */
  program?: string;
  dataLen?: number;
}

/** Writable accounts of one transaction, before and after. `null` = the account does not exist (lamports 0). */
export interface Snapshot {
  addresses: string[];
  pre: Record<string, AccountState | null>;
  post: Record<string, AccountState | null>;
}

const isTokenProgram = (p: string) => p === TOKEN_PROGRAM || p === TOKEN_2022_PROGRAM;

/**
 * Decode the SPL token-account prefix (identical in Token and Token-2022): mint 0..32, owner 32..64, amount u64 at 64,
 * state u8 at 108 (0 = uninitialized). Returns undefined for anything that is not an initialized token account.
 */
export function decodeTokenAccount(programOwner: string, data: Uint8Array): TokenState | undefined {
  if (!isTokenProgram(programOwner) || data.length < 165) return undefined;
  // Token-2022 mints can be ≥ 165 bytes too; an account has AccountType = 2 at byte 165 when extended.
  if (programOwner === TOKEN_2022_PROGRAM && data.length > 165 && data[165] !== 2) return undefined;
  if (data[108] === 0) return undefined;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  // COption<Pubkey> = u32 tag + 32 bytes: delegate at 72, close authority at 129; delegated_amount u64 at 121
  const opt = (at: number) => (view.getUint32(at, true) === 1 ? new PublicKey(data.subarray(at + 4, at + 36)).toBase58() : null);
  return {
    mint: new PublicKey(data.subarray(0, 32)).toBase58(),
    owner: new PublicKey(data.subarray(32, 64)).toBase58(),
    amount: view.getBigUint64(64, true),
    program: programOwner,
    delegate: opt(72),
    delegatedAmount: view.getBigUint64(121, true),
    closeAuthority: opt(129),
  };
}

/** From an RPC account (`getMultipleAccountsInfo` or `simulateTransaction` with base64 accounts). */
export function stateFromRaw(raw: { lamports: number | bigint; owner: string; data: Uint8Array } | null): AccountState | null {
  if (!raw || BigInt(raw.lamports) === BigInt(0)) return null;
  return { lamports: BigInt(raw.lamports), token: decodeTokenAccount(raw.owner, raw.data), program: raw.owner, dataLen: raw.data.length };
}

const SYSTEM_PROGRAM = "11111111111111111111111111111111";

/**
 * Authority changes the balance checks cannot see (a2a r03): a transaction can leave every balance intact and still
 * hand the wallet away — `SystemProgram.assign` of the signer to another program, a token `Approve` (delegate), or a
 * `SetAuthority` on a signer token account (owner or close authority). Compared on the simulated post-state of every
 * writable account; a field missing on either side (old JSON fixtures) is not compared.
 */
export function authorityViolations(snap: Snapshot, owner: string): string[] {
  const v: string[] = [];
  const pre = snap.pre[owner];
  const post = snap.post[owner];
  if (post?.program !== undefined && post.program !== (pre?.program ?? SYSTEM_PROGRAM)) v.push(`signer account reassigned to program ${post.program}`);
  if (post?.dataLen !== undefined && pre?.dataLen !== undefined && post.dataLen !== pre.dataLen) v.push(`signer account data resized ${pre.dataLen} → ${post.dataLen}`);
  for (const a of snap.addresses) {
    if (a === owner) continue;
    const before = snap.pre[a]?.token;
    const after = snap.post[a]?.token;
    if (!after) continue; // closed or not a token account: balances and rent flows cover it
    if (before?.owner === owner && after.owner !== owner) v.push(`signer token account ${a} handed to ${after.owner}`);
    if (after.owner !== owner) continue;
    if (after.delegate !== undefined && after.delegate !== null) {
      const same = before?.owner === owner && before.delegate === after.delegate;
      const grew = same && after.delegatedAmount !== undefined && before?.delegatedAmount !== undefined && after.delegatedAmount > before.delegatedAmount;
      if (!same) v.push(`delegate ${after.delegate} set on signer token account ${a}`);
      else if (grew) v.push(`delegate allowance raised on signer token account ${a}`);
    }
    if (after.closeAuthority !== undefined && after.closeAuthority !== null && after.closeAuthority !== owner) {
      if (!(before?.owner === owner && before.closeAuthority === after.closeAuthority)) v.push(`close authority ${after.closeAuthority} set on signer token account ${a}`);
    }
  }
  return v;
}

const lamportsOf = (s: AccountState | null | undefined) => s?.lamports ?? BigInt(0);
const ownedBy = (s: AccountState | null | undefined, owner: string) => s?.token?.owner === owner;

/** S.lamports + lamports of every S-owned token account, over the snapshot's accounts. */
export function total(snap: Snapshot, side: "pre" | "post", owner: string): bigint {
  const st = snap[side];
  let t = lamportsOf(st[owner]);
  for (const a of snap.addresses) {
    if (a === owner) continue;
    // an account counts on both sides if it is S-owned on EITHER side (closed → post null; created → pre null)
    if (ownedBy(snap.pre[a], owner) || ownedBy(snap.post[a], owner)) t += lamportsOf(st[a]);
  }
  return t;
}

/** Σ token amount of S-owned accounts of `mint` (closed or absent = 0). */
export function tokenTotal(snap: Snapshot, side: "pre" | "post", owner: string, mint: string): bigint {
  let t = BigInt(0);
  for (const a of snap.addresses) {
    const s = snap[side][a];
    if (s?.token && s.token.owner === owner && s.token.mint === mint) t += s.token.amount;
  }
  return t;
}

export interface RentFlows {
  /** Lamports now sitting in S-owned accounts that did not exist before (excluding any wSOL amount in them). */
  rentLocked: bigint;
  /** Lamports that closed S-owned accounts held before (excluding any wSOL amount in them), returned on close. */
  rentReturned: bigint;
  /** Every account counted, so a reader can redo the sum. */
  created: string[];
  closed: string[];
}

const rentPart = (s: AccountState) => s.lamports - (s.token?.mint === WSOL_MINT ? s.token.amount : BigInt(0));

export function rentFlows(snap: Snapshot, owner: string): RentFlows {
  const r: RentFlows = { rentLocked: BigInt(0), rentReturned: BigInt(0), created: [], closed: [] };
  for (const a of snap.addresses) {
    if (a === owner) continue;
    const pre = snap.pre[a];
    const post = snap.post[a];
    if (!pre && post && ownedBy(post, owner)) {
      r.rentLocked += rentPart(post);
      r.created.push(a);
    } else if (pre && !post && ownedBy(pre, owner)) {
      r.rentReturned += rentPart(pre);
      r.closed.push(a);
    }
  }
  return r;
}

export const isSol = (mint: string) => mint === WSOL_MINT || mint === "11111111111111111111111111111111";

/**
 * Raw units of `outMint` the owner received in this transaction. `feeLamports` is the fee the transaction charged S
 * (S is the fee payer in every transaction this app builds). Can be negative (a loss) — callers compare, never clamp.
 */
export function received(snap: Snapshot, owner: string, outMint: string, feeLamports: bigint): bigint {
  if (isSol(outMint)) return total(snap, "post", owner) - total(snap, "pre", owner) + feeLamports;
  return tokenTotal(snap, "post", owner, outMint) - tokenTotal(snap, "pre", owner, outMint);
}

// ---------- confirmed transaction → Snapshot (scripts/receipt.ts) ----------

export interface TokenBalanceLike {
  accountIndex: number;
  mint: string;
  owner?: string;
  programId?: string;
  uiTokenAmount: { amount: string };
}

export interface ConfirmedTxLike {
  slot: number;
  blockTime?: number | null;
  transaction: { message: { accountKeys?: unknown[]; staticAccountKeys?: unknown[] }; signatures: string[] };
  meta: {
    err: unknown;
    fee: number;
    preBalances: number[];
    postBalances: number[];
    preTokenBalances?: TokenBalanceLike[] | null;
    postTokenBalances?: TokenBalanceLike[] | null;
    loadedAddresses?: { writable: unknown[]; readonly: unknown[] } | null;
  } | null;
}

const keyStr = (k: unknown): string =>
  typeof k === "string" ? k : k && typeof k === "object" && "pubkey" in k ? String((k as { pubkey: unknown }).pubkey) : String(k);

/** Full account-key list in balance order: static keys, then ALT-loaded writable, then ALT-loaded readonly. */
export function accountKeysOf(tx: ConfirmedTxLike): string[] {
  const msg = tx.transaction.message;
  const statics = (msg.staticAccountKeys ?? msg.accountKeys ?? []).map(keyStr);
  const loaded = tx.meta?.loadedAddresses;
  return [...statics, ...(loaded?.writable ?? []).map(keyStr), ...(loaded?.readonly ?? []).map(keyStr)];
}

/**
 * A confirmed transaction's balance tables as a Snapshot. Token state comes from pre/postTokenBalances (an account
 * absent from postTokenBalances with 0 post lamports was closed; absent from preTokenBalances with 0 pre lamports was
 * created). The fee payer is the first key.
 */
export function snapshotFromConfirmed(tx: ConfirmedTxLike): { snap: Snapshot; feePayer: string; feeLamports: bigint } {
  if (!tx.meta) throw new Error("transaction has no meta (not confirmed or pruned)");
  const keys = accountKeysOf(tx);
  if (keys.length !== tx.meta.preBalances.length) throw new Error(`account keys (${keys.length}) ≠ balances (${tx.meta.preBalances.length})`);
  const tok = (list: TokenBalanceLike[] | null | undefined) => {
    const m = new Map<number, TokenState>();
    for (const b of list ?? []) {
      if (!b.owner) continue; // owner is always present on RPC ≥ 1.11; an entry without one cannot be attributed
      m.set(b.accountIndex, { mint: b.mint, owner: b.owner, amount: BigInt(b.uiTokenAmount.amount), program: b.programId ?? TOKEN_PROGRAM });
    }
    return m;
  };
  const preTok = tok(tx.meta.preTokenBalances);
  const postTok = tok(tx.meta.postTokenBalances);
  const snap: Snapshot = { addresses: [], pre: {}, post: {} };
  keys.forEach((k, i) => {
    if (snap.pre[k] !== undefined) return; // duplicate key (cannot happen in a valid message; be safe)
    snap.addresses.push(k);
    const pl = BigInt(tx.meta!.preBalances[i]);
    const ql = BigInt(tx.meta!.postBalances[i]);
    snap.pre[k] = pl === BigInt(0) ? null : { lamports: pl, token: preTok.get(i) };
    snap.post[k] = ql === BigInt(0) ? null : { lamports: ql, token: postTok.get(i) };
  });
  return { snap, feePayer: keys[0], feeLamports: BigInt(tx.meta.fee) };
}

// ---------- JSON round-trip for fixtures (bigint → string) ----------

export function snapshotToJson(s: Snapshot) {
  const side = (st: Snapshot["pre"]) =>
    Object.fromEntries(
      Object.entries(st).map(([k, v]) => [
        k,
        v && {
          lamports: v.lamports.toString(),
          token: v.token && { ...v.token, amount: v.token.amount.toString(), delegatedAmount: v.token.delegatedAmount?.toString() },
          program: v.program,
          dataLen: v.dataLen,
        },
      ]),
    );
  return { addresses: s.addresses, pre: side(s.pre), post: side(s.post) };
}

type JsonState = {
  lamports: string;
  token?: { mint: string; owner: string; amount: string; program: string; delegate?: string | null; delegatedAmount?: string; closeAuthority?: string | null };
  program?: string;
  dataLen?: number;
} | null;
export function snapshotFromJson(j: { addresses: string[]; pre: Record<string, JsonState>; post: Record<string, JsonState> }): Snapshot {
  const side = (st: Record<string, JsonState>) =>
    Object.fromEntries(
      Object.entries(st).map(([k, v]) => [
        k,
        v && {
          lamports: BigInt(v.lamports),
          token: v.token && { ...v.token, amount: BigInt(v.token.amount), delegatedAmount: v.token.delegatedAmount === undefined ? undefined : BigInt(v.token.delegatedAmount) },
          program: v.program,
          dataLen: v.dataLen,
        },
      ]),
    ) as Snapshot["pre"];
  return { addresses: j.addresses, pre: side(j.pre), post: side(j.post) };
}

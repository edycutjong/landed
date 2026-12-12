// Transaction builders shared by the CLIs (B2b) and the UI (B4): one Sell = one Jupiter swap of one token, optionally
// followed by closing the input account it empties; one Reclaim = batches of closeAccount. Nothing here signs.
//
// Safety invariants are checked on the SIMULATED post-state, not by decoding route instructions (complexity §2):
//   I1  closes: only the accounts we planned are closed, and every closed lamport returns to the signer
//   I2  swaps: input debit ≤ Δ, received ≥ the route's minimum out (lib/received.ts), no other signer token account
//       decreases, lamports leave the signer only as the network fee; no platform fee (lib/jupiter.ts)
//   I3  no signature before a successful simulation: `assertSafeToSign` is the only gate the CLIs and the UI use.
import {
  AddressLookupTableAccount,
  ComputeBudgetProgram,
  Connection,
  PublicKey,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
  type MessageV0,
} from "@solana/web3.js";
import { createCloseAccountInstruction } from "@solana/spl-token";
import { authorityViolations, received, rentFlows, stateFromRaw, total, tokenTotal, isSol, type Snapshot, type RentFlows } from "./received";
import { assertNoPlatformFee, type JupInstruction, type JupQuote, type JupSwapInstructions } from "./jupiter";
import { WSOL_MINT } from "./mints";

/** Solana's packet limit for a serialized transaction. */
export const TX_MAX_BYTES = 1232;
export const BASE_FEE_PER_SIGNATURE = BigInt(5000);
/** P1a K0: the largest clean close batch was 26 accounts (1,222 bytes); 28 overflowed. */
export const RECLAIM_BATCH_MAX = 26;
/** RPC Fast caps getMultipleAccountsInfo at 5 keys per call (lib/pool-fee-rpc.ts). */
const MULTI_MAX = 5;

const toIx = (i: JupInstruction) =>
  new TransactionInstruction({
    programId: new PublicKey(i.programId),
    keys: i.accounts.map((a) => ({ pubkey: new PublicKey(a.pubkey), isSigner: a.isSigner, isWritable: a.isWritable })),
    data: Buffer.from(i.data, "base64"),
  });

export async function loadLookupTables(conn: Connection, addresses: string[]): Promise<AddressLookupTableAccount[]> {
  // in parallel (a2a r03: one round trip per table, sequential, was paid on every build and every simulation)
  return Promise.all(
    addresses.map(async (a) => {
      const r = await conn.getAddressLookupTable(new PublicKey(a));
      if (!r.value) throw new Error(`address lookup table ${a} not found`);
      return r.value;
    }),
  );
}

export interface BuiltTx {
  tx: VersionedTransaction;
  bytes: number;
  lookupTables: AddressLookupTableAccount[];
  /** true when a closeAccount for the emptied input account was appended (100% Sell, fits, not --no-close). */
  closesInput: boolean;
  /** why the close was not appended, when it was asked for */
  closeSkipped?: string;
  blockhash: string;
  lastValidBlockHeight: number;
}

const compile = (payer: PublicKey, blockhash: string, ixs: TransactionInstruction[], alts: AddressLookupTableAccount[]) =>
  new VersionedTransaction(new TransactionMessage({ payerKey: payer, recentBlockhash: blockhash, instructions: ixs }).compileToV0Message(alts));

/** Serialized size, or Infinity when the message does not even serialize (too many keys / bytes). */
export function txBytes(tx: VersionedTransaction): number {
  try {
    return tx.serialize().length;
  } catch {
    return Infinity;
  }
}

/**
 * A Jupiter swap as one v0 transaction. `closeInput` appends closeAccount(input → owner) after the swap; it is kept only
 * if the transaction still fits — the simulation then proves the account was empty (closeAccount fails on a non-zero
 * balance, so a partial fill can never be closed).
 */
export async function buildSwapTx(
  conn: Connection,
  p: {
    owner: string;
    quote: JupQuote;
    ixs: JupSwapInstructions;
    closeInput?: { account: string; program: string };
    blockhash?: { blockhash: string; lastValidBlockHeight: number };
  },
): Promise<BuiltTx> {
  assertNoPlatformFee(p.quote);
  const owner = new PublicKey(p.owner);
  const b = p.ixs;
  const swap: TransactionInstruction[] = [
    ...(b.computeBudgetInstructions ?? []).map(toIx),
    ...(b.setupInstructions ?? []).map(toIx),
    toIx(b.swapInstruction),
    ...(b.cleanupInstruction ? [toIx(b.cleanupInstruction)] : []),
    ...(b.otherInstructions ?? []).map(toIx),
  ];
  const alts = await loadLookupTables(conn, b.addressLookupTableAddresses ?? []);
  const bh = p.blockhash ?? (await conn.getLatestBlockhash("confirmed"));
  let tx = compile(owner, bh.blockhash, swap, alts);
  let closesInput = false;
  let closeSkipped: string | undefined;
  if (p.closeInput) {
    const close = createCloseAccountInstruction(new PublicKey(p.closeInput.account), owner, owner, [], new PublicKey(p.closeInput.program));
    const withClose = compile(owner, bh.blockhash, [...swap, close], alts);
    const n = txBytes(withClose);
    if (n <= TX_MAX_BYTES) {
      tx = withClose;
      closesInput = true;
    } else closeSkipped = `transaction would be ${Number.isFinite(n) ? n : "over"} bytes > ${TX_MAX_BYTES}; the empty account is left to Reclaim`;
  }
  const bytes = txBytes(tx);
  if (bytes > TX_MAX_BYTES) throw new Error(`swap transaction is ${bytes} bytes > ${TX_MAX_BYTES}`);
  return { tx, bytes, lookupTables: alts, closesInput, closeSkipped, blockhash: bh.blockhash, lastValidBlockHeight: bh.lastValidBlockHeight };
}

/**
 * Close-account transactions for the given (already I1-planned) accounts, greedily packed: at most RECLAIM_BATCH_MAX
 * per transaction and never over TX_MAX_BYTES. Rent goes to the owner; the owner is the close authority.
 */
export function buildCloseTxs(
  owner: string,
  accounts: Array<{ account: string; program: string }>,
  blockhash: string,
): Array<{ tx: VersionedTransaction; bytes: number; accounts: string[] }> {
  const o = new PublicKey(owner);
  const out: Array<{ tx: VersionedTransaction; bytes: number; accounts: string[] }> = [];
  let batch: Array<{ account: string; program: string }> = [];
  const mk = (list: typeof batch) =>
    compile(o, blockhash, list.map((a) => createCloseAccountInstruction(new PublicKey(a.account), o, o, [], new PublicKey(a.program))), []);
  for (const a of accounts) {
    const next = [...batch, a];
    if (next.length > RECLAIM_BATCH_MAX || txBytes(mk(next)) > TX_MAX_BYTES) {
      const tx = mk(batch);
      out.push({ tx, bytes: txBytes(tx), accounts: batch.map((x) => x.account) });
      batch = [a];
    } else batch = next;
  }
  if (batch.length) {
    const tx = mk(batch);
    out.push({ tx, bytes: txBytes(tx), accounts: batch.map((x) => x.account) });
  }
  return out;
}

// ---------- fees ----------

const CB = ComputeBudgetProgram.programId.toBase58();

/**
 * The most this message can charge its fee payer: 5,000 lamports per signature + ceil(CU limit × CU price / 1e6).
 * With no SetComputeUnitLimit the runtime default is 200,000 CU per non-compute-budget instruction (max 1.4M).
 */
export function maxFeeLamports(msg: MessageV0): bigint {
  const keys = msg.staticAccountKeys.map((k) => k.toBase58());
  let limit: bigint | null = null;
  let price = BigInt(0);
  let other = 0;
  for (const ix of msg.compiledInstructions) {
    if (keys[ix.programIdIndex] !== CB) {
      other++;
      continue;
    }
    const d = ix.data;
    const v = new DataView(d.buffer, d.byteOffset, d.byteLength);
    if (d[0] === 2 && d.length >= 5) limit = BigInt(v.getUint32(1, true));
    if (d[0] === 3 && d.length >= 9) price = v.getBigUint64(1, true);
  }
  const units = limit ?? BigInt(Math.min(1_400_000, 200_000 * other));
  const priority = (units * price + BigInt(999_999)) / BigInt(1_000_000);
  return BASE_FEE_PER_SIGNATURE * BigInt(msg.header.numRequiredSignatures) + priority;
}

// ---------- simulate with pre/post snapshots ----------

/** Every writable account of the message (static + lookup-table writable), fee payer first. */
export function writableAccounts(tx: VersionedTransaction, alts: AddressLookupTableAccount[]): string[] {
  const msg = tx.message;
  const keys = msg.getAccountKeys({ addressLookupTableAccounts: alts });
  const out: string[] = [];
  for (let i = 0; i < keys.length; i++) if (msg.isAccountWritable(i)) out.push(keys.get(i)!.toBase58());
  return [...new Set(out)];
}

export interface SimResult {
  ok: boolean;
  err: unknown;
  logsTail: string[];
  unitsConsumed: number | null;
  snapshot: Snapshot;
  slot: number;
  /** Slot of the pre-state read (the simulation's own slot is `slot`). */
  preSlot: number;
  /** Lamports the fee payer was charged in the simulation: the deterministic max fee for this message. */
  feeLamports: bigint;
}

async function readAccounts(conn: Connection, addrs: string[]) {
  const out = new Map<string, ReturnType<typeof stateFromRaw>>();
  const chunks: string[][] = [];
  for (let i = 0; i < addrs.length; i += MULTI_MAX) chunks.push(addrs.slice(i, i + MULTI_MAX));
  // chunks in parallel (RPC Fast caps getMultipleAccounts at 5 keys; ~8 chunks for a swap): one round trip, not eight
  const rs = await Promise.all(chunks.map((chunk) => conn.getMultipleAccountsInfoAndContext(chunk.map((a) => new PublicKey(a)), "confirmed")));
  let slot = 0;
  rs.forEach((r, c) => {
    slot = Math.max(slot, r.context.slot);
    r.value.forEach((info, j) => out.set(chunks[c][j], info ? stateFromRaw({ lamports: info.lamports, owner: info.owner.toBase58(), data: info.data }) : null));
  });
  return { states: out, slot };
}

/**
 * Simulate (no signature needed: sigVerify off) and return the writable accounts before and after. `replaceBlockhash`
 * is for simulate-only runs; a transaction about to be signed is simulated with its own blockhash, so what was
 * simulated is byte-for-byte what gets signed.
 */
export async function simulateWithSnapshot(
  conn: Connection,
  tx: VersionedTransaction,
  alts: AddressLookupTableAccount[],
  opts: { replaceBlockhash: boolean },
): Promise<SimResult> {
  const addrs = writableAccounts(tx, alts);
  const pre = await readAccounts(conn, addrs);
  const sim = await conn.simulateTransaction(tx, {
    sigVerify: false,
    replaceRecentBlockhash: opts.replaceBlockhash,
    commitment: "confirmed",
    accounts: { encoding: "base64", addresses: addrs },
  });
  const snapshot: Snapshot = { addresses: addrs, pre: {}, post: {} };
  addrs.forEach((a, i) => {
    snapshot.pre[a] = pre.states.get(a) ?? null;
    const acc = sim.value.accounts?.[i];
    snapshot.post[a] = acc
      ? stateFromRaw({ lamports: acc.lamports, owner: acc.owner, data: Buffer.from((acc.data as unknown as [string, string])[0], "base64") })
      : null;
  });
  return {
    ok: sim.value.err === null,
    err: sim.value.err,
    logsTail: (sim.value.logs ?? []).slice(-8),
    unitsConsumed: sim.value.unitsConsumed ?? null,
    snapshot,
    slot: Math.max(pre.slot, sim.context.slot),
    preSlot: pre.slot, // the pre-state read; kept apart so a skew between the read and the simulation stays visible
    feeLamports: maxFeeLamports(tx.message as MessageV0),
  };
}

// ---------- I2: the swap check on simulated post-balances ----------

export interface I2Expect {
  owner: string;
  inputMint: string;
  /** Δ: the most the input may be debited (raw). */
  maxDebit: bigint;
  outputMint: string;
  /** The route's minimum out (otherAmountThreshold, raw). */
  minOut: bigint;
  /** Fee the payer is charged (raw lamports): `maxFeeLamports` of the message, or meta.fee on a confirmed tx. */
  feeLamports: bigint;
  /** Input account closed in the same transaction on purpose (100% Sell). */
  closesInput?: string;
}

export interface I2Report {
  ok: boolean;
  violations: string[];
  debited: string;
  received: string;
  minOut: string;
  feeLamports: string;
  lamportDelta: string; // Δtotal (signer + signer token accounts)
  rent: { locked: string; returned: string; created: string[]; closed: string[] };
}

const s = (x: bigint) => x.toString();

/** The most network fee any transaction of this app may charge: 0.005 SOL. Jupiter's instructions carried no priority
 * fee on every recording (5,000 lamports); a wallet that raises the fee while signing is re-checked against this. */
export const FEE_CEILING_LAMPORTS = BigInt(5_000_000);
const feeOverCeiling = (fee: bigint) =>
  fee > FEE_CEILING_LAMPORTS ? [`network fee ${fee} lamports is above this app's ceiling of ${FEE_CEILING_LAMPORTS} (0.005 SOL)`] : [];

export function checkI2(snap: Snapshot, e: I2Expect): I2Report {
  const v: string[] = [...feeOverCeiling(e.feeLamports)];
  const debited = tokenTotal(snap, "pre", e.owner, e.inputMint) - tokenTotal(snap, "post", e.owner, e.inputMint);
  if (debited > e.maxDebit) v.push(`input debited ${debited} > Δ ${e.maxDebit}`);
  if (debited <= BigInt(0)) v.push(`input not debited (${debited})`);
  const got = received(snap, e.owner, e.outputMint, e.feeLamports);
  if (got < e.minOut) v.push(`received ${got} < route minimum ${e.minOut}`);
  const solOut = isSol(e.outputMint);
  // no other signer token account decreases (a wSOL account may when the output is SOL: its value is in `received`)
  for (const a of snap.addresses) {
    const pre = snap.pre[a]?.token;
    if (!pre || pre.owner !== e.owner) continue;
    if (pre.mint === e.inputMint) continue;
    if (solOut && pre.mint === WSOL_MINT) continue;
    const after = snap.post[a]?.token?.amount ?? BigInt(0);
    if (after < pre.amount) v.push(`signer token account ${a} (${pre.mint}) decreased ${pre.amount} → ${after}`);
  }
  // lamports leave the signer only as the fee (rent into the signer's own ATAs and back is neutral in `total`)
  const dTotal = total(snap, "post", e.owner) - total(snap, "pre", e.owner);
  if (!solOut && dTotal + e.feeLamports < BigInt(0)) v.push(`signer lost ${-(dTotal + e.feeLamports)} lamports beyond the fee`);
  // the only S-owned account that may close is the input account, and only when asked
  const rf = rentFlows(snap, e.owner);
  for (const c of rf.closed) {
    const m = snap.pre[c]?.token?.mint;
    if (c === e.closesInput) continue;
    if (solOut && m === WSOL_MINT) continue; // unwrap closes the temporary / existing wSOL ATA into native SOL
    v.push(`signer account ${c} (${m}) closed unexpectedly`);
  }
  // the fee payer must survive (rent-exempt system account)
  if (!snap.post[e.owner]) v.push("fee payer account would be emptied");
  // nothing hands the wallet away while leaving the balances intact (assign / approve / set-authority)
  v.push(...authorityViolations(snap, e.owner));
  return {
    ok: v.length === 0,
    violations: v,
    debited: s(debited),
    received: s(got),
    minOut: s(e.minOut),
    feeLamports: s(e.feeLamports),
    lamportDelta: s(dTotal),
    rent: { locked: s(rf.rentLocked), returned: s(rf.rentReturned), created: rf.created, closed: rf.closed },
  };
}

// ---------- I1: the close check on simulated post-balances ----------

export interface I1Report {
  ok: boolean;
  violations: string[];
  closed: string[];
  lamportsReturned: string;
  feeLamports: string;
}

/** Exactly the planned accounts closed, all of their lamports back to the signer (Δtotal = −fee), no token moved. */
export function checkCloses(snap: Snapshot, owner: string, planned: string[], feeLamports: bigint): I1Report {
  const v: string[] = [...feeOverCeiling(feeLamports)];
  const want = new Set(planned);
  const rf: RentFlows = rentFlows(snap, owner);
  for (const c of rf.closed) if (!want.has(c)) v.push(`account ${c} closed but not planned`);
  for (const c of rf.created) v.push(`account ${c} created during a reclaim`); // a reclaim only closes (a2a r03)
  for (const p of planned) {
    if (snap.post[p]) v.push(`planned account ${p} still open`);
    const pre = snap.pre[p];
    if (pre?.token && pre.token.amount !== BigInt(0)) v.push(`planned account ${p} held ${pre.token.amount} tokens`);
    if (pre?.token && pre.token.owner !== owner) v.push(`planned account ${p} is owned by ${pre.token.owner}`);
  }
  const dTotal = total(snap, "post", owner) - total(snap, "pre", owner);
  if (dTotal !== -feeLamports) v.push(`signer total changed by ${dTotal}, expected exactly −fee (${-feeLamports})`);
  for (const a of snap.addresses) {
    const pre = snap.pre[a]?.token;
    const post = snap.post[a]?.token;
    if (pre && post && pre.amount !== post.amount) v.push(`token amount moved in ${a}`);
  }
  v.push(...authorityViolations(snap, owner));
  const returned = planned.reduce((t, p) => t + (snap.pre[p]?.lamports ?? BigInt(0)), BigInt(0));
  return { ok: v.length === 0, violations: v, closed: rf.closed, lamportsReturned: s(returned), feeLamports: s(feeLamports) };
}

/** I3: the one gate before any signature — a successful simulation whose invariant check passed. */
export function assertSafeToSign(sim: Pick<SimResult, "ok" | "err">, check: { ok: boolean; violations: string[] }): void {
  if (!sim.ok) throw new Error(`refusing to sign: simulation failed (${JSON.stringify(sim.err)})`);
  if (!check.ok) throw new Error(`refusing to sign: ${check.violations.join("; ")}`);
}

/** SOL output: unwrap to native unless the wallet already holds wSOL (architecture §L4 item 7 — no surprise unwrap). */
export const defaultWrapAndUnwrap = (outputMint: string, walletHoldsWsol: boolean): boolean =>
  outputMint === WSOL_MINT ? !walletHoldsWsol : false;

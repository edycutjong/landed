// Server helpers for the app's transaction routes (/api/sell/build, /api/reclaim/build, /api/simulate, /api/send,
// /api/receipt). Transactions travel as base64; the browser never holds an RPC key.
import { AddressLookupTableAccount, ComputeBudgetProgram, Connection, PublicKey, VersionedMessage, VersionedTransaction } from "@solana/web3.js";
import { loadLookupTables, TX_MAX_BYTES } from "./build-tx";
import type { I2Expect } from "./build-tx";
import { parseAddress } from "./address";
import type { ExpectJson, SellExpectJson, ReclaimExpectJson, Ticket } from "./tx-ticket";

export const b64 = (u: Uint8Array) => Buffer.from(u).toString("base64");
export const messageB64 = (tx: VersionedTransaction) => b64(tx.message.serialize());

export function decodeTx(s: unknown): VersionedTransaction | null {
  if (typeof s !== "string" || s.length > 4 * TX_MAX_BYTES || !/^[A-Za-z0-9+/]+={0,2}$/.test(s)) return null;
  try {
    const tx = VersionedTransaction.deserialize(Buffer.from(s, "base64"));
    return tx.message.version === 0 ? tx : null; // the app only ever builds v0
  } catch {
    return null;
  }
}

export async function altsOf(conn: Connection, tx: VersionedTransaction) {
  return loadLookupTables(conn, tx.message.addressTableLookups.map((l) => l.accountKey.toBase58()));
}

export const feePayerOf = (tx: VersionedTransaction): string => tx.message.staticAccountKeys[0].toBase58();

export const i2FromJson = (e: SellExpectJson): I2Expect => ({
  owner: e.owner,
  inputMint: e.inputMint,
  maxDebit: BigInt(e.maxDebit),
  outputMint: e.outputMint,
  minOut: BigInt(e.minOut),
  feeLamports: BigInt(e.feeLamports),
  closesInput: e.closesInput ?? undefined,
});

const isInt = (x: unknown) => typeof x === "string" && /^[0-9]{1,30}$/.test(x);
const isAddr = (x: unknown) => typeof x === "string" && parseAddress(x) === x;

/** Shape check only (the MAC proves the values came from this server). */
export function parseExpect(x: unknown): ExpectJson | null {
  if (!x || typeof x !== "object") return null;
  const e = x as Record<string, unknown>;
  if (e.kind === "sell") {
    if (!isAddr(e.owner) || !isAddr(e.inputMint) || !isAddr(e.outputMint) || !isInt(e.maxDebit) || !isInt(e.minOut) || !isInt(e.feeLamports)) return null;
    if (e.closesInput !== null && !isAddr(e.closesInput)) return null;
    return e as unknown as SellExpectJson;
  }
  if (e.kind === "reclaim") {
    if (!isAddr(e.owner) || !Array.isArray(e.planned) || !e.planned.length || e.planned.length > 64 || !e.planned.every(isAddr) || !isInt(e.feeLamports) || !isInt(e.lamports)) return null;
    return e as unknown as ReclaimExpectJson;
  }
  return null;
}

export function parseTicket(x: unknown): Ticket | null {
  if (!x || typeof x !== "object") return null;
  const t = x as Record<string, unknown>;
  return typeof t.mac === "string" && typeof t.exp === "number" ? { mac: t.mac, exp: t.exp } : null;
}

/** The fee payer must be the expectation's owner: every transaction this app builds is signer-paid. */
export const ownedBy = (tx: VersionedTransaction, e: ExpectJson) => feePayerOf(tx) === e.owner && new PublicKey(e.owner).toBase58() === e.owner;

export const noStore = { "cache-control": "no-store" };

export async function readJson(req: Request, max = 16_384): Promise<Record<string, unknown> | null> {
  const text = await req.text();
  if (text.length > max) return null;
  try {
    const v = JSON.parse(text);
    return v && typeof v === "object" ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

// ---------- a wallet that changes the message while signing (a2a r03) ----------

/** Programs a wallet may ADD to a transaction this app built: compute budget (priority fee — bounded by the fee
 * ceiling in I1/I2), Lighthouse assertions (they can only fail a transaction, never move funds) and memos. Any other
 * added program could CPI with the signer's signature, so the changed transaction is refused. */
export const LIGHTHOUSE_PROGRAM = "L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95";
export const MEMO_PROGRAMS = ["MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr", "Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo"];
const CB = ComputeBudgetProgram.programId.toBase58();
export const WALLET_ADDABLE = new Set([CB, LIGHTHOUSE_PROGRAM, ...MEMO_PROGRAMS]);

type Ix = { program: string; keys: string[]; data: string };
function instructionsOf(msg: VersionedMessage, alts: AddressLookupTableAccount[]): Ix[] {
  const keys = msg.getAccountKeys({ addressLookupTableAccounts: alts });
  return msg.compiledInstructions.map((ix) => ({
    program: keys.get(ix.programIdIndex)!.toBase58(),
    keys: ix.accountKeyIndexes.map((i) => keys.get(i)!.toBase58()),
    data: Buffer.from(ix.data).toString("base64"),
  }));
}
const same = (a: Ix, b: Ix) => a.program === b.program && a.data === b.data && a.keys.length === b.keys.length && a.keys.every((k, i) => k === b.keys[i]);

/**
 * Every instruction this app built (compute budget aside) must still be there, unchanged and in order; anything the
 * wallet added must be a WALLET_ADDABLE program. Returns the reason in plain words, or null when the change is allowed.
 */
export function walletChangeRefusal(built: VersionedMessage, builtAlts: AddressLookupTableAccount[], signed: VersionedMessage, signedAlts: AddressLookupTableAccount[]): string | null {
  const want = instructionsOf(built, builtAlts).filter((x) => x.program !== CB);
  const got = instructionsOf(signed, signedAlts);
  let i = 0;
  for (const g of got) {
    if (i < want.length && same(g, want[i])) {
      i++;
      continue;
    }
    if (!WALLET_ADDABLE.has(g.program)) return `your wallet added an instruction for program ${g.program}, which this app does not allow`;
  }
  if (i < want.length) return `your wallet removed or changed an instruction this app built (${want[i].program})`;
  return null;
}

export const builtMessageOf = (b64Message: string): VersionedMessage => VersionedMessage.deserialize(Buffer.from(b64Message, "base64"));
export async function altsOfMessage(conn: Connection, msg: VersionedMessage) {
  return loadLookupTables(conn, msg.addressTableLookups.map((l) => l.accountKey.toBase58()));
}

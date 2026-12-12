// a2a r03: a wallet may change the message while signing (priority fee, Lighthouse assertions, a memo). /api/send then
// requires every instruction the app built to be intact and in order, and refuses any other added program: an unknown
// program handed the signer could CPI a transfer inside the slippage slack, which the balance checks would let through.
import { describe, expect, it } from "vitest";
import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { LIGHTHOUSE_PROGRAM, MEMO_PROGRAMS, walletChangeRefusal } from "../lib/tx-server";
import { checkCloses, checkI2, FEE_CEILING_LAMPORTS } from "../lib/build-tx";
import { sellable } from "../lib/action-gate";
import { issue, verify } from "../lib/tx-ticket";

const owner = Keypair.generate().publicKey;
const dest = Keypair.generate().publicKey;
const BH = "GHtXQBsoZHVnNFa9YevAzFr17DJjgHXk3ycTKD5xD3Zi";
const swapLike = new TransactionInstruction({ programId: new PublicKey("JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4"), keys: [{ pubkey: owner, isSigner: true, isWritable: true }], data: Buffer.from([1, 2, 3]) });
const msg = (ixs: TransactionInstruction[]) => new TransactionMessage({ payerKey: owner, recentBlockhash: BH, instructions: ixs }).compileToV0Message();
const built = msg([ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 }), swapLike]);
const refusal = (ixs: TransactionInstruction[]) => walletChangeRefusal(built, [], msg(ixs), []);

describe("wallet-changed message", () => {
  it("allowed: a raised priority fee, Lighthouse assertions and a memo around the built instructions", () => {
    expect(refusal([ComputeBudgetProgram.setComputeUnitLimit({ units: 300_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 5_000 }), swapLike])).toBeNull();
    const lighthouse = new TransactionInstruction({ programId: new PublicKey(LIGHTHOUSE_PROGRAM), keys: [{ pubkey: owner, isSigner: false, isWritable: false }], data: Buffer.from([9]) });
    const memo = new TransactionInstruction({ programId: new PublicKey(MEMO_PROGRAMS[0]), keys: [], data: Buffer.from("hi") });
    expect(refusal([swapLike, lighthouse, memo])).toBeNull();
  });

  it("refused: an added transfer (System program) and an added unknown program", () => {
    expect(refusal([swapLike, SystemProgram.transfer({ fromPubkey: owner, toPubkey: dest, lamports: 1_000 })])).toMatch(/added an instruction for program 11111111111111111111111111111111/);
    const unknown = new TransactionInstruction({ programId: Keypair.generate().publicKey, keys: [{ pubkey: owner, isSigner: true, isWritable: true }], data: Buffer.from([0]) });
    expect(refusal([swapLike, unknown])).toMatch(/does not allow/);
  });

  it("refused: a built instruction removed or edited", () => {
    expect(refusal([ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 })])).toMatch(/removed or changed/);
    const edited = new TransactionInstruction({ programId: swapLike.programId, keys: swapLike.keys, data: Buffer.from([1, 2, 4]) });
    expect(refusal([edited])).toMatch(/does not allow|removed or changed/);
  });

  it("round trip: a real serialized v0 transaction with the same message passes", () => {
    const tx = new VersionedTransaction(built);
    expect(walletChangeRefusal(built, [], VersionedTransaction.deserialize(tx.serialize()).message, [])).toBeNull();
  });
});

describe("fee ceiling and reclaim-only-closes (I1/I2)", () => {
  const snap = { addresses: [owner.toBase58()], pre: { [owner.toBase58()]: { lamports: BigInt(10_000_000) } }, post: { [owner.toBase58()]: { lamports: BigInt(10_000_000) - FEE_CEILING_LAMPORTS - BigInt(1) } } };
  it("a fee over 0.005 SOL is refused by I1 and I2", () => {
    const fee = FEE_CEILING_LAMPORTS + BigInt(1);
    expect(checkCloses(snap, owner.toBase58(), [], fee).violations.join()).toMatch(/above this app's ceiling/);
    const i2 = checkI2(snap, { owner: owner.toBase58(), inputMint: dest.toBase58(), maxDebit: BigInt(1), outputMint: dest.toBase58(), minOut: BigInt(0), feeLamports: fee });
    expect(i2.violations.join()).toMatch(/above this app's ceiling/);
  });
  it("a reclaim that creates a signer-owned account is refused", () => {
    const ata = Keypair.generate().publicKey.toBase58();
    const o = owner.toBase58();
    const s = {
      addresses: [o, ata],
      pre: { [o]: { lamports: BigInt(10_000_000) }, [ata]: null },
      post: { [o]: { lamports: BigInt(10_000_000) - BigInt(2_039_280) - BigInt(5_000) }, [ata]: { lamports: BigInt(2_039_280), token: { mint: dest.toBase58(), owner: o, amount: BigInt(0), program: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" } } },
    };
    expect(checkCloses(s, o, [], BigInt(5_000)).violations.join()).toMatch(/created during a reclaim/);
  });
});

describe("tickets and the sellable rule", () => {
  it("tickets still verify with the derived key, and refuse other bytes", () => {
    process.env.LANDED_KEY_SALT = "unit-test-salt";
    const e = { kind: "reclaim" as const, owner: owner.toBase58(), planned: [dest.toBase58()], feeLamports: "5000", lamports: "1" };
    const t = issue("build", "AAAA", e);
    expect(verify("build", "AAAA", e, t)).toBe(true);
    expect(verify("build", "AAAB", e, t)).toBe(false);
    expect(verify("sim", "AAAA", e, t)).toBe(false);
    delete process.env.LANDED_KEY_SALT;
  });
  it("a Vercel deployment without a secret refuses to issue tickets (preview included)", () => {
    process.env.VERCEL = "1";
    expect(() => issue("build", "AAAA", { kind: "reclaim", owner: owner.toBase58(), planned: [dest.toBase58()], feeLamports: "5000", lamports: "1" })).toThrow(/LANDED_KEY_SALT/);
    delete process.env.VERCEL;
  });
  it("one rule for the Sell button and /api/sell/build", () => {
    expect(sellable({ outputMint: "x", bucket: "sellable", excludedReason: null })).toBe(true);
    expect(sellable({ outputMint: "x", bucket: "stuck" })).toBe(false);
    expect(sellable({ outputMint: "x", bucket: "thin", excludedReason: "unpriced" })).toBe(false);
    expect(sellable({ outputMint: null, bucket: "sellable" })).toBe(false);
  });
});

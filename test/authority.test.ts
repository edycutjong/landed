// a2a r03: the balance checks (I1/I2) also refuse a transaction that leaves every balance intact but hands the wallet
// away — SystemProgram.assign of the signer, a token Approve (delegate), SetAuthority on a signer token account.
// Token bytes are encoded with @solana/spl-token's own AccountLayout, so the decoder offsets are checked against it.
import { describe, expect, it } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import { AccountLayout, AccountState as SplState } from "@solana/spl-token";
import { readFixture } from "./helpers";
import { authorityViolations, decodeTokenAccount, snapshotFromJson, snapshotToJson, stateFromRaw, type Snapshot } from "../lib/received";
import { checkCloses, checkI2, type I2Expect } from "../lib/build-tx";
import { TOKEN_PROGRAM, USDC_MINT } from "../lib/mints";

const SYSTEM = "11111111111111111111111111111111";
const evil = Keypair.generate().publicKey.toBase58();

function tokenBytes(o: { owner: string; amount: bigint; delegate?: string; delegatedAmount?: bigint; closeAuthority?: string }): Uint8Array {
  const buf = Buffer.alloc(AccountLayout.span);
  AccountLayout.encode(
    {
      mint: new PublicKey(USDC_MINT),
      owner: new PublicKey(o.owner),
      amount: o.amount,
      delegateOption: o.delegate ? 1 : 0,
      delegate: o.delegate ? new PublicKey(o.delegate) : PublicKey.default,
      state: SplState.Initialized,
      isNativeOption: 0,
      isNative: BigInt(0),
      delegatedAmount: o.delegatedAmount ?? BigInt(0),
      closeAuthorityOption: o.closeAuthority ? 1 : 0,
      closeAuthority: o.closeAuthority ? new PublicKey(o.closeAuthority) : PublicKey.default,
    },
    buf,
  );
  return new Uint8Array(buf);
}

const loadI2 = (name: string) => {
  const f = readFixture(`simulate/${name}.json`);
  const e = f.expect;
  const x: I2Expect = {
    owner: e.owner,
    inputMint: e.inputMint,
    maxDebit: BigInt(e.maxDebit),
    outputMint: e.outputMint,
    minOut: BigInt(e.minOut),
    feeLamports: BigInt(e.feeLamports),
    closesInput: e.closesInput,
  };
  return { snap: snapshotFromJson(f.snapshot), e: x };
};
const clone = (s: Snapshot) => snapshotFromJson(JSON.parse(JSON.stringify(snapshotToJson(s))));
/** First signer-owned token account that exists on both sides. */
const signerTokenAccount = (s: Snapshot, owner: string) => s.addresses.find((a) => a !== owner && s.pre[a]?.token?.owner === owner && s.post[a]?.token?.owner === owner)!;

describe("token account decoder (offsets checked against spl-token's AccountLayout)", () => {
  it("reads owner, amount, delegate, delegated amount and close authority", () => {
    const owner = Keypair.generate().publicKey.toBase58();
    const t = decodeTokenAccount(TOKEN_PROGRAM, tokenBytes({ owner, amount: BigInt(42), delegate: evil, delegatedAmount: BigInt(7), closeAuthority: evil }))!;
    expect(t).toMatchObject({ owner, amount: BigInt(42), delegate: evil, delegatedAmount: BigInt(7), closeAuthority: evil, mint: USDC_MINT });
    const plain = decodeTokenAccount(TOKEN_PROGRAM, tokenBytes({ owner, amount: BigInt(1) }))!;
    expect(plain.delegate).toBeNull();
    expect(plain.closeAuthority).toBeNull();
  });

  it("stateFromRaw keeps the owning program and data length (a system account has none)", () => {
    expect(stateFromRaw({ lamports: 5, owner: SYSTEM, data: new Uint8Array(0) })).toMatchObject({ program: SYSTEM, dataLen: 0, token: undefined });
  });

  it("the new fields survive the fixture JSON round trip", () => {
    const owner = Keypair.generate().publicKey.toBase58();
    const st = stateFromRaw({ lamports: 2_039_280, owner: TOKEN_PROGRAM, data: tokenBytes({ owner, amount: BigInt(3), delegate: evil, delegatedAmount: BigInt(2) }) })!;
    const s: Snapshot = { addresses: ["a"], pre: { a: st }, post: { a: st } };
    expect(clone(s).pre.a).toEqual(st);
  });
});

describe("I2 refuses authority changes the balances cannot show (recorded mainnet simulations)", () => {
  for (const name of ["i2-usdc-ata", "i2-native-sol"]) {
    it(`${name}: SystemProgram.assign of the signer to another program`, () => {
      const { snap, e } = loadI2(name);
      const s = clone(snap);
      s.pre[e.owner]!.program = SYSTEM;
      s.post[e.owner]!.program = evil;
      expect(checkI2(snap, e).ok).toBe(true); // the recording itself passes
      const r = checkI2(s, e);
      expect(r.ok).toBe(false);
      expect(r.violations.join()).toMatch(/reassigned to program/);
    });

    it(`${name}: a delegate approved on a signer token account`, () => {
      const { snap, e } = loadI2(name);
      const s = clone(snap);
      const a = signerTokenAccount(s, e.owner);
      s.post[a]!.token!.delegate = evil;
      s.post[a]!.token!.delegatedAmount = BigInt(1);
      expect(checkI2(s, e).violations.join()).toMatch(/delegate .* set on signer token account/);
    });
  }

  it("a signer token account handed to another owner", () => {
    const { snap, e } = loadI2("i2-usdc-ata");
    const s = clone(snap);
    const a = signerTokenAccount(s, e.owner);
    s.post[a]!.token!.owner = evil;
    expect(checkI2(s, e).violations.join()).toMatch(/handed to/);
  });

  it("a close authority given away, or a pre-existing delegate's allowance raised", () => {
    const { snap, e } = loadI2("i2-usdc-ata");
    const s = clone(snap);
    const a = signerTokenAccount(s, e.owner);
    s.post[a]!.token!.closeAuthority = evil;
    expect(authorityViolations(s, e.owner).join()).toMatch(/close authority/);
    const t = clone(snap);
    t.pre[a]!.token!.delegate = evil;
    t.pre[a]!.token!.delegatedAmount = BigInt(5);
    t.post[a]!.token!.delegate = evil;
    t.post[a]!.token!.delegatedAmount = BigInt(500);
    expect(authorityViolations(t, e.owner).join()).toMatch(/allowance raised/);
  });

  it("allowed: an existing delegate left as it was, a delegate revoked, the owner as close authority", () => {
    const { snap, e } = loadI2("i2-usdc-ata");
    const s = clone(snap);
    const a = signerTokenAccount(s, e.owner);
    s.pre[a]!.token!.delegate = evil;
    s.pre[a]!.token!.delegatedAmount = BigInt(5);
    s.post[a]!.token!.delegate = evil;
    s.post[a]!.token!.delegatedAmount = BigInt(5);
    expect(authorityViolations(s, e.owner)).toEqual([]);
    s.post[a]!.token!.delegate = null;
    s.post[a]!.token!.closeAuthority = e.owner;
    expect(authorityViolations(s, e.owner)).toEqual([]);
    expect(checkI2(s, e).ok).toBe(true);
  });
});

describe("I1 refuses the same on a recorded close batch", () => {
  const f = readFixture("simulate/i1-reclaim-batch.json");
  const snap = snapshotFromJson(f.snapshot);
  const fee = BigInt(f.feeLamports);
  it("a reclaim that also assigns the signer is refused; the recording passes", () => {
    expect(checkCloses(snap, f.owner, f.planned, fee).ok).toBe(true);
    const s = clone(snap);
    s.pre[f.owner]!.program = SYSTEM;
    s.post[f.owner]!.program = evil;
    s.pre[f.owner]!.dataLen = 0;
    s.post[f.owner]!.dataLen = 0;
    const r = checkCloses(s, f.owner, f.planned, fee);
    expect(r.ok).toBe(false);
    expect(r.violations.join()).toMatch(/reassigned/);
  });
});

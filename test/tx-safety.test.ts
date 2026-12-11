// I2 on recorded mainnet simulations (fixtures/simulate/i2-*.json, written by scripts/sell-cli.ts --record-fixture from
// real Jupiter payloads; nothing signed) and the ONE "received" definition shared with scripts/receipt.ts, tested on a
// real confirmed Jupiter swap that unwrapped to native SOL (fixtures/tx/jup-unwrap-native.json).
import { describe, expect, it } from "vitest";
import { Keypair, TransactionMessage, TransactionInstruction, VersionedTransaction, ComputeBudgetProgram, SystemProgram, PublicKey } from "@solana/web3.js";
import { readFixture } from "./helpers";
import { snapshotFromJson, received, total, snapshotFromConfirmed, type Snapshot } from "../lib/received";
import { checkI2, maxFeeLamports, assertSafeToSign, defaultWrapAndUnwrap, buildCloseTxs, txBytes, TX_MAX_BYTES, RECLAIM_BATCH_MAX, type I2Expect } from "../lib/build-tx";
import { buildReceipt, K3_TOLERANCE } from "../lib/receipt";
import { assertNoPlatformFee } from "../lib/jupiter";
import { sizeRaw } from "../lib/sell-prediction";
import { USDC_MINT, WSOL_MINT } from "../lib/mints";

const load = (name: string) => {
  const f = readFixture(`simulate/${name}.json`);
  const e = f.expect;
  const expect_: I2Expect = {
    owner: e.owner,
    inputMint: e.inputMint,
    maxDebit: BigInt(e.maxDebit),
    outputMint: e.outputMint,
    minOut: BigInt(e.minOut),
    feeLamports: BigInt(e.feeLamports),
    closesInput: e.closesInput,
  };
  return { f, snap: snapshotFromJson(f.snapshot), e: expect_ };
};
const clone = (s: Snapshot): Snapshot => snapshotFromJson(JSON.parse(JSON.stringify({ addresses: s.addresses, pre: ser(s.pre), post: ser(s.post) })));
const ser = (st: Snapshot["pre"]) =>
  Object.fromEntries(Object.entries(st).map(([k, v]) => [k, v && { lamports: v.lamports.toString(), token: v.token && { ...v.token, amount: v.token.amount.toString() } }]));

describe("I2 on recorded simulations (simulated post-balances, not decoded instructions)", () => {
  for (const name of ["i2-wsol-ata", "i2-native-sol", "i2-usdc-ata", "i2-close-input"]) {
    it(`${name}: passes, received ≥ the route minimum and equals Jupiter's quoted out`, () => {
      const { f, snap, e } = load(name);
      expect(f.simulation.err).toBeNull();
      const r = checkI2(snap, e);
      expect(r.violations).toEqual([]);
      expect(r.ok).toBe(true);
      // constant-product pool, same slot state: the simulated fill equals the quote exactly on these recordings
      expect(r.received).toBe(f.quote.outAmount);
      expect(BigInt(r.received) >= BigInt(f.quote.otherAmountThreshold)).toBe(true);
      expect(BigInt(r.debited)).toBe(BigInt(f.input.amount_in));
      expect(f.quote.platformFee).toBeNull();
    });
  }

  it("native unwrap: a pre-existing 21.8-wSOL ATA closed into native SOL reads as the fill, not as 21.8 SOL received", () => {
    const { snap, e } = load("i2-native-sol");
    const owner = e.owner;
    const nativeDelta = snap.post[owner]!.lamports - snap.pre[owner]!.lamports;
    expect(nativeDelta > BigInt(21_000_000_000)).toBe(true); // what a naive "native balance delta" would call received
    const r = checkI2(snap, e);
    expect(r.received).toBe("978");
    expect(r.rent.closed).toHaveLength(1);
    expect(snap.pre[r.rent.closed[0]]!.token!.mint).toBe(WSOL_MINT);
    expect(r.rent.returned).toBe("2039280"); // the closed ATA's rent: reported beside, never inside, received
  });

  it("wSOL-ATA output: the same 978 lamports land as wSOL; native SOL only pays the fee", () => {
    const { snap, e } = load("i2-wsol-ata");
    expect(snap.post[e.owner]!.lamports - snap.pre[e.owner]!.lamports).toBe(-e.feeLamports);
    expect(checkI2(snap, e).received).toBe("978");
  });

  it("100% sell: the input account closed in the same transaction is accepted only when the close was asked for", () => {
    const { snap, e } = load("i2-close-input");
    expect(checkI2(snap, e).ok).toBe(true);
    const r = checkI2(snap, { ...e, closesInput: undefined });
    expect(r.ok).toBe(false);
    expect(r.violations.join()).toMatch(/closed unexpectedly/);
  });

  it("refuses: output lands in an account the signer does not own", () => {
    const { snap, e } = load("i2-usdc-ata");
    const s = clone(snap);
    for (const a of s.addresses) {
      const t = s.post[a]?.token;
      if (t && t.mint === USDC_MINT && t.owner === e.owner) t.owner = Keypair.generate().publicKey.toBase58();
    }
    for (const a of s.addresses) {
      const t = s.pre[a]?.token;
      if (t && t.mint === USDC_MINT && t.owner === e.owner) t.owner = s.post[a]!.token!.owner;
    }
    const r = checkI2(s, e);
    expect(r.ok).toBe(false);
    expect(r.violations.join()).toMatch(/received 0 < route minimum/);
  });

  it("refuses: input debited by more than Δ", () => {
    const { snap, e } = load("i2-usdc-ata");
    const r = checkI2(snap, { ...e, maxDebit: e.maxDebit - BigInt(1) });
    expect(r.violations.join()).toMatch(/input debited .* > Δ/);
  });

  it("refuses: another signer token account decreases", () => {
    const { snap, e } = load("i2-usdc-ata");
    const s = clone(snap);
    const extra = Keypair.generate().publicKey.toBase58();
    s.addresses.push(extra);
    s.pre[extra] = { lamports: BigInt(2039280), token: { mint: Keypair.generate().publicKey.toBase58(), owner: e.owner, amount: BigInt(500), program: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" } };
    s.post[extra] = { lamports: BigInt(2039280), token: { ...s.pre[extra]!.token!, amount: BigInt(0) } };
    expect(checkI2(s, e).violations.join()).toMatch(/decreased 500 → 0/);
  });

  it("refuses: lamports leave the signer beyond the fee (SPL output)", () => {
    const { snap, e } = load("i2-usdc-ata");
    const s = clone(snap);
    s.post[e.owner]!.lamports -= BigInt(10_000);
    expect(checkI2(s, e).violations.join()).toMatch(/lost 10000 lamports beyond the fee/);
  });

  it("refuses: received below the route minimum (SOL output: a lamport leak shows up as less received)", () => {
    const { snap, e } = load("i2-native-sol");
    const s = clone(snap);
    s.post[e.owner]!.lamports -= BigInt(100);
    const r = checkI2(s, e);
    expect(r.received).toBe("878");
    expect(r.violations.join()).toMatch(/received 878 < route minimum/);
  });

  it("I3 gate: never sign after a failed simulation or a failed check", () => {
    expect(() => assertSafeToSign({ ok: false, err: { InstructionError: [2, "Custom"] } }, { ok: true, violations: [] })).toThrow(/simulation failed/);
    expect(() => assertSafeToSign({ ok: true, err: null }, { ok: false, violations: ["x"] })).toThrow(/refusing to sign: x/);
    expect(() => assertSafeToSign({ ok: true, err: null }, { ok: true, violations: [] })).not.toThrow();
  });

  it("no platform fee: a quote carrying one is refused", () => {
    expect(() => assertNoPlatformFee({ platformFee: { amount: "12", feeBps: 20 } })).toThrow(/platform fee/);
    expect(() => assertNoPlatformFee({ platformFee: null })).not.toThrow();
    expect(() => assertNoPlatformFee({ platformFee: { amount: "0", feeBps: 0 } })).not.toThrow();
  });
});

describe("receipt: the same definition on a real confirmed transaction", () => {
  const fx = readFixture("tx/jup-unwrap-native.json");

  it("Jupiter swap that unwrapped to native SOL: received = wSOL into the temp ATA − lamports paid to a third party", () => {
    const r = buildReceipt(fx.tx, { kind: "sell", outMint: WSOL_MINT, outDecimals: 9 });
    // independent figures from getParsedTransaction on the same signature (P1d): 490,101 lamports transferred into the
    // payer's temporary wSOL ATA, which was created and closed in the transaction; 3,905 lamports sent by the payer to
    // 96gYZGLn… (not the payer's account) in the same transaction; fee 5,000
    expect(r.landedOut).toBe(String(490_101 - 3_905));
    expect(r.networkFeeLamports).toBe(5000);
    expect(r.ataRentLamports).toBe(0); // the temp ATA's rent went in and came back inside the transaction
    expect(r.owner).toBe("ECABeTg2TQhk1fEzPYdzy9jegizfCsEQ5zh7xJwZnQFi");
    expect(r.err).toBeNull();
  });

  it("I2 and the receipt agree: checkI2 on the confirmed snapshot computes the same received", () => {
    const { snap, feePayer, feeLamports } = snapshotFromConfirmed(fx.tx);
    expect(received(snap, feePayer, WSOL_MINT, feeLamports)).toBe(BigInt(486_196));
    const i2 = checkI2(snap, { owner: feePayer, inputMint: USDC_MINT, maxDebit: BigInt(27_991), outputMint: WSOL_MINT, minOut: BigInt(1), feeLamports });
    expect(i2.received).toBe("486196");
    expect(i2.debited).toBe("27991"); // USDC 2,003,558 → 1,975,567 raw in the same transaction
    expect(i2.ok).toBe(true);
    // Δtotal = received − fee
    expect(total(snap, "post", feePayer) - total(snap, "pre", feePayer)).toBe(BigInt(486_196 - 5000));
  });

  it("K3 rule: |landed − predicted| / predicted ≤ 2% in output-token units", () => {
    expect(K3_TOLERANCE).toBe(0.02);
    const at = (pred: number) => buildReceipt(fx.tx, { kind: "sell", outMint: WSOL_MINT, outDecimals: 9, predictedOut: String(pred), gateK3: true });
    expect(at(486_196).k3).toEqual({ tolerancePct: 2, pass: true });
    // landed 486,196: predicted 496,118 → Δ = −1.99993% (pass); 496,119 → −2.00012% (fail); exact integer test, no rounding
    expect(at(496_118).k3?.pass).toBe(true);
    expect(at(496_119).k3?.pass).toBe(false);
    // over-delivery: predicted 476,663 → +1.99995% (pass); 476,662 → +2.00016% (fail)
    expect(at(476_663).k3?.pass).toBe(true);
    expect(at(476_662).k3?.pass).toBe(false);
    expect(buildReceipt(fx.tx, { kind: "sell", outMint: WSOL_MINT, outDecimals: 9, predictedOut: "486196" }).k3).toBeUndefined();
  });

  it("refuses an owner that is not the fee payer", () => {
    expect(() => buildReceipt(fx.tx, { kind: "sell", outMint: WSOL_MINT, outDecimals: 9, owner: Keypair.generate().publicKey.toBase58() })).toThrow(/not the fee payer/);
  });
});

describe("fees, sizes, wrap default", () => {
  const payer = Keypair.generate().publicKey;
  const bh = PublicKey.default.toBase58();
  const msg = (ixs: TransactionInstruction[]) =>
    new TransactionMessage({ payerKey: payer, recentBlockhash: bh, instructions: ixs }).compileToV0Message();
  const xfer = () => SystemProgram.transfer({ fromPubkey: payer, toPubkey: Keypair.generate().publicKey, lamports: 1 });

  it("max fee = 5,000 per signature + ceil(CU limit × µlamports / 1e6)", () => {
    expect(maxFeeLamports(msg([ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1_000 }), xfer()]))).toBe(BigInt(5200));
    expect(maxFeeLamports(msg([ComputeBudgetProgram.setComputeUnitLimit({ units: 123_457 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1 }), xfer()]))).toBe(BigInt(5001));
    expect(maxFeeLamports(msg([xfer()]))).toBe(BigInt(5000));
    // price without a limit: the runtime default of 200,000 CU per non-compute-budget instruction
    expect(maxFeeLamports(msg([ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10 }), xfer(), xfer()]))).toBe(BigInt(5000 + 4));
  });

  it("recorded simulations charged exactly the computed fee", () => {
    for (const n of ["i2-wsol-ata", "i2-usdc-ata"]) {
      const { snap, e } = load(n);
      expect(snap.post[e.owner]!.lamports - snap.pre[e.owner]!.lamports).toBe(-e.feeLamports);
    }
  });

  it("close batches: ≤ 26 per transaction and never over 1,232 bytes", () => {
    const accs = Array.from({ length: 60 }, () => ({ account: Keypair.generate().publicKey.toBase58(), program: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" }));
    const txs = buildCloseTxs(payer.toBase58(), accs, bh);
    expect(txs.map((t) => t.accounts.length)).toEqual([RECLAIM_BATCH_MAX, RECLAIM_BATCH_MAX, 8]);
    for (const t of txs) expect(t.bytes).toBeLessThanOrEqual(TX_MAX_BYTES);
    expect(txs.flatMap((t) => t.accounts)).toEqual(accs.map((a) => a.account));
    expect(txBytes(txs[0].tx as VersionedTransaction)).toBe(txs[0].bytes);
  });

  it("SOL exit unwraps to native unless the wallet already holds wSOL; other exits never wrap", () => {
    expect(defaultWrapAndUnwrap(WSOL_MINT, false)).toBe(true);
    expect(defaultWrapAndUnwrap(WSOL_MINT, true)).toBe(false);
    expect(defaultWrapAndUnwrap(USDC_MINT, false)).toBe(false);
  });

  it("sizeRaw: 100% is the exact balance; fractions floor; out of range throws", () => {
    expect(sizeRaw(BigInt("11064547654565"), 1)).toBe(BigInt("11064547654565"));
    expect(sizeRaw(BigInt("11064547654565"), 0.002)).toBe(BigInt("22129095309"));
    expect(sizeRaw(BigInt(3), 0.5)).toBe(BigInt(1));
    expect(() => sizeRaw(BigInt(1), 0)).toThrow();
    expect(() => sizeRaw(BigInt(1), 1.01)).toThrow();
  });
});

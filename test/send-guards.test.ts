// Guards on the human's send path: a failed transaction is never a K3 verdict; K3 is one fill (a broadcast without a
// receipt, or a landed fill, blocks a second); keyfiles in either format a human is likely to have. Throwaway keys only.
import { describe, expect, it } from "vitest";
import { Keypair } from "@solana/web3.js";
import { readFixture } from "./helpers";
import { buildReceipt, expiryVerdict } from "../lib/receipt";
import { inside } from "../lib/keyfile";
import { k3SendBlocker } from "../lib/k3-guard";
import { base58Decode, parseSecret } from "../lib/keyfile";
import { base58Encode } from "../lib/base58";
import { WSOL_MINT } from "../lib/mints";

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const b58encode = (bytes: Uint8Array) => {
  let n = BigInt("0x" + (Buffer.from(bytes).toString("hex") || "0"));
  let s = "";
  while (n > BigInt(0)) {
    s = B58[Number(n % BigInt(58))] + s;
    n /= BigInt(58);
  }
  for (const b of bytes) {
    if (b !== 0) break;
    s = "1" + s;
  }
  return s;
};

describe("a transaction that failed on chain is not a fill", () => {
  const fx = readFixture("tx/jup-unwrap-native.json");
  it("no K3 verdict, no delta, fill:false — even though the fee was spent", () => {
    const failed = { ...fx.tx, meta: { ...fx.tx.meta, err: { InstructionError: [3, { Custom: 6001 }] } } };
    const r = buildReceipt(failed, { kind: "sell", outMint: WSOL_MINT, outDecimals: 9, predictedOut: "486196", gateK3: true });
    expect(r.fill).toBe(false);
    expect(r.k3).toBeUndefined();
    expect(r.deltaPct).toBeNull();
    const ok = buildReceipt(fx.tx, { kind: "sell", outMint: WSOL_MINT, outDecimals: 9, predictedOut: "486196", gateK3: true });
    expect(ok.fill).toBe(true);
    expect(ok.k3?.pass).toBe(true);
  });
});

describe("K3 is a single fill", () => {
  const plan = (f: string, sent?: string) => ({ file: `receipts/${f}.plan.json`, json: sent ? { sent: { signature: sent, at: "t" } } : {} });
  const receipt = (f: string, fill: boolean, sig = "SIG") => ({ file: `receipts/${f}.receipt.json`, json: { fill, signature: sig } });

  it("clear when nothing was sent, or only predictions exist", () => {
    expect(k3SendBlocker([])).toBeNull();
    expect(k3SendBlocker([plan("k3-PEPE-1")])).toBeNull();
  });
  it("blocks after a landed K3 fill", () => {
    expect(k3SendBlocker([plan("k3-PEPE-1", "S1"), receipt("k3-PEPE-1", true, "S1")])).toMatch(/K3 already ran: S1/);
  });
  it("blocks a broadcast that has no receipt yet, and names the recovery command", () => {
    expect(k3SendBlocker([plan("k3-PEPE-1", "S1")])).toMatch(/receipt\.ts S1 --prediction receipts\/k3-PEPE-1\.plan\.json/);
  });
  it("a failed transaction, or one that never landed (both fill:false), does not block a retry", () => {
    expect(k3SendBlocker([plan("k3-PEPE-1", "S1"), receipt("k3-PEPE-1", false, "S1")])).toBeNull();
    const never = { file: "receipts/k3-PEPE-1.receipt.json", json: { signature: "S1", fill: false, neverLanded: true } };
    expect(k3SendBlocker([plan("k3-PEPE-1", "S1"), never])).toBeNull();
  });
});

describe("keyfile formats (throwaway key generated here)", () => {
  const kp = Keypair.generate();
  it("solana-keygen JSON array", () => {
    expect(Keypair.fromSecretKey(parseSecret(JSON.stringify(Array.from(kp.secretKey)))).publicKey.equals(kp.publicKey)).toBe(true);
  });
  it("base58 private-key export (Phantom / Solflare), with surrounding whitespace", () => {
    const text = `\n ${b58encode(kp.secretKey)} \n`;
    expect(Keypair.fromSecretKey(parseSecret(text)).publicKey.equals(kp.publicKey)).toBe(true);
  });
  it("base58Encode matches web3.js on real keys (the signature marker uses it)", () => {
    for (let i = 0; i < 20; i++) {
      const k = Keypair.generate().publicKey;
      expect(base58Encode(k.toBytes())).toBe(k.toBase58());
    }
    expect(base58Encode(new Uint8Array(32))).toBe("11111111111111111111111111111111");
  });
  it("base58 decode round-trips leading zero bytes", () => {
    const bytes = Uint8Array.from([0, 0, 7, 255, 1]);
    expect(Array.from(base58Decode(b58encode(bytes)))).toEqual(Array.from(bytes));
  });
  it("a public address, a short array or garbage is refused with the format help", () => {
    expect(() => parseSecret(kp.publicKey.toBase58())).toThrow(/32 bytes, not 64 .*public address/);
    expect(() => parseSecret("[1,2,3]")).toThrow(/not 64 bytes/);
    expect(() => parseSecret("not a key!")).toThrow(/expected either a solana-keygen keyfile/);
  });
});

describe("never landed: only after the finalized height passed the blockhash's last valid height and both re-reads are empty", () => {
  it("slow but still valid → retry, never 'never landed'", () => {
    expect(expiryVerdict({ finalizedHeight: 100, lastValidBlockHeight: 100, statusAfter: null, txAfter: null })).toBe("retry");
    expect(expiryVerdict({ finalizedHeight: 99, lastValidBlockHeight: 100, statusAfter: null, txAfter: null })).toBe("retry");
  });
  it("expired and absent on both re-reads → never landed", () => {
    expect(expiryVerdict({ finalizedHeight: 101, lastValidBlockHeight: 100, statusAfter: null, txAfter: null })).toBe("never-landed");
  });
  it("a late landing seen by either re-read wins", () => {
    expect(expiryVerdict({ finalizedHeight: 150, lastValidBlockHeight: 100, statusAfter: { confirmationStatus: "confirmed" }, txAfter: null })).toBe("found");
    expect(expiryVerdict({ finalizedHeight: 150, lastValidBlockHeight: 100, statusAfter: null, txAfter: { slot: 1 } })).toBe("found");
  });
});

describe("repository containment", () => {
  it("a child whose name starts with '..' is inside; '..' and '../x' are outside", () => {
    expect(inside("/r/build/..k/key.json", "/r/build")).toBe(true);
    expect(inside("/r/build/a/key.json", "/r/build")).toBe(true);
    expect(inside("/r/build", "/r/build")).toBe(true);
    expect(inside("/r/key.json", "/r/build")).toBe(false);
    expect(inside("/r", "/r/build")).toBe(false);
  });
});

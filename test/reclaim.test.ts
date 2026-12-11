// I1 for Reclaim: what is planned (fresh-read rules) and what the simulated post-state must show
// (fixtures/simulate/i1-reclaim-batch.json: a real 26-close batch simulated on a public junk wallet; nothing signed).
import { describe, expect, it } from "vitest";
import { Keypair } from "@solana/web3.js";
import { readFixture } from "./helpers";
import { planReclaim, whyNotClosable, type ParsedTokenAccount } from "../lib/reclaim";
import { checkCloses } from "../lib/build-tx";
import { snapshotFromJson } from "../lib/received";
import { TOKEN_2022_PROGRAM, TOKEN_PROGRAM } from "../lib/mints";

const owner = Keypair.generate().publicKey.toBase58();
const other = Keypair.generate().publicKey.toBase58();
const acc = (over: Partial<ParsedTokenAccount["info"]> = {}, lamports = 2_039_280, program = TOKEN_PROGRAM): ParsedTokenAccount => ({
  pubkey: Keypair.generate().publicKey.toBase58(),
  program,
  lamports,
  info: { mint: Keypair.generate().publicKey.toBase58(), owner, state: "initialized", tokenAmount: { amount: "0", decimals: 6 }, ...over },
});

describe("I1 planning (fresh read → closable or a named reason)", () => {
  it("closes only zero-balance, signer-owned, signer-closable, unfrozen accounts", () => {
    expect(whyNotClosable(acc(), owner)).toBeNull();
    expect(whyNotClosable(acc({ tokenAmount: { amount: "1", decimals: 6 } }), owner)).toBe("holds tokens");
    expect(whyNotClosable(acc({ owner: other }), owner)).toBe("not owned by this wallet");
    expect(whyNotClosable(acc({ closeAuthority: other }), owner)).toBe("close authority is another wallet");
    expect(whyNotClosable(acc({ closeAuthority: owner }), owner)).toBeNull();
    expect(whyNotClosable(acc({ state: "frozen" }), owner)).toBe("frozen");
    expect(whyNotClosable(acc({ state: "uninitialized" }), owner)).toBe("not initialized");
    expect(whyNotClosable(acc({ delegate: other }), owner)).toBeNull(); // a delegate cannot stop the owner closing an empty account
  });

  it("Token-2022: withheld transfer fees and confidential-transfer state are left alone", () => {
    const t22 = (extensions: ParsedTokenAccount["info"]["extensions"]) => acc({ extensions }, 2_074_080, TOKEN_2022_PROGRAM);
    expect(whyNotClosable(t22([{ extension: "transferFeeAmount", state: { withheldAmount: 7 } }]), owner)).toBe("withheld transfer fees");
    expect(whyNotClosable(t22([{ extension: "transferFeeAmount", state: { withheldAmount: 0 } }]), owner)).toBeNull();
    expect(whyNotClosable(t22([{ extension: "confidentialTransferAccount", state: {} }]), owner)).toBe("confidential transfer state");
    expect(whyNotClosable(t22([{ extension: "immutableOwner" }]), owner)).toBeNull();
  });

  it("sums each account's own lamports (old empties hold ~2.04M, new ones less), largest first, de-duplicated", () => {
    const a = acc({}, 2_039_280);
    const b = acc({}, 754_475);
    const c = acc({ tokenAmount: { amount: "5", decimals: 0 } });
    const d = acc({ state: "frozen" }, 999);
    const p = planReclaim(owner, [b, a, c, d, a]);
    expect(p.closable.map((x) => x.account)).toEqual([a.pubkey, b.pubkey]);
    expect(p.lamports).toBe(2_039_280 + 754_475);
    expect(p.nonEmpty).toBe(1);
    expect(p.notClosable).toEqual([{ account: d.pubkey, mint: d.info.mint, lamports: 999, reason: "frozen" }]);
  });
});

describe("I1 on a recorded simulated close batch", () => {
  const f = readFixture("simulate/i1-reclaim-batch.json");
  const snap = snapshotFromJson(f.snapshot);
  const fee = BigInt(f.feeLamports);

  it("exactly the planned accounts closed, every lamport back to the signer (Δ = −fee)", () => {
    const r = checkCloses(snap, f.owner, f.planned, fee);
    expect(r.violations).toEqual([]);
    expect(r.closed.sort()).toEqual([...f.planned].sort());
    expect(f.planned).toHaveLength(26);
    const back = f.planned.reduce((t: bigint, a: string) => t + snap.pre[a]!.lamports, BigInt(0));
    expect(snap.post[f.owner]!.lamports - snap.pre[f.owner]!.lamports).toBe(back - fee);
    expect(r.lamportsReturned).toBe(back.toString());
  });

  it("refuses: an account closed that was not planned", () => {
    const r = checkCloses(snap, f.owner, f.planned.slice(1), fee);
    expect(r.ok).toBe(false);
    expect(r.violations.join()).toMatch(/closed but not planned/);
  });

  it("refuses: rent diverted away from the signer", () => {
    const s = snapshotFromJson(f.snapshot);
    s.post[f.owner]!.lamports -= BigInt(1);
    expect(checkCloses(s, f.owner, f.planned, fee).violations.join()).toMatch(/expected exactly −fee/);
  });

  it("refuses: a planned account left open or holding tokens", () => {
    const s = snapshotFromJson(f.snapshot);
    const p0 = f.planned[0];
    s.post[p0] = s.pre[p0];
    expect(checkCloses(s, f.owner, f.planned, fee).violations.join()).toMatch(/still open/);
    const t = snapshotFromJson(f.snapshot);
    t.pre[p0]!.token!.amount = BigInt(3);
    expect(checkCloses(t, f.owner, f.planned, fee).violations.join()).toMatch(/held 3 tokens/);
  });
});

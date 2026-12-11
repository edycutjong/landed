import { describe, expect, it } from "vitest";
import { decodeFees, type RawAccount } from "../lib/pool-fee-rpc";
import { PROGRAMS, decodeDlmmBaseFee, decodeWhirlpoolFee, resolveFee, type DecodedFee } from "../lib/pool-fee";
import { readFixture } from "./helpers";

// Recorded 2026-12-12 from mainnet (scripts/record.ts): pool account headers, config accounts, and what was decoded live.
const rec = readFixture("fees/accounts.json");
const toRaw = (a: { address: string; owner: string; data: string }): RawAccount => ({ address: a.address, owner: a.owner, data: new Uint8Array(Buffer.from(a.data, "base64")) });
const accounts: RawAccount[] = rec.accounts.map(toRaw);
const configs = new Map<string, RawAccount>(rec.configs.map((c: any) => [c.address, toRaw(c)]));
const decoded = decodeFees(accounts, configs);
const byOwner = (owner: string) => accounts.filter((a) => a.owner === owner);

describe("on-chain fee decoders on recorded mainnet accounts", () => {
  it("re-decoding the recorded bytes reproduces every fee decoded live", () => {
    const live = rec.decoded as Record<string, DecodedFee>;
    // 133 of the 149 recorded pools + the 3 reference pools; the 16 others are curve / unknown programs or a DAMM v2
    // pool on a time-based fee schedule (no fixed fee field → no on-chain fee)
    expect(Object.keys(live).length).toBe(136);
    for (const [addr, f] of Object.entries(live)) expect(decoded.get(addr)?.pct, addr).toBe(f.pct);
  });

  it("known tiers: Orca SOL/USDC 0.04%, Raydium CLMM SOL/USDC 0.04%, Raydium AMM v4 SOL/USDC 0.25%", () => {
    expect(decoded.get(rec.reference.orcaSolUsdc004)?.pct).toBe(0.04);
    expect(decoded.get(rec.reference.raydiumClmmSolUsdc004)?.pct).toBe(0.04);
    expect(decoded.get(rec.reference.raydiumAmmV4SolUsdc025)?.pct).toBe(0.25);
  });

  it("Raydium AMM v4: every recorded pool is 25/10000", () => {
    const pools = byOwner(PROGRAMS.raydiumAmmV4);
    expect(pools.length).toBeGreaterThanOrEqual(40);
    for (const p of pools) expect(decoded.get(p.address)?.pct).toBe(0.25);
  });

  it("Orca: a non-adaptive pool's fee is a function of its tick spacing (one tier per spacing)", () => {
    const tier = new Map<number, number>();
    let n = 0;
    for (const p of byOwner(PROGRAMS.orca)) {
      const d = decodeWhirlpoolFee(p.data);
      if (d.detail.includes("adaptive")) continue;
      n++;
      if (tier.has(d.tickSpacing)) expect(d.feeRate, p.address).toBe(tier.get(d.tickSpacing));
      else tier.set(d.tickSpacing, d.feeRate);
    }
    expect(n).toBeGreaterThan(15);
    expect(tier.get(1)).toBe(100); // 0.01%
    expect(tier.get(64)).toBe(3000); // 0.30%
  });

  it("Meteora DLMM: bin_step matches its PDA seed on every recorded pool (layout check) and the base fee is bf·step·10/1e9", () => {
    const pools = byOwner(PROGRAMS.meteoraDlmm);
    expect(pools.length).toBeGreaterThan(10);
    for (const p of pools) {
      const d = decodeDlmmBaseFee(p.data);
      expect(d.pct).toBeCloseTo(((d.baseFactor * d.binStep * 10 * 10 ** d.powerFactor) / 1e9) * 100, 12);
    }
  });

  it("PumpSwap: every pool reads the one GlobalConfig (20+5+5 bps = 0.30%)", () => {
    const pools = byOwner(PROGRAMS.pumpSwap);
    expect(pools.length).toBeGreaterThan(10);
    for (const p of pools) expect(decoded.get(p.address)?.pct).toBe(0.3);
  });

  it("a corrupted layout is refused, never guessed (falls back to the labelled default)", () => {
    const dlmm = byOwner(PROGRAMS.meteoraDlmm)[0];
    const broken = new Uint8Array(dlmm.data);
    broken[80] ^= 0xff; // bin_step no longer matches its seed
    const out = decodeFees([{ ...dlmm, data: broken }], new Map());
    expect(out.has(dlmm.address)).toBe(false);
  });

  it("the program owner picks the decoder: a Raydium CLMM pool owned by another program is not decoded", () => {
    const clmm = byOwner(PROGRAMS.raydiumClmm)[0];
    const out = decodeFees([{ ...clmm, owner: "SomeOtherProgram1111111111111111111111111" }], configs);
    expect(out.size).toBe(0);
  });
});

describe("resolveFee order", () => {
  const oc = new Map<string, DecodedFee>([["P", { pct: 1, detail: "x" }]]);
  it("CoinGecko field first, then on-chain, then the DEX default, else null (→ unresolved)", () => {
    expect(resolveFee({ address: "P", dex: "raydium", feePct: 0.05 }, oc)).toMatchObject({ pct: 0.05, source: "coingecko" });
    expect(resolveFee({ address: "P", dex: "raydium", feePct: null }, oc)).toMatchObject({ pct: 1, source: "onchain" });
    expect(resolveFee({ address: "Q", dex: "raydium", feePct: null }, oc, PROGRAMS.raydiumAmmV4)).toMatchObject({ pct: 0.25, source: "dex-default" });
    expect(resolveFee({ address: "Q", dex: "orca", feePct: null }, oc)).toMatchObject({ pct: null, source: null });
  });
});

describe("labelled default needs the owning program where the DEX id is ambiguous", () => {
  it("raydium: AMM v4 owner → 0.25% default; CPMM owner or unknown owner → null (unresolved)", () => {
    const pl = { address: "Q", dex: "raydium", feePct: null };
    expect(resolveFee(pl, new Map(), PROGRAMS.raydiumAmmV4)).toMatchObject({ pct: 0.25, source: "dex-default" });
    expect(resolveFee(pl, new Map(), PROGRAMS.raydiumCpmm)).toMatchObject({ pct: null, source: null });
    expect(resolveFee(pl, new Map())).toMatchObject({ pct: null, source: null });
  });
  it("pumpswap is one program: its default holds without an owner read, never for another owner", () => {
    const pl = { address: "Q", dex: "pumpswap", feePct: null };
    expect(resolveFee(pl, new Map())).toMatchObject({ pct: 0.3, source: "dex-default" });
    expect(resolveFee(pl, new Map(), PROGRAMS.pumpSwap)).toMatchObject({ pct: 0.3 });
    expect(resolveFee(pl, new Map(), PROGRAMS.orca)).toMatchObject({ pct: null });
  });
});

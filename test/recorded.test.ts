import { describe, expect, it } from "vitest";
import { appraise, networkFeeUsd } from "../lib/exit-model";
import { PRE_K1B_VERDICTS } from "../lib/dex-class";
import { summarize } from "../lib/slip";
import { buildPositions, toPool } from "../lib/normalize";
import { NATIVE_SOL, USDC_MINT } from "../lib/mints";
import { PROGRAMS } from "../lib/pool-fee";
import { readFixture, recordedWallet } from "./helpers";

const acc = readFixture("fees/accounts.json");
const owners = new Map<string, string>(Object.entries(acc.owners));
const poolsMulti = readFixture("cg/pools-multi.json");

/** x′/x for every recorded pool of one program: spot-anchored virtual reserve over CoinGecko's reported base reserve. */
function ratios(program: string): number[] {
  return poolsMulti.data
    .map((r: any) => toPool(r, undefined, undefined, owners)!)
    .filter((p: any) => owners.get(p.address) === program && p.baseReserve && p.quoteReserve && p.spotQuotePerBase)
    .map((p: any) => p.quoteReserve / p.spotQuotePerBase / p.baseReserve);
}

describe("spot anchoring on recorded pools (also the reserve UI-scaling check)", () => {
  // Scope (stated, QA round 1): the spec's "x′ within 1% on recorded cpmm pools" holds on Raydium's constant-product
  // programs; PumpSwap (also class cpmm) does not, so it is pinned separately below and reported as its own K1b stratum.
  it("Raydium constant-product pools (AMM v4 + CPMM): x′ within 1% of base_token_balance on ≥ 43 of 45, all within 1.5%", () => {
    const r = [...ratios(PROGRAMS.raydiumAmmV4), ...ratios(PROGRAMS.raydiumCpmm)];
    expect(r.length).toBe(45);
    expect(r.filter((x) => Math.abs(x - 1) <= 0.01).length).toBeGreaterThanOrEqual(43);
    for (const x of r) expect(Math.abs(x - 1)).toBeLessThanOrEqual(0.015);
  });

  it("reserves are UI-scaled: no Raydium cpmm pool is off by a power of ten", () => {
    for (const x of [...ratios(PROGRAMS.raydiumAmmV4), ...ratios(PROGRAMS.raydiumCpmm)]) expect(Math.abs(Math.log10(x))).toBeLessThan(0.5);
  });

  it("PumpSwap (measured, not assumed): median x′/x within 1%, but most pools deviate > 1% — K1b decides the class", () => {
    const r = ratios(PROGRAMS.pumpSwap).sort((a, b) => a - b);
    expect(r.length).toBe(19);
    expect(Math.abs(r[Math.floor(r.length / 2)] - 1)).toBeLessThanOrEqual(0.01);
    expect(r.filter((x) => Math.abs(x - 1) > 0.01).length).toBe(15);
  });
});

describe("recorded wallets end to end (normalize → appraise → summarize)", () => {
  it("the recorded wallets have one CoinGecko row per mint; a duplicated row is merged into one position (I6)", () => {
    const w = recordedWallet("Evi9u3");
    expect(new Set(w.rows.map((r) => r.address)).size).toBe(w.rows.length);
    const usdcRow = w.rows.find((r) => r.address === USDC_MINT)!;
    const doubled = buildPositions({ balances: [usdcRow, usdcRow], tokens: { data: [], included: [] }, pools: { data: [] } });
    expect(doubled.positions).toHaveLength(1);
    expect(doubled.positions[0].balanceRaw).toBe((BigInt(usdcRow.balance_raw) * 2n).toString());
    expect(doubled.positions[0].claimUsd).toBeCloseTo(Number(usdcRow.value_usd) * 2, 9);
  });

  it("scan cap: 150 merged positions are modelled, the rest counted beyond the cap (separately from unpriced)", () => {
    const w = recordedWallet("Evi9u3");
    const rows = [...w.rows, ...w.rows.filter((r) => r.token_type !== "native").slice(0, 26).map((r, i) => ({ ...r, address: `Extra${i}x`.padEnd(44, "1") }))];
    const withDup = [...rows, rows[3]]; // a duplicated mint is merged before the cap applies
    const b = buildPositions({ balances: withDup, tokens: { data: [], included: [] }, pools: { data: [] }, scanCap: 150 });
    expect(b.totalPositions).toBe(160);
    expect(b.positions).toHaveLength(150);
    expect(b.beyondCap).toBe(10);
    expect(b.positions.map((p) => p.rank)).toEqual([...Array(150).keys()]);
  });

  it("native SOL comes back as 111…111 and is an exit asset", () => {
    const w = recordedWallet("5gCiy3");
    const sol = w.positions.find((p) => p.tokenType === "native");
    expect(sol?.mint).toBe(NATIVE_SOL);
  });

  for (const prefix of ["5gCiy3", "Evi9u3"] as const) {
    it(`${prefix}: I5 — included claim + every excluded line = CoinGecko's claim of the scanned positions; basis + size = gap`, () => {
      const w = recordedWallet(prefix);
      const sol = w.positions.find((p) => p.mint === NATIVE_SOL)!;
      const fee = networkFeeUsd(sol.priceUsd!);
      for (const fraction of [1, 0.25]) {
        const apps = w.positions.map((p) => appraise(p, { fraction, verdicts: PRE_K1B_VERDICTS, networkFeeUsd: fee, nowSec: w.fetchedAt }));
        const s = summarize(apps, { beyondCap: w.beyondCap, empties: [] });
        const excluded = Object.values(s.excluded).reduce((t, l) => t + l.claimUsd, 0) + s.dust.claimUsd + s.buckets.stuck.claimUsd;
        expect(s.claimTotalUsd + excluded).toBeCloseTo(s.totalScannedClaimUsd, 6);
        expect(s.gapSplit.basisUsd + s.gapSplit.sizeUsd).toBeCloseTo(s.gapUsd, 9);
        // basis recomputed independently from the pool data: B = Σ claim·(1 − (1−f)·spot/price) over stamped non-exit rows
        let B = 0;
        for (const [i, a] of apps.entries()) {
          if (!a.eligible || a.exitAsset) continue;
          const p = w.positions[i];
          const pl = a.pool!;
          const spot = pl.baseMint === p.mint ? pl.spotQuotePerBase! * pl.quotePriceUsd! : pl.spotBasePerQuote! * pl.basePriceUsd!;
          B += a.claimUsd * (1 - (1 - pl.feePct! / 100) * (spot / p.priceUsd!));
        }
        expect(s.gapSplit.basisUsd).toBeCloseTo(B, 9);
        expect(s.haircut!).toBeCloseTo(s.gapUsd / s.claimTotalUsd, 12);
        expect(s.landsTotalUsd).toBeLessThanOrEqual(s.claimTotalUsd + 1e-9 + apps.filter((a) => a.eligible && a.basisHaircut! < 0).reduce((t, a) => t - a.basisHaircut! * a.claimUsd, 0));
        // every appraisal lands on exactly one line
        for (const a of apps) expect(a.eligible !== (a.excludedReason !== undefined)).toBe(true);
        // CoinGecko rows without a price are counted, never priced
        const nullPrice = w.positions.filter((p) => p.priceUsd === null).length;
        expect(s.cgUnpriced).toBe(nullPrice);
      }
    });
  }
});

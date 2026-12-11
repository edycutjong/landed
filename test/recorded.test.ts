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

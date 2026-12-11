import { describe, expect, it } from "vitest";
import { deriveBandConfig, headlineBand, positionBand, quantile, sizeBucket, MIN_CELL_ROWS, type BandConfig } from "../lib/band";
import { appraise } from "../lib/exit-model";
import { PRE_K1B_VERDICTS } from "../lib/dex-class";
import { USDC_MINT } from "../lib/mints";
import { position } from "./helpers";

const rows = (dexClass: any, size: number, es: number[]) => es.map((e) => ({ dexClass, size, e }));
const range = (n: number, lo: number, hi: number) => Array.from({ length: n }, (_, i) => lo + ((hi - lo) * i) / (n - 1));

describe("band math (signed e, (class, size) cells)", () => {
  it("quantile interpolates linearly", () => {
    expect(quantile([0, 10], 0.1)).toBeCloseTo(1, 12);
    expect(quantile([5], 0.9)).toBe(5);
    expect(quantile([], 0.5)).toBeNull();
  });
  it("slider ≥ 50% uses the 100% rows, below 50% the 25% rows", () => {
    expect(sizeBucket(1)).toBe("100");
    expect(sizeBucket(0.5)).toBe("100");
    expect(sizeBucket(0.49)).toBe("25");
  });
  it(`a (class, size) cell needs ≥ ${MIN_CELL_ROWS} rows; otherwise the size bucket's pooled quantiles are used and flagged`, () => {
    const cfg = deriveBandConfig([...rows("cpmm", 1, range(15, -0.1, 0.2)), ...rows("clmm", 1, range(14, -0.5, 0.5))], "2026-12-12");
    expect(cfg.cells["cpmm:100"]?.n).toBe(15);
    expect(cfg.cells["clmm:100"]).toBeUndefined();
    expect(cfg.pooled["100"]?.n).toBe(29);
    expect(positionBand(100, "cpmm", 1, cfg)!.pooled).toBe(false);
    expect(positionBand(100, "clmm", 1, cfg)!.pooled).toBe(true);
    expect(positionBand(100, "cpmm", 0.25, cfg)).toBeNull(); // no 25% rows at all → no band, never a guessed one
  });
  it("position band = [lands/(1+P90), lands/(1+P10)] (positive e = model over-predicts)", () => {
    const cfg: BandConfig = { cells: { "cpmm:100": { p10: -0.1, p90: 0.25, n: 20 } }, pooled: {}, benchDate: "d", coverage: null };
    const b = positionBand(100, "cpmm", 1, cfg)!;
    expect(b.lo).toBeCloseTo(80, 9);
    expect(b.hi).toBeCloseTo(100 / 0.9, 9);
  });
});

describe("headline band over the I5 set", () => {
  const cfg = (coverage: BandConfig["coverage"]): BandConfig => ({
    cells: { "cpmm:100": { p10: -0.05, p90: 0.05, n: 20 } },
    pooled: { "100": { p10: -0.05, p90: 0.05, n: 20 } },
    benchDate: "2026-12-12",
    coverage,
  });
  const apps = () => [
    appraise(position({ balance: 1_000, claimUsd: 10 }), { fraction: 1, verdicts: PRE_K1B_VERDICTS, networkFeeUsd: 0 }),
    appraise(position({ mint: USDC_MINT, balance: 50, priceUsd: 1, claimUsd: 50, pools: [] }), { fraction: 1, verdicts: PRE_K1B_VERDICTS, networkFeeUsd: 0 }),
  ];
  it("sums position bands; exit assets contribute exactly their value", () => {
    const a = apps();
    const b = headlineBand(a, cfg({ wallets: 12, share: 0.9 }), 1e9)!;
    expect(b.lo).toBeCloseTo(a[0].netUsd / 1.05 + 50, 9);
    expect(b.hi).toBeCloseTo(a[0].netUsd / 0.95 + 50, 9);
  });
  it('"likely between" only with coverage ≥ 80% on ≥ 10 holdout wallets; otherwise "bench error range"', () => {
    expect(headlineBand(apps(), cfg({ wallets: 10, share: 0.8 }), 1e9)!.label).toBe("likely between");
    expect(headlineBand(apps(), cfg({ wallets: 10, share: 0.79 }), 1e9)!.label).toBe("bench error range");
    expect(headlineBand(apps(), cfg({ wallets: 9, share: 1 }), 1e9)!.label).toBe("bench error range");
    expect(headlineBand(apps(), cfg({ wallets: 5, share: 1 }), 1e9)!.label).toBe("bench error range");
    expect(headlineBand(apps(), cfg({ wallets: 4, share: 1 }), 1e9)!.label).toBe("bench error range");
    expect(headlineBand(apps(), cfg(null), 1e9)!.label).toBe("bench error range");
  });
  it("an exit-assets-only set is exact: no insideError, the label stays", () => {
    const only = [apps()[1]];
    const b = headlineBand(only, cfg({ wallets: 12, share: 0.9 }), 50)!;
    expect(b.lo).toBe(50);
    expect(b.hi).toBe(50);
    expect(b.insideError).toBe(false);
  });
  it("when the band's upper end reaches the struck claim, no band label is printed (gap inside measured error)", () => {
    const b = headlineBand(apps(), cfg({ wallets: 12, share: 0.9 }), 50)!;
    expect(b.insideError).toBe(true);
    expect(b.label).toBeNull();
  });
});

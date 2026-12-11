// Headline band (complexity §2). Signed error e = (model − route)/route, positive = the model over-predicts.
// P10/P90 of e are kept per (DEX class, size bucket); a cell with < 15 rows uses its size bucket's pooled quantiles.
// Per position the band is [lands/(1+P90), lands/(1+P10)]; the headline band is the SUM of position bands (it assumes
// perfectly correlated errors — it is not a statistical confidence interval). The band is derived from K1b probe rows,
// frozen and hashed before K2; K2's holdout measures its coverage out of sample.
import type { Appraisal, Band, DexClass } from "./types";

export type SizeBucket = "100" | "25";
export const MIN_CELL_ROWS = 15;

export interface Quantiles {
  p10: number;
  p90: number;
  n: number;
}

export interface BandConfig {
  cells: Partial<Record<`${DexClass}:${SizeBucket}`, Quantiles>>;
  pooled: Partial<Record<SizeBucket, Quantiles>>;
  benchDate: string | null;
  /** Out-of-sample coverage on K2 holdout wallets; null until K2 has run. */
  coverage: { wallets: number; share: number } | null;
}

/** Linear-interpolated quantile (same definition as the bench scripts). */
export function quantile(xs: number[], q: number): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const i = (s.length - 1) * q;
  const lo = Math.floor(i);
  const hi = Math.ceil(i);
  return s[lo] + (s[hi] - s[lo]) * (i - lo);
}

/** Slider ≥ 50% uses the 100% rows; below 50% the 25% rows. */
export const sizeBucket = (fraction: number): SizeBucket => (fraction >= 0.5 ? "100" : "25");

export function deriveBandConfig(rows: { dexClass: DexClass; size: number; e: number }[], benchDate: string | null): BandConfig {
  const q = (es: number[]): Quantiles | undefined =>
    es.length ? { p10: quantile(es, 0.1)!, p90: quantile(es, 0.9)!, n: es.length } : undefined;
  const cfg: BandConfig = { cells: {}, pooled: {}, benchDate, coverage: null };
  for (const b of ["100", "25"] as SizeBucket[]) {
    const inB = rows.filter((r) => Number.isFinite(r.e) && sizeBucket(r.size) === b);
    cfg.pooled[b] = q(inB.map((r) => r.e));
    for (const c of ["cpmm", "clmm", "bin", "curve", "unknown"] as DexClass[]) {
      const es = inB.filter((r) => r.dexClass === c).map((r) => r.e);
      if (es.length >= MIN_CELL_ROWS) cfg.cells[`${c}:${b}`] = q(es);
    }
  }
  return cfg;
}

export function positionBand(
  lands: number,
  dexClass: DexClass,
  fraction: number,
  cfg: BandConfig,
): { lo: number; hi: number; pooled: boolean } | null {
  const b = sizeBucket(fraction);
  const cell = cfg.cells[`${dexClass}:${b}`];
  const qs = cell ?? cfg.pooled[b];
  if (!qs) return null;
  // e ≥ −1 always (model output ≥ 0); guard the division when the route was 0-ish.
  const lo = lands / Math.max(1e-9, 1 + qs.p90);
  const hi = lands / Math.max(1e-9, 1 + qs.p10);
  return { lo: Math.min(lo, hi), hi: Math.max(lo, hi), pooled: !cell };
}

/**
 * The stamp's band over the I5 set. Exit assets contribute exactly their value. Label: "likely between" only when
 * measured coverage ≥ 80% on ≥ 10 holdout wallets; otherwise "bench error range" (complexity §2).
 * When the band's upper end reaches the struck claim, no label is printed (insideError) — unless nothing but exit
 * assets is in the set (their band is exact; there is no gap to be inside of).
 */
export function headlineBand(apps: Appraisal[], cfg: BandConfig, claimTotalUsd: number): Band | null {
  let lo = 0;
  let hi = 0;
  let pooled = false;
  let modelled = 0;
  for (const a of apps) {
    if (!a.eligible) continue;
    if (a.exitAsset) {
      lo += a.netUsd;
      hi += a.netUsd;
      continue;
    }
    const cls = a.dexClass;
    if (!cls) return null;
    const pb = positionBand(a.netUsd, cls, a.fraction, cfg);
    if (!pb) return null; // no bench rows for this size bucket: no band at all, never a guessed one
    lo += pb.lo;
    hi += pb.hi;
    pooled ||= pb.pooled;
    modelled++;
  }
  const cov = cfg.coverage;
  const label: Band["label"] = cov && cov.wallets >= 10 && cov.share >= 0.8 ? "likely between" : "bench error range";
  const insideError = modelled > 0 && claimTotalUsd > 0 && hi >= claimTotalUsd;
  return { lo, hi, benchDate: cfg.benchDate, label: insideError ? null : label, pooled, insideError };
}

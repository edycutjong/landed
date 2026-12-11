// The model config frozen before K2 (bench/PREDICTION.md holds its hash; scripts/config-hash.ts recomputes it).
// The product reads class verdicts and the band from here, so what is shown is what was benchmarked. The band's
// out-of-sample coverage comes from the K2 run (lib/k2-result.json, generated from bench/summary.json), which is
// kept out of the frozen file so recording a result never changes the config hash.
import frozen from "./frozen-config.json";
import k2 from "./k2-result.json";
import type { BandConfig } from "./band";
import type { ClassVerdicts } from "./types";

export const VERDICTS: Readonly<ClassVerdicts> = frozen.verdicts as ClassVerdicts;
export const BAND: Readonly<BandConfig> = {
  ...(frozen.band as BandConfig),
  coverage: k2.configHash && k2.bandCoverage.share !== null ? { wallets: k2.bandCoverage.wallets, share: k2.bandCoverage.share } : null,
};
export const FROZEN_AT: string = frozen.frozenAt;
export const K1B_SOURCE: string = frozen.source;
export const K2_RESULT = k2;

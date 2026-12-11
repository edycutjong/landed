// The model config frozen before K2 (bench/PREDICTION.md holds its hash; scripts/config-hash.ts recomputes it).
// The product reads class verdicts and the band from here, so what is shown is what was benchmarked.
import frozen from "./frozen-config.json";
import type { BandConfig } from "./band";
import type { ClassVerdicts } from "./types";

export const VERDICTS: Readonly<ClassVerdicts> = frozen.verdicts as ClassVerdicts;
export const BAND: Readonly<BandConfig> = frozen.band as BandConfig;
export const FROZEN_AT: string = frozen.frozenAt;
export const K1B_SOURCE: string = frozen.source;

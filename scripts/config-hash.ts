// The frozen model config's hash (build-plan "K2 and K3": freeze first). It covers the frozen config file (class
// verdicts from K1b, band quantiles, thresholds, the K2 frame) AND the source of the formula files, so any change to
// the formula, the class table, eligibility, buckets or the band function changes the hash.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const FROZEN_CONFIG = "lib/frozen-config.json";
export const HASHED_SOURCES = ["lib/exit-model.ts", "lib/band.ts", "lib/dex-class.ts", "lib/mints.ts"] as const;

export function configHash(root = process.cwd()): string {
  const h = createHash("sha256");
  for (const f of [FROZEN_CONFIG, ...HASHED_SOURCES]) {
    h.update(f + "\n");
    h.update(readFileSync(join(root, f), "utf8").replace(/\r\n/g, "\n"));
    h.update("\n");
  }
  return h.digest("hex");
}

/** The hash written into bench/PREDICTION.md (line `config-hash: <hex>`), or null. */
export function predictedHash(root = process.cwd()): string | null {
  try {
    const m = readFileSync(join(root, "bench/PREDICTION.md"), "utf8").match(/^config-hash: ([0-9a-f]{64})$/m);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

import { describe, expect, it } from "vitest";
import { deepenTargets } from "../lib/scan";
import { USDC_MINT } from "../lib/mints";
import { pool, position } from "./helpers";

describe("step 2 targets (deeper pool list)", () => {
  it("top 5 priced non-exit positions by claim, plus every position whose pools have no SOL/USDC/USDT side", () => {
    const ps = [
      ...Array.from({ length: 8 }, (_, i) => position({ mint: `T${i}`, claimUsd: 100 - i })),
      position({ mint: "OTHER", claimUsd: 1, pools: [pool({ baseMint: "OTHER", quoteMint: "BONK" })] }),
      position({ mint: USDC_MINT, claimUsd: 1e6, pools: [] }), // exit asset: never a target
      position({ mint: "NOPRICE", priceUsd: null, claimUsd: null }),
    ];
    const t = deepenTargets(ps).targets.map((p) => p.mint);
    expect(t).toEqual(["T0", "T1", "T2", "T3", "T4", "OTHER"]);
  });
  it("positions with no pool at all are targets too; past 20 targets the rest are counted, not silently dropped", () => {
    const ps = Array.from({ length: 30 }, (_, i) => position({ mint: `N${i}`, claimUsd: 100 - i, pools: [] }));
    const { targets, skipped } = deepenTargets(ps);
    expect(targets).toHaveLength(20);
    expect(skipped).toBe(10);
  });
});

import { describe, expect, it } from "vitest";
import { appraise } from "../lib/exit-model";
import { PRE_K1B_VERDICTS } from "../lib/dex-class";
import { summarize } from "../lib/slip";
import type { Appraisal } from "../lib/types";
import { pool, position } from "./helpers";

const c = { fraction: 1, verdicts: PRE_K1B_VERDICTS, networkFeeUsd: 0.0005 };

describe("slip lines", () => {
  const apps = (): Appraisal[] => [
    appraise(position({ mint: "A", balance: 1_000, claimUsd: 10 }), c), // sellable
    appraise(position({ mint: "B", balance: 1_000, priceUsd: 0.05, claimUsd: 50 }), c), // thin
    appraise(position({ mint: "C", balance: 10, claimUsd: 0.1 }), c), // dust
    appraise(position({ mint: "D", pools: [pool({ dexClass: "curve" })] }), c), // model-invalid
    appraise(position({ mint: "E", priceUsd: null, claimUsd: null }), c), // unpriced
  ];

  it("dust line carries both its claim and its net, never in the stamp", () => {
    const s = summarize(apps(), { beyondCap: 0, empties: [] });
    expect(s.dust.n).toBe(1);
    expect(s.dust.claimUsd).toBeCloseTo(0.1, 12);
    expect(s.dust.netUsd).toBeGreaterThanOrEqual(0);
    expect(s.included).toBe(2);
  });

  it('"tokens we could not price" sums every not-in-strike category except CoinGecko-unpriced (counted only)', () => {
    const s = summarize(apps(), { beyondCap: 7, empties: [] });
    expect(s.couldNotPrice.n).toBe(1);
    expect(s.couldNotPrice.claimUsd).toBeCloseTo(100, 9);
    expect(s.cgUnpriced).toBe(1);
    expect(s.beyondCap).toBe(7); // separate from the unpriced count
  });

  it("rent line: closable empties + input accounts a 100% sale of stamped positions empties; never in the stamp", () => {
    const base = summarize(apps(), { beyondCap: 0, empties: [] });
    const s = summarize(apps(), {
      beyondCap: 0,
      empties: [
        { account: "e1", program: "t", lamports: 2_039_280, closable: true },
        { account: "e2", program: "t", lamports: 2_039_280, closable: false, reason: "frozen" },
      ],
      inputAccountLamports: new Map([
        ["A", { lamports: 2_039_280, accounts: 1 }],
        ["C", { lamports: 2_039_280, accounts: 1 }], // dust: not stamped → not counted
      ]),
    });
    expect(s.rentBack).toEqual({ lamports: 4_078_560, accounts: 2 });
    // a partial sale leaves the input account open: its rent is not reclaimable at 25%
    const partial = summarize(
      apps().map((a) => (a.positionMint === "A" ? appraise(position({ mint: "A", balance: 1_000, claimUsd: 10 }), { ...c, fraction: 0.25 }) : a)),
      { beyondCap: 0, empties: [], inputAccountLamports: new Map([["A", { lamports: 2_039_280, accounts: 1 }]]) },
    );
    expect(partial.rentBack).toEqual({ lamports: 0, accounts: 0 });
    expect(s.landsTotalUsd).toBe(base.landsTotalUsd);
    expect(s.claimTotalUsd).toBe(base.claimTotalUsd);
  });

  it("stale stratum and last-trade-unknown are observational parts of the gap", () => {
    const now = 1_800_000_000;
    const a = [
      appraise(position({ mint: "S", balance: 1_000, priceUsd: 0.05, claimUsd: 50, lastTradeAt: now - 30 * 86_400 }), { ...c, nowSec: now }),
      appraise(position({ mint: "U", balance: 1_000, priceUsd: 0.05, claimUsd: 50, lastTradeAt: null }), { ...c, nowSec: now }),
    ];
    const s = summarize(a, { beyondCap: 0, empties: [] });
    expect(s.gapSplit.staleStratumUsd).toBeCloseTo(a[0].claimUsd - a[0].netUsd, 9);
    expect(s.gapSplit.lastTradeUnknownUsd).toBeCloseTo(a[1].claimUsd - a[1].netUsd, 9);
  });

  it("route-checked N of M counts stamped non-exit positions; the rest are summed as model only", () => {
    const s = summarize(apps(), { beyondCap: 0, empties: [] });
    expect(s.routeChecked).toMatchObject({ n: 0, of: 2 });
    expect(s.routeChecked.modelOnlyUsd).toBeCloseTo(s.landsTotalUsd, 9);
  });

  it("an appraisal on no line at all is a bug, and throws", () => {
    const bad = { ...appraise(position(), c), eligible: false, excludedReason: undefined };
    expect(() => summarize([bad], { beyondCap: 0, empties: [] })).toThrow();
  });
});

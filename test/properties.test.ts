import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { appraise, eligiblePools, outTokens } from "../lib/exit-model";
import { PRE_K1B_VERDICTS } from "../lib/dex-class";
import { summarize } from "../lib/slip";
import { USDC_MINT, WSOL_MINT, NATIVE_SOL, outputAssetFor } from "../lib/mints";
import type { DexClass, Pool, Position, Quote } from "../lib/types";
import { pool, position } from "./helpers";

const pos = fc.double({ min: 1e-6, max: 1e12, noNaN: true });
const fee = fc.double({ min: 0, max: 0.1, noNaN: true });

describe("model properties", () => {
  it("output is ≥ 0, never exceeds the received-side reserve, and never decreases with size", () => {
    fc.assert(
      fc.property(pos, pos, fee, pos, pos, (y, xVirt, f, d1, d2) => {
        const side = { y, xVirt, f };
        const [a, b] = d1 < d2 ? [d1, d2] : [d2, d1];
        const oa = outTokens(a, side);
        const ob = outTokens(b, side);
        expect(oa).toBeGreaterThanOrEqual(0);
        expect(ob).toBeLessThanOrEqual(y); // strictly below in exact arithmetic; float rounding can reach y at Δ/x′ ≈ 1e16
        expect(ob).toBeGreaterThanOrEqual(oa * (1 - 1e-12)); // monotonic up to float rounding
      }),
      { numRuns: 2000 },
    );
  });

  it("proceeds never exceed the received-side reserve's value, and net never goes below zero", () => {
    fc.assert(
      fc.property(
        fc.double({ min: 1e-3, max: 1e9, noNaN: true }), // balance
        fc.double({ min: 1e-9, max: 10, noNaN: true }), // price
        fc.double({ min: 1e-3, max: 1e7, noNaN: true }), // quote reserve
        fc.double({ min: 0, max: 50, noNaN: true }), // network fee usd
        fc.double({ min: 0.01, max: 1, noNaN: true }), // fraction
        (balance, price, y, nf, fraction) => {
          const p = pool({ quoteReserve: y, spotQuotePerBase: price / 100, quotePriceUsd: 100, reserveUsd: 2 * y * 100 });
          const a = appraise(position({ balance, priceUsd: price, claimUsd: balance * price, pools: [p] }), {
            fraction,
            verdicts: PRE_K1B_VERDICTS,
            networkFeeUsd: nf,
          });
          expect(a.usd).toBeLessThan(y * 100 + 1e-9);
          expect(a.netUsd).toBeGreaterThanOrEqual(0);
          expect(a.netUsd).toBeLessThanOrEqual(a.usd + 1e-12);
        },
      ),
      { numRuns: 1000 },
    );
  });

  it("selling more of a position never lands less (monotonic in the slider)", () => {
    fc.assert(
      fc.property(fc.double({ min: 1, max: 1e8, noNaN: true }), fc.double({ min: 0.01, max: 1, noNaN: true }), fc.double({ min: 0.01, max: 1, noNaN: true }), (balance, f1, f2) => {
        const [lo, hi] = f1 < f2 ? [f1, f2] : [f2, f1];
        const c = { verdicts: PRE_K1B_VERDICTS, networkFeeUsd: 0 };
        const p = position({ balance, claimUsd: balance * 0.01 });
        expect(appraise(p, { ...c, fraction: hi }).usd).toBeGreaterThanOrEqual(appraise(p, { ...c, fraction: lo }).usd * (1 - 1e-12));
      }),
      { numRuns: 1000 },
    );
  });
});

// ---- I5 over arbitrary wallets: every kind of position the model can meet ----
const classes: DexClass[] = ["cpmm", "clmm", "bin", "curve", "unknown"];
const arbPool = fc.record({
  dexClass: fc.constantFrom(...classes),
  quote: fc.constantFrom(WSOL_MINT, USDC_MINT, "BONK"),
  quoteReserve: fc.option(fc.double({ min: 0, max: 1e6, noNaN: true }), { nil: null, freq: 8 }),
  spot: fc.option(fc.double({ min: 1e-9, max: 10, noNaN: true }), { nil: null, freq: 8 }),
  feePct: fc.option(fc.constantFrom(0, 0.01, 0.25, 0.3, 1, 2), { nil: null, freq: 8 }),
  reserveUsd: fc.option(fc.double({ min: 0, max: 1e8, noNaN: true }), { nil: null, freq: 12 }),
  launchpad: fc.constantFrom(null, null, null, { completed: false, migratedTo: null }, { completed: true, migratedTo: "nowhere" }),
});
const arbPos = fc.record({
  kind: fc.constantFrom("token", "token", "token", "token", "sol", "usdc"),
  balance: fc.double({ min: 1e-3, max: 1e9, noNaN: true }),
  price: fc.option(fc.double({ min: 1e-9, max: 100, noNaN: true }), { nil: null, freq: 6 }),
  pools: fc.array(arbPool, { maxLength: 3 }),
  route: fc.constantFrom(undefined, "ok", "ok-far", "no-route", "no-route-at-exit", "unavailable"),
  sim: fc.constantFrom(undefined, undefined, "generic", "token-specific"),
  stale: fc.constantFrom(null, 0, 30 * 86_400),
});

type Gen = typeof arbPos extends fc.Arbitrary<infer T> ? T : never;

function build(i: number, g: Gen): { p: Position; route?: Quote } {
  const mint = g.kind === "sol" ? NATIVE_SOL : g.kind === "usdc" ? USDC_MINT : `T${i}`;
  const pools: Pool[] = g.pools.map((x, j) =>
    pool({
      address: `P${i}_${j}`,
      dexClass: x.dexClass,
      baseMint: mint,
      quoteMint: x.quote,
      quoteReserve: x.quoteReserve,
      spotQuotePerBase: x.spot,
      feePct: x.feePct,
      reserveUsd: x.reserveUsd,
      quotePriceUsd: x.quote === USDC_MINT ? 1 : 100,
      launchpad: x.launchpad,
    }),
  );
  const p = position({ mint, balance: g.balance, priceUsd: g.price, claimUsd: g.price === null ? null : g.balance * g.price, pools, lastTradeAt: g.stale === null ? null : 1_800_000_000 - g.stale });
  if (!g.route) return { p };
  const outRaw = g.route === "ok" ? "1" : g.route === "ok-far" ? "999999999999999" : null;
  const status = (g.route.startsWith("ok") ? "ok" : g.route) as Quote["status"];
  // the route layer quotes the model pool's exit asset with its decimals (output-asset contract)
  const deepest = eligiblePools(p)[0];
  const exit = (deepest && outputAssetFor(deepest.pool.quoteMint)) || { mint: WSOL_MINT, decimals: 9 };
  return { p, route: { inputMint: mint, outputMint: exit.mint, inRaw: p.balanceRaw, outRaw, outDecimals: exit.decimals, outUsd: null, thresholdOut: null, routePools: [], fetchedAt: "x", status } as Quote };
}

describe("I5 property: one set for stamp, claim, gap and haircut; every exclusion on its named line", () => {
  it("holds for arbitrary wallets, slider positions and class verdicts", () => {
    fc.assert(
      fc.property(
        fc.array(arbPos, { maxLength: 25 }),
        fc.double({ min: 0.01, max: 1, noNaN: true }),
        fc.record({ cpmm: fc.constantFrom("valid", "model-invalid"), clmm: fc.constantFrom("valid", "model-invalid"), bin: fc.constantFrom("valid", "model-invalid"), curve: fc.constantFrom("valid", "model-invalid"), unknown: fc.constantFrom("valid", "model-invalid") }),
        (gs, fraction, verdicts) => {
          const apps = gs.map((g, i) => {
            const { p, route } = build(i, g);
            return appraise(p, { fraction, verdicts: verdicts as any, networkFeeUsd: 0.0005, route, simulation: g.sim ? { kind: g.sim } : undefined, nowSec: 1_800_000_000 });
          });
          const s = summarize(apps, { beyondCap: 0, empties: [] });
          const excl = Object.values(s.excluded).reduce((t, l) => t + l.claimUsd, 0) + s.dust.claimUsd + s.buckets.stuck.claimUsd;
          const tol = 1e-9 * Math.max(1, s.totalScannedClaimUsd);
          expect(Math.abs(s.claimTotalUsd + excl - s.totalScannedClaimUsd)).toBeLessThanOrEqual(tol);
          expect(Math.abs(s.gapSplit.basisUsd + s.gapSplit.sizeUsd - s.gapUsd)).toBeLessThanOrEqual(tol);
          // stamp = Σ net over exactly the included set; counts partition the scan
          const inc = apps.filter((a) => a.eligible);
          expect(Math.abs(s.landsTotalUsd - inc.reduce((t, a) => t + a.netUsd, 0))).toBeLessThanOrEqual(tol);
          const nExcl = Object.values(s.excluded).reduce((t, l) => t + l.n, 0) + s.dust.n + s.buckets.stuck.n;
          expect(s.included + nExcl).toBe(apps.length);
          for (const a of apps) {
            expect(a.eligible !== (a.excludedReason !== undefined)).toBe(true);
            expect(a.netUsd).toBeGreaterThanOrEqual(0);
            if (a.eligible && !a.exitAsset) {
              // dust never in the stamp; under $1 net only as Thin "almost nothing lands" on a $1+ claim (O10)
              if (a.netUsd < 1) expect(a.thinLabel === "almost nothing lands" && a.claimUsd >= 1).toBe(true);
              expect(a.classVerdict).toBe("valid");
              expect(a.bucket === "sellable" || a.bucket === "thin").toBe(true);
            }
            if (a.bucket === "stuck") expect(a.stuckReason).toBeDefined();
          }
        },
      ),
      { numRuns: 500 },
    );
  });
});

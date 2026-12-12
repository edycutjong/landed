// The slip's view model (lib/slip-view.ts): the browser runs the frozen model over recorded wallets, the route check
// targets every stamp position largest first, and the rent line uses the totals, never the capped display list.
import { describe, expect, it } from "vitest";
import { buildView, quoteTargets, solPriceOf } from "../lib/slip-view";
import { parseAddress } from "../lib/address";
import { isExitAsset, isExitQuote } from "../lib/mints";
import type { Quote } from "../lib/types";
import { recordedWallet } from "./helpers";

const w = recordedWallet("Evi9u3");
const scan = { positions: w.positions, beyondCap: w.beyondCap, notScanned: 0 };

describe("slip view", () => {
  it("prices the network fee from CoinGecko's SOL in the scan", () => {
    expect(solPriceOf(w.positions)).toBeGreaterThan(0);
    expect(buildView(scan, 1, new Map(), null).networkFeeUsd).toBeGreaterThan(0);
  });

  it("route-checks every stamp position, largest claim first, into an exit asset, at full balance", () => {
    const v = buildView(scan, 1, new Map(), null);
    const t = quoteTargets(v.rows);
    const stamp = t.filter((x) => x.stamp);
    const eligible = v.rows.filter((r) => r.a.eligible && !r.a.exitAsset);
    expect(stamp.length).toBe(eligible.length);
    for (let i = 1; i < stamp.length; i++) expect(stamp[i - 1].claimUsd).toBeGreaterThanOrEqual(stamp[i].claimUsd);
    for (const x of t) {
      expect(isExitAsset(x.mint)).toBe(false);
      expect(isExitQuote(x.outputMint)).toBe(true);
      expect(x.amount).toBe(w.positions.find((p) => p.mint === x.mint)!.balanceRaw);
    }
  });

  it("a no-route answer makes a stamp position Stuck and takes it out of the stamp (I5 sums hold)", () => {
    const v0 = buildView(scan, 1, new Map(), null);
    const first = quoteTargets(v0.rows).find((x) => x.stamp)!;
    const q: Quote = { inputMint: first.mint, outputMint: first.outputMint, inRaw: first.amount, outRaw: null, outDecimals: 9, outUsd: null, thresholdOut: null, routePools: [], fetchedAt: new Date().toISOString(), status: "no-route" };
    const v1 = buildView(scan, 1, new Map([[first.mint, q]]), null);
    const row = v1.rows.find((r) => r.pos.mint === first.mint)!;
    expect(row.a.bucket).toBe("stuck");
    expect(v1.summary.buckets.stuck.n).toBe(v0.summary.buckets.stuck.n + 1);
    expect(v1.summary.claimTotalUsd).toBeCloseTo(v0.summary.claimTotalUsd - row.a.claimUsd, 6);
  });

  it("the rent line sums every closable account, not the capped list, and is never in the stamp", () => {
    const empties = Array.from({ length: 3 }, (_, i) => ({ account: `a${i}`, program: "t", lamports: 2_039_280, closable: true }));
    const capped = buildView(scan, 1, new Map(), { empties, closable: { lamports: 1_000 * 2_039_280, count: 1_000 }, inputAccountLamports: {}, notInList: 4, totalAccounts: 1_004, readAt: "" });
    const none = buildView(scan, 1, new Map(), null);
    expect(capped.summary.rentBack).toEqual({ lamports: 1_000 * 2_039_280, accounts: 1_000 });
    expect(capped.summary.landsTotalUsd).toBe(none.summary.landsTotalUsd);
    expect(capped.summary.cgUnpriced).toBe(none.summary.cgUnpriced + 4);
  });

  it("the slider changes only the model: a full-size route check still applies at 25% (no re-quote)", () => {
    const full = buildView(scan, 1, new Map(), null);
    const t = quoteTargets(full.rows).find((x) => x.stamp)!;
    const q: Quote = { inputMint: t.mint, outputMint: t.outputMint, inRaw: t.amount, outRaw: null, outDecimals: 9, outUsd: null, thresholdOut: null, routePools: [], fetchedAt: new Date().toISOString(), status: "no-route" };
    const quarter = buildView(scan, 0.25, new Map([[t.mint, q]]), null);
    expect(quarter.summary.landsTotalUsd).toBeLessThan(full.summary.landsTotalUsd);
    expect(quarter.rows.find((r) => r.pos.mint === t.mint)!.a.bucket).toBe("stuck");
  });
});

describe("tokens to sell (the slip's default scope)", () => {
  it("is the stamp set minus SOL/wSOL/USDC/USDT: long-tail + already landed = the whole stamp (I5 holds on both)", () => {
    for (const f of [1, 0.5, 0.1]) {
      const v = buildView(scan, f, new Map(), null);
      expect(v.longTail.claimUsd + v.summary.landedAlready.usd).toBeCloseTo(v.summary.claimTotalUsd, 6);
      expect(v.longTail.landsUsd + v.summary.landedAlready.usd).toBeCloseTo(v.summary.landsTotalUsd, 6);
      expect(v.longTail.gapUsd).toBeCloseTo(v.summary.gapUsd, 6); // exit assets add no gap
      expect(v.longTail.n).toBe(v.summary.buckets.sellable.n + v.summary.buckets.thin.n);
    }
  });
  it("loses more as more of each token is sold (the size ladder)", () => {
    const h = [0.1, 0.5, 1].map((f) => buildView(scan, f, new Map(), null).longTail.haircut ?? 0);
    expect(h[0]).toBeLessThanOrEqual(h[1]);
    expect(h[1]).toBeLessThanOrEqual(h[2]);
  });
});

describe("address input", () => {
  it("accepts a base58 Solana address and rejects anything else", () => {
    expect(parseAddress(" Evi9u3B5E5FhkPecKwn8EJ7GuMWghSBv8aR8sBurbcM2 ")).toBe("Evi9u3B5E5FhkPecKwn8EJ7GuMWghSBv8aR8sBurbcM2");
    expect(parseAddress("0xabc")).toBeNull();
    expect(parseAddress("Evi9u3B5E5FhkPecKwn8EJ7GuMWghSBv8aR8sBurbcM2xyz")).toBeNull(); // 47 characters
    expect(parseAddress("Evi9u3B5E5FhkPecKwn8EJ7GuMWghSBv8aR8sBurbcM0")).toBeNull(); // 0 is not base58
    expect(parseAddress("")).toBeNull();
  });
});

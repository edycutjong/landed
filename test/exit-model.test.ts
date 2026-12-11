import { describe, expect, it } from "vitest";
import {
  appraise as appraiseModel,
  basisHaircut,
  canAct,
  eligiblePools,
  feeFraction,
  networkFeeUsd,
  orient,
  outTokens,
  type AppraiseContext,
} from "../lib/exit-model";
import { PRE_K1B_VERDICTS } from "../lib/dex-class";
import { num, toPool } from "../lib/normalize";
import { NATIVE_SOL, USDC_MINT, USDT_MINT, WSOL_MINT } from "../lib/mints";
import type { Quote } from "../lib/types";
import { pool, position, usdcPool } from "./helpers";

const appraise: typeof appraiseModel = (p, c) =>
  appraiseModel(
    p,
    c.route
      ? { ...c, route: { ...c.route, inputMint: c.route.inputMint === "SAME" ? p.mint : c.route.inputMint, inRaw: c.route.inRaw === "FULL" ? p.balanceRaw : c.route.inRaw } }
      : c,
  );

const ctx = (over: Partial<AppraiseContext> = {}): AppraiseContext => ({
  fraction: 1,
  verdicts: { ...PRE_K1B_VERDICTS },
  networkFeeUsd: 0.0005,
  ...over,
});

// "SAME" / "FULL": the route layer quotes this position's own mint at its full balance (filled in by appraise below)
const quote = (over: Partial<Quote> = {}): Quote => ({
  inputMint: "SAME",
  outputMint: WSOL_MINT,
  inRaw: "FULL",
  outRaw: null,
  outDecimals: 9,
  outUsd: null,
  thresholdOut: null,
  routePools: [],
  fetchedAt: "2026-12-12T00:00:00Z",
  status: "ok",
  ...over,
});

describe("fee unit (F2)", () => {
  it('pool_fee_percentage "0.05" is a percent: f = 0.0005', () => {
    expect(feeFraction(num("0.05")!)).toBeCloseTo(0.0005, 12);
  });
  it("toPool keeps CoinGecko's percent when the field is present", () => {
    const p = toPool(
      {
        id: "solana_P",
        type: "pool",
        attributes: { address: "P", pool_fee_percentage: "0.05", base_token_balance: "1", quote_token_balance: "1" },
        relationships: { base_token: { data: { id: "solana_A", type: "token" } }, quote_token: { data: { id: "solana_B", type: "token" } }, dex: { data: { id: "orca", type: "dex" } } },
      },
      undefined,
    )!;
    expect(p.feePct).toBe(0.05);
    expect(p.feeSource).toBe("coingecko");
  });
});

describe("spot-anchored constant product (O1)", () => {
  it("uses x′ = y / base_token_price_quote_token, not the reported base reserve", () => {
    // the reported base reserve is 3x the active depth; anchoring ignores it
    const p = pool({ baseReserve: 3_000_000 });
    const o = orient(p, "TKN");
    expect(o.ok).toBe(true);
    if (!o.ok) return;
    expect(o.side.xVirt).toBeCloseTo(100 / 0.0001, 6);
    const d = 10_000 * (1 - 0.0025);
    expect(outTokens(10_000, o.side)).toBeCloseTo((100 * d) / (1_000_000 + d), 12);
  });

  it("closed form for a 10,000-token sale into a 100 SOL pool at fee 0.25%", () => {
    const a = appraise(position(), ctx());
    const d = 10_000 * 0.9975;
    const out = (100 * d) / (1_000_000 + d);
    expect(a.outAmount).toBeCloseTo(out, 12);
    expect(a.usd).toBeCloseTo(out * 100, 9);
    expect(a.outputMint).toBe(WSOL_MINT);
    expect(a.outputLabel).toBe("SOL");
  });

  it("swapped roles when the wallet's token is the pool's quote side", () => {
    // pool USDC (base) / TKN (quote): y = base_token_balance, p = quote_token_price_base_token, output priced at base price
    const p = pool({
      baseMint: USDC_MINT,
      quoteMint: "TKN",
      baseReserve: 10_000,
      quoteReserve: 1_000_000,
      spotQuotePerBase: 100, // TKN per USDC
      spotBasePerQuote: 0.01, // USDC per TKN
      basePriceUsd: 1,
      quotePriceUsd: 0.01,
    });
    const o = orient(p, "TKN");
    expect(o.ok && o.side.y).toBe(10_000);
    expect(o.ok && o.side.p).toBe(0.01);
    expect(o.ok && o.side.outMint).toBe(USDC_MINT);
    const a = appraise(position({ pools: [p] }), ctx());
    const d = 10_000 * 0.9975;
    expect(a.outAmount).toBeCloseTo((10_000 * d) / (1_000_000 + d), 9);
    expect(a.usd).toBeCloseTo(a.outAmount! * 1, 9);
    expect(a.outputLabel).toBe("USDC");
  });

  it("both orientations of the same pool give the same output", () => {
    const asBase = usdcPool();
    const asQuote = pool({
      baseMint: USDC_MINT,
      quoteMint: "TKN",
      baseReserve: asBase.quoteReserve,
      quoteReserve: asBase.baseReserve,
      spotQuotePerBase: asBase.spotBasePerQuote,
      spotBasePerQuote: asBase.spotQuotePerBase,
      basePriceUsd: asBase.quotePriceUsd,
      quotePriceUsd: asBase.basePriceUsd,
    });
    const x = appraise(position({ pools: [asBase] }), ctx());
    const y = appraise(position({ pools: [asQuote] }), ctx());
    expect(y.usd).toBeCloseTo(x.usd, 9);
  });

  it("fee zero vs non-zero: the fee strictly lowers proceeds", () => {
    const free = appraise(position({ pools: [pool({ feePct: 0 })] }), ctx());
    const paid = appraise(position({ pools: [pool({ feePct: 1 })] }), ctx());
    expect(free.usd).toBeGreaterThan(paid.usd);
    expect(free.feeFraction).toBe(0);
    expect(paid.feeFraction).toBe(0.01);
  });

  it("h(Δ→0) = 1 − (1−f)·spot/price (the haircut of a tiny sale is fee + price basis)", () => {
    // pool spot $0.0095 vs CoinGecko aggregate $0.01
    const p = pool({ spotQuotePerBase: 0.000095, spotBasePerQuote: 1 / 0.000095 });
    const a = appraise(position({ balance: 1e-6, claimUsd: null, pools: [p] }), ctx({ networkFeeUsd: 0 }));
    const expected = 1 - (1 - 0.0025) * (0.0095 / 0.01);
    expect(a.haircut!).toBeCloseTo(expected, 6);
    expect(a.basisHaircut!).toBeCloseTo(expected, 12);
    const o = orient(p, "TKN");
    expect(o.ok && basisHaircut(o.side, 0.01)).toBeCloseTo(expected, 12);
  });
});

describe("pool above CoinGecko's price (K1b tuning, POOL_ABOVE_PRICE = −10%)", () => {
  const at = (spotUsd: number) => pool({ spotQuotePerBase: spotUsd / 100, spotBasePerQuote: 100 / spotUsd });
  it("a pool whose price after fee is > 10% above CoinGecko's is excluded, never stamped", () => {
    // spot $0.0125 vs CoinGecko $0.01: basis = 1 − 0.9975·1.25 = −24.7%
    const a = appraise(position({ pools: [at(0.0125)] }), ctx());
    expect(a.excludedReason).toBe("pool-above-price");
    expect(a.eligible).toBe(false);
    expect(a.netUsd).toBe(0);
    expect(a.basisHaircut!).toBeLessThan(-0.1);
  });
  it("up to 10% above stays in the stamp (boundary: basis −9.7% at spot +10%)", () => {
    const a = appraise(position({ pools: [at(0.011)] }), ctx());
    expect(a.excludedReason).toBeUndefined();
    expect(a.eligible).toBe(true);
    expect(a.basisHaircut!).toBeCloseTo(1 - 0.9975 * 1.1, 9);
  });
  it("a pool BELOW CoinGecko's price is never excluded by this rule (that is the haircut the slip exists to show)", () => {
    const a = appraise(position({ pools: [at(0.005)] }), ctx());
    expect(a.excludedReason).toBeUndefined();
    expect(a.haircut!).toBeGreaterThan(0.5);
  });
});

describe("exit assets (O7) and identity by mint (I6)", () => {
  it.each([
    ["native SOL", NATIVE_SOL],
    ["wSOL", WSOL_MINT],
    ["USDC", USDC_MINT],
    ["USDT", USDT_MINT],
  ])("%s lands at CoinGecko's value with haircut 0, whatever the slider", (_n, mint) => {
    const a = appraise(position({ mint, balance: 3, priceUsd: 50, claimUsd: 150, pools: [] }), ctx({ fraction: 0.25 }));
    expect(a.exitAsset).toBe(true);
    expect(a.bucket).toBe("landed");
    expect(a.claimUsd).toBe(150);
    expect(a.netUsd).toBe(150);
    expect(a.haircut).toBe(0);
    expect(a.fraction).toBe(1);
    expect(a.eligible).toBe(true);
  });

  it("a token called USDC with another mint is NOT an exit asset", () => {
    const a = appraise(position({ symbol: "USDC", name: "USD Coin" }), ctx());
    expect(a.exitAsset).toBe(false);
  });

  it("only SOL/wSOL, USDC, USDT quote sides are eligible — by mint", () => {
    const fake = pool({ quoteMint: "FakeUSDC1111111111111111111111111111111111" });
    expect(eligiblePools(position({ pools: [fake] }))).toHaveLength(0);
  });
});

describe("net is never negative (O7) and dust (A8)", () => {
  it("net = max(0, usd − fee)", () => {
    const a = appraise(position({ balance: 1, claimUsd: 0.01 }), ctx({ networkFeeUsd: 5 }));
    expect(a.netUsd).toBe(0);
    expect(a.usd).toBeGreaterThan(0);
  });
  it("net < $1 leaves the stamp as dust, whatever the haircut", () => {
    const a = appraise(position({ balance: 50, claimUsd: 0.5 }), ctx());
    expect(a.excludedReason).toBe("dust");
    expect(a.eligible).toBe(false);
  });
  it("exit assets are never dust", () => {
    const a = appraise(position({ mint: USDC_MINT, balance: 0.2, priceUsd: 1, claimUsd: 0.2, pools: [] }), ctx());
    expect(a.eligible).toBe(true);
    expect(a.bucket).toBe("landed");
  });
});

describe("pool choice: deepest eligible across classes (round 02)", () => {
  it("picks the deepest eligible pool", () => {
    const shallow = pool({ reserveUsd: 1_000 });
    const deep = usdcPool({ reserveUsd: 50_000 });
    const a = appraise(position({ pools: [shallow, deep] }), ctx());
    expect(a.pool?.address).toBe(deep.address);
    expect(a.outputLabel).toBe("USDC");
  });
  it("a small valid pool plus a deeper model-invalid pool → excluded model-invalid (never the shallower pool)", () => {
    const valid = pool({ reserveUsd: 1_000 });
    const invalid = pool({ reserveUsd: 90_000, dexClass: "unknown", dex: "zerofi" });
    const a = appraise(position({ pools: [valid, invalid] }), ctx());
    expect(a.excludedReason).toBe("model-invalid");
    expect(a.usd).toBe(0);
  });
  it("a deeper pool quoted in another token is ignored", () => {
    const other = pool({ quoteMint: "BONK", reserveUsd: 1e9 });
    const p = pool({ reserveUsd: 5_000 });
    const a = appraise(position({ pools: [other, p] }), ctx());
    expect(a.pool?.address).toBe(p.address);
    expect(a.eligible).toBe(true);
  });
  it('only pools in another token → excluded "exit is another token"', () => {
    const a = appraise(position({ pools: [pool({ quoteMint: "BONK" })] }), ctx());
    expect(a.excludedReason).toBe("other-quote");
  });
});

describe("launchpad pools", () => {
  it("completed = false → class curve → model-invalid before K1b", () => {
    const lp = pool({ dex: "pump-fun", dexClass: "cpmm", launchpad: { completed: false, migratedTo: null } });
    const a = appraise(position({ pools: [lp] }), ctx());
    expect(a.dexClass).toBe("curve");
    expect(a.excludedReason).toBe("model-invalid");
  });
  it("completed = true → the migrated destination pool is used", () => {
    const dest = pool({ address: "DestPool", dex: "pumpswap", reserveUsd: 30_000 });
    const lp = pool({ dex: "pump-fun", dexClass: "curve", reserveUsd: 900_000, launchpad: { completed: true, migratedTo: "DestPool" } });
    const a = appraise(position({ pools: [lp, dest] }), ctx());
    expect(a.pool?.address).toBe("DestPool");
    expect(a.eligible).toBe(true);
  });
  it("completed = true but the destination did not come back → unresolved", () => {
    const lp = pool({ dex: "pump-fun", reserveUsd: 900_000, launchpad: { completed: true, migratedTo: "Missing" } });
    const a = appraise(position({ pools: [lp] }), ctx());
    expect(a.excludedReason).toBe("unresolved");
  });
});

describe("field rule: missing is never zero", () => {
  it.each([
    ["quote reserve", { quoteReserve: null }],
    ["spot price", { spotQuotePerBase: null }],
    ["fee", { feePct: null }],
    ["quote price", { quotePriceUsd: null }],
  ])("missing %s → unresolved", (_n, over) => {
    expect(appraise(position({ pools: [pool(over)] }), ctx()).excludedReason).toBe("unresolved");
  });
  it("missing reserve_in_usd on any eligible pool → unresolved (depth cannot be ranked)", () => {
    const a = appraise(position({ pools: [pool(), pool({ reserveUsd: null })] }), ctx());
    expect(a.excludedReason).toBe("unresolved");
  });
  it("missing last_trade_timestamp keeps the position eligible, marked unknown", () => {
    const a = appraise(position({ lastTradeAt: null }), ctx());
    expect(a.eligible).toBe(true);
    expect(a.stale).toBeNull();
  });
  it("last trade older than 7 days → stale", () => {
    const now = 1_800_000_000;
    expect(appraise(position({ lastTradeAt: now - 8 * 86_400 }), ctx({ nowSec: now })).stale).toBe(true);
    expect(appraise(position({ lastTradeAt: now - 86_400 }), ctx({ nowSec: now })).stale).toBe(false);
  });
  it("a pool without reserve fields is unresolved even when no route exists (unresolved wins over Stuck)", () => {
    const a = appraise(position({ pools: [pool({ quoteReserve: null })] }), ctx({ route: quote({ status: "no-route" }) }));
    expect(a.excludedReason).toBe("unresolved");
    expect(a.bucket).toBeNull();
  });
  it("CoinGecko lists the token without a price → unpriced, counted, never priced", () => {
    const a = appraise(position({ priceUsd: null, claimUsd: null }), ctx());
    expect(a.excludedReason).toBe("unpriced");
    expect(a.claimUsd).toBe(0);
  });
});

describe("no pool data: zero reserve and route outcomes", () => {
  const zero = () => position({ pools: [pool({ quoteReserve: 0, reserveUsd: 0 })] });
  it('zero reserve + a route check that found no route → Stuck "no pool data and no route found"', () => {
    const a = appraise(zero(), ctx({ route: quote({ status: "no-route" }) }));
    expect(a.bucket).toBe("stuck");
    expect(a.stuckReason).toBe("no pool data and no route found");
  });
  it('zero reserve without a route check → "not appraised" (excluded, not Stuck)', () => {
    const a = appraise(zero(), ctx());
    expect(a.excludedReason).toBe("not-appraised");
    expect(a.bucket).toBeNull();
  });
  it("zero reserve + quote service failed → not appraised (unavailable is never read as no route)", () => {
    const a = appraise(zero(), ctx({ route: quote({ status: "unavailable" }) }));
    expect(a.excludedReason).toBe("not-appraised");
    expect(a.routeBadge).toBe("route check unavailable");
  });
  it('no CoinGecko pool but a route exists → "route only"', () => {
    const a = appraise(position({ pools: [] }), ctx({ route: quote({ outRaw: "1000" }) }));
    expect(a.excludedReason).toBe("route-only");
  });
});

describe("buckets (O10, A7)", () => {
  // claim is set via priceUsd; pool spot fixed at $0.01 → h ≈ 1 − 0.9975·0.01/price for a small sale
  const withPrice = (price: number) => position({ balance: 1_000, priceUsd: price, claimUsd: 1_000 * price });
  it("h ≤ 5% → Sellable", () => {
    const a = appraise(withPrice(0.01), ctx());
    expect(a.haircut!).toBeLessThanOrEqual(0.05);
    expect(a.bucket).toBe("sellable");
  });
  it("5% < h ≤ 90% → Thin, labelled with the loss", () => {
    const a = appraise(withPrice(0.02), ctx());
    expect(a.haircut!).toBeGreaterThan(0.05);
    expect(a.bucket).toBe("thin");
    expect(a.thinLabel).toBe("loses");
  });
  it('h > 90% with positive proceeds → Thin "almost nothing lands", never Stuck', () => {
    const a = appraise(position({ balance: 1_000_000, priceUsd: 0.2, claimUsd: 200_000 }), ctx());
    expect(a.haircut!).toBeGreaterThan(0.9);
    expect(a.bucket).toBe("thin");
    expect(a.thinLabel).toBe("almost nothing lands");
  });
});

describe("route check (admissibility rule, A7)", () => {
  const base = () => appraise(position(), ctx());
  const raw = (ui: number) => String(Math.round(ui * 1e9));
  it("model within 10% of the route → route-checked, stays in the stamp", () => {
    const m = base().outAmountFull!;
    const a = appraise(position(), ctx({ route: quote({ outRaw: raw(m * 0.95) }) }));
    expect(a.routeBadge).toBe("route-checked");
    expect(a.eligible).toBe(true);
    expect(a.errorVsQuote!).toBeCloseTo(1 / 0.95 - 1, 6);
  });
  it("model and route differ by > 10% → leaves claim and stamp (route-disagrees); the route never becomes the figure", () => {
    const m = base().outAmountFull!;
    const a = appraise(position(), ctx({ route: quote({ outRaw: raw(m * 0.8) }) }));
    expect(a.excludedReason).toBe("route-disagrees");
    expect(a.eligible).toBe(false);
    expect(a.outAmountFull).toBeCloseTo(m, 12);
  });
  it('the quote service answered with no route → Stuck "no route at this size right now"', () => {
    const a = appraise(position(), ctx({ route: quote({ status: "no-route" }) }));
    expect(a.stuckReason).toBe("no route at this size right now");
  });
  it("no route into the exit asset → Stuck (output-asset contract: never converted)", () => {
    const a = appraise(position(), ctx({ route: quote({ status: "no-route-at-exit" }) }));
    expect(a.bucket).toBe("stuck");
  });
  it('quote unavailable ≠ no route: stays in the stamp as "route check unavailable"', () => {
    const a = appraise(position(), ctx({ route: quote({ status: "unavailable" }) }));
    expect(a.eligible).toBe(true);
    expect(a.routeBadge).toBe("route check unavailable");
  });
  it("a check for another asset (stale after step 2 changed the pool) is dropped, never compared, never read as no route", () => {
    for (const r of [quote({ outputMint: USDC_MINT, outRaw: "1" }), quote({ outDecimals: 6, outRaw: "1" }), quote({ outputMint: USDC_MINT, status: "no-route" })]) {
      const a = appraise(position(), ctx({ route: r }));
      expect(a.staleQuote).toBe(true);
      expect(a.routeBadge).toBe("checking");
      expect(a.eligible).toBe(true);
      expect(a.quote).toBeUndefined();
      expect(a.errorVsQuote).toBeUndefined();
    }
  });
  it('"differs by" compares full-size model with the full-size quote and does not move with the slider', () => {
    const m = base().outAmountFull!;
    const r = quote({ outRaw: raw(m * 0.97) });
    const full = appraise(position(), ctx({ route: r }));
    const quarter = appraise(position(), ctx({ route: r, fraction: 0.25 }));
    expect(quarter.errorVsQuote).toBeCloseTo(full.errorVsQuote!, 12);
    expect(quarter.outAmount!).toBeLessThan(full.outAmount!);
  });
});

describe("precedence: Stuck is by mechanism (QA round 1)", () => {
  it("a model-invalid position whose route check found no route is Stuck, not just model-invalid", () => {
    const a = appraise(position({ pools: [pool({ dexClass: "curve" })] }), ctx({ route: quote({ status: "no-route" }) }));
    expect(a.stuckReason).toBe("no route at this size right now");
  });
  it("a zero-reserve curve pool with no route → Stuck \"no pool data and no route found\"", () => {
    const a = appraise(position({ pools: [pool({ dexClass: "curve", quoteReserve: 0, reserveUsd: 0 })] }), ctx({ route: quote({ status: "no-route" }) }));
    expect(a.stuckReason).toBe("no pool data and no route found");
  });
  it("only other-token pools: no route at all → Stuck; a route only into another token keeps \"exit is another token\"", () => {
    expect(appraise(position({ pools: [pool({ quoteMint: "BONK" })] }), ctx({ route: quote({ status: "no-route" }) })).bucket).toBe("stuck");
    expect(appraise(position({ pools: [pool({ quoteMint: "BONK" })] }), ctx({ route: quote({ status: "no-route-at-exit" }) })).excludedReason).toBe("other-quote");
  });
  it("unresolved wins over model-invalid and Stuck: a curve pool without reserves + no route → unresolved", () => {
    const a = appraise(position({ pools: [pool({ dexClass: "curve", quoteReserve: null })] }), ctx({ route: quote({ status: "no-route" }) }));
    expect(a.excludedReason).toBe("unresolved");
    const b = appraise(position({ pools: [pool({ dexClass: "curve", spotQuotePerBase: null })] }), ctx({ route: quote({ outRaw: "5" }) }));
    expect(b.excludedReason).toBe("unresolved");
  });
  it("a model-invalid pool with no known fee stays model-invalid (the fee is never needed there)", () => {
    expect(appraise(position({ pools: [pool({ dexClass: "curve", feePct: null })] }), ctx()).excludedReason).toBe("model-invalid");
  });
  it("a model-invalid position keeps its own line when the route exists", () => {
    const a = appraise(position({ pools: [pool({ dexClass: "unknown" })] }), ctx({ route: quote({ outRaw: "5" }) }));
    expect(a.excludedReason).toBe("model-invalid");
    expect(a.routeBadge).toBe("route-checked");
  });
  it("a top_pools reference CoinGecko did not return → unresolved (depth cannot be ranked)", () => {
    expect(appraise(position({ poolRefsMissing: 1 }), ctx({ route: quote({ status: "no-route" }) })).excludedReason).toBe("unresolved");
  });
  it("a completed launchpad pool with a missing destination makes the position unresolved even when another pool is deeper", () => {
    const lp = pool({ reserveUsd: 10, launchpad: { completed: true, migratedTo: "Missing" } });
    const deep = pool({ reserveUsd: 90_000 });
    expect(appraise(position({ pools: [lp, deep] }), ctx()).excludedReason).toBe("unresolved");
  });
  it("anchorRatio reports x′ over the reported sold-side reserve (diagnostic only)", () => {
    const a = appraise(position({ pools: [pool({ baseReserve: 2_000_000 })] }), ctx());
    expect(a.anchorRatio).toBeCloseTo(0.5, 12);
    expect(a.eligible).toBe(true);
  });
});

describe("bucket boundaries are inclusive as specified", () => {
  // choose CoinGecko's price so that h lands exactly on the boundary for this pool and size
  const at = (h: number) => {
    const p = position({ balance: 1_000 });
    const usd = appraise(p, ctx()).usd;
    const price = usd / (1 - h) / 1_000;
    return appraise(position({ balance: 1_000, priceUsd: price, claimUsd: 1_000 * price }), ctx());
  };
  // exact equality is not representable after the float round trip, so each side is probed 1e-9 from the boundary
  it("h at 5% is Sellable; just above is Thin", () => {
    expect(at(0.05 - 1e-9).bucket).toBe("sellable");
    expect(at(0.05 + 1e-9).bucket).toBe("thin");
  });
  it('h at 90% is Thin "loses"; just above is "almost nothing lands"', () => {
    expect(at(0.9 - 1e-9).thinLabel).toBe("loses");
    expect(at(0.9 + 1e-9).thinLabel).toBe("almost nothing lands");
  });
});

describe("simulation outcomes", () => {
  it("a token-specific simulation failure → Stuck \"cannot be transferred or sold\"", () => {
    const a = appraise(position(), ctx({ simulation: { kind: "token-specific", message: "frozen" } }));
    expect(a.stuckReason).toBe("cannot be transferred or sold");
  });
  it("a generic simulation failure (slippage) never makes a position Stuck", () => {
    const a = appraise(position(), ctx({ simulation: { kind: "generic", message: "slippage" } }));
    expect(a.bucket).not.toBe("stuck");
    expect(a.eligible).toBe(true);
  });
});

describe("network fee and I7", () => {
  it("5,000 lamports + priority at CoinGecko's SOL price", () => {
    expect(networkFeeUsd(100)).toBeCloseTo(0.0005, 12);
    expect(networkFeeUsd(100, 95_000)).toBeCloseTo(0.01, 12);
  });
  it("canAct only when the connected wallet is the scanned address", () => {
    expect(canAct("A", "A")).toEqual({ canAct: true, mode: "act" });
    expect(canAct("B", "A")).toEqual({ canAct: false, mode: "watch-only" });
    expect(canAct(null, "A").mode).toBe("watch-only");
    expect(canAct("", "A").canAct).toBe(false);
  });
});

describe("round-3 QA: dust vs almost-nothing-lands, stale route checks, price 0", () => {
  // y = 1 SOL against a big token price: a $500 claim lands cents — the loss the slip exists to show
  const tinyPool = pool({ quoteReserve: 0.001, baseReserve: 1e9, spotQuotePerBase: 1e-12, quotePriceUsd: 100, reserveUsd: 0.2 });
  it("a $1+ claim where almost nothing lands stays in the stamp as Thin (O10), not dust", () => {
    const a = appraise(position({ balance: 10_000, priceUsd: 0.05, pools: [tinyPool] }), ctx());
    expect(a.netUsd).toBeLessThan(1);
    expect(a.claimUsd).toBe(500);
    expect(a.excludedReason).toBeUndefined();
    expect(a.eligible).toBe(true);
    expect(a.bucket).toBe("thin");
    expect(a.thinLabel).toBe("almost nothing lands");
  });
  it("a sub-$1 claim is still dust whatever the haircut", () => {
    const a = appraise(position({ balance: 10, priceUsd: 0.05, pools: [tinyPool] }), ctx());
    expect(a.excludedReason).toBe("dust");
  });
  it("a check for another size or token is stale: never compared, never read as no route", () => {
    const pos = position();
    const other = appraise(pos, ctx({ route: quote({ inRaw: "1", status: "no-route", outRaw: null }) }));
    expect(other.stuckReason).toBeUndefined();
    expect(other.staleQuote).toBe(true);
    expect(other.routeBadge).toBe("checking");
    const otherMint = appraise(pos, ctx({ route: quote({ inputMint: "OTHER", status: "ok", outRaw: "1" }) }));
    expect(otherMint.excludedReason).toBeUndefined();
    expect(otherMint.errorVsQuote).toBeUndefined();
  });
  it("a stale check for another exit asset is not read as no-route on a model-invalid position", () => {
    const curve = pool({ dex: "pump-fun", dexClass: "curve" });
    const a = appraise(position({ pools: [curve] }), ctx({ route: quote({ outputMint: USDC_MINT, outDecimals: 6, status: "no-route-at-exit" }) }));
    expect(a.excludedReason).toBe("model-invalid");
    expect(a.staleQuote).toBe(true);
    expect(a.routeBadge).not.toBe("route-checked");
  });
  it("an exit asset reported at price 0 is unpriced, not $0 landed", () => {
    const a = appraise(position({ mint: USDC_MINT, balance: 5, priceUsd: 0, claimUsd: 0, pools: [] }), ctx());
    expect(a.excludedReason).toBe("unpriced");
  });
});

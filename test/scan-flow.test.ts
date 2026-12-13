import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFixture } from "./helpers";

const hostOf = (u: string): string => {
  try {
    return new URL(u).host;
  } catch {
    return "";
  }
};

// Integration of lib/scan.ts over a stubbed transport that serves the RECORDED CoinGecko responses and the RECORDED
// pool accounts (fixtures/). This checks our pipeline (paging, batching, caching, step 2, degraded paths, budget),
// not CoinGecko or the RPC.
const WALLET = "5gCiy381njT1z7zg7mfcNcWyUe3kkJoDnBBV1Dbs3JAk";
const bal = readFixture("cg/balances-5gCiy3.json");
const tokens = readFixture("cg/tokens-multi.json");
const pools = readFixture("cg/pools-multi.json");
const acc = readFixture("fees/accounts.json");
const strip = (id: string) => id.replace(/^solana_/, "");

type Mode = { rpcDown?: boolean; hideTopPoolOf?: string; dropPool?: string; balancesPages?: unknown[]; upstashCount?: number; upstashSeq?: number[]; upstashMonth?: number };
let mode: Mode = {};
let requests: string[] = [];

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const accountsByAddr = new Map<string, any>([...acc.accounts, ...acc.configs].map((a: any) => [a.address, a]));

async function transport(input: any, init: any): Promise<Response> {
  const url = typeof input === "string" ? input : input.url;
  requests.push(url);
  if (hostOf(url) === "upstash.test") {
    const minute = mode.upstashSeq?.length ? mode.upstashSeq.shift()! : (mode.upstashCount ?? 1);
    return json([{ result: minute }, { result: 1 }, { result: null }, { result: mode.upstashMonth ?? 1 }, { result: 1 }]);
  }
  if (hostOf(url) === "rpc.test") {
    if (mode.rpcDown) return new Response("down", { status: 503 });
    const body = JSON.parse(init.body);
    const keys: string[] = body.params[0];
    const value = keys.map((k) => {
      const a = accountsByAddr.get(k);
      return a ? { data: [a.data, "base64"], executable: false, lamports: 1, owner: a.owner, rentEpoch: 0, space: a.length } : null;
    });
    return json({ jsonrpc: "2.0", id: body.id, result: { context: { slot: 1 }, value } });
  }
  const u = new URL(url);
  const path = u.pathname.replace(/^\/api\/v3/, "");
  if (path.endsWith("/balances")) {
    const pages = mode.balancesPages ?? bal.pages;
    const page = Number(u.searchParams.get("page") ?? 1);
    return json(pages[page - 1] ?? pages[pages.length - 1]);
  }
  let m = path.match(/\/tokens\/multi\/(.+)$/);
  if (m) {
    const want = new Set(decodeURIComponent(m[1]).split(","));
    const data = tokens.data
      .filter((t: any) => want.has(strip(t.id)))
      .map((t: any) => (strip(t.id) === mode.hideTopPoolOf ? { ...t, relationships: { top_pools: { data: [] } } } : t));
    const refs = new Set(data.flatMap((t: any) => t.relationships.top_pools.data.map((r: any) => r.id)));
    return json({ data, included: tokens.included.filter((r: any) => refs.has(r.id)) });
  }
  m = path.match(/\/pools\/multi\/(.+)$/);
  if (m) {
    const want = new Set(decodeURIComponent(m[1]).split(","));
    return json({ data: pools.data.filter((p: any) => want.has(strip(p.id)) && strip(p.id) !== mode.dropPool), included: [] });
  }
  m = path.match(/\/tokens\/([^/]+)\/pools$/);
  if (m) {
    const mint = m[1];
    const data = pools.data.filter((p: any) => strip(p.relationships.base_token.data.id) === mint || strip(p.relationships.quote_token.data.id) === mint);
    return json({ data });
  }
  return json({ status: { error_message: "not stubbed: " + path } }, 404);
}

beforeEach(() => {
  vi.resetModules();
  mode = {};
  requests = [];
  process.env.COINGECKO_API_KEY = "unit-test-key-not-real";
  process.env.SOLANA_RPC_URL = "https://rpc.test";
  delete process.env.UPSTASH_REDIS_REST_URL;
  delete process.env.UPSTASH_REDIS_REST_TOKEN;
  vi.stubGlobal("fetch", transport);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const cgCalls = () => requests.filter((u) => u.includes("coingecko")).length;

describe("scanWallet on the recorded wallet", () => {
  it("builds every position, reads fees on-chain, meters this scan's own calls, and caches without the address", async () => {
    const { scanWallet } = await import("../lib/scan");
    const { cacheGet } = await import("../lib/scan-cache");
    const s = await scanWallet(WALLET);
    expect(s.positions).toHaveLength(bal.pages[0].data.attributes.total_holdings);
    expect(s.feesOnchain).toBe(true);
    expect(s.notScanned).toBe(0);
    expect(s.balancesComplete).toBe(true);
    expect(s.meter.calls).toBe(cgCalls());
    expect(s.positions.some((p) => p.pools.some((pl) => pl.feeSource === "onchain"))).toBe(true);
    const hit = await cacheGet<Record<string, unknown>>("scan", WALLET);
    expect(hit?.backend).toBe("memory");
    expect(hit && "address" in hit.value).toBe(false);
    expect(JSON.stringify(hit?.value)).not.toContain(WALLET);
  });

  it("a repeat scan within 10 minutes is served from the cache with its original fetch time and an empty meter", async () => {
    const { scanWallet } = await import("../lib/scan");
    const first = await scanWallet(WALLET);
    const n = cgCalls();
    const again = await scanWallet(WALLET);
    expect(cgCalls()).toBe(n);
    expect(again.cached).toBe(true);
    expect(again.fetchedAt).toBe(first.fetchedAt);
    expect(again.address).toBe(WALLET);
    expect(again.meter).toEqual({ calls: 0, entries: [] });
    const fresh = await scanWallet(WALLET, { fresh: true }); // Sell sheet / K3 CLI bypass
    expect(fresh.cached).toBe(false);
    expect(cgCalls()).toBeGreaterThan(n);
  });

  it("when the fee read fails the scan says so and is never cached", async () => {
    mode.rpcDown = true;
    const { scanWallet } = await import("../lib/scan");
    const s = await scanWallet(WALLET);
    expect(s.feesOnchain).toBe(false);
    expect(s.positions.flatMap((p) => p.pools).every((pl) => pl.feeSource !== "onchain")).toBe(true);
    const n = cgCalls();
    const again = await scanWallet(WALLET);
    expect(again.cached).toBe(false);
    expect(cgCalls()).toBeGreaterThan(n);
  });

  it("counts holdings past the balances paging cap as not scanned", async () => {
    const row = (i: number) => ({ network: "solana", address: `Synth${i}x`.padEnd(44, "2"), token_type: "spl", name: "S", symbol: "S", decimals: 0, coingecko_coin_id: null, balance_raw: "1", balance: "1", price_usd: null, value_usd: null, h24_price_change_percentage: null, total_reserve_in_usd: null });
    mode.balancesPages = Array.from({ length: 10 }, (_, p) => ({ data: { id: "w", type: "wallet", attributes: { balances: Array.from({ length: 100 }, (_, i) => row(p * 100 + i)), networks: [], total_holdings: 1500, total_value_usd: "0", wallet_address: WALLET } } }));
    const { scanWallet } = await import("../lib/scan");
    const s = await scanWallet(WALLET);
    expect(s.balancesComplete).toBe(false);
    expect(s.notScanned).toBe(500);
    expect(s.beyondCap).toBe(850);
  });
});

describe("step 2 (deepenScan)", () => {
  const target = () => {
    // the largest priced non-exit position with an exit-quoted pool in the recording
    const t = tokens.data.find((x: any) => x.relationships.top_pools.data.length === 1 && Number(x.attributes.price_usd) > 0);
    return strip(t.id);
  };

  it("finds an eligible pool the top-pool list hid, without mutating the painted scan or duplicating known pools", async () => {
    const mint = target();
    mode.hideTopPoolOf = mint;
    const { scanWallet, deepenScan } = await import("../lib/scan");
    const painted = await scanWallet(WALLET);
    const before = painted.positions.find((p) => p.mint === mint)!;
    expect(before.pools).toHaveLength(0);
    const snapshot = JSON.stringify(painted.positions);
    const deep = await deepenScan(painted);
    expect(JSON.stringify(painted.positions)).toBe(snapshot);
    expect(deep.deepened).toBe(true);
    const after = deep.positions.find((p) => p.mint === mint)!;
    expect(after.pools.length).toBeGreaterThan(0);
    for (const p of deep.positions) expect(new Set(p.pools.map((x) => x.address)).size).toBe(p.pools.length);
    expect(deep.meter.calls).toBeGreaterThan(painted.meter.calls);
    expect(deep.cached).toBe(false);
    expect(await deepenScan(deep)).toBe(deep); // idempotent
  });

  it("a deeper pool CoinGecko lists but pools/multi does not return makes the position unresolved, never silently shallower", async () => {
    const mint = target();
    const hidden = pools.data.find((p: any) => [p.relationships.base_token.data.id, p.relationships.quote_token.data.id].map(strip).includes(mint));
    mode.hideTopPoolOf = mint;
    const { scanWallet, deepenScan } = await import("../lib/scan");
    const painted = await scanWallet(WALLET);
    mode.dropPool = strip(hidden.id);
    const deep = await deepenScan(painted);
    expect(deep.positions.find((p) => p.mint === mint)!.poolRefsMissing).toBeGreaterThan(0);
    const { appraise } = await import("../lib/exit-model");
    const { PRE_K1B_VERDICTS } = await import("../lib/dex-class");
    const a = appraise(deep.positions.find((p) => p.mint === mint)!, { fraction: 1, verdicts: PRE_K1B_VERDICTS, networkFeeUsd: 0 });
    expect(a.excludedReason).toBe("unresolved");
  });

  it("deepening a CACHED slip keeps its cached tag and timestamp; new calls and the slip's total are both counted (a2a r03)", async () => {
    mode.hideTopPoolOf = target();
    const { scanWallet, deepenScan } = await import("../lib/scan");
    const fresh = await scanWallet(WALLET);
    // what lib/scan.ts fromCache() hands back on a hit: prices from the cache, this request's meter at zero
    const hit = { ...fresh, cached: true, originalCalls: fresh.meter.calls, meter: { calls: 0, entries: [] } };
    const deep = await deepenScan(hit);
    expect(deep.deepened).toBe(true);
    expect(deep.cached).toBe(true);
    expect(deep.fetchedAt).toBe(fresh.fetchedAt);
    expect(deep.meter.calls).toBeGreaterThan(0);
    expect(deep.originalCalls).toBe(fresh.meter.calls + deep.meter.calls);
  });

  it("if the fee read fails during step 2, the painted scan stands (deepened false) and the calls made are still metered", async () => {
    mode.hideTopPoolOf = target();
    const { scanWallet, deepenScan } = await import("../lib/scan");
    const painted = await scanWallet(WALLET);
    mode.rpcDown = true;
    const deep = await deepenScan(painted);
    expect(deep.deepened).toBe(false);
    expect(deep.positions).toEqual(painted.positions);
    expect(deep.meter.calls).toBeGreaterThan(painted.meter.calls);
  });
});

describe("normalize: a top_pools reference that did not come back", () => {
  it("is counted on the position (→ unresolved), not dropped", async () => {
    const { buildPositions } = await import("../lib/normalize");
    const t = tokens.data[0];
    const row = bal.pages[0].data.attributes.balances.find((b: any) => b.address === strip(t.id));
    const b = buildPositions({ balances: [row], tokens: { data: [t], included: [] }, pools: { data: [] } });
    expect(b.positions[0].poolRefsMissing).toBe(t.relationships.top_pools.data.length);
  });
});

describe("shared CoinGecko budget across instances (answers inside the 60 s function limit)", () => {
  const upstash = () => requests.filter((u) => hostOf(u) === "upstash.test").length;
  const settle = (p: Promise<unknown>) =>
    p.then(
      () => "resolved",
      (e) => e,
    );
  beforeEach(() => {
    process.env.UPSTASH_REDIS_REST_URL = "https://upstash.test";
    process.env.UPSTASH_REDIS_REST_TOKEN = "t";
  });

  it("minute spent and the next minute > 8 s away: fails closed at once, SDK retries do not wait again, no CoinGecko request", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-12T03:00:10.000Z")); // 50 s to the next minute
    mode.upstashCount = 101;
    const { getPoolsMulti, budgetErrorOf, RateBudgetError } = await import("../lib/cg");
    const settled = settle(getPoolsMulti(["Poo1111111111111111111111111111111111111111"]));
    for (let i = 0; i < 40; i++) await vi.advanceTimersByTimeAsync(500); // 20 s of fake time covers the SDK's retry backoff
    const out = await settled;
    expect(out).toBeInstanceOf(Error);
    expect(out instanceof RateBudgetError).toBe(false); // the SDK wraps it (APIConnectionError) …
    expect(budgetErrorOf(out)?.scope).toBe("minute"); // … and the routes look through the cause chain
    expect(cgCalls()).toBe(0);
    expect(upstash()).toBe(1); // the SDK's two retries were refused in-process, not re-counted
    expect(Date.now() - Date.parse("2026-12-12T03:00:10.000Z")).toBeLessThanOrEqual(20_000);
  });

  it("minute spent but the next minute starts within 8 s: waits once, then the call goes through", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-12T03:00:55.000Z")); // 5 s to the next minute
    mode.upstashSeq = [101, 1];
    const { getPoolsMulti } = await import("../lib/cg");
    const settled = settle(getPoolsMulti(["Poo1111111111111111111111111111111111111111"]));
    for (let i = 0; i < 20; i++) await vi.advanceTimersByTimeAsync(500);
    expect(await settled).toBe("resolved");
    expect(cgCalls()).toBe(1);
  });

  it("this app's monthly budget spent: fails closed with a month message, no CoinGecko request", async () => {
    mode.upstashMonth = 100_001;
    const { getPoolsMulti, budgetErrorOf, CG_MONTHLY } = await import("../lib/cg");
    expect(CG_MONTHLY).toBe(100_000);
    const out = await settle(getPoolsMulti(["Poo1111111111111111111111111111111111111111"]));
    const b = budgetErrorOf(out);
    expect(b?.scope).toBe("month");
    expect(b?.message).toMatch(/budget for the month is spent/);
    expect(cgCalls()).toBe(0);
  });
});


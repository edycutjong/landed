import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The client is tested against a stubbed transport: this checks OUR wrapper (header, limiter, meter, I4), not CoinGecko.
const KEY = "unit-test-key-not-real";
let calls: { url: string; headers: Record<string, string> }[] = [];

beforeEach(() => {
  vi.resetModules();
  calls = [];
  process.env.COINGECKO_API_KEY = KEY;
  delete process.env.UPSTASH_REDIS_REST_URL;
  delete process.env.UPSTASH_REDIS_REST_TOKEN;
  vi.stubGlobal("fetch", async (input: any, init: any) => {
    const url = typeof input === "string" ? input : input.url;
    const h = new Headers(init?.headers ?? input?.headers);
    calls.push({ url, headers: Object.fromEntries(h.entries()) });
    const body = url.includes("/balances")
      ? { data: { id: "w", type: "wallet", attributes: { balances: [{ network: "solana", address: "Mint1111111111111111111111111111111111111", token_type: "spl", balance_raw: "1", decimals: 0, symbol: "M", name: "M", price_usd: "1", value_usd: "1" }], networks: [], total_holdings: 1, total_value_usd: "1", wallet_address: "w" } } }
      : { data: [], included: [] };
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("CoinGecko client (official SDK + metered fetch)", () => {
  it("sends the key only as x-cg-pro-api-key to the pro base URL, and requests the balances shape the model needs", async () => {
    const { getBalances } = await import("../lib/cg");
    const r = await getBalances("Wa11et1111111111111111111111111111111111111");
    expect(r.complete).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toMatch(/^https:\/\/pro-api\.coingecko\.com\/api\/v3\/onchain\/wallets\/Wa11et1+\/balances\?/);
    expect(calls[0].url).toContain("networks=solana");
    expect(calls[0].url).toContain("sort=value_usd_desc");
    expect(calls[0].url).not.toContain(KEY);
    expect(calls[0].headers["x-cg-pro-api-key"]).toBe(KEY);
  });

  it("meters every request by endpoint family — no key, no address (I4)", async () => {
    const { getTokensMulti, getPoolsMulti, meterSnapshot } = await import("../lib/cg");
    const mints = Array.from({ length: 31 }, (_, i) => `Mint${String(i).padStart(2, "0")}11111111111111111111111111111111111`);
    await getTokensMulti(mints); // 31 mints → 2 calls of ≤ 30
    await getPoolsMulti(["Poo1111111111111111111111111111111111111111"]);
    const m = meterSnapshot();
    expect(m.calls).toBe(3);
    expect(calls[0].url).toContain("include_inactive_source=true");
    expect(calls[0].url).toContain("include_composition=true");
    const text = JSON.stringify(m);
    expect(text).not.toContain(KEY);
    expect(text).not.toMatch(/Mint0\d|Poo1111/);
    expect(m.entries.map((e) => e.endpoint)).toContain("/onchain/networks/solana/tokens/multi/{addr}");
  });

  it("refuses to run without a key rather than calling unauthenticated", async () => {
    delete process.env.COINGECKO_API_KEY;
    const { getBalances } = await import("../lib/cg");
    await expect(getBalances("x")).rejects.toThrow(/COINGECKO_API_KEY/);
    expect(calls).toHaveLength(0);
  });
});

describe("per-scan meter", () => {
  it("withMeter records only the requests made inside it", async () => {
    const { withMeter, getPoolsMulti } = await import("../lib/cg");
    await getPoolsMulti(["Poo1111111111111111111111111111111111111111"]);
    const { entries } = await withMeter(async () => {
      await getPoolsMulti(["Poo2222222222222222222222222222222222222222"]);
      await getPoolsMulti(["Poo3333333333333333333333333333333333333333"]);
    });
    expect(entries).toHaveLength(2);
    expect(entries.every((e) => e.endpoint === "/onchain/networks/solana/pools/multi/{addr}")).toBe(true);
  });
  it("LANDED_CG_RPM can lower the budget but never raise it above 100", async () => {
    process.env.LANDED_CG_RPM = "500";
    expect((await import("../lib/cg")).CG_RPM).toBe(100);
    vi.resetModules();
    process.env.LANDED_CG_RPM = "40";
    expect((await import("../lib/cg")).CG_RPM).toBe(40);
    delete process.env.LANDED_CG_RPM;
  });
});

describe("scan cache without Upstash", () => {
  it("falls back to memory, keys are salted hashes (never the address), and entries expire after 10 minutes", async () => {
    const { cacheGet, cacheSet, hashKey, bumpScanCounter } = await import("../lib/scan-cache");
    const addr = "Wa11et1111111111111111111111111111111111111";
    expect(hashKey("scan", addr)).not.toContain(addr);
    expect(hashKey("scan", addr)).toMatch(/^landed:scan:[0-9a-f]{40}$/);
    const t = 1_000_000;
    expect(await cacheSet("scan", addr, { v: 1 }, "2026-12-12T00:00:00Z", 600, t)).toBe("memory");
    expect(await cacheGet("scan", addr, t + 599_000)).toMatchObject({ value: { v: 1 }, fetchedAt: "2026-12-12T00:00:00Z", backend: "memory" });
    expect(await cacheGet("scan", addr, t + 601_000)).toBeNull();
    expect(await bumpScanCounter(addr)).toBeNull(); // never a made-up count
  });
  it("in production without LANDED_KEY_SALT the shared store is never used", async () => {
    vi.stubEnv("NODE_ENV", "production");
    delete process.env.LANDED_KEY_SALT;
    const { remoteAllowed } = await import("../lib/scan-cache");
    expect(remoteAllowed()).toBe(false);
    vi.stubEnv("LANDED_KEY_SALT", "s");
    expect(remoteAllowed()).toBe(true);
    vi.unstubAllEnvs();
  });
});

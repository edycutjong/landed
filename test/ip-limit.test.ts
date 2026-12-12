// a2a r03: per-network budget on the routes that spend the shared CoinGecko key, the heavy RPC reads and the quotes.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { _clearIpMemory, clientIp, ipAllowed, IP_LIMITS, IP_WINDOW_S } from "../lib/ip-limit";

const req = (ip?: string) => new Request("https://landed.test/api/scan?address=x", { headers: ip ? { "x-real-ip": ip } : {} });

beforeEach(() => {
  _clearIpMemory();
  delete process.env.UPSTASH_REDIS_REST_URL;
  delete process.env.UPSTASH_REDIS_REST_TOKEN;
});
afterEach(() => vi.unstubAllGlobals());

describe("per-network limit", () => {
  it("reads Vercel's x-real-ip, else the first x-forwarded-for hop; none = no limit (local dev)", () => {
    expect(clientIp(req("203.0.113.9"))).toBe("203.0.113.9");
    expect(clientIp(new Request("https://x.test", { headers: { "x-forwarded-for": "198.51.100.2, 10.0.0.1" } }))).toBe("198.51.100.2");
    expect(clientIp(req())).toBeNull();
  });

  it("lets the bucket's allowance through in a 10-minute window, then refuses with the time to wait; other IPs unaffected", async () => {
    const now = Date.parse("2026-12-12T03:00:00Z");
    for (let i = 0; i < IP_LIMITS.cg; i++) expect((await ipAllowed(req("203.0.113.9"), "cg", now)).ok).toBe(true);
    const v = await ipAllowed(req("203.0.113.9"), "cg", now + 1_000);
    expect(v.ok).toBe(false);
    if (!v.ok) {
      expect(v.retryAfterS).toBe(IP_WINDOW_S - 1);
      expect(v.plain).toMatch(/Try again in 10 min/);
    }
    expect((await ipAllowed(req("203.0.113.10"), "cg", now)).ok).toBe(true);
    expect((await ipAllowed(req("203.0.113.9"), "rpc", now)).ok).toBe(true); // buckets are separate
    expect((await ipAllowed(req("203.0.113.9"), "cg", now + IP_WINDOW_S * 1000)).ok).toBe(true); // next window
  });

  it("counts in Upstash under a salted hash (never the raw IP) when it is reachable", async () => {
    process.env.UPSTASH_REDIS_REST_URL = "https://upstash.test";
    process.env.UPSTASH_REDIS_REST_TOKEN = "t";
    const bodies: string[] = [];
    vi.stubGlobal("fetch", async (_u: string, init: RequestInit) => {
      bodies.push(String(init.body));
      return new Response(JSON.stringify([{ result: IP_LIMITS.rpc + 1 }, { result: 1 }]), { status: 200 });
    });
    const v = await ipAllowed(req("203.0.113.9"), "rpc");
    expect(v.ok).toBe(false);
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).not.toContain("203.0.113.9");
    expect(bodies[0]).toMatch(/landed:ip:rpc:\d+:[0-9a-f]{40}/);
  });
});

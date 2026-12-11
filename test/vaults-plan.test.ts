// Vault-balance diagnostic decoders on recorded mainnet bytes (fixtures/vaults/*.json), and the plan parser on the
// committed, pre-registered receipts/*-PLAN.md files.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readFixture } from "./helpers";
import { decodeVaultReserves } from "../lib/vaults";
import { parsePlan } from "../lib/plan";

const vault = (pool: string) => {
  const f = readFixture(`vaults/${pool}.json`);
  const acc = Object.fromEntries(Object.entries(f.accounts as Record<string, { owner: string; data_base64: string }>).map(([k, v]) => [k, { owner: v.owner, data: new Uint8Array(Buffer.from(v.data_base64, "base64")) }]));
  return { f, acc, pool: acc[pool] };
};

describe("vault diagnostic decoders (recorded bytes)", () => {
  for (const [pool, layout] of [
    ["4YcwqxR7eoH29rF2G7U9YmtzCt1n7tyHcywg3Emif85s", "raydium amm v4"],
    ["DBY5ybagyefFTQ6DS3PiGLVL7ock6imLsDf5Hvc6Trem", "raydium cpmm"],
    ["HSeDtymoQ5p4GZSW2RphL6vhihYvMh79XQ9kY3XqFSfy", "pumpswap"],
  ] as const) {
    it(`${layout}: vault mints match the pool's mints; reserves = the live decode`, () => {
      const { f, acc, pool: p } = vault(pool);
      const d = decodeVaultReserves(p.owner, p.data, acc);
      expect(d.ok).toBe(true);
      if (!d.ok) return;
      expect(d.layout).toBe(layout);
      expect(Object.fromEntries(d.mints.map((m, i) => [m, d.reserves[i].toString()]))).toEqual(f.decoded_live.reserves);
    });
  }

  it("fails closed when a vault holds a different mint (layout drift)", () => {
    const { acc, pool: p } = vault("4YcwqxR7eoH29rF2G7U9YmtzCt1n7tyHcywg3Emif85s");
    const swapped = Object.fromEntries(Object.entries(acc).map(([k, v]) => [k, v]));
    const keys = Object.keys(acc).filter((k) => k !== "4YcwqxR7eoH29rF2G7U9YmtzCt1n7tyHcywg3Emif85s");
    [swapped[keys[0]], swapped[keys[1]]] = [acc[keys[1]], acc[keys[0]]];
    const d = decodeVaultReserves(p.owner, p.data, swapped);
    expect(d.ok).toBe(false);
    if (!d.ok) expect(d.status).toBe("layout check failed");
  });

  it("an unknown pool program is 'not decoded', never guessed", () => {
    const { acc, pool: p } = vault("DBY5ybagyefFTQ6DS3PiGLVL7ock6imLsDf5Hvc6Trem");
    const d = decodeVaultReserves("whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc", p.data, acc);
    expect(d.ok).toBe(false);
    if (!d.ok) expect(d.status).toBe("not-decoded");
  });
});

describe("pre-registered plans (parsed, never edited)", () => {
  const read = (f: string) => readFileSync(join(__dirname, "..", "receipts", f), "utf8");

  it("K3-PLAN: PEPE first, DITH fallback, model pools and USDC exits as committed", () => {
    const p = parsePlan(read("K3-PLAN.md"), "k3");
    expect(p.candidates.map((c) => [c.symbol, c.mint, c.pool, c.exit])).toEqual([
      ["PEPE", "F9CpWoyeBJfoRB8f2pBe2ZNPbPsEE76mWZWme3StsvHK", "4YcwqxR7eoH29rF2G7U9YmtzCt1n7tyHcywg3Emif85s", "USDC"],
      ["DITH", "E1kvzJNxShvvWTrudokpzuc789vRiDXfXG3duCuY6ooE", "AcgKhLgAew779Z9qCak5NAeVULaambzmJdZVuBUpnYDQ", "USDC"],
    ]);
    expect(p.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("MATERIAL-PLAN: the rule is quoted verbatim and both buy candidates parse", () => {
    const p = parsePlan(read("MATERIAL-PLAN.md"), "material");
    expect(p.rule).toBe("the `landed-demo` position with the largest modelled haircut in 10–30% that has a route, in a K1b-`valid` class");
    expect(p.candidates.map((c) => [c.symbol, c.exit])).toEqual([
      ["ECR", "USDC"],
      ["BCH", "SOL"],
    ]);
  });
});

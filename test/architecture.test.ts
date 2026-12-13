import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(__dirname, "..");
const doc = readFileSync(join(ROOT, "ARCHITECTURE.md"), "utf8");

describe("ARCHITECTURE.md", () => {
  it("every file or folder it names exists in the repo", () => {
    const named = new Set<string>();
    for (const m of doc.matchAll(/["`(]((?:app|lib|scripts|test|bench|receipts|docs)\/[A-Za-z0-9_.\[\]\-\/*]+?)["`)\s,:;]/g)) named.add(m[1].replace(/[.,:;]+$/, ""));
    expect(named.size).toBeGreaterThan(25);
    const missing = [...named].filter((p) => !p.includes("*") && !existsSync(join(ROOT, p)));
    expect(missing).toEqual([]);
  });
  it("draws all three mermaid blocks", () => {
    expect((doc.match(/```mermaid/g) ?? []).length).toBe(3);
  });
});

// docs/architecture.html (rendered to docs/architecture.png for the README) is drawn from the code as built:
// every file, route, function and CoinGecko SDK method it names must still exist, or this fails.
const html = readFileSync(join(ROOT, "docs/architecture.html"), "utf8");
const lib = (f: string) => readFileSync(join(ROOT, "lib", f), "utf8");
const visible = html.replace(/data-src="[^"]*"/g, ""); // label text only, not the per-node source list

describe("docs/architecture.html", () => {
  it("every node's source files exist", () => {
    const nodes = [...html.matchAll(/<g data-node="([^"]+)"( data-src="([^"]*)")?/g)];
    expect(nodes.length).toBeGreaterThanOrEqual(14);
    expect(nodes.filter((m) => !m[3]?.trim()).map((m) => m[1])).toEqual([]);
    const srcs = [...html.matchAll(/data-src="([^"]*)"/g)].flatMap((m) => m[1].split(" ").filter(Boolean));
    expect(new Set(srcs).size).toBeGreaterThan(20);
    expect(srcs.filter((p) => !existsSync(join(ROOT, p)))).toEqual([]);
  });
  it("every file path in a label exists", () => {
    const named = new Set([...visible.matchAll(/\b((?:lib|scripts)\/[a-z0-9-]+\.tsx?)\b/g)].map((m) => m[1]));
    expect(named.size).toBeGreaterThanOrEqual(8);
    expect([...named].filter((p) => !existsSync(join(ROOT, p)))).toEqual([]);
  });
  it("every route it names has a route.ts", () => {
    const routes = new Set([...visible.matchAll(/\/api\/[a-z]+(?:\/[a-z]+)?/g)].map((m) => m[0]));
    expect(routes.size).toBeGreaterThanOrEqual(6);
    expect([...routes].filter((r) => !existsSync(join(ROOT, "app", r, "route.ts")))).toEqual([]);
  });
  it("every function it names is defined, and canSign() requires a passing simulation of the same bytes", () => {
    const fns = new Set([...visible.matchAll(/\b([a-z][A-Za-z]+)\(\)/g)].map((m) => m[1]));
    expect([...fns].sort()).toEqual(["appraise", "canSign", "quote", "swapInstructions"]);
    const all = ["exit-model.ts", "action-gate.ts", "jupiter.ts"].map(lib).join("\n");
    expect([...fns].filter((f) => !new RegExp(`export (async )?function ${f}\\(`).test(all))).toEqual([]);
    expect(lib("action-gate.ts")).toMatch(/s\.sim\.messageB64 !== s\.messageB64/);
  });
  it("the CoinGecko methods on the CoinGecko card are the ones lib/cg.ts calls", () => {
    for (const m of ["wallets.balances", "networks.tokens.multi", "networks.pools.multi", "networks.tokens.pools"]) {
      expect(html).toContain(m);
      expect(lib("cg.ts")).toContain(`onchain.${m}`);
    }
  });
  it("the PNG the README embeds is checked in", () => {
    expect(existsSync(join(ROOT, "docs/architecture.png"))).toBe(true);
  });
  it("the page served at /architecture.html is the same file as docs/architecture.html (no drift)", () => {
    expect(readFileSync(join(ROOT, "public/architecture.html"), "utf8")).toBe(html);
  });
});

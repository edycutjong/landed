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

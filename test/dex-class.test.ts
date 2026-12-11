import { describe, expect, it } from "vitest";
import { DEX_CLASS, PRE_K1B_VERDICTS, dexClassOf } from "../lib/dex-class";
import { readFileSync } from "node:fs";
import { join } from "node:path";

describe("DEX id → class table", () => {
  it("equals the K1 classification of all 40 Solana DEX ids (bench/k1-dex-classes.json)", () => {
    const k1 = JSON.parse(readFileSync(join(__dirname, "..", "bench", "k1-dex-classes.json"), "utf8"));
    expect(Object.keys(DEX_CLASS)).toHaveLength(k1.n);
    for (const d of k1.dexes) expect(DEX_CLASS[d.id], d.id).toBe(d.class);
  });
  it("the program owner wins over the DEX id (GeckoTerminal 'meteora' also covers DAMM v1)", () => {
    expect(dexClassOf("meteora")).toBe("bin");
    expect(dexClassOf("meteora", "Eo7WjKq67rjJQSZxS6z3YkapzY3eMj6Xy8X5EQVn5UaB")).toBe("unknown");
    expect(dexClassOf("raydium", "CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C")).toBe("cpmm");
    expect(dexClassOf("not-a-dex")).toBe("unknown");
  });
  it("curve and unknown start model-invalid until K1b shows otherwise", () => {
    expect(PRE_K1B_VERDICTS.curve).toBe("model-invalid");
    expect(PRE_K1B_VERDICTS.unknown).toBe("model-invalid");
  });
});

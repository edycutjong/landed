import { describe, expect, it } from "vitest";
import { gapCell } from "../lib/format";

// P4 round 3: at small sell sizes the pools can pay ABOVE CoinGecko's price; the slip once printed "−-$0.18".
// a2a judge r04: one money convention for both cases — "−" is money you lose, "+" is money in your favour.
describe("gapCell (Where the gap goes)", () => {
  it("positive gap: the pools' own price is a credit, the sale's cost a debit, the total a debit", () => {
    const gap = 24177, basis = -4247;
    expect(gapCell(basis)).toBe("+$42.47");
    expect(gapCell(gap - basis)).toBe("−$284.24");
    expect(gapCell(gap)).toBe("−$241.77");
  });
  it("negative gap (lands above CoinGecko's figure): + is in your favour, never a double minus", () => {
    const gap = -17, basis = -20;
    expect(gapCell(basis)).toBe("+$0.20");
    expect(gapCell(gap - basis)).toBe("−$0.03");
    expect(gapCell(gap)).toBe("+$0.17");
    for (const c of [basis, gap - basis, gap]) expect(gapCell(c)).not.toMatch(/[−-]\s*[−-]|\+\s*[−-]/);
  });
  it("zero prints without a sign", () => {
    expect(gapCell(0)).toBe("$0.00");
  });
  it("money signs foot: the two rows add to the total in money terms", () => {
    const parse = (s: string) => Number(s.replace("−", "-").replace(/[+$,]/g, ""));
    for (const [gap, basis] of [[20864, -8473], [24177, -4247], [-17, -20], [5000, 1200]]) {
      expect(parse(gapCell(basis)) + parse(gapCell(gap - basis))).toBeCloseTo(parse(gapCell(gap)), 2);
    }
  });
});

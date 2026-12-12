import { describe, expect, it } from "vitest";
import { gapCell } from "../lib/format";

// P4 round 3: at small sell sizes the pools can pay ABOVE CoinGecko's price; the slip once printed "−-$0.18".
describe("gapCell (Where the gap goes)", () => {
  it("loss convention when the gap is positive: rows foot to the printed total", () => {
    const gap = 24177, basis = -4247;
    expect(gapCell(basis, false)).toBe("−$42.47");
    expect(gapCell(gap - basis, false)).toBe("$284.24");
    expect(gapCell(gap, false)).toBe("$241.77");
  });
  it("gain convention when it lands above CoinGecko's figure: + is in your favour, never a double minus", () => {
    const gap = -17, basis = -20;
    expect(gapCell(basis, true)).toBe("+$0.20");
    expect(gapCell(gap - basis, true)).toBe("−$0.03");
    expect(gapCell(gap, true)).toBe("+$0.17");
    for (const c of [basis, gap - basis, gap]) expect(gapCell(c, true)).not.toMatch(/[−-]\s*[−-]/);
  });
});

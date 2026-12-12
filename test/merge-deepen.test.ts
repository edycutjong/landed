import { describe, expect, it } from "vitest";
import { mergeDeepened } from "@/lib/merge-deepen";
import type { MeterEntry, Scan } from "@/lib/types";

const entry = (endpoint: string): MeterEntry => ({ endpoint, status: 200, ms: 100 }) as MeterEntry;
const scan = (over: Partial<Scan>): Scan =>
  ({
    address: "Evi9u3B5E5FhkPecKwn8EJ7GuMWghSBv8aR8sBurbcM2",
    fetchedAt: "2026-12-12T08:00:00.000Z",
    positions: [],
    deepened: false,
    cached: false,
    meter: { calls: 0, entries: [] },
    ...over,
  }) as Scan;

describe("mergeDeepened (P2c residual b: the visitor's own fresh scan never reads as cached)", () => {
  it("fresh paint + deepen answer read back from the cache: stays fresh, calls add up to this visit's total", () => {
    const painted = scan({ cached: false, meter: { calls: 2, entries: [entry("balances"), entry("pools/multi")] } });
    const deepened = scan({ cached: true, deepened: true, originalCalls: 3, meter: { calls: 1, entries: [entry("tokens/pools")] } });
    const m = mergeDeepened(painted, deepened);
    expect(m.cached).toBe(false);
    expect(m.originalCalls).toBeUndefined();
    expect(m.meter.calls).toBe(3);
    expect(m.meter.entries.map((e) => e.endpoint)).toEqual(["balances", "pools/multi", "tokens/pools"]);
    expect(m.deepened).toBe(true); // the deepened positions are kept
  });

  it("cached paint: the deepen answer stands as the server sent it (new calls this visit + the slip's total)", () => {
    const painted = scan({ cached: true, originalCalls: 24, meter: { calls: 0, entries: [] } });
    const deepened = scan({ cached: true, deepened: true, originalCalls: 27, meter: { calls: 3, entries: [entry("a"), entry("b"), entry("c")] } });
    expect(mergeDeepened(painted, deepened)).toBe(deepened);
  });

  it("fresh paint + a deepen that found nothing new: the count is unchanged", () => {
    const painted = scan({ cached: false, meter: { calls: 24, entries: [] } });
    const deepened = scan({ cached: true, deepened: false, originalCalls: 24, meter: { calls: 0, entries: [] } });
    const m = mergeDeepened(painted, deepened);
    expect(m.cached).toBe(false);
    expect(m.meter.calls).toBe(24);
  });
});

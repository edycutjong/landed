import { describe, expect, it } from "vitest";
import { SlidingWindowLimiter, type Clock } from "../lib/limiter";

function fakeClock(): Clock & { t: number } {
  const c = {
    t: 0,
    now: () => c.t,
    sleep: async (ms: number) => {
      c.t += ms;
    },
  };
  return c;
}

describe("sliding-window limiter (≤ 100 rpm for this entry)", () => {
  it("lets 100 through at once, then holds the 101st until the oldest leaves the window", async () => {
    const clock = fakeClock();
    const l = new SlidingWindowLimiter(100, 60_000, clock);
    for (let i = 0; i < 100; i++) expect(await l.acquire()).toBe(0);
    expect(l.inWindow()).toBe(100);
    const waited = await l.acquire();
    expect(waited).toBe(60_000);
  });
  it("never exceeds max in any window, in arrival order", async () => {
    const clock = fakeClock();
    const l = new SlidingWindowLimiter(5, 1_000, clock);
    const times: number[] = [];
    await Promise.all(Array.from({ length: 23 }, () => l.acquire().then(() => times.push(clock.now()))));
    for (let i = 0; i < times.length; i++) {
      expect(times.filter((t) => t > times[i] - 1_000 && t <= times[i]).length).toBeLessThanOrEqual(5);
      if (i) expect(times[i]).toBeGreaterThanOrEqual(times[i - 1]);
    }
  });
  it("refuses a nonsensical configuration", () => {
    expect(() => new SlidingWindowLimiter(0, 1)).toThrow();
  });
});

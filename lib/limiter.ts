// Sliding-window limiter: at most `max` acquisitions in any `windowMs`. Acquisitions are served in order.
// The CoinGecko key is shared by four entries, so this app takes <= 100 requests per minute (complexity/architecture).
export type Clock = { now: () => number; sleep: (ms: number) => Promise<void> };

export const realClock: Clock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
};

export class SlidingWindowLimiter {
  private stamps: number[] = [];
  private tail: Promise<unknown> = Promise.resolve();

  constructor(
    readonly max: number,
    readonly windowMs: number,
    private readonly clock: Clock = realClock,
  ) {
    if (!(max >= 1) || !(windowMs > 0)) throw new Error("limiter: max >= 1 and windowMs > 0 required");
  }

  /** Resolves with the milliseconds this caller waited. */
  acquire(): Promise<number> {
    const run = async () => {
      const start = this.clock.now();
      for (;;) {
        const now = this.clock.now();
        while (this.stamps.length && this.stamps[0] <= now - this.windowMs) this.stamps.shift();
        if (this.stamps.length < this.max) {
          this.stamps.push(now);
          return now - start;
        }
        await this.clock.sleep(this.stamps[0] + this.windowMs - now);
      }
    };
    const p = this.tail.then(run, run);
    this.tail = p.catch(() => undefined);
    return p;
  }

  /** Acquisitions inside the current window (for tests and the meter). */
  inWindow(): number {
    const now = this.clock.now();
    return this.stamps.filter((t) => t > now - this.windowMs).length;
  }
}

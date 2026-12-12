// a2a r03: Jupiter's in-process limiter waits at most JUP_MAX_WAIT_MS inside a request, and a spent share is reported as
// "unavailable" (says nothing about the token), never as "no route". fetch is stubbed; nothing leaves the machine.
import { afterEach, describe, expect, it, vi } from "vitest";
import { JUP_RPM, JupiterError, quote } from "../lib/jupiter";
import { toQuote } from "../lib/sell-appraisal";

const SOL = "So11111111111111111111111111111111111111112";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const body = { inputMint: SOL, outputMint: USDC, inAmount: "1", outAmount: "1", otherAmountThreshold: "1", swapMode: "ExactIn", slippageBps: 50, platformFee: null, priceImpactPct: "0", routePlan: [] };

afterEach(() => vi.unstubAllGlobals());

describe("Jupiter rate share", () => {
  it(`after ${JUP_RPM} quotes in a minute the next one fails at once as LOCAL_RATE_LIMIT instead of sleeping ~60 s`, async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200, text: async () => JSON.stringify(body) }) as unknown as Response);
    vi.stubGlobal("fetch", fetchMock);
    const p = { inputMint: SOL, outputMint: USDC, amount: "1", slippageBps: 50 };
    for (let i = 0; i < JUP_RPM; i++) await quote(p);
    const t0 = Date.now();
    const err = await quote(p).catch((e) => e);
    expect(Date.now() - t0).toBeLessThan(1_000);
    expect(err).toBeInstanceOf(JupiterError);
    expect((err as JupiterError).code).toBe("LOCAL_RATE_LIMIT");
    expect(fetchMock).toHaveBeenCalledTimes(JUP_RPM); // the refused call never reached Jupiter
  });

  it("a 429 / local limit classifies as unavailable; only Jupiter's own no-route codes say no-route", () => {
    const local = toQuote(null, SOL, USDC, BigInt(1), new JupiterError("spent", 429, "LOCAL_RATE_LIMIT"));
    const remote429 = toQuote(null, SOL, USDC, BigInt(1), new JupiterError("jupiter /quote 429", 429, null));
    const none = toQuote(null, SOL, USDC, BigInt(1), new JupiterError("no route", 400, "COULD_NOT_FIND_ANY_ROUTE"));
    expect(local.status).toBe("unavailable");
    expect(remote429.status).toBe("unavailable");
    expect(none.status).toBe("no-route");
  });
});

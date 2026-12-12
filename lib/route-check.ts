// Route check (architecture step 6): one Jupiter quote for a position's FULL balance into the model pool's exit asset,
// server-side through the Jupiter limiter (lib/jupiter.ts, 50 rpm) and a 60-second per-(mint, amount, outputMint) cache.
// The route never becomes the figure: lib/exit-model.ts compares it and moves a > 10% disagreement onto a named line.
import { JupiterError, quote, routePools } from "./jupiter";
import { outputAssetFor } from "./mints";
import { cacheGet, cacheSet } from "./scan-cache";
import type { Quote } from "./types";

export const QUOTE_TTL_SECONDS = 60;
export const ROUTE_SLIPPAGE_BPS = 300; // same as the bench's route quotes (scripts/bench.ts)
const NO_ROUTE = /COULD_NOT_FIND_ANY_ROUTE|NO_ROUTES_FOUND|TOKEN_NOT_TRADABLE|ROUTE_PLAN_DOES_NOT_CONSUME_ALL_THE_AMOUNT|not tradable|No routes found/i;

export async function routeCheck(inputMint: string, amountRaw: string, outputMint: string): Promise<Quote & { cached: boolean }> {
  const out = outputAssetFor(outputMint);
  if (!out) throw new Error("outputMint must be an exit asset (SOL, USDC, USDT)");
  const id = `${inputMint}:${amountRaw}:${out.mint}`;
  const hit = await cacheGet<Quote>("quote", id);
  if (hit) return { ...hit.value, cached: true };
  const base = { inputMint, outputMint: out.mint, inRaw: amountRaw, outDecimals: out.decimals, outUsd: null };
  let q: Quote;
  for (let attempt = 0; ; attempt++) {
    const fetchedAt = new Date().toISOString();
    try {
      const r = await quote({ inputMint, outputMint: out.mint, amount: amountRaw, slippageBps: ROUTE_SLIPPAGE_BPS });
      q = { ...base, outRaw: String(r.outAmount), thresholdOut: String(r.otherAmountThreshold), routePools: routePools(r), fetchedAt, status: "ok" };
      break;
    } catch (e) {
      const status = e instanceof JupiterError ? e.status : 0;
      const msg = `${(e as Error).message} ${e instanceof JupiterError ? (e.code ?? "") : ""}`;
      if (status === 400 && NO_ROUTE.test(msg)) {
        q = { ...base, outRaw: null, thresholdOut: null, routePools: [], fetchedAt, status: "no-route", error: msg.slice(0, 160) };
        break;
      }
      if (attempt < 2 && (status === 429 || status >= 500 || status === 0)) {
        await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
        continue;
      }
      // never cached: an unavailable check is retried by the next request
      return { ...base, outRaw: null, thresholdOut: null, routePools: [], fetchedAt, status: "unavailable", error: msg.slice(0, 160), cached: false };
    }
  }
  await cacheSet("quote", id, q, q.fetchedAt, QUOTE_TTL_SECONDS);
  return { ...q, cached: false };
}

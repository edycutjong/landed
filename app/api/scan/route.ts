// GET /api/scan?address= — steps 1, 3, 4 + on-chain fees (lib/scan.ts scanWallet): what the slip paints from.
import { NextRequest, NextResponse } from "next/server";
import { parseAddress } from "@/lib/address";
import { getTokensMulti, RateBudgetError } from "@/lib/cg";
import { WSOL_MINT } from "@/lib/mints";
import { scanWallet } from "@/lib/scan";
import { bumpScanCounter } from "@/lib/scan-cache";
import { solPriceOf } from "@/lib/slip-view";

export const maxDuration = 60;

export async function GET(req: NextRequest) {
  const address = parseAddress(req.nextUrl.searchParams.get("address"));
  if (!address) return NextResponse.json({ error: "Not a Solana address (base58, 32–44 characters)." }, { status: 400 });
  const t0 = Date.now();
  try {
    const scan = await scanWallet(address);
    let solPriceUsd = solPriceOf(scan.positions);
    let solPriceSource = "balances or pool in this scan";
    if (solPriceUsd === null) {
      const t = await getTokensMulti([WSOL_MINT]); // one extra call: the network fee needs a SOL price
      const p = Number((t.data[0]?.attributes as { price_usd?: string } | undefined)?.price_usd);
      solPriceUsd = Number.isFinite(p) && p > 0 ? p : null;
      solPriceSource = "tokens/multi wSOL";
      scan.meter.calls += 1;
    }
    // the /proof scan counter counts only production scans (local and preview runs never touch it)
    const counter = scan.cached || process.env.VERCEL_ENV !== "production" ? null : await bumpScanCounter(address);
    return NextResponse.json(
      { scan, solPriceUsd, solPriceSource, serverMs: Date.now() - t0, counter },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (e) {
    const budget = e instanceof RateBudgetError;
    return NextResponse.json(
      { error: budget ? "CoinGecko rate budget reached for this minute. Try again in a minute." : `Scan failed: ${(e as Error).message.slice(0, 200)}` },
      { status: budget ? 429 : 502, headers: { "cache-control": "no-store" } },
    );
  }
}

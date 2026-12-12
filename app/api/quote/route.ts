// GET /api/quote?mint=&amount=&outputMint= — one Jupiter route check, server-side through the limiter + 60 s cache.
import { NextRequest, NextResponse } from "next/server";
import { parseAddress } from "@/lib/address";
import { ipAllowed } from "@/lib/ip-limit";
import { isExitQuote } from "@/lib/mints";
import { routeCheck } from "@/lib/route-check";

export const maxDuration = 60;

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const mint = parseAddress(sp.get("mint"));
  const outputMint = parseAddress(sp.get("outputMint"));
  const amount = sp.get("amount") ?? "";
  if (!mint || !outputMint || !isExitQuote(outputMint) || !/^[1-9][0-9]{0,30}$/.test(amount))
    return NextResponse.json({ error: "mint, amount (raw integer) and outputMint (wSOL, USDC or USDT) required" }, { status: 400 });
  const gate = await ipAllowed(req, "quote");
  if (!gate.ok) return NextResponse.json({ error: gate.plain }, { status: 429, headers: { "retry-after": String(gate.retryAfterS) } });
  const q = await routeCheck(mint, amount, outputMint);
  return NextResponse.json(q, { headers: { "cache-control": "no-store" } });
}

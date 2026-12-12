// GET /api/deepen?address= — step 2 after the paint: the deeper pool list for the top 5 positions by claim and every
// position with no SOL/USDC/USDT-quoted pool (lib/scan.ts deepenScan). Reads the painted scan from the 10-minute cache.
import { NextRequest, NextResponse } from "next/server";
import { parseAddress } from "@/lib/address";
import { budgetErrorOf } from "@/lib/cg";
import { ipAllowed } from "@/lib/ip-limit";
import { deepenScan, scanWallet } from "@/lib/scan";

export const maxDuration = 60;

export async function GET(req: NextRequest) {
  const address = parseAddress(req.nextUrl.searchParams.get("address"));
  if (!address) return NextResponse.json({ error: "Not a Solana address." }, { status: 400 });
  const gate = await ipAllowed(req, "cg");
  if (!gate.ok) return NextResponse.json({ error: gate.plain }, { status: 429, headers: { "retry-after": String(gate.retryAfterS) } });
  try {
    const painted = await scanWallet(address);
    const scan = await deepenScan(painted);
    return NextResponse.json({ scan, repainted: !painted.cached }, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    const budget = budgetErrorOf(e);
    return NextResponse.json({ error: budget ? budget.message : `Deeper pool list failed: ${(e as Error).message.slice(0, 200)}` }, { status: budget ? 429 : 502 });
  }
}

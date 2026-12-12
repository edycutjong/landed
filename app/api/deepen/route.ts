// GET /api/deepen?address= — step 2 after the paint: the deeper pool list for the top 5 positions by claim and every
// position with no SOL/USDC/USDT-quoted pool (lib/scan.ts deepenScan). Reads the painted scan from the 10-minute cache.
import { NextRequest, NextResponse } from "next/server";
import { parseAddress } from "@/lib/address";
import { deepenScan, scanWallet } from "@/lib/scan";

export const maxDuration = 60;

export async function GET(req: NextRequest) {
  const address = parseAddress(req.nextUrl.searchParams.get("address"));
  if (!address) return NextResponse.json({ error: "Not a Solana address." }, { status: 400 });
  try {
    const painted = await scanWallet(address);
    const scan = await deepenScan(painted);
    return NextResponse.json({ scan, repainted: !painted.cached }, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    return NextResponse.json({ error: `Deeper pool list failed: ${(e as Error).message.slice(0, 200)}` }, { status: 502 });
  }
}

// GET /api/token-accounts?address= — step 8: every token account (Token + Token-2022) from the keyed RPC. Empty ones
// with their own lamports and closability (Reclaim), non-zero ones summed per mint (a 100% sale's close), and the
// non-zero mints (the client counts those CoinGecko's list does not carry). Never cached: I1 wants a fresh read.
import { NextRequest, NextResponse } from "next/server";
import { parseAddress } from "@/lib/address";
import { ipAllowed } from "@/lib/ip-limit";
import { rpcConnection } from "@/lib/pool-fee-rpc";
import { planReclaim, readTokenAccounts } from "@/lib/reclaim";

export const maxDuration = 60;
const LIST_CAP = 500;

export async function GET(req: NextRequest) {
  const address = parseAddress(req.nextUrl.searchParams.get("address"));
  if (!address) return NextResponse.json({ error: "Not a Solana address." }, { status: 400 });
  const gate = await ipAllowed(req, "rpc");
  if (!gate.ok) return NextResponse.json({ error: gate.plain }, { status: 429, headers: { "retry-after": String(gate.retryAfterS) } });
  try {
    const accounts = await readTokenAccounts(rpcConnection(), address);
    const plan = planReclaim(address, accounts);
    const inputAccountLamports: Record<string, { lamports: number; accounts: number }> = {};
    const nonZero = new Set<string>();
    for (const a of accounts) {
      if (a.info.tokenAmount.amount === "0" || a.info.owner !== address) continue;
      nonZero.add(a.info.mint);
      const e = (inputAccountLamports[a.info.mint] ??= { lamports: 0, accounts: 0 });
      e.lamports += a.lamports;
      e.accounts++;
    }
    const empties = [
      ...plan.closable.map((c) => ({ account: c.account, program: c.program, lamports: c.lamports, closable: true })),
      ...plan.notClosable.map((c) => ({ account: c.account, program: "", lamports: c.lamports, closable: false, reason: c.reason })),
    ];
    return NextResponse.json(
      {
        empties: empties.slice(0, LIST_CAP),
        emptiesTotal: empties.length,
        closableLamports: plan.lamports,
        closableCount: plan.closable.length,
        inputAccountLamports,
        nonZeroMints: [...nonZero],
        totalAccounts: accounts.length,
        readAt: plan.readAt,
      },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (e) {
    return NextResponse.json({ error: `RPC read failed: ${(e as Error).message.slice(0, 200)}` }, { status: 502 });
  }
}

import { connection, NextResponse } from "next/server";
import { readScanCounter } from "@/lib/scan-cache";
import { COUNTER_SINCE } from "@/lib/proof-meta";

// The /proof scan counter, read live. `unavailable` when the shared store cannot be read: the page says so and
// prints no number (the counter is never estimated).
export async function GET() {
  await connection(); // read the live store on every request, never at build time
  const c = await readScanCounter();
  return NextResponse.json(c ? { ok: true, ...c } : { ok: false, since: COUNTER_SINCE }, { headers: { "cache-control": "no-store" } });
}

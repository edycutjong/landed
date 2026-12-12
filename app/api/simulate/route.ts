// POST /api/simulate {tx, expect, ticket} — the browser's simulation of exactly the bytes it is about to hand the wallet.
// simulateTransaction runs on mainnet through the server's RPC (the browser holds no RPC key), with the transaction's
// own blockhash (no replacement: what is simulated is what gets signed), then the invariant check on the simulated
// post-balances: I2 for a Sell, I1 for a Reclaim. A sim ticket is issued only when both passed; /api/send requires it.
import { NextResponse } from "next/server";
import { rpcConnection } from "@/lib/pool-fee-rpc";
import { simulateReclaim, simulateSell } from "@/lib/sell-tx";
import { classifySimulation } from "@/lib/sim-outcome";
import { issue, verify } from "@/lib/tx-ticket";
import { altsOf, decodeTx, i2FromJson, messageB64, noStore, ownedBy, parseExpect, parseTicket, readJson } from "@/lib/tx-server";

export const maxDuration = 30;

export async function POST(req: Request) {
  const body = await readJson(req);
  const tx = decodeTx(body?.tx);
  const expect = parseExpect(body?.expect);
  if (!tx || !expect) return NextResponse.json({ ok: false, plain: "a v0 transaction (base64) and its expectations are required" }, { status: 400 });
  const msg = messageB64(tx);
  if (!verify("build", msg, expect, parseTicket(body?.ticket)) || !ownedBy(tx, expect))
    return NextResponse.json({ ok: false, plain: "This transaction was not built by this app, or its ticket expired. Refresh." }, { status: 403 });

  const conn = rpcConnection();
  const t0 = Date.now();
  try {
    if (expect.kind === "sell") {
      const { sim, i2 } = await simulateSell(conn, tx, await altsOf(conn, tx), i2FromJson(expect), { replaceBlockhash: false });
      const outcome = classifySimulation(sim.err, sim.logsTail);
      const pass = sim.ok && i2.ok;
      return NextResponse.json(
        {
          ok: pass,
          kind: "sell",
          simulatedAt: new Date().toISOString(),
          ms: Date.now() - t0,
          slot: sim.slot,
        preSlot: sim.preSlot,
          unitsConsumed: sim.unitsConsumed,
          feeLamports: sim.feeLamports.toString(),
          simulation: { ok: sim.ok, outcome, logsTail: sim.logsTail },
          check: { name: "I2", ok: i2.ok, violations: i2.violations, debited: i2.debited, received: i2.received, minOut: i2.minOut, rent: i2.rent },
          simTicket: pass ? issue("sim", msg, expect) : null,
        message: msg, // what was simulated, byte for byte (the browser checks it is what it hands the wallet)
        },
        { headers: noStore },
      );
    }
    const { sim, i1 } = await simulateReclaim(conn, tx, expect.owner, expect.planned, { replaceBlockhash: false });
    const outcome = classifySimulation(sim.err, sim.logsTail);
    const pass = sim.ok && i1.ok;
    return NextResponse.json(
      {
        ok: pass,
        kind: "reclaim",
        simulatedAt: new Date().toISOString(),
        ms: Date.now() - t0,
        slot: sim.slot,
        preSlot: sim.preSlot,
        unitsConsumed: sim.unitsConsumed,
        feeLamports: sim.feeLamports.toString(),
        simulation: { ok: sim.ok, outcome, logsTail: sim.logsTail },
        check: { name: "I1", ok: i1.ok, violations: i1.violations, closed: i1.closed.length, lamportsReturned: i1.lamportsReturned },
        simTicket: pass ? issue("sim", msg, expect) : null,
        message: msg, // what was simulated, byte for byte (the browser checks it is what it hands the wallet)
      },
      { headers: noStore },
    );
  } catch (e) {
    return NextResponse.json({ ok: false, plain: `The simulation could not run: ${(e as Error).message}` }, { status: 502, headers: noStore });
  }
}

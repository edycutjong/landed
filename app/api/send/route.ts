// POST /api/send {tx (signed), expect, ticket, simTicket} — broadcast a transaction the wallet signed, only if:
//   1. its message carries a valid build ticket (this app built it, expectations unchanged) and the fee payer signed it;
//   2. a passing simulation of exactly these message bytes was ticketed by /api/simulate (I3) — or, if the wallet
//      changed the message while signing, the SIGNED bytes are simulated and checked again here, and refused on failure.
// The RPC's own preflight simulation runs too (skipPreflight false). Returns the signature; /api/receipt confirms.
import { NextResponse } from "next/server";
import { base58Encode } from "@/lib/base58";
import { rpcConnection } from "@/lib/pool-fee-rpc";
import { simulateReclaim, simulateSell } from "@/lib/sell-tx";
import { classifySimulation } from "@/lib/sim-outcome";
import { verify } from "@/lib/tx-ticket";
import { altsOf, altsOfMessage, builtMessageOf, decodeTx, i2FromJson, messageB64, noStore, ownedBy, parseExpect, parseTicket, readJson, walletChangeRefusal } from "@/lib/tx-server";

export const maxDuration = 30;

export async function POST(req: Request) {
  const body = await readJson(req);
  const tx = decodeTx(body?.tx);
  const expect = parseExpect(body?.expect);
  const original = typeof body?.message === "string" ? body.message : null; // the message the build ticket was issued for
  if (!tx || !expect || !original) return NextResponse.json({ ok: false, plain: "a signed v0 transaction, its built message and expectations are required" }, { status: 400 });
  if (!verify("build", original, expect, parseTicket(body?.ticket)))
    return NextResponse.json({ ok: false, plain: "This transaction was not built by this app, or its ticket expired. Refresh." }, { status: 403 });
  if (!ownedBy(tx, expect) || tx.signatures[0].every((b) => b === 0))
    return NextResponse.json({ ok: false, plain: "The transaction is not signed by the wallet it was built for." }, { status: 403 });

  const conn = rpcConnection();
  const signed = messageB64(tx);
  let resimulated = false;
  if (signed === original) {
    if (!verify("sim", signed, expect, parseTicket(body?.simTicket)))
      return NextResponse.json({ ok: false, plain: "Refusing to send: these bytes have no passing simulation. Simulate first." }, { status: 409, headers: noStore });
  } else {
    // the wallet altered the message (e.g. a priority fee or Lighthouse assertions): only allowed additions, every built
    // instruction intact, then the signed bytes are simulated and checked again (fee ceiling included)
    resimulated = true;
    const built = builtMessageOf(original);
    const refusal = walletChangeRefusal(built, await altsOfMessage(conn, built), tx.message, await altsOf(conn, tx));
    if (refusal) return NextResponse.json({ ok: false, plain: `Refusing to send: ${refusal}.` }, { status: 409, headers: noStore });
    const r =
      expect.kind === "sell"
        ? await simulateSell(conn, tx, await altsOf(conn, tx), i2FromJson(expect), { replaceBlockhash: false }).then(({ sim, i2 }) => ({ sim, check: i2 }))
        : await simulateReclaim(conn, tx, expect.owner, expect.planned, { replaceBlockhash: false }).then(({ sim, i1 }) => ({ sim, check: i1 }));
    if (!r.sim.ok || !r.check.ok)
      return NextResponse.json(
        {
          ok: false,
          plain: `Refusing to send: your wallet changed the transaction while signing and the changed version ${!r.sim.ok ? `fails simulation (${classifySimulation(r.sim.err, r.sim.logsTail).plain})` : `breaks a safety check (${r.check.violations.join("; ")})`}.`,
        },
        { status: 409, headers: noStore },
      );
  }
  const signature = base58Encode(tx.signatures[0]);
  try {
    await conn.sendRawTransaction(tx.serialize(), { skipPreflight: false, preflightCommitment: "confirmed", maxRetries: 5 });
  } catch (e) {
    const m = (e as Error).message;
    if (/blockhash not found|block height exceeded/i.test(m))
      return NextResponse.json({ ok: false, signature, plain: "This transaction expired before it reached the network (its blockhash is too old). Nothing was spent: build and sign it again." }, { status: 409, headers: noStore });
    return NextResponse.json({ ok: false, signature, plain: `The network refused the transaction before it was sent: ${m.slice(0, 300)}` }, { status: 502, headers: noStore });
  }
  return NextResponse.json({ ok: true, signature, resimulated, sentAt: new Date().toISOString() }, { headers: noStore });
}

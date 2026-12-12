// POST /api/receipt {signature, message, expect, ticket, lastValidBlockHeight} — the stub's figures, from the confirmed
// transaction itself, with lib/receipt.ts (the same "received" definition as I2 and scripts/receipt.ts): what landed in
// the output token (wSOL wrap/unwrap reconstructed, ATA rent and the network fee separated), against the prediction the
// build ticket carries. While the transaction is not found: "pending" until its blockhash has expired at the FINALIZED
// height and both re-reads are empty, then "never-landed" (nothing was spent).
import { NextResponse } from "next/server";
import { WSOL_MINT } from "@/lib/mints";
import { rpcConnection } from "@/lib/pool-fee-rpc";
import { buildReceipt, expiryVerdict } from "@/lib/receipt";
import { verify } from "@/lib/tx-ticket";
import { noStore, parseExpect, parseTicket, readJson } from "@/lib/tx-server";

export const maxDuration = 30;

export async function POST(req: Request) {
  const body = await readJson(req);
  const signature = typeof body?.signature === "string" && /^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(body.signature) ? body.signature : null;
  const expect = parseExpect(body?.expect);
  const message = typeof body?.message === "string" ? body.message : null;
  const lvbh = Number(body?.lastValidBlockHeight);
  if (!signature || !expect || !message || !Number.isFinite(lvbh)) return NextResponse.json({ status: "error", plain: "signature, message, expectations and lastValidBlockHeight required" }, { status: 400 });
  // a ticket up to an hour past its window still names this app's prediction; the receipt only reads the chain
  if (!verify("build", message, expect, parseTicket(body?.ticket), Date.now(), 60 * 60 * 1000))
    return NextResponse.json({ status: "error", plain: "unknown transaction ticket" }, { status: 403 });

  const conn = rpcConnection();
  const opts = { commitment: "confirmed" as const, maxSupportedTransactionVersion: 0 };
  const tx = await conn.getTransaction(signature, opts);
  if (!tx) {
    const height = await conn.getBlockHeight("finalized");
    const statusAfter = height > lvbh ? (await conn.getSignatureStatuses([signature], { searchTransactionHistory: true })).value[0] : null;
    const txAfter = height > lvbh && !statusAfter ? await conn.getTransaction(signature, opts) : null;
    const v = expiryVerdict({ finalizedHeight: height, lastValidBlockHeight: lvbh, statusAfter, txAfter });
    if (v === "never-landed")
      return NextResponse.json({ status: "never-landed", plain: "Not on chain, and its blockhash has expired: it can never land. Nothing was spent.", finalizedHeight: height }, { headers: noStore });
    return NextResponse.json({ status: "pending", finalizedHeight: height, lastValidBlockHeight: lvbh }, { headers: noStore });
  }
  try {
    const r =
      expect.kind === "sell"
        ? buildReceipt(tx as never, {
            kind: "sell",
            outMint: expect.outputMint,
            outDecimals: expect.outDecimals,
            owner: expect.owner,
            predictedOut: expect.predictedOut,
            routeQuoteOut: expect.routeQuoteOut,
            routeMinOut: expect.minOut,
            outPriceUsd: expect.outPriceUsd,
            priceFetchedAt: expect.priceFetchedAt,
          })
        : buildReceipt(tx as never, { kind: "reclaim", outMint: WSOL_MINT, outDecimals: 9, owner: expect.owner, predictedOut: expect.lamports });
    return NextResponse.json({ status: r.fill ? "landed" : "failed", receipt: JSON.parse(JSON.stringify(r, (_k, v) => (typeof v === "bigint" ? v.toString() : v))) }, { headers: noStore });
  } catch (e) {
    return NextResponse.json({ status: "error", plain: (e as Error).message }, { status: 500, headers: noStore });
  }
}

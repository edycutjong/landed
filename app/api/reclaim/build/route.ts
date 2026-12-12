// POST /api/reclaim/build {owner} — the global Reclaim, built exactly as scripts/reclaim-cli.ts builds it: every token
// account re-read from RPC now (I1), only empty accounts this wallet may close, batches of ≤ 26 closes, each batch
// pre-simulated (a batch that fails is split until the account that refuses is named and left open). Returns unsigned
// bytes per batch; the browser asks /api/simulate for the batch it is about to sign (I3).
import { NextResponse } from "next/server";
import { RECLAIM_APP_MAX } from "@/lib/action-gate";
import { parseAddress } from "@/lib/address";
import { ipAllowed } from "@/lib/ip-limit";
import { rpcConnection } from "@/lib/pool-fee-rpc";
import { prepareReclaim } from "@/lib/sell-tx";
import { issue, type ReclaimExpectJson } from "@/lib/tx-ticket";
import { b64, messageB64, noStore, readJson } from "@/lib/tx-server";

export const maxDuration = 60;

/** Accounts per request (5 full batches): a wallet with hundreds of empties is reclaimed in rounds, largest deposits
 * first, so one request stays well inside the function time limit. */

export async function POST(req: Request) {
  const body = await readJson(req);
  const owner = parseAddress(body?.owner as string);
  if (!owner) return NextResponse.json({ ok: false, plain: "owner (a Solana address) required" }, { status: 400 });
  const gate = await ipAllowed(req, "rpc");
  if (!gate.ok) return NextResponse.json({ ok: false, plain: gate.plain }, { status: 429, headers: { "retry-after": String(gate.retryAfterS), ...noStore } });
  const t0 = Date.now();
  let r;
  try {
    r = await prepareReclaim(rpcConnection(), owner, { replaceBlockhash: false, max: RECLAIM_APP_MAX, concurrency: 6 });
  } catch (e) {
    return NextResponse.json({ ok: false, plain: `Could not read this wallet's token accounts: ${(e as Error).message}` }, { headers: noStore });
  }
  const byReason = r.plan.notClosable.reduce<Record<string, number>>((m, x) => ((m[x.reason] = (m[x.reason] ?? 0) + 1), m), {});
  const batches = r.batches.map((b) => {
    const lamports = b.i1.lamportsReturned;
    const expect: ReclaimExpectJson = { kind: "reclaim", owner, planned: b.accounts, feeLamports: b.sim.feeLamports.toString(), lamports };
    const msg = messageB64(b.tx);
    return { tx: b64(b.tx.serialize()), message: msg, accounts: b.accounts, bytes: b.bytes, lamports, feeLamports: b.sim.feeLamports.toString(), expect, ticket: issue("build", msg, expect) };
  });
  return NextResponse.json(
    {
      ok: true,
      readAt: r.plan.readAt,
      buildMs: Date.now() - t0,
      tokenAccounts: r.accountsRead,
      holding: r.plan.nonEmpty,
      closable: r.plan.closable.length,
      closableLamports: r.plan.lamports,
      chosen: r.chosen.length,
      chosenLamports: r.chosen.reduce((t, c) => t + c.lamports, 0),
      // what the built batches actually close (refused accounts excluded): the figure to show (a2a r03)
      batched: batches.reduce((t, b) => t + b.accounts.length, 0),
      batchedLamports: batches.reduce((t, b) => t + BigInt(b.lamports), BigInt(0)).toString(),
      remaining: r.plan.closable.length - r.chosen.length,
      leftAlone: r.plan.notClosable.map((x) => ({ account: x.account, mint: x.mint, lamports: x.lamports, reason: x.reason })),
      leftAloneByReason: byReason,
      refused: r.refused.map((x) => ({ account: x.account, error: JSON.stringify(x.error).slice(0, 200) })),
      blockhash: r.blockhash,
      lastValidBlockHeight: r.lastValidBlockHeight,
      batches,
    },
    { headers: noStore },
  );
}

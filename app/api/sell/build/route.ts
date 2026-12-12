// POST /api/sell/build {owner, mint, fraction, slippageBps} — one Sell, built exactly as scripts/sell-cli.ts builds it:
// the holding re-read from RPC, the token's pools and spot re-fetched from CoinGecko, the frozen model's prediction at
// the chosen size, ONE Jupiter route quote at that size, swap-instructions → lib/build-tx.ts (v0, no platform fee, the
// emptied input account closed in the same transaction on a 100% Sell when it fits). Nothing is simulated or signed
// here: the browser asks /api/simulate for exactly these bytes before the Sign button is enabled (I3).
import { NextResponse } from "next/server";
import { parseAddress } from "@/lib/address";
import { budgetErrorOf } from "@/lib/cg";
import { ipAllowed } from "@/lib/ip-limit";
import { isExitAsset } from "@/lib/mints";
import { rpcConnection } from "@/lib/pool-fee-rpc";
import { predictSell } from "@/lib/sell-appraisal";
import { buildSell } from "@/lib/sell-tx";
import { issue, type SellExpectJson } from "@/lib/tx-ticket";
import { SLIPPAGE_CHOICES, sellable } from "@/lib/action-gate";
import { b64, messageB64, noStore, readJson } from "@/lib/tx-server";

export const maxDuration = 60;

export async function POST(req: Request) {
  const body = await readJson(req);
  const owner = parseAddress(body?.owner as string);
  const mint = parseAddress(body?.mint as string);
  const fraction = Number(body?.fraction);
  const slippageBps = Number(body?.slippageBps);
  if (!owner || !mint || !(fraction > 0 && fraction <= 1) || !SLIPPAGE_CHOICES.includes(slippageBps as (typeof SLIPPAGE_CHOICES)[number]))
    return NextResponse.json({ ok: false, stage: "input", plain: `owner, mint, fraction in (0, 1] and slippageBps in ${SLIPPAGE_CHOICES.join("/")} required` }, { status: 400 });
  if (isExitAsset(mint)) return NextResponse.json({ ok: false, stage: "input", plain: "SOL, USDC and USDT are already landed; there is nothing to sell them into." }, { status: 400 });

  const gate = await ipAllowed(req, "cg");
  if (!gate.ok) return NextResponse.json({ ok: false, stage: "input", plain: gate.plain }, { status: 429, headers: { "retry-after": String(gate.retryAfterS), ...noStore } });

  const conn = rpcConnection();
  const t0 = Date.now();
  let pred;
  try {
    pred = await predictSell(conn, { owner, mint, fraction, slippageBps });
  } catch (e) {
    const m = (e as Error).message;
    const budget = budgetErrorOf(e);
    if (budget) return NextResponse.json({ ok: false, stage: "predict", plain: budget.message }, { status: 429, headers: noStore });
    return NextResponse.json({ ok: false, stage: "predict", plain: /holds no/.test(m) ? "This wallet no longer holds this token." : `Could not price this sale: ${m}` }, { status: 200, headers: noStore });
  }
  const a = pred.appraisal;
  const summary = {
    symbol: pred.symbol,
    mint,
    owner,
    fraction,
    amountInRaw: pred.amountInRaw,
    decimals: pred.holding.decimals,
    amountInUi: Number(pred.amountInRaw) / 10 ** pred.holding.decimals,
    outputLabel: a.outputLabel ?? null,
    outputMint: a.outputMint ?? null,
    outDecimals: pred.outDecimals,
    modelOutRaw: pred.predictedOutRaw,
    modelOutUi: pred.predictedOutUi,
    routeOutRaw: pred.route?.outRaw ?? null,
    minOutRaw: pred.route?.minOutRaw ?? null,
    routeLabels: pred.route?.labels ?? [],
    usesModelPool: pred.route?.usesModelPool ?? null,
    modelVsRoutePct: pred.route?.modelVsRoutePct ?? null,
    routeFetchedAt: pred.route?.fetchedAt ?? null,
    slippageBps,
    claimUsd: a.claimUsd,
    netUsd: a.netUsd,
    haircut: a.haircut,
    bucket: a.bucket,
    stuckReason: a.stuckReason ?? null,
    excludedReason: a.excludedReason ?? null,
    pool: pred.pool ? { address: pred.pool.address, dex: pred.pool.dex, dexClass: pred.pool.dexClass, reserveUsd: pred.pool.reserveUsd } : null,
    priceUsd: pred.coingecko.priceUsd,
    outPriceUsd: pred.coingecko.outPriceUsd,
    coingeckoFetchedAt: pred.coingecko.fetchedAt,
  };
  if (a.outputMint && !sellable(a))
    return NextResponse.json(
      { ok: false, stage: "input", plain: a.bucket === "stuck" ? `The slip marks this token Stuck (${a.stuckReason ?? "no route"}); there is nothing to sign.` : "CoinGecko has no price for this token, so the app cannot say what the sale is worth.", sell: summary },
      { headers: noStore },
    );
  if (!pred.quote || !a.outputMint)
    return NextResponse.json(
      {
        ok: false,
        stage: "route",
        plain: !a.outputMint
          ? "No pool into SOL, USDC or USDT was found for this token, so there is nothing to sell it into here."
          : pred.routeStatus === "unavailable"
            ? `Jupiter could not be reached just now (${pred.routeError ?? "no answer"}). That says nothing about this token: try again in a minute.`
            : `Jupiter found no route for this amount right now${pred.routeError ? ` (${pred.routeError})` : ""}.`,
        sell: summary,
      },
      { headers: noStore },
    );

  let b;
  try {
    b = await buildSell(conn, pred, { fraction });
  } catch (e) {
    return NextResponse.json({ ok: false, stage: "build", plain: `Could not build the transaction: ${(e as Error).message}`, sell: summary }, { headers: noStore });
  }
  const expect: SellExpectJson = {
    kind: "sell",
    owner,
    inputMint: mint,
    maxDebit: b.expect.maxDebit.toString(),
    outputMint: b.expect.outputMint,
    minOut: b.expect.minOut.toString(),
    feeLamports: b.expect.feeLamports.toString(),
    closesInput: b.expect.closesInput ?? null,
    outDecimals: pred.outDecimals ?? 0,
    predictedOut: pred.predictedOutRaw,
    routeQuoteOut: pred.quote.outAmount,
    outPriceUsd: pred.coingecko.outPriceUsd,
    priceFetchedAt: pred.coingecko.fetchedAt,
  };
  const msg = messageB64(b.built.tx);
  return NextResponse.json(
    {
      ok: true,
      tx: b64(b.built.tx.serialize()),
      message: msg,
      blockhash: b.built.blockhash,
      lastValidBlockHeight: b.built.lastValidBlockHeight,
      builtAt: new Date().toISOString(),
      buildMs: Date.now() - t0,
      bytes: b.built.bytes,
      closesInput: b.built.closesInput,
      closeSkipped: b.built.closeSkipped ?? null,
      wrapAndUnwrapSol: b.wrapAndUnwrapSol,
      expect,
      ticket: issue("build", msg, expect),
      sell: summary,
    },
    { headers: noStore },
  );
}

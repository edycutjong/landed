// receipt — read a confirmed transaction and write what actually landed, with the same "received" definition the I2
// check and the Sell sheet use (lib/received.ts): the signer's output-token delta, a same-transaction wSOL
// wrap/unwrap reconstructed, ATA rent and the network fee beside it, never inside it.
//
//   npx tsx scripts/receipt.ts <signature> --prediction receipts/<file>.plan.json     (a sell-cli prediction)
//   npx tsx scripts/receipt.ts <signature> --out-mint <mint>                                (any swap; no prediction)
//   npx tsx scripts/receipt.ts <signature> --kind reclaim                                    (a Reclaim batch)
//   options: --owner <wallet> (default: the fee payer) · --out <dir> (default receipts/) · --print (write nothing)
import "./env";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { rpcConnection } from "../lib/pool-fee-rpc";
import { buildReceipt, expiryVerdict } from "../lib/receipt";
import { OUT_DECIMALS } from "../lib/sell-appraisal";
import { getTokensMulti } from "../lib/cg";
import { repoRoot } from "../lib/keyfile";
import { WSOL_MINT } from "../lib/mints";
import { parseArgs, rejectUnknown, writeOut, fail, bigintJson } from "./cli-util";

async function main() {
  const args = parseArgs(process.argv.slice(2), ["prediction", "out-mint", "owner", "kind", "out"]);
  rejectUnknown(args, ["prediction", "out-mint", "owner", "kind", "out", "print"]);
  const sig = args.positional[0];
  if (!sig) fail("usage: receipt.ts <signature> [--prediction <file> | --out-mint <mint> | --kind reclaim]");
  const kind = (args.values.get("kind") ?? "sell") as "sell" | "reclaim";
  if (kind !== "sell" && kind !== "reclaim") fail("--kind is sell or reclaim");
  const root = repoRoot();

  let pred: any = null;
  const pf = args.values.get("prediction");
  if (pf && kind === "reclaim") fail("--prediction is for a Sell; a Reclaim receipt is written by reclaim-cli, or with --kind reclaim alone");
  if (pf) pred = JSON.parse(readFileSync(resolve(pf), "utf8"));
  // the plan's own broadcast signature, when it has one, is the only signature its receipt may describe
  if (pred?.sent?.signature && pred.sent.signature !== sig) fail(`${pf} was broadcast as ${pred.sent.signature}, not ${sig}; use that signature`);
  const existingFile = pf ? resolve(pf).replace(/\.plan\.json$/, ".receipt.json") : null;
  const existing = existingFile && existsSync(existingFile) ? JSON.parse(readFileSync(existingFile, "utf8")) : null;
  const outMint: string = kind === "reclaim" ? WSOL_MINT : pred?.prediction?.appraisal?.outputMint ?? args.values.get("out-mint") ?? "";
  if (!outMint) fail("need --prediction or --out-mint to know which token landed");
  const outDecimals = OUT_DECIMALS[outMint];
  if (outDecimals === undefined) fail(`output ${outMint} is not an exit asset (SOL, USDC, USDT)`);

  const conn = rpcConnection();
  const tx = await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
  if (!tx) {
    // Not on chain. If its blockhash has expired it can never land: write a "never landed" receipt (not a fill), which
    // is what unblocks the K3 guard after a broadcast that did not make it. Otherwise it may still land: wait.
    const lvbh: number | undefined = pred?.build?.lastValidBlockHeight;
    if (lvbh === undefined) fail(`transaction ${sig} not found and no blockhash expiry is known (no --prediction plan); check https://solscan.io/tx/${sig}`);
    // finalized height first; only then re-read status and transaction (a late landing cannot slip between the reads)
    const height = await conn.getBlockHeight("finalized");
    const statusAfter = height > lvbh ? (await conn.getSignatureStatuses([sig], { searchTransactionHistory: true })).value[0] : null;
    const txAfter = height > lvbh && !statusAfter ? await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }) : null;
    const verdict = expiryVerdict({ finalizedHeight: height, lastValidBlockHeight: lvbh, statusAfter, txAfter });
    if (verdict === "found") fail(`transaction ${sig} is on chain now (status ${JSON.stringify((statusAfter as { confirmationStatus?: string } | null)?.confirmationStatus ?? "found")}); run this command again to write its receipt`);
    if (verdict === "retry") fail(`transaction ${sig} not found yet; it can still land until block height ${lvbh} (finalized now ${height}). Retry in a minute`);
    if (existing?.fill === true) fail(`${existingFile} already records a landed fill; not overwriting it with "never landed" (RPC lag?)`);
    const never = { signature: sig, kind, fill: false, neverLanded: true, err: `not found; blockhash expired (block height ${height} > last valid ${lvbh})`, checkedAt: new Date().toISOString(), prediction: pf ?? null };
    const file = pf ? resolve(pf).replace(/\.plan\.json$/, ".receipt.json") : join(args.values.get("out") ?? join(root, "receipts"), `${kind}-${sig.slice(0, 8)}.receipt.json`);
    writeOut(file, never);
    console.log(`${kind} ${sig}\n  NEVER LANDED: not on chain and its blockhash expired. Not a fill, not a K3 result; nothing was spent.\n  wrote ${file.slice(root.length + 1)} — commit it: git add receipts && git commit -m "never landed ${sig.slice(0, 8)}" && git push`);
    return;
  }
  // CoinGecko's price of the output token now, shown beside the token amounts (the comparison itself is in token units)
  let price: number | null = null;
  const priceAt = new Date().toISOString();
  try {
    const t = await getTokensMulti([outMint]);
    const p = Number(t.data[0]?.attributes.price_usd);
    price = p > 0 ? p : null;
  } catch {
    price = null;
  }
  if (existing?.fill === true && (tx.meta?.err ?? null) !== null) fail(`${existingFile} already records a landed fill; not overwriting it with a failed one (RPC lag?)`);
  const r = buildReceipt(tx as never, {
    kind,
    outMint,
    outDecimals,
    owner: args.values.get("owner") ?? pred?.prediction?.owner,
    predictedOut: pred?.prediction?.predictedOutRaw ?? null,
    routeQuoteOut: pred?.prediction?.route?.outRaw ?? null,
    routeMinOut: pred?.prediction?.route?.minOutRaw ?? null,
    gateK3: pred?.label === "k3",
    outPriceUsd: price,
    priceFetchedAt: price !== null ? priceAt : null,
  });
  const out = { ...r, prediction: pf ?? null, pricedBy: "CoinGecko tokens/multi price_usd of the output token at receipt time" };
  if (args.flags.has("print")) {
    process.stdout.write(bigintJson(out));
    return;
  }
  const dir = args.values.get("out") ?? join(root, "receipts");
  const file = pf ? resolve(pf).replace(/\.plan\.json$/, ".receipt.json") : join(dir, `${kind}-${sig.slice(0, 8)}.receipt.json`);
  writeOut(file, out);
  if (!r.fill) {
    console.log(`${kind} ${sig}\n  NOT A FILL: the transaction failed on chain (${JSON.stringify(r.err)}); only the network fee (${r.networkFeeLamports} lamports) was spent. Not a K3 result.\n  wrote ${file.slice(root.length + 1)} — commit it: git add receipts && git commit -m "failed tx ${sig.slice(0, 8)}" && git push`);
    return;
  }
  console.log(
    `${kind} ${sig}\n  landed ${r.landedOutUi} (${r.landedOut} raw ${outMint === WSOL_MINT ? "lamports" : ""}) · fee ${r.networkFeeLamports} lamports · net ATA rent ${r.ataRentLamports}` +
      (r.deltaPct !== null ? `\n  predicted ${r.predictedOut} · Δ ${r.deltaPct}%${r.k3 ? ` · K3 ${r.k3.pass ? "PASS" : "FAIL"} (|Δ| ≤ ${r.k3.tolerancePct}%)` : ""}` : "") +
      `\n  wrote ${file.slice(root.length + 1)} — commit it: git add receipts && git commit -m "${kind} receipt ${sig.slice(0, 8)}" && git push`,
  );
}

main().catch((e) => fail(e instanceof Error ? e.message : String(e)));

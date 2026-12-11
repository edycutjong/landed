// receipt — read a confirmed transaction and write what actually landed, with the same "received" definition the I2
// check and the Sell sheet use (lib/received.ts): the signer's output-token delta, a same-transaction wSOL
// wrap/unwrap reconstructed, ATA rent and the network fee beside it, never inside it.
//
//   npx tsx scripts/receipt.ts <signature> --prediction receipts/<file>.prediction.json     (a sell-cli prediction)
//   npx tsx scripts/receipt.ts <signature> --out-mint <mint>                                (any swap; no prediction)
//   npx tsx scripts/receipt.ts <signature> --kind reclaim                                    (a Reclaim batch)
//   options: --owner <wallet> (default: the fee payer) · --out <dir> (default receipts/) · --print (write nothing)
import "./env";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { rpcConnection } from "../lib/pool-fee-rpc";
import { buildReceipt } from "../lib/receipt";
import { OUT_DECIMALS } from "../lib/sell-prediction";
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
  if (pf) pred = JSON.parse(readFileSync(resolve(pf), "utf8"));
  const outMint: string = kind === "reclaim" ? WSOL_MINT : pred?.prediction?.appraisal?.outputMint ?? args.values.get("out-mint") ?? "";
  if (!outMint) fail("need --prediction or --out-mint to know which token landed");
  const outDecimals = OUT_DECIMALS[outMint];
  if (outDecimals === undefined) fail(`output ${outMint} is not an exit asset (SOL, USDC, USDT)`);

  const conn = rpcConnection();
  const tx = await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
  if (!tx) fail(`transaction ${sig} not found (not confirmed yet, or pruned by this RPC)`);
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
  const file = pf ? resolve(pf).replace(/\.prediction\.json$/, ".receipt.json") : join(dir, `${kind}-${sig.slice(0, 8)}.receipt.json`);
  writeOut(file, out);
  console.log(
    `${kind} ${sig}\n  landed ${r.landedOutUi} (${r.landedOut} raw ${outMint === WSOL_MINT ? "lamports" : ""}) · fee ${r.networkFeeLamports} lamports · net ATA rent ${r.ataRentLamports}` +
      (r.deltaPct !== null ? `\n  predicted ${r.predictedOut} · Δ ${r.deltaPct}%${r.k3 ? ` · K3 ${r.k3.pass ? "PASS" : "FAIL"} (|Δ| ≤ ${r.k3.tolerancePct}%)` : ""}` : "") +
      `\n  wrote ${file.slice(root.length + 1)}`,
  );
}

main().catch((e) => fail(e instanceof Error ? e.message : String(e)));

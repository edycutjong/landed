// Live appraisal of one wallet with the B1 model: scan (CoinGecko + on-chain fees) → appraise → slip sums.
// No route checks yet (B3) and pre-K1b class verdicts — the output says so. Writes bench/b1-appraise-<date>-<addr6>.json.
//   npx tsx scripts/appraise.ts <address> [fraction]
import "./env";
import { writeFileSync } from "node:fs";
import { deepenScan, scanWallet } from "../lib/scan";
import { appraise, networkFeeUsd } from "../lib/exit-model";
import { PRE_K1B_VERDICTS } from "../lib/dex-class";
import { summarize } from "../lib/slip";
import { NATIVE_SOL, WSOL_MINT } from "../lib/mints";

async function main() {
  const address = process.argv[2];
  const fraction = Number(process.argv[3] ?? 1);
  if (!address) throw new Error("usage: tsx scripts/appraise.ts <address> [fraction]");
  const t0 = performance.now();
  const painted = await scanWallet(address, { fresh: true });
  const paintMs = Math.round(performance.now() - t0);
  const scan = await deepenScan(painted); // step 2 (after the paint in the app)
  const ms = Math.round(performance.now() - t0);
  const solPrice =
    scan.positions.find((p) => p.mint === NATIVE_SOL || p.mint === WSOL_MINT)?.priceUsd ??
    scan.positions.flatMap((p) => p.pools).find((p) => p.quoteMint === WSOL_MINT)?.quotePriceUsd ??
    null;
  if (solPrice === null) throw new Error("no CoinGecko SOL price in this scan");
  const fee = networkFeeUsd(solPrice);
  const apps = scan.positions.map((p) => appraise(p, { fraction, verdicts: PRE_K1B_VERDICTS, networkFeeUsd: fee }));
  const s = summarize(apps, { beyondCap: scan.beyondCap, notScanned: scan.notScanned, empties: [] });
  const s0 = summarize(
    painted.positions.map((p) => appraise(p, { fraction, verdicts: PRE_K1B_VERDICTS, networkFeeUsd: fee })),
    { beyondCap: painted.beyondCap, notScanned: painted.notScanned, empties: [] },
  );
  const usd = (x: number) => "$" + x.toFixed(2);
  console.log(`wallet ${address}  scanned ${scan.positions.length} positions: paint ${paintMs} ms (${painted.meter.calls} CoinGecko calls), step 2 done at ${ms} ms (${scan.meter.calls} calls total), fees on-chain ${scan.feesOnchain}, deepened ${scan.deepened}, cache ${scan.cacheBackend}`);
  console.log(`  at paint: claim ${usd(s0.claimTotalUsd)} -> lands ${usd(s0.landsTotalUsd)}; other-quote ${s0.excluded["other-quote"].n} / ${usd(s0.excluded["other-quote"].claimUsd)}`);
  console.log(`COINGECKO PRICES IT AT ${usd(s.claimTotalUsd)}  →  ABOUT THIS WOULD LAND ${usd(s.landsTotalUsd)}  (gap ${usd(s.gapUsd)}, haircut ${((s.haircut ?? 0) * 100).toFixed(1)}%)`);
  console.log(`  gap = price basis ${usd(s.gapSplit.basisUsd)} + selling this much ${usd(s.gapSplit.sizeUsd)}; already landed ${usd(s.landedAlready.usd)} in ${s.landedAlready.n}`);
  console.log(`  sellable ${s.buckets.sellable.n} · thin ${s.buckets.thin.n} · stuck ${s.buckets.stuck.n} · dust ${s.dust.n} (${usd(s.dust.claimUsd)} → ${usd(s.dust.netUsd)})`);
  console.log(`  not in the number: ${JSON.stringify(Object.fromEntries(Object.entries(s.excluded).filter(([, l]) => l.n).map(([k, l]) => [k, `${l.n} / ${usd(l.claimUsd)}`])))}; beyond cap ${s.beyondCap}`);
  console.log(`  route-checked ${s.routeChecked.n} of ${s.routeChecked.of} (route checks arrive in B3; class verdicts are pre-K1b)`);
  const top = apps.filter((a) => a.eligible && !a.exitAsset).sort((a, b) => b.claimUsd - a.claimUsd).slice(0, 5);
  for (const a of top) {
    const p = scan.positions.find((x) => x.mint === a.positionMint)!;
    console.log(`   ${p.symbol.padEnd(10)} claim ${usd(a.claimUsd).padStart(10)} lands ${usd(a.netUsd).padStart(10)} h ${((a.haircut ?? 0) * 100).toFixed(1).padStart(5)}%  ${a.pool?.dex}/${a.dexClass} fee ${a.pool?.feePct}% (${a.pool?.feeSource})`);
  }
  const date = new Date().toISOString().slice(0, 10);
  const out = `bench/b1-appraise-${date}-${address.slice(0, 6)}.json`;
  writeFileSync(
    out,
    JSON.stringify(
      {
        wallet: address,
        fetchedAt: scan.fetchedAt,
        fraction,
        verdicts: "pre-K1b defaults (lib/dex-class.ts PRE_K1B_VERDICTS)",
        routeChecks: "none (B3)",
        solPriceUsd: solPrice,
        paintMs,
        scanMs: ms,
        feesOnchain: scan.feesOnchain,
        deepened: scan.deepened,
        deepenSkipped: scan.deepenSkipped,
        atPaint: { claimTotalUsd: s0.claimTotalUsd, landsTotalUsd: s0.landsTotalUsd, otherQuote: s0.excluded["other-quote"] },
        coingeckoCalls: scan.meter.calls,
        meter: scan.meter.entries,
        summary: s,
        positions: apps.map((a) => ({ mint: a.positionMint, claimUsd: a.claimUsd, netUsd: a.netUsd, haircut: a.haircut, bucket: a.bucket, excluded: a.excludedReason ?? null, pool: a.pool?.address ?? null, dex: a.pool?.dex ?? null, dexClass: a.dexClass, feePct: a.pool?.feePct ?? null, feeSource: a.pool?.feeSource ?? null, anchorRatio: a.anchorRatio, outputLabel: a.outputLabel })),
      },
      null,
      1,
    ) + "\n",
  );
  console.log("wrote " + out);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});

// Measurement for the spot-anchoring question (P1b QA M3): on the stamped positions of one wallet, compare the
// spot-anchored model and a raw-reserve constant-product model with a live Jupiter quote at full size into the same
// exit asset. Pre-K1b evidence only (one wallet, few rows) — K1b (B2) is the pre-registered test.
//   npx tsx scripts/anchor-check.ts <address> [maxPositions]
import "./env";
import { writeFileSync } from "node:fs";
import { scanWallet } from "../lib/scan";
import { appraise, networkFeeUsd, orient, outTokens } from "../lib/exit-model";
import { PRE_K1B_VERDICTS } from "../lib/dex-class";
import { NATIVE_SOL } from "../lib/mints";

const JUP = process.env.JUPITER_BASE_URL ?? "https://lite-api.jup.ag/swap/v1";

async function main() {
  const address = process.argv[2];
  const max = Number(process.argv[3] ?? 10);
  const scan = await scanWallet(address, { fresh: true });
  const sol = scan.positions.find((p) => p.mint === NATIVE_SOL)?.priceUsd ?? 0;
  const rows = [];
  const stamped = scan.positions
    .map((p) => ({ p, a: appraise(p, { fraction: 1, verdicts: PRE_K1B_VERDICTS, networkFeeUsd: networkFeeUsd(sol) }) }))
    .filter(({ a }) => a.eligible && !a.exitAsset)
    .sort((x, y) => y.a.claimUsd - x.a.claimUsd)
    .slice(0, max);
  for (const { p, a } of stamped) {
    const o = orient(a.pool!, p.mint);
    if (!o.ok) continue;
    const xRaw = a.pool!.baseMint === p.mint ? a.pool!.baseReserve! : a.pool!.quoteReserve!;
    const spotOut = outTokens(p.balance, o.side);
    const rawOut = outTokens(p.balance, { y: o.side.y, xVirt: xRaw, f: o.side.f });
    await new Promise((r) => setTimeout(r, 400));
    const res = await fetch(`${JUP}/quote?inputMint=${p.mint}&outputMint=${a.outputMint}&amount=${p.balanceRaw}&slippageBps=300`);
    const q = (await res.json().catch(() => ({}))) as any;
    const dec = a.outputLabel === "SOL" ? 9 : 6;
    const routeOut = q.outAmount ? Number(q.outAmount) / 10 ** dec : null;
    const pools = (q.routePlan ?? []).map((h: any) => h.swapInfo?.ammKey);
    rows.push({
      symbol: p.symbol,
      mint: p.mint,
      dex: a.pool!.dex,
      dexClass: a.dexClass,
      pool: a.pool!.address,
      feePct: a.pool!.feePct,
      claimUsd: +a.claimUsd.toFixed(2),
      anchorRatio: +(o.side.xVirt / xRaw).toFixed(4),
      spotModelOut: spotOut,
      rawReserveOut: rawOut,
      routeOut,
      routeStatus: res.status,
      routeError: q.error ?? q.errorCode ?? null,
      routeUsedModelPool: pools.includes(a.pool!.address),
      routeHops: pools.length,
      eSpot: routeOut ? spotOut / routeOut - 1 : null,
      eRaw: routeOut ? rawOut / routeOut - 1 : null,
    });
  }
  const date = new Date().toISOString().slice(0, 10);
  const file = `bench/b1-anchor-check-${date}-${address.slice(0, 6)}.json`;
  writeFileSync(file, JSON.stringify({ wallet: address, fetchedAt: scan.fetchedAt, note: "pre-K1b evidence, full-size quotes, e = model/route − 1", rows }, null, 1) + "\n");
  for (const r of rows) console.log(`${r.symbol.padEnd(10)} ${r.dex}/${r.dexClass} x′/x ${r.anchorRatio}  eSpot ${r.eSpot === null ? "—" : (r.eSpot * 100).toFixed(1) + "%"}  eRaw ${r.eRaw === null ? "—" : (r.eRaw * 100).toFixed(1) + "%"}  modelPool ${r.routeUsedModelPool} hops ${r.routeHops} ${r.routeError ?? ""}`);
  console.log("wrote " + file);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});

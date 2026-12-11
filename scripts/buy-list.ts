// The human's buy list for landed-demo (P1c → K3 + the material-haircut fill). Candidates come from bench rows
// (mints whose model agreed with a live route within 10% at full size, in a K1b-valid class). For each, the model is
// run on a HYPOTHETICAL holding worth `usd` at CoinGecko's price (fresh tokens/multi + pools/multi + on-chain fees,
// the product's own normalize + appraise, frozen verdicts), and two Jupiter quotes check the buy (SOL → token) and the
// sell back (token → exit asset) both route. Nothing is bought or signed here.
//   npx tsx scripts/buy-list.ts [usd=3] [rowsFile...]
import "./env";
import { readFileSync, writeFileSync } from "node:fs";
import { getPoolsMulti, getTokensMulti, type BalanceRow } from "../lib/cg";
import { buildPositions } from "../lib/normalize";
import { appraise, networkFeeUsd } from "../lib/exit-model";
import { readOnchainFees, rpcConnection } from "../lib/pool-fee-rpc";
import { WSOL_MINT } from "../lib/mints";
import type { ClassVerdicts } from "../lib/types";

const JUP = process.env.JUPITER_BASE_URL ?? "https://lite-api.jup.ag/swap/v1";
const strip = (id: string) => id.replace(/^solana_/, "");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function q(input: string, output: string, amount: bigint) {
  await sleep(200);
  const r = await fetch(`${JUP}/quote?inputMint=${input}&outputMint=${output}&amount=${amount}&slippageBps=300`);
  const b: any = await r.json().catch(() => ({}));
  return r.status === 200 && b.outAmount ? { out: BigInt(b.outAmount), pools: (b.routePlan ?? []).map((h: any) => h.swapInfo?.ammKey), impact: Number(b.priceImpactPct ?? 0) } : null;
}

async function main() {
  const usd = Number(process.argv[2] ?? 3);
  const files = process.argv.slice(3);
  const frozen = JSON.parse(readFileSync("lib/frozen-config.json", "utf8"));
  const verdicts: ClassVerdicts = frozen.verdicts;
  const rows = files.flatMap((f) => readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)));
  const seen = new Set<string>();
  const mints = rows
    .filter((r) => r.size === 1 && r.routeStatus === "ok" && r.e !== null && Math.abs(r.e) <= 0.1 && verdicts[r.dexClass as keyof ClassVerdicts] === "valid" && r.stale !== true)
    .map((r) => r.mint as string)
    .filter((m) => (seen.has(m) ? false : (seen.add(m), true)));
  console.log(`candidates from bench rows: ${mints.length}`);
  const tokens = await getTokensMulti(mints);
  const poolIds = [...new Set(tokens.included.filter((r) => r.type === "pool").map((r) => strip(r.id)))];
  const pools = await getPoolsMulti(poolIds);
  const f = await readOnchainFees(rpcConnection(), pools.data.map((p) => p.attributes.address as string));
  const owners = new Map(f.accounts.map((a) => [a.address, a.owner]));
  const solPrice = Number(pools.data.find((p) => strip(p.relationships?.quote_token?.data?.id ?? "") === WSOL_MINT)?.attributes.quote_token_price_usd ?? 0);
  const fee = networkFeeUsd(solPrice);
  const balances = tokens.data
    .map((t): BalanceRow | null => {
      const a = t.attributes as any;
      const price = Number(a.price_usd);
      if (!(price > 0)) return null;
      const dec = Number(a.decimals);
      const ui = usd / price;
      const raw = BigInt(Math.floor(ui * 10 ** dec));
      return {
        address: a.address,
        balance: String(Number(raw) / 10 ** dec),
        balance_raw: raw.toString(),
        coingecko_coin_id: a.coingecko_coin_id ?? null,
        decimals: dec,
        name: a.name,
        network: "solana",
        price_usd: a.price_usd,
        symbol: a.symbol,
        token_type: "non_native",
        total_reserve_in_usd: a.total_reserve_in_usd ?? null,
        value_usd: String((Number(raw) / 10 ** dec) * price),
      };
    })
    .filter((x): x is BalanceRow => !!x);
  const built = buildPositions({ balances, tokens, pools, fees: f.fees, owners, scanCap: 1000 });
  const out = [];
  for (const p of built.positions) {
    const a = appraise(p, { fraction: 1, verdicts, networkFeeUsd: fee });
    if (!a.eligible || a.exitAsset || a.classVerdict !== "valid" || a.haircut === null || !a.outputMint) continue;
    const lamports = BigInt(Math.round((usd / solPrice) * 1e9));
    const buy = await q(WSOL_MINT, p.mint, lamports);
    const sell = await q(p.mint, a.outputMint, BigInt(p.balanceRaw));
    out.push({
      symbol: p.symbol,
      mint: p.mint,
      class: a.dexClass,
      dex: a.pool!.dex,
      pool: a.pool!.address,
      poolReserveUsd: a.pool!.reserveUsd,
      feePct: a.pool!.feePct,
      exit: a.outputLabel,
      claimUsd: +a.claimUsd.toFixed(2),
      modelUsd: +a.usd.toFixed(4),
      haircut: +(a.haircut * 100).toFixed(2),
      bucket: a.bucket,
      lastTradeAt: p.lastTradeAt ? new Date(p.lastTradeAt * 1000).toISOString() : null,
      buyRoutes: !!buy,
      sellRoutes: !!sell,
      sellRouteOut: sell ? Number(sell.out) / 10 ** (a.outputLabel === "SOL" ? 9 : 6) : null,
      sellModelOut: a.outAmountFull,
      sellE: sell && a.outAmountFull ? +((a.outAmountFull / (Number(sell.out) / 10 ** (a.outputLabel === "SOL" ? 9 : 6)) - 1) * 100).toFixed(2) : null,
      sellUsesModelPool: sell ? sell.pools.includes(a.pool!.address) : null,
    });
  }
  const date = new Date().toISOString().slice(0, 10);
  const file = `bench/buy-list-candidates-${date}.json`;
  writeFileSync(file, JSON.stringify({ date, generatedAt: new Date().toISOString(), usd, solPrice, note: "hypothetical holding of ~$" + usd + " per token; model = frozen config; quotes = Jupiter lite; nothing bought", rows: out }, null, 1) + "\n");
  for (const r of out.sort((x, y) => y.haircut - x.haircut)) console.log(`${r.symbol.padEnd(10)} ${r.class}/${r.dex} h ${r.haircut}% ${r.bucket} buy ${r.buyRoutes} sell ${r.sellRoutes} e ${r.sellE}% last ${r.lastTradeAt?.slice(0, 10)}`);
  console.log("wrote " + file);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});

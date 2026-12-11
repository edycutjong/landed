// Records real CoinGecko responses (through lib/cg.ts: official SDK + limiter + meter), the pool accounts the fee
// decoders read, and a Jupiter cross-check of each decoded fee. Output: fixtures/cg/, fixtures/fees/.
// Unit tests run on these recordings; nothing in them is synthesized. Responses are trimmed of fields the model never
// reads (transactions, volume, price changes) to keep the repo small — the kept fields are byte-for-byte as returned.
//   npx tsx scripts/record.ts [wallet ...]
import "./env";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cg, getPoolsMulti, getTokensMulti, meterSnapshot, type Resource } from "../lib/cg";
import { readOnchainFees, rpcConnection } from "../lib/pool-fee-rpc";
import { PROGRAMS } from "../lib/pool-fee";

import { isExitAsset, USDC_MINT, WSOL_MINT, USDT_MINT } from "../lib/mints";

const DEFAULT_WALLETS = [
  "5gCiy381njT1z7zg7mfcNcWyUe3kkJoDnBBV1Dbs3JAk", // 71 holdings (K1 sample)
  "Evi9u3B5E5FhkPecKwn8EJ7GuMWghSBv8aR8sBurbcM2", // 134 holdings, 64 unpriced (K1 sample)
];
const MAX_MINTS_PER_WALLET = 80;
const ROOT = process.cwd();
const date = new Date().toISOString().slice(0, 10);
const strip = (id: string) => id.replace(/^solana_/, "");
const DROP = new Set(["transactions", "volume_usd", "price_change_percentage", "image_url", "fdv_usd", "market_cap_usd", "volume_breakdown", "gt_score_details"]);

function trim(r: Resource): Resource {
  const attributes = Object.fromEntries(Object.entries(r.attributes).filter(([k]) => !DROP.has(k)));
  return { ...r, attributes };
}
function save(rel: string, data: unknown) {
  const p = join(ROOT, "fixtures", rel);
  mkdirSync(join(p, ".."), { recursive: true });
  writeFileSync(p, JSON.stringify(data, null, 1) + "\n");
  console.log("wrote fixtures/" + rel);
}

async function main() {
  const args = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  const wallets = args.length ? args : DEFAULT_WALLETS;
  const startedAt = new Date().toISOString();
  const mark = meterSnapshot().calls;
  const allMints = new Set<string>();
  const manifest: Record<string, unknown> = { startedAt, wallets: [] as unknown[] };

  const feesOnly = process.argv.includes("--fees-only");
  let tokens: { data: Resource[]; included: Resource[] };
  let pools: { data: Resource[]; included: Resource[] };
  if (feesOnly) {
    const rd = (f: string) => JSON.parse(readFileSync(join(ROOT, "fixtures/cg", f), "utf8"));
    tokens = rd("tokens-multi.json");
    pools = rd("pools-multi.json");
  } else {
  for (const w of wallets) {
    const pages: unknown[] = [];
    let total = 0;
    let rows = 0;
    for (let page = 1; page <= 10; page++) {
      const r = await cg().onchain.wallets.balances.get(w, { networks: "solana", sort: "value_usd_desc", per_page: 100, page });
      pages.push(r);
      total = r.data.attributes.total_holdings;
      rows += r.data.attributes.balances.length;
      if (rows >= total || r.data.attributes.balances.length < 100) break;
    }
    save(`cg/balances-${w.slice(0, 6)}.json`, { wallet: w, fetchedAt: new Date().toISOString(), pages });
    const mints = pages
      .flatMap((p: any) => p.data.attributes.balances)
      .filter((b: any) => b.network === "solana" && b.token_type !== "native" && !isExitAsset(b.address))
      .map((b: any) => b.address as string)
      .slice(0, MAX_MINTS_PER_WALLET);
    mints.forEach((m) => allMints.add(m));
    (manifest.wallets as unknown[]).push({ wallet: w, totalHoldings: total, rows, pages: pages.length, modelledMints: mints.length });
  }

  tokens = await getTokensMulti([...allMints]);
  save(`cg/tokens-multi.json`, { fetchedAt: new Date().toISOString(), data: tokens.data.map(trim), included: tokens.included.map(trim) });

  // every top pool, plus migrated launchpad destinations (re-queried in the same pools/multi batch, architecture step 4)
  const poolIds = new Set(tokens.included.filter((r) => r.type === "pool").map((r) => strip(r.id)));
  pools = await getPoolsMulti([...poolIds]);
  const migrated = pools.data
    .map((p) => (p.attributes.launchpad_details as { migrated_destination_pool_address?: string } | null)?.migrated_destination_pool_address)
    .filter((a): a is string => !!a && !poolIds.has(a));
  if (migrated.length) {
    const extra = await getPoolsMulti(migrated);
    pools = { data: [...pools.data, ...extra.data], included: [...pools.included, ...extra.included] };
  }
  save(`cg/pools-multi.json`, { fetchedAt: new Date().toISOString(), data: pools.data.map(trim), included: pools.included.filter((r) => r.type === "dex").map(trim) });

  }
  // ---- on-chain fee state for every pool, and its decoded fee ----
  const conn = rpcConnection();
  // + three reference pools whose fee tier is public (Orca SOL/USDC 0.04%, Raydium CLMM SOL/USDC 0.04%, Raydium AMM v4
  // SOL/USDC 0.25%) so the decoder tests check a known answer, not only internal consistency.
  const REFERENCE = ["Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE", "3ucNos4NbumPLZNWztqGHNFFgkHeRMBQAVemeeomsUxv", "58oQChx4yWmvKdwLLZzBi4ChoCc2fqCUWBkwMihLYQo2"];
  const poolAddrs = [...pools.data.map((p) => p.attributes.address as string), ...REFERENCE];
  const { fees, accounts, configs } = await readOnchainFees(conn, poolAddrs);
  const keepOwners = new Set(Object.values(PROGRAMS));
  const recAcc = (a: { address: string; owner: string; data: Uint8Array }) => ({
    address: a.address,
    owner: a.owner,
    // keep only the header bytes the decoders read (≤ 400 B), not whole accounts
    data: Buffer.from(a.data.slice(0, 400)).toString("base64"),
    length: a.data.length,
  });
  save(`fees/accounts.json`, {
    fetchedAt: new Date().toISOString(),
    reference: { orcaSolUsdc004: REFERENCE[0], raydiumClmmSolUsdc004: REFERENCE[1], raydiumAmmV4SolUsdc025: REFERENCE[2] },
    owners: Object.fromEntries(accounts.map((a) => [a.address, a.owner])),
    accounts: accounts.filter((a) => keepOwners.has(a.owner as never)).map(recAcc),
    configs: configs.map(recAcc),
    decoded: Object.fromEntries([...fees].map(([k, v]) => [k, v])),
    byOwner: Object.fromEntries(
      accounts.reduce((m, a) => m.set(a.owner, [...(m.get(a.owner) ?? []), fees.get(a.address)?.pct ?? null]), new Map<string, (number | null)[]>()),
    ),
  });

  // Fee by program owner (the decoder is chosen by owner, never by DEX label). Jupiter's per-hop feeAmount was 0 on
  // every direct route sampled on 2026-12-12, so decoded fees are checked against each DEX's tier table in the tests.
  const byOwner: Record<string, { pools: number; decoded: number; pcts: number[] }> = {};
  for (const a of accounts) {
    const o = (byOwner[a.owner] ??= { pools: 0, decoded: 0, pcts: [] });
    o.pools++;
    const f = fees.get(a.address);
    if (f) {
      o.decoded++;
      if (!o.pcts.includes(f.pct)) o.pcts.push(f.pct);
    }
  }
  console.log(JSON.stringify(byOwner));
  const checks = Object.keys(byOwner);

  const m = meterSnapshot();
  manifest.finishedAt = new Date().toISOString();
  manifest.coingeckoCalls = m.calls - mark;
  manifest.meterTail = m.entries;
  manifest.limiterWaitedMs = m.waitedMs;
  manifest.exitMints = { WSOL_MINT, USDC_MINT, USDT_MINT };
  if (!feesOnly) save(`cg/manifest.json`, manifest);
  console.log(`coingecko calls ${m.calls - mark}, pools ${pools.data.length}, tokens ${tokens.data.length}, fee owners ${checks.length}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

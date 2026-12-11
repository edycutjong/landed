// K1 — data shapes, checked live on Solana. Reads the K0 sample (bench/k0-<date>.json).
// Writes bench/k1-<date>.json and bench/k1-dex-classes.json.
// Run: npx tsx scripts/b0/k1.ts [k0-file]
import { cg, rpc, keyUsage, writeJson, readJson, callLog, today, nowIso, stripNet, sleep, SOL_MINT, USDC_MINT, USDT_MINT } from "./lib";

const EXIT_QUOTES = new Set([SOL_MINT, USDC_MINT, USDT_MINT]);

// Hand classification of Solana DEX ids into model classes (architecture.md). Anything not listed is `unknown`.
const CLASS_BY_DEX: Record<string, "cpmm" | "clmm" | "bin" | "curve"> = {
  // constant product (x*y=k) — program owner checked live in k1 (`dex_program_owners`)
  raydium: "cpmm", pumpswap: "cpmm", "meteora-damm-v2": "cpmm", fluxbeam: "cpmm", "saros-amm": "cpmm",
  // concentrated liquidity (ticks)
  orca: "clmm", "raydium-clmm": "clmm", byreal: "clmm", "pancakeswap-v3-solana": "clmm", defituna: "clmm",
  // liquidity bins — GeckoTerminal's `meteora` id is the DLMM program LBUZKhRx… (checked live)
  meteora: "bin", "meteora-dlmm-pro": "bin", "saros-dlmm": "bin",
  // launchpad bonding curves
  "pump-fun": "curve", "meteora-dbc": "curve", "raydium-launchlab": "curve", "boop-fun": "curve", heaven: "curve",
  moonit: "curve", moonshot: "curve", "letsbonk-fun": "curve", "bags-fm": "curve", "daos-fun": "curve", "token-mill": "curve",
  // everything else (prop AMMs, order books, futarchy, lending AMMs, unclear launchpads) stays `unknown`
};

function chunk<T>(xs: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

async function balancesAll(address: string) {
  const rows: any[] = [];
  let page = 1;
  let total = 0;
  let pages = 0;
  for (;;) {
    const r = await cg<any>(`/onchain/wallets/${address}/balances?networks=solana&per_page=100&page=${page}`);
    pages++;
    const a = r.body.data?.attributes;
    if (!a) break;
    total = a.total_holdings;
    rows.push(...(a.balances ?? []));
    if ((a.balances ?? []).length < 100 || rows.length >= total || page >= 15) break;
    page++;
  }
  return { rows, total, pages };
}

async function main() {
  const k0File = process.argv[2] ?? `k0-${today()}.json`;
  const k0 = readJson(k0File);
  const startedAt = nowIso();
  const keyBefore = await keyUsage();
  const out: any = { probe: "K1", started_at: startedAt, k0_file: k0File };

  // 1) DEX ids on Solana, classified
  const dexes: any[] = [];
  for (let page = 1; page <= 5; page++) {
    const r = await cg<any>(`/onchain/networks/solana/dexes?page=${page}`);
    const d = r.body.data ?? [];
    dexes.push(...d);
    if (d.length < 100) break;
  }
  const dexTable = dexes.map((d) => ({ id: d.id, name: d.attributes?.name, class: CLASS_BY_DEX[d.id] ?? "unknown" }));
  writeJson("k1-dex-classes.json", { date: today(), source: "/onchain/networks/solana/dexes", classified_by: "hand (scripts/b0/k1.ts CLASS_BY_DEX)", n: dexTable.length, dexes: dexTable });
  out.dexes = { n: dexTable.length, by_class: dexTable.reduce((a: any, d) => ((a[d.class] = (a[d.class] ?? 0) + 1), a), {}) };

  // 2) per sample wallet: CoinGecko balances (paged to the end) vs RPC non-zero mints
  const sample = k0.sample.filter((s: any) => s.role === "junk-sample" && s.total_holdings <= 400).slice(0, 4);
  const walletRows: any[] = [];
  const allTokens = new Map<string, any>();
  let balanceFields: string[] = [];
  for (const s of sample) {
    const b = await balancesAll(s.address);
    if (b.rows[0]) balanceFields = Object.keys(b.rows[0]);
    const cgMints = new Set(b.rows.filter((x) => x.network === "solana" && x.address).map((x) => x.address));
    const rpcRow = k0.rpc_rows.find((r: any) => r.address === s.address);
    const rpcMints: string[] = rpcRow?.nonzero_mints ?? [];
    const notPriced = rpcMints.filter((m) => !cgMints.has(m) && m !== SOL_MINT);
    const cgOnly = [...cgMints].filter((m) => !rpcMints.includes(m) && m !== "native" && m !== SOL_MINT);
    const nullPrice = b.rows.filter((x) => x.price_usd == null || x.value_usd == null).length;
    for (const x of b.rows) if (x.address && x.address !== SOL_MINT) allTokens.set(x.address, { ...x, wallet: s.address });
    walletRows.push({
      address: s.address,
      cg_total_holdings: b.total,
      cg_rows_returned: b.rows.length,
      cg_pages: b.pages,
      cg_rows_null_price_or_value: nullPrice,
      rpc_nonzero_mints: rpcMints.length,
      rpc_nonzero_not_in_coingecko: notPriced.length,
      coingecko_not_in_rpc_nonzero: cgOnly.length,
      empty_accounts: rpcRow?.empty_accounts,
      empty_rent_lamports: rpcRow?.empty_rent_lamports,
      nonzero_accounts: rpcRow?.nonzero_accounts,
      nonzero_rent_lamports: rpcRow?.nonzero_rent_lamports,
      sample_not_priced: notPriced.slice(0, 5),
    });
    console.log("wallet", s.address.slice(0, 6), "cg", b.total, "/", b.rows.length, "rpc nonzero", rpcMints.length, "not priced", notPriced.length);
  }
  out.balances_fields = balanceFields;
  out.wallets = walletRows;

  // 3) tokens/multi with and without include_inactive_source; top_pools + composition
  const tokenList = [...allTokens.keys()].slice(0, 90);
  const tokRows: any[] = [];
  const poolIds = new Set<string>();
  let tokenAttrKeys: string[] = [];
  let withTopPools = 0;
  for (const c of chunk(tokenList, 30)) {
    const a = await cg<any>(`/onchain/networks/solana/tokens/multi/${c.join(",")}?include=top_pools&include_composition=true&include_inactive_source=true`);
    const b = await cg<any>(`/onchain/networks/solana/tokens/multi/${c.join(",")}?include=top_pools`);
    const withInactive = new Map<string, any>((a.body.data ?? []).map((d: any) => [d.attributes.address, d]));
    const without = new Set((b.body.data ?? []).map((d: any) => d.attributes.address));
    for (const m of c) {
      const d = withInactive.get(m);
      if (d) tokenAttrKeys = Object.keys(d.attributes);
      const tp = d?.relationships?.top_pools?.data ?? [];
      if (tp.length) withTopPools++;
      if (tp[0]) poolIds.add(stripNet(tp[0].id));
      tokRows.push({
        mint: m,
        returned_with_inactive: !!d,
        returned_without_inactive: without.has(m),
        last_trade_timestamp: d?.attributes?.last_trade_timestamp ?? null,
        total_reserve_in_usd: d?.attributes?.total_reserve_in_usd ?? null,
        top_pool: tp[0] ? stripNet(tp[0].id) : null,
        n_top_pools: tp.length,
      });
    }
    out.tokens_multi_included_pool_keys ??= Object.keys((a.body.included ?? [])[0]?.attributes ?? {});
  }
  const onlyWithInactive = tokRows.filter((t) => t.returned_with_inactive && !t.returned_without_inactive);
  out.tokens_multi = {
    n: tokRows.length,
    attribute_keys: tokenAttrKeys,
    returned_with_inactive: tokRows.filter((t) => t.returned_with_inactive).length,
    returned_without_inactive: tokRows.filter((t) => t.returned_without_inactive).length,
    only_with_include_inactive_source: onlyWithInactive.length,
    with_top_pools: withTopPools,
    // last_trade_timestamp arrives as unix SECONDS in a string (e.g. "1718545537"), not ISO-8601
    last_trade_timestamp_format: "unix seconds as string",
    stale_30d: tokRows.filter((t) => t.last_trade_timestamp && Date.now() - Number(t.last_trade_timestamp) * 1000 > 30 * 864e5).length,
    no_last_trade: tokRows.filter((t) => t.returned_with_inactive && !t.last_trade_timestamp).length,
  };
  out.token_rows = tokRows;

  // 4) pools/multi with composition: reserve fields, spot attributes, fee, launchpad
  const poolRows: any[] = [];
  let poolAttrKeys: string[] = [];
  for (const c of chunk([...poolIds], 30)) {
    const r = await cg<any>(`/onchain/networks/solana/pools/multi/${c.join(",")}?include_composition=true&include=dex,base_token,quote_token`);
    for (const p of r.body.data ?? []) {
      poolAttrKeys = Object.keys(p.attributes);
      const at = p.attributes;
      const dex = p.relationships?.dex?.data?.id;
      poolRows.push({
        pool: at.address, name: at.name, dex, class: CLASS_BY_DEX[dex] ?? "unknown",
        quote_mint: stripNet(p.relationships?.quote_token?.data?.id ?? ""),
        exit_quote: EXIT_QUOTES.has(stripNet(p.relationships?.quote_token?.data?.id ?? "")),
        base_token_balance: at.base_token_balance ?? null, quote_token_balance: at.quote_token_balance ?? null,
        base_token_price_quote_token: at.base_token_price_quote_token ?? null, quote_token_price_base_token: at.quote_token_price_base_token ?? null,
        pool_fee_percentage: at.pool_fee_percentage ?? null, reserve_in_usd: at.reserve_in_usd,
        launchpad_details: at.launchpad_details ?? null,
      });
    }
  }
  const pct = (n: number) => (poolRows.length ? +(n / poolRows.length).toFixed(3) : 0);
  out.pools_multi = {
    n: poolRows.length,
    attribute_keys: poolAttrKeys,
    has_reserves: pct(poolRows.filter((p) => p.base_token_balance != null && p.quote_token_balance != null).length),
    has_spot: pct(poolRows.filter((p) => p.base_token_price_quote_token != null).length),
    has_fee: pct(poolRows.filter((p) => p.pool_fee_percentage != null).length),
    exit_quote_share: pct(poolRows.filter((p) => p.exit_quote).length),
    by_class: poolRows.reduce((a: any, p) => ((a[p.class] = (a[p.class] ?? 0) + 1), a), {}),
    fee_by_dex: Object.fromEntries(
      [...new Set(poolRows.map((p) => p.dex))].map((d) => {
        const ps = poolRows.filter((p) => p.dex === d);
        return [d, { n: ps.length, with_fee: ps.filter((p) => p.pool_fee_percentage != null).length, sample_fee: ps.find((p) => p.pool_fee_percentage != null)?.pool_fee_percentage ?? null, sample_name: ps[0].name }];
      }),
    ),
  };
  out.pool_rows = poolRows;

  // 5) fee unit + launchpad on reference pools picked from megafilter per DEX
  const refs: any = {};
  for (const dex of ["raydium", "orca", "pump-fun", "pumpswap", "meteora", "raydium-clmm", "meteora-damm-v2", "meteora-dbc"]) {
    const r = await cg<any>(`/onchain/pools/megafilter?networks=solana&dexes=${dex}&reserve_in_usd_min=5000&sort=h24_volume_usd_desc&page=1`);
    const p = (r.body.data ?? [])[0];
    if (!p) { refs[dex] = { status: r.status, found: false }; continue; }
    const m = await cg<any>(`/onchain/networks/solana/pools/multi/${p.attributes.address}?include_composition=true`);
    const at = m.body.data?.[0]?.attributes ?? {};
    refs[dex] = { pool: p.attributes.address, name: at.name ?? p.attributes.name, pool_name: at.pool_name, pool_fee_percentage: at.pool_fee_percentage ?? null, launchpad_details: at.launchpad_details ?? null, base_token_balance: at.base_token_balance, quote_token_balance: at.quote_token_balance, reserve_in_usd: at.reserve_in_usd };
    console.log("ref", dex, refs[dex].name, "fee", refs[dex].pool_fee_percentage, "launchpad", JSON.stringify(refs[dex].launchpad_details)?.slice(0, 80));
  }
  // a pump-fun pool still on its curve and one completed (launchpad fields)
  const pf = await cg<any>(`/onchain/pools/megafilter?networks=solana&dexes=pump-fun&sort=pool_created_at_desc&page=1`);
  const pfPool = (pf.body.data ?? [])[0]?.attributes?.address;
  if (pfPool) {
    const m = await cg<any>(`/onchain/networks/solana/pools/multi/${pfPool}?include_composition=true`);
    refs["pump-fun-fresh"] = { pool: pfPool, launchpad_details: m.body.data?.[0]?.attributes?.launchpad_details ?? null, keys: Object.keys(m.body.data?.[0]?.attributes ?? {}).filter((k) => /launch|curve|migr/.test(k)) };
  }
  out.reference_pools = refs;

  // 6) clmm reported reserves vs on-chain vault balances (vaults are token accounts owned by the pool account)
  const clmmCheck: any[] = [];
  for (const key of ["orca", "raydium-clmm", "meteora-dlmm"]) {
    const ref = refs[key === "meteora-dlmm" ? "meteora" : key];
    if (!ref?.pool) continue;
    const pm = await cg<any>(`/onchain/networks/solana/pools/multi/${ref.pool}?include=base_token,quote_token&include_composition=true`);
    const p = pm.body.data?.[0];
    const baseMint = stripNet(p?.relationships?.base_token?.data?.id ?? "");
    const quoteMint = stripNet(p?.relationships?.quote_token?.data?.id ?? "");
    const vault = async (mint: string) => {
      const r = await rpc<any>("getTokenAccountsByOwner", [ref.pool, { mint }, { encoding: "jsonParsed" }]);
      const v = r.body.result?.value ?? [];
      return v.length ? v.map((x: any) => Number(x.account.data.parsed.info.tokenAmount.uiAmountString)).reduce((a: number, b: number) => a + b, 0) : null;
    };
    const vb = await vault(baseMint);
    const vq = await vault(quoteMint);
    const rb = Number(p?.attributes?.base_token_balance);
    const rq = Number(p?.attributes?.quote_token_balance);
    clmmCheck.push({
      dex: key, pool: ref.pool, name: p?.attributes?.name,
      reported_base: rb, vault_base: vb, base_diff_pct: vb ? +(((rb - vb) / vb) * 100).toFixed(3) : null,
      reported_quote: rq, vault_quote: vq, quote_diff_pct: vq ? +(((rq - vq) / vq) * 100).toFixed(3) : null,
      vault_lookup: "getTokenAccountsByOwner(pool, {mint}) — null means the vault is not owned by the pool account (authority PDA)",
    });
  }
  out.reported_vs_vault = clmmCheck;

  // 7) liquidity_events / transfers / wallet trades return Solana data; transfers ordering
  const eventsCheck: any[] = [];
  const byDex = new Map<string, string>();
  for (const p of poolRows) if (!byDex.has(p.dex)) byDex.set(p.dex, p.pool);
  for (const [k, r] of Object.entries(refs) as [string, any][]) if (r?.pool && !byDex.has(k)) byDex.set(k, r.pool);
  for (const [dex, pool] of byDex) {
    const r = await cg<any>(`/onchain/networks/solana/pools/${pool}/liquidity_events?kind=remove&per_page=5`);
    eventsCheck.push({ pool, dex, status: r.status, tracked: r.status === 200, n: (r.body.data ?? []).length, keys: Object.keys((r.body.data ?? [])[0]?.attributes ?? {}), err: r.status !== 200 ? r.body?.status?.error_message ?? JSON.stringify(r.body).slice(0, 160) : undefined });
  }
  // program owner per DEX id (evidence for the hand classification)
  const owners: Record<string, string | null> = {};
  for (const [dex, pool] of byDex) {
    const r = await rpc<any>("getAccountInfo", [pool, { encoding: "base64", dataSlice: { offset: 0, length: 0 } }]);
    owners[dex] = r.body.result?.value?.owner ?? null;
  }
  out.dex_program_owners = owners;
  const walletApis: any[] = [];
  for (const s of sample) {
    const t = await cg<any>(`/onchain/networks/solana/wallets/${s.address}/transfers?per_page=20`);
    const tr = await cg<any>(`/onchain/networks/solana/wallets/${s.address}/trades?per_page=20`);
    const ts = (t.body.data ?? []).map((x: any) => x.attributes?.block_timestamp ?? x.attributes?.timestamp ?? x.attributes?.block_time);
    const sortedDesc = ts.every((v: any, i: number) => i === 0 || Date.parse(ts[i - 1]) >= Date.parse(v));
    walletApis.push({
      address: s.address,
      transfers: { status: t.status, n: (t.body.data ?? []).length, keys: Object.keys((t.body.data ?? [])[0]?.attributes ?? {}), meta: t.body.meta ?? null, order: ts.length > 1 ? (sortedDesc ? "newest-first" : "not newest-first") : "n/a", err: t.status !== 200 ? JSON.stringify(t.body).slice(0, 160) : undefined },
      trades: { status: tr.status, n: (tr.body.data ?? []).length, keys: Object.keys((tr.body.data ?? [])[0]?.attributes ?? {}), err: tr.status !== 200 ? JSON.stringify(tr.body).slice(0, 160) : undefined },
    });
  }
  out.liquidity_events = { dexes_checked: eventsCheck.length, tracked: eventsCheck.filter((e) => e.tracked).map((e) => e.dex), not_tracked: eventsCheck.filter((e) => !e.tracked).map((e) => e.dex), with_remove_rows: eventsCheck.filter((e) => e.n > 0).map((e) => e.dex), rows: eventsCheck };
  out.wallet_endpoints = walletApis;

  // 8) credits per call: back-to-back /key deltas around a fixed number of calls of one family
  const creditRuns: any[] = [];
  const tok = tokenList.slice(0, 5);
  for (const [family, path] of [
    ["tokens/multi (5 addrs)", `/onchain/networks/solana/tokens/multi/${tok.join(",")}?include=top_pools&include_inactive_source=true`],
    ["pools/multi (5 addrs)", `/onchain/networks/solana/pools/multi/${[...poolIds].slice(0, 5).join(",")}?include_composition=true`],
  ] as const) {
    const before = await keyUsage();
    for (let i = 0; i < 5; i++) await cg(path);
    await sleep(2500);
    const after = await keyUsage();
    creditRuns.push({ family, calls: 5, key_delta: (after?.used ?? 0) - (before?.used ?? 0), note: "one key shared by 4 entries; a delta > calls is other entries' traffic" });
  }
  out.credits_per_call = creditRuns;

  // fee unit contrast: the same field on an Ethereum pool (Uniswap v3 WETH/USDC 0.05%)
  const eth = await cg<any>(`/onchain/networks/eth/pools/0x88e6a0c2ddd26feeb64f039a2c41296fcb3f5640`);
  out.fee_unit_contrast = { network: "eth", pool: "0x88e6a0c2ddd26feeb64f039a2c41296fcb3f5640", name: eth.body.data?.attributes?.name, pool_fee_percentage: eth.body.data?.attributes?.pool_fee_percentage ?? null };
  out.solana_fee_field = { pools_checked: poolRows.length + Object.keys(refs).length, non_null: poolRows.filter((p) => p.pool_fee_percentage != null).length + Object.values(refs).filter((r: any) => r?.pool_fee_percentage != null).length };

  // 9) rent
  const rent = await rpc<number>("getMinimumBalanceForRentExemption", [165]);
  out.rent_exempt_165B_lamports = rent.body.result;

  const keyAfter = await keyUsage();
  out.finished_at = nowIso();
  out.coingecko_key = { used_before: keyBefore?.used, used_after: keyAfter?.used };
  out.this_run_calls = { ...callLog };
  writeJson(`k1-${today()}.json`, out);
  console.log(JSON.stringify({ dexes: out.dexes, tokens_multi: out.tokens_multi, pools_multi: { ...out.pools_multi, fee_by_dex: undefined, attribute_keys: undefined }, reported_vs_vault: clmmCheck, liquidity_events: { tracked: out.liquidity_events.tracked, not_tracked: out.liquidity_events.not_tracked, with_rows: out.liquidity_events.with_remove_rows }, owners, credits: creditRuns, calls: callLog.cg }, null, 1));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

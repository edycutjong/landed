// K0 — prerequisites, live: CoinGecko key, junk sample wallets (selected on CoinGecko fields only),
// keyed RPC getTokenAccountsByOwner (Token + Token-2022) per wallet, Jupiter quote + swap-instructions,
// a 50-quote burst, and small-pool routing. Writes bench/k0-<date>.json.
// Run: npx tsx scripts/b0/k0.ts
import {
  cg, rpc, jup, keyUsage, writeJson, callLog, today, nowIso, quantile, stripNet, sleep,
  SOL_MINT, USDC_MINT, TOKEN_PROGRAM, TOKEN_2022_PROGRAM, JUP_BASE,
} from "./lib";

const MF_QUERY =
  "/onchain/pools/megafilter?networks=solana&pool_created_hour_min=2160&reserve_in_usd_min=300&reserve_in_usd_max=20000" +
  "&tx_count_max=20&tx_count_duration=24h&sort=reserve_in_usd_asc&page=1";
const MIN_HOLDINGS = 20;

type Acct = { pubkey: string; mint: string; amount: string; decimals: number; lamports: number; program: string; state?: string };

async function tokenAccounts(owner: string) {
  const out: { program: string; status: number; ms: number; bytes: number; count: number; error?: string; accounts: Acct[] }[] = [];
  for (const [label, programId] of [["token", TOKEN_PROGRAM], ["token-2022", TOKEN_2022_PROGRAM]] as const) {
    const r = await rpc<any>("getTokenAccountsByOwner", [owner, { programId }, { encoding: "jsonParsed", commitment: "confirmed" }]);
    const vals = r.body.result?.value ?? [];
    out.push({
      program: label,
      status: r.status,
      ms: r.ms,
      bytes: r.bytes,
      count: vals.length,
      error: r.body.error ? JSON.stringify(r.body.error).slice(0, 200) : undefined,
      accounts: vals.map((v: any) => ({
        pubkey: v.pubkey,
        mint: v.account.data.parsed.info.mint,
        amount: v.account.data.parsed.info.tokenAmount.amount,
        decimals: v.account.data.parsed.info.tokenAmount.decimals,
        lamports: v.account.lamports,
        program: label,
        state: v.account.data.parsed.info.state,
      })),
    });
  }
  return out;
}

async function main() {
  const startedAt = nowIso();
  const keyBefore = await keyUsage();
  console.log("GET /key", keyBefore ? "200" : "FAIL", keyBefore);
  if (!keyBefore) throw new Error("GET /key failed: BLOCKED");

  // RPC liveness
  const slot = await rpc<number>("getSlot");
  const rentTokenAcct = await rpc<number>("getMinimumBalanceForRentExemption", [165]);
  console.log("rpc getSlot", slot.status, slot.ms, "ms; rent(165B) =", rentTokenAcct.body.result);

  // 1) junk sample wallets — CoinGecko fields only
  const mf = await cg<any>(MF_QUERY);
  const pools = (mf.body.data ?? []) as any[];
  console.log("megafilter", mf.status, pools.length, "pools");
  const tokens = [...new Set(pools.map((p) => stripNet(p.relationships.base_token.data.id)))].slice(0, 12);
  const candidates = new Map<string, string>();
  for (const t of tokens) {
    const tt = await cg<any>(`/onchain/networks/solana/tokens/${t}/top_traders?traders=50&sort=token_balance_desc`);
    const traders = tt.body.data?.attributes?.traders ?? [];
    for (const tr of traders) {
      if (tr.token_balance && Number(tr.token_balance) > 0 && !candidates.has(tr.address)) candidates.set(tr.address, t);
    }
  }
  console.log("candidate holders", candidates.size);
  // cheap pre-screen on the keyed RPC (account count only; no model output), then CoinGecko's own total_holdings decides
  const prescreen: { address: string; via_mint: string; token_accounts: number }[] = [];
  for (const [address, via] of candidates) {
    const r = await rpc<any>("getTokenAccountsByOwner", [address, { programId: TOKEN_PROGRAM }, { encoding: "base64", dataSlice: { offset: 0, length: 0 } }]);
    prescreen.push({ address, via_mint: via, token_accounts: r.body.result?.value?.length ?? -1 });
  }
  const human = prescreen.filter((p) => p.token_accounts >= MIN_HOLDINGS && p.token_accounts <= 2000).sort((a, b) => b.token_accounts - a.token_accounts);
  const bot = prescreen.filter((p) => p.token_accounts > 2000).sort((a, b) => b.token_accounts - a.token_accounts)[0];
  const screened: { address: string; via_mint: string; token_accounts: number; total_holdings: number; total_value_usd: string; thin_share: number }[] = [];
  for (const c of human.slice(0, 14)) {
    const b = await cg<any>(`/onchain/wallets/${c.address}/balances?networks=solana&per_page=100&sort=value_usd_asc`);
    const a = b.body.data?.attributes;
    if (!a) continue;
    const bal = a.balances ?? [];
    const thin = bal.filter((x: any) => x.total_reserve_in_usd != null && Number(x.total_reserve_in_usd) < 100000).length;
    screened.push({ ...c, total_holdings: a.total_holdings, total_value_usd: a.total_value_usd, thin_share: bal.length ? +(thin / bal.length).toFixed(3) : 0 });
    if (screened.filter((s) => s.total_holdings >= MIN_HOLDINGS).length >= 6) break;
  }
  const sample: { address: string; via_mint: string; token_accounts: number; total_holdings?: number; total_value_usd?: string; thin_share?: number; role: string }[] = screened
    .filter((s) => s.total_holdings >= MIN_HOLDINGS)
    .slice(0, 6)
    .map((s) => ({ ...s, role: "junk-sample" }));
  if (bot) sample.push({ ...bot, role: "rpc-size-stress (not a demo wallet)" });
  console.log("sample wallets", sample.length, sample.map((s) => `${s.address.slice(0, 6)}:${s.token_accounts}/${s.total_holdings ?? "-"}`).join(" "));

  // 2) keyed RPC per sample wallet
  const rpcRows = [];
  for (const s of sample) {
    const res = await tokenAccounts(s.address);
    const all = res.flatMap((r) => r.accounts);
    const empty = all.filter((a) => a.amount === "0");
    const nonzero = all.filter((a) => a.amount !== "0");
    rpcRows.push({
      address: s.address,
      calls: res.map(({ accounts, ...rest }) => rest),
      accounts_total: all.length,
      empty_accounts: empty.length,
      empty_rent_lamports: empty.reduce((x, a) => x + a.lamports, 0),
      nonzero_accounts: nonzero.length,
      nonzero_rent_lamports: nonzero.reduce((x, a) => x + a.lamports, 0),
      frozen: all.filter((a) => a.state === "frozen").length,
      role: s.role,
      nonzero_mints: s.role === "junk-sample" ? [...new Set(nonzero.map((a) => a.mint))] : [],
      empty_accounts_list: (s.role === "junk-sample" ? empty.slice(0, 60) : []).map((a) => ({ pubkey: a.pubkey, mint: a.mint, program: a.program, lamports: a.lamports })),
    });
    console.log("rpc", s.address.slice(0, 6), res.map((r) => `${r.program}:${r.count}/${r.ms}ms/${r.bytes}B`).join(" "), "empty", empty.length);
  }

  // 3) Jupiter: quote + swap-instructions reachability
  const q = await jup<any>(`/quote?inputMint=${SOL_MINT}&outputMint=${USDC_MINT}&amount=10000000&slippageBps=50`);
  const probeUser = sample.find((s) => s.role === "junk-sample")?.address ?? "11111111111111111111111111111111";
  const si = await jup<any>(`/swap-instructions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ quoteResponse: q.body, userPublicKey: probeUser, wrapAndUnwrapSol: true }),
  });
  const jupiterReach = {
    base: JUP_BASE,
    key_required: false,
    quote: { status: q.status, ms: q.ms, outAmount: q.body.outAmount, platformFee: q.body.platformFee ?? null, rate: q.rate },
    swap_instructions: {
      status: si.status,
      ms: si.ms,
      keys: Object.keys(si.body ?? {}),
      has_swapInstruction: !!si.body?.swapInstruction,
      error: si.body?.error ?? null,
    },
  };
  console.log("jupiter quote", q.status, "swap-instructions", si.status);

  // 4) 50-quote burst on distinct long-tail mints from the sample wallets (as the route-check would do)
  const mintsForBurst: string[] = [];
  for (const r of rpcRows.slice(0, 6)) for (const m of r.nonzero_mints) if (!mintsForBurst.includes(m) && m !== SOL_MINT && m !== USDC_MINT) mintsForBurst.push(m);
  const burstMints = mintsForBurst.slice(0, 50);
  while (burstMints.length < 50 && mintsForBurst.length) burstMints.push(mintsForBurst[burstMints.length % mintsForBurst.length]);
  const burstT0 = performance.now();
  const burst = await Promise.all(
    burstMints.map(async (m, i) => {
      await sleep(i * 20);
      const r = await jup<any>(`/quote?inputMint=${m}&outputMint=${SOL_MINT}&amount=1000000&slippageBps=100`);
      return { mint: m, status: r.status, ms: r.ms, routed: r.status === 200 && !!r.body.routePlan?.length, err: r.status !== 200 ? JSON.stringify(r.body).slice(0, 120) : undefined, rate: r.rate };
    }),
  );
  const burstMs = performance.now() - burstT0;
  const lat = burst.map((b) => b.ms);
  const burstSummary = {
    n: burst.length,
    wall_ms: Math.round(burstMs),
    achieved_rpm: +((burst.length / burstMs) * 60000).toFixed(1),
    status_counts: burst.reduce((acc: Record<string, number>, b) => ((acc[b.status] = (acc[b.status] ?? 0) + 1), acc), {}),
    count_429: burst.filter((b) => b.status === 429).length,
    routed: burst.filter((b) => b.routed).length,
    p50_ms: quantile(lat, 0.5),
    p90_ms: quantile(lat, 0.9),
    last_rate_headers: burst[burst.length - 1]?.rate,
  };
  console.log("burst", burstSummary);

  // 5) small-pool routing: tiny pools from megafilter (quote side of a few hundred dollars or less)
  const small = pools
    .map((p) => ({
      pool: p.attributes.address,
      name: p.attributes.name,
      dex: p.relationships.dex.data.id,
      reserve_in_usd: Number(p.attributes.reserve_in_usd),
      base: stripNet(p.relationships.base_token.data.id),
      quote: stripNet(p.relationships.quote_token.data.id),
      base_price_usd: Number(p.attributes.base_token_price_usd),
    }))
    .filter((p) => [SOL_MINT, USDC_MINT].includes(p.quote))
    .sort((a, b) => a.reserve_in_usd - b.reserve_in_usd)
    .slice(0, 8);
  const smallRows = [];
  for (const p of small) {
    await sleep(300);
    // sell ~$1 of the base token into the pool's quote token
    const mintInfo = await rpc<any>("getAccountInfo", [p.base, { encoding: "jsonParsed" }]);
    const decimals = mintInfo.body.result?.value?.data?.parsed?.info?.decimals ?? 6;
    const amount = p.base_price_usd > 0 ? BigInt(Math.max(1, Math.floor((1 / p.base_price_usd) * 10 ** decimals))) : BigInt(10) ** BigInt(decimals);
    const r = await jup<any>(`/quote?inputMint=${p.base}&outputMint=${p.quote}&amount=${amount}&slippageBps=300`);
    const labels = r.body.routePlan?.map((x: any) => x.swapInfo.label) ?? [];
    const amms = r.body.routePlan?.map((x: any) => x.swapInfo.ammKey) ?? [];
    smallRows.push({ ...p, quote_side_usd_approx: +(p.reserve_in_usd / 2).toFixed(2), status: r.status, routed: r.status === 200 && labels.length > 0, via_this_pool: amms.includes(p.pool), labels, err: r.status !== 200 ? JSON.stringify(r.body).slice(0, 160) : undefined });
  }
  console.log("small pools", smallRows.map((s) => `${s.dex}:${Math.round(s.reserve_in_usd)}:${s.routed ? "R" : "-"}`).join(" "));

  const keyAfter = await keyUsage();
  writeJson(`k0-${today()}.json`, {
    probe: "K0",
    started_at: startedAt,
    finished_at: nowIso(),
    coingecko_key: { status: 200, rpm: keyBefore.rpm, monthly_credit: keyBefore.credit, used_before: keyBefore.used, used_after: keyAfter?.used, remaining_after: keyAfter?.remaining },
    this_run_calls: { ...callLog },
    rpc: { slot: slot.body.result, getSlot_ms: slot.ms, rent_exempt_165B_lamports: rentTokenAcct.body.result },
    sample_query: { megafilter: MF_QUERY, top_traders: "traders=50&sort=token_balance_desc, token_balance > 0", rpc_prescreen: "Token-program accounts in [MIN_HOLDINGS, 2000]", coingecko_criterion: "balances total_holdings >= MIN_HOLDINGS", min_holdings: MIN_HOLDINGS, date: today() },
    prescreen,
    sample_screened: screened,
    sample,
    rpc_rows: rpcRows,
    jupiter: jupiterReach,
    burst: { summary: burstSummary, rows: burst },
    small_pool_routing: smallRows,
  });
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

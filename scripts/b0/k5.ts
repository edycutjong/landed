// K5 — why-lines coverage on a CoinGecko-only Stuck proxy: tokens from the sample wallets whose top pool has
// reserve_in_usd < $1,000 or last_trade_timestamp > 30 days. For up to 30 such tokens:
//   (a) share whose top pool has a liquidity_events `remove` record,
//   (b) share with an inbound transfer of that token to the holding wallet,
//   (c) share with a wallet `trades` row for that token (feeds "never traded by this wallet").
// Also checks include_inactive_source on these stale tokens. Bar: >= 70% for (a) and (b) separately.
// Run: npx tsx scripts/b0/k5.ts [k0-file] [k1-file]
import { cg, keyUsage, readJson, writeJson, today, nowIso, callLog, SOL_MINT } from "./lib";

const WINDOWS = 12;

async function main() {
  const k0 = readJson(process.argv[2] ?? `k0-${today()}.json`);
  const k1 = readJson(process.argv[3] ?? `k1-${today()}.json`);
  const started = nowIso();
  const keyBefore = await keyUsage();
  const walletOf = new Map<string, string>();
  for (const r of k0.rpc_rows) if (r.role === "junk-sample") for (const m of r.nonzero_mints) if (!walletOf.has(m)) walletOf.set(m, r.address);

  const poolReserve = new Map<string, number>(k1.pool_rows.map((p: any) => [p.pool, Number(p.reserve_in_usd)]));
  const poolDex = new Map<string, string>(k1.pool_rows.map((p: any) => [p.pool, p.dex]));
  const now = Date.now() / 1000;
  const stuckAll = k1.token_rows
    .filter((t: any) => t.mint !== SOL_MINT && walletOf.has(t.mint) && t.top_pool)
    .map((t: any) => ({
      mint: t.mint, wallet: walletOf.get(t.mint)!, top_pool: t.top_pool, dex: poolDex.get(t.top_pool) ?? null,
      top_pool_reserve_usd: poolReserve.get(t.top_pool) ?? null,
      days_since_trade: t.last_trade_timestamp ? +((now - Number(t.last_trade_timestamp)) / 86400).toFixed(1) : null,
    }))
    .filter((t: any) => (t.top_pool_reserve_usd != null && t.top_pool_reserve_usd < 1000) || (t.days_since_trade != null && t.days_since_trade > 30));
  // spread across wallets (round-robin), 30 tokens
  const byWallet = new Map<string, any[]>();
  for (const t of stuckAll) byWallet.set(t.wallet, [...(byWallet.get(t.wallet) ?? []), t]);
  const stuck: any[] = [];
  for (let i = 0; stuck.length < 30 && i < 100; i++) for (const list of byWallet.values()) if (list[i] && stuck.length < 30) stuck.push(list[i]);
  console.log("stuck proxy tokens", stuck.length);

  const rows: any[] = [];
  for (const t of stuck) {
    const le = await cg<any>(`/onchain/networks/solana/pools/${t.top_pool}/liquidity_events?kind=remove&per_page=5`);
    // transfers/trades: omit from/to = last 7 days only; an explicit window may not exceed 30 days (live 400s).
    // Walk 30-day windows back from now until the first hit, at most WINDOWS windows (~1 year).
    const walk = async (kind: "transfers" | "trades") => {
      const nowS = Math.floor(Date.now() / 1000);
      for (let w = 0; w < WINDOWS; w++) {
        const to = nowS - w * 30 * 86400;
        const from = to - 30 * 86400;
        const q = kind === "transfers" ? `token=${t.mint}&direction=in` : `token=${t.mint}`;
        const r = await cg<any>(`/onchain/networks/solana/wallets/${t.wallet}/${kind}?${q}&from=${from}&to=${to}&per_page=5`);
        if (r.status !== 200) return { status: r.status, n: 0, windows: w + 1, err: r.body?.status?.error_message, body: null };
        if ((r.body.data ?? []).length) return { status: 200, n: r.body.data.length, windows: w + 1, days_back: (w + 1) * 30, body: r.body };
      }
      return { status: 200, n: 0, windows: WINDOWS, body: null };
    };
    const trw = await walk("transfers");
    const tdw = await walk("trades");
    const tr = { status: trw.status, body: { data: trw.body?.data ?? [], status: { error_message: trw.err } } };
    const td = { status: tdw.status, body: { data: tdw.body?.data ?? [], status: { error_message: tdw.err } } };
    rows.push({
      ...t,
      remove_event: { status: le.status, tracked: le.status === 200, n: (le.body.data ?? []).length, err: le.status !== 200 ? le.body?.status?.error_message : undefined },
      inbound_transfer: { status: tr.status, n: (tr.body.data ?? []).length, first: (tr.body.data ?? [])[0]?.attributes ? Object.fromEntries(Object.entries(tr.body.data[0].attributes).filter(([k]) => /time|from|amount|tx|sender/.test(k)).slice(0, 5)) : null, err: tr.status !== 200 ? tr.body?.status?.error_message : undefined },
      wallet_trades: { status: td.status, n: (td.body.data ?? []).length, windows_walked: tdw.windows, err: td.status !== 200 ? td.body?.status?.error_message : undefined },
      inbound_windows_walked: trw.windows,
    });
  }
  const share = (f: (r: any) => boolean) => (rows.length ? +(rows.filter(f).length / rows.length).toFixed(3) : 0);

  // include_inactive_source on the stale tokens
  const staleMints = stuck.filter((t: any) => t.days_since_trade != null && t.days_since_trade > 7).map((t: any) => t.mint).slice(0, 30);
  let inactive: any = { n: staleMints.length };
  if (staleMints.length) {
    const a = await cg<any>(`/onchain/networks/solana/tokens/multi/${staleMints.join(",")}?include=top_pools&include_inactive_source=true`);
    const b = await cg<any>(`/onchain/networks/solana/tokens/multi/${staleMints.join(",")}?include=top_pools`);
    const tp = (r: any) => (r.body.data ?? []).filter((d: any) => (d.relationships?.top_pools?.data ?? []).length > 0).length;
    inactive = { n: staleMints.length, with_flag_returned: (a.body.data ?? []).length, without_flag_returned: (b.body.data ?? []).length, with_flag_top_pools: tp(a), without_flag_top_pools: tp(b) };
  }

  const summary = {
    n: rows.length,
    remove_event_share: share((r) => r.remove_event.n > 0),
    remove_event_tracked_share: share((r) => r.remove_event.tracked),
    inbound_transfer_share: share((r) => r.inbound_transfer.n > 0),
    wallet_trades_share: share((r) => r.wallet_trades.n > 0),
    wallets: [...new Set(rows.map((r) => r.wallet))].length,
    calls_per_token_mean: rows.length ? +((rows.reduce((a, r) => a + r.inbound_windows_walked + r.wallet_trades.windows_walked + 1, 0)) / rows.length).toFixed(1) : 0,
    by_dex: rows.reduce((a: any, r) => ((a[r.dex ?? "?"] = (a[r.dex ?? "?"] ?? 0) + 1), a), {}),
  };
  const verdict = {
    remove_line: summary.remove_event_share >= 0.7 ? "PASS" : "FAIL — line cut from the UI (not faked)",
    inbound_transfer_line: summary.inbound_transfer_share >= 0.7 ? "PASS" : "FAIL — line cut from the UI (not faked)",
  };
  const keyAfter = await keyUsage();
  writeJson(`k5-${today()}.json`, { probe: "K5", started_at: started, finished_at: nowIso(), window_rule: "transfers/trades: default last 7 d; explicit from+to window <= 30 d; walked back up to 12 windows (~360 d) per token, stop at first hit", proxy: "top pool reserve_in_usd < $1,000 OR last_trade_timestamp > 30 d (CoinGecko fields only)", summary, verdict, include_inactive_source: inactive, coingecko_key: { used_before: keyBefore?.used, used_after: keyAfter?.used }, this_run_calls: { ...callLog }, rows });
  console.log(summary, verdict, inactive);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

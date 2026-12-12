// smoke:live — the deployed app, end to end, by hand: pages load, an unknown address is a 404, one real wallet scan comes
// back from live CoinGecko with positions and a call count, the three actions' server routes refuse what they must.
// The output is written to bench/smoke-live-<UTC>.json and committed with its date, so "it ran on <day>" is a file.
//   npm run smoke:live                                  (default base: the deployed URL)
//   npx tsx scripts/smoke-live.ts --base http://localhost:3101 --wallet <address>
// Spends one scan (about 30 CoinGecko calls); the default wallet is one of ours, so the /proof counter does not move.
import { join } from "node:path";
import { parseArgs, rejectUnknown, stamp, writeOut } from "./cli-util";
import { repoRoot } from "../lib/keyfile";
import demo from "../seed/demo-wallets.json";

type Check = { name: string; ok: boolean; detail: string; ms: number };
const DEFAULT_BASE = "https://landed-slip.vercel.app";

async function timed<T>(f: () => Promise<T>): Promise<[T, number]> {
  const t0 = Date.now();
  const v = await f();
  return [v, Date.now() - t0];
}

async function main() {
  const args = parseArgs(process.argv.slice(2), ["base", "wallet"]);
  rejectUnknown(args, ["base", "wallet"]);
  const base = (args.values.get("base") ?? DEFAULT_BASE).replace(/\/$/, "");
  const wallet = args.values.get("wallet") ?? (demo as { buildWallet?: { address: string } }).buildWallet?.address;
  if (!wallet) throw new Error("no --wallet and no seed/demo-wallets.json buildWallet");
  const checks: Check[] = [];
  const add = (name: string, ok: boolean, detail: string, ms: number) => {
    checks.push({ name, ok, detail, ms });
    console.log(`${ok ? "PASS" : "FAIL"}  ${name} — ${detail} (${ms} ms)`);
  };

  for (const [path, needle] of [
    ["/", "What would land."],
    ["/proof", "The number behind"],
    ["/integrations/coingecko", "What CoinGecko does"],
  ] as const) {
    const [r, ms] = await timed(() => fetch(base + path));
    const html = await r.text();
    add(`GET ${path}`, r.status === 200 && html.includes(needle), `${r.status}, ${html.length} bytes, contains "${needle}": ${html.includes(needle)}`, ms);
  }
  const [bad, badMs] = await timed(() => fetch(base + "/w/not-an-address"));
  add("GET /w/not-an-address", bad.status === 404, `${bad.status}`, badMs);

  const [scanRes, scanMs] = await timed(() => fetch(base + "/api/scan?address=" + encodeURIComponent(wallet)));
  const scan = (await scanRes.json().catch(() => ({}))) as { scan?: { positions?: unknown[]; meter?: { calls: number }; originalCalls?: number; cached?: boolean; fetchedAt?: string; totalHoldings?: number }; serverMs?: number };
  const s = scan.scan;
  const calls = s?.cached ? s.originalCalls : s?.meter?.calls;
  add(
    `GET /api/scan ${wallet.slice(0, 6)}…`,
    scanRes.status === 200 && (s?.positions?.length ?? 0) > 0 && typeof calls === "number" && calls > 0,
    `${scanRes.status}, ${s?.positions?.length ?? 0} positions of ${s?.totalHoldings ?? "?"} holdings, ${calls ?? "?"} CoinGecko calls${s?.cached ? " (cached scan; original call count)" : ""}, serverMs ${scan.serverMs ?? "?"}, fetched ${s?.fetchedAt ?? "?"}`,
    scanMs,
  );

  // the server must refuse bytes it did not build and simulate (I3, server side)
  const [snd, sndMs] = await timed(() => fetch(base + "/api/send", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ tx: "AAAA", ticket: { exp: 0, mac: "x" } }) }));
  add("POST /api/send with unsigned junk", snd.status >= 400 && snd.status < 500, `${snd.status} (must be a 4xx refusal)`, sndMs);

  const ok = checks.every((c) => c.ok);
  const out = join(repoRoot(), "bench", `smoke-live-${stamp()}.json`);
  writeOut(out, { tool: "scripts/smoke-live.ts", base, at: new Date().toISOString(), wallet, ok, checks });
  console.log(`\n${ok ? "SMOKE PASS" : "SMOKE FAIL"}: ${checks.filter((c) => c.ok).length}/${checks.length}; wrote ${out.slice(repoRoot().length + 1)}`);
  if (!ok) process.exit(1);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});

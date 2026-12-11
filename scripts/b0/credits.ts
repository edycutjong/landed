// K1 add-on — credits per call, measured as GET /key deltas around ONE call, three samples per endpoint family.
// The key is shared with other projects, so a delta can include their traffic; the minimum of the three samples is the
// best estimate of this call's own cost. A "/key only" family measures whether /key itself is metered.
// Writes bench/k1-credits-<date>.json. Run: npx tsx scripts/b0/credits.ts
import { CG_BASE, readJson, writeJson, today, nowIso, sleep } from "./lib";
import { readFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const envFile = join(homedir(), ".config/coingecko/coingecko.env");
const KEY =
  process.env.COINGECKO_API_KEY ??
  (existsSync(envFile) ? readFileSync(envFile, "utf8").match(/COINGECKO_API_KEY\s*=\s*"?([^"\n]+)/)?.[1] : undefined);

async function raw(path: string) {
  const r = await fetch(CG_BASE + path, { headers: { "x-cg-pro-api-key": KEY ?? "" } });
  return r.json() as Promise<any>;
}
const used = async () => (await raw("/key")).api_key_current_total_monthly_calls as number;

async function main() {
  const k1 = readJson(`k1-${today()}.json`);
  const pools = k1.pool_rows.slice(0, 5).map((p: any) => p.pool).join(",");
  const toks = k1.token_rows.slice(0, 5).map((t: any) => t.mint).join(",");
  const families: [string, string | null][] = [
    ["/key only (no call between)", null],
    ["pools/multi, 5 addresses, include_composition", `/onchain/networks/solana/pools/multi/${pools}?include_composition=true`],
    ["tokens/multi, 5 addresses, include=top_pools + include_inactive_source", `/onchain/networks/solana/tokens/multi/${toks}?include=top_pools&include_inactive_source=true`],
    ["wallets/balances, per_page=100", `/onchain/wallets/${k1.wallets[0].address}/balances?networks=solana&per_page=100`],
  ];
  const rows = [];
  for (const [family, path] of families) {
    const deltas: number[] = [];
    for (let i = 0; i < 3; i++) {
      const a = await used();
      if (path) await raw(path);
      await sleep(1200);
      const b = await used();
      deltas.push(b - a);
      await sleep(400);
    }
    rows.push({ family, deltas, min: Math.min(...deltas) });
    console.log(family, deltas);
  }
  writeJson(`k1-credits-${today()}.json`, { probe: "K1 credits per call", measured_at: nowIso(), method: "GET /key before and after ONE call, 3 samples; min = estimate (key shared with other projects)", rows });
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

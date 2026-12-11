// Live check of lib/vaults.ts decoders (mint self-check + reserves), one pool per layout. Prints; with --record also
// writes the raw pool + vault accounts to fixtures/vaults/<pool>.json for the offline decoder tests.
// Run: npx tsx scripts/vault-check.ts [--record] <pool> [<pool>...]
import "./env";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PublicKey } from "@solana/web3.js";
import { readVaultReserves, VAULT_LAYOUTS } from "../lib/vaults";
import { rpcConnection } from "../lib/pool-fee-rpc";
import { repoRoot } from "../lib/keyfile";

(async () => {
  const conn = rpcConnection();
  const argv = process.argv.slice(2);
  const record = argv.includes("--record");
  for (const p of argv.filter((a) => a !== "--record")) {
    const d = await readVaultReserves(conn, p);
    console.log(p.slice(0, 8), JSON.stringify(d));
    if (!record || d.status !== "ok") continue;
    const pool = await conn.getAccountInfo(new PublicKey(p), "confirmed");
    const vaults = Object.values(d.vaults);
    const infos = await conn.getMultipleAccountsInfo(vaults.map((v) => new PublicKey(v)), "confirmed");
    const dir = join(repoRoot(), "fixtures/vaults");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, `${p}.json`),
      JSON.stringify(
        {
          pool: p,
          layout: VAULT_LAYOUTS[pool!.owner.toBase58()]?.label ?? null,
          recorded_at: new Date().toISOString(),
          source: "mainnet getAccountInfo / getMultipleAccountsInfo (confirmed), unmodified bytes",
          decoded_live: d,
          accounts: {
            [p]: { owner: pool!.owner.toBase58(), data_base64: Buffer.from(pool!.data).toString("base64") },
            ...Object.fromEntries(vaults.map((v, i) => [v, infos[i] ? { owner: infos[i]!.owner.toBase58(), data_base64: Buffer.from(infos[i]!.data).toString("base64") } : null])),
          },
        },
        null,
        2,
      ) + "\n",
    );
  }
})();

// Scripts only: load credentials from the operator's ~/.config files into process.env (by path; values never printed).
// Import this FIRST in a script. The web app reads the same names from its own server env.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

function load(path: string, map: Record<string, string> = {}) {
  const p = join(homedir(), path);
  if (!existsSync(p)) return;
  for (const line of readFileSync(p, "utf8").split("\n")) {
    const m = line.match(/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*"?([^"\n]*)"?\s*$/);
    if (!m) continue;
    const name = map[m[1]] ?? m[1];
    if (process.env[name] === undefined) process.env[name] = m[2];
  }
}

load(".config/coingecko/coingecko.env");
load(".config/rpcfast/env", { RPC_URL: "SOLANA_RPC_URL", RPC_TOKEN: "SOLANA_RPC_TOKEN" });
if (process.env.LANDED_NO_UPSTASH !== "1") load(".config/upstash/rekindle.env");

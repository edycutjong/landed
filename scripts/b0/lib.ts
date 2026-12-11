// B0 day-0 probe helpers. Every call here hits a live service; nothing is mocked.
// Credentials are read from the process env, or from the operator's ~/.config files by path.
// They are never written to disk, logged, or echoed.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";

function loadEnvFile(path: string): Record<string, string> {
  if (!existsSync(path)) return {};
  const out: Record<string, string> = {};
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const m = line.match(/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*"?([^"\n]*)"?\s*$/);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

const cfg = {
  ...loadEnvFile(join(homedir(), ".config/coingecko/coingecko.env")),
  ...loadEnvFile(join(homedir(), ".config/rpcfast/env")),
  ...process.env,
} as Record<string, string | undefined>;

export const CG_BASE = cfg.COINGECKO_BASE_URL ?? "https://pro-api.coingecko.com/api/v3";
const CG_KEY = cfg.COINGECKO_API_KEY;
const RPC_URL = cfg.SOLANA_RPC_URL ?? cfg.RPC_URL;
const RPC_TOKEN = cfg.SOLANA_RPC_TOKEN ?? cfg.RPC_TOKEN;
export const JUP_BASE = cfg.JUPITER_BASE_URL ?? "https://lite-api.jup.ag/swap/v1";

export const SOL_MINT = "So11111111111111111111111111111111111111112";
export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const USDT_MINT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Calls made by THIS process, per endpoint family. The account-wide /key delta is shared by 4 entries, so it is reported beside this count, never instead of it. */
export const callLog: { cg: number; cgByPath: Record<string, number>; rpc: number; jup: number } = {
  cg: 0,
  cgByPath: {},
  rpc: 0,
  jup: 0,
};

let lastCg = 0;
const CG_MIN_GAP_MS = 600; // <= 100 rpm for this entry (one key shared by 4 entries)

export interface Timed<T> {
  status: number;
  ms: number;
  bytes: number;
  body: T;
}

export async function cg<T = any>(path: string): Promise<Timed<T>> {
  if (!CG_KEY) throw new Error("COINGECKO_API_KEY missing (expected in env or ~/.config/coingecko/coingecko.env)");
  const wait = lastCg + CG_MIN_GAP_MS - Date.now();
  if (wait > 0) await sleep(wait);
  lastCg = Date.now();
  const family = path.split("?")[0].replace(/\/[1-9A-HJ-NP-Za-km-z]{32,44}(,[1-9A-HJ-NP-Za-km-z]{32,44})*/g, "/{addr}");
  callLog.cg++;
  callLog.cgByPath[family] = (callLog.cgByPath[family] ?? 0) + 1;
  const t0 = performance.now();
  const res = await fetch(CG_BASE + path, { headers: { "x-cg-pro-api-key": CG_KEY, accept: "application/json" } });
  const text = await res.text();
  const ms = Math.round(performance.now() - t0);
  let body: any;
  try {
    body = JSON.parse(text);
  } catch {
    body = { _raw: text.slice(0, 500) };
  }
  return { status: res.status, ms, bytes: text.length, body };
}

export async function rpc<T = any>(method: string, params: unknown[] = []): Promise<Timed<{ result?: T; error?: any }>> {
  if (!RPC_URL || !RPC_TOKEN) throw new Error("keyed RPC missing (RPC_URL/RPC_TOKEN in env or ~/.config/rpcfast/env)");
  callLog.rpc++;
  const t0 = performance.now();
  const res = await fetch(RPC_URL, {
    method: "POST",
    headers: { "content-type": "application/json", "x-token": RPC_TOKEN },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const text = await res.text();
  const ms = Math.round(performance.now() - t0);
  let body: any;
  try {
    body = JSON.parse(text);
  } catch {
    body = { error: { message: text.slice(0, 300) } };
  }
  return { status: res.status, ms, bytes: text.length, body };
}

export async function jup<T = any>(
  path: string,
  init?: RequestInit,
): Promise<Timed<T> & { rate: { limit?: string; remaining?: string; current?: string; reset?: string } }> {
  callLog.jup++;
  const t0 = performance.now();
  const res = await fetch(JUP_BASE + path, init);
  const text = await res.text();
  const ms = Math.round(performance.now() - t0);
  let body: any;
  try {
    body = JSON.parse(text);
  } catch {
    body = { _raw: text.slice(0, 300) };
  }
  const h = res.headers;
  return {
    status: res.status,
    ms,
    bytes: text.length,
    body,
    rate: {
      limit: h.get("x-ratelimit-limit") ?? undefined,
      remaining: h.get("x-ratelimit-remaining") ?? undefined,
      current: h.get("x-ratelimit-current") ?? undefined,
      reset: h.get("x-ratelimit-reset") ?? undefined,
    },
  };
}

export async function keyUsage(): Promise<{ used: number; remaining: number; rpm: number; credit: number } | null> {
  const r = await cg<any>("/key");
  callLog.cg--; // /key is the meter itself; it is not counted as a probe call
  callLog.cgByPath["/key"] = (callLog.cgByPath["/key"] ?? 1) - 1;
  if (r.status !== 200) return null;
  const b = r.body;
  return {
    used: b.api_key_current_total_monthly_calls ?? b.current_total_monthly_calls,
    remaining: b.current_remaining_monthly_calls,
    rpm: b.api_key_rate_limit_request_per_minute ?? b.rate_limit_request_per_minute,
    credit: b.api_key_monthly_call_credit ?? b.monthly_call_credit,
  };
}

export const BENCH_DIR = join(process.cwd(), "bench");
export function writeJson(name: string, data: unknown) {
  const p = join(BENCH_DIR, name);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify(data, null, 2) + "\n");
  console.log(`wrote bench/${name}`);
}
export function readJson<T = any>(name: string): T {
  return JSON.parse(readFileSync(join(BENCH_DIR, name), "utf8"));
}

export const today = () => new Date().toISOString().slice(0, 10);
export const nowIso = () => new Date().toISOString();

export function quantile(xs: number[], q: number): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const i = (s.length - 1) * q;
  const lo = Math.floor(i);
  const hi = Math.ceil(i);
  return s[lo] + (s[hi] - s[lo]) * (i - lo);
}

export const stripNet = (id: string) => id.replace(/^solana_/, "");

import { Connection } from "@solana/web3.js";
export function connection(): Connection {
  if (!RPC_URL || !RPC_TOKEN) throw new Error("keyed RPC missing");
  return new Connection(RPC_URL, { commitment: "confirmed", httpHeaders: { "x-token": RPC_TOKEN } });
}

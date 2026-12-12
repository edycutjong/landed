import { createHash } from "node:crypto";
import { redisPipeline } from "./upstash";
import { COUNTER_EPOCH, COUNTER_SINCE } from "./proof-meta";
import { TEAM_WALLETS } from "./team-wallets";

// 10-minute per-address scan cache. Keys are salted hashes ("landed:scan:<sha256>"), never raw addresses.
// Upstash first; on any failure an in-process Map (per server instance) — the response says which backend answered.
export const SCAN_TTL_SECONDS = 600;
const PREFIX = "landed:";

/** In production the salt must be a secret (LANDED_KEY_SALT); without it the shared store is not used at all. */
export const remoteAllowed = (): boolean => !!process.env.LANDED_KEY_SALT || process.env.NODE_ENV !== "production";

export function hashKey(kind: string, value: string): string {
  const salt = process.env.LANDED_KEY_SALT ?? "landed-dev-salt";
  return PREFIX + kind + ":" + createHash("sha256").update(salt + ":" + value).digest("hex").slice(0, 40);
}

type Entry<T> = { value: T; fetchedAt: string; expires: number };
const memory = new Map<string, Entry<unknown>>();

export interface Cached<T> {
  value: T;
  fetchedAt: string;
  backend: "upstash" | "memory";
}

export async function cacheGet<T>(kind: string, id: string, now = Date.now()): Promise<Cached<T> | null> {
  const key = hashKey(kind, id);
  const remote = remoteAllowed() ? await redisPipeline([["GET", key]]) : null;
  if (remote && typeof remote[0] === "string") {
    try {
      const e = JSON.parse(remote[0] as string) as { value: T; fetchedAt: string };
      return { value: e.value, fetchedAt: e.fetchedAt, backend: "upstash" };
    } catch {
      /* fall through to memory */
    }
  }
  const m = memory.get(key) as Entry<T> | undefined;
  if (m && m.expires > now) return { value: m.value, fetchedAt: m.fetchedAt, backend: "memory" };
  if (m) memory.delete(key);
  return null;
}

export async function cacheSet<T>(
  kind: string,
  id: string,
  value: T,
  fetchedAt: string,
  ttlSeconds = SCAN_TTL_SECONDS,
  now = Date.now(),
): Promise<"upstash" | "memory"> {
  const key = hashKey(kind, id);
  memory.set(key, { value, fetchedAt, expires: now + ttlSeconds * 1000 });
  if (memory.size > 500) memory.delete(memory.keys().next().value as string);
  const ok = remoteAllowed() ? await redisPipeline([["SET", key, JSON.stringify({ value, fetchedAt }), "EX", ttlSeconds]]) : null;
  return ok ? "upstash" : "memory";
}

const COUNT_SCANS = () => PREFIX + "count:scans:" + COUNTER_EPOCH;
const COUNT_WALLETS = () => PREFIX + "count:wallets:" + COUNTER_EPOCH;

export interface ScanCounter {
  scans: number;
  wallets: number;
  since: string;
}

/**
 * Scan counter for /proof: production scans only (the route gates that), epoch keys, and never for a wallet WE picked
 * (lib/team-wallets.ts). Returns null when Upstash is unreachable or the wallet is a team wallet: the page then says
 * so, never a made-up count. The wallet set is a HyperLogLog of salted hashes: no address is stored.
 */
export async function bumpScanCounter(address: string): Promise<ScanCounter | null> {
  if (!remoteAllowed() || TEAM_WALLETS.has(address)) return null;
  const r = await redisPipeline([
    ["INCR", COUNT_SCANS()],
    ["PFADD", COUNT_WALLETS(), hashKey("w", address)],
    ["PFCOUNT", COUNT_WALLETS()],
  ]);
  if (!r) return null;
  return { scans: Number(r[0]), wallets: Number(r[2]), since: COUNTER_SINCE };
}

/** Read-only view for the /proof page. null = the counter could not be read right now (the page says so). */
export async function readScanCounter(): Promise<ScanCounter | null> {
  if (!remoteAllowed()) return null;
  const r = await redisPipeline([["GET", COUNT_SCANS()], ["PFCOUNT", COUNT_WALLETS()]]);
  if (!r) return null;
  return { scans: Number(r[0] ?? 0), wallets: Number(r[1] ?? 0), since: COUNTER_SINCE };
}

export function _clearMemoryCache() {
  memory.clear();
}

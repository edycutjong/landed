import { createHash } from "node:crypto";
import { redisPipeline } from "./upstash";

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

/** Scan counter for /proof. Returns null when Upstash is unreachable: the page then says so, never a made-up count. */
export async function bumpScanCounter(address: string): Promise<{ scans: number; wallets: number } | null> {
  if (!remoteAllowed()) return null;
  const r = await redisPipeline([
    ["INCR", PREFIX + "count:scans"],
    ["PFADD", PREFIX + "count:wallets", hashKey("w", address)],
    ["PFCOUNT", PREFIX + "count:wallets"],
  ]);
  if (!r) return null;
  return { scans: Number(r[0]), wallets: Number(r[2]) };
}

export function _clearMemoryCache() {
  memory.clear();
}

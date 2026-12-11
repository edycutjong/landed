// Minimal Upstash Redis REST client (server-only). Used for the scan cache, the scan counter and the cross-instance
// CoinGecko rate budget, under the key prefix "landed:" with salted-hash keys only. Every failure returns null:
// callers fall back to in-process state and say so — they never invent a value.
export type RedisCmd = (string | number)[];

function config(): { url: string; token: string } | null {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  return url && token ? { url: url.replace(/\/$/, ""), token } : null;
}

export const upstashConfigured = (): boolean => config() !== null;

export async function redisPipeline(cmds: RedisCmd[], timeoutMs = 2500): Promise<unknown[] | null> {
  const c = config();
  if (!c) return null;
  try {
    const res = await fetch(`${c.url}/pipeline`, {
      method: "POST",
      headers: { authorization: `Bearer ${c.token}`, "content-type": "application/json" },
      body: JSON.stringify(cmds),
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { result?: unknown; error?: string }[];
    if (!Array.isArray(body) || body.some((r) => r && typeof r === "object" && "error" in r && r.error)) return null;
    return body.map((r) => r.result);
  } catch {
    return null;
  }
}

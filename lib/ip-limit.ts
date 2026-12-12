// Per-network request budget for the routes that spend the shared CoinGecko key (/api/scan, /api/deepen,
// /api/sell/build), the heavy RPC reads (/api/reclaim/build, /api/token-accounts) and the Jupiter route checks
// (/api/quote). Fixed 10-minute windows counted in Upstash under salted-hash keys (the IP itself is never stored);
// an in-process Map when Upstash is unreachable. Sized so a judge scanning 20+ wallets in ten minutes never meets it
// and a script looping the routes does (a2a r03: the design promised a per-IP limit the code did not have).
import { hashKey, remoteAllowed } from "./scan-cache";
import { redisPipeline } from "./upstash";

export const IP_WINDOW_S = 600;
/** Requests per IP per 10 minutes. A scan is 1 scan + 1 deepen (cg) + 1 token-accounts (rpc) + up to 30 quotes. */
export const IP_LIMITS = { cg: 60, rpc: 40, quote: 600 } as const;
export type IpBucket = keyof typeof IP_LIMITS;

const memory = new Map<string, { n: number; until: number }>();

/** Vercel sets x-real-ip / x-forwarded-for itself (client-sent values are overwritten). No header: local dev or tests. */
export function clientIp(req: Request): string | null {
  const real = req.headers.get("x-real-ip")?.trim();
  if (real) return real;
  const first = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return first || null;
}

export type IpVerdict = { ok: true } | { ok: false; retryAfterS: number; plain: string };

export async function ipAllowed(req: Request, bucket: IpBucket, now = Date.now()): Promise<IpVerdict> {
  const ip = clientIp(req);
  if (!ip) return { ok: true };
  const win = Math.floor(now / 1000 / IP_WINDOW_S);
  const key = hashKey(`ip:${bucket}:${win}`, ip);
  const retryAfterS = Math.max(1, (win + 1) * IP_WINDOW_S - Math.floor(now / 1000));
  let n: number | null = null;
  if (remoteAllowed()) {
    const r = await redisPipeline([
      ["INCR", key],
      ["EXPIRE", key, IP_WINDOW_S + 60],
    ]);
    if (r) n = Number(r[0]);
  }
  if (n === null) {
    const m = memory.get(key);
    n = m && m.until > now ? m.n + 1 : 1;
    memory.set(key, { n, until: (win + 1) * IP_WINDOW_S * 1000 });
    if (memory.size > 5000) memory.delete(memory.keys().next().value as string);
  }
  if (n <= IP_LIMITS[bucket]) return { ok: true };
  return {
    ok: false,
    retryAfterS,
    plain: `Too many requests from your network in the last ten minutes (this app shares one CoinGecko key with others). Try again in ${Math.ceil(retryAfterS / 60)} min.`,
  };
}

/** Tests only. */
export function _clearIpMemory() {
  memory.clear();
}

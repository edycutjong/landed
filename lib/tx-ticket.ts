// Server-side tickets that bind an app transaction to what the server built and checked, without storing anything.
//
//   build ticket : HMAC(message bytes, expectations)  — issued by /api/sell/build and /api/reclaim/build
//   sim ticket   : HMAC("simulated-ok", message bytes, expectations) — issued by /api/simulate only when the simulation
//                  succeeded AND the invariant check (I2 for a Sell, I1 for a Reclaim) passed
//
// /api/send broadcasts a signed transaction only when its message bytes carry a valid sim ticket (I3: nothing that was
// not simulated and checked is broadcast). If the wallet changed the message while signing, the signed bytes are
// simulated and checked again and refused on any failure. The browser can neither edit the expectations nor reuse a
// ticket for other bytes: both are inside the MAC.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export interface SellExpectJson {
  kind: "sell";
  owner: string;
  inputMint: string;
  maxDebit: string;
  outputMint: string;
  minOut: string;
  feeLamports: string;
  closesInput: string | null;
  // carried for the receipt only (display + delta), never used by a check
  outDecimals: number;
  predictedOut: string | null;
  routeQuoteOut: string | null;
  outPriceUsd: number | null;
  priceFetchedAt: string | null;
}

export interface ReclaimExpectJson {
  kind: "reclaim";
  owner: string;
  planned: string[];
  feeLamports: string;
  /** Sum of the planned accounts' lamports at the fresh read (what should come back). */
  lamports: string;
}

export type ExpectJson = SellExpectJson | ReclaimExpectJson;

/** A ticket outlives its blockhash (~60–90 s) so a slow wallet prompt still reaches /api/send, which then reports an
 * expired blockhash in plain words; past 5 minutes the ticket itself is refused. */
export const TICKET_TTL_MS = 5 * 60 * 1000;

let devSecret: Buffer | null = null;
let derived: { from: string; key: Buffer } | null = null;
/** The MAC key: its own purpose-bound key derived from LANDED_TICKET_SECRET (or the cache salt), never the salt itself. */
function secret(): Buffer {
  const s = process.env.LANDED_TICKET_SECRET ?? process.env.LANDED_KEY_SALT;
  if (s) {
    if (derived?.from !== s) derived = { from: s, key: createHmac("sha256", s).update("landed-tx-ticket-key-v1").digest() };
    return derived.key;
  }
  // any Vercel deployment (production or preview) runs on several isolates: a per-process secret would 403 at random
  if (process.env.VERCEL) throw new Error("LANDED_KEY_SALT is not set: refusing to issue transaction tickets");
  devSecret ??= randomBytes(32); // local dev: per-process secret (tickets die with the process)
  return devSecret;
}

/** Canonical JSON: keys sorted at every level, so the MAC does not depend on the order the browser sends them in. */
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object")
    return `{${Object.keys(v as Record<string, unknown>)
      .sort()
      .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  return JSON.stringify(v ?? null);
}

function mac(purpose: "build" | "sim", messageB64: string, expect: ExpectJson, exp: number): string {
  return createHmac("sha256", secret()).update(`landed-tx-v1|${purpose}|${exp}|${messageB64}|${canonical(expect)}`).digest("base64url");
}

export interface Ticket {
  exp: number;
  mac: string;
}

export function issue(purpose: "build" | "sim", messageB64: string, expect: ExpectJson, now = Date.now()): Ticket {
  const exp = now + TICKET_TTL_MS;
  return { exp, mac: mac(purpose, messageB64, expect, exp) };
}

/** `graceMs` accepts a ticket that expired up to that long ago (the receipt route only reads the chain). */
export function verify(purpose: "build" | "sim", messageB64: string, expect: ExpectJson, t: Ticket | null | undefined, now = Date.now(), graceMs = 0): boolean {
  if (!t || typeof t.mac !== "string" || typeof t.exp !== "number" || t.exp + graceMs < now || t.exp > now + TICKET_TTL_MS) return false;
  const want = Buffer.from(mac(purpose, messageB64, expect, t.exp));
  const got = Buffer.from(t.mac);
  return want.length === got.length && timingSafeEqual(want, got);
}

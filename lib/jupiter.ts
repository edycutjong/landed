// Jupiter quote + swap-instructions (keyless lite API, K0: 100 requests per window, 50-quote burst → 0 × 429).
// One limiter for the whole process; the B3 route check and the B4 Sell sheet reuse it.
// Never sets `platformFeeBps` or `feeAccount`: this app takes no fee (I2), and `assertNoPlatformFee` refuses a quote
// that carries one anyway.
import { LimiterBusyError, SlidingWindowLimiter } from "./limiter";

export const JUP_BASE = process.env.JUPITER_BASE_URL ?? "https://lite-api.jup.ag/swap/v1";
export const JUP_RPM = 50; // half of the measured window, leaving room for other apps on the same IP
const limiter = new SlidingWindowLimiter(JUP_RPM, 60_000);

export interface JupQuote {
  inputMint: string;
  outputMint: string;
  inAmount: string;
  outAmount: string;
  otherAmountThreshold: string;
  swapMode: string;
  slippageBps: number;
  platformFee?: { amount?: string; feeBps?: number } | null;
  priceImpactPct?: string;
  routePlan: Array<{ swapInfo: { ammKey: string; label?: string; inputMint: string; outputMint: string; inAmount: string; outAmount: string }; percent?: number }>;
  contextSlot?: number;
  [k: string]: unknown;
}

export interface JupInstruction {
  programId: string;
  accounts: Array<{ pubkey: string; isSigner: boolean; isWritable: boolean }>;
  data: string; // base64
}

export interface JupSwapInstructions {
  computeBudgetInstructions?: JupInstruction[];
  setupInstructions?: JupInstruction[];
  swapInstruction: JupInstruction;
  cleanupInstruction?: JupInstruction | null;
  otherInstructions?: JupInstruction[];
  addressLookupTableAddresses?: string[];
  [k: string]: unknown;
}

export class JupiterError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string | null,
  ) {
    super(message);
  }
}

/** Longest wait for a Jupiter slot inside a request (the routes have a 60 s limit): past it the check is "unavailable". */
export const JUP_MAX_WAIT_MS = 8_000;

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  try {
    await limiter.acquire(JUP_MAX_WAIT_MS);
  } catch (e) {
    if (e instanceof LimiterBusyError) throw new JupiterError("this app's Jupiter rate share is spent for this minute", 429, "LOCAL_RATE_LIMIT");
    throw e;
  }
  const res = await fetch(JUP_BASE + path, init);
  const text = await res.text();
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new JupiterError(`jupiter ${path.split("?")[0]} returned non-JSON (${res.status})`, res.status, null);
  }
  if (!res.ok) {
    const b = body as { error?: string; errorCode?: string };
    throw new JupiterError(`jupiter ${path.split("?")[0]} ${res.status}: ${b.error ?? text.slice(0, 160)}`, res.status, b.errorCode ?? null);
  }
  return body as T;
}

export async function quote(p: { inputMint: string; outputMint: string; amount: string | bigint; slippageBps: number }): Promise<JupQuote> {
  const q = await call<JupQuote>(
    `/quote?inputMint=${p.inputMint}&outputMint=${p.outputMint}&amount=${p.amount.toString()}&slippageBps=${p.slippageBps}&swapMode=ExactIn`,
  );
  assertNoPlatformFee(q);
  return q;
}

export async function swapInstructions(q: JupQuote, user: string, opts: { wrapAndUnwrapSol: boolean }): Promise<JupSwapInstructions> {
  assertNoPlatformFee(q);
  return call<JupSwapInstructions>(`/swap-instructions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    // no feeAccount, no platform fee; dynamic CU limit so the priority fee is bounded by a measured limit
    body: JSON.stringify({ quoteResponse: q, userPublicKey: user, wrapAndUnwrapSol: opts.wrapAndUnwrapSol, dynamicComputeUnitLimit: true }),
  });
}

/** I2: no platform fee on the route. A quote carrying a non-zero platform fee is refused, never built. */
export function assertNoPlatformFee(q: Pick<JupQuote, "platformFee">): void {
  const f = q.platformFee;
  if (f && ((f.amount !== undefined && f.amount !== "0") || (f.feeBps !== undefined && f.feeBps !== 0))) {
    throw new Error(`refused: the quote carries a platform fee (${JSON.stringify(f)}); this app never takes one`);
  }
}

/** The pools the route actually goes through (routePlan ammKeys), in order. */
export const routePools = (q: Pick<JupQuote, "routePlan">): string[] => q.routePlan.map((r) => r.swapInfo.ammKey);

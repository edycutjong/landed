// Real mainnet receipts for /proof: every receipts/*.receipt.json whose transaction really was a fill. A signature is
// listed only if it has the shape of a real one, the record says it landed, and it is not an E2E fixture (those start
// "E2EE2E…" and live in e2e/ and fixtures/, never receipts/). Planned-but-unsent files (K3-PLAN.md, *.plan.json) have no
// signature and are not read.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { USDC_MINT, WSOL_MINT } from "./mints";

const labelOf = (mint: unknown): string | null => (typeof mint !== "string" ? null : mint === USDC_MINT ? "USDC" : mint === WSOL_MINT ? "SOL" : `${mint.slice(0, 4)}…`);

export interface ProofReceipt {
  kind: "sell" | "reclaim";
  signature: string;
  file: string;
  owner: string | null;
  /** UI amount of the output token that landed (SOL for a reclaim) */
  landedUi: number | null;
  /** what that amount is: USDC, SOL or a shortened mint */
  outLabel: string | null;
  /** raw-unit prediction, when one was written first */
  predictedOut: string | null;
  deltaPct: number | null;
  k3Pass: boolean | null;
  closed: number | null;
  time: string | null;
}

const SIG = /^[1-9A-HJ-NP-Za-km-z]{86,90}$/;
export const isRealSignature = (s: unknown): s is string => typeof s === "string" && SIG.test(s) && !s.startsWith("E2E");
/** Solscan link for a validated signature only; anything else links to the explorer home, never to a stored string. */
export const explorerUrl = (sig: string) => (isRealSignature(sig) ? `https://solscan.io/tx/${encodeURIComponent(sig)}` : "https://solscan.io/");

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- receipt files are parsed JSON of several generations; every field is type-checked where read
type Rec = Record<string, any>;

function fromSell(r: Rec, file: string): ProofReceipt[] {
  if (!isRealSignature(r.signature) || r.fill !== true) return [];
  return [
    {
      kind: "sell",
      signature: r.signature,
      file,
      owner: typeof r.owner === "string" ? r.owner : null,
      landedUi: typeof r.landedOutUi === "number" ? r.landedOutUi : null,
      outLabel: labelOf(r.outMint),
      predictedOut: typeof r.predictedOut === "string" ? r.predictedOut : null,
      deltaPct: typeof r.deltaPct === "number" ? r.deltaPct : null,
      k3Pass: r.k3 && typeof r.k3.pass === "boolean" ? r.k3.pass : null,
      closed: null,
      time: typeof r.time === "string" ? r.time : null,
    },
  ];
}

function fromReclaim(r: Rec, file: string): ProofReceipt[] {
  const out: ProofReceipt[] = [];
  for (const e of Array.isArray(r.receipts) ? (r.receipts as Rec[]) : []) {
    const rc = e.receipt as Rec | null | undefined;
    if (!isRealSignature(e.signature) || !rc || rc.fill !== true) continue;
    out.push({
      kind: "reclaim",
      signature: e.signature,
      file,
      owner: typeof rc.owner === "string" ? rc.owner : null,
      landedUi: typeof rc.landedOutUi === "number" ? rc.landedOutUi : null,
      outLabel: "SOL",
      predictedOut: typeof rc.predictedOut === "string" ? rc.predictedOut : null,
      deltaPct: typeof rc.deltaPct === "number" ? rc.deltaPct : null,
      k3Pass: null,
      closed: Array.isArray(e.accounts) ? e.accounts.length : null,
      time: typeof rc.time === "string" ? rc.time : null,
    });
  }
  return out;
}

export function loadReceipts(dir: string): ProofReceipt[] {
  let files: string[] = [];
  try {
    files = readdirSync(dir).filter((f) => f.endsWith(".receipt.json")).sort();
  } catch {
    return [];
  }
  const out: ProofReceipt[] = [];
  for (const f of files) {
    try {
      const r = JSON.parse(readFileSync(join(dir, f), "utf8")) as Rec;
      out.push(...(Array.isArray(r.receipts) ? fromReclaim(r, f) : fromSell(r, f)));
    } catch {
      /* an unreadable file is not a receipt */
    }
  }
  const seen = new Set<string>();
  return out.filter((r) => (seen.has(r.signature) ? false : (seen.add(r.signature), true)));
}

export const receiptsDir = () => join(process.cwd(), "receipts");

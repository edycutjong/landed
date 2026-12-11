// K3 is ONE real fill (build-plan "K2 and K3"). Before a `--send --plan k3`, the CLI reads what receipts/ already holds:
// a K3 fill that landed, or a K3 sell that was broadcast but never got a receipt (e.g. confirmation timed out and the
// wallet no longer holds PEPE — a re-run would otherwise move on to the fallback mint and make a second fill).
// A transaction that failed on chain is not a fill and does not block a retry.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface K3Record {
  file: string;
  json: { sent?: { signature: string; at: string } | null; fill?: boolean; signature?: string };
}

/** null = clear to send; otherwise the reason (with the recovery command) the CLI prints before refusing. */
export function k3SendBlocker(records: K3Record[]): string | null {
  const receipts = records.filter((r) => r.file.endsWith(".receipt.json"));
  const filled = receipts.find((r) => r.json.fill === true);
  if (filled) return `K3 already ran: ${filled.json.signature} (${filled.file}). K3 is a single fill; later sells are not K3.`;
  for (const p of records.filter((r) => r.file.endsWith(".plan.json") && r.json.sent?.signature)) {
    const rf = p.file.replace(/\.plan\.json$/, ".receipt.json");
    if (!receipts.some((r) => r.file === rf)) {
      return `a K3 sell was signed for broadcast (${p.json.sent!.signature}) but has no receipt yet. Check it first: npx tsx scripts/receipt.ts ${p.json.sent!.signature} --prediction ${p.file} (it writes a receipt — a fill, a failed transaction, or "never landed" once its blockhash expired — and that unblocks this)`;
    }
  }
  return null;
}

export function readK3Records(receiptsDir: string): K3Record[] {
  if (!existsSync(receiptsDir)) return [];
  return readdirSync(receiptsDir)
    .filter((f) => /^k3-.*\.(plan|receipt)\.json$/.test(f))
    .map((f) => {
      try {
        return { file: `receipts/${f}`, json: JSON.parse(readFileSync(join(receiptsDir, f), "utf8")) };
      } catch (e) {
        throw new Error(`receipts/${f} is not valid JSON (${(e as Error).message}); inspect it before sending — the K3 guard cannot tell whether a K3 already ran`);
      }
    });
}

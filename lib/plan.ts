// Reads a pre-registered fill plan (receipts/K3-PLAN.md, receipts/MATERIAL-PLAN.md) without changing it: the plans
// were committed before any fill, so the CLI parses the committed markdown and records the file's sha256 beside the
// prediction. A table row with a backticked mint and a backticked pool is a candidate, in file order.
import { createHash } from "node:crypto";

export interface PlanCandidate {
  order: number;
  symbol: string;
  mint: string;
  pool: string;
  exit: string;
  row: string;
}

export interface Plan {
  kind: "k3" | "material";
  sha256: string;
  candidates: PlanCandidate[];
  /** MATERIAL-PLAN.md's rule, quoted from the file (the selector implements exactly this). */
  rule: string | null;
}

const B58 = /`([1-9A-HJ-NP-Za-km-z]{32,44})`/g;

export function parsePlan(md: string, kind: Plan["kind"]): Plan {
  const candidates: PlanCandidate[] = [];
  for (const line of md.split("\n")) {
    if (!line.trim().startsWith("|")) continue;
    const keys = [...line.matchAll(B58)].map((m) => m[1]);
    if (keys.length < 2) continue;
    const cells = line.split("|").map((c) => c.trim());
    const mintCell = cells.findIndex((c) => c.includes(keys[0]));
    candidates.push({
      order: candidates.length + 1,
      symbol: cells[mintCell - 1]?.replace(/[*`]/g, "") ?? "?",
      mint: keys[0],
      pool: keys[1],
      exit: cells[mintCell + 3] ?? "?", // both plan tables: mint | class · dex | pool | exit
      row: line.trim(),
    });
  }
  const rule = md.match(/^>\s*"(.+)"\s*$/m)?.[1] ?? null;
  return { kind, sha256: createHash("sha256").update(md).digest("hex"), candidates, rule };
}

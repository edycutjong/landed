// A failed simulation, in plain words, and whether the failure belongs to the TOKEN (it cannot move: frozen account,
// non-transferable mint) — that turns the row into Stuck "cannot be transferred or sold" — or to the moment (price
// moved, no SOL for the fee, expired blockhash), which leaves the row as it was. Matched on the program logs and the
// error shape the RPC returns; anything unrecognised is "generic" and quoted, never guessed at.
import type { SimulationOutcome } from "./types";

const TOKEN_PROGRAMS = "(?:TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA|TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb)";
const TOKEN_SPECIFIC: Array<[RegExp, string]> = [
  [/Error: Account is frozen/i, "the token account is frozen by the token's issuer"],
  [new RegExp(`Program ${TOKEN_PROGRAMS} failed: custom program error: 0x11\\b`), "the token account is frozen by the token's issuer"],
  [/Error: Transfer is disabled for this mint/i, "this token cannot be transferred (non-transferable mint)"],
  [/NonTransferable/i, "this token cannot be transferred (non-transferable mint)"],
];
const MOMENT: Array<[RegExp, string]> = [
  [/custom program error: 0x1771\b|SlippageToleranceExceeded/i, "the price moved past your slippage limit since the quote; refresh the quote or raise the limit"],
  [/insufficient (?:lamports|funds)|InsufficientFundsForFee|\bAccountNotFound\b/i, "this wallet does not have enough SOL to pay the network fee"],
  [/BlockhashNotFound/i, "the transaction expired before it was simulated; refresh"],
];

export interface PlainOutcome extends SimulationOutcome {
  /** One plain sentence for the sheet. */
  plain: string;
}

export function classifySimulation(err: unknown, logs: readonly string[]): PlainOutcome {
  if (err === null || err === undefined) return { kind: "ok", plain: "Simulation passed" };
  const errText = typeof err === "string" ? err : JSON.stringify(err);
  const hay = [...logs, errText].join("\n");
  for (const [re, plain] of TOKEN_SPECIFIC) if (re.test(hay)) return { kind: "token-specific", message: errText, plain };
  for (const [re, plain] of MOMENT) if (re.test(hay)) return { kind: "generic", message: errText, plain };
  return { kind: "generic", message: errText, plain: `the simulation failed (${errText.slice(0, 160)})` };
}

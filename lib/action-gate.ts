// I7 and I3 as pure functions, so the gate the buttons read is the gate the tests check.
//
//   I7  Sell and Reclaim are enabled only when the connected wallet equals the scanned address; otherwise "Watch-only".
//   I3  the Sign button is enabled only after a simulation of exactly the bytes to be signed succeeded and its invariant
//       check passed, while the transaction is still fresh.
import { short } from "./format";

/** Slippage limits offered in the app (bps). 200 is the CLIs' default (P1d). */
export const SLIPPAGE_CHOICES = [50, 100, 200, 300, 500] as const;
export const DEFAULT_SLIPPAGE_BPS = 200;
/** Reclaim accounts per app round, largest deposits first: keeps the build + parallel simulation within a few seconds. */
export const RECLAIM_APP_MAX = 130;

/** One rule for "this row can be sold here", read by the Sell button AND by /api/sell/build (a2a r03: the server built
 * tickets for rows the slip shows as unsellable): an exit asset to sell into, not Stuck, and a CoinGecko price. */
export function sellable(a: { outputMint?: string | null; bucket?: string | null; excludedReason?: string | null }): boolean {
  return !!a.outputMint && a.bucket !== "stuck" && a.excludedReason !== "unpriced";
}

export type Gate =
  | { kind: "none"; canAct: false; text: string }
  | { kind: "other"; canAct: false; text: string; connected: string }
  | { kind: "match"; canAct: true; text: string; connected: string };

export function actionGate(scanned: string, connected: string | null | undefined): Gate {
  if (!connected) return { kind: "none", canAct: false, text: `Watch-only: connect ${short(scanned)} to act` };
  if (connected !== scanned)
    return { kind: "other", canAct: false, connected, text: `Watch-only: the connected wallet ${short(connected)} is not ${short(scanned)}` };
  return { kind: "match", canAct: true, connected, text: `Connected: ${short(scanned)}` };
}

export interface SignState {
  gate: Pick<Gate, "canAct">;
  /** base64 of the message the wallet will be asked to sign */
  messageB64: string | null;
  sim: null | {
    /** base64 of the message that was simulated */
    messageB64: string;
    ok: boolean;
    checkOk: boolean;
  };
  /** ms epoch after which the blockhash may be gone */
  expiresAt: number | null;
  busy: boolean;
}

export type SignVerdict = { ok: true } | { ok: false; why: string };

export function canSign(s: SignState, now = Date.now()): SignVerdict {
  if (!s.gate.canAct) return { ok: false, why: "watch-only" };
  if (s.busy) return { ok: false, why: "working" };
  if (!s.messageB64) return { ok: false, why: "nothing built yet" };
  if (!s.sim) return { ok: false, why: "not simulated yet" };
  if (s.sim.messageB64 !== s.messageB64) return { ok: false, why: "the simulated transaction is not the one to sign" };
  if (!s.sim.ok) return { ok: false, why: "the simulation failed" };
  if (!s.sim.checkOk) return { ok: false, why: "the safety check on the simulated balances failed" };
  if (s.expiresAt !== null && now >= s.expiresAt) return { ok: false, why: "expired: refresh" };
  return { ok: true };
}

// One Sell, built and checked the same way for the CLI (scripts/sell-cli.ts) and the app (/api/sell/build): the fresh
// prediction (lib/sell-appraisal.ts) → Jupiter swap-instructions → lib/build-tx.ts → simulateTransaction → I2.
// One Reclaim the same way for scripts/reclaim-cli.ts and /api/reclaim/build: a fresh RPC read (I1) → batches → each
// batch simulated and checked; a failing batch is bisected until the account that refuses is named.
import { AddressLookupTableAccount, Connection, PublicKey, VersionedTransaction, type MessageV0 } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import {
  buildCloseTxs,
  buildSwapTx,
  checkCloses,
  checkI2,
  defaultWrapAndUnwrap,
  maxFeeLamports,
  simulateWithSnapshot,
  type BuiltTx,
  type I1Report,
  type I2Expect,
  type I2Report,
  type SimResult,
} from "./build-tx";
import { swapInstructions } from "./jupiter";
import { WSOL_MINT } from "./mints";
import { planReclaim, readTokenAccounts, type ReclaimPlan } from "./reclaim";
import { readHolding, type SellPrediction } from "./sell-appraisal";

export interface PreparedSell {
  built: BuiltTx;
  sim: SimResult;
  expect: I2Expect;
  i2: I2Report;
  wrapAndUnwrapSol: boolean;
}

export interface BuiltSell {
  built: BuiltTx;
  expect: I2Expect;
  wrapAndUnwrapSol: boolean;
}

/**
 * Build the swap for a prediction (no simulation): the app returns these bytes to the browser, which asks for the
 * simulation of exactly them before the Sign button is enabled (I3). Throws when the transaction cannot be built at all
 * (no route quote, holding outside the associated account, oversize).
 */
export async function buildSell(conn: Connection, pred: SellPrediction, o: { fraction: number; noClose?: boolean; unwrap?: boolean }): Promise<BuiltSell> {
  const a = pred.appraisal;
  if (!pred.quote || !a.outputMint) throw new Error(!pred.quote ? "no route quote at this size" : "no exit asset for this token");
  const owner = pred.owner;
  const ata = getAssociatedTokenAddressSync(new PublicKey(pred.mint), new PublicKey(owner), false, new PublicKey(pred.holding.program)).toBase58();
  if (pred.holding.account !== ata) throw new Error(`the holding sits in ${pred.holding.account}, not the associated account ${ata}; Jupiter debits the associated account — move the tokens first`);
  const holdsWsol = a.outputMint === WSOL_MINT ? !!(await readHolding(conn, owner, WSOL_MINT)) : false;
  const wrapAndUnwrapSol = o.unwrap ?? defaultWrapAndUnwrap(a.outputMint, holdsWsol);
  const closeInput = o.fraction === 1 && !o.noClose ? { account: pred.holding.account, program: pred.holding.program } : undefined;
  const ixs = await swapInstructions(pred.quote, owner, { wrapAndUnwrapSol });
  let built = await buildSwapTx(conn, { owner, quote: pred.quote, ixs, closeInput });
  if (built.closesInput) {
    // a2a r03: closeAccount fails on anything left in the account (Token-2022 withheld fees, a balance that moved), and
    // that would revert the whole sale. Probe once; if the CLOSE is what fails, sell without it and leave it to Reclaim.
    const probe = await conn.simulateTransaction(built.tx, { sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" });
    const err = probe.value.err as { InstructionError?: [number, unknown] } | null;
    const closeIndex = built.tx.message.compiledInstructions.length - 1;
    if (err?.InstructionError && err.InstructionError[0] === closeIndex) {
      built = await buildSwapTx(conn, { owner, quote: pred.quote, ixs, blockhash: { blockhash: built.blockhash, lastValidBlockHeight: built.lastValidBlockHeight } });
      built.closeSkipped = `closing the emptied account would fail in this transaction (${JSON.stringify(err.InstructionError[1]).slice(0, 80)}); the sale goes ahead and the empty account is left to Reclaim`;
    }
  }
  const expect: I2Expect = {
    owner,
    inputMint: pred.mint,
    maxDebit: BigInt(pred.amountInRaw),
    outputMint: a.outputMint,
    minOut: BigInt(pred.quote.otherAmountThreshold),
    feeLamports: maxFeeLamports(built.tx.message as MessageV0),
    closesInput: built.closesInput ? pred.holding.account : undefined,
  };
  return { built, expect, wrapAndUnwrapSol };
}

/** Simulate a built (or signed) swap and run I2 on the simulated post-balances. */
export async function simulateSell(conn: Connection, tx: VersionedTransaction, alts: AddressLookupTableAccount[], expect: I2Expect, o: { replaceBlockhash: boolean }) {
  const sim = await simulateWithSnapshot(conn, tx, alts, o);
  return { sim, i2: checkI2(sim.snapshot, { ...expect, feeLamports: sim.feeLamports }) };
}

/**
 * Build and simulate in one step (the CLIs). `replaceBlockhash: false` simulates the exact bytes that will be signed
 * (--send); `true` is for simulate-only runs. A failed simulation is returned, never thrown, so the caller can show why.
 */
export async function prepareSell(
  conn: Connection,
  pred: SellPrediction,
  o: { fraction: number; noClose?: boolean; unwrap?: boolean; replaceBlockhash: boolean },
): Promise<PreparedSell> {
  const { built, expect, wrapAndUnwrapSol } = await buildSell(conn, pred, o);
  const { sim, i2 } = await simulateSell(conn, built.tx, built.lookupTables, expect, { replaceBlockhash: o.replaceBlockhash });
  return { built, sim, expect: { ...expect, feeLamports: sim.feeLamports }, i2, wrapAndUnwrapSol };
}

/** Simulate one Reclaim batch (built or signed) and run I1 on the simulated post-state. */
export async function simulateReclaim(conn: Connection, tx: VersionedTransaction, owner: string, planned: string[], o: { replaceBlockhash: boolean }) {
  const sim = await simulateWithSnapshot(conn, tx, [], o);
  return { sim, i1: checkCloses(sim.snapshot, owner, planned, sim.feeLamports) };
}

export interface ReclaimBatch {
  tx: BuiltTx["tx"];
  bytes: number;
  accounts: string[];
  sim: SimResult;
  i1: I1Report;
}

export interface PreparedReclaim {
  plan: ReclaimPlan;
  /** Token accounts the fresh RPC read returned (Token + Token-2022). */
  accountsRead: number;
  chosen: ReclaimPlan["closable"];
  batches: ReclaimBatch[];
  refused: Array<{ account: string; error: unknown }>;
  blockhash: string;
  lastValidBlockHeight: number;
}

/** Fresh read → plan → batches, each simulated and I1-checked; failing batches bisected to name the refusing account.
 * `max` caps the accounts taken (largest deposits first, the plan's order); `concurrency` simulations run at once. */
export async function prepareReclaim(conn: Connection, owner: string, o: { max?: number; replaceBlockhash: boolean; concurrency?: number }): Promise<PreparedReclaim> {
  const accounts = await readTokenAccounts(conn, owner);
  const plan = planReclaim(owner, accounts);
  const chosen = plan.closable.slice(0, o.max !== undefined && Number.isFinite(o.max) ? o.max : undefined);
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
  const program = new Map(chosen.map((c) => [c.account, c.program]));
  const order = new Map(chosen.map((c, i) => [c.account, i]));
  const batches: ReclaimBatch[] = [];
  const refused: PreparedReclaim["refused"] = [];
  const queue = chosen.length ? buildCloseTxs(owner, chosen, blockhash).map((b) => b.accounts) : [];
  let inflight = 0;
  const worker = async () => {
    for (;;) {
      const accs = queue.shift();
      if (!accs) {
        if (inflight === 0) return;
        await new Promise((r) => setTimeout(r, 15));
        continue;
      }
      inflight++;
      try {
        const [b] = buildCloseTxs(owner, accs.map((x) => ({ account: x, program: program.get(x)! })), blockhash);
        const sim = await simulateWithSnapshot(conn, b.tx, [], { replaceBlockhash: o.replaceBlockhash });
        const i1 = checkCloses(sim.snapshot, owner, accs, sim.feeLamports);
        if (sim.ok && i1.ok) batches.push({ ...b, sim, i1 });
        else if (accs.length === 1) refused.push({ account: accs[0], error: sim.ok ? i1.violations : sim.err });
        else queue.push(accs.slice(0, Math.ceil(accs.length / 2)), accs.slice(Math.ceil(accs.length / 2)));
      } finally {
        inflight--;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, o.concurrency ?? 4) }, worker));
  batches.sort((x, y) => order.get(x.accounts[0])! - order.get(y.accounts[0])!);
  return { plan, accountsRead: accounts.length, chosen, batches, refused, blockhash, lastValidBlockHeight };
}

// reclaim-cli — close a wallet's empty token accounts and return their lamports to it. Plans from a fresh RPC read (I1),
// builds batches of closeAccount (≤ 26 per transaction, ≤ 1,232 bytes), simulates each with pre/post snapshots and
// checks on the simulated post-state that exactly the planned accounts closed and every lamport came back to the
// signer (Δ = −fee). A batch that fails simulation is split in half until the failing account is isolated and named.
//
//   SIMULATE (default; any public wallet, nothing signed, no key read):
//     npx tsx scripts/reclaim-cli.ts --owner <wallet> [--max 52]
//   SEND (the human, own key outside this repo):
//     npx tsx scripts/reclaim-cli.ts --send --keyfile ~/.config/landed/landed-demo.json [--max 26] [--yes]
//
// Options: --owner · --max <n> accounts (default all) · --send --keyfile <path> [--yes] [--no-commit] · --out <dir>
// · --record-fixture <name> (simulate only: the first batch's snapshot → fixtures/simulate/<name>.json)
import "./env";
import { join } from "node:path";
import { PublicKey, type Keypair, type VersionedTransaction } from "@solana/web3.js";
import { rpcConnection } from "../lib/pool-fee-rpc";
import { planReclaim, readTokenAccounts } from "../lib/reclaim";
import { buildCloseTxs, simulateWithSnapshot, checkCloses, assertSafeToSign, type SimResult, type I1Report } from "../lib/build-tx";
import { snapshotToJson } from "../lib/received";
import { buildReceipt } from "../lib/receipt";
import { loadKeyfile, repoRoot } from "../lib/keyfile";
import { base58Encode } from "../lib/base58";
import { parseArgs, rejectUnknown, stamp, writeOut, gitCommit, gitPush, confirmTyped, confirmHelp, fail } from "./cli-util";

const VALUED = ["owner", "max", "keyfile", "out", "record-fixture"];
const FLAGS = ["send", "yes", "no-commit"];

type Batch = { tx: VersionedTransaction; bytes: number; accounts: string[]; sim: SimResult; i1: I1Report };

async function main() {
  const args = parseArgs(process.argv.slice(2), VALUED);
  rejectUnknown(args, [...VALUED, ...FLAGS]);
  const send = args.flags.has("send");
  const keyfile = args.values.get("keyfile");
  if (keyfile && !send) fail("--keyfile is only read together with --send (simulation never needs a key)");
  if (send && !keyfile) fail("--send needs --keyfile <path> (a keyfile outside this repository)");
  const max = args.values.has("max") ? Number(args.values.get("max")) : Infinity;
  if (!(max >= 1)) fail("--max must be ≥ 1");

  let signer: Keypair | null = null;
  let owner = args.values.get("owner") ?? "";
  if (send) {
    try {
      signer = loadKeyfile(keyfile!);
    } catch (e) {
      fail((e as Error).message);
    }
    if (owner && owner !== signer.publicKey.toBase58()) fail(`--owner ${owner} is not the keyfile's wallet ${signer.publicKey.toBase58()}`);
    owner = signer.publicKey.toBase58();
  }
  if (!owner) fail("--owner <wallet> is required for a simulation");
  try {
    new PublicKey(owner);
  } catch {
    fail(`not a Solana address: ${owner}`);
  }
  const conn = rpcConnection();
  const root = repoRoot();
  console.log(`${send ? "SEND" : "SIMULATE ONLY — nothing is signed or sent"} · owner ${owner}`);

  // I1: fresh read, then plan
  const accounts = await readTokenAccounts(conn, owner);
  const plan = planReclaim(owner, accounts);
  const chosen = plan.closable.slice(0, Number.isFinite(max) ? max : undefined);
  const byReason = plan.notClosable.reduce<Record<string, number>>((m, x) => ((m[x.reason] = (m[x.reason] ?? 0) + 1), m), {});
  console.log(
    `  read ${accounts.length} token accounts at ${plan.readAt}: ${plan.nonEmpty} hold tokens · ${plan.closable.length} empty and closable (${plan.lamports} lamports = ${plan.lamports / 1e9} SOL)` +
      ` · ${plan.notClosable.length} empty but left alone ${JSON.stringify(byReason)}` +
      (chosen.length < plan.closable.length ? `\n  closing the ${chosen.length} holding the most lamports (--max)` : ""),
  );
  if (!chosen.length) {
    console.log("  nothing to close.");
    return;
  }

  // build → simulate → I1 post-check; bisect failing batches
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
  const program = new Map(chosen.map((c) => [c.account, c.program]));
  const ok: Batch[] = [];
  const refused: Array<{ account: string; error: unknown }> = [];
  const queue = buildCloseTxs(owner, chosen, blockhash).map((b) => b.accounts);
  while (queue.length) {
    const accs = queue.shift()!;
    const [b] = buildCloseTxs(owner, accs.map((a) => ({ account: a, program: program.get(a)! })), blockhash);
    const sim = await simulateWithSnapshot(conn, b.tx, [], { replaceBlockhash: !send });
    const i1 = checkCloses(sim.snapshot, owner, accs, sim.feeLamports);
    if (sim.ok && i1.ok) ok.push({ ...b, sim, i1 });
    else if (accs.length === 1) refused.push({ account: accs[0], error: sim.ok ? i1.violations : sim.err });
    else queue.unshift(accs.slice(0, Math.ceil(accs.length / 2)), accs.slice(Math.ceil(accs.length / 2)));
  }
  const lamports = ok.reduce((t, b) => t + BigInt(b.i1.lamportsReturned), BigInt(0));
  const fees = ok.reduce((t, b) => t + b.sim.feeLamports, BigInt(0));
  console.log(
    `  ${ok.length} transaction${ok.length === 1 ? "" : "s"} simulated OK, I1 PASS on each: ${ok.reduce((t, b) => t + b.accounts.length, 0)} accounts → ${lamports} lamports back, ${fees} lamports of fees` +
      ok.map((b, i) => `\n    #${i + 1}: ${b.accounts.length} closes · ${b.bytes} B · ${b.sim.unitsConsumed} CU · returns ${b.i1.lamportsReturned}`).join("") +
      (refused.length ? `\n  refused by simulation (left open): ${refused.map((r) => `${r.account} ${JSON.stringify(r.error)}`).join("; ")}` : ""),
  );

  const outDir = args.values.get("out") ?? join(root, send ? "receipts" : "bench/reclaim-sim");
  const base = join(outDir, `reclaim-${owner.slice(0, 6)}-${stamp()}`);
  const record = {
    kind: "reclaim",
    mode: send ? "send" : "simulate",
    owner,
    plan: { readAt: plan.readAt, tokenAccounts: accounts.length, nonEmpty: plan.nonEmpty, closable: plan.closable.length, closableLamports: plan.lamports, notClosable: plan.notClosable, chosen: chosen.length },
    predictedLamports: lamports.toString(),
    feesLamports: fees.toString(),
    batches: ok.map((b) => ({ accounts: b.accounts, bytes: b.bytes, unitsConsumed: b.sim.unitsConsumed, slot: b.sim.slot, i1: b.i1 })),
    refused,
  };
  writeOut(base + ".plan.json", record);
  console.log(`  record: ${base.slice(root.length + 1)}.plan.json`);
  const fx = args.values.get("record-fixture");
  if (fx && ok[0]) {
    const f = join(root, "fixtures/simulate", `${fx}.json`);
    writeOut(f, {
      name: fx,
      recorded_at: new Date().toISOString(),
      source: "scripts/reclaim-cli.ts simulate-only run: mainnet simulateTransaction (sigVerify:false, replaceRecentBlockhash:true) of a closeAccount batch, pre-state read just before; nothing signed or sent",
      owner,
      planned: ok[0].accounts,
      feeLamports: ok[0].sim.feeLamports.toString(),
      i1: ok[0].i1,
      snapshot: snapshotToJson(ok[0].sim.snapshot),
    });
    console.log(`  fixture: ${f.slice(root.length + 1)}`);
  }
  if (!send) {
    console.log("\nSIMULATE ONLY: nothing was signed or sent.");
    return;
  }

  // ---- send (human only) ----
  if (!args.flags.has("yes")) {
    const answer = await confirmTyped(
      `\nSign and send ${ok.length} Reclaim transaction(s): close ${ok.reduce((t, b) => t + b.accounts.length, 0)} empty accounts of ${owner}, ${lamports} lamports (${Number(lamports) / 1e9} SOL) back to it, ${fees} lamports of fees.\n  answer within 45 s.\n`,
      "SEND",
      45_000,
    );
    if (answer !== "yes") fail(`${confirmHelp[answer]}; nothing was sent`);
  }
  if (!(await conn.isBlockhashValid(blockhash, { commitment: "confirmed" })).value) fail("the blockhash expired while waiting; re-run");
  const receipts: Array<Record<string, unknown>> = [];
  const rpath = base + ".receipt.json";
  // written after EVERY batch (and on any error), so a failure on batch N never loses the receipts of 1..N-1
  const flush = () => writeOut(rpath, { ...record, receipts });
  try {
    for (const b of ok) {
      assertSafeToSign(b.sim, b.i1);
      b.tx.sign([signer!]);
      const sig = base58Encode(b.tx.signatures[0]);
      receipts.push({ signature: sig, accounts: b.accounts, state: "signed, broadcasting" });
      flush();
      const entry = receipts[receipts.length - 1];
      try {
        await conn.sendRawTransaction(b.tx.serialize(), { skipPreflight: false, preflightCommitment: "confirmed", maxRetries: 5 });
      } catch (e) {
        entry.state = `broadcast error: ${(e as Error).message.slice(0, 200)} (may still land: check with receipt.ts ${sig} --kind reclaim)`;
        console.log(`  ! ${sig}: ${entry.state}; stopping here`);
        break;
      }
      entry.state = "broadcast";
      try {
        await conn.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, "confirmed");
      } catch (e) {
        entry.state = `confirmation did not come back: ${(e as Error).message.slice(0, 200)}`;
        console.log(`  ! ${sig}: ${entry.state}; check it with: npx tsx scripts/receipt.ts ${sig} --kind reclaim`);
      }
      let tx = null;
      for (let i = 0; i < 20 && !tx; i++) {
        tx = await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
        if (!tx) await new Promise((r) => setTimeout(r, 1500));
      }
      const r = tx ? buildReceipt(tx as never, { kind: "reclaim", outMint: "So11111111111111111111111111111111111111112", outDecimals: 9, owner, predictedOut: b.i1.lamportsReturned }) : null;
      entry.receipt = r;
      if (r) entry.state = r.fill ? "landed" : "failed on chain";
      flush();
      console.log(
        `  sent ${sig} · ` +
          (!r ? `receipt pending: run npx tsx scripts/receipt.ts ${sig} --kind reclaim` : r.fill ? `${b.accounts.length} closed · ${r.landedOut} lamports back (predicted ${b.i1.lamportsReturned})` : `FAILED on chain (${JSON.stringify(r.err)}): nothing closed, fee spent`),
      );
    }
  } finally {
    flush();
  }
  const rfile = rpath;
  console.log(`  receipt: ${rfile.slice(root.length + 1)}`);
  if (!args.flags.has("no-commit")) {
    try {
      const h = gitCommit(rfile, `reclaim receipt: ${receipts.length} transaction(s), ${lamports} lamports planned back to ${owner.slice(0, 6)}…`);
      const pushErr = gitPush();
      console.log(`  committed ${h}${pushErr === null ? " and pushed" : ` (push failed: ${pushErr}; run git push)`}`);
    } catch (e) {
      console.log(`  ! not committed: ${(e as Error).message}`);
    }
  }
}

main().catch((e) => fail(e instanceof Error ? e.message : String(e)));

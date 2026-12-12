// sell-cli — one Sell of one token, predicted from fresh CoinGecko data, built through Jupiter, checked on the simulated
// post-balances (I2), and — only when the human passes `--send --keyfile <path>` — signed and broadcast.
//
//   SIMULATE (default; any public wallet, nothing signed, no key read):
//     npx tsx scripts/sell-cli.ts --plan k3 --owner <wallet>
//     npx tsx scripts/sell-cli.ts --mint <mint> --owner <wallet> [--fraction 0.5]
//   PRE-REGISTER (no key: write the prediction to receipts/ and commit it, then sign the same Sell in the app):
//     npx tsx scripts/sell-cli.ts --plan material --owner <landed-demo address> --preregister
//   SEND (the human, from their own terminal, with their own key kept OUTSIDE this repo):
//     npx tsx scripts/sell-cli.ts --plan k3 --send --keyfile ~/.config/landed/landed-demo.json
//
// Order of work, every run: read the holding (RPC) → fetch the token, its pools, their reserves and spot price from
// CoinGecko (fresh, no scan cache) → frozen model → one Jupiter quote at the same size → cpmm vault diagnostic → WRITE
// the prediction → build → simulate → I2 → (send only) commit the prediction, confirm, sign, broadcast, parse the
// receipt with the same "received" definition, write and commit it.
//
// Options: --plan k3|material · --mint <mint> · --owner <wallet> · --fraction (0,1] (default 1) · --slippage-bps (default
// 200) · --no-close (keep the emptied input account open, for Reclaim) · --unwrap | --no-unwrap (SOL exits) ·
// --preregister · --send --keyfile <path> [--yes] [--no-commit] · --record-fixture <name> · --out <dir>
import "./env";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PublicKey, type Keypair } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { rpcConnection } from "../lib/pool-fee-rpc";
import { predictSell, readHolding, type SellPrediction } from "../lib/sell-appraisal";
import { swapInstructions, quote as jupQuote, JupiterError } from "../lib/jupiter";
import { buildSwapTx, simulateWithSnapshot, checkI2, assertSafeToSign, defaultWrapAndUnwrap, type I2Expect } from "../lib/build-tx";
import { snapshotToJson } from "../lib/received";
import { buildReceipt } from "../lib/receipt";
import { loadKeyfile, repoRoot } from "../lib/keyfile";
import { parsePlan, type Plan } from "../lib/plan";
import { scanWallet, deepenScan } from "../lib/scan";
import { appraise, networkFeeUsd } from "../lib/exit-model";
import { VERDICTS } from "../lib/frozen";
import { WSOL_MINT } from "../lib/mints";
import { parseArgs, rejectUnknown, stamp, writeOut, gitCommit, gitPush, confirmTyped, confirmHelp, fail, bigintJson } from "./cli-util";
import { k3SendBlocker, readK3Records } from "../lib/k3-guard";
import { base58Encode } from "../lib/base58";

const VALUED = ["plan", "mint", "owner", "fraction", "slippage-bps", "keyfile", "record-fixture", "out"];
const FLAGS = ["no-close", "unwrap", "no-unwrap", "send", "yes", "no-commit", "preregister", "help"];
/** K3 is "one real sell ≤ $5" (build-plan). */
const K3_MAX_USD = 5;
/** The prediction must be younger than this when the transaction is signed ("fetched immediately before sending"). */
const MAX_PREDICTION_AGE_MS = 90_000;
const MATERIAL_BAND = [0.1, 0.3] as const;
/** time that must remain in the window before the prediction is committed (commit ≤ ~1 s + push ≤ 15 s + margin) */
const COMMIT_MARGIN_MS = 25_000;

const usage = () => {
  const lines = readFileSync(__filename, "utf8").split("\n");
  const head = lines.slice(0, lines.findIndex((l) => !l.startsWith("//")));
  console.log(head.map((l) => l.slice(3)).join("\n"));
  process.exit(0);
};

const usd = (x: number | null | undefined) => (x === null || x === undefined ? "—" : `$${x.toFixed(4)}`);
const pctS = (x: number | null | undefined) => (x === null || x === undefined ? "—" : `${(x * 100).toFixed(2)}%`);

/** MATERIAL-PLAN.md's rule, exactly: the largest modelled haircut in 10–30% that has a route, in a K1b-valid class. */
async function selectMaterial(owner: string, slippageBps: number) {
  const scan = await deepenScan(await scanWallet(owner, { fresh: true }));
  const sol = scan.positions.find((p) => p.mint === WSOL_MINT || p.tokenType === "native");
  const fee = sol?.priceUsd ? networkFeeUsd(sol.priceUsd) : 0;
  const rows = scan.positions
    .map((p) => ({ p, a: appraise(p, { fraction: 1, verdicts: VERDICTS, networkFeeUsd: fee }) }))
    .filter(({ a }) => !a.exitAsset && a.classVerdict === "valid" && a.haircut !== null && a.haircut >= MATERIAL_BAND[0] && a.haircut <= MATERIAL_BAND[1] && a.outputMint)
    .sort((x, y) => (y.a.haircut ?? 0) - (x.a.haircut ?? 0));
  const tried: Array<{ symbol: string; mint: string; haircut: number; route: string }> = [];
  for (const { p, a } of rows) {
    try {
      await jupQuote({ inputMint: p.mint, outputMint: a.outputMint!, amount: p.balanceRaw, slippageBps });
      tried.push({ symbol: p.symbol, mint: p.mint, haircut: a.haircut!, route: "ok" });
      return { pick: { mint: p.mint, pool: a.pool?.address ?? null, symbol: p.symbol, haircut: a.haircut! }, tried, scanFetchedAt: scan.fetchedAt };
    } catch (e) {
      tried.push({ symbol: p.symbol, mint: p.mint, haircut: a.haircut!, route: e instanceof JupiterError ? e.code ?? e.message : String(e) });
    }
  }
  return { pick: null, tried, scanFetchedAt: scan.fetchedAt };
}

async function main() {
  const args = parseArgs(process.argv.slice(2), VALUED);
  if (args.flags.has("help")) usage();
  rejectUnknown(args, [...VALUED, ...FLAGS]);
  const send = args.flags.has("send");
  const keyfile = args.values.get("keyfile");
  if (keyfile && !send) fail("--keyfile is only read together with --send (simulation never needs a key)");
  if (send && !keyfile) fail("--send needs --keyfile <path> (a keyfile outside this repository)");
  const preregister = args.flags.has("preregister");
  if (preregister && send) fail("--preregister is for a Sell signed elsewhere (the app); --send already commits its prediction");
  if (args.flags.has("unwrap") && args.flags.has("no-unwrap")) fail("--unwrap and --no-unwrap together");
  const planKind = args.values.get("plan");
  const adhocMint = args.values.get("mint");
  if (!!planKind === !!adhocMint) fail("give exactly one of --plan k3|material or --mint <mint>");
  if (planKind && planKind !== "k3" && planKind !== "material") fail("--plan is k3 or material");
  const fraction = Number(args.values.get("fraction") ?? 1);
  if (!(fraction > 0 && fraction <= 1)) fail("--fraction must be in (0, 1]");
  if (planKind === "k3" && fraction !== 1) fail("K3 sells the whole pre-registered holding (--fraction 1)");
  const slippageBps = Number(args.values.get("slippage-bps") ?? 200);
  if (!(Number.isInteger(slippageBps) && slippageBps >= 1 && slippageBps <= 1000)) fail("--slippage-bps must be an integer 1..1000");

  // owner: from the keyfile only when sending; a simulation names any public wallet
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

  const root = repoRoot();
  if (send && args.values.has("out")) fail("--send always writes to receipts/ (where the K3 guard looks); drop --out");
  if (send && adhocMint) {
    const k3 = parsePlan(readFileSync(join(root, "receipts", "K3-PLAN.md"), "utf8"), "k3");
    if (k3.candidates.some((c) => c.mint === adhocMint)) fail(`${adhocMint} is a K3-PLAN mint: sell it with --plan k3 (one guarded fill), not --mint`);
  }
  if (send && planKind === "k3") {
    const blocker = k3SendBlocker(readK3Records(join(root, "receipts")));
    if (blocker) fail(blocker);
  }
  const conn = rpcConnection();
  const startedAt = new Date().toISOString();
  console.log(`${send ? "SEND" : "SIMULATE ONLY — nothing is signed or sent"} · owner ${owner}`);

  // ---- which mint ----
  let plan: Plan | null = null;
  let label = "adhoc";
  let mint = adhocMint ?? "";
  let extraPools: string[] = [];
  const selection: unknown[] = [];
  let pred: SellPrediction | null = null;
  if (planKind) {
    const file = join(root, "receipts", planKind === "k3" ? "K3-PLAN.md" : "MATERIAL-PLAN.md");
    plan = parsePlan(readFileSync(file, "utf8"), planKind as "k3" | "material");
    label = planKind === "k3" ? "k3" : "material";
    console.log(`plan ${file.slice(root.length + 1)} sha256 ${plan.sha256.slice(0, 12)}… · ${plan.candidates.length} listed mints`);
  }
  if (planKind === "k3") {
    // the plan's order: the first listed mint that is Sellable in a valid class at send time
    for (const c of plan!.candidates) {
      const h = await readHolding(conn, owner, c.mint);
      if (!h) {
        selection.push({ order: c.order, symbol: c.symbol, mint: c.mint, skipped: "not held by this wallet" });
        console.log(`  ${c.order}. ${c.symbol}: not held`);
        continue;
      }
      const p = await predictSell(conn, { owner, mint: c.mint, fraction: 1, slippageBps, extraPools: [c.pool], holding: h });
      const ok = p.appraisal.bucket === "sellable" && p.appraisal.classVerdict === "valid";
      selection.push({ order: c.order, symbol: c.symbol, mint: c.mint, bucket: p.appraisal.bucket, classVerdict: p.appraisal.classVerdict, haircut: p.appraisal.haircut, chosen: ok });
      console.log(`  ${c.order}. ${c.symbol}: ${p.appraisal.bucket ?? p.appraisal.excludedReason} · class ${p.appraisal.dexClass}/${p.appraisal.classVerdict} · haircut ${pctS(p.appraisal.haircut)}${ok ? "  ← K3 mint" : ""}`);
      if (ok) {
        pred = p;
        mint = c.mint;
        break;
      }
    }
    if (!pred) fail("no K3-PLAN mint is held and Sellable in a valid class right now; nothing to do (K3 stays NOT RUN)", 3);
  } else if (planKind === "material") {
    const m = await selectMaterial(owner, slippageBps);
    selection.push({ rule: plan!.rule, band: MATERIAL_BAND, scanFetchedAt: m.scanFetchedAt, tried: m.tried });
    for (const t of m.tried) console.log(`  ${t.symbol} haircut ${pctS(t.haircut)} route ${t.route}`);
    if (!m.pick) fail("no position matches the material-haircut rule right now (10–30% modelled haircut, valid class, with a route)", 3);
    mint = m.pick.mint;
    extraPools = m.pick.pool ? [m.pick.pool] : [];
    if (send && parsePlan(readFileSync(join(root, "receipts", "K3-PLAN.md"), "utf8"), "k3").candidates.some((c) => c.mint === mint))
      fail(`the material rule picked ${m.pick.symbol}, a K3-PLAN mint; K3 must go through --plan k3 first (nothing sent)`);
  }
  if (!pred) pred = await predictSell(conn, { owner, mint, fraction, slippageBps, extraPools });

  const a = pred.appraisal;
  console.log(
    `\n${pred.symbol} ${mint}\n  holding ${pred.holding.amountRaw} raw (${pred.holding.accounts} account${pred.holding.accounts === 1 ? "" : "s"}) · selling ${pred.amountInRaw} (fraction ${fraction})` +
      `\n  CoinGecko: claim ${usd(a.claimUsd)} · model ${usd(a.usd)} · haircut ${pctS(a.haircut)} · ${a.bucket ?? a.excludedReason} · fetched ${pred.coingecko.fetchedAt}` +
      `\n  model pool ${pred.pool?.address ?? "—"} (${pred.pool?.dex ?? "—"}, ${a.dexClass}/${a.classVerdict}, fee ${pred.pool?.feePct ?? "—"}% ${pred.pool?.feeSource ?? ""})` +
      `\n  PREDICTED (gated): ${pred.predictedOutUi ?? "—"} ${a.outputLabel ?? ""}  = ${pred.predictedOutRaw ?? "—"} raw` +
      `\n  route quote: ${pred.route ? `${Number(pred.route.outRaw) / 10 ** (pred.outDecimals ?? 0)} ${a.outputLabel} (min ${Number(pred.route.minOutRaw) / 10 ** (pred.outDecimals ?? 0)}) via ${pred.route.labels.join(" → ")} · model vs route ${pred.route.modelVsRoutePct}% · uses model pool: ${pred.route.usesModelPool}` : pred.routeError ?? "none"}` +
      `\n  vault diagnostic: ${pred.vault.status === "ok" ? ((pred.vault as { note?: string }).note ?? `${(pred.vault as { predictedOutRaw?: string }).predictedOutRaw} raw (${(pred.vault as { vsGatedPct?: number }).vsGatedPct}% vs gated)`) : `${pred.vault.status}: ${"reason" in pred.vault ? pred.vault.reason : ""}`}`,
  );
  if (planKind === "k3" && (a.claimUsd ?? Infinity) > K3_MAX_USD) {
    const msg = `K3 is a sell of ≤ $${K3_MAX_USD}; this holding is appraised at ${usd(a.claimUsd)}`;
    if (send) fail(msg);
    console.log(`  ! ${msg} (simulation continues; --send would refuse)`);
  }
  if (!pred.predictedOutRaw || !pred.quote || !a.outputMint) fail(`cannot build: ${!pred.quote ? "no route quote" : "no model prediction"} (${a.excludedReason ?? a.stuckReason ?? pred.routeError ?? ""})`, 3);
  if (BigInt(pred.predictedOutRaw) <= BigInt(0)) fail("the model predicts nothing lands; not building", 3);

  // ---- the prediction record, written BEFORE anything is built ----
  const outDir = args.values.get("out") ?? join(root, send || preregister ? "receipts" : "bench/sell-sim");
  const base = join(outDir, `${label}-${pred.symbol.replace(/[^A-Za-z0-9]/g, "") || "token"}-${stamp()}`);
  const record: Record<string, unknown> = {
    kind: "sell",
    label,
    mode: send ? "send" : preregister ? "preregister (signed in the app)" : "simulate",
    startedAt,
    plan: plan ? { file: `receipts/${planKind === "k3" ? "K3-PLAN.md" : "MATERIAL-PLAN.md"}`, sha256: plan.sha256, rule: plan.rule } : null,
    selection,
    gate: planKind === "k3" ? { rule: "|landed − predicted| / predicted ≤ 2%, output token units", predicted: "model (CoinGecko reserves + spot, frozen config), recomputed just before sending" } : null,
    prediction: { ...pred, quote: undefined },
    quoteRaw: pred.quote,
  };
  writeOut(base + ".plan.json", record);

  // ---- build + simulate + I2 ----
  const ata = getAssociatedTokenAddressSync(new PublicKey(mint), new PublicKey(owner), false, new PublicKey(pred.holding.program)).toBase58();
  if (pred.holding.account !== ata) fail(`the holding sits in ${pred.holding.account}, not the associated account ${ata}; Jupiter debits the ATA — move the tokens first`);
  const holdsWsol = a.outputMint === WSOL_MINT ? !!(await readHolding(conn, owner, WSOL_MINT)) : false;
  const wrapAndUnwrapSol = args.flags.has("unwrap") ? true : args.flags.has("no-unwrap") ? false : defaultWrapAndUnwrap(a.outputMint, holdsWsol);
  const closeInput = fraction === 1 && !args.flags.has("no-close") ? { account: pred.holding.account, program: pred.holding.program } : undefined;
  const ixs = await swapInstructions(pred.quote, owner, { wrapAndUnwrapSol });
  const built = await buildSwapTx(conn, { owner, quote: pred.quote, ixs, closeInput });
  const sim = await simulateWithSnapshot(conn, built.tx, built.lookupTables, { replaceBlockhash: !send });
  const expect: I2Expect = {
    owner,
    inputMint: mint,
    maxDebit: BigInt(pred.amountInRaw),
    outputMint: a.outputMint,
    minOut: BigInt(pred.quote.otherAmountThreshold),
    feeLamports: sim.feeLamports,
    closesInput: built.closesInput ? pred.holding.account : undefined,
  };
  const i2 = checkI2(sim.snapshot, expect);
  const simulatedReceivedUi = Number(i2.received) / 10 ** (pred.outDecimals ?? 0);
  record.build = {
    wrapAndUnwrapSol,
    closesInput: built.closesInput,
    closeSkipped: built.closeSkipped ?? null,
    txBytes: built.bytes,
    blockhash: built.blockhash,
    lastValidBlockHeight: built.lastValidBlockHeight,
    writableAccounts: sim.snapshot.addresses.length,
    lookupTables: built.lookupTables.map((t) => t.key.toBase58()),
    noFeeAccount: true,
  };
  record.simulation = { ok: sim.ok, err: sim.err, unitsConsumed: sim.unitsConsumed, slot: sim.slot, feeLamports: sim.feeLamports.toString(), logsTail: sim.logsTail, at: new Date().toISOString() };
  record.i2 = { ...i2, simulatedReceivedUi, simulatedVsPredictedPct: +((Number(i2.received) / Number(pred.predictedOutRaw) - 1) * 100).toFixed(3) };
  writeOut(base + ".plan.json", record);
  console.log(
    `\n  built: ${built.bytes} B · close input ${built.closesInput ? "appended" : built.closeSkipped ?? "no"} · wrapAndUnwrapSol ${wrapAndUnwrapSol}` +
      `\n  simulated: ${sim.ok ? "OK" : "FAILED " + JSON.stringify(sim.err)} · ${sim.unitsConsumed} CU · fee ${sim.feeLamports} lamports · slot ${sim.slot}` +
      `\n  I2 ${i2.ok ? "PASS" : "FAIL"}: debited ${i2.debited} ≤ ${pred.amountInRaw} · received ${i2.received} raw (= ${simulatedReceivedUi} ${a.outputLabel}) ≥ min ${i2.minOut} · rent locked ${i2.rent.locked} / returned ${i2.rent.returned}` +
      (i2.violations.length ? `\n    ${i2.violations.join("\n    ")}` : "") +
      `\n  record: ${base.slice(root.length + 1)}.plan.json`,
  );

  const fixture = args.values.get("record-fixture");
  if (fixture) {
    const f = join(root, "fixtures/simulate", `${fixture}.json`);
    writeOut(f, {
      name: fixture,
      recorded_at: new Date().toISOString(),
      source: "scripts/sell-cli.ts simulate-only run: mainnet simulateTransaction (sigVerify:false, replaceRecentBlockhash:true) of a real Jupiter /swap-instructions payload, pre-state read by getMultipleAccountsInfo just before; nothing signed or sent",
      network: "solana-mainnet",
      owner,
      input: { mint, account: pred.holding.account, program: pred.holding.program, amount_in: pred.amountInRaw },
      output: { mint: a.outputMint, wrapAndUnwrapSol },
      quote: { inAmount: pred.quote.inAmount, outAmount: pred.quote.outAmount, otherAmountThreshold: pred.quote.otherAmountThreshold, slippageBps: pred.quote.slippageBps, platformFee: pred.quote.platformFee ?? null, routeLabels: pred.route?.labels ?? [] },
      tx_bytes: built.bytes,
      closes_input: built.closesInput,
      simulation: { err: sim.err, unitsConsumed: sim.unitsConsumed, slot: sim.slot, logs_tail: sim.logsTail },
      expect: JSON.parse(bigintJson(expect)),
      i2,
      snapshot: snapshotToJson(sim.snapshot),
    });
    console.log(`  fixture: ${f.slice(root.length + 1)}`);
  }

  if (preregister) {
    if (!i2.ok || !sim.ok) fail("not pre-registered: the simulation or I2 failed, so this Sell would be refused", 2);
    try {
      const h = gitCommit(base + ".plan.json", `${label} prediction ${pred.symbol}: ${pred.predictedOutUi} ${a.outputLabel} pre-registered before signing in the app (CoinGecko ${pred.coingecko.fetchedAt})`);
      const pushErr = gitPush();
      if (pushErr) console.log(`  ! push failed (${pushErr}); push before signing so the order is provable`);
      console.log(`\n  PRE-REGISTERED and committed: ${h}. Now sign the same Sell (${pred.amountInRaw} raw ${pred.symbol}) in the app within a minute, then run:\n  npx tsx scripts/receipt.ts <signature> --prediction ${base.slice(root.length + 1)}.plan.json`);
    } catch (e) {
      fail(`could not commit the prediction (${(e as Error).message})`);
    }
    return;
  }
  if (!send) {
    console.log(`\nSIMULATE ONLY: nothing was signed or sent.${i2.ok ? "" : " I2 FAILED — this transaction would be refused."}`);
    process.exit(i2.ok && sim.ok ? 0 : 2);
  }

  // ---- send (human only) ----
  try {
    assertSafeToSign(sim, i2);
  } catch (e) {
    fail((e as Error).message, 2);
  }
  const rel = (f: string) => f.slice(root.length + 1);
  const planFile = base + ".plan.json";
  const deadline = Date.parse(pred.coingecko.fetchedAt) + MAX_PREDICTION_AGE_MS;
  const outUi = (raw: string) => Number(raw) / 10 ** (pred!.outDecimals ?? 0);
  if (!args.flags.has("yes")) {
    const left = Math.floor((deadline - Date.now()) / 1000);
    if (left < 5) fail(`the prediction is already ${Math.round((Date.now() - Date.parse(pred.coingecko.fetchedAt)) / 1000)} s old; re-run (nothing was sent or committed)`);
    const answer = await confirmTyped(
      `\nSign and send: sell ${Number(pred.amountInRaw) / 10 ** pred.holding.decimals} ${pred.symbol} (${mint}) from ${owner}` +
        `\n  predicted ${pred.predictedOutUi} ${a.outputLabel} · route ${outUi(pred.quote.outAmount)} · worst case ${outUi(pred.quote.otherAmountThreshold)} ${a.outputLabel}` +
        `\n  answer within ${left} s (by ${new Date(deadline).toLocaleTimeString()}) or it is refused and nothing is sent.\n`,
      "SEND",
      deadline - Date.now(),
    );
    if (answer !== "yes") fail(`${confirmHelp[answer]}; nothing was sent or committed${answer === "timeout" ? " — just re-run" : ""}`);
  }
  if (Date.now() > deadline) fail(`the prediction is older than ${MAX_PREDICTION_AGE_MS / 1000} s; re-run (nothing was sent or committed)`);
  if (!(await conn.isBlockhashValid(built.blockhash, { commitment: "confirmed" })).value) fail("the transaction's blockhash expired; re-run (nothing was sent or committed)");
  // pre-registration: the prediction is committed (and pushed, best effort) after you confirmed and BEFORE broadcast.
  // Commit + push can take up to ~16 s, so at least COMMIT_MARGIN_MS must remain or nothing is committed at all.
  if (deadline - Date.now() < COMMIT_MARGIN_MS) fail(`only ${Math.max(0, Math.round((deadline - Date.now()) / 1000))} s of the prediction's window left, not enough to commit and send; re-run (nothing was sent or committed)`);
  let preregistration: Record<string, unknown> = { committed: null, pushed: false };
  if (!args.flags.has("no-commit")) {
    try {
      const h = gitCommit(planFile, `${label} prediction ${pred.symbol}: ${pred.predictedOutUi} ${a.outputLabel} predicted before sending (CoinGecko ${pred.coingecko.fetchedAt})`);
      const pushErr = gitPush();
      preregistration = { committed: h, pushed: pushErr === null, pushError: pushErr, at: new Date().toISOString() };
      console.log(`  prediction committed ${h}${pushErr === null ? " and pushed" : ` (push failed: ${pushErr}; push it after)`}`);
    } catch (e) {
      fail(`could not commit the prediction before sending (${(e as Error).message}); nothing was sent. Fix git or pass --no-commit`);
    }
  }
  if (Date.now() > deadline) fail(`committing took too long: the prediction is now older than ${MAX_PREDICTION_AGE_MS / 1000} s; re-run (nothing was sent)`);
  built.tx.sign([signer!]);
  // the signature is known before broadcast: write the "sent" marker FIRST, so a crash or an RPC error during the send
  // can never leave a landed K3 without a marker (a re-run refuses until this signature has a receipt)
  const sig = base58Encode(built.tx.signatures[0]);
  record.sent = { signature: sig, at: new Date().toISOString(), state: "signed, broadcasting" };
  record.preregistration = preregistration;
  writeOut(planFile, record);
  const recover = `npx tsx scripts/receipt.ts ${sig} --prediction ${rel(planFile)}`;
  try {
    const echoed = await conn.sendRawTransaction(built.tx.serialize(), { skipPreflight: false, preflightCommitment: "confirmed", maxRetries: 5 });
    if (echoed !== sig) throw new Error(`RPC returned signature ${echoed}, expected ${sig}`);
  } catch (e) {
    fail(`broadcast error (${(e as Error).message}). The transaction ${sig} MAY still land: do NOT re-run; in a minute run: ${recover}`, 4);
  }
  record.sent = { signature: sig, at: (record.sent as { at: string }).at, state: "broadcast" };
  writeOut(planFile, record);
  console.log(`  sent ${sig} · https://solscan.io/tx/${sig}`);
  let confErr: unknown = null;
  try {
    const conf = await conn.confirmTransaction({ signature: sig, blockhash: built.blockhash, lastValidBlockHeight: built.lastValidBlockHeight }, "confirmed");
    confErr = conf.value.err;
  } catch (e) {
    fail(`sent, but confirmation did not come back (${(e as Error).message}). Do NOT re-run yet; check the transaction, then: ${recover}`, 4);
  }
  let tx = null;
  for (let i = 0; i < 20 && !tx; i++) {
    tx = await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
    if (!tx) await new Promise((r) => setTimeout(r, 1500));
  }
  if (!tx) fail(`sent ${sig} but the transaction is not readable yet; in a minute run: ${recover}`, 4);
  const receipt = buildReceipt(tx as never, {
    kind: "sell",
    outMint: a.outputMint,
    outDecimals: pred.outDecimals ?? 0,
    owner,
    predictedOut: pred.predictedOutRaw,
    routeQuoteOut: pred.quote.outAmount,
    routeMinOut: pred.quote.otherAmountThreshold,
    gateK3: planKind === "k3",
    outPriceUsd: pred.coingecko.outPriceUsd,
    priceFetchedAt: pred.coingecko.fetchedAt,
  });
  const rfile = writeOut(base + ".receipt.json", { ...receipt, prediction: rel(planFile), preregistration });
  if (!receipt.fill) {
    console.log(
      `\n  NOT A FILL: the transaction failed on chain (${JSON.stringify(receipt.err ?? confErr)}); only the network fee (${receipt.networkFeeLamports} lamports) was spent.` +
        `\n  This is not a K3 result (neither pass nor miss); you may re-run. receipt: ${rel(rfile)}`,
    );
  } else {
    console.log(
      `\n  LANDED ${receipt.landedOutUi} ${a.outputLabel} (${receipt.landedOut} raw) · predicted ${pred.predictedOutRaw} · Δ ${receipt.deltaPct}% · vs route ${receipt.routeDeltaPct}%` +
        (receipt.k3 ? `\n  K3 ${receipt.k3.pass ? "PASS" : "FAIL"} (|Δ| ≤ ${receipt.k3.tolerancePct}%)` : "") +
        `\n  receipt: ${rel(rfile)}`,
    );
  }
  if (!args.flags.has("no-commit")) {
    try {
      const msg = receipt.fill
        ? `${label} receipt ${pred.symbol}: landed ${receipt.landedOutUi} ${a.outputLabel} vs predicted ${pred.predictedOutUi} (Δ ${receipt.deltaPct}%)${receipt.k3 ? ` — K3 ${receipt.k3.pass ? "PASS" : "FAIL"}` : ""} — ${sig}`
        : `${label} ${pred.symbol}: transaction failed on chain, not a fill (fee spent) — ${sig}`;
      const h = gitCommit([planFile, rfile], msg);
      const pushErr = gitPush();
      console.log(`  receipt committed ${h}${pushErr === null ? " and pushed" : ` (push failed: ${pushErr}; run git push)`}`);
    } catch (e) {
      console.log(`  ! receipt not committed: ${(e as Error).message}`);
    }
  }
}

main().catch((e) => fail(e instanceof Error ? e.message : String(e)));

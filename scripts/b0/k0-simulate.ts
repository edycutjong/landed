// K0 add-on — record two real Jupiter swap simulations on mainnet for the I2 checker fixtures (B2b):
//   1) output to the wSOL associated token account (wrapAndUnwrapSol: false)
//   2) output unwrapped to native SOL      (wrapAndUnwrapSol: true)
// The wallet is a public sample wallet that holds a routed long-tail token; signature verification is off,
// nothing is signed or sent. Pre- and post-state of the owner, input and output accounts are recorded.
// Writes fixtures/simulate/{wsol-ata,native-sol}.json.
// Run: npx tsx scripts/b0/k0-simulate.ts [k0-file]
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { PublicKey, TransactionInstruction, TransactionMessage, VersionedTransaction, AddressLookupTableAccount } from "@solana/web3.js";
import { getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID } from "@solana/spl-token";
import { connection, jup, rpc, readJson, today, nowIso, SOL_MINT, TOKEN_PROGRAM, TOKEN_2022_PROGRAM } from "./lib";

const conn = connection();
const toIx = (i: any) =>
  new TransactionInstruction({
    programId: new PublicKey(i.programId),
    keys: i.accounts.map((a: any) => ({ pubkey: new PublicKey(a.pubkey), isSigner: a.isSigner, isWritable: a.isWritable })),
    data: Buffer.from(i.data, "base64"),
  });

async function tokenBal(addr: string) {
  const r = await rpc<any>("getTokenAccountBalance", [addr, { commitment: "confirmed" }]);
  return r.body.result?.value ?? null;
}

async function main() {
  const k0 = readJson(process.argv[2] ?? `k0-${today()}.json`);
  const routed = new Set<string>(k0.burst.rows.filter((b: any) => b.routed).map((b: any) => b.mint));
  // find (owner, mint) with a routed non-zero balance
  let pick: { owner: string; mint: string; account: string; amount: string; program: string; decimals: number } | null = null;
  for (const w of k0.rpc_rows.filter((r: any) => r.role === "junk-sample")) {
    for (const [program, pid] of [["token", TOKEN_PROGRAM], ["token-2022", TOKEN_2022_PROGRAM]] as const) {
      const r = await rpc<any>("getTokenAccountsByOwner", [w.address, { programId: pid }, { encoding: "jsonParsed" }]);
      for (const v of r.body.result?.value ?? []) {
        const info = v.account.data.parsed.info;
        if (routed.has(info.mint) && info.tokenAmount.amount !== "0" && info.state === "initialized") {
          pick = { owner: w.address, mint: info.mint, account: v.pubkey, amount: info.tokenAmount.amount, program, decimals: info.tokenAmount.decimals };
          break;
        }
      }
      if (pick) break;
    }
    if (pick) break;
  }
  if (!pick) throw new Error("no routed holding found in the sample wallets");
  console.log("pick", pick.owner.slice(0, 6), pick.mint.slice(0, 6), pick.amount);
  const owner = new PublicKey(pick.owner);
  const amount = (BigInt(pick.amount) / BigInt(2)).toString(); // half the balance
  const wsolAta = getAssociatedTokenAddressSync(new PublicKey(SOL_MINT), owner, false, TOKEN_PROGRAM_ID).toBase58();
  mkdirSync(join(process.cwd(), "fixtures/simulate"), { recursive: true });

  for (const [name, wrapAndUnwrapSol] of [["wsol-ata", false], ["native-sol", true]] as const) {
    const q = await jup<any>(`/quote?inputMint=${pick.mint}&outputMint=${SOL_MINT}&amount=${amount}&slippageBps=300`);
    if (q.status !== 200) throw new Error("quote failed " + JSON.stringify(q.body).slice(0, 200));
    const si = await jup<any>(`/swap-instructions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ quoteResponse: q.body, userPublicKey: pick.owner, wrapAndUnwrapSol, dynamicComputeUnitLimit: true }),
    });
    if (si.status !== 200) throw new Error("swap-instructions failed " + JSON.stringify(si.body).slice(0, 200));
    const b = si.body;
    const ixs = [
      ...(b.computeBudgetInstructions ?? []).map(toIx),
      ...(b.setupInstructions ?? []).map(toIx),
      toIx(b.swapInstruction),
      ...(b.cleanupInstruction ? [toIx(b.cleanupInstruction)] : []),
      ...(b.otherInstructions ?? []).map(toIx),
    ];
    const alts: AddressLookupTableAccount[] = [];
    for (const a of b.addressLookupTableAddresses ?? []) {
      const r = await conn.getAddressLookupTable(new PublicKey(a));
      if (r.value) alts.push(r.value);
    }
    const { blockhash } = await conn.getLatestBlockhash();
    const msg = new TransactionMessage({ payerKey: owner, recentBlockhash: blockhash, instructions: ixs }).compileToV0Message(alts);
    const tx = new VersionedTransaction(msg);
    const watched = [pick.owner, pick.account, wsolAta];
    const pre = {
      owner_lamports: await conn.getBalance(owner, "confirmed"),
      input_account: await tokenBal(pick.account),
      wsol_ata: await tokenBal(wsolAta),
    };
    const sim = await conn.simulateTransaction(tx, {
      sigVerify: false,
      replaceRecentBlockhash: true,
      commitment: "confirmed",
      accounts: { encoding: "base64", addresses: watched },
    });
    const post = sim.value.accounts?.map((a, i) => ({
      address: watched[i],
      lamports: a?.lamports ?? null,
      owner: a?.owner ?? null,
      data_base64: a ? (a.data as unknown as string[])[0] : null,
    }));
    const fixture = {
      name,
      recorded_at: nowIso(),
      source: "mainnet simulateTransaction (sigVerify:false, replaceRecentBlockhash:true) of a real Jupiter /swap-instructions payload; nothing signed or sent",
      network: "solana-mainnet",
      owner: pick.owner,
      input: { mint: pick.mint, account: pick.account, program: pick.program, decimals: pick.decimals, amount_in: amount },
      output: { mint: SOL_MINT, wrapAndUnwrapSol, wsol_ata: wsolAta },
      quote: { inAmount: q.body.inAmount, outAmount: q.body.outAmount, otherAmountThreshold: q.body.otherAmountThreshold, slippageBps: q.body.slippageBps, platformFee: q.body.platformFee ?? null, routeLabels: (q.body.routePlan ?? []).map((r: any) => r.swapInfo.label) },
      tx_bytes: tx.serialize().length,
      simulation: { err: sim.value.err ?? null, unitsConsumed: sim.value.unitsConsumed ?? null, logs_tail: (sim.value.logs ?? []).slice(-6) },
      pre,
      post_accounts: post,
    };
    writeFileSync(join(process.cwd(), `fixtures/simulate/${name}.json`), JSON.stringify(fixture, null, 2) + "\n");
    console.log(name, "sim err", JSON.stringify(sim.value.err), "units", sim.value.unitsConsumed, "out", q.body.outAmount, "bytes", fixture.tx_bytes);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

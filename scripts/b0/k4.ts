// K4 — Reclaim batch: simulateTransaction of closing N empty token accounts (Token and Token-2022) on mainnet,
// signature verification off (we never hold these wallets' keys), recent blockhash replaced by the node.
// Records the largest clean N per program and the reasons an empty account is not closable.
// Run: npx tsx scripts/b0/k4.ts [k0-file]
import { PublicKey, TransactionMessage, VersionedTransaction, ComputeBudgetProgram, TransactionInstruction } from "@solana/web3.js";
import { createCloseAccountInstruction, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID } from "@solana/spl-token";
import { connection, rpc, readJson, writeJson, today, nowIso, TOKEN_PROGRAM, TOKEN_2022_PROGRAM, callLog } from "./lib";

const conn = connection();
const SIZES = [1, 4, 8, 12, 16, 20, 22, 24, 26, 28, 30, 32];

type Empty = { pubkey: string; mint: string; lamports: number; program: "token" | "token-2022"; state: string; closeAuthority?: string | null; extensions?: string[] };

async function emptiesOf(owner: string): Promise<Empty[]> {
  const out: Empty[] = [];
  for (const [program, programId] of [["token", TOKEN_PROGRAM], ["token-2022", TOKEN_2022_PROGRAM]] as const) {
    const r = await rpc<any>("getTokenAccountsByOwner", [owner, { programId }, { encoding: "jsonParsed", commitment: "confirmed" }]);
    for (const v of r.body.result?.value ?? []) {
      const info = v.account.data.parsed.info;
      if (info.tokenAmount.amount !== "0") continue;
      out.push({
        pubkey: v.pubkey, mint: info.mint, lamports: v.account.lamports, program, state: info.state,
        closeAuthority: info.closeAuthority ?? null,
        extensions: (info.extensions ?? []).map((e: any) => e.extension),
      });
    }
  }
  return out;
}

async function simulate(owner: PublicKey, accts: Empty[]) {
  const ixs: TransactionInstruction[] = [ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 })];
  for (const a of accts) {
    ixs.push(createCloseAccountInstruction(new PublicKey(a.pubkey), owner, owner, [], a.program === "token" ? TOKEN_PROGRAM_ID : TOKEN_2022_PROGRAM_ID));
  }
  const { blockhash } = await conn.getLatestBlockhash();
  const msg = new TransactionMessage({ payerKey: owner, recentBlockhash: blockhash, instructions: ixs }).compileToV0Message();
  const tx = new VersionedTransaction(msg);
  let bytes: number;
  try {
    bytes = tx.serialize().length;
  } catch (e: any) {
    return { n: accts.length, bytes: null, fits: false, err: "too large to serialize (> 1232 bytes)" };
  }
  if (bytes > 1232) return { n: accts.length, bytes, fits: false, err: "> 1232 bytes" };
  callLog.rpc++;
  const sim = await conn.simulateTransaction(tx, { sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" });
  const v = sim.value;
  return {
    n: accts.length, bytes, fits: true, err: v.err ? JSON.stringify(v.err) : null,
    units: v.unitsConsumed ?? null,
    lamports_returned: accts.reduce((x, a) => x + a.lamports, 0),
    log_tail: v.err ? (v.logs ?? []).slice(-3) : undefined,
  };
}

async function main() {
  const k0 = readJson(process.argv[2] ?? `k0-${today()}.json`);
  const started = nowIso();
  // wallets with the most empties of each program among the junk sample
  const junk = k0.sample.filter((s: any) => s.role === "junk-sample");
  const results: any[] = [];
  const reasons: Record<string, number> = {};
  for (const s of junk.slice(0, 4)) {
    const owner = new PublicKey(s.address);
    const empties = await emptiesOf(s.address);
    const row: any = { owner: s.address, empties: empties.length, by_program: {}, batches: {}, singles: [] };
    for (const program of ["token", "token-2022"] as const) {
      const list = empties.filter((e) => e.program === program && e.state !== "frozen");
      row.by_program[program] = { empties: list.length, frozen: empties.filter((e) => e.program === program && e.state === "frozen").length, with_close_authority: list.filter((e) => e.closeAuthority && e.closeAuthority !== s.address).length };
      if (!list.length) continue;
      const batches = [];
      for (const n of SIZES) {
        if (n > list.length) break;
        const r = await simulate(owner, list.slice(0, n));
        batches.push(r);
        if (!r.fits) break;
      }
      row.batches[program] = batches;
      row[`largest_clean_n_${program}`] = Math.max(0, ...batches.filter((b) => b.fits && !b.err).map((b) => b.n));
      // non-closable reasons: each of up to 25 empties alone
      for (const e of list.slice(0, 25)) {
        const r = await simulate(owner, [e]);
        if (r.err) {
          const reason = (r.log_tail ?? []).find((l: string) => /Error|error|failed/.test(l)) ?? r.err;
          reasons[reason] = (reasons[reason] ?? 0) + 1;
          row.singles.push({ pubkey: e.pubkey, program, extensions: e.extensions, err: r.err, reason });
        }
      }
      row[`singles_checked_${program}`] = Math.min(25, list.length);
    }
    // frozen empties are not closable by the owner — counted, not simulated
    const frozen = empties.filter((e) => e.state === "frozen").length;
    if (frozen) reasons["frozen (owner cannot close a frozen account)"] = (reasons["frozen (owner cannot close a frozen account)"] ?? 0) + frozen;
    results.push(row);
    console.log(s.address.slice(0, 6), "empties", empties.length, "largest N token", row["largest_clean_n_token"], "token-2022", row["largest_clean_n_token-2022"] ?? "-", "single fails", row.singles.length);
  }
  // a non-empty account must be refused (control)
  const ctl = k0.rpc_rows.find((r: any) => r.role === "junk-sample" && r.nonzero_accounts > 0);
  let control: any = null;
  if (ctl) {
    const r = await rpc<any>("getTokenAccountsByOwner", [ctl.address, { programId: TOKEN_PROGRAM }, { encoding: "jsonParsed" }]);
    const nz = (r.body.result?.value ?? []).find((v: any) => v.account.data.parsed.info.tokenAmount.amount !== "0" && v.account.data.parsed.info.mint !== "So11111111111111111111111111111111111111112");
    if (nz) {
      const sim = await simulate(new PublicKey(ctl.address), [{ pubkey: nz.pubkey, mint: nz.account.data.parsed.info.mint, lamports: nz.account.lamports, program: "token", state: "initialized" }]);
      control = { case: "close a non-zero account (must fail)", ...sim };
    }
  }
  const allBatch = results.flatMap((r) => Object.values(r.batches).flat() as any[]);
  const tokenN = Math.max(0, ...results.map((r) => r.largest_clean_n_token ?? 0));
  const t22N = Math.max(0, ...results.map((r) => r["largest_clean_n_token-2022"] ?? 0));
  writeJson(`k4-${today()}.json`, {
    probe: "K4", started_at: started, finished_at: nowIso(),
    method: "simulateTransaction(sigVerify:false, replaceRecentBlockhash:true), v0 message, 1 setComputeUnitLimit + N closeAccount(dest=owner)",
    largest_clean_n: { token: tokenN, "token-2022": t22N },
    max_bytes_seen: Math.max(...allBatch.filter((b) => b.bytes).map((b) => b.bytes)),
    pass: Math.min(tokenN, t22N || tokenN) >= 8,
    non_closable_reasons: reasons,
    control,
    wallets: results,
  });
  console.log("largest clean N", { token: tokenN, "token-2022": t22N }, "reasons", reasons, "control", control?.err);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

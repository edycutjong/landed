// Record a real confirmed mainnet transaction as a test fixture (fixtures/tx/<name>.json, raw getTransaction JSON).
//   npx tsx scripts/record-tx.ts <signature> <name>
//   npx tsx scripts/record-tx.ts --find-unwrap <name>   finds a recent Jupiter swap whose fee payer sold a token for SOL
//                                                       and whose wSOL ATA was unwrapped (closed) in the same transaction
import "./env";
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { rpcConnection } from "../lib/pool-fee-rpc";
import { snapshotFromConfirmed, received } from "../lib/received";
import { WSOL_MINT } from "../lib/mints";
import { repoRoot } from "../lib/keyfile";

const JUP_V6 = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";

async function main() {
  const conn = rpcConnection();
  const [a, b] = process.argv.slice(2);
  let sig = a;
  const name = b;
  if (!name) throw new Error("usage: record-tx.ts <signature>|--find-unwrap <name>");
  if (a === "--find-unwrap") {
    sig = "";
    const sigs = await conn.getSignaturesForAddress(new PublicKey(JUP_V6), { limit: 200 }, "confirmed");
    for (const s of sigs) {
      if (s.err) continue;
      // some recent transactions use a message version newer than v0, which this web3.js cannot decode: skip them
      const tx = await conn.getTransaction(s.signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }).catch(() => null);
      if (!tx?.meta) continue;
      const { snap, feePayer, feeLamports } = snapshotFromConfirmed(tx as never);
      // the payer's wSOL ATA is in the transaction and does not exist afterwards: either a temporary wrap the swap
      // created and closed (the common case), or a pre-existing wSOL account the cleanup closed
      const ata = getAssociatedTokenAddressSync(new PublicKey(WSOL_MINT), new PublicKey(feePayer)).toBase58();
      const closedWsol = snap.addresses.includes(ata) && !snap.post[ata];
      const soldOther = snap.addresses.some((k) => {
        const t = snap.pre[k]?.token;
        return t && t.owner === feePayer && t.mint !== WSOL_MINT && (snap.post[k]?.token?.amount ?? BigInt(0)) < t.amount;
      });
      const got = received(snap, feePayer, WSOL_MINT, feeLamports);
      if (closedWsol && soldOther && got > BigInt(0) && tx.transaction.signatures.length === 1) {
        sig = s.signature;
        console.log(`found ${sig} · payer ${feePayer} · received ${got} lamports`);
        break;
      }
    }
    if (!sig) throw new Error("no matching transaction in the last 200 Jupiter signatures; run again");
  }
  const tx = await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
  if (!tx) throw new Error("not found");
  const dir = join(repoRoot(), "fixtures/tx");
  mkdirSync(dir, { recursive: true });
  const out = { name, signature: sig, recorded_at: new Date().toISOString(), source: "mainnet getTransaction (confirmed, maxSupportedTransactionVersion 0), unmodified", tx };
  writeFileSync(join(dir, `${name}.json`), JSON.stringify(out, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2) + "\n");
  console.log(`wrote fixtures/tx/${name}.json`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});

// app-sim — drive the app's own transaction routes the way the browser does, for a PUBLIC wallet, without any key:
// /api/sell/build (or /api/reclaim/build) → /api/simulate on the exact bytes → the refusals /api/send must give
// (unsigned bytes, edited expectations, edited bytes). Writes the evidence to bench/app-sim/. Nothing is signed or sent.
//
//   npx tsx scripts/app-sim.ts --base https://landed-slip.vercel.app --owner <wallet> --mint <mint> [--fraction 1] [--slippage-bps 200]
//   npx tsx scripts/app-sim.ts --base http://localhost:3101 --owner <wallet> --reclaim
import { join } from "node:path";
import { parseArgs, rejectUnknown, stamp, writeOut, fail } from "./cli-util";
import { repoRoot } from "../lib/keyfile";

type J = Record<string, unknown>;

async function post(base: string, path: string, body: unknown): Promise<{ status: number; ms: number; json: J }> {
  const t0 = Date.now();
  const r = await fetch(base + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: r.status, ms: Date.now() - t0, json: (await r.json()) as J };
}

async function main() {
  const VALUED = ["base", "owner", "mint", "fraction", "slippage-bps", "out"];
  const args = parseArgs(process.argv.slice(2), VALUED);
  rejectUnknown(args, [...VALUED, "reclaim"]);
  const base = (args.values.get("base") ?? "http://localhost:3101").replace(/\/$/, "");
  const owner = args.values.get("owner") ?? fail("--owner required");
  const reclaim = args.flags.has("reclaim");
  const mint = args.values.get("mint");
  if (!reclaim && !mint) fail("--mint required (or --reclaim)");
  const fraction = Number(args.values.get("fraction") ?? 1);
  const slippageBps = Number(args.values.get("slippage-bps") ?? 200);
  const record: J = { tool: "scripts/app-sim.ts", base, owner, at: new Date().toISOString(), mode: "build + simulate through the app's routes; nothing signed or sent" };

  const build = reclaim ? await post(base, "/api/reclaim/build", { owner }) : await post(base, "/api/sell/build", { owner, mint, fraction, slippageBps });
  const b = build.json;
  const unit = reclaim ? (b.batches as J[] | undefined)?.[0] : b;
  record.build = { status: build.status, ms: build.ms, ...strip(b) };
  console.log(`build ${build.status} in ${build.ms} ms: ${b.ok ? "OK" : `NOT BUILT (${b.plain})`}`);
  if (!b.ok || !unit) return done(record, reclaim ? "reclaim" : "sell");
  if (!reclaim) {
    const s = b.sell as J;
    console.log(`  sell ${s.amountInUi} ${s.symbol} (${Number(s.fraction) * 100}%) → model ${s.modelOutUi} ${s.outputLabel} · route ${Number(s.routeOutRaw) / 10 ** Number(s.outDecimals)} · worst case ${Number(s.minOutRaw) / 10 ** Number(s.outDecimals)} · ${b.bytes} B · closes input ${b.closesInput}`);
  } else console.log(`  reclaim: ${b.closable} closable of ${b.tokenAccounts} accounts, ${(b.batches as J[]).length} batch(es), first ${(unit.accounts as string[]).length} closes`);

  const sim = await post(base, "/api/simulate", { tx: unit.tx, expect: unit.expect, ticket: unit.ticket });
  record.simulate = { status: sim.status, ms: sim.ms, ...sim.json };
  const c = sim.json.check as J | undefined;
  console.log(`simulate ${sim.status} in ${sim.ms} ms: ${sim.json.ok ? "PASS" : "FAIL"} · slot ${sim.json.slot} · ${sim.json.unitsConsumed} CU · ${c?.name} ${c?.ok ? "PASS" : `FAIL ${JSON.stringify(c?.violations)}`}` + (c?.received ? ` · received ${c.received} ≥ min ${c.minOut}` : "") + (c?.lamportsReturned ? ` · ${c.lamportsReturned} lamports back` : ""));

  // the refusals the send route must give
  const refusals: J[] = [];
  const unsigned = await post(base, "/api/send", { tx: unit.tx, message: unit.message, expect: unit.expect, ticket: unit.ticket, simTicket: sim.json.simTicket });
  refusals.push({ case: "unsigned bytes", status: unsigned.status, plain: unsigned.json.plain });
  const e = { ...(unit.expect as J) };
  if (e.kind === "sell") e.minOut = "1";
  else e.lamports = "999999999";
  const edited = await post(base, "/api/simulate", { tx: unit.tx, expect: e, ticket: unit.ticket });
  refusals.push({ case: "edited expectations", status: edited.status, plain: edited.json.plain });
  const raw = Buffer.from(String(unit.tx), "base64");
  raw[1 + 64 + 4 + 1 + 8] ^= 1; // a byte inside the first account key: still a valid message, no longer the ticketed one
  const tampered = await post(base, "/api/simulate", { tx: raw.toString("base64"), expect: unit.expect, ticket: unit.ticket });
  refusals.push({ case: "edited bytes", status: tampered.status, plain: tampered.json.plain });
  record.refusals = refusals;
  for (const r of refusals) console.log(`refusal · ${r.case}: ${r.status} ${r.plain}`);
  done(record, reclaim ? "reclaim" : "sell");
}

const strip = (b: J): J => ({ ...b, tx: b.tx ? `<${String(b.tx).length} b64 chars>` : undefined, message: undefined, batches: Array.isArray(b.batches) ? (b.batches as J[]).map((x) => ({ ...x, tx: `<${String(x.tx).length} b64 chars>`, message: undefined })) : undefined });

function done(record: J, kind: string) {
  const file = join(repoRoot(), "bench", "app-sim", `${kind}-${String(record.owner).slice(0, 6)}-${stamp()}.json`);
  writeOut(file, record);
  console.log(`record: ${file.slice(repoRoot().length + 1)}`);
}

main().catch((e) => fail((e as Error).message));

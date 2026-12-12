// check_submission_readiness — the repo-side gate before the human submits. Read-only. Exit 0 = ready, 1 = a FAIL,
// 2 = nothing failed but a PENDING item remains (the real signed transactions are human-gated), --strict makes PENDING fail.
//   npx tsx scripts/check_submission_readiness.ts [--submission ../submission/submission.md] [--online] [--skip-tests] [--strict]
// It fails on: placeholder text, missing required README sections / files, missing attribution, a key-like string in a
// tracked file, kitchen files in the tree, a README test count that is not the real passing count (and >= 40), copy that
// names a cut feature as if it shipped, and (--online) a dead live URL. It checks facts a command can answer; whether the
// pitch is good is not its job.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadReceipts } from "../lib/proof-receipts";
import { parseArgs, rejectUnknown } from "./cli-util";

const ROOT = join(__dirname, "..");
type Status = "PASS" | "FAIL" | "PENDING";
const results: { name: string; status: Status; detail: string }[] = [];
const add = (name: string, status: Status, detail: string) => {
  results.push({ name, status, detail });
  console.log(`${status.padEnd(7)} ${name}${detail ? " — " + detail : ""}`);
};
const read = (rel: string) => (existsSync(join(ROOT, rel)) ? readFileSync(join(ROOT, rel), "utf8") : "");
const tracked = (): string[] => execFileSync("git", ["ls-files"], { cwd: ROOT, encoding: "utf8" }).split("\n").filter(Boolean);

// terms that only describe features that were cut (K5): allowed only on a line that says they were cut
const CUT_TERMS = [/liquidity_events/i, /wallets\/\{address\}\/(transfers|trades)/i, /why[- ]is[- ]it[- ]stuck/i, /why lines?/i, /remove-liquidity/i];
const CUT_WORDS = /\b(cut|not |none|no |fail|never|dropped|removed|missed|miss|without|nothing)\b/i;

export function cutFeatureMentions(text: string): string[] {
  return text.split("\n").filter((l) => CUT_TERMS.some((t) => t.test(l)) && !CUT_WORDS.test(l) && !/feature_status/.test(l));
}

function main() {
  const args = parseArgs(process.argv.slice(2), ["submission"]);
  rejectUnknown(args, ["submission", "online", "skip-tests", "strict"]);
  const files = tracked();
  const readme = read("README.md");

  // 1. required files and sections
  for (const f of ["LICENSE", "ARCHITECTURE.md", "docs/CG-FRICTION.md", "docs/KILL-TEST.md", ".env.example", "README.md"]) add(`file ${f}`, existsSync(join(ROOT, f)) ? "PASS" : "FAIL", "");
  // README follows the readme-format canonical layout: headings matched case-insensitively; "Getting Started" is the run-it-locally section
  for (const h of ["How CoinGecko API is used", "How Solana is used", "What was built from 1 Dec", "Getting Started"]) add(`README section "${h}"`, readme.toLowerCase().includes(h.toLowerCase()) ? "PASS" : "FAIL", "");
  const shots = [...readme.matchAll(/!\[[^\]]*\]\(([^)]+)\)|<img src="([^"]+)"/g)].map((m) => m[1] ?? m[2]).filter((p) => !/^https?:/.test(p));
  const missingShots = shots.filter((p) => !existsSync(join(ROOT, p)));
  add("README screenshots / GIFs (>= 2, files exist)", shots.length >= 2 && missingShots.length === 0 ? "PASS" : "FAIL", `${shots.length} local images${missingShots.length ? `, missing: ${missingShots.join(", ")}` : ""}`);
  const fr = read("docs/CG-FRICTION.md").split("\n").filter((l) => /^#{2,3}\s+20\d\d-\d\d-\d\d/.test(l));
  add("docs/CG-FRICTION.md has >= 3 dated items", fr.length >= 3 ? "PASS" : "FAIL", `${fr.length}`);
  add("LICENSE names a licence", /MIT License|Apache License/.test(read("LICENSE")) ? "PASS" : "FAIL", "");

  // 2. attribution on every data surface
  const attr = read("app/_components/Attribution.tsx");
  add("attribution text + logo link", /On-chain data provided by/.test(attr) && /Powered by/.test(attr) && /coingecko\.com\/en\/api/.test(attr) ? "PASS" : "FAIL", "");
  const unattributed = ["app/page.tsx", "app/proof/page.tsx", "app/integrations/coingecko/page.tsx", "app/w/[address]/SlipApp.tsx"].filter((f) => !/Attribution/.test(read(f)));
  add("every data page renders <Attribution>", unattributed.length === 0 ? "PASS" : "FAIL", unattributed.join(", "));

  // 3. placeholders
  const textFiles = files.filter((f) => /\.(md|tsx?|json|ya?ml|css|mjs)$/.test(f) && !/^(bench|fixtures|e2e\/.*\.har|package-lock|seed|receipts)\//.test(f) && !f.endsWith(".har"));
  const placeholder = /\{\{[a-z_][\w.]*\}\}|\bTODO\b|\bFIXME\b|\bXXX\b|\bTBD\b|[Ll]orem ipsum|<[Yy]our[- ]/;
  const hits: string[] = [];
  for (const f of textFiles) {
    if (f === "scripts/check_submission_readiness.ts") continue;
    read(f).split("\n").forEach((l, i) => placeholder.test(l) && hits.push(`${f}:${i + 1}`));
  }
  add("no placeholder text in tracked files", hits.length === 0 ? "PASS" : "FAIL", hits.slice(0, 6).join(", "));

  // 4. key-like strings
  const keyRes: [string, RegExp][] = [
    ["CoinGecko key", /\bCG-[A-Za-z0-9]{16,}\b/],
    ["private key block", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
    ["64-number secret-key array", /\[\s*(\d{1,3}\s*,\s*){63}\d{1,3}\s*\]/],
    ["key in a URL", /[?&](api[-_]?key|token)=[A-Za-z0-9_-]{16,}/i],
    ["env assignment with a value", /^(COINGECKO_API_KEY|SOLANA_RPC_TOKEN|RPC_TOKEN|UPSTASH_REDIS_REST_TOKEN|LANDED_KEY_SALT|LANDED_TICKET_SECRET)=\S{6,}/m],
    ["88-char base58 outside receipts/bench (a secret key, not a signature)", /\b[1-9A-HJ-NP-Za-km-z]{87,88}\b(?!\))/],
  ];
  const keyHits: string[] = [];
  for (const f of files.filter((p) => !/^(package-lock\.json|public\/)/.test(p) && !/\.(png|jpg|gif|ico|har)$/.test(p))) {
    const body = read(f);
    for (const [name, re] of keyRes) {
      if (name.startsWith("88-char") && /^(bench|receipts|fixtures|test|e2e|docs)\//.test(f)) continue; // signatures live there
      if (re.test(body)) keyHits.push(`${f} (${name})`);
    }
  }
  add("no key-like string in a tracked file", keyHits.length === 0 ? "PASS" : "FAIL", keyHits.slice(0, 5).join(", "));
  const gl = spawnSync("gitleaks", ["detect", "--source", ROOT, "--log-opts=--all", "--no-banner"], { encoding: "utf8" });
  add("gitleaks over the whole history", gl.error ? "PENDING" : gl.status === 0 ? "PASS" : "FAIL", gl.error ? "gitleaks not installed here" : gl.status === 0 ? "" : (gl.stdout + gl.stderr).trim().split("\n").slice(-3).join(" | "));

  // 5. kitchen files
  const kitchen = files.filter((f) => /(^|\/)(CLAUDE\.md|AGENTS\.md|\.claude\/|\.entire\/|progress\.md|radar|HUMAN-TODO)/i.test(f) || /^specs\//.test(f));
  add("no kitchen files tracked", kitchen.length === 0 ? "PASS" : "FAIL", kitchen.join(", "));

  // 6. test count
  if (!args.flags.has("skip-tests")) {
    const outFile = join(mkdtempSync(join(tmpdir(), "landed-vitest-")), "report.json");
    spawnSync("npx", ["vitest", "run", "--reporter=json", `--outputFile=${outFile}`], { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    let passed = 0;
    let failed = 0;
    try {
      const j = JSON.parse(readFileSync(outFile, "utf8"));
      passed = j.numPassedTests;
      failed = j.numFailedTests;
    } catch {
      /* leaves 0 */
    }
    const stated = [...readme.matchAll(/\b(\d{2,4})\s+(?:unit\s+|property\s+)?tests?\b/g)].map((m) => Number(m[1]));
    add("tests pass and number >= 40", failed === 0 && passed >= 40 ? "PASS" : "FAIL", `${passed} passed, ${failed} failed`);
    add("README states the real test count", stated.includes(passed) ? "PASS" : "FAIL", `README says ${stated.join("/") || "nothing"}; vitest ran ${passed}`);
  }

  // 7. receipts: human-gated, so PENDING until real ones exist
  const rc = loadReceipts(join(ROOT, "receipts"));
  const sell = rc.some((r) => r.kind === "sell");
  const rec = rc.some((r) => r.kind === "reclaim");
  add("real signed Sell receipt in receipts/", sell ? "PASS" : "PENDING", sell ? "" : "the human signs it (HUMAN-TODO)");
  add("real signed Reclaim receipt in receipts/", rec ? "PASS" : "PENDING", rec ? "" : "the human signs it (HUMAN-TODO)");
  const shipped = [...readme.matchAll(/solscan\.io\/tx\/([1-9A-HJ-NP-Za-km-z]+)/g)].map((m) => m[1]);
  const known = new Set(rc.map((r) => r.signature));
  const unknown = shipped.filter((s) => !known.has(s));
  add("every signature the README links is in receipts/", unknown.length === 0 ? "PASS" : "FAIL", unknown.map((s) => s.slice(0, 8)).join(", "));

  // 8. cut features named as if shipped (README + submission copy)
  const sub = args.values.get("submission") ?? join(ROOT, "..", "submission", "submission.md");
  const copy: [string, string][] = [["README.md", readme]];
  if (existsSync(sub)) copy.push([sub, readFileSync(sub, "utf8")]);
  else console.log(`note    submission copy not found at ${sub}: only the repo is checked`);
  for (const [name, body] of copy) {
    const m = cutFeatureMentions(body);
    add(`${name === "README.md" ? name : "submission copy"} does not present a cut feature as shipped`, m.length === 0 ? "PASS" : "FAIL", m.slice(0, 2).map((l) => l.trim().slice(0, 80)).join(" | "));
  }
  if (existsSync(sub)) {
    const open = readFileSync(sub, "utf8").match(/\{\{[a-z_][\w.]*\}\}/g) ?? [];
    add("submission copy has no unresolved {{value}}", open.length === 0 ? "PASS" : "FAIL", [...new Set(open)].slice(0, 5).join(" "));
  }

  // 9. live URL
  const live = readme.match(/\*\*Live:\*\*\s*(https?:\/\/\S+)/)?.[1] ?? readme.match(/\[!\[Live[^\]]*\]\([^)]*\)\]\((https?:\/\/[^)\s]+)\)/)?.[1];
  add("README names a live URL", live ? "PASS" : "FAIL", live ?? "");
  const done = () => {
    const fail = results.filter((r) => r.status === "FAIL").length;
    const pend = results.filter((r) => r.status === "PENDING").length;
    console.log(`\n${results.filter((r) => r.status === "PASS").length} pass · ${fail} fail · ${pend} pending`);
    process.exit(fail ? 1 : pend ? (args.flags.has("strict") ? 1 : 2) : 0);
  };
  if (args.flags.has("online") && live) {
    fetch(live).then((r) => {
      add("live URL answers 200", r.status === 200 ? "PASS" : "FAIL", `${r.status} ${live}`);
      done();
    }, (e) => {
      add("live URL answers 200", "FAIL", String(e).slice(0, 80));
      done();
    });
  } else done();
}

if (require.main === module) main();

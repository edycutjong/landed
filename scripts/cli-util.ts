// Shared bits of the two signing CLIs (sell-cli, reclaim-cli) and receipt.ts. No key handling here (lib/keyfile.ts).
import { execFileSync } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, relative } from "node:path";
import { repoRoot } from "../lib/keyfile";

export type Args = { flags: Set<string>; values: Map<string, string>; positional: string[] };

/** `--name value`, `--name=value`, bare `--flag`; `valued` lists the names that take a value. */
export function parseArgs(argv: string[], valued: string[]): Args {
  const a: Args = { flags: new Set(), values: new Map(), positional: [] };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (!t.startsWith("--")) {
      a.positional.push(t);
      continue;
    }
    const [k, inline] = t.slice(2).split(/=(.*)/s, 2);
    if (valued.includes(k)) {
      const v = inline ?? argv[++i];
      if (v === undefined || v.startsWith("--")) throw new Error(`--${k} needs a value`);
      a.values.set(k, v);
    } else if (inline !== undefined) throw new Error(`--${k} takes no value`);
    else a.flags.add(k);
  }
  return a;
}

export function rejectUnknown(a: Args, known: string[]): void {
  for (const k of [...a.flags, ...a.values.keys()]) if (!known.includes(k)) throw new Error(`unknown option --${k}`);
}

export const stamp = (d = new Date()) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");

export const bigintJson = (x: unknown) => JSON.stringify(x, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2) + "\n";

export function writeOut(path: string, data: unknown): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bigintJson(data));
  return path;
}

/** Commit one file in the build repo (the pre-registration proof). Returns the short hash; throws when git refuses. */
export function gitCommit(path: string, message: string): string {
  const root = repoRoot();
  const rel = relative(root, path);
  execFileSync("git", ["-C", root, "add", "--", rel], { stdio: "pipe" });
  execFileSync("git", ["-C", root, "commit", "-m", message, "--", rel], { stdio: "pipe" });
  return execFileSync("git", ["-C", root, "rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim();
}

/** Ask the human to type `word`. Non-TTY input never confirms (use --yes deliberately). */
export async function confirmTyped(prompt: string, word: string): Promise<boolean> {
  if (!process.stdin.isTTY) return false;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(`${prompt} Type ${word} to continue: `)).trim() === word;
  } finally {
    rl.close();
  }
}

export function fail(msg: string, code = 1): never {
  console.error(`✗ ${msg}`);
  process.exit(code);
}

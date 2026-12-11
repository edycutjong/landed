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

const git = (args: string[], timeout = 30_000) => {
  try {
    return execFileSync("git", ["-C", repoRoot(), ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout }).trim();
  } catch (e) {
    const err = e as { stderr?: string; message: string };
    throw new Error(`git ${args[0]} failed: ${(err.stderr || err.message).trim().split("\n").slice(-3).join(" | ")}`);
  }
};

/** Commit files in the build repo (the pre-registration proof). Returns the short hash; throws with git's own reason. */
export function gitCommit(paths: string | string[], message: string): string {
  const rels = (Array.isArray(paths) ? paths : [paths]).map((p) => relative(repoRoot(), p));
  git(["add", "--", ...rels]);
  git(["commit", "-m", message, "--", ...rels]);
  return git(["rev-parse", "--short", "HEAD"]);
}

/** Best-effort push of the current branch; returns null on success, else the reason (never throws). */
export function gitPush(): string | null {
  try {
    git(["push", "-q"], 15_000);
    return null;
  } catch (e) {
    return (e as Error).message;
  }
}

/** Ask the human to type `word` within `timeoutMs`. */
export async function confirmTyped(prompt: string, word: string, timeoutMs = Infinity): Promise<"yes" | "no" | "timeout" | "no-tty"> {
  if (!process.stdin.isTTY) return "no-tty";
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  let timer: NodeJS.Timeout | undefined;
  try {
    const answer = rl.question(`${prompt} Type ${word} to continue: `).then((a) => (a.trim() === word ? ("yes" as const) : ("no" as const)));
    if (!Number.isFinite(timeoutMs)) return await answer;
    const late = new Promise<"timeout">((r) => (timer = setTimeout(() => r("timeout"), Math.max(0, timeoutMs))));
    return await Promise.race([answer, late]);
  } finally {
    if (timer) clearTimeout(timer);
    rl.close();
  }
}

export const confirmHelp = { "no-tty": "stdin is not a terminal: run the command directly in a terminal (or pass --yes only if you mean it)", no: "not confirmed", timeout: "too late: the prediction's freshness window closed" } as const;

export function fail(msg: string, code = 1): never {
  console.error(`✗ ${msg}`);
  process.exit(code);
}

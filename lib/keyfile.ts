// The only code in this repo that touches a private key — and only when the human passes `--send --keyfile <path>`.
// Build agents and tests never read a real key: the tests generate a throwaway keypair inside the test.
//
// Refuses a keyfile inside the repository (resolved through symlinks), so a key can never be committed by accident,
// and refuses one readable by other users.
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, relative, isAbsolute, resolve } from "node:path";
import { Keypair } from "@solana/web3.js";

/** The repository root: the nearest ancestor of this file that holds package.json (build/). */
export function repoRoot(start = __dirname): string {
  let d = resolve(start);
  for (;;) {
    if (existsSync(join(d, "package.json"))) return realpathSync(d);
    const up = dirname(d);
    if (up === d) throw new Error("repo root not found");
    d = up;
  }
}

const inside = (child: string, parent: string) => {
  const r = relative(parent, child);
  return r === "" || (!r.startsWith("..") && !isAbsolute(r));
};

/** Throws unless `path` is a keyfile we are willing to read. Returns the resolved real path. */
export function checkKeyfilePath(path: string, root = repoRoot()): string {
  if (!path) throw new Error("--send needs --keyfile <path>");
  const abs = resolve(path);
  if (!existsSync(abs)) throw new Error(`keyfile not found: ${abs}`);
  const real = realpathSync(abs);
  const realRoot = realpathSync(root);
  if (inside(real, realRoot) || inside(abs, realRoot)) {
    throw new Error(`refused: the keyfile is inside the repository (${realRoot}). Keep keys outside the tree, e.g. ~/.config/landed/`);
  }
  if (process.platform !== "win32" && (statSync(real).mode & 0o077) !== 0) {
    throw new Error(`refused: ${real} is readable by other users; run: chmod 600 ${real}`);
  }
  return real;
}

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/** Plain base58 decode (no checksum), so a wallet export needs no extra dependency. */
export function base58Decode(s: string): Uint8Array {
  let n = BigInt(0);
  for (const ch of s) {
    const v = B58.indexOf(ch);
    if (v < 0) throw new Error("not base58");
    n = n * BigInt(58) + BigInt(v);
  }
  const out: number[] = [];
  while (n > BigInt(0)) {
    out.unshift(Number(n % BigInt(256)));
    n /= BigInt(256);
  }
  for (const ch of s) {
    if (ch !== "1") break;
    out.unshift(0);
  }
  return Uint8Array.from(out);
}

const FORMAT_HELP =
  "expected either a solana-keygen keyfile (a JSON array of 64 numbers, e.g. from `solana-keygen new -o <file>`) or the base58 private key a wallet app exports (Phantom / Solflare: Settings → export private key), alone in the file";

/** The 64-byte secret key from a keyfile's text: a JSON array of 64 numbers, or one base58 string of 64 bytes. */
export function parseSecret(text: string): Uint8Array {
  const t = text.trim();
  if (t.startsWith("[")) {
    let arr: unknown;
    try {
      arr = JSON.parse(t);
    } catch {
      throw new Error(`keyfile is not valid JSON; ${FORMAT_HELP}`);
    }
    if (!Array.isArray(arr) || arr.length !== 64 || !arr.every((x) => Number.isInteger(x) && x >= 0 && x <= 255)) throw new Error(`keyfile JSON is not 64 bytes; ${FORMAT_HELP}`);
    return Uint8Array.from(arr as number[]);
  }
  let bytes: Uint8Array;
  try {
    bytes = base58Decode(t);
  } catch {
    throw new Error(`keyfile is neither a JSON array nor base58; ${FORMAT_HELP}`);
  }
  if (bytes.length !== 64) throw new Error(`base58 key decodes to ${bytes.length} bytes, not 64 (is that a public address?); ${FORMAT_HELP}`);
  return bytes;
}

/** Loads a keyfile (solana-keygen JSON or a base58 export) after `checkKeyfilePath`; checks the pair is consistent. */
export function loadKeyfile(path: string, root = repoRoot()): Keypair {
  const real = checkKeyfilePath(path, root);
  try {
    return Keypair.fromSecretKey(parseSecret(readFileSync(real, "utf8")));
  } catch (e) {
    const m = (e as Error).message;
    throw new Error(m.includes("expected either") ? m : `keyfile rejected (${m}); ${FORMAT_HELP}`);
  }
}

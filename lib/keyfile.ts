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

/** Loads a Solana CLI keyfile (JSON array of 64 bytes) after `checkKeyfilePath`. */
export function loadKeyfile(path: string, root = repoRoot()): Keypair {
  const real = checkKeyfilePath(path, root);
  const bytes = JSON.parse(readFileSync(real, "utf8"));
  if (!Array.isArray(bytes) || bytes.length !== 64) throw new Error("keyfile must be a JSON array of 64 bytes (solana-keygen format)");
  return Keypair.fromSecretKey(Uint8Array.from(bytes));
}

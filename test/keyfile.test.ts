// The key guard: a keyfile inside the repository is refused (also through a symlink), by the library and by both CLIs
// end to end. The key used here is a THROWAWAY generated inside the test; no real key is ever read.
import { afterAll, describe, expect, it } from "vitest";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { Keypair } from "@solana/web3.js";
import { checkKeyfilePath, loadKeyfile, repoRoot } from "../lib/keyfile";

const root = repoRoot();
const kp = Keypair.generate();
const insideDir = mkdtempSync(join(root, ".tmp-keytest-"));
const outsideDir = mkdtempSync(join(tmpdir(), "landed-keytest-"));
const write = (p: string, mode = 0o600) => {
  writeFileSync(p, JSON.stringify(Array.from(kp.secretKey)));
  chmodSync(p, mode);
  return p;
};
const inside = write(join(insideDir, "throwaway.json"));
const outside = write(join(outsideDir, "throwaway.json"));
const loose = write(join(outsideDir, "loose.json"), 0o644);
const link = join(outsideDir, "link.json");
symlinkSync(inside, link);
mkdirSync(join(outsideDir, "nested"), { recursive: true });

afterAll(() => {
  rmSync(insideDir, { recursive: true, force: true });
  rmSync(outsideDir, { recursive: true, force: true });
});

const cli = (script: string, args: string[]) =>
  spawnSync(process.execPath, [join(root, "node_modules/tsx/dist/cli.mjs"), join(root, "scripts", script), ...args], {
    cwd: root,
    encoding: "utf8",
    timeout: 60_000,
    env: { ...process.env, SOLANA_RPC_URL: "http://127.0.0.1:9", LANDED_NO_UPSTASH: "1" }, // refusal must happen before any network call
  });

describe("keyfile guard", { timeout: 30_000 }, () => {
  it("refuses a keyfile inside the repository", () => {
    expect(() => checkKeyfilePath(inside, root)).toThrow(/inside the repository/);
    expect(() => loadKeyfile(inside, root)).toThrow(/inside the repository/);
  });

  it("refuses a symlink outside the repository that points inside it", () => {
    expect(() => checkKeyfilePath(link, root)).toThrow(/inside the repository/);
  });

  it("refuses a keyfile other users can read", () => {
    expect(() => checkKeyfilePath(loose, root)).toThrow(/readable by other users/);
  });

  it("loads a private keyfile outside the repository (throwaway key generated in this test)", () => {
    expect(loadKeyfile(outside, root).publicKey.toBase58()).toBe(kp.publicKey.toBase58());
  });

  it("sell-cli --send refuses the in-repo keyfile before touching the network", () => {
    const r = cli("sell-cli.ts", ["--plan", "k3", "--send", "--keyfile", inside]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/refused: the keyfile is inside the repository/);
    expect(r.stdout).not.toMatch(/SEND ·/);
  });

  it("reclaim-cli --send refuses the in-repo keyfile before touching the network", () => {
    const r = cli("reclaim-cli.ts", ["--send", "--keyfile", inside]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/refused: the keyfile is inside the repository/);
  });

  it("--send refuses --out (the K3 guard reads receipts/) and --mint on a K3-PLAN mint (K3 goes through --plan k3)", () => {
    const a = cli("sell-cli.ts", ["--mint", "F9CpWoyeBJfoRB8f2pBe2ZNPbPsEE76mWZWme3StsvHK", "--send", "--keyfile", outside]);
    expect(a.status).not.toBe(0);
    expect(a.stderr).toMatch(/is a K3-PLAN mint: sell it with --plan k3/);
    const b = cli("sell-cli.ts", ["--plan", "k3", "--send", "--keyfile", outside, "--out", outsideDir]);
    expect(b.status).not.toBe(0);
    expect(b.stderr).toMatch(/drop --out/);
  });

  it("a keyfile is never read without --send, and --send never runs without one", () => {
    const a = cli("sell-cli.ts", ["--plan", "k3", "--keyfile", outside]);
    expect(a.status).not.toBe(0);
    expect(a.stderr).toMatch(/only read together with --send/);
    const b = cli("sell-cli.ts", ["--plan", "k3", "--send"]);
    expect(b.status).not.toBe(0);
    expect(b.stderr).toMatch(/--send needs --keyfile/);
  });
});

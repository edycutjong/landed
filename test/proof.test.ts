import { describe, expect, it, vi } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "../scripts/proof-data";
import committed from "../lib/proof-data.json";
import { isRealSignature, loadReceipts } from "../lib/proof-receipts";
import summary from "../bench/summary.json";

const SIG = "5".repeat(87);

describe("/proof data", () => {
  it("lib/proof-data.json is exactly what the committed bench files generate (nothing typed by hand)", () => {
    expect(JSON.parse(JSON.stringify(build()))).toEqual(committed);
  });
  it("the error histogram sums to the 200 and its three middle bins are the 174 within 10%", () => {
    const h = committed.k2.histogram;
    expect(h.reduce((a, b) => a + b.n, 0)).toBe(summary.killTest.n);
    expect(h[3].n + h[4].n + h[5].n).toBe(summary.killTest.agree);
  });
  it("every source file hash is a sha256", () => {
    for (const s of committed.sources) expect(s.sha256).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("real receipts only", () => {
  const dir = mkdtempSync(join(tmpdir(), "landed-rcpt-"));
  const put = (f: string, o: unknown) => writeFileSync(join(dir, f), JSON.stringify(o));
  it("lists a landed sell and the landed batches of a reclaim; skips fixtures, failed fills, unsent files", () => {
    put("a-PEPE.receipt.json", { signature: SIG, fill: true, owner: "O", landedOutUi: 3.35, deltaPct: 0.4, k3: { pass: true }, time: "t" });
    put("b-fail.receipt.json", { signature: "6".repeat(87), fill: false });
    put("c-e2e.receipt.json", { signature: "E2E" + "7".repeat(84), fill: true });
    put("d-reclaim.receipt.json", {
      receipts: [
        { signature: "8".repeat(87), accounts: ["x", "y"], state: "landed", receipt: { fill: true, owner: "O", landedOutUi: 0.01 } },
        { signature: "9".repeat(87), accounts: ["z"], state: "signed, broadcasting", receipt: null },
      ],
    });
    put("e-bad.receipt.json", { signature: "short", fill: true });
    writeFileSync(join(dir, "broken.receipt.json"), "{nope");
    writeFileSync(join(dir, "K3-PLAN.md"), "plan");
    const r = loadReceipts(dir);
    expect(r.map((x) => x.kind + ":" + x.signature[0])).toEqual(["sell:5", "reclaim:8"]);
    expect(r[0]).toMatchObject({ landedUi: 3.35, deltaPct: 0.4, k3Pass: true });
    expect(r[1].closed).toBe(2);
  });
  it("a missing folder is no receipts, and fixture/short signatures are not real", () => {
    expect(loadReceipts(join(dir, "nope"))).toEqual([]);
    expect(isRealSignature("E2E" + "7".repeat(84))).toBe(false);
    expect(isRealSignature(SIG)).toBe(true);
  });
  it("every receipt /proof would list from this repo is a real, landed fill with an on-chain-shaped signature", () => {
    const r = loadReceipts(join(__dirname, "..", "receipts"));
    for (const x of r) {
      expect(isRealSignature(x.signature)).toBe(true);
      expect(x.landedUi).toBeGreaterThan(0);
      if (x.k3Pass !== null) expect(typeof x.deltaPct).toBe("number");
    }
    // a plan file (prediction written before a send) is never a receipt
    expect(r.every((x) => !x.file.endsWith(".plan.json"))).toBe(true);
  });
});

describe("scan counter", () => {
  it("never counts a wallet we picked ourselves, and never invents a number without the store", async () => {
    vi.resetModules();
    const { bumpScanCounter, readScanCounter } = await import("../lib/scan-cache");
    const { TEAM_WALLETS } = await import("../lib/team-wallets");
    expect(TEAM_WALLETS.size).toBeGreaterThan(30);
    expect(TEAM_WALLETS.has("Evi9u3B5E5FhkPecKwn8EJ7GuMWghSBv8aR8sBurbcM2")).toBe(true);
    expect(await bumpScanCounter([...TEAM_WALLETS][0])).toBeNull();
    expect(await readScanCounter()).toBeNull(); // no Upstash in tests
  });
});

describe("readiness: cut features", () => {
  it("flags a cut feature presented as shipped, allows one described as cut", async () => {
    const { cutFeatureMentions } = await import("../scripts/check_submission_readiness");
    expect(cutFeatureMentions("The drawer shows why it is stuck: the largest remove-liquidity event.")).toHaveLength(1);
    expect(cutFeatureMentions("The 'why is it stuck' lines were cut: coverage 0% against a 70% bar.")).toHaveLength(0);
    expect(cutFeatureMentions("Uses wallets/{address}/transfers to find the sender.")).toHaveLength(1);
  });
});

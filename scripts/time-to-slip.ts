// time-to-slip — cold-scan time from opening /w/<address> to the stamped figure on screen, on the deployed app, in a real
// (headless) Chromium. Run BEFORE the video is recorded; the video and README quote only this measurement.
//   PW_CHROMIUM=<path to a chromium> npx tsx scripts/time-to-slip.ts [--base URL] [--wallets a,b,c] [--pace-s 22]
// Scans are spaced --pace-s apart on purpose: the app limits itself to 100 CoinGecko requests a minute (a cold scan is about 30),
// and an unpaced run of 15 wallets was refused after the third scan (bench/time-to-slip-20261212T035709Z.json, kept).
// "Cold" = the server answered /api/scan with cached:false (the 10-minute scan cache did not have the wallet). A wallet
// that answers cached is reported separately and never counted in the cold p50/p90. Output: bench/time-to-slip-<UTC>.json.
import { join } from "node:path";
import { chromium } from "@playwright/test";
import { parseArgs, rejectUnknown, stamp, writeOut } from "./cli-util";
import { repoRoot } from "../lib/keyfile";
import holdout from "../seed/holdout-wallets.json";
import demo from "../seed/demo-wallets.json";

const q = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)] : null;
};

async function main() {
  const args = parseArgs(process.argv.slice(2), ["base", "wallets", "viewport", "pace-s"]);
  rejectUnknown(args, ["base", "wallets", "viewport", "pace-s"]);
  const base = (args.values.get("base") ?? "https://landed-slip.vercel.app").replace(/\/$/, "");
  const d = demo as { buildWallet?: { address: string }; unselected?: { address: string } };
  const defaults = [d.buildWallet?.address, d.unselected?.address, ...(holdout as { wallets: { address: string }[] }).wallets.slice(0, 8).map((w) => w.address)].filter((a): a is string => !!a);
  const wallets = (args.values.get("wallets")?.split(",") ?? defaults).filter(Boolean);
  const paceMs = Number(args.values.get("pace-s") ?? 22) * 1000; // the app holds itself to 100 CoinGecko requests a minute; a cold scan is ~30, so scans are spaced out
  const [vw, vh] = (args.values.get("viewport") ?? "1280x720").split("x").map(Number);
  const browser = await chromium.launch(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {});
  const rows: { wallet: string; cold: boolean | null; stampMs: number | null; scanServerMs: number | null; scanStatus?: number | null; error?: string }[] = [];
  for (const w of wallets) {
    const page = await browser.newPage({ viewport: { width: vw, height: vh } });
    let cold: boolean | null = null;
    let serverMs: number | null = null;
    let scanStatus: number | null = null;
    let scanError: string | null = null;
    page.on("response", async (r) => {
      if (r.url().includes("/api/scan?")) {
        scanStatus = r.status();
        const j = (await r.json().catch(() => null)) as { scan?: { cached?: boolean }; serverMs?: number; error?: string } | null;
        cold = j?.scan ? !j.scan.cached : null;
        serverMs = j?.serverMs ?? null;
        scanError = j?.error ?? null;
      }
    });
    const t0 = Date.now();
    try {
      await page.goto(`${base}/w/${w}`, { waitUntil: "domcontentloaded" });
      await page.waitForSelector(".stamp .stamp-fig, .failure", { timeout: 90_000 });
      const failed = await page.locator(".failure").count();
      rows.push({ wallet: w, cold, stampMs: failed ? null : Date.now() - t0, scanServerMs: serverMs, scanStatus, ...(failed ? { error: `the page showed a failure: ${(await page.locator(".failure").first().innerText()).slice(0, 120)} (scan ${scanStatus} ${scanError ?? ""})` } : {}) });
    } catch (e) {
      rows.push({ wallet: w, cold, stampMs: null, scanServerMs: serverMs, scanStatus, error: `${String(e).slice(0, 60)} (scan ${scanStatus} ${scanError ?? "no /api/scan response seen"})` });
    }
    console.log(`${w.slice(0, 6)}… ${rows.at(-1)!.stampMs ?? "no stamp"} ms ${cold === null ? "" : cold ? "cold" : "cached"}`);
    await page.close();
    if (w !== wallets[wallets.length - 1]) await new Promise((r) => setTimeout(r, paceMs));
  }
  await browser.close();
  const coldMs = rows.filter((r) => r.cold && r.stampMs !== null).map((r) => r.stampMs as number);
  const out = {
    tool: "scripts/time-to-slip.ts",
    base,
    at: new Date().toISOString(),
    viewport: `${vw}x${vh}`,
    paceSeconds: paceMs / 1000,
    what: "ms from page load start to .stamp-fig visible, headless Chromium on this machine's network",
    cold: { n: coldMs.length, p50: q(coldMs, 0.5), p90: q(coldMs, 0.9), min: coldMs.length ? Math.min(...coldMs) : null, max: coldMs.length ? Math.max(...coldMs) : null },
    cachedRuns: rows.filter((r) => r.cold === false).length,
    failed: rows.filter((r) => r.stampMs === null).length,
    rows,
  };
  const file = join(repoRoot(), "bench", `time-to-slip-${stamp()}.json`);
  writeOut(file, out);
  console.log(`\ncold n=${out.cold.n} p50 ${out.cold.p50} ms p90 ${out.cold.p90} ms; ${out.cachedRuns} cached, ${out.failed} failed; wrote ${file.slice(repoRoot().length + 1)}`);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});

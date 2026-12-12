// slip-figures — read the figures the deployed slip actually shows for one wallet, in a real (headless) Chromium, and
// commit them. Every number on the README hero, the OG card and the thumbnails is copied from the file this writes, never
// typed by hand, so each one greps to bench/.
//   PW_CHROMIUM=<path to a chromium> npx tsx scripts/slip-figures.ts [--base URL] [--wallet ADDRESS]
// Default wallet = the demo build wallet (the README screenshot wallet). Output: bench/slip-figures-<UTC>.json.
import { join } from "node:path";
import { chromium } from "@playwright/test";
import { parseArgs, rejectUnknown, stamp, writeOut } from "./cli-util";
import { repoRoot } from "../lib/keyfile";
import demo from "../seed/demo-wallets.json";

const text = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();

async function main() {
  const args = parseArgs(process.argv.slice(2), ["base", "wallet"]);
  rejectUnknown(args, ["base", "wallet"]);
  const base = (args.values.get("base") ?? "https://landed-slip.vercel.app").replace(/\/$/, "");
  const wallet = args.values.get("wallet") ?? (demo as { buildWallet?: { address: string } }).buildWallet?.address;
  if (!wallet) throw new Error("no --wallet and no buildWallet in seed/demo-wallets.json");
  const browser = await chromium.launch(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {});
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const url = `${base}/w/${wallet}`;
    const t0 = Date.now();
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await page.waitForSelector(".stamp .stamp-fig, .failure", { timeout: 90_000 });
    if (await page.locator(".failure").count()) throw new Error(`the page showed a failure: ${text(await page.locator(".failure").first().innerText())}`);
    await page.waitForTimeout(2500); // the struck claim types itself out before the stamp settles; read the settled slip
    const grab = async (sel: string) => ((await page.locator(sel).count()) ? text(await page.locator(sel).first().innerText()) : null);
    const bites = await page.locator(".bites .ledger li").evaluateAll((lis) =>
      lis.map((li) => ({
        token: (li.querySelector("strong")?.textContent ?? "").trim(),
        check: (li.querySelector(".badge-inline")?.textContent ?? "").trim(),
        claim: (li.querySelector(".bite-figs s")?.textContent ?? "").trim(),
        lands: (li.querySelector(".bite-figs b")?.textContent ?? "").trim(),
        haircut: (li.querySelector(".bite-h")?.textContent ?? "").trim(),
      })),
    );
    const out = {
      what: "figures read off the deployed slip page (headless Chromium), copied verbatim into the README hero, OG card and thumbnails",
      url,
      wallet,
      readAt: new Date().toISOString(),
      msToStamp: Date.now() - t0,
      pricedLine: await grab(".slip-meta, .priced"),
      claim: await grab(".claim"),
      stampCap: await grab(".stamp-cap"),
      stampFig: await grab(".stamp-fig"),
      lossLine: await grab(".loss"),
      bites,
    };
    const file = join(repoRoot(), "bench", `slip-figures-${stamp()}.json`);
    writeOut(file, out);
    console.log(JSON.stringify(out, null, 1));
    console.log(`→ ${file}`);
  } finally {
    await browser.close();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

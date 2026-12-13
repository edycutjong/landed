// Paste a wallet → the slip → watch-only gate (I7) → connect → Sell sheet: five checks, Sign enabled only after the
// mainnet simulation passed (I3) → the wallet signs exactly the simulated bytes → the receipt stub.
//
// Every /api/* response is replayed from a HAR recorded live (scan, pools, Jupiter quotes, the sell build and its
// mainnet simulation). The wallet is a test double that exposes the public address only and returns the transaction
// unsigned; /api/send and /api/receipt are therefore STUBBED (no key, nothing is broadcast): the stubbed receipt reports
// the recorded route quote as landed. Real receipts come only from signed mainnet transactions (receipts/).
import { expect, test, type Page } from "@playwright/test";
import { PublicKey } from "@solana/web3.js";
import { readFileSync } from "node:fs";

const ADDR = "Evi9u3B5E5FhkPecKwn8EJ7GuMWghSBv8aR8sBurbcM2";
const HAR = "fixtures/e2e/slip-sell.har";
const RECORD = !!process.env.RECORD;

async function replay(page: Page) {
  if (RECORD) return page.routeFromHAR(HAR, { url: "**/api/**", update: true, updateContent: "embed", notFound: "abort" });
  // Match recorded entries by method + path + query (+ body for POSTs), not host: the same fixtures then run against
  // the local build and the live deploy (BASE_URL=https://landed.edycu.dev, or the original landed-slip.vercel.app).
  type Entry = { request: { method: string; url: string; postData?: { text?: string } }; response: { status: number; headers: { name: string; value: string }[]; content: { text?: string; encoding?: string } } };
  const entries: Entry[] = JSON.parse(readFileSync(HAR, "utf8")).log.entries;
  const key = (method: string, url: string) => {
    const u = new URL(url);
    return `${method} ${u.pathname}${u.search}`;
  };
  await page.route("**/api/**", async (route) => {
    const req = route.request();
    const k = key(req.method(), req.url());
    const hits = entries.filter((e) => key(e.request.method, e.request.url) === k);
    const e = hits.find((h) => (h.request.postData?.text ?? null) === (req.postData() ?? null)) ?? hits[0];
    if (!e) return route.abort();
    const c = e.response.content;
    const body = c.encoding === "base64" ? Buffer.from(c.text ?? "", "base64") : (c.text ?? "");
    const headers = Object.fromEntries(e.response.headers.filter((h) => !/^(content-length|content-encoding|transfer-encoding)$/i.test(h.name)).map((h) => [h.name, h.value]));
    await route.fulfill({ status: e.response.status, headers, body });
  });
}

async function mockWallet(page: Page) {
  const pk = Array.from(new PublicKey(ADDR).toBytes());
  await page.addInitScript(
    ({ ADDR, pk }) => {
      const account = { address: ADDR, publicKey: new Uint8Array(pk), chains: ["solana:mainnet"], features: ["solana:signTransaction"], label: "E2E" };
      const wallet = {
        version: "1.0.0",
        name: "E2E Wallet",
        icon: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAxIDEiLz4=",
        chains: ["solana:mainnet"],
        accounts: [] as unknown[],
        features: {
          "standard:connect": { version: "1.0.0", connect: async () => ((wallet.accounts = [account]), { accounts: [account] }) },
          "standard:disconnect": { version: "1.0.0", disconnect: async () => {} },
          "standard:events": { version: "1.0.0", on: () => () => {} },
          "solana:signTransaction": {
            version: "1.0.0",
            supportedTransactionVersions: ["legacy", 0],
            signTransaction: async (...inputs: Array<{ transaction: Uint8Array }>) => inputs.map((i) => ({ signedTransaction: i.transaction })),
          },
        },
      };
      const reg = ({ register }: { register: (w: unknown) => void }) => register(wallet);
      window.addEventListener("wallet-standard:app-ready", (e) => reg((e as CustomEvent).detail));
      window.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: reg }));
    },
    { ADDR, pk },
  );
}

test("watch-only: Sell is off with the reason; the slip still paints from recorded CoinGecko data", async ({ page }) => {
  await replay(page);
  await page.goto("/");
  await page.getByRole("textbox", { name: "Solana wallet address" }).fill(ADDR);
  await page.locator("form button[type=submit]").click();
  await expect(page).toHaveURL(new RegExp(`/w/${ADDR}$`), { timeout: 30_000 });
  await expect(page.locator("article.slip .loss").getByText(/never reaches you/)).toBeVisible({ timeout: 60_000 });
  const row = page.locator("#b-thin .row").first();
  await row.locator("summary").first().click();
  await expect(row.locator("button.btn.sell")).toBeDisabled();
  await expect(row.getByText("Watch-only: connect Evi9…bcM2 to act")).toBeVisible();
});

test("connected as the scanned wallet: simulate, then sign the simulated bytes, then the receipt", async ({ page }) => {
  await replay(page);
  await mockWallet(page);
  let built: { message: string; expect: unknown } | null = null;
  let sentMessage: string | null = null;
  page.on("response", async (r) => {
    if (r.url().endsWith("/api/sell/build")) built = await r.json();
  });
  await page.route("**/api/send", async (route) => {
    const body = route.request().postDataJSON();
    const { VersionedTransaction } = await import("@solana/web3.js");
    sentMessage = Buffer.from(VersionedTransaction.deserialize(Buffer.from(body.tx, "base64")).message.serialize()).toString("base64");
    await route.fulfill({ json: { ok: true, signature: "E2E".repeat(29), resimulated: false } });
  });
  await page.route("**/api/receipt", async (route) => {
    const { signature, expect: e } = route.request().postDataJSON();
    await route.fulfill({
      json: {
        status: "landed",
        receipt: { signature, kind: "sell", owner: ADDR, outMint: e.outputMint, outDecimals: e.outDecimals, predictedOut: e.predictedOut, routeQuoteOut: e.routeQuoteOut, routeMinOut: e.minOut, landedOut: e.routeQuoteOut, landedOutUi: Number(e.routeQuoteOut) / 10 ** e.outDecimals, networkFeeLamports: 5000, ataRentLamports: 0, rent: { locked: "0", returned: "0", created: [], closed: [] }, fill: true, deltaPct: null, routeDeltaPct: 0, usd: {}, slot: 1, time: null, err: null },
      },
    });
  });

  test.setTimeout(RECORD ? 300_000 : 90_000);
  await page.goto(`/w/${ADDR}`);
  await expect(page.locator("article.slip .loss").getByText(/never reaches you/)).toBeVisible({ timeout: 60_000 });
  // rows settle once every route check is back (live, that is up to a minute through the Jupiter limiter)
  await expect(page.getByText(/all quotes back after/)).toBeAttached({ timeout: RECORD ? 240_000 : 30_000 });
  await page.getByRole("button", { name: "Connect E2E Wallet" }).click();
  await expect(page.locator(".wallet-card .ok-line")).toContainText("Sell and Reclaim are on");

  const row = page.locator("#b-thin .row").first();
  await row.locator("summary").first().click();
  await row.locator("button.btn.sell").click();
  const sheet = page.locator("dialog.sheet[open]");
  await expect(sheet.locator(".plain").first()).toContainText(/You send .* Expected to receive about .* Worst case/, { timeout: 30_000 });
  const sign = sheet.getByRole("button", { name: "Sign and sell" });
  await expect(sheet.locator(".step.ok")).toHaveCount(5, { timeout: 30_000 });
  await expect(sign).toBeEnabled();
  await sign.click();
  // The stubbed receipt reports the recorded route quote as landed, so the verdict must follow the recorded numbers:
  // within 2% of the prediction -> "Matched", otherwise "Off our prediction by <delta>" (a re-recording on a thin pool can land either side).
  const ex = built!.expect as { predictedOut: string; routeQuoteOut: string };
  const delta = ((Number(ex.routeQuoteOut) - Number(ex.predictedOut)) / Number(ex.predictedOut)) * 100;
  const want = Math.abs(delta) <= 2 ? /Matched our prediction · within 2%/i : new RegExp(`Off our prediction by [−+]${Math.abs(delta).toFixed(2).replace(".", "\\.")}%`, "i");
  await expect(sheet.locator(".rcpt-stamp")).toHaveText(want, { timeout: 20_000 });
  if (process.env.SHOT) {
    await page.waitForTimeout(3500); // let the stamp land and the stub tear
    await sheet.screenshot({ path: process.env.SHOT });
  }
  expect(sentMessage).not.toBeNull();
  expect(sentMessage).toBe(built!.message); // the wallet was handed exactly the simulated message
  await page.keyboard.press("Escape");
  // the stub ticks only a fill within 2% of the prediction; a recording that landed outside it shows the amount without a tick
  await expect(page.locator(".stub .tick")).toHaveCount(Math.abs(delta) <= 2 ? 1 : 0);
});

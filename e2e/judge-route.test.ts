// /judge must answer a judge who has nothing: no wallet, no cookie, no key. A fresh browser context per test, no storage.
import { expect, test } from "@playwright/test";

test("/judge answers 200 with the claim and the tour, with no session and no credentials", async ({ browser }) => {
  const ctx = await browser.newContext({ storageState: undefined });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const res = await page.goto("/judge");
  expect(res?.status()).toBe(200);
  await expect(page.getByText("CoinGecko prices your wallet at one number. Selling it lands less. Landed shows the gap before you sign.")).toBeVisible();
  await expect(page.getByRole("heading", { name: "What to click, in order" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "The real sale: the K3 receipt" })).toBeVisible();
  await expect(page.locator(".jg-steps > li")).toHaveCount(6);
  expect(await page.locator('a[href*="solscan.io/tx/"]').count()).toBeGreaterThan(0);
  expect(errors).toEqual([]);
  await ctx.close();
});

test("/architecture.html is served standalone (the diagram page the README links)", async ({ page }) => {
  const res = await page.goto("/architecture.html");
  expect(res?.status()).toBe(200);
  await expect(page.locator("svg").first()).toBeVisible();
});

test("the landing page, the pitch deck and the article are served at their clean URLs (next.config rewrites)", async ({ page }) => {
  for (const [path, needle] of [
    ["/landing", "what lands"],
    ["/deck", "Landed"],
    ["/blog/naive-baseline-beat-my-model", "The baseline that beat it"],
  ] as const) {
    const res = await page.goto(path);
    expect(res?.status(), path).toBe(200);
    expect(await page.content(), path).toContain(needle);
  }
});

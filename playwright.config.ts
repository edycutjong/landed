// One E2E over the real app with every /api/* response replayed from a HAR recorded live on mainnet
// (fixtures/e2e/slip-sell.har; re-record with `npm run e2e:record` against a PRODUCTION build served with the operator's keys:
// `npm run build && scripts/with-env.sh npx next start -p 3101`. Not `next dev`: dev mode runs effects twice, records two
// builds with different tickets, and the replay then answers the simulate request with the wrong one).
// Start the app first (`npm run build && npm run start`, port 3101) or point BASE_URL at a running one.
import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "e2e",
  timeout: 90_000,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: process.env.BASE_URL ?? "http://localhost:3101",
    viewport: { width: 1280, height: 900 },
    // PW_CHROMIUM: a local Chromium when the pinned one is not installed (CI runs `npx playwright install chromium`)
    launchOptions: process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {},
  },
  webServer: process.env.BASE_URL ? undefined : { command: "npm run start", port: 3101, reuseExistingServer: true, timeout: 120_000 },
});

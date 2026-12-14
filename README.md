<div align="center">
  <img src="docs/assets/icon-animated.svg" alt="Landed icon" width="144">
  <h1>Landed 🧾</h1>
  <p><em>CoinGecko prices your wallet at one number. Selling it lands less. Landed shows the gap before you sign.</em></p>
  <img src="docs/assets/readme-hero-animated.svg" alt="Landed — strikes CoinGecko's price × balance and stamps what a sale would actually land: on a real wallet, $3,005.84 struck, about $2,773.41 lands, −$232.43 never reaches you" width="100%">
  <br/>
  <br/>

  [![Judge Tour](https://img.shields.io/badge/🧭_Judge-Tour_(3_min)-a5301f?style=for-the-badge)](https://landed.edycu.dev/judge)
  [![Demo Video](https://img.shields.io/badge/▶_Demo-Video_(2_min)-FF0000?style=for-the-badge&logo=youtube&logoColor=white)](https://youtu.be/ls3pDLPEx58)
  [![Live Demo](https://img.shields.io/badge/🚀_Live-Demo-06b6d4?style=for-the-badge)](https://landed.edycu.dev)
  [![Proof](https://img.shields.io/badge/📊_Measured-Proof-f59e0b?style=for-the-badge)](https://landed.edycu.dev/proof)
  [![Landing](https://img.shields.io/badge/🧾_Landing-Page-c2410c?style=for-the-badge)](https://landed.edycu.dev/landing)
  [![Pitch Deck](https://img.shields.io/badge/📑_Pitch-Deck-0f766e?style=for-the-badge)](https://landed.edycu.dev/deck)
  [![Architecture](https://img.shields.io/badge/🏗️_Architecture-Diagram-1d1b16?style=for-the-badge)](https://landed.edycu.dev/architecture.html)
  [![X Post](https://img.shields.io/badge/𝕏_Launch-Post-000000?style=for-the-badge&logo=x&logoColor=white)](https://x.com/edycutjong/status/2131967476854644847)
  [![dev.to](https://img.shields.io/badge/DEV-Write--up-0A0A0A?style=for-the-badge&logo=devdotto&logoColor=white)](https://dev.to/edycutjong/i-pre-registered-my-price-impact-model-the-naive-baseline-beat-it-177-to-174-1n24)
  [![Built for Long Tail](https://img.shields.io/badge/Superteam_Earn-Long_Tail-8b5cf6?style=for-the-badge)](https://superteam.fun/earn/hackathon/long-tail/)
  [![Track](https://img.shields.io/badge/🏁_Track-Consumer_Apps-b45309?style=for-the-badge)](https://superteam.fun/earn/hackathon/long-tail/)

  <br/>

  [![CI](https://github.com/edycutjong/landed/actions/workflows/ci.yml/badge.svg)](https://github.com/edycutjong/landed/actions/workflows/ci.yml)
  [![License](https://img.shields.io/badge/License-MIT-yellow?style=flat)](LICENSE)
  ![Next.js](https://img.shields.io/badge/Next.js_16-black?style=flat&logo=nextdotjs)
  ![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?style=flat&logo=typescript&logoColor=white)
  ![CoinGecko API](https://img.shields.io/badge/CoinGecko_API-8dc63f?style=flat)
  ![Solana](https://img.shields.io/badge/Solana-9945ff?style=flat&logo=solana&logoColor=white)
  ![Jupiter](https://img.shields.io/badge/Jupiter-c7f284?style=flat)
  ![RPC Fast](https://img.shields.io/badge/RPC_Fast-111?style=flat)
  ![Vercel](https://img.shields.io/badge/Vercel-000?style=flat&logo=vercel)
  [![CodeQL](https://github.com/edycutjong/landed/actions/workflows/codeql.yml/badge.svg)](https://github.com/edycutjong/landed/actions/workflows/codeql.yml)
  [![Deploy](https://github.com/edycutjong/landed/actions/workflows/deploy.yml/badge.svg)](https://github.com/edycutjong/landed/actions/workflows/deploy.yml)
  [![Release](https://img.shields.io/github/v/release/edycutjong/landed?sort=semver)](https://github.com/edycutjong/landed/releases/latest)

</div>

---

## 📸 See it in Action

<p align="center">
  <img src="docs/broll.gif" alt="A real, cold scan of a wallet on the live app: the struck CoinGecko figure, the stamp that lands, then the sell slider swept 100% → 10% → 100%" width="720">
</p>

The loop above is one real take of the deployed app ([`landed-slip.vercel.app`](https://landed-slip.vercel.app), the same deployment that now also answers at [`landed.edycu.dev`](https://landed.edycu.dev)) scanning a
public wallet cold: 19 long-tail tokens, CoinGecko $3,387.80 struck (priced 12 Dec 10:03 UTC), **$3,182.54 lands, −$205.26 (6.1%)**. The hero above shows the same wallet priced earlier that day (12 Dec 04:22 UTC; $3,005.84 → $2,773.41), so the totals differ: each is a separate live read. Every figure on screen was
read from the page and is logged in [`bench/broll-figures-20261212T100425Z.json`](bench/broll-figures-20261212T100425Z.json). The scan wait is the only part
sped up, and it is labelled on screen; the pill there counts the real request time (3.4 s for this scan: `scan-request` 6323 ms → `scan-response` 9725 ms in the figures file).

![The appraisal slip for a real wallet: CoinGecko's figure struck, what would land stamped](docs/screenshots/slip-desktop.png)

| On a phone | The biggest bites, each checked against a live quote |
|---|---|
| <img src="docs/screenshots/slip-phone.png" alt="The slip on a 390 px phone" width="260"> | <img src="docs/screenshots/buckets.png" alt="The biggest bites, each checked against a live Jupiter quote" width="520"> |

## 💡 The Problem & Solution

### The Problem

CoinGecko prices a wallet at price × balance. For a long-tail token that is not what a sale returns: the pool is
shallow, the fee is taken, and some positions cannot be sold at all. The gap between the struck figure and the
cash is only discovered at the moment of the swap.

### The Solution

**CoinGecko prices your wallet at one number. Selling it lands less. Landed shows the gap before you sign:** paste a
Solana wallet and it stamps what a sale would really land, per token, at the size you choose, then asks Jupiter for a live
quote on each stamped position and takes it off the stamp when the two disagree by more than 10% (a position whose quote
cannot be had stays on, marked "live quote unavailable").

**Measured, not claimed:** what Landed adds over CoinGecko's price × balance is the number for the size *you* pick, from
one scan, a live Jupiter quote asked for every stamped position, and a named line for everything that cannot be sold. On 200
held-out positions the estimate came within 10% of a live quote 174 times (87.0%), from a median of 29 CoinGecko calls
per scan. A naive estimate (CoinGecko's price minus the pool fee, no depth) scored 177 of 200, so the depth model is not a
better single number, and we publish that beside it. Every row is in [`bench/`](bench/); the error spread, the misses
and the worst over-promise are on [`/proof`](https://landed.edycu.dev/proof).

## 🏗️ Architecture & Tech Stack

### Architecture

Open it live, full size and selectable: **[landed.edycu.dev/architecture.html](https://landed.edycu.dev/architecture.html)** (tap the image too).

[![Landed architecture: a read-only appraisal above a tear line (the wallet address goes to /api/scan, which reads CoinGecko and Solana RPC; the exit model in the browser predicts $2,773.41 against CoinGecko's $3,005.84), and below it a gated Sell or Reclaim path: build, simulate, sign in the wallet, send, receipt.](docs/architecture.png)](https://landed.edycu.dev/architecture.html)

Sign stays off until the exact bytes pass simulation; `/api/send` then checks the build ticket and the simulation
ticket, or re-simulates if the wallet edited the transaction. Every file, route and function in the figure is checked to exist by
`test/architecture.test.ts`. Live page: [landed.edycu.dev/architecture.html](https://landed.edycu.dev/architecture.html) · source: [`docs/architecture.html`](docs/architecture.html) · in depth: [`ARCHITECTURE.md`](ARCHITECTURE.md).

### Tech stack

| Layer | Used |
|---|---|
| App | Next.js 16 (App Router), TypeScript, plain CSS |
| Prices, pools, balances | CoinGecko API (official `@coingecko/coingecko-typescript` SDK) |
| Chain | Solana mainnet; `@solana/web3.js` v1, `@solana/spl-token`, Wallet Standard wallets; keyed RPC by RPC Fast |
| Routes | Jupiter quote and swap-instructions (no platform fee) |
| Shared cache and counters | Upstash Redis (in-process fallback) |
| Tests | Vitest, fast-check, Playwright |
| Host | Vercel |

## 🏆 CoinGecko API Integration

### How CoinGecko API is used

One scan, all live on Solana mainnet:

1. CoinGecko `/onchain/wallets/{address}/balances` (paged), `tokens/multi` (top pools, reserves, spot price) and
   `pools/multi` (DEX, launchpad migration) → the slip paints. Pool fees are read from on-chain pool state, because
   CoinGecko returns `pool_fee_percentage` as null on Solana.
2. Then, streamed in while you read: the deeper pool list for the top positions (`tokens/{mint}/pools`), every token
   account from the RPC (empty ones = rent you can take back), and a **Jupiter route check for every position in the
   stamp** (SOL, USDC and USDT excepted), largest first. A position whose model and route disagree by more than 10%
   leaves the stamp for a named line; one whose check could not run stays on it, marked "live quote unavailable".
3. The model (`lib/exit-model.ts`, constant product, spot-anchored, fee included) runs in the browser with the class
   verdicts and error band frozen before the accuracy check, so the sell slider is instant and sends no quote.

The four endpoints, what each gives the model and what it would take without them: [`/integrations/coingecko`](https://landed.edycu.dev/integrations/coingecko). What was hard about building on it, dated and written for the CoinGecko team: [`docs/CG-FRICTION.md`](docs/CG-FRICTION.md). Median **29 CoinGecko calls per scan** (max 44; `bench/summary.json`), and one scan answers every size on the sell slider.

The slip carries its fetch time and endpoints, and each position's drawer lists its sources and times; positions the model cannot appraise are counted on named
lines under the slip, never inside the struck figure or the stamp.

## ⛓️ Live Deployment

**No wallet connection is needed to scan** — only Sell and Reclaim need one. Live on Solana mainnet at https://landed.edycu.dev (also served at https://landed-slip.vercel.app).

### How Solana is used

- **Reads:** every token account of the wallet (Token and Token-2022) from a keyed RPC; pool fees decoded from on-chain pool state; one Jupiter route per stamped position.
- **Sells:** a v0 transaction built by `lib/sell-tx.ts` → `lib/build-tx.ts` (no platform fee), simulated on mainnet before the Sign button turns on.
- **Reclaims:** empty token accounts closed to return their rent, built and simulated the same way.
- **Wallets:** any Wallet Standard wallet is detected automatically (the Android Mobile Wallet Adapter is in the adapter but has not been tried on a device). Only the wallet you scanned can act; any other, or none, is watch-only and can *preview* a sale or a Reclaim (simulated, never signed).
- **One signed transaction exists:** the K3 sell, signed through the CLI ([`3VoWecZu…`](https://solscan.io/tx/3VoWecZubpJjsCXKqLCaKT8Nze2qfe2kivYgEketaLXH4NCw2hTC3io7tbXHmEHfgHbdFSWF6iYwmHYMAd696npf), receipt in [`receipts/`](receipts/); `receipts/K3-PLAN.md` is the verbatim pre-registration written before it, so its "not in `scripts/` yet" notes were true then). Two earlier K3 attempts in `receipts/` and `bench/sell-sim/` have `sent: null`: they were simulations that were not sent. Neither the app's own Sell button nor a Reclaim has been signed yet.

<details><summary>The checks before anything is signed</summary>

Before the Sign button turns on, the app re-fetches that token's pools from
CoinGecko, asks Jupiter for one route at the chosen size, builds the v0 transaction with the same code as the CLIs
(`lib/sell-tx.ts` → `lib/build-tx.ts`; no platform fee), and simulates exactly those bytes, checking the simulated
balances: you receive at least the worst case, the input is debited no more than the amount sold, no other token
balance drops, and no account is closed (except the sold token's own emptied account on a 100% sale, and a wSOL account being
unwrapped), handed to another owner or given a delegate (Sell); or only the planned empty
accounts close and all their rent returns (Reclaim). The network fee may not exceed 0.005 SOL. The server broadcasts
only bytes that passed that simulation; if your wallet changes the transaction while signing, only a priority fee,
Lighthouse assertions or a memo may be added, and the changed bytes are simulated and checked again. The
receipt is read back from the confirmed transaction and compared with the prediction.
A simulated mainnet run of both through the deployed app, for public wallets, is in
[`bench/app-sim/`](bench/app-sim/). **One signed transaction exists**: the K3 sell, signed through the CLI ([`3VoWecZu…`](https://solscan.io/tx/3VoWecZubpJjsCXKqLCaKT8Nze2qfe2kivYgEketaLXH4NCw2hTC3io7tbXHmEHfgHbdFSWF6iYwmHYMAd696npf), receipt in
[`receipts/`](receipts/)). Neither the app's own Sell button nor a Reclaim has been signed yet; until the wallet owner signs, the app and
the CLIs only simulate, and `/proof` lists a transaction only once its signature is in `receipts/`.

</details>

## 📊 Engineering Rigor

### The honest scorecard


Measured on 200 positions of held-out wallets, with the model's settings frozen and hashed before the run
(`bench/PREDICTION.md`); every row is committed in [`bench/`](bench/) and charted on `/proof`. (By individual DEX: ahead on Raydium, 72 vs 69 of 76; behind on PumpSwap, 64 vs 69 of 84, and Meteora DAMM v2, 9 vs 10 of 11; tied on Raydium CLMM and Orca.)

| | |
|---|---|
| Estimate within 10% of a live route quote | **174 of 200 (87.0%)**; counting the 60 sampled positions that had no route at all as misses, 174 of 260 (66.9%) |
| The same, at 25% of the balance | 190 of 199 (95.5%) |
| **Against a model with no pool depth** (CoinGecko's price × balance minus the fee of the pool the model picked) | **177 of 200 (88.5%)**: the depth model did *not* beat it at full size overall, on Sellable, on haircuts above 5%, on stale pools, by DEX class, by route pool or on PumpSwap |
| How far the estimate over-promised | P95 +3.4% (bar: ≤ 25% at the P95). **The tail is real:** 3 of 200 were more than 10% above their route; the worst, BETS (Sellable), was +1,886% (we said $31.54, the route paid $1.59) |
| Real signed transactions | **1 so far**: the K3 sell (about $3 of PEPE into USDC, signed with the wallet owner's key through the CLI). The frozen model predicted 2.984928 USDC (committed before the send), **2.984928 landed**, Δ 0% against a 2% bar: [`3VoWecZu…`](https://solscan.io/tx/3VoWecZubpJjsCXKqLCaKT8Nze2qfe2kivYgEketaLXH4NCw2hTC3io7tbXHmEHfgHbdFSWF6iYwmHYMAd696npf). Not yet signed: a Sell through the app, a Reclaim, a haircut-sized sale |

What Landed adds over the naive figure is the number for the size *you* pick from one scan, the live route check that takes
a position off the stamp when estimate and quote disagree, and named lines for everything that cannot be sold. It does not
claim a better single estimate than the naive one. Details: [`docs/MODEL.md`](docs/MODEL.md), [`docs/KILL-TEST.md`](docs/KILL-TEST.md).

### Limits (known so far)


- **Pool fee:** CoinGecko does not return `pool_fee_percentage` for Solana pools (null on all 94 pools
  whose response the day-0 probe recorded, out of 96 probed (`docs/KILL-TEST.md`), and on all 149 recorded pools since). The fee is read from on-chain state (pool account, config account,
  or PumpSwap's global config). Where it is not, Raydium AMM v4 pools (owner confirmed) and PumpSwap pools use a
  labelled DEX default and any other pool is left unresolved (curve and unknown pools are model-invalid first).
  Each position's drawer on the slip shows which ("read on-chain" or "the exchange's published default"). Details: `docs/MODEL.md`.
- **No "why is it stuck" lines:** remove-liquidity events are not tracked for most Solana DEXes, and wallet history
  comes in 30-day windows. Coverage was 0% and 16.7% on 30 stand-in stuck tokens (small pools or no trade in 30 days) against a 70% bar, so these lines were cut.
- **Routes:** for thin tokens, Jupiter's route often uses a different pool from the one CoinGecko lists first. 22 of
  50 sampled long-tail mints had no route at all; on the slip those holdings are listed under "Can't be sold" with
  "no route at this size right now", and get no price.
- **Pool depth vs the naive estimate:** on the same 200 positions, CoinGecko's price minus the pool fee (no depth at
  all) was within 10% of the route 177 times (88.5%) vs the model's 174. On Sellable positions they tie (135 of 138);
  on positions where the model predicts a haircut above 5% the naive estimate did better (42 vs 39 of 62). At full size
  the depth model does not beat the naive estimate in any slice we cut (overall, Sellable, haircut above 5%, stale, DEX
  class, route pool, PumpSwap); at 25% of the balance it is ahead in one slice, by one position
  (Sellable, 164 vs 163), but the naive estimate is also ahead overall there (192 vs 190 of 199; `bench/summary.json`, `bench/positions-2026-12-11.jsonl`).
- **One pool per token:** the model sells into the deepest eligible pool only, and its misses are mostly
  under-predictions, but a split is not their main cause: 20 of the 23 went through the model's own pool in one hop, and
  19 of the 23 came from one held-out wallet (mostly PumpSwap; the breakdown is on `/proof`, from `scripts/proof-data.ts`). Summing each position's second-pool output gives a loose upper bound on what a split could add:
  median $3,276.86 across the 15 holdout wallets, against a median band half-width of $255.38 (different wallets; the
  bound exceeds the wallet's whole modelled value in 4 of 15). Measured against route quotes, a wallet's route total
  exceeded the model by at most 9.4% ($581.44 on that wallet; the largest dollar gap was $684.48, 3.2%), and the 3
  wallets outside the band all had route totals above it.
- **Rate budget:** this app holds itself to 100 CoinGecko requests a minute (the key is shared), and a cold scan is about 30
  calls, so a burst of more than about three cold scans in a minute is answered with "CoinGecko rate budget for this app is
  spent for this minute" and a retry time, never with a guessed figure. An unpaced run of 15 wallets hit this after the third
  (`bench/time-to-slip-20261212T035709Z.json`, kept); the paced run (which still had its first 2 scans refused, as above) is the timing we quote.
- **Meteora DLMM, bonding curves and unknown DEX types** are not in the stamp: they did not reach the pre-registered 15
  routed positions per size in the per-class test (DLMM: 9).

## 🚀 Getting Started

### Prerequisites

Node.js, a CoinGecko Pro API key and a Solana RPC URL.

### Installation

```bash
npm ci
cp .env.example .env.local   # a CoinGecko Pro API key (this build ran on a hackathon key: 500 requests a minute, 500,000 credits a month) + a Solana RPC URL
npm run dev                  # http://localhost:3101
npm test                     # 292 tests across 30 files (Vitest: unit, property-based, component, recorded fixtures)
npm run e2e                  # Playwright on recorded fixtures: needs `npm run build` first and a Chromium (npx playwright install chromium)
```

Main environment variables (all server-side; `.env.example` lists them): `COINGECKO_API_KEY` (+ `COINGECKO_BASE_URL`),
`SOLANA_RPC_URL` (+ `SOLANA_RPC_TOKEN`), `JUPITER_BASE_URL`; optional `UPSTASH_REDIS_REST_URL` / `_TOKEN` (shared scan
cache and rate counters; in-process without them), `LANDED_KEY_SALT` (required on any Vercel deployment: it salts the
cache keys and keys the transaction tickets) and `LANDED_TICKET_SECRET` (optional override for the ticket key), `LANDED_CG_RPM` (≤ 100) and `LANDED_CG_MONTHLY` (default 100,000).

The CoinGecko key is shared with other apps, so this one holds itself to ≤ 100 requests a minute across instances and
100,000 a month (both counted in Upstash; without it each instance falls back to 25 requests a minute and no monthly cap), with a per-network
limit on the routes that spend it; past any of them it says so and stops.

**Reproduce the accuracy check** (live; needs the two keys above):

```bash
npx tsx scripts/bench.ts --reproduce --limit 20   # the K2 procedure on the first 20 routed positions, ~60 CoinGecko calls
```

It refuses to run if the code's config hash differs from the frozen one and never overwrites the committed results. Our run
on 12 Dec: 18 of 20 within 10% on the first run (`bench/reproduce-20261212T031426Z.json`); re-run on the final code that evening (the only later commit changes the scan-counter epoch): 20 of 20 routed positions within 10% (`bench/reproduce-20261212T152612Z.json`, 41 CoinGecko calls); 20 positions are a smoke check, not the K2 result.
The full 200 is `--k2` (about 440 calls). Other scripts: `npm run smoke:live` (a six-check smoke test of the deployed app: pages, one scan, a refused junk send; its dated output
is in `bench/smoke-live-*.json`), `scripts/time-to-slip.ts` (cold load-to-stamp time, opening `/w/<wallet>` directly on the deployed app: p50 7.4 s (nearest-rank), p90 32.9 s, min 5.8 s over 9 cold scans (1 of 10 was served from cache and is excluded; none refused) on the final code, re-run at 15:32 UTC on 12 Dec: `bench/time-to-slip-20261212T153209Z.json`; two scans took about 20 s and one 32.9 s while the same CoinGecko key was shared with other apps, so treat the tail as real. The first run that morning, before the reveal waited for step 2, gave p50 5.0 s, max 5.9 s over 8 cold scans: `bench/time-to-slip-20261212T040138Z.json`; headless Chromium at 1280×720, scans spaced 22 s apart),
`scripts/check_submission_readiness.ts` (the repo-side gate before submitting).

## 🧪 Testing & CI


**292 tests in 30 files** (Vitest: unit, property-based with fast-check, component, recorded fixtures) plus **5 Playwright
tests in 2 files**, run on every push to `main` and every pull request by a six-stage pipeline
([`.github/workflows/ci.yml`](.github/workflows/ci.yml)); none of it needs a key or spends a CoinGecko call:

| Stage | What runs |
|---|---|
| 1 · Quality | eslint, `tsc` (after `next typegen`), the Vitest suite with v8 coverage, `/proof` data re-derived from `bench/` and compared, on Node 22 and 24 (22 only on pull requests) |
| 2 · Security | key-like string grep over tracked files (except the lockfile, the readiness script and `.github`), gitleaks over the pushed commits, `npm audit` (fails on critical; the open high advisories are upstream Solana libraries, see [`.github/SECURITY.md`](.github/SECURITY.md)), licence check |
| 3 · Build | `next build` once, with a client bundle budget |
| 4 · E2E | Playwright on recorded fixtures (`/api/*` responses recorded from live mainnet and replayed from a HAR: watch-only gate, connect, build, simulate, the wallet is handed exactly the simulated message; `/api/send` and `/api/receipt` are stubbed, so nothing is broadcast and the receipt in that test is not from the chain), `/judge` with no session, `/landing`, `/deck` and the article at their clean URLs, and a **fresh clone** that builds from `.env.example` alone |
| 5 · Performance | Lighthouse CI on `/`, `/judge`, `/proof`, `/integrations/coingecko` (accessibility below 0.9 fails) |
| 6 · Deploy gate | all of the above green |

Then [`deploy.yml`](.github/workflows/deploy.yml) deploys exactly that commit to Vercel production, records it as a
[GitHub Deployment](https://github.com/edycutjong/landed/actions/workflows/deploy.yml) (environment `production`,
https://landed.edycu.dev) and checks both domains answer. Vercel's own auto-deploy of `main` is off (`vercel.json`): production
is deployed by `deploy.yml` after CI passes on a push to `main` (a manual `workflow_dispatch` can redeploy `main` without that gate). [`release.yml`](.github/workflows/release.yml) tags semantic versions
from the commit messages ([releases](https://github.com/edycutjong/landed/releases)); CodeQL runs on its own, and a weekly full-history gitleaks
scan is scheduled. Local counts for this state: `bench/ci-local-20261213.txt`. (Until the repository went public on 13 Dec 2026 GitHub Actions was off, so the quality, key-grep, gitleaks, build and E2E commands were run by hand in a clean clone at
`9b42fe0`; the dated log is `bench/ci-by-hand-20261212.txt`.)

Architecture, every box tied to a real file (`test/architecture.test.ts` fails if one goes missing): [`ARCHITECTURE.md`](ARCHITECTURE.md) and the [diagram above](#architecture).

## 🗺️ Roadmap

### What was built from 1 Dec


The hackathon window opened on 1 Dec; this repository's history starts at 11 Dec 20:38 UTC (12 Dec 03:38 in UTC+7) with the first
commit (`85a3d76`, "B0/K0: first live CoinGecko call"). Nothing in it predates that, and what came before (planning) is not
published. Roughly in commit order (a few early commits were amended before the first push):

1. **Day-0 probes (K0, K1, K4, K5).** CoinGecko, the keyed Solana RPC and Jupiter were each called live on Solana mainnet before any product code
   ([`docs/KILL-TEST.md`](docs/KILL-TEST.md)). One feature (the "why is it stuck" lines) failed its coverage bar and was cut.
2. **The model** (`lib/exit-model.ts`, `lib/cg.ts`, on-chain pool-fee decoders): CoinGecko reserves and spot price, constant
   product, fee included, class by class.
3. **The accuracy check** (K1b per class, then K2 on held-out wallets with the config hash committed first: `a1cb420`, 22:57:56 UTC, about 40 seconds before the first K2 scan at 22:58:38 UTC; the run finished 23:07:58 UTC): `scripts/bench.ts`, `bench/`.
4. **Transactions** (`lib/build-tx.ts`, `lib/sell-tx.ts`, `lib/reclaim.ts`): Sell and Reclaim built, simulated and checked
   against the simulated balances before anything is signed; CLIs and app share one code path.
5. **The slip UI**, wallet connection, receipts, then the proof pages, CI and this README.

Added on 13 Dec: the [landing page](https://landed.edycu.dev/landing), the [pitch deck](https://landed.edycu.dev/deck), the [judge tour](https://landed.edycu.dev/judge), the custom domain and the CI/CD pipeline above.

Not built: native/Seeker app, "why is it stuck" lines (cut, K5), splitting a sale across pools.

## 📽️ Demo Materials

- Live app: https://landed.edycu.dev · landing: https://landed.edycu.dev/landing · pitch deck: https://landed.edycu.dev/deck · judge tour (3 minutes, no wallet): https://landed.edycu.dev/judge ([`JUDGE.md`](JUDGE.md)) · measured results: https://landed.edycu.dev/proof · CoinGecko integration: https://landed.edycu.dev/integrations/coingecko · architecture: https://landed.edycu.dev/architecture.html
- [`docs/broll.gif`](docs/broll.gif) (the loop above) · [`docs/architecture.png`](docs/architecture.png) · [`docs/screenshots/`](docs/screenshots/)

## 📄 License

Licensed under the [MIT License](LICENSE).

## 🙏 Acknowledgments

On-chain data provided by GeckoTerminal · Powered by CoinGecko API · Solana RPC by RPC Fast · Routes by Jupiter · Scan cache by Upstash · Hosted on Vercel.

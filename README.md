<p align="center">
  <img src="docs/assets/readme-hero-animated.svg" alt="Landed — strikes CoinGecko's price × balance and stamps what a sale would actually land: on a real wallet, $3,005.84 struck, about $2,773.41 lands, −$232.43 never reaches you" width="100%">
</p>

# Landed

**CoinGecko prices your wallet at one number. Selling it lands less. Landed shows the gap before you sign:** paste a
Solana wallet and it stamps what a sale would really land, per token, at the size you choose, then checks each stamped
position against a live Jupiter quote and takes it off the stamp when the two disagree by more than 10%.

**Measured, not claimed:** the estimate came within 10% of a live quote on 174 of 200 held-out positions (87.0%), from a
median of 29 CoinGecko calls per scan. A naive estimate with no pool depth scored 177 of 200, so the depth model did not
beat it overall; the worst over-promise was BETS (+1,886%); the per-token "why" lines were cut after they failed their
own test. All of it is on [`/proof`](https://landed-slip.vercel.app/proof) and in [`bench/`](bench/).

**Live:** https://landed-slip.vercel.app (no wallet connection needed to scan; connect the scanned wallet to Sell or Reclaim) · **Proof:** https://landed-slip.vercel.app/proof

![Next.js](https://img.shields.io/badge/Next.js_16-000?logo=nextdotjs) ![TypeScript](https://img.shields.io/badge/TypeScript-3178c6?logo=typescript&logoColor=fff) ![CoinGecko API](https://img.shields.io/badge/CoinGecko_API-8dc63f) ![Solana](https://img.shields.io/badge/Solana-9945ff?logo=solana&logoColor=fff) ![Jupiter](https://img.shields.io/badge/Jupiter-c7f284) ![RPC Fast](https://img.shields.io/badge/RPC_Fast-111) ![Vercel](https://img.shields.io/badge/Vercel-000?logo=vercel)

![The appraisal slip for a real wallet: CoinGecko's figure struck, what would land stamped](docs/screenshots/slip-desktop.png)

| On a phone | The biggest bites, each checked against a live quote |
|---|---|
| <img src="docs/screenshots/slip-phone.png" alt="The slip on a 390 px phone" width="260"> | <img src="docs/screenshots/buckets.png" alt="The biggest bites, each checked against a live Jupiter quote" width="520"> |

## The honest scorecard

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

## How Coingecko API is used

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

The four endpoints, what each gives the model and what it would take without them: [`/integrations/coingecko`](https://landed-slip.vercel.app/integrations/coingecko). Median **29 CoinGecko calls per scan** (max 44; `bench/summary.json`), and one scan answers every size on the sell slider.

The slip carries its fetch time and endpoints, and each position's drawer lists its sources and times; positions the model cannot appraise are counted on named
lines under the slip, never inside the struck figure or the stamp.

## How Solana is used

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

## Architecture

![Landed architecture as built. Above a tear line, the slip only reads: the slip page sends a wallet address to server routes (lib/scan.ts, lib/cg.ts, lib/pool-fee-rpc.ts, lib/route-check.ts) that call CoinGecko, Solana RPC and Jupiter, and the exit model in the browser stamps what a sale would land ($3,005.84 struck, $2,773.41 stamped, on a real wallet). Below the tear: Sell or Reclaim, build, simulate and check, sign in the wallet, send and receipt.](docs/architecture.png)

Two paths, split where the app's slip is torn: above the tear nothing can sign; below it the Sign button stays off until
the exact bytes pass simulation, and `/api/send` re-checks whatever the wallet hands back. Drawn from the code as built; every file, route and function in it is checked by
`test/architecture.test.ts`. Source: [`docs/architecture.html`](docs/architecture.html) · in depth: [`ARCHITECTURE.md`](ARCHITECTURE.md).

## What was built from 1 Dec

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

Not built: pitch deck, native/Seeker app, "why is it stuck" lines (cut, K5), splitting a sale across pools.

## Run it locally

```bash
npm ci
cp .env.example .env.local   # a CoinGecko Pro API key (this build ran on a hackathon key: 500 requests a minute, 500,000 credits a month) + a Solana RPC URL
npm run dev                  # http://localhost:3101
npm test                     # 284 tests across 28 files (Vitest: unit, property-based, component, recorded fixtures)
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
on 12 Dec: 18 of 20 within 10% (`bench/reproduce-20261212T031426Z.json`); 20 positions are a smoke check, not the K2 result.
The full 200 is `--k2` (about 440 calls). Other scripts: `npm run smoke:live` (a six-check smoke test of the deployed app: pages, one scan, a refused junk send; its dated output
is in `bench/smoke-live-*.json`), `scripts/time-to-slip.ts` (cold load-to-stamp time, opening `/w/<wallet>` directly on the deployed app: p50 5.0 s (nearest-rank; arithmetic median 5.1 s), max 5.9 s over 8 cold scans; 10 were attempted and the first 2 were refused by the app's own CoinGecko budget; headless Chromium at 1280×720, scans spaced 22 s apart; `bench/time-to-slip-20261212T040138Z.json`),
`scripts/check_submission_readiness.ts` (the repo-side gate before submitting).

## Tests and CI

**284 tests in 28 files**, run on every push to `main` and every pull request, once the repository is public, by `.github/workflows/ci.yml`: typecheck, lint, the Vitest suite, a key-leak
grep over the tracked files and gitleaks over a full clone, and the Playwright test on recorded fixtures (`/api/*` responses recorded from live mainnet and replayed from
a HAR: watch-only gate, connect, build, simulate, the wallet is handed exactly the simulated message; `/api/send` and `/api/receipt` are
stubbed, so nothing is broadcast and the receipt in that test is not from the chain). A fourth job
clones the repo fresh, runs `npm ci`, builds from `.env.example` alone and runs the same test. (While the repository is
private GitHub Actions is off, so the same commands were run by hand, including in a clean clone; the dated log is
`bench/ci-by-hand-20261212.txt`.)

Architecture, with every box named after a real file (`test/architecture.test.ts` fails if one goes missing): [`ARCHITECTURE.md`](ARCHITECTURE.md) and the [diagram above](#architecture).

## Limits (known so far)

- **Pool fee:** CoinGecko does not return `pool_fee_percentage` for Solana pools (null on all 96 pools
  of the day-0 probe (94 with a recorded fee value, `docs/KILL-TEST.md`) and all 149 recorded pools). The fee is read from on-chain state (pool account, config account,
  or PumpSwap's global config). Where it is not, Raydium AMM v4 pools (owner confirmed) and PumpSwap pools use a
  labelled DEX default and any other pool is left unresolved (curve and unknown pools are model-invalid first).
  Each position's drawer on the slip shows which ("read on-chain" or "the exchange's published default"). Details: `docs/MODEL.md`.
- **No "why is it stuck" lines:** remove-liquidity events are not tracked for most Solana DEXes, and wallet history
  comes in 30-day windows. Coverage was 0% and 16.7% against a 70% bar, so these lines were cut.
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
  under-predictions. Summing each position's second-pool output gives a loose upper bound on what a split could add:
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

## Credits and licence

On-chain data provided by GeckoTerminal · Powered by CoinGecko API · Solana RPC by RPC Fast · Routes by Jupiter · Scan cache by Upstash · Hosted on Vercel.
Licensed under the [MIT License](LICENSE).

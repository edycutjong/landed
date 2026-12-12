# Landed

**Paste a Solana wallet. CoinGecko's price × your balance is struck through; stamped beneath it is our estimate of what
selling into each token's own pool would land. Each one is sent for a live Jupiter quote and taken off the stamp when
the two disagree by more than 10%.**

**Live:** https://landed-slip.vercel.app — read-only, no wallet connection needed to scan.

![The appraisal slip for a real wallet: CoinGecko's figure struck, what would land stamped](docs/screenshots/slip-desktop.png)

| On a phone | The biggest bites, each checked against a live quote |
|---|---|
| <img src="docs/screenshots/slip-phone.png" alt="The slip on a 390 px phone" width="260"> | <img src="docs/screenshots/buckets.png" alt="The biggest bites, each checked against a live Jupiter quote" width="520"> |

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

Every figure on the slip carries its source and fetch time; positions the model cannot appraise are counted on named
lines under the slip, never inside the struck figure or the stamp.

## How Solana is used

**Reading:** every token account of the wallet (Token and Token-2022) from a keyed RPC, pool fees from on-chain pool
state, Jupiter route checks. **Acting on the slip:** connect the wallet you scanned (Phantom, Solflare, Backpack; on Android the Mobile Wallet
Adapter) and each row gets a **Sell**, the rail a **Reclaim** for the empty accounts. Any other wallet, or none, is
watch-only: the buttons stay off with the reason beside them, but anyone can *preview* a sale or a Reclaim (built and
simulated on mainnet, never signed). Before the Sign button turns on, the app re-fetches that token's pools from
CoinGecko, asks Jupiter for one route at the chosen size, builds the v0 transaction with the same code as the CLIs
(`lib/sell-tx.ts` → `lib/build-tx.ts`; no platform fee), and simulates exactly those bytes, checking the simulated
balances: you receive at least the worst case, the input is debited no more than the amount sold, no other token
balance drops, and no account is closed, handed to another owner or given a delegate (Sell); or only the planned empty
accounts close and all their rent returns (Reclaim). The network fee may not exceed 0.005 SOL. The server broadcasts
only bytes that passed that simulation; if your wallet changes the transaction while signing, only a priority fee,
Lighthouse assertions or a memo may be added, and the changed bytes are simulated and checked again. The
receipt is read back from the confirmed transaction and compared with the prediction.
A simulated mainnet run of both through the deployed app, for public wallets, is in
[`bench/app-sim/`](bench/app-sim/); the first signed ones are still to come.

> Status: being built for the Superteam Long Tail hackathon (Consumer Apps). The day-0 probes are done: every data
> source the app depends on was called live on Solana mainnet before any product code was written (K0 pass, K1 partial,
> K4 pass, K5 fail: the "why is it stuck" evidence lines missed their coverage bar, so they were cut from the product).
> **Accuracy check (K2): PASS: 174 of 200 positions within 10% of a live route quote (87.0%)**, on
> holdout wallets, with the model config frozen and hashed before the run (`bench/PREDICTION.md`). Counting the 60
> sampled positions that had no route as misses, the rate is 174 of 260 (66.9%). On the same 200, CoinGecko's price minus
> the pool fee alone was within 10% slightly more often (177), so the depth model does not yet beat that naive estimate
> at full size (see "Limits"). The first real sell (K3) is still to run.
> Results: [`docs/KILL-TEST.md`](docs/KILL-TEST.md) · how it was measured: [`docs/MODEL.md`](docs/MODEL.md) · raw rows: [`bench/`](bench/).

## Run it locally

```bash
npm ci
cp .env.example .env.local   # a CoinGecko Pro API key (this build runs on the Analyst plan) + a Solana RPC URL
npm run dev                  # http://localhost:3101
npm test                     # unit + property tests (Vitest)
```

Environment the code reads (all server-side; `.env.example` lists them): `COINGECKO_API_KEY` (+ `COINGECKO_BASE_URL`),
`SOLANA_RPC_URL` (+ `SOLANA_RPC_TOKEN`), `JUPITER_BASE_URL`; optional `UPSTASH_REDIS_REST_URL` / `_TOKEN` (shared scan
cache and rate counters; in-process without them), `LANDED_KEY_SALT` (required on any Vercel deployment: it salts the
cache keys and keys the transaction tickets), `LANDED_CG_RPM` (≤ 100) and `LANDED_CG_MONTHLY` (default 100,000).

The CoinGecko key is shared with other apps, so this one holds itself to ≤ 100 requests a minute across instances and
100,000 a month, with a per-network limit on the routes that spend it; past any of them it says so and stops.

## Limits (known so far)

- **Pool fee:** CoinGecko does not return `pool_fee_percentage` for Solana pools (null on all 94 pools
  of the day-0 probe and all 149 recorded pools). The fee is read from on-chain state (pool account, config account,
  or PumpSwap's global config). Where it is not, Raydium AMM v4 pools (owner confirmed) and PumpSwap pools use a
  labelled DEX default and any other pool is left unresolved (curve and unknown pools are model-invalid first).
  Each position's drawer on the slip shows which ("read on-chain" or "DEX default"). Details: `docs/MODEL.md`.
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
  (Sellable, 164 vs 163; `bench/summary.json`, `bench/positions-2026-12-11.jsonl`).
- **One pool per token:** the model sells into the deepest eligible pool only, and its misses are mostly
  under-predictions. Summing each position's second-pool output gives a loose upper bound on what a split could add:
  median $3,276.86 across the 15 holdout wallets, against a median band half-width of $255.38 (different wallets; the
  bound exceeds the wallet's whole modelled value in 4 of 15). Measured against route quotes, a wallet's route total
  exceeded the model by at most 9.4% ($581.44 on that wallet; the largest dollar gap was $684.48, 3.2%), and the 3
  wallets outside the band all had route totals above it.
- **Meteora DLMM, bonding curves and unknown DEX types** are not in the stamp: they did not reach the pre-registered 15
  routed positions per size in the per-class test (DLMM: 9).

On-chain data provided by GeckoTerminal · Powered by CoinGecko API · Solana RPC by RPC Fast · Routes by Jupiter.

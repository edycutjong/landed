# Day-0 kill test

Before any product code was written, every external service Landed depends on was called live on Solana mainnet,
and the data shapes were checked against what the design assumes. Nothing below is mocked. The raw rows are
committed in `bench/`, and nearly every number in this file can be found there. The exceptions are stated where they occur: a hand-sampled Jupiter header check, the call counts of the first probe runs, and about 45 calls made by hand. K0–K5 are the probe names from our build plan. Each probe can be re-run (see "Reproduce").

Day-0 probes (K0, K1, K4, K5) started **2026-12-11 20:12 UTC**. K1b (run 2, 22:57 UTC, `bench/k1b-2026-12-11-run2.json`) and K2 (finished 23:07 UTC, `bench/summary.json`) ran later that night, and K3 on 12 Dec at 04:02 UTC. File dates in `bench/` are UTC.

Words used below:
- **Sell estimate**: what Landed predicts a sale would actually return, from CoinGecko's pool data.
- **Reclaim**: closing empty token accounts to get back the SOL deposit (rent) locked in each one.
- **Stuck**: a holding with no workable exit.

## Verdicts

| Probe | What it checks | Verdict | Evidence |
|---|---|---|---|
| **K0** | CoinGecko key, keyed Solana RPC, Jupiter quote + swap instructions, a 50-quote burst, routing through very small pools | **PASS** | `bench/k0-2026-12-11.json`, `fixtures/simulate/*.json` |
| **K1** | Live data shapes on Solana: wallet balances, pool reserves, spot prices, fee field, launchpad fields, DEX types, wallet history endpoints, rent | **PARTIAL**: every field answered except the pool fee, which CoinGecko does not return on Solana (its unit, percent, was confirmed only on an Ethereum pool). The fee therefore comes from elsewhere (see "What changes") | `bench/k1-2026-12-11.json`, `bench/k1-dex-classes.json`, `bench/k1-credits-2026-12-11.json`, `bench/k5-2026-12-11.json` (inactive-source check) |
| **K1c** | A bonding-curve account read over RPC vs CoinGecko's reserves for the same pool | **NOT RUN (condition not met)**: K1b found no `curve` rows in either run (20 and 21 probe wallets), so bonding-curve pools stay `model-invalid` and K1c cannot change that | `bench/k1b-2026-12-11-run2.json` |
| **K1b** | Per-DEX-class accuracy: model vs a same-size route quote, ≥ 15 routed positions per class per size (100% and 25%), median \|e\| ≤ 25% and signed median ≤ +10% | **cpmm valid, clmm valid; bin, curve, unknown model-invalid** (bin: 9 routed < 15; curve/unknown: no rows). Run 2 is the frozen one; run 1 and the tuning it led to are published | `bench/k1b-2026-12-11.json`, `bench/k1b-2026-12-11-run2.json`, `docs/MODEL.md` |
| **K2** | Pool-depth estimate within 10% of a live quote on ≥ 80% of 200 positions (holdout wallets, frozen config) | **PASS: 174 of 200 (87.0%)**, config-hash `7d576c60…` frozen before the run. Unconditional rate 66.9% (174 of 260 sampled; 60 had no route). The naive `claim · (1 − f)` baseline scored 88.5% (177 of 200) and beat the model on the h > 5% stratum (67.7% vs 62.9%) | `bench/summary.json`, `bench/positions-2026-12-11.jsonl`, `bench/PREDICTION.md` |
| **K3** | One real sell ≤ $5, landed within 2% of the prediction | **PASS (2026-12-12 04:02 UTC): the frozen model predicted 2.984928 USDC, 2.984928 USDC landed (Δ 0%, bar 2%)**, signature `3VoWecZubpJjsCXKqLCaKT8Nze2qfe2kivYgEketaLXH4NCw2hTC3io7tbXHmEHfgHbdFSWF6iYwmHYMAd696npf`, receipt `receipts/k3-PEPE-20261212T040155Z.receipt.json`, prediction `receipts/k3-PEPE-20261212T040155Z.plan.json` (committed `3f0e44c` before the send). One sale of about $3 where the estimated haircut was 0.5%: it checks the whole path (prediction, route, signature, landing, receipt), not a deep-haircut case. Mint pre-registered (`receipts/K3-PLAN.md`); signed by the wallet owner with `scripts/sell-cli.ts` (built in B2b: simulate-only unless `--send --keyfile`; the same path simulated on a public PEPE holder predicted 3.358742 USDC and the simulation received exactly that, `bench/sell-sim/adhoc-PEPE-20261211T234006Z.plan.json`) | `receipts/K3-PLAN.md` |
| **K4** | Close N empty token accounts in one transaction (simulated) | **PASS**: N = 26 for Token and for Token-2022 (bar: N ≥ 8) | `bench/k4-2026-12-11.json` |
| **K5** | Coverage of the "why is it stuck" evidence lines | **FAIL**: remove-liquidity 0%, inbound transfer 16.7% (bar: 70% each). **Those lines are cut from the product. We don't fake them.** | `bench/k5-2026-12-11.json` |
| **B4 gate** | One Sell and one Reclaim built, simulated and signed **in the app** (never the CLI), each confirmed and parsed into the receipt; plus one run on a phone in a wallet's in-app browser | **PENDING human signing.** Everything up to the signature is proven on mainnet through the deployed app's own routes for public wallets: a 50% PEPE Sell (5,532,273.83 PEPE → model 814.556162 USDC, Jupiter route 814.556162, simulated received 814.556162, worst case 798.265039; I2 PASS) and a Reclaim of 130 empty accounts in 5 batches (first batch 26 closes, 56,320,320 lamports back; I1 PASS); unsigned, edited-expectation and edited-byte requests refused (403). The signatures are the human's (Mon 14 Dec). | `bench/app-sim/sell-8KuvVb-20261212T012301Z.json`, `bench/app-sim/reclaim-Evi9u3-20261212T012322Z.json` (production), `scripts/app-sim.ts`, `test/sell-sheet.test.tsx`. Re-run on production after the authority checks and fee ceiling were added (12 Dec, 02:43 UTC): 50% Sell, **100% Sell with the emptied account closed in the same transaction** (11,064,547.65 PEPE → route 1,581.588964 USDC, worst case 1,549.957185, simulated received 1,581.588964, 2,039,280 lamports rent back; I2 PASS) and Reclaim (I1 PASS): `bench/app-sim/sell-8KuvVb-20261212T024350Z.json`, `…T024355Z.json`, `reclaim-Evi9u3-20261212T024402Z.json` |

## K0: prerequisites

**CoinGecko key.** `GET /key` → 200. Plan: 500 requests/min, 500,000 calls/month.

**Keyed Solana RPC** (RPC Fast; the key goes in the `x-token` header, and requests without it get 401).
`getTokenAccountsByOwner` (jsonParsed) was run on six junk-heavy sample wallets for the Token and Token-2022
programs. The wallets were picked on CoinGecko data: holders of thin, older pools found with `megafilter` and
`top_traders`, kept if CoinGecko reports ≥ 20 holdings.

| Wallet | Token accounts | Token-2022 accounts | Latency (Token / 2022) | Response size (Token / 2022) | Empty accounts | Rent held by the empties | Funded accounts |
|---|---:|---:|---|---|---:|---:|---:|
| `GMG7x9…` | 1,012 | 33 | 1,643 / 725 ms | 544 KB / 21 KB | 18 | 0.0367 SOL | 1,027 |
| `5gCiy3…` | 581 | 104 | 497 / 558 ms | 300 KB / 59 KB | 615 | 1.2577 SOL | 70 |
| `FUEL3T…` | 488 | 2,838 | 403 / 1,542 ms | 252 KB / 1.62 MB | 2,979 | 2.9891 SOL | 347 |
| `Evi9u3…` | 437 | 1,117 | 801 / 724 ms | 228 KB / 669 KB | 1,421 | 2.6474 SOL | 133 |
| `AYEKbm…` | 423 | 113 | 637 / 204 ms | 230 KB / 69 KB | 23 | 0.0404 SOL | 513 |
| `3bxWw2…` | 364 | 39 | 408 / 186 ms | 193 KB / 24 KB | 140 | 0.2858 SOL | 263 |
| `2QfBNK…` (size stress test only, not a demo wallet) | 57,132 | 35,652 | 13,506 / 8,353 ms | 29.5 MB / 20.6 MB | 64,759 | 128.34 SOL | 28,025 |

All calls returned without an error. Three of the six junk wallets hold more empty accounts than funded ones
(up to 2,979 empties). No rent column is given for funded accounts, because their lamports include wrapped SOL.

**Jupiter** (`lite-api.jup.ag/swap/v1`, no key needed): quote 200 in 53 ms, `swap-instructions` 200 in 54 ms
(`platformFee: null`). **Rate limit: the response headers report 100 requests per window** (`x-ratelimit-current` +
`x-ratelimit-remaining` = 100). A hand-sampled run of spaced requests (not committed) showed `x-ratelimit-reset`
10 s after the first request, which suggests a 10-second window. We never reached the limit: the burst used 51 of
the 100.

**50-quote burst** (one quote for each of 50 long-tail mints held by the sample wallets, fired within 1,008 ms, an
achieved rate of ≈ 2,977 requests/min for that second): **0 × 429**, p50 25 ms, p90 41 ms. **22 of the 50 sampled
mints (44%) returned no route**: 21 `TOKEN_NOT_TRADABLE` and 1 `NO_ROUTES_FOUND`. Route checks in the app will therefore run at most 50 at a time and at most 80 per 10 s.

**Very small pools** (the 8 smallest SOL/USDC-quoted pools from `megafilter`: ~$300 reserve, quote side ~$150, sell
of ~$1): 4 of 8 tokens returned a route (Orca, Meteora DAMM v2, Raydium CLMM, Raydium). **None of those 4 routes went
through the probed pool**: Jupiter used a different pool for the same token (the depth of that pool was not recorded). The other 4 tokens (old Raydium AMM v4
pools) returned `TOKEN_NOT_TRADABLE`.

**The swap path works end to end (simulated).** Two real `swap-instructions` payloads were simulated on mainnet with
signature checks off, for a public sample wallet (nothing was signed or sent): one output to the wSOL token account,
one output unwrapped to native SOL. Both simulated without error (31,309 / 31,427 compute units, 409 / 447 bytes).
The pre- and post-state is recorded in `fixtures/simulate/`. No direct-DEX fallback is needed.

> **Found here:** with `wrapAndUnwrapSol: true`, Jupiter's cleanup instruction closes the wallet's wSOL account.
> If that account already holds wSOL, **the whole existing wSOL balance is unwrapped too** (in the fixture,
> 21.809 wSOL moved to native SOL alongside a 978-lamport fill). A safety check that only asks "did any other token
> account go down?" would flag this as a loss. The accounts reconcile exactly: owner +21,811,382,719 lamports =
> existing wSOL 21,809,347,461 + account rent 2,039,280 + fill 978 − network fee 5,000.

## K1: shapes on Solana

| Check | Result |
|---|---|
| `wallets/{address}/balances` | Requires `networks=solana`; returns 100 per page; fields `address, balance, balance_raw, decimals, price_usd, value_usd, total_reserve_in_usd, coingecko_coin_id, …`. Paged to the end on 4 wallets (71 / 134 / 264 / 347 holdings), it returned exactly `total_holdings` rows each time. **Rows with a null `price_usd` or `value_usd` (CoinGecko holds the token but gives no price): 7/71, 64/134, 77/264, 10/347.** |
| CoinGecko vs RPC holdings | **All 811 non-zero RPC mints** across the 4 wallets came back from CoinGecko (0 missing). CoinGecko also returned 1–2 rows per wallet that RPC did not list as a token account: native SOL (`address` `111…111`, `token_type: native`) on each wallet, plus one more on `FUEL3T…`. |
| Reserves + spot (`pools/multi?include_composition=true`) | `base_token_balance`, `quote_token_balance`, `base_token_price_quote_token` and `quote_token_price_base_token` are present on **87/87** top pools of the sampled tokens. 95.4% of those pools are quoted in SOL, USDC or USDT. |
| Reported reserves vs on-chain vaults (3 pools checked) | Orca SOL/USDC: base +0.035%, quote −0.267%. Raydium CLMM SOL/USDC: +0.017% / −0.139%. One Meteora DLMM pool: 0.000% / 0.000%. **On these pools CoinGecko's reserves are the vault totals**, not the liquidity active at the current price. That is why the model anchors at the pool's own spot price and is checked separately per DEX type. |
| `pool_fee_percentage` | **null on all 94 Solana pools checked on day 0** (87 sampled + 7 reference; the bench's count of 96 includes 2 reference pools with no recorded fee value (one 408 timeout; for one fresh pump.fun pool the probe stored only the launchpad fields); later also on all 149 recorded pools, `fixtures/cg/pools-multi.json`) (Raydium, Orca, Raydium CLMM, PumpSwap, Meteora DLMM, Meteora DAMM v2, Byreal, pump.fun). On an Ethereum pool (Uniswap v3 WETH/USDC) the same field is `"0.05"` with name `"WETH / USDC 0.05%"`, so the unit is percent. **On Solana, CoinGecko does not supply the fee.** |
| `launchpad_details` | Present on pump.fun pools: `{graduation_percentage, completed, completed_at, migrated_destination_pool_address}`, both for a completed (migrated) pool and for a fresh pool still on its bonding curve. |
| `include_inactive_source=true` | **Required.** For 29 tokens with no trade in > 7 days, top pools came back for 29/29 with the flag and for **3/29** without it. |
| `last_trade_timestamp` | **Unix seconds as a string** (e.g. `"1718545537"`), not ISO-8601. 34 of 90 sampled tokens had no trade in > 30 days. |
| DEX ids (`/onchain/networks/solana/dexes`) | 40 ids, sorted by hand into constant-product 5 · concentrated 5 · bins 3 · bonding curve 11 · unknown 16 (`bench/k1-dex-classes.json`). The program that owns a live pool was checked for each id seen. **GeckoTerminal's `meteora` id is the DLMM program** (`LBUZKhRx…`, a bin pool), not a constant-product pool. |
| `liquidity_events` | **Tracked only for PumpSwap and Meteora DAMM v2.** Raydium, Orca, Raydium CLMM, Meteora DLMM, Byreal and pump.fun return 400 "Liquidity events are not tracked for this network or DEX". Even on the two tracked DEXes, the sampled pools had no remove event. |
| Wallet `transfers` / `trades` | Return Solana data, newest first, with a cursor. **Without `from`/`to` they cover only the last 7 days, and an explicit window may not exceed 30 days.** Our deepest committed walk reached ~360 days back (12 windows), and inbound transfers turned up in windows 9–12. Default 7-day call per wallet: `5gCiy3…` 0 transfers / 0 trades, `FUEL3T…` 20 / 20 (page full), `Evi9u3…` 20 / 20 (page full), `3bxWw2…` 0 / 0. |
| Credits per call | **Not isolable today.** `GET /key` deltas around a single call (3 samples per endpoint) read 6/2/4 for `pools/multi`, 6/5/2 for `tokens/multi` and 4/2/0 for `balances` while other users of the same key were active. A control with no call between two `/key` reads moved by 1/5/1, and one sample read 0 after a call, so the meter is both shared and lagging. **1 credit per call was never observed in isolation.** Whole-run meters (also shared) read 307 for 19 calls (K0), 227 for 68 (K1) and 2,365 for 738 (K5, ≈ 3.2 per call). The budget below is sized on the worst rate seen. |
| Rent | `getMinimumBalanceForRentExemption(165)` = **754,475 lamports** today, but existing empty accounts hold the deposit from when they were created (mean ≈ 2.04M lamports on `5gCiy3…`). **The Reclaim figure must add up each account's own lamports, never N × today's minimum.** |

## K4: Reclaim batch (simulated)

`simulateTransaction` on mainnet (signature check off, blockhash replaced). Each v0 message is 1 compute-limit
instruction + N `closeAccount` (destination = owner), N in {1, 4, 8, 12, 16, 20, 22, 24, 26, 28}.

- **Largest clean N: 26 for Token and 26 for Token-2022** (1,222 bytes at N = 26). At N = 28 the transaction no longer fits in 1,232 bytes.
- Per wallet, largest clean batch, Token / Token-2022: `GMG7x9…` 16 / 1 (it has only 17 and 1 empties), `5gCiy3…` 26 / 26, `FUEL3T…` 26 / 16, `Evi9u3…` 16 / 1. Where a batch stopped short, one account in the next step could not be closed. **Non-closable accounts have to be filtered out before batching.**
- Simulating a sample of 168 empties one at a time (up to 25 per program per wallet) found 6 that cannot be closed (3.6%), plus 1 frozen account that was not simulated. The rate varies by wallet: 0/18 `GMG7x9…`, 0/50 `5gCiy3…`, 1/50 `FUEL3T…`, 5/50 `Evi9u3…` (10%). Reasons: another close authority is set (`owner does not match`): 5. Token-2022 **withheld transfer-fee balance not zero**: 1. **Frozen**: 1 (the owner cannot close a frozen account).
- Control: closing a non-zero account fails as it should (`Custom: 11`, "non-native account can only be closed if its balance is zero").

## K5: why-lines coverage (CoinGecko-only stand-in for Stuck)

This uses 30 tokens from the sample wallets whose top pool has `reserve_in_usd` < $1,000 or no trade in > 30 days
(Raydium 16, Meteora DLMM 10, Orca 2, Raydium CLMM 2). Wallet history was walked in 30-day windows back to
~360 days, stopping at the first hit. The coverage below is therefore a lower bound for older history, but even doubling it would not reach the bar:

| Line | Coverage | Bar | Result |
|---|---:|---:|---|
| Remove-liquidity event on the top pool | 0% (0/30): none of these DEXes is tracked | ≥ 70% | **FAIL**: line cut |
| Inbound transfer of the token to the wallet | 16.7% (5/30) | ≥ 70% | **FAIL**: line cut |
| Wallet trade of the token (for "no trade found") | 10% (3/30) | none set | not shipped |

The walk cost a mean of 24.5 CoinGecko calls per token, too expensive per scan even if the coverage had passed.
Caveat: all 30 tokens came from 2 of the sample wallets, because that is where the stale tokens were.

## CoinGecko call budget

- **Calls made by the probe scripts** (they count their own calls): K0 19 · K1 62 + 68 (two runs) · K5 92 + 738 (two runs) = **979**. On top of that: about 45 calls made by hand while reading shapes, and 33 for the credit measurement (24 of them `GET /key` reads).
- **Live scan cost, measured on the sample wallets** (30 addresses per multi call):
  - 71-holding wallet: 1 balances page + 3 `tokens/multi` + 3 `pools/multi` = **7 calls**.
  - 264-holding wallet: 3 + 9 + 9 = **21 calls**.
- **Budget for Landed: 100,000 of the key's 500,000 monthly calls.**
  - 75,000 for building and benchmarking, through 2026-12-15.
  - 25,000 kept for judging week: **≈ 370 scans of a 264-holding wallet at 3.2 credits per call** (the worst rate seen). It would be ≈ 1,190 if a call costs 1 credit.
- App-side limiter: **≤ 100 CoinGecko requests per minute**.

## What changes because of this

1. **Pool fee.** CoinGecko has no fee on Solana. The model reads it from the pool's own on-chain state where that is a single fixed field, and, for Raydium AMM v4 and PumpSwap only, a labelled default otherwise. The result card shows which one was used, and the README lists this as a limit.
2. **Inactive tokens.** Every `tokens/multi` call sends `include_inactive_source=true`, and `last_trade_timestamp` is parsed as unix seconds.
3. **Concentrated and bin pools.** Their reported reserves are vault totals, so the per-DEX accuracy check (the next build step) decides whether the Sell estimate is valid for each pool type.
4. **No route is a first-class outcome.** 22 of the 50 sampled mints had none. Those holdings are listed under "Can't be sold" with the reason "no route at this size right now", and the app never guesses a price for them. Route quotes record which pools they went through, because for thin tokens Jupiter often used a different pool from the one CoinGecko lists first.
5. **The swap safety check** treats the wSOL cleanup unwrap as wSOL becoming native SOL, not as a loss. The app requests `wrapAndUnwrapSol: false` when the wallet already holds wSOL.
6. **Reclaim** runs in batches of ≤ 26 closes per transaction, after filtering out frozen accounts, accounts with another close authority and accounts with withheld fees (each listed with its reason). The figure adds up each account's own lamports.
7. **No "why is it stuck" lines.** K5 failed both bars, so no why text ships.

## Reproduce

```bash
npm ci
# needs COINGECKO_API_KEY and a keyed Solana RPC (SOLANA_RPC_URL + SOLANA_RPC_TOKEN) in the environment
npx tsx scripts/b0/k0.ts            # → bench/k0-<date>.json
npx tsx scripts/b0/k0-simulate.ts   # → fixtures/simulate/{wsol-ata,native-sol}.json
npx tsx scripts/b0/k1.ts            # → bench/k1-<date>.json, bench/k1-dex-classes.json
npx tsx scripts/b0/credits.ts       # → bench/k1-credits-<date>.json
npx tsx scripts/b0/k4.ts            # → bench/k4-<date>.json
npx tsx scripts/b0/k5.ts            # → bench/k5-<date>.json (~740 CoinGecko calls)
```

On-chain data provided by GeckoTerminal · Powered by CoinGecko API.

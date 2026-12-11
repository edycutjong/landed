# Day-0 kill test (B0)

Before any product code, every external service the app depends on was called live on Solana mainnet, and the
data shapes were compared with what the design assumes. Nothing below is mocked. The raw rows are committed in
`bench/` and every number in this file can be found there. Each probe can be re-run (see "Reproduce").

Run window: **2026-12-11 20:12 → 20:37 UTC** (2026-12-12 03:12 → 03:37 WIB). File dates in `bench/` are UTC.

## Verdicts

| Probe | What it checks | Verdict | Evidence |
|---|---|---|---|
| **K0** | CoinGecko key, keyed Solana RPC, Jupiter quote + swap-instructions, 50-quote burst, small-pool routing | **PASS** | `bench/k0-2026-12-11.json`, `fixtures/simulate/*.json` |
| **K1** | Live data shapes on Solana: balances, reserves, spot prices, fee field, launchpad fields, DEX classes, wallet endpoints, rent | **PASS, with 7 surprises** (one assumed field is missing on Solana: the pool fee) | `bench/k1-2026-12-11.json`, `bench/k1-dex-classes.json` |
| **K1c** | Bonding-curve account over RPC vs CoinGecko reserves | **NOT RUN**: conditional on K1b's `curve` rows (K1b runs in B2) | — |
| **K4** | Close N empty token accounts in one transaction (simulated) | **PASS**: N = 26 for Token and for Token-2022 (bar: N ≥ 8) | `bench/k4-2026-12-11.json` |
| **K5** | Coverage of the "why is it stuck" evidence lines | **FAIL**: remove-liquidity 0%, inbound transfer 16.7% (bar: 70% each). **The why lines are cut from the product. We don't fake them.** | `bench/k5-2026-12-11.json` |

## K0: prerequisites

**CoinGecko key.** `GET /key` → 200. Plan: 500 requests/min, 500,000 calls/month (one key shared by four entries).

**Keyed Solana RPC** (RPC Fast; the key goes in the `x-token` header, and requests without it get 401).
`getTokenAccountsByOwner` (jsonParsed) for each junk sample wallet, Token and Token-2022 programs:

| Wallet | Token accounts | Token-2022 accounts | Latency (Token / 2022) | Response size (Token / 2022) | Empty accounts | Rent held by empties |
|---|---:|---:|---|---|---:|---:|
| `GMG7x9…` | 1,012 | 33 | 1,643 / 725 ms | 544 KB / 21 KB | 18 | 0.0367 SOL |
| `5gCiy3…` | 581 | 104 | 497 / 558 ms | 300 KB / 59 KB | 615 | 1.2577 SOL |
| `FUEL3T…` | 488 | 2,838 | 403 / 1,542 ms | 252 KB / 1.62 MB | 2,979 | 2.9891 SOL |
| `Evi9u3…` | 437 | 1,117 | 801 / 724 ms | 228 KB / 669 KB | 1,421 | 2.6474 SOL |
| `AYEKbm…` | 423 | 113 | 637 / 204 ms | 230 KB / 69 KB | 23 | 0.0404 SOL |
| `3bxWw2…` | 364 | 39 | 408 / 186 ms | 193 KB / 24 KB | 140 | 0.2858 SOL |
| `2QfBNK…` (size stress test only, not a demo wallet) | 57,132 | 35,652 | 13,506 / 8,353 ms | 29.5 MB / 20.6 MB | 64,759 | 128.34 SOL |

All calls returned without an error. Three of the six junk wallets hold more empty accounts than funded ones (up to 2,979 empties), so
the Reclaim premise holds on real wallets.

**Jupiter** (`lite-api.jup.ag/swap/v1`, no key needed): quote 200 in 53 ms, `swap-instructions` 200 in 54 ms
(`platformFee: null`). The rate-limit headers show a window of 100 requests (`x-ratelimit-remaining` +
`x-ratelimit-current` = 100).

**50-quote burst** (distinct long-tail mints taken from the sample wallets, fired within ~1 s):
50 responses, **0 × 429**, p50 25 ms, p90 41 ms. 28 of the 50 routed. The other 22 returned 400
`TOKEN_NOT_TRADABLE` (21) or `NO_ROUTES_FOUND` (1), so **44% of the long-tail mints held by these wallets cannot
be routed on Jupiter**. Route-check concurrency for the app: at most 50 in flight, and at most 90 per minute to
stay inside the 100-request window shared by all of the app's visitors.

**Small-pool routing** (the 8 smallest exit-quoted pools from `megafilter`, ~$300 reserve, quote side ~$150, sell ~$1):
4/8 routed (Orca, Meteora DAMM v2, Raydium CLMM, Raydium), but **none through the probed pool itself**. Jupiter
chose a deeper pool for the same token. The other 4 (all old Raydium AMM v4 tokens) returned `TOKEN_NOT_TRADABLE`.
So a pool this small is not a route Jupiter takes. A material-haircut position needs a token whose deepest
routed pool is itself thin.

**Swap path works end to end (simulated).** Two real `swap-instructions` payloads were simulated on mainnet with
signature verification off, for a public sample wallet (nothing signed or sent): output to the wSOL token account,
and output unwrapped to native SOL. Both simulated without error (31,309 / 31,427 CU, 409 / 447 bytes). The
recorded pre- and post-state is in `fixtures/simulate/`. **The direct-DEX fallback is not needed.**

> **Found here:** with `wrapAndUnwrapSol: true`, Jupiter's cleanup instruction closes the wallet's wSOL account.
> If that account already holds wSOL, **the whole existing wSOL balance is unwrapped too** (in the fixture,
> 21.809 wSOL moved to native SOL alongside a 978-lamport fill). A transfer-safety check that only asks "did any
> other token account go down?" flags this as a loss. Reconciled exactly: owner +21,811,382,719 lamports =
> pre-existing wSOL 21,809,347,461 + account rent 2,039,280 + fill 978 − network fee 5,000.

## K1: shapes on Solana

| Check | Result |
|---|---|
| `wallets/{address}/balances` | Requires `networks=solana`, paged 100 per page; fields `address, balance, balance_raw, decimals, price_usd, value_usd, total_reserve_in_usd, coingecko_coin_id, …`. Paged to the end on 4 wallets (71 / 134 / 264 / 347 holdings): rows returned = `total_holdings` on all 4. Rows with a null `price_usd` or `value_usd`: 7/71, 64/134, 77/264, 10/347. |
| CoinGecko vs RPC mints | Of 811 non-zero RPC mints across the 4 wallets, **1** was not returned by CoinGecko. CoinGecko returned 1 extra row per wallet: native SOL (`address` `111…111`, `token_type: native`). |
| Reserves + spot (`pools/multi?include_composition=true`) | `base_token_balance`, `quote_token_balance`, `base_token_price_quote_token`, `quote_token_price_base_token` present on **87/87** pools. 95.4% of the top pools are quoted in SOL/USDC/USDT. |
| Reported reserves vs on-chain vaults | Orca SOL/USDC: base +0.035%, quote −0.267%. Raydium CLMM SOL/USDC: +0.017% / −0.139%. Meteora DLMM: 0.000% / 0.000%. **CoinGecko's reserves are the vault totals**, not the liquidity active at the current price, for concentrated and bin pools. The spot anchoring is there for this (K1b measures the error per class). |
| `pool_fee_percentage` | **null on 96/96 Solana pools checked** (Raydium, Orca, Raydium CLMM, PumpSwap, Meteora DLMM, Meteora DAMM v2, Byreal, pump.fun). The same field on an Ethereum pool (Uniswap v3 WETH/USDC) is `"0.05"` with name `"WETH / USDC 0.05%"`, so the unit is percent, but **CoinGecko does not supply it on Solana.** |
| `launchpad_details` | Present on pump.fun pools: `{graduation_percentage, completed, completed_at, migrated_destination_pool_address}`, both for a completed (migrated) pool and for a fresh pool still on its curve. |
| `include_inactive_source=true` | **Required.** On 29 tokens with no trade in > 7 days, top pools came back for 29/29 with the flag and for **3/29** without it. |
| `last_trade_timestamp` | **Unix seconds as a string** (e.g. `"1718545537"`), not ISO-8601. 34/90 sampled tokens had no trade in > 30 days. |
| DEX ids (`/onchain/networks/solana/dexes`) | 40 ids, classified by hand: cpmm 5 · clmm 5 · bin 3 · curve 11 · unknown 16 (`bench/k1-dex-classes.json`). The program owner of a live pool was checked per id. **GeckoTerminal's `meteora` id is the DLMM program** (`LBUZKhRx…`, bin class), not a constant-product pool. |
| `liquidity_events` | **Tracked only for PumpSwap and Meteora DAMM v2.** Raydium, Orca, Raydium CLMM, Meteora DLMM, Byreal, pump.fun return 400 "Liquidity events are not tracked for this network or DEX". |
| `transfers` / `trades` (wallet) | Return Solana data, newest first, with a cursor. **Without `from`/`to` they cover only the last 7 days, and an explicit window may not exceed 30 days.** History reaches back at least ~2 years in 30-day windows. |
| Credits per call | Not isolable here: 5 calls measured a key delta of 9 and of 12 while other entries shared the key. The scripts count their own calls (below). |
| Rent | `getMinimumBalanceForRentExemption(165)` = **754,475 lamports** today, but existing empty accounts hold their creation-time deposit (mean ≈ 2.04M lamports on `5gCiy3…`). **The Reclaim figure must sum each account's own lamports, never N × the current minimum.** |

## K4: Reclaim batch (simulated)

`simulateTransaction` on mainnet (signature check off, blockhash replaced), one v0 message = 1 compute-limit
instruction + N `closeAccount` (destination = owner), N in {1, 4, 8, 12, 16, 20, 22, 24, 26, 28}:

- **Largest clean N: 26 for Token and 26 for Token-2022** (1,222 bytes at N = 26). At N = 28 the transaction no longer fits in 1,232 bytes.
- Reasons an empty account cannot be closed, found by simulating up to 25 empties per wallet one at a time:
  `owner does not match` (another close authority is set): 5. Token-2022 **withheld transfer-fee balance not
  zero**: 1. **Frozen**: 1 (not simulated: the owner cannot close a frozen account).
- Control: closing a non-zero account fails as it should (`Custom: 11`, "non-native account can only be closed if its balance is zero").

## K5: why-lines coverage (CoinGecko-only Stuck proxy)

There were 30 tokens from the sample wallets whose top pool has `reserve_in_usd` < $1,000 or no trade in > 30 days
(Raydium 16, Meteora DLMM 10, Orca 2, Raydium CLMM 2). The wallet endpoints were walked in 30-day windows back to
~360 days, stopping at the first hit:

| Line | Coverage | Bar | Result |
|---|---:|---:|---|
| Remove-liquidity event on the top pool | 0% (0/30): none of these DEXes is tracked | ≥ 70% | **FAIL**: line cut |
| Inbound transfer of the token to the wallet | 16.7% (5/30) | ≥ 70% | **FAIL**: line cut |
| Wallet trade of the token (for "no trade found") | 10% (3/30) | — | not shipped |

The walk cost a mean of 24.5 CoinGecko calls per token, which would be too expensive per scan even at a passing rate.
Caveat: all 30 tokens came from 2 of the sample wallets (the stale tokens were concentrated there).

## CoinGecko call budget (per entry)

- Calls made by the B0 scripts (they count their own calls): K0 19 · K1 62 + 68 (two runs) · K5 92 + 738 (two runs) = **979**, plus about 45 calls made by hand while reading shapes.
  Account-wide `GET /key` usage over the same window went from 554 to 5,472. Four entries share the key, so that delta is not this entry's.
- Live scan cost, measured from the sample wallets (30 addresses per multi call): a 71-holding wallet costs 1 balances page + 3 `tokens/multi` + 3 `pools/multi` = **7 calls**, and a 264-holding wallet costs 3 + 9 + 9 = **21 calls**.
- **Budget for this entry: 100,000 calls of the 500,000 monthly** = 75,000 for build and bench through 2026-12-15 + **25,000 judging-week reserve** (≈ 1,200 scans of a 264-holding wallet). App-side limiter: **≤ 100 requests/min** (a fifth of the key's 500).

## What changes because of this

1. **Pool fee:** CoinGecko has no fee on Solana, so the model takes the fee from the pool's own on-chain state where it is one fixed field, and from the DEX's published default otherwise. The slip labels which one was used, and the README lists it as a limit.
2. **`include_inactive_source=true`** on every `tokens/multi` call. `last_trade_timestamp` is parsed as unix seconds.
3. **Concentrated and bin pools:** reported reserves are vault totals. K1b decides per class whether the model is valid there.
4. **Jupiter "not tradable" is a first-class outcome** (44% of the burst). Those positions go to Stuck with the reason "no route", and the app never guesses a price for them.
5. **I2 transfer check:** the wSOL cleanup unwrap is reconciled as wSOL → native SOL, not counted as a loss. The default for the app is `wrapAndUnwrapSol: false` when the wallet already holds wSOL.
6. **Reclaim:** batches of ≤ 26 closes per transaction; the figure sums each account's own lamports; frozen, foreign-close-authority and withheld-fee accounts are listed as not closable, with the reason.
7. **Why lines (B5): cut.** K5 fails both bars; no "why" text ships.

## Reproduce

```bash
npm ci
# needs COINGECKO_API_KEY and a keyed Solana RPC (RPC_URL + RPC_TOKEN) in the environment
npx tsx scripts/b0/k0.ts            # → bench/k0-<date>.json
npx tsx scripts/b0/k0-simulate.ts   # → fixtures/simulate/{wsol-ata,native-sol}.json
npx tsx scripts/b0/k1.ts            # → bench/k1-<date>.json, bench/k1-dex-classes.json
npx tsx scripts/b0/k4.ts            # → bench/k4-<date>.json
npx tsx scripts/b0/k5.ts            # → bench/k5-<date>.json (~740 CoinGecko calls)
```

On-chain data provided by GeckoTerminal · Powered by CoinGecko API.

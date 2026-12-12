# CoinGecko API friction log

Things that surprised us while building Landed on the CoinGecko onchain API (a hackathon key; `GET /key` reports plan "Other", 500 requests/min, 500,000 credits/month), grouped by endpoint,
each with what we did about it and where the evidence is. Written for the next builder and for the CoinGecko team.
All dates are 2026-12 (UTC file dates in `bench/`).

## 2026-12-11: `pool_fee_percentage` is null on every Solana pool

The field is documented, but it came back `null` on all 94 Solana pools whose response we recorded on day 0 (96 were probed; see `docs/KILL-TEST.md`) and later on all 149 recorded pools
(Raydium, Orca, Raydium CLMM, PumpSwap, Meteora, pump.fun, DAMM v2 and others; the day-0 sample also had Byreal). A sell estimate without the pool fee is off by the
fee on every position, so we read the fee from on-chain pool state, choosing the decoder by the program that owns the pool.
Where we cannot, the fee is a labelled DEX default or the pool is left out. Evidence: `bench/k1-2026-12-11.json`, `fixtures/cg/pools-multi.json`, `lib/pool-fee*.ts`.
*Ask:* return the fee for Solana pools, or document that it is not available there.

## 2026-12-11: reserves are vault totals, not the liquidity at the current price

On the three pools we checked (one each on Orca, Raydium CLMM and Meteora DLMM), `base_token_balance` / `quote_token_balance` matched the on-chain vault balances
to within 0.3% (`docs/KILL-TEST.md`, K1). That is correct as a vault total but it is not the depth available at the current price
for concentrated-liquidity and bin pools, and on the 18 positions of our first anchor check a constant-product model fed the raw reserves was off by −88% to +414%
against same-size Jupiter quotes, where the spot-anchored one was within ±1% on 15 of 18 (`bench/b1-anchor-check-2026-12-11-Evi9u3.json`). We anchor on the pool's own spot price
(`base_token_price_quote_token`) and test each DEX class separately.
*Ask:* an active-liquidity or depth-at-price field for concentrated and bin pools.

## 2026-12-11: `include_inactive_source=true` is required for tokens that stopped trading

Without it, top pools came back for 3 of 29 tokens with no trade in more than 7 days; with it, 29 of 29. A wallet's long tail is
exactly those tokens. We send the flag on every `tokens/multi` call (`lib/cg.ts`). Evidence: `bench/k5-2026-12-11.json` (`include_inactive_source`).

## 2026-12-11: `last_trade_timestamp` is Unix seconds in a string

`"1718545537"`, not ISO-8601 like the other time fields (`docs/KILL-TEST.md`, K1; 34 of 90 sampled tokens had no trade in more
than 30 days). We parse it as a number of seconds (`lib/normalize.ts`) and the "no trade in 7 days" stratum is built on it.
*Ask:* one time format across the onchain endpoints.

## 2026-12-11: wallet `transfers` and `trades` look back 7 days by default, 30 at most

Both return Solana data, but without `from`/`to` they cover only the last 7 days and an explicit window may not exceed 30 days.
To find the first inbound transfer of an old token we walked 12 windows (about 360 days). `liquidity_events` answers 400 ("not
tracked for this network or DEX") for Raydium, Orca, Raydium CLMM, Meteora DLMM, Byreal and pump.fun. Coverage was 0% and
16.7% against our 70% bar, so we cut the "why is it stuck" feature instead of faking it. The DEX list is in `bench/k1-2026-12-11.json` (`liquidity_events`), the coverage in `bench/k5-2026-12-11.json`.

## 2026-12-11: credits per call cannot be measured from `GET /key` on a shared key

Deltas around a single call read 6/2/4 for `pools/multi` and 4/2/0 for `balances` while other users were on the same key; a control
with no call between two reads moved by 1/5/1. We budgeted at the worst rate seen (3.2 credits per call, from the K5 run: 2,365 credits over 738 calls) rather than 1.
Evidence: `bench/k1-credits-2026-12-11.json` and `bench/k5-2026-12-11.json` (`coingecko_key`). *Ask:* a per-request credit cost in the response headers.

## 2026-12-12: the attribution brand-kit page is not fetchable by a script

The CoinGecko API attribution guide asks for the logo and the "On-chain data provided by GeckoTerminal" line; the brand-kit page
returned 403 to our script (the response was not saved; the logo file is `public/brand/coingecko-logo.png`), so we used the official logo PNG from `static.coingecko.com` and linked both as the guide says
(`app/_components/Attribution.tsx`). The GeckoTerminal logo was not fetched; the text link is used.

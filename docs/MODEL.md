# The exit model — what it computes and what was measured

Code: `lib/exit-model.ts` (pure: no I/O and no server imports, so the same code can run in the browser), sums in
`lib/slip.ts`, band in `lib/band.ts`. Every measured number on this page can be recomputed from the `bench/` or
`fixtures/` file named beside it (one `jq` expression or one test assertion); the K1b thresholds and the fallback fees
are design constants in `lib/`.

## One formula

For each position, the whole sale goes into the deepest eligible pool found (other side SOL, USDC or USDT; largest
`reserve_in_usd`, across all DEX classes). The pools found are CoinGecko's top pool per token, plus the deeper pool list
(step 2) for the 5 largest positions by claim and every position with no exit pool, up to 20 positions per scan. The pool is **spot-anchored**: the received-side reserve `y` comes from
CoinGecko's `quote_token_balance` (or `base_token_balance` when the wallet's token is the quote side), and the sold
side is replaced by a virtual reserve `x′ = y / p`, where `p` is the pool's own spot price from CoinGecko
(`base_token_price_quote_token` / `quote_token_price_base_token`).

```
Δeff = Δ·(1 − f)      out = y · Δeff / (x′ + Δeff)      usd = out · price_usd(received side)
net  = max(0, usd − network fee)      haircut h = 1 − usd / (Δ · CoinGecko price)
```

The gap between CoinGecko's appraisal and the landed figure splits into the price basis
`claim·(1 − (1−f)·spot/price)` (what a tiny sale would already lose) and the rest (selling this much, plus the
network fee).

## Why spot anchoring — an early check, before the per-class test

CoinGecko reports vault totals as reserves (3 pools compared with their on-chain vaults on day 0,
`bench/k1-2026-12-11.json` `reported_vs_vault`). On the concentrated-liquidity pools checked below, that is not the
depth a swap sees. `scripts/anchor-check.ts` compared both models with a live Jupiter quote at full size, same output
asset, on the 18 stamped positions of one junk wallet, before step 2 (`bench/b1-anchor-check-2026-12-11-Evi9u3.json`,
e = model/route − 1):

| model | within ±1% | within ±2% | range of e |
|---|---|---|---|
| spot-anchored (shipped) | 15 of 18 | 16 of 18 | −5.5% to +2.1% |
| raw reported reserves | 3 of 18 | 3 of 18 | −88.1% to +413.6% |

Read it narrowly: one wallet; 15 of the 18 positions are under $11 at CoinGecko's price; 13 are concentrated-liquidity,
1 is a bin pool and 4 are constant product; in 9 of the 18 the route went through a different pool or several hops, so those rows compare the model
pool with the best route, not with the same pool. It is evidence for the design, not a validity claim.

On Raydium's constant-product programs `x′` is within 1% of the reported reserve on 43 of the 45 recorded pools (all
within 1.5%), which also confirms that Raydium's reserves are UI-scaled. PumpSwap pools (also constant product)
deviate by more than 1% on 15 of 19 recorded pools (`test/recorded.test.ts`).

## Pre-registered: the per-class test (K1b, not yet run)

Written down here before it runs. For each class (`cpmm`, `clmm`, `bin`, `curve`, `unknown`): at least 15 routed
positions per class per size, from probe wallets that are never reused for the holdout benchmark, at 100% and 25% of
the balance; signed error `e = (model − route)/route` against a same-size route quote into the same exit asset.
A class is `valid` only if its median `|e|` ≤ 25% **and** its signed median `e` ≤ +10%; fewer than 15 routed positions
at either size → `model-invalid`. A `model-invalid` class puts no dollars in the headline. PumpSwap is reported as its
own stratum inside `cpmm`; rows whose route skips the model pool are reported as their own stratum. Until K1b runs,
`curve` and `unknown` are treated as `model-invalid` and the other three as provisionally valid
(`lib/dex-class.ts` `PRE_K1B_VERDICTS`).

## Pool fee

CoinGecko's `pool_fee_percentage` is null on every Solana pool checked: the 87 sampled and 7 reference pools of the
day-0 probe (`bench/k1-2026-12-11.json`; its `solana_fee_field` says 96 because it also counts 2 reference pools
with no recorded fee value: one timed out
(408), and for one fresh pump.fun pool the probe stored only the launchpad fields) and all 149 recorded pools (`fixtures/cg/pools-multi.json`). The fee is read
from on-chain state — the pool account, its config account, or PumpSwap's one global config — chosen by the program
that owns the pool (`lib/pool-fee.ts`, `lib/pool-fee-rpc.ts`): Orca Whirlpool `fee_rate`, Raydium AMM v4 swap fee,
Raydium CLMM and CPMM config accounts, Meteora DLMM base fee, Meteora DAMM v2 base fee (only without a fee
schedule), PumpSwap global config. On the recorded set this covers 133 of 149 pools (`fixtures/fees/accounts.json`);
the 16 others are 11 pump.fun bonding curves, Meteora DAMM v1, ZeroFi, StonkFun, Meteora DBC and one DAMM v2 pool on a
fee schedule. Three pools with public fee tiers decode to their known values (Orca SOL/USDC 0.04%, Raydium CLMM
SOL/USDC 0.04%, Raydium AMM v4 SOL/USDC 0.25%; `test/fees.test.ts`).

Limits: DLMM and adaptive-fee Whirlpools include the base fee only (the variable part is not read); PumpSwap's
market-cap fee tiers are not read; Byreal has no decoder. If a pool's fee is not read on-chain, a Raydium pool whose owner is confirmed as AMM v4 gets 0.25% and a PumpSwap pool
0.30%, labelled `feeSource: "dex-default"` (GeckoTerminal's `raydium` id also covers CPMM, whose tiers differ, so an
unconfirmed owner gets no default). A scan that used any default, or whose on-chain read failed, is marked as not
read on-chain and is not cached. Any other pool with no known fee leaves its position "unresolved" (curve and unknown
pools are "model-invalid" first).

## What step 2 changes on a real wallet

`tokens/multi` returns one top pool per token on the recorded wallets (`fixtures/cg/tokens-multi.json`). The deeper
pool list (step 2, after the slip paints) finds eligible pools the top pool hides. On `Evi9u3…`
(`bench/b1-appraise-2026-12-11-Evi9u3.json`): before step 2, 8 positions worth $774.93 at CoinGecko's price were
excluded as "exit is another token". After it, one of them, priced by CoinGecko at $771.85, has a Meteora DLMM pool
into SOL (2% base fee) where the model puts about $80.36 — a haircut of 89.6%, not yet route-checked, on a bin pool
whose class K1b has not tested.

## Data rules

- A missing field is never read as zero: the position is "unresolved". Only a reported 0 is a zero reserve.
- Tokens are identified by mint, never by symbol (a token named USDC with another mint is not an exit asset).
- Exit assets (SOL, wSOL, USDC, USDT) count at CoinGecko's price on both sides, haircut 0.
- Dust: a position whose proceeds are under $1 leaves the stamp and is summed on its own line, except when its claim is
  $1 or more and over 90% is lost: that stays in the stamp as Thin "almost nothing lands" (`test/exit-model.test.ts`).
- A route check counts only for the same mint, the full balance and the model pool's exit asset; any other check is
  stale and the row shows "checking".
- Stamp, struck claim, gap and haircut are sums over one set; every other position is on exactly one named line
  (`test/properties.test.ts` on arbitrary wallets, `test/recorded.test.ts` on the two recorded wallets).

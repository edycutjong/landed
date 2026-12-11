# The exit model — what it computes and what was measured

Code: `lib/exit-model.ts` (pure, runs in the browser), sums in `lib/slip.ts`, band in `lib/band.ts`.
Every number on this page comes from a file in `bench/` or `fixtures/` named next to it.

## One formula

For each position, the whole sale goes into the deepest eligible pool (other side SOL, USDC or USDT; largest
`reserve_in_usd`, across all DEX classes). The pool is **spot-anchored**: the received-side reserve `y` comes from
CoinGecko's `quote_token_balance` (or `base_token_balance` when the wallet's token is the quote side), and the sold
side is replaced by a virtual reserve `x′ = y / p`, where `p` is the pool's own spot price from CoinGecko
(`base_token_price_quote_token` / `quote_token_price_base_token`).

```
Δeff = Δ·(1 − f)      out = y · Δeff / (x′ + Δeff)      usd = out · price_usd(received side)
net  = max(0, usd − network fee)      haircut h = 1 − usd / (Δ · CoinGecko price)
```

The gap between CoinGecko's appraisal and the landed figure splits into the price basis
`claim·(1 − (1−f)·spot/price)` (what a tiny sale would already lose) and the rest, from selling this much.

## Why spot anchoring, measured

CoinGecko reports vault totals as reserves. On concentrated-liquidity and bin pools that is not the depth a swap
sees. `scripts/anchor-check.ts` compared both models with a live Jupiter quote at full size, same output asset, on
the 18 stamped positions of one recorded junk wallet (`bench/b1-anchor-check-2026-12-11-Evi9u3.json`, e = model/route − 1):

| model | within ±1% | within ±2% | worst |
|---|---|---|---|
| spot-anchored (shipped) | 15 of 18 | 16 of 18 | −5.5% |
| raw reported reserves | — | — | −88.1% to +413.6% |

This is one wallet before the pre-registered per-class test (K1b), not a validity claim. K1b measures each class
on separate probe wallets at 100% and 25% of the balance.

On Raydium's constant-product programs `x′` is within 1% of the reported reserve on 43 of the 45 recorded pools
(all within 1.5%), which also confirms the reserves are UI-scaled. PumpSwap pools (also constant product) deviate
by more than 1% on 15 of 19 recorded pools (`test/recorded.test.ts`); K1b reports PumpSwap as its own stratum.

## Pool fee

CoinGecko's `pool_fee_percentage` is null on Solana (0 of 96 pools in the day-0 probe, `bench/k1-2026-12-11.json`).
The fee is read from each pool's own on-chain state, chosen by the program that owns the account
(`lib/pool-fee.ts`, `lib/pool-fee-rpc.ts`): Orca Whirlpool `fee_rate`, Raydium AMM v4 swap fee, Raydium CLMM and
CPMM config accounts, Meteora DLMM base fee, Meteora DAMM v2 base fee (only without a fee schedule), PumpSwap's
global config. On the recorded set this covers 133 of 149 pools (`fixtures/fees/accounts.json`); three pools with
public fee tiers decode to their known values (Orca SOL/USDC 0.04%, Raydium CLMM SOL/USDC 0.04%, Raydium AMM v4
SOL/USDC 0.25%). Limits: DLMM and adaptive-fee Whirlpools include the base fee only (the variable part is not
read); PumpSwap's market-cap fee tiers are not read; Byreal has no decoder. A pool with no known fee leaves its
position "unresolved", never priced with a guessed fee.

## What step 2 changes on a real wallet

`tokens/multi` returns one top pool per token on the recorded wallets. The deeper pool list (step 2, run after the
slip paints) finds eligible pools the top pool hides. On `Evi9u3…` (`bench/b1-appraise-2026-12-11-Evi9u3.json`):
before step 2, 8 positions worth $776.43 at CoinGecko's price were excluded as "exit is another token"; after it,
one of them, priced by CoinGecko at $773.35, has a 2%-fee SOL pool where about $80.36 would land (haircut 89.6%).

## Data rules

- A missing field is never read as zero: the position is "unresolved". Only a reported 0 is a zero reserve.
- Tokens are identified by mint, never by symbol (a token named USDC with another mint is not an exit asset).
- Exit assets (SOL, wSOL, USDC, USDT) count at CoinGecko's price on both sides, haircut 0.
- Stamp, struck claim, gap and haircut are sums over one set; every other position is on exactly one named line
  (`test/properties.test.ts` checks this on arbitrary wallets).

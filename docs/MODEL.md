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

## The per-class test (K1b) — pre-registered, then run

**The bar, written down before it ran** (commit fa6caee): for each class (`cpmm`, `clmm`, `bin`, `curve`, `unknown`), at
least 15 routed positions per class per size, from probe wallets that are never reused for the holdout benchmark, at
100% and 25% of the balance; signed error `e = (model − route)/route` against a same-size route quote into the same
exit asset. A class is `valid` only if its median `|e|` ≤ 25% **and** its signed median `e` ≤ +10%; fewer than 15
routed positions at either size → `model-invalid`. A `model-invalid` class puts no dollars in the headline. The bar is
applied at each size separately (a class must pass at both).

**Probe frame** (`bench/sample-frame.json`, `seed/probe-wallets.json`): wallets found through `top_traders` of thin
pools, chosen on CoinGecko fields only; per wallet, every non-exit position with a model output and a CoinGecko claim
of at least $1, at most the 15 largest per class; route = Jupiter quote. Route checks found no route for about half of
these junk positions (`TOKEN_NOT_TRADABLE` mostly); those rows are not routed and do not count toward the 15.

**Run 1** (`bench/k1b-2026-12-11.json`, 20 probe wallets, 450 rows, 232 routed): `cpmm` valid, `clmm` valid, `bin`
model-invalid (14 and 13 routed rows), no `curve` or `unknown` rows. The medians were tight, but the tails were not:
`clmm` P90 of `e` at 100% was +264%. Most large over-predictions had a **negative haircut** (9 of the 13 routed rows
above +25% at 100%): the pool's own price was far above CoinGecko's price (mostly stale pools that the route did not
use), so the model said more would land than CoinGecko's claim. The other four (two CA rows, BOBO, GTASOL) did not, and
the rule below does not catch them.

**Tuning on the probe rows, before the freeze** — `pool-above-price` (`lib/exit-model.ts` `POOL_ABOVE_PRICE`): a model
pool whose price after its fee is more than 10% above CoinGecko's price (basis haircut below −10%) is not trusted as
depth. The position leaves the stamp on its own named line. The −10% mirrors the 10% route-agreement threshold. On the
run-1 rows, approximated by dropping positions whose full-size haircut was below the threshold (a proxy: the rule itself
was not re-run on run 1), the `clmm` and `bin` statistics were identical for every threshold from −5% to −25% (`clmm`
P95 of `e` +473% → +61%); `cpmm` moved slightly (P95 +3.2% to +4.7%, 55 to 59 routed rows). A pool priced *below* CoinGecko is never
excluded by this rule: that gap is what the slip exists to show.

**Run 2, the one frozen** (`bench/k1b-2026-12-11-run2.json`): the first run after the seed re-draw (commit bb51562),
on the model of commit fe4364b, unchanged through the freeze; 21 probe wallets (20 contributed rows), 414 rows, 218
routed; frozen 18 s after it finished:

| Class | Size | Routed | Median \|e\| | Signed median | Within 10% | Verdict |
|---|---|---|---|---|---|---|
| cpmm | 100% / 25% | 63 / 63 | 1.0% / 0.95% | 0.0% / +0.1% | 88.9% / 88.9% | **valid** |
| clmm | 100% / 25% | 37 / 37 | 0.5% / 0.6% | −0.1% / −0.0% | 83.8% / 81.1% | **valid** |
| bin | 100% / 25% | 9 / 9 | 0.2% / 0.2% | −0.0% / −0.0% | 100% / 100% | model-invalid (9 < 15) |
| curve, unknown | — | 0 | — | — | — | model-invalid (no rows) |

PumpSwap inside `cpmm`: 29 routed rows at 100%, median `|e|` 1.0%, 96.6% within 10%, despite its reserve
anchoring deviating on recorded pools. The 9 routed `bin` rows (Meteora DLMM) in run 2 all agreed within 10%,
but the pre-registered count (15) was not met, so DLMM positions stay out of the stamp. The band (`lib/frozen-config.json`)
is derived from the routed rows of the two valid classes; `bench/PREDICTION.md` holds the frozen config's hash.

## The kill test (K2) — frozen, then run on holdout wallets

The holdout list was re-drawn once before any K2 run: the first draw (`bench/sample-frame-v1.json`) could hold at
most 162 positions worth $5 or more under the 40-per-wallet cap (`bench/sample-frame-v1-value5.json`), so 200 was out
of reach; the second adds one CoinGecko-only criterion (≥ 20 holdings worth ≥ $5) and widens the token frame (60 → 180
megafilter tokens, 2 → 3 queries). The config (formula files, K1b verdicts, band, thresholds) was frozen and hashed into `bench/PREDICTION.md`
(`config-hash: 7d576c60…`) and committed before the run (`a1cb420`, 22:57 UTC; the run is 23:07 UTC); `scripts/bench.ts --k2` refuses to run on any other hash. Sample:
holdout wallets (`seed/holdout-wallets.json`, chosen on CoinGecko fields only, never used in K1b or tuning), sorted by
address; per wallet the 40 largest stamp-eligible positions (SOL/USDC/USDT pool, `valid` class, claim ≥ $5) in mint
order; the first 200 with a route. Model vs a Jupiter quote for the full balance, proceeds before the network fee,
every quote within 60 s of the scan (maximum 59 s). All numbers below: `bench/summary.json`; raw rows:
`bench/positions-2026-12-11.jsonl`.

| Measure | Result |
|---|---|
| **Kill test: within 10% of the route** | **174 of 200 = 87.0% → PASS** (bar: ≥ 160) |
| Sample frame | 8 holdout wallets reached 200; 260 positions sampled to get there |
| Unconditional rate (no route = miss) | 174 of 260 = 66.9% |
| No route | 60 positions: CoinGecko claim $4,055.76, the model said $3,258.26 would land (41 Sellable, 19 Thin) |
| Per class | cpmm 145 of 171 (84.8%) · clmm 29 of 29 (100%) |
| Same positions at 25% of the balance | 190 of 199 (95.5%) |
| Error at 100% | median \|e\| 0.52%, P90 \|e\| 11.6%; signed P05 −19.9%, P95 +3.4% |
| Invariant: P95 over-prediction ≤ 25% (Sellable + Thin) | +3.4% → holds |
| By bucket | Sellable 135 of 138 (97.8%) · Thin 39 of 62 (62.9%) |
| PumpSwap stratum | 64 of 84 (76.2%) |
| Band coverage (wallet level, out of sample) | 12 of 15 holdout wallets (80%) |

**What the numbers say against us, printed beside the pass:**

- **The naive baseline does as well.** `claim · (1 − f)` (CoinGecko's price minus the pool fee, no depth) agrees on
  177 of the same 200 (88.5%), and on the stratum where the model predicts a haircut above 5% it agrees on 42 of 62
  (67.7%) vs the model's 39 of 62 (62.9%); on stale positions 15 of 17 vs 13 of 17. So on this sample the pool-depth
  model does **not** beat the naive baseline where the haircut is material, and the README must say so.
- **The misses are mostly under-prediction, through the same pool.** The signed tail is on the low side (P05 −19.9%,
  P95 +3.4%), and the route paid more than the model said without leaving the model's pool: 20 of the 23
  under-predictions (> 10% under) went through that pool in one hop. They cluster: 19 of the 23 came from one held-out
  wallet, all 20 same-pool misses are Thin, 18 of them on PumpSwap, and for 17 of the 20 spot anchoring left the modelled
  depth under half of the reserve CoinGecko reports (median 27%). Anchoring, not a split, is the candidate cause; it is
  not isolated, and changing it would need a new frozen config and a new K2 (`lib/proof-data.json` → `k2.underPrediction`,
  built by `scripts/proof-data.ts` from `bench/positions-2026-12-11.jsonl`). (Found while answering an outside review,
  12 Dec; before that this line said the route usually found more than the single pool gives.)
- **The single pool under-counts, by less than the loose bound suggests.** Summing each position's second eligible
  pool output gives an upper bound on what a split could add: median $3,276.86 across the 15 holdout wallets, against a
  median band half-width of $255.38 (different wallets; the bound exceeds the wallet's whole modelled value in 4 of 15).
  Measured against route quotes, a wallet's route total exceeded the model by at most 9.4% ($581.44 on that wallet;
  the largest dollar gap was $684.48, 3.2%), and the 3 wallets outside the band all had route totals above it. A split is not built before submission: it would be a second model
  needing a new frozen config and a new K2 run.
- **Material haircuts are under-sampled.** The thin-stratum supplement (claim ≥ 2% of the pool's reserve, outside the
  200) had 22 routed rows, below the 30 the plan asks for, so the spread is not presented as validating them.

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

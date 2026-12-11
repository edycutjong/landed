# Landed

**For a Solana wallet full of long-tail tokens, Landed will show what would actually land if you sold.** The figure
comes from CoinGecko pool depth and will be checked against a live route quote (route checks are not wired into the app
yet). Real test sells will be published as receipts, whatever they show. Landed will also close the empty token accounts that hold your rent.

> Status: being built for the Superteam Long Tail hackathon (Consumer Apps). The day-0 probes are done: every data
> source the app depends on was called live on Solana mainnet before any product code was written (K0 pass, K1 partial,
> K4 pass, K5 fail). **Accuracy check (K2): PASS: 174 of 200 positions within 10% of a live route quote (87.0%)**, on
> holdout wallets, with the model config frozen and hashed before the run (`bench/PREDICTION.md`). Counting the 60
> sampled positions that had no route as misses, the rate is 174 of 260 (66.9%). The first real sell (K3) is still to run.
> Results: [`docs/KILL-TEST.md`](docs/KILL-TEST.md) · how it was measured: [`docs/MODEL.md`](docs/MODEL.md) · raw rows: [`bench/`](bench/).

## Limits (known so far)

- **Pool fee:** CoinGecko does not return `pool_fee_percentage` for Solana pools (null on all 94 pools
  of the day-0 probe and all 149 recorded pools). The fee is read from on-chain state (pool account, config account,
  or PumpSwap's global config). Where it is not, Raydium AMM v4 pools (owner confirmed) and PumpSwap pools use a
  labelled DEX default and any other pool is left unresolved (curve and unknown pools are model-invalid first).
  Each pool records which (`feeSource`); the result card that shows it is not built yet. Details: `docs/MODEL.md`.
- **No "why is it stuck" lines:** remove-liquidity events are not tracked for most Solana DEXes, and wallet history
  comes in 30-day windows. Coverage was 0% and 16.7% against a 70% bar, so these lines were cut.
- **Routes:** for thin tokens, Jupiter's route often uses a different pool from the one CoinGecko lists first. 22 of
  50 sampled long-tail mints had no route at all; those holdings will show "no route" and get no price (the exit model
  has the branch; route checks are not wired in yet).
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

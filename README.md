# Landed

**For a Solana wallet full of long-tail tokens, Landed will show what would actually land if you sold.** The figure
comes from CoinGecko pool depth and will be checked against a live route quote (route checks are not wired into the app
yet). Real test sells will be published as receipts, whatever they show. Landed will also close the empty token accounts that hold your rent.

> Status: being built for the Superteam Long Tail hackathon (Consumer Apps). The day-0 probes are done: every data
> source the app depends on was called live on Solana mainnet before any product code was written (K0 pass, K1 partial,
> K4 pass, K5 fail). The accuracy check and the first real sell are still to run.
> Results: [`docs/KILL-TEST.md`](docs/KILL-TEST.md) · raw rows: [`bench/`](bench/).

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

On-chain data provided by GeckoTerminal · Powered by CoinGecko API · Solana RPC by RPC Fast · Routes by Jupiter.

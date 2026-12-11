# PREDICTION — frozen before the K2 run

config-hash: 7d576c603aecc1518a2d651883d2f9e4afaffab110c8401364c9f96150b5cd21

- Frozen at: 2026-12-11T22:57:47.032Z (commit before the freeze: bb51562)
- Hash covers: `lib/frozen-config.json` (K1b verdicts, band quantiles, thresholds, K2 frame) + `lib/exit-model.ts`, `lib/band.ts`, `lib/dex-class.ts`, `lib/mints.ts`
  (formula, eligibility rule, bucket thresholds, DEX class table, band function). `scripts/config-hash.ts` recomputes it;
  `scripts/bench.ts --k2` refuses to run on any other hash. A change after this line is a new, dated run; this one stays published.
- K1b source: `bench/k1b-2026-12-11-run2.json` — verdicts: cpmm **valid**, clmm **valid**, bin **model-invalid**, curve **model-invalid**, unknown **model-invalid**

## The test (build-plan "K2 and K3", verbatim reading)

Holdout wallets (`seed/holdout-wallets.json`), sorted by address; per wallet the 40 largest stamp-eligible positions
(eligible pool quoted in SOL/USDC/USDT, a `valid` class, CoinGecko claim ≥ $5), in mint order. The first 200 with a
route are the sample. Agree = |model − route| / route ≤ 10%, proceeds before the network fee, full balance.
**Pass = ≥ 80% of 200 agree (≥ 160).** Fewer than 200 routed positions after 15 wallets is not a pass.
Reported, not gated: the unconditional rate (no route = miss), per-class rates, the 25% size, the naive baseline
`claim · (1 − f)` overall and on the h > 5% and stale strata, the thin-stratum supplement, wallet-level band coverage, the split upper bound.

## Pre-registered invariant

P95 over-prediction ≤ 25% on Sellable + Thin routed rows (P95 of signed e ≤ +0.25) at 100%.

## What we expect (in-sample, from K1b's probe rows — not a promise)

- K1b probe rows meeting the K2 frame at 100%: n = 60; share within 10% = 88.3%.
- P95 of signed e on their Sellable + Thin rows: 11.8% (n = 60).
- Holdout wallets are out of sample, so K2 may come out lower. Whatever it shows is published.

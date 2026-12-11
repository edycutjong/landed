# Material-haircut fill — rule pre-registered before any quote

Written 2026-12-12 (WIB), with the K3 plan and before any fill. Reported, not gated (K3 stays the gate).

## The rule

> "the `landed-demo` position with the largest modelled haircut in 10–30% that has a route, in a K1b-`valid` class"

Executed through the UI after B4 (Mon 14 Dec) so the recording shows the product. The prediction is committed to
`receipts/` before sending; the receipt is published whatever it shows.

## Mints to buy so the rule can bite (nothing bought yet; no quote taken for this fill yet)

| Token | Mint | Class · DEX | Model pool | Exit | Modelled haircut at ~$3 (data fetched 2026-12-11 between 23:08 and 23:14 UTC: the file carries no timestamp; the bounds are its latest last-trade time and the commit time) |
|---|---|---|---|---|---|
| ECR | `FLowDnsiwYzFQRziTbg4ojLEPWiFXqB9TXu8GVGuChyg` | clmm · orca | `moJJYWRGHyJLjFiuWgjAnCF2ohv8PpteM9vrkMjwuYx` | USDC | 14.29% |
| BCH | `BCHhZ4N3SxFW79DtzyU4zsTuRd425NEhH1sMPgAmKS5z` | clmm · orca | `AAmSfRxuyGViseZ3wsZzSB5U25eReQ8F8E4K23vpJpZb` | SOL | 27.77% |

KITTI (`B5Fvzd2RL5ctrmFsvDafXiNGbBqbxapiryJo8JfoSEcA`, $22 pool, 17.56% modelled) was also in the 10–30% band but is
not listed: at $3 its model and route disagreed by 7.01%, more than the two above (−0.08% and −1.43%). It is not the
KITTY on the buy list (`EKEW…`, Sellable).

Source: `bench/buy-list-candidates-2026-12-11.json` (hypothetical holdings, frozen model). Which one the rule picks is
decided by the rule on the day, from the live scan, not by this table. Both pools are tiny (about $202 and $101 of
reserve), so the human's own buy moves them; that is expected and is why the rule reads the haircut at sell time.

# K3 plan — pre-registered before any fill

Written 2026-12-12 (WIB), after K2 passed (`bench/summary.json`, config-hash `7d576c60…` in `bench/PREDICTION.md`) and
before the human is asked to buy these tokens (the request is made only after this file is committed). Nothing below
has been quoted for the fill or signed.

## The test (build-plan "K2 and K3")

One real sell of ≤ $5, signed by the human from `landed-demo` with `scripts/sell-cli.ts` (to be built in the next block, B2b; not in `scripts/` yet). The prediction
is recomputed from CoinGecko `pools/multi` fetched immediately before sending (no cached scan data) and written to
`receipts/` before the transaction is broadcast. **Pass = |landed − predicted| / predicted ≤ 2%**, in the output token's
own units (destination account's delta; ATA rent and the network fee excluded). It is a single fill: a miss is a fail
and is published.

## The K3 mint (one Sellable position in a K1b-valid class)

| Order | Token | Mint | Class · DEX | Model pool | Exit |
|---|---|---|---|---|---|
| 1 — the K3 mint | PEPE | `F9CpWoyeBJfoRB8f2pBe2ZNPbPsEE76mWZWme3StsvHK` | cpmm · raydium | `4YcwqxR7eoH29rF2G7U9YmtzCt1n7tyHcywg3Emif85s` | USDC |
| 2 — only if 1 is not Sellable at send time | DITH | `E1kvzJNxShvvWTrudokpzuc789vRiDXfXG3duCuY6ooE` | cpmm · raydium | `AcgKhLgAew779Z9qCak5NAeVULaambzmJdZVuBUpnYDQ` | USDC |

Why these: on a hypothetical $3 holding (`bench/buy-list-candidates-2026-12-11.json`, frozen model, fresh CoinGecko
data fetched 2026-12-11 between 23:08 and 23:14 UTC: the file carries no timestamp; the bounds are its latest last-trade time and the commit time) both were Sellable (modelled haircut 0.51%), in a `valid` class; a Jupiter
buy route exists and the Jupiter sell route goes through the model pool, with model = route to within 0.01%; last trade under 1 hour old, USDC exit (no wSOL
wrap to reconstruct). The order is fixed here; the fallback applies only if PEPE is not Sellable when the CLI runs.

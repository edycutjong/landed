# Judge tour (3 minutes, no wallet, no key)

The live version of this page, with every number read from the committed files: **https://landed.edycu.dev/judge**

> CoinGecko prices your wallet at one number. Selling it lands less. Landed shows the gap before you sign.

1. **[Home](https://landed.edycu.dev/)**: the saved slip of a real wallet. CoinGecko's $3,005.84 struck, about $2,773.41 stamped as what a sale would land.
2. **[Run that wallet live](https://landed.edycu.dev/w/Evi9u3B5E5FhkPecKwn8EJ7GuMWghSBv8aR8sBurbcM2)** (a public wallet picked while building because it holds long-tail tokens). Cold scan median 7.4 s, p90 32.9 s (`bench/time-to-slip-20261212T153209Z.json`).
3. **Drag "Sell how much of each token"**: every size from the same scan; "Biggest bites" shows the live Jupiter quote each position was checked against.
4. **"Preview this sale (simulate, nothing signed)"**: the real v0 transaction, simulated on Solana mainnet. Watch-only visitors cannot sign.
5. **[Proof](https://landed.edycu.dev/proof)**: the accuracy test, every miss, every real transaction.
6. **[CoinGecko integration](https://landed.edycu.dev/integrations/coingecko)** and the **[architecture diagram](https://landed.edycu.dev/architecture.html)**.

| Number | Evidence |
|---|---|
| 174 of 200 (87.0%) within 10% of a live route quote; 174 of 260 (66.9%) counting no-route as a miss | `bench/summary.json`, `bench/PREDICTION.md` |
| The naive estimate (price × balance minus the pool fee) scored 177 of 200 (88.5%): published beside ours | `bench/summary.json`, `/proof` |
| Worst over-promise BETS +1,886%; 3 of 200 more than 10% above the route; P95 +3.4% | `bench/positions-2026-12-11.jsonl` |
| Median 29 CoinGecko calls per scan (max 44) | `bench/summary.json` |
| K3: one sale signed with the CLI, predicted 2.984928 USDC, landed 2.984928 USDC, Δ 0% (bar 2%) | `receipts/k3-PEPE-20261212T040155Z.receipt.json` |

**Reproduce (real path):** `npm run bench:reproduce` (live CoinGecko + Jupiter, your own key). CI replays recorded mainnet responses instead, and says so.

**Cut, and why:** "why is it stuck" lines (found for 0% and 16.7% of 30 stand-in stuck tokens against a 70% bar, `docs/KILL-TEST.md`); Meteora DLMM, bonding curves and unknown DEX types (fewer than the pre-registered 15 routed positions per size); in-app signing is listed on `/proof` only once a receipt is committed.

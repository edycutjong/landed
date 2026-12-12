# Architecture

How one wallet address becomes a stamped figure, and how a sale or a Reclaim gets from that figure to a signature, drawn from
the code as built. Every file named below exists (`test/architecture.test.ts` fails if one does not).

![Landed architecture as built: the read-only appraisal path above a tear line, the gated Sell and Reclaim path below it](docs/architecture.png)

The figure is [`docs/architecture.html`](docs/architecture.html) exported to PNG at 2×; the three diagrams below are the same system in more detail.

## 1. One scan: address → slip

```mermaid
flowchart LR
  subgraph Browser
    SA["app/w/[address]/SlipApp.tsx"]
    SV["lib/slip-view.ts"]
    EM["lib/exit-model.ts"]
    FZ["lib/frozen.ts"]
    SA --> SV --> EM
    SV --> FZ
  end
  subgraph Server["Next.js routes (Vercel)"]
    R1["app/api/scan/route.ts"]
    R2["app/api/deepen/route.ts"]
    R3["app/api/token-accounts/route.ts"]
    R4["app/api/quote/route.ts"]
    SC["lib/scan.ts"]
    RC["lib/route-check.ts"]
    CG["lib/cg.ts"]
    PF["lib/pool-fee-rpc.ts"]
    PD["lib/pool-fee.ts"]
    LIM["lib/limiter.ts"]
    IPL["lib/ip-limit.ts"]
    CACHE["lib/scan-cache.ts"]
    R1 --> SC
    R2 --> SC
    SC --> CG
    SC --> PF
    PF --> PD
    SC --> CACHE
    R4 --> RC
    CG --> LIM
    R1 --> IPL
  end
  SA -- "1. address" --> R1
  SA -- "2. deeper pools" --> R2
  SA -- "3. every token account" --> R3
  SA -- "4. route check per position" --> R4
  CG -- "balances · tokens/multi · pools/multi · tokens/pools" --> CGAPI[("CoinGecko onchain API")]
  PF -- "pool account state" --> RPC[("Solana RPC (RPC Fast)")]
  R3 -- "token accounts" --> RPC
  RC -- "lib/jupiter.ts quote" --> JUP[("Jupiter")]
  CACHE --> UP[("Upstash Redis")]
```

- **Step 1 (`/api/scan`) paints the slip**; steps 2, 3 and 4 stream in after it and never delay the stamp. The model (`lib/exit-model.ts`) runs in the browser on the server's
  scan, with the class verdicts and error band from `lib/frozen.ts` (frozen and hashed before the accuracy check), so the sell
  slider is instant and sends no quote.
- **The route never becomes the figure.** `lib/route-check.ts` asks Jupiter for a full-size quote per stamped position (then unstamped ones worth $1 or more
  that only a route can decide: no pool data, a model-invalid class, or quoted in another token); the model compares it and moves a position whose estimate and quote disagree by more than 10% onto a named line.
- **The CoinGecko key stays on the server.** `lib/cg.ts` is the only caller in the app (the day-0 probes in `scripts/b0/` call it directly); its limiter (`lib/limiter.ts`, ≤ 100 requests a
  minute across instances), a monthly budget and the per-network limit in `lib/ip-limit.ts` stop it rather than overspend a key
  shared with other apps. Scans are cached 10 minutes under salted-hash keys (`lib/scan-cache.ts`).

## 2. One Sell or Reclaim: slip → signature

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser (app/w/[address]/Actions.tsx)
  participant S as Server (app/api/*)
  participant J as Jupiter
  participant R as Solana RPC
  participant W as Wallet
  B->>S: app/api/sell/build (owner, mint, fraction, slippage)
  S->>S: lib/sell-appraisal.ts: fresh CoinGecko pools → prediction
  S->>J: swap-instructions (lib/jupiter.ts)
  S->>S: lib/build-tx.ts: v0 transaction, no platform fee
  S-->>B: bytes + build ticket (lib/tx-ticket.ts)
  B->>S: app/api/simulate (the same bytes)
  S->>R: simulateTransaction
  S->>S: lib/sim-outcome.ts + lib/build-tx.ts: I2 on simulated balances
  S-->>B: simulation ticket only if the check passed
  B->>W: sign (button enabled only now: lib/action-gate.ts)
  W-->>B: signed bytes
  B->>S: app/api/send (signed bytes + both tickets)
  S->>S: refuse unless tickets match; re-simulate if the wallet changed the message
  S->>R: sendRawTransaction
  B->>S: app/api/receipt
  S->>R: getTransaction (lib/receipt.ts: landed vs predicted)
```

Reclaim is the same path with `app/api/reclaim/build` and `lib/reclaim.ts` (closes only accounts that hold no tokens, batched,
every batch simulated, invariant I1: only the planned empty accounts close and all their rent returns). The CLIs
(`scripts/sell-cli.ts`, `scripts/reclaim-cli.ts`) call the same `lib/sell-tx.ts`; they simulate unless the owner passes `--send --keyfile`.

**Invariants** (tested in `test/tx-safety.test.ts`, `test/authority.test.ts`, `test/reclaim.test.ts`, `test/b4-gates.test.ts`, `test/send-guards.test.ts`, `test/recorded.test.ts`, `test/properties.test.ts`; I4 holds by construction, keys are read only from server environment variables, and `test/client.test.ts` checks the CoinGecko wrapper):
I1 Reclaim closes only planned empty accounts · I2 a Sell returns at least the worst case, debits the input no more than the amount
sold, touches no other token balance (apart from the sold token's own emptied account closing on a 100% sale, and a wSOL account being unwrapped) · I3 Sign is enabled only after a passing simulation of exactly those bytes, and the server refuses
anything else · I4 no key reaches the browser bundle · I5 every figure on a slip is one set summed once · I7 Sell and Reclaim are
enabled only for the wallet that was scanned.

## 3. The proof pages

```mermaid
flowchart LR
  B1["bench/summary.json"] --> PD["scripts/proof-data.ts"]
  B2["bench/k1b-2026-12-11-run2.json"] --> PD
  B3["bench/positions-2026-12-11.jsonl"] --> PD
  B4["bench/sample-frame.json"] --> PD
  B5["bench/app-sim/"] --> PD
  PD --> J["lib/proof-data.json"]
  J --> P["app/proof/page.tsx"]
  J --> I["app/integrations/coingecko/page.tsx"]
  RE["receipts/"] --> PR["lib/proof-receipts.ts"] --> P
  CT["app/api/counter/route.ts"] --> SCN["app/_components/ScanCounter.tsx"] --> P
```

Every benchmark table and chart on `/proof` and `/integrations/coingecko` is read from `lib/proof-data.json`, generated from the
committed bench files (`test/proof.test.ts` fails if it drifts); the sentences around them quote the day-0 probe numbers
from `docs/KILL-TEST.md` and the bench files they name. A transaction is listed on `/proof` only if its signature is in `receipts/`; the scan
counter is read live and says so when it cannot be read (`lib/scan-cache.ts`; wallets in `lib/team-wallets.ts` are not counted).

## 4. How the accuracy was measured

`scripts/seed.ts` draws the wallets from CoinGecko data → `scripts/bench.ts --probe` tests each DEX class against same-size
Jupiter quotes → `--freeze` writes `lib/frozen-config.json` and its hash to `bench/PREDICTION.md` → `--k2` runs the frozen model on
held-out wallets and writes `bench/summary.json` and every row. `scripts/config-hash.ts` recomputes the hash; `--k2` and
`--reproduce` refuse to run if it differs.

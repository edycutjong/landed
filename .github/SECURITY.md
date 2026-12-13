# Security Policy

## Supported Versions

| Version | Supported |
|---|---|
| latest `main` / newest release | yes |
| older tags | no |

## Reporting a Vulnerability

Please report privately: use GitHub's **Report a vulnerability** (Security tab → Advisories) or email
edy.cu@live.com. Do not open a public issue. We aim to acknowledge reports within 72 hours.

## What the app does and does not hold

- **No private keys, ever.** Sell and Reclaim build an unsigned transaction on the server; your wallet signs it in the
  browser. The server never sees a key.
- **Sign stays off until the exact bytes pass simulation.** `/api/send` refuses a transaction this app did not build
  (build ticket), one not signed by the wallet it was built for, and unchanged bytes with no passing simulation ticket.
  If the wallet edited the transaction while signing, only allowed additions pass, and the signed bytes are simulated
  again and refused if they fail simulation or a safety check (`app/api/send/route.ts`).
- **Keys stay server-side.** The CoinGecko key, RPC token and ticket secret are server env vars; CI greps tracked files (except the lockfile, the readiness script and `.github`)
  for key-like strings and gitleaks scans every pushed commit, and the full history weekly.
- **No raw addresses or IPs stored.** Cache and rate-limit keys are salted hashes.

## Known advisories (dependencies)

`npm audit` reports high/moderate advisories in transitive dependencies of `@solana/web3.js` and `@solana/spl-token`
(`bigint-buffer`, `jayson`, `stream-json`, `uuid`). There is no non-breaking upgrade at the time of writing. The CI
dependency stage fails on any **critical** advisory and reports the rest; Dependabot alerts are on.

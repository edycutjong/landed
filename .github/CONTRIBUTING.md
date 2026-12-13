# Contributing to Landed

Thanks for looking. Landed shows what a Solana wallet would really land if sold, next to the figure CoinGecko prices it
at. Issues and pull requests are welcome.

## Getting Started

```bash
git clone https://github.com/edycutjong/landed.git && cd landed
npm ci
cp .env.example .env.local   # tests and E2E need no keys; a live scan needs COINGECKO_API_KEY + a Solana RPC
npm run dev                  # http://localhost:3101
```

## Before You Open a PR

```bash
npm run lint && npm run typecheck && npm test      # eslint, tsc, vitest (unit + fast-check properties)
npm run build && npm run e2e                       # Playwright on recorded mainnet fixtures, no keys
```

- CI runs the same six stages on every PR (`.github/workflows/ci.yml`); keep it green.
- New commits should follow the Angular convention (`feat:`, `fix:`, `perf:`, `docs:`, `test:`, `ci:`, `chore:`):
  `release.yml` derives the next semantic version from them.
- Never commit a key or a keyfile. `lib/keyfile.ts` refuses a keyfile inside the repo and gitleaks scans every commit.
- Any number you add to the README or a page must come from a committed file in `bench/` or `receipts/`.
- Changes to the Sell or Reclaim transaction path need a test that pins the simulation gate (`test/`).

## Reporting Bugs / Requesting Features

Use the issue templates. For a wrong figure, include the wallet address (public), the time of the scan, and what you
expected; for a security issue, follow [SECURITY.md](SECURITY.md) instead of opening an issue.

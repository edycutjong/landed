import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildPositions } from "../lib/normalize";
import type { DecodedFee } from "../lib/pool-fee";
import type { BalanceRow, Resource } from "../lib/cg";
import type { Pool, Position } from "../lib/types";
import { USDC_MINT, WSOL_MINT } from "../lib/mints";

const FIX = join(__dirname, "..", "fixtures");
export const readFixture = <T = any>(rel: string): T => JSON.parse(readFileSync(join(FIX, rel), "utf8"));

export const RECORDED_WALLETS = ["5gCiy3", "Evi9u3"] as const;

/** Positions for a recorded wallet, built exactly as the scan route will: recorded CoinGecko JSON + recorded fee state. */
export function recordedWallet(prefix: (typeof RECORDED_WALLETS)[number]) {
  const bal = readFixture(`cg/balances-${prefix}.json`);
  const rows: BalanceRow[] = bal.pages.flatMap((p: any) => p.data.attributes.balances);
  const tokens = readFixture<{ data: Resource[]; included: Resource[] }>("cg/tokens-multi.json");
  const pools = readFixture<{ data: Resource[] }>("cg/pools-multi.json");
  const acc = readFixture("fees/accounts.json");
  const fees = new Map<string, DecodedFee>(Object.entries(acc.decoded));
  const owners = new Map<string, string>(Object.entries(acc.owners));
  const fetchedAt = Math.floor(Date.parse(bal.fetchedAt) / 1000);
  return { wallet: bal.wallet as string, rows, fetchedAt, ...buildPositions({ balances: rows, tokens, pools, fees, owners }) };
}

let n = 0;
export function pool(over: Partial<Pool> = {}): Pool {
  n++;
  return {
    address: `Pool${n}`,
    dex: "raydium",
    dexClass: "cpmm",
    name: "TKN / SOL",
    baseMint: "TKN",
    quoteMint: WSOL_MINT,
    baseReserve: 1_000_000,
    quoteReserve: 100,
    spotQuotePerBase: 0.0001,
    spotBasePerQuote: 10_000,
    basePriceUsd: 0.01,
    quotePriceUsd: 100,
    reserveUsd: 20_000,
    feePct: 0.25,
    feeSource: "onchain",
    lastTradeAt: null,
    launchpad: null,
    ...over,
  };
}

export function position(over: Partial<Position> = {}): Position {
  const balance = over.balance ?? 10_000;
  const priceUsd = over.priceUsd === undefined ? 0.01 : over.priceUsd;
  return {
    mint: "TKN",
    symbol: "TKN",
    name: "Token",
    decimals: 6,
    tokenType: "non_native",
    balanceRaw: String(Math.round(balance * 1e6)),
    balance,
    priceUsd,
    claimUsd: priceUsd === null ? null : balance * priceUsd,
    cgCoinId: null,
    lastTradeAt: null,
    rank: 0,
    pools: [pool({ baseMint: over.mint ?? "TKN" })],
    ...over,
  };
}

export const usdcPool = (over: Partial<Pool> = {}) =>
  pool({ quoteMint: USDC_MINT, quoteReserve: 10_000, spotQuotePerBase: 0.01, spotBasePerQuote: 100, quotePriceUsd: 1, ...over });

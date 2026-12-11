// Exit assets are identified by mint, never by ticker or image (invariant I6).
export const NATIVE_SOL = "11111111111111111111111111111111"; // how CoinGecko's balances endpoint reports native SOL (token_type "native")
export const WSOL_MINT = "So11111111111111111111111111111111111111112";
export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"; // Circle USDC
export const USDT_MINT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB"; // Tether USDT

export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

/** The four exit assets: never sold, counted at CoinGecko's price in both claim and lands (haircut 0). */
export const EXIT_MINTS: ReadonlySet<string> = new Set([NATIVE_SOL, WSOL_MINT, USDC_MINT, USDT_MINT]);

export const isExitAsset = (mint: string): boolean => EXIT_MINTS.has(mint);

/** A pool is eligible only if its other side is SOL/wSOL, USDC or USDT. */
export const isExitQuote = (mint: string): boolean => mint === WSOL_MINT || mint === USDC_MINT || mint === USDT_MINT;

/** Output asset of a sale into a pool whose other side is `mint` (output-asset contract): SOL/wSOL pools pay native SOL. */
export function outputAssetFor(otherSideMint: string): { mint: string; label: "SOL" | "USDC" | "USDT"; decimals: number } | null {
  if (otherSideMint === WSOL_MINT || otherSideMint === NATIVE_SOL) return { mint: WSOL_MINT, label: "SOL", decimals: 9 };
  if (otherSideMint === USDC_MINT) return { mint: USDC_MINT, label: "USDC", decimals: 6 };
  if (otherSideMint === USDT_MINT) return { mint: USDT_MINT, label: "USDT", decimals: 6 };
  return null;
}

/** Base network fee of a one-signature transaction. */
export const BASE_FEE_LAMPORTS = 5000;
export const LAMPORTS_PER_SOL = 1_000_000_000;

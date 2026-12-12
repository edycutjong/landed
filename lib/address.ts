import { PublicKey } from "@solana/web3.js";

/** A Solana address: base58, 32–44 characters, decodes to 32 bytes (ui.md AddressInput). Returns the canonical form. */
export function parseAddress(s: string | null | undefined): string | null {
  const t = (s ?? "").trim();
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(t)) return null;
  try {
    return new PublicKey(t).toBase58();
  } catch {
    return null;
  }
}

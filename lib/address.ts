import { base58Decode, base58Encode } from "./base58";

/** A Solana address: base58, 32–44 characters, decodes to exactly 32 bytes (ui.md AddressInput). Returns the canonical
 * form. Dependency-free so the paste page does not ship @solana/web3.js to the browser. */
export function parseAddress(s: string | null | undefined): string | null {
  const t = (s ?? "").trim();
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(t)) return null;
  try {
    const b = base58Decode(t);
    return b.length === 32 && base58Encode(b) === t ? t : null;
  } catch {
    return null;
  }
}

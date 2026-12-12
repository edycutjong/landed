// The "Try a wallet" buttons: real wallets from seed/demo-wallets.json (written by scripts/seed.ts / scripts/pick-sampled.ts,
// never hand-edited). Clicking one runs the same live scan as pasting. A wallet that does not exist yet has no button.
import demo from "../seed/demo-wallets.json";

export interface TryWallet {
  address: string;
  label: string;
  note: string;
}

type DemoFile = { unselected?: { address: string } | null; sampled?: { address: string } | null; landedDemo?: { address: string } | null; buildWallet?: { address: string } | null };

export function tryWallets(): TryWallet[] {
  const d = demo as DemoFile;
  const out: TryWallet[] = [];
  if (d.sampled?.address)
    out.push({ address: d.sampled.address, label: "A long-tail wallet", note: "picked from CoinGecko data for its shape: many thin and stuck tokens" });
  if (!d.sampled?.address && d.buildWallet?.address)
    out.push({ address: d.buildWallet.address, label: "A wallet from our first tests", note: "picked by us while building, not at random: it holds long-tail tokens" });
  if (d.unselected?.address)
    out.push({ address: d.unselected.address, label: "A wallet nobody picked", note: "the first trader a fixed CoinGecko query returned; shown whatever it says" });
  if (d.landedDemo?.address) out.push({ address: d.landedDemo.address, label: "Our test wallet", note: "after its real sells (see receipts)" });
  return out;
}

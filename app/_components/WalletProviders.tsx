"use client";
// Wallet Standard wallets (Phantom, Solflare, Backpack, …) are discovered by the adapter itself; on Android the Mobile
// Wallet Adapter is added automatically. No RPC endpoint in the browser: the app's server routes hold the RPC key.
import { WalletProvider } from "@solana/wallet-adapter-react";
import type { ReactNode } from "react";

export function WalletProviders({ children }: { children: ReactNode }) {
  return (
    <WalletProvider wallets={[]} autoConnect localStorageKey="landed:wallet">
      {children}
    </WalletProvider>
  );
}

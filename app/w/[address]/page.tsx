import { Suspense } from "react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Masthead } from "../../_components/Masthead";
import { parseAddress } from "@/lib/address";
import { short } from "@/lib/format";
import { openGraph } from "@/lib/site-meta";
import { SlipApp } from "./SlipApp";
import { ActionsProvider } from "./Actions";
import { WalletProviders } from "../../_components/WalletProviders";

export async function generateMetadata({ params }: PageProps<"/w/[address]">): Promise<Metadata> {
  const { address } = await params;
  const title = `What would land · ${short(address)} · Landed`;
  const description = "What this wallet's tokens would really land if sold: CoinGecko's price struck through, the pool's answer stamped.";
  return { title, description, openGraph: openGraph(`/w/${address}`, title, description) };
}

async function Slip({ params }: { params: PageProps<"/w/[address]">["params"] }) {
  const { address } = await params;
  const a = parseAddress(decodeURIComponent(address));
  if (!a) notFound();
  return (
    <WalletProviders>
      <ActionsProvider address={a}>
        <SlipApp address={a} />
      </ActionsProvider>
    </WalletProviders>
  );
}

export default function Page({ params }: PageProps<"/w/[address]">) {
  return (
    <main className="frame">
      <Masthead />
      <noscript>
        <p className="noscript">
          <strong>This slip needs JavaScript.</strong> Your browser asks CoinGecko and Jupiter for live prices, pools and quotes, then the
          figure is stamped. The method and every measured number are on <a href="/proof">Proof</a>, which reads without it.
        </p>
      </noscript>
      <Suspense fallback={<p className="counting">opening the slip…</p>}>
        <Slip params={params} />
      </Suspense>
    </main>
  );
}

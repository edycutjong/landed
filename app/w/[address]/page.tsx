import { Suspense } from "react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Masthead } from "../../_components/Masthead";
import { parseAddress } from "@/lib/address";
import { short } from "@/lib/format";
import { SlipApp } from "./SlipApp";
import { ActionsProvider } from "./Actions";
import { WalletProviders } from "../../_components/WalletProviders";

export async function generateMetadata({ params }: PageProps<"/w/[address]">): Promise<Metadata> {
  const { address } = await params;
  return { title: `What would land · ${short(address)} · Landed` };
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
      <Suspense fallback={<p className="counting">opening the slip…</p>}>
        <Slip params={params} />
      </Suspense>
    </main>
  );
}

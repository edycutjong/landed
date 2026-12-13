// Shared page metadata. Next replaces a parent's whole `openGraph` object when a page sets its own, so every page that
// needs its own og:url builds the full object here (one image, one site name).
// Canonical domain since 2026-12-13; https://landed-slip.vercel.app keeps serving the same deployment (no redirect).
export const SITE = "https://landed.edycu.dev";

// The share card shows a real slip read off this app (bench/slip-figures-20261212T043138Z.json); ?v= busts unfurl caches when it changes.
export const OG_IMAGE = {
  url: "/og-image.png?v=20261212c",
  width: 1200,
  height: 630,
  alt: "Landed appraisal slip for a real wallet: CoinGecko prices it at $3,005.84, struck; stamped beneath, about $2,773.41 would land; −$232.43 never reaches you.",
};

/** ≤ 125 characters (mobile cards clip earlier); the figures are the share card's, from bench/slip-figures-20261212T043138Z.json. */
export const OG_DESCRIPTION = "One real wallet: CoinGecko prices it at $3,005.84; about $2,773.41 would land. Paste yours to see what a sale really pays.";

export const AUTHOR = { name: "edycutjong", url: "https://github.com/edycutjong" };

export function openGraph(path: string, title: string, description: string = OG_DESCRIPTION) {
  return { type: "website" as const, siteName: "Landed", url: path, title, description, images: [OG_IMAGE] };
}

import type { Metadata, Viewport } from "next";
import { Anonymous_Pro, Coustard, IBM_Plex_Sans_Condensed } from "next/font/google";
import "./globals.css";
import { AUTHOR, OG_DESCRIPTION, OG_IMAGE, SITE, openGraph } from "@/lib/site-meta";

const display = Coustard({ variable: "--font-coustard", weight: ["400", "900"], subsets: ["latin"], display: "swap" });
const body = IBM_Plex_Sans_Condensed({ variable: "--font-plex", weight: ["400", "500", "600", "700"], subsets: ["latin"], display: "swap" });
const data = Anonymous_Pro({ variable: "--font-anon", weight: ["400", "700"], subsets: ["latin"], display: "swap" });

const DESCRIPTION =
  "Paste a Solana wallet. CoinGecko's price times your balance is struck through; stamped beneath it is what selling into the token's own pool would actually land.";

export const metadata: Metadata = {
  metadataBase: new URL(SITE),
  title: "Landed — what a sale would actually land",
  description: DESCRIPTION,
  applicationName: "Landed",
  authors: [AUTHOR],
  creator: AUTHOR.name,
  openGraph: openGraph("/", "Landed — what a sale would actually land"),
  twitter: {
    card: "summary_large_image",
    title: "Landed — what a sale would actually land",
    description: OG_DESCRIPTION,
    images: [OG_IMAGE],
  },
};

export const viewport: Viewport = { themeColor: "#F2EAD6", colorScheme: "light" };

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${display.variable} ${body.variable} ${data.variable}`}>
      <body>
        {/* Defined before the content: a stamp that references #ink before the filter exists in the DOM can
            paint blank after a re-layout (seen in full-page captures). */}
        <InkFilters />
        {children}
      </body>
    </html>
  );
}

/** SVG filters for the rubber stamp: uneven ink at the edges and speckled gaps where the rubber did not touch. */
function InkFilters() {
  return (
    <svg width="0" height="0" aria-hidden="true" focusable="false" style={{ position: "absolute" }}>
      <defs>
        <filter id="ink" x="-10%" y="-20%" width="120%" height="140%">
          <feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" seed="7" result="grain" />
          <feDisplacementMap in="SourceGraphic" in2="grain" scale="1.3" xChannelSelector="R" yChannelSelector="G" result="rough" />
          <feTurbulence type="fractalNoise" baseFrequency="0.035 0.09" numOctaves="3" seed="3" result="blot" />
          <feColorMatrix in="blot" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 -3.2 2.55" result="holes" />
          <feComposite in="rough" in2="holes" operator="in" />
        </filter>
      </defs>
    </svg>
  );
}

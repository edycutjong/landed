import Link from "next/link";

export function Masthead() {
  return (
    <header className="masthead">
      <Link href="/" className="brand">
        Landed
      </Link>
      <nav aria-label="Site">
        <Link href="/#try">Try a wallet</Link>
        <Link href="/proof">Proof</Link>
        <Link href="/judge">Judge tour</Link>
        <Link href="/integrations/coingecko">CoinGecko</Link>
        <a href="/landing">About</a>
        <a href="/deck">Deck</a>
        <a href="https://github.com/edycutjong/landed" target="_blank" rel="noopener">
          Source
        </a>
      </nav>
    </header>
  );
}

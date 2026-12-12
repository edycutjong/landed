import Link from "next/link";
import { Attribution } from "./_components/Attribution";
import { Masthead } from "./_components/Masthead";
import { PasteForm } from "./_components/PasteForm";
import { tryWallets } from "@/lib/demo-wallets";
import { short } from "@/lib/format";

export default function Home() {
  const tries = tryWallets();
  return (
    <main className="frame">
      <Masthead />
      <section className="home">
        <div>
          <h1>
            Not <span className="strike-word">the price</span>.<br />
            <span className="stamp-word">What would land.</span>
          </h1>
          <p className="lede">A price times your balance is not what a sale pays. This shows what you would get.</p>
          <PasteForm />
          <p className="hint">
            No Solana wallet? You don&rsquo;t need one to look: paste any public address, or try one below. Selling asks for your own wallet app
            (Phantom, Solflare or Backpack).
          </p>
          <noscript>
            <p className="noscript">Scanning needs JavaScript: live prices, pools and quotes are fetched by your browser. The method and numbers are on <a href="/proof">Proof</a>.</p>
          </noscript>
          <div className="tries" id="try">
            <h2>Try a wallet</h2>
            <ul className="try-list">
              {tries.map((t) => (
                <li key={t.address}>
                  <Link className="try" href={`/w/${t.address}`} prefetch={false}>
                    <span>
                      <strong>
                        {t.label} <span className="data muted">{short(t.address, 5)}</span>
                      </strong>
                      <small>{t.note}</small>
                    </span>
                    <span className="arrow" aria-hidden="true">
                      →
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
          <p className="note">
            Read-only. Nothing is signed and no wallet is connected to scan. Live prices and pools from CoinGecko; every figure on the slip
            says where it came from and when.
          </p>
        </div>
        <BlankSlip />
      </section>
      <footer className="footer">
        <Attribution />
      </footer>
    </main>
  );
}

/** The slip as a blank form: what you will get back, with no figure on it until a real scan fills it. */
function BlankSlip() {
  return (
    <div className="slip specimen" aria-hidden="true">
      <div className="slip-main">
        <div className="slip-head">
          <p className="slip-title">Appraisal slip</p>
          <span className="data muted" style={{ fontSize: 14 }}>
            wallet ____________
          </span>
        </div>
        <span className="slip-label">CoinGecko prices it at</span>
        <p className="claim struck" style={{ minWidth: "8ch" }}>
          $ ________
        </p>
        <p className="claim-note">price × balance: right for a small trade</p>
        <span className="slip-label">About this would land</span>
        <div className="stamp-zone">
          <div className="blank-stamp">
            <span>stamped here</span>
          </div>
        </div>
        <p className="claim-note">selling into each token&rsquo;s own pool, fee included</p>
      </div>
      <div className="stub">
        <span className="stub-title">Receipt</span>
        <span>after a sale</span>
      </div>
    </div>
  );
}

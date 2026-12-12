import Link from "next/link";
import { Attribution } from "./_components/Attribution";
import { Masthead } from "./_components/Masthead";
import { PasteForm } from "./_components/PasteForm";
import { tryWallets } from "@/lib/demo-wallets";
import { short } from "@/lib/format";
import saved from "@/bench/slip-figures-20261212T043138Z.json";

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
          <SavedSlip where="inline" />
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
        <SavedSlip where="side" />
      </section>
      <footer className="footer">
        <Attribution />
      </footer>
    </main>
  );
}

/** A real slip, saved: the share card's figures, read off the deployed app (bench/slip-figures-20261212T043138Z.json). */
function SavedSlip({ where }: { where: "inline" | "side" }) {
  const priced = saved.pricedLine.match(/priced (\S+ \S+ UTC)/)?.[1] ?? "";
  const loss = saved.lossLine.split(" ")[0];
  const cents = saved.stampFig.match(/\.\d\d$/)?.[0] ?? "";
  return (
    <figure className={`saved-slip saved-${where}`}>
      <div className="slip specimen">
        <div className="slip-main">
          <div className="slip-head">
            <p className="slip-title">Appraisal slip</p>
            <span className="data muted" style={{ fontSize: 14 }}>
              {short(saved.wallet, 5)} · {priced}
            </span>
          </div>
          <span className="slip-label">CoinGecko prices its tokens at</span>
          <p className="claim struck">{saved.claim}</p>
          <span className="slip-label">About this would land <span className="label-src">· our model</span></span>
          <div className="stamp-zone">
            <div className="stamp slam" aria-label={`About ${saved.stampFig} would land`}>
              <span className="stamp-cap">{saved.stampCap}</span>
              <span className="stamp-fig">
                {saved.stampFig.replace(/\.\d\d$/, "")}
                <span className="cents">{cents}</span>
              </span>
            </div>
          </div>
          <p className="loss">
            <span className="num">{loss}</span> <span className="nb">never reaches you</span>
          </p>
        </div>
        <div className="stub">
          <span className="stub-title">Receipt</span>
          <SavedStubItem k="CoinGecko" v={saved.claim} struck />
          <SavedStubItem k="lands" v={saved.stampFig} />
          <SavedStubItem k="priced" v={`${priced.slice(11, 16)} UTC`} />
          <SavedStubItem k="saved" v={priced.slice(0, 10)} />
        </div>
      </div>
      <figcaption>
        A real slip, saved: our first-test wallet&rsquo;s long-tail tokens (SOL, USDC and USDT not included), priced {priced}. <Link href={`/w/${saved.wallet}`} prefetch={false}>Run it live</Link> (the numbers will have moved) or paste yours.
      </figcaption>
    </figure>
  );
}

/** The same stub rows the live slip prints (SlipApp StubItem), filled from the saved figures. */
function SavedStubItem({ k, v, struck }: { k: string; v: string; struck?: boolean }) {
  return (
    <span className="stub-item">
      <span>{k}</span>
      <span className={`num${struck ? " stub-struck" : ""}`}>{v}</span>
    </span>
  );
}

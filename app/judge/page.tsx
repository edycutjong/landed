// /judge — a guided tour for exactly one reader: a judge with three minutes, no wallet and no key.
// Every number is read from a committed file at build time (lib/proof-data.json ← scripts/proof-data.ts ← bench/,
// receipts/*.receipt.json, bench/time-to-slip-*.json), so this page cannot drift from the evidence it links.
import type { Metadata } from "next";
import Link from "next/link";
import { openGraph } from "@/lib/site-meta";
import { Attribution } from "../_components/Attribution";
import { Masthead } from "../_components/Masthead";
import data from "@/lib/proof-data.json";
import saved from "@/bench/slip-figures-20261212T043138Z.json";
import tts from "@/bench/time-to-slip-20261212T153209Z.json";
import demo from "@/seed/demo-wallets.json";
import { explorerUrl, loadReceipts, receiptsDir } from "@/lib/proof-receipts";
import { pct, short, signedPct, usd, utc } from "@/lib/format";

const CLAIM = "CoinGecko prices your wallet at one number. Selling it lands less. Landed shows the gap before you sign.";

export const metadata: Metadata = {
  title: "Judge tour · Landed",
  description: "Three minutes, no wallet, no key: what to click in Landed, the measured numbers with links to the committed evidence, what was cut and why.",
  openGraph: openGraph("/judge", "Judge tour · Landed", "Three minutes, no wallet, no key: what to click, the measured numbers and their evidence, what was cut and why."),
};

const REPO = "https://github.com/edycutjong/landed";
const blob = (p: string) => `${REPO}/blob/main/${p}`;
const tree = (p: string) => `${REPO}/tree/main/${p}`;

export default function JudgePage() {
  const K2 = data.k2;
  const naive = K2.baseline.overall.naive;
  const worst = K2.overPrediction.worst;
  const calls = data.calls;
  const receipts = loadReceipts(receiptsDir());
  const k3 = receipts.find((r) => r.kind === "sell" && r.file.startsWith("k3-"));
  const appSells = receipts.filter((r) => r.kind === "sell" && !r.file.startsWith("k3-"));
  const reclaims = receipts.filter((r) => r.kind === "reclaim");
  const wallet = demo.buildWallet.address;
  const sec = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

  return (
    <main className="frame">
      <Masthead />
      <article className="pf jg">
        <header className="pf-head">
          <p className="pf-eyebrow">Judge tour · 3 minutes · no wallet, no key</p>
          <h1>
            Read the slip, then <span className="stamp-word">check our work.</span>
          </h1>
          <p className="pf-lede jg-claim">{CLAIM}</p>
          <p className="pf-p jg-plain">
            In plain words: a token&rsquo;s listed price assumes you could sell any amount at that price. A small, thin market cannot pay
            that for your whole balance, so the real sale returns less. Landed shows how much less, before you sell. A <em>wallet address</em>{" "}
            is the public account number of a Solana wallet; anyone can look one up, and looking moves no money.
          </p>
          <p className="pf-note">
            Nothing on this tour signs anything or asks for a wallet. Step 2 runs one live scan (a median of {calls.perScanMedian} CoinGecko calls) and step 4 one mainnet simulation;
            every other step reads committed files (Proof also shows a live scan counter).
          </p>
          <p className="pf-note">
            Prefer to watch first? <a href="https://youtu.be/ls3pDLPEx58">The demo video (2:05)</a> walks the same path on the live app.
          </p>
        </header>

        <section className="pf-sec" aria-labelledby="path">
          <h2 id="path">What to click, in order</h2>
          <ol className="jg-steps">
            <li>
              <span className="jg-t">0:00</span>
              <div>
                <strong>
                  <Link href="/">Open the home page</Link>
                </strong>{" "}
                and read the saved slip: a real wallet&rsquo;s long-tail tokens, CoinGecko&rsquo;s figure <span className="data">{saved.claim}</span> struck, about{" "}
                <span className="data">{saved.stampFig}</span> stamped as what a sale would land.
              </div>
            </li>
            <li>
              <span className="jg-t">0:20</span>
              <div>
                <strong>
                  <Link href={`/w/${wallet}`} prefetch={false}>
                    Run that wallet live
                  </Link>
                </strong>{" "}
                (a public wallet we picked while building because it holds long-tail tokens: <span className="data jg-addr">{wallet}</span>). You will see the same kind of slip, priced
                now. A cold scan took a median <span className="data">{sec(tts.cold.p50)}</span> in
                our last timed run (p90 <span className="data">{sec(tts.cold.p90)}</span>,{" "}
                <a href={blob("bench/time-to-slip-20261212T153209Z.json")}>bench file</a>). The numbers will have moved since the saved slip; that is the point.
              </div>
            </li>
            <li>
              <span className="jg-t">0:50</span>
              <div>
                <strong>Drag the slider &ldquo;Sell how much of each token&rdquo;.</strong> You will see the stamped figure change: selling less loses less.
                No new data is fetched. Under <em>Biggest bites</em>, each token shows the real price quote from Jupiter (Solana&rsquo;s main trade router) it was
                checked against.
              </div>
            </li>
            <li>
              <span className="jg-t">1:20</span>
              <div>
                <strong>Click &ldquo;Preview this sale (simulate, nothing signed)&rdquo;</strong> under any sellable token (watch-only visitors see it). You will see the amount you would
                receive: the app builds the real sale and asks the Solana network to try it without sending it. Nothing is sent; only the wallet&rsquo;s
                owner could sign it.
              </div>
            </li>
            <li>
              <span className="jg-t">1:50</span>
              <div>
                <strong>
                  <Link href="/proof">Open Proof</Link>
                </strong>
                : the accuracy test, every miss, the worst over-promise and every real transaction, generated from committed files.
              </div>
            </li>
            <li>
              <span className="jg-t">2:30</span>
              <div>
                <strong>
                  <Link href="/integrations/coingecko">Open the CoinGecko page</Link>
                </strong>{" "}
                (the four endpoints and what each gives the model), then the{" "}
                <a href="/architecture.html">architecture diagram</a> (every file, route and function in it is checked by a test).
              </div>
            </li>
          </ol>
        </section>

        <section className="pf-sec" aria-labelledby="numbers">
          <h2 id="numbers">The numbers, and where each one lives</h2>
          <dl className="pf-facts jg-facts">
            <div>
              <dt>Within 10% of a live route quote</dt>
              <dd className="data">
                {K2.agree} of {K2.n} ({pct(K2.share)})
              </dd>
              <dd className="pf-fact-note">
                Held-out wallets, model settings frozen and hashed before the run. Counting the {K2.noRoute} no-route positions as misses:{" "}
                {K2.unconditional.agree} of {K2.unconditional.n} ({pct(K2.unconditional.share)}).{" "}
                <a href={blob("bench/summary.json")}>bench/summary.json</a> · <a href={blob("bench/PREDICTION.md")}>PREDICTION.md</a>
              </dd>
            </div>
            <div>
              <dt>The naive estimate did better</dt>
              <dd className="data">
                {naive.agree} of {naive.n} ({pct(naive.share)})
              </dd>
              <dd className="pf-fact-note">
                CoinGecko price × balance minus the pool fee, no depth. We publish it beside ours: the depth model is not a better single number. What it adds is
                the figure at the size you pick and the live check. <Link href="/proof">Proof</Link>
              </dd>
            </div>
            <div>
              <dt>Worst over-promise (one token)</dt>
              <dd className="data">
                {worst.symbol} {signedPct(worst.e, 0)}
              </dd>
              <dd className="pf-fact-note">
                We said {usd(worst.modelUsd)}; the real quote paid {usd(worst.routeUsd)}. {K2.overPrediction.above10} of {K2.n} were more than 10% too optimistic; 95% were at most {signedPct(K2.invariant.p95)} over (the pre-set limit was 25%).{" "}
                <a href={blob("bench/positions-2026-12-11.jsonl")}>every row</a>
              </dd>
            </div>
            <div>
              <dt>At 25% of the balance</dt>
              <dd className="data">
                {K2.size25.agree} of {K2.size25.n} ({pct(K2.size25.share)})
              </dd>
              <dd className="pf-fact-note">Reported, not gated. <a href={blob("bench/summary.json")}>bench/summary.json</a></dd>
            </div>
            <div>
              <dt>CoinGecko calls per scan</dt>
              <dd className="data">median {calls.perScanMedian}</dd>
              <dd className="pf-fact-note">
                max {calls.perScanMax}, over {calls.scans} benched scans; one scan answers every slider size.{" "}
                <a href={blob("docs/CG-FRICTION.md")}>what was hard</a>
              </dd>
            </div>
            <div>
              <dt>Reproduce it yourself</dt>
              <dd className="data">npm run bench:reproduce</dd>
              <dd className="pf-fact-note">
                The real path: 20 held-out positions against live CoinGecko + Jupiter (needs your own CoinGecko key). CI instead replays recorded mainnet
                responses, labelled as such: <a href={`${REPO}/actions/workflows/ci.yml`}>CI runs</a>.
              </dd>
            </div>
          </dl>
        </section>

        <section className="pf-sec" aria-labelledby="receipt">
          <h2 id="receipt">The real sale: the K3 receipt</h2>
          {k3 ? (
            <div className="jg-receipt">
              <p className="pf-p">
                Before sending, the frozen model&rsquo;s prediction was committed (<a href={blob("receipts/K3-PLAN.md")}>K3-PLAN.md</a>, then{" "}
                <a href={tree("receipts")}>the plan file</a>). Then the wallet owner signed one small sale of PEPE into {k3.outLabel} with the project&rsquo;s{" "}
                <strong>CLI</strong> (<code>scripts/sell-cli.ts</code>), not through the app&rsquo;s Sell button.
              </p>
              <dl className="jg-rcpt">
                <div>
                  <dt>predicted</dt>
                  <dd className="data">{k3.predictedOut && k3.outLabel === "USDC" ? (Number(k3.predictedOut) / 1e6).toFixed(6) : (k3.predictedOut ?? "—")} {k3.outLabel}</dd>
                </div>
                <div>
                  <dt>landed</dt>
                  <dd className="data">
                    {k3.landedUi?.toFixed(6)} {k3.outLabel}
                  </dd>
                </div>
                <div>
                  <dt>difference</dt>
                  <dd className="data">Δ {k3.deltaPct ?? "—"}% (bar 2%)</dd>
                </div>
                <div>
                  <dt>landed at</dt>
                  <dd className="data">{utc(k3.time)}</dd>
                </div>
              </dl>
              <p className="pf-note">
                <a href={explorerUrl(k3.signature)}>{short(k3.signature, 8)} on Solscan</a> · <a href={blob(`receipts/${encodeURIComponent(k3.file)}`)}>receipt file</a>. One small
                sale is a check that the pipeline lands what it predicts, not a statistic.
              </p>
            </div>
          ) : (
            <p className="pf-p">No receipt file is committed.</p>
          )}
        </section>

        <section className="pf-sec" aria-labelledby="cut">
          <h2 id="cut">What is cut, and why</h2>
          <ul className="jg-cut">
            <li>
              <strong>&ldquo;Why is it stuck&rdquo; lines.</strong> Remove-liquidity events and inbound transfers were found for 0% and 16.7% of 30 stand-in
              stuck tokens (small pools or no trade in 30 days) against a 70% bar, so the feature was cut rather than guessed. <a href={blob("docs/KILL-TEST.md")}>KILL-TEST.md</a> (K5)
            </li>
            <li>
              <strong>Meteora DLMM, bonding curves and unknown DEX types</strong> are left out of the stamp: they did not reach the pre-registered 15 routed
              positions per size in the per-class test. <Link href="/proof">Proof</Link>
            </li>
            <li>
              <strong>Signing in the app.</strong>{" "}
              {appSells.length || reclaims.length ? (
                <>
                  Signed through the app so far: {appSells.length} sale{appSells.length === 1 ? "" : "s"} and {reclaims.length} reclaim
                  {reclaims.length === 1 ? "" : "s"}, each listed with its explorer link on <Link href="/proof">Proof</Link>.
                </>
              ) : (
                <>
                  The app&rsquo;s Sell and Reclaim are built, simulated on mainnet and gated, but no transaction has been signed through the app&rsquo;s own
                  buttons yet; the only signed transaction is the CLI sale above. <Link href="/proof">Proof</Link> lists a transaction only once its receipt is
                  committed.
                </>
              )}
            </li>
            <li>
              <strong>Split routing.</strong> The model sells into one pool per token; Jupiter may split. The loose upper bound on what a split could add is on{" "}
              <Link href="/proof">Proof</Link>.
            </li>
          </ul>
        </section>

        <section className="pf-sec" aria-labelledby="links">
          <h2 id="links">Everything else</h2>
          <ul className="jg-links">
            <li>
              <a href={REPO}>Source on GitHub</a> (MIT) · <a href={blob("README.md")}>README</a> · <a href={`${REPO}/actions`}>CI/CD runs</a> ·{" "}
              <a href={`${REPO}/releases`}>releases</a>
            </li>
            <li>
              <a href="/architecture.html">Architecture diagram</a> · <a href={blob("ARCHITECTURE.md")}>ARCHITECTURE.md</a> ·{" "}
              <a href={blob("docs/MODEL.md")}>the exit model</a>
            </li>
            <li>
              <a href={tree("bench")}>bench/</a> (every measured row) · <a href={tree("receipts")}>receipts/</a> (every signed transaction)
            </li>
          </ul>
          <p className="pf-note">Run of record for the accuracy test: {utc(K2.ranAt)}, config hash <span className="data">{data.configHash.slice(0, 8)}…</span>.</p>
        </section>
      </article>
      <footer className="footer">
        <Attribution />
      </footer>
    </main>
  );
}

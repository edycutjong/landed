import type { Metadata } from "next";
import { openGraph } from "@/lib/site-meta";
import { Attribution } from "../_components/Attribution";
import { Masthead } from "../_components/Masthead";
import { ScanCounter } from "../_components/ScanCounter";
import data from "@/lib/proof-data.json";
import { COUNTER_SINCE } from "@/lib/proof-meta";
import { explorerUrl, loadReceipts, receiptsDir } from "@/lib/proof-receipts";
import { pct, short, signedPct, usd, utc } from "@/lib/format";

export const metadata: Metadata = {
  openGraph: openGraph("/proof", "Proof · Landed", "The accuracy test behind Landed's figure: 174 of 200 within 10%, every miss, every real transaction, from committed files."),
  title: "Proof · Landed",
  description: "The accuracy test, the per-DEX-class verdicts, the error spread and every real transaction behind Landed's figure. All of it is read from committed files.",
};

const D = data;
const K2 = D.k2;
const sizeNote = (s: { n: number; medianAbs: number | null; medianSigned: number | null }) =>
  s.n === 0 ? "none routed" : `${s.n} routed · median |error| ${pct(s.medianAbs)} · median signed ${signedPct(s.medianSigned)}`;

export default function ProofPage() {
  const receipts = loadReceipts(receiptsDir());
  const hist = K2.histogram;
  const histMax = Math.max(...hist.map((h) => h.n));
  const e100 = K2.errors.at100;
  const e25 = K2.errors.at25;
  const naive = K2.baseline.overall.naive;
  return (
    <main className="frame">
      <Masthead />
      <article className="pf">
        <header className="pf-head">
          <p className="pf-eyebrow">Proof</p>
          <h1>
            The number behind <span className="stamp-word">the number.</span>
          </h1>
          <p className="pf-lede">
            Landed prints an estimate and then checks it against a live route quote. This page is that check, in public: what we
            measured, how wrong we were, and where. Every table and chart here is generated from files committed in the repo
            (<code>scripts/proof-data.ts</code>); the sentences around them quote figures from the bench files they name. Some of it is not flattering. It stays.
          </p>
        </header>

        <section className="pf-sec" aria-labelledby="k2">
          <h2 id="k2">The accuracy test</h2>
          <div className="pf-stampline">
            <p className="pf-stamp">
              <span className="data">{K2.agree}</span> of <span className="data">{K2.n}</span>
            </p>
            <p className="pf-stamp-cap">
              Of {K2.n} positions, {K2.agree} came within 10% of a live Jupiter route quote ({pct(K2.share)}). All {K2.n} came
              from held-out wallets the model was never tuned on ({K2.walletsUsedFor200} of the {K2.holdoutWallets} held-out wallets supplied them). The model&rsquo;s
              settings were frozen and hashed before this run, so they could not be bent to fit it
              (<span className="data">{D.configHash.slice(0, 8)}…</span>, run {utc(K2.ranAt)}).
            </p>
          </div>
          <dl className="pf-facts">
            <div>
              <dt>Counting no-route as a miss</dt>
              <dd className="data">
                {K2.unconditional.agree} of {K2.unconditional.n} ({pct(K2.unconditional.share)})
              </dd>
              <dd className="pf-fact-note">
                {K2.noRoute} sampled positions had no Jupiter route at all. Those are never in the stamp; the headline counts only positions a
                route quote exists for.
              </dd>
            </div>
            <div>
              <dt>The same positions at 25% of the balance</dt>
              <dd className="data">
                {K2.size25.agree} of {K2.size25.n} ({pct(K2.size25.share)})
              </dd>
              <dd className="pf-fact-note">Reported, not part of the pass bar.</dd>
            </div>
            <div>
              <dt>How far it over-promised</dt>
              <dd className="data">P95 {signedPct(K2.invariant.p95)}</dd>
              <dd className="pf-fact-note">
                The bar was a P95 of at most +25% on Sellable and Thin rows: {K2.invariant.holds ? "it held" : "it did not hold"}. But the tail is real:{" "}
                {K2.overPrediction.above10} of {K2.n} positions were more than 10% above their route, and the worst,{" "}
                {K2.overPrediction.worst.symbol} ({K2.overPrediction.worst.bucket}), was {signedPct(K2.overPrediction.worst.e, 0)}: we said{" "}
                {usd(K2.overPrediction.worst.modelUsd)}, the route paid {usd(K2.overPrediction.worst.routeUsd)}.
              </dd>
            </div>
          </dl>
        </section>

        <section className="pf-sec" aria-labelledby="classes">
          <h2 id="classes">Per DEX class: which pools the model is allowed to price</h2>
          <p className="pf-p">
            Before any user figure, each class of pool (constant product, concentrated liquidity, bins, bonding curves, unknown) was tested
            against same-size route quotes on {D.k1b.probeWallets} probe wallets ({D.k1b.rows} rows, {D.k1b.routed} with a route). A class needs
            at least 15 routed positions at both sizes, median |error| ≤ 25% and median signed error ≤ +10%. Otherwise its dollars sit on a
            named line, never in the stamp. The bar was written first.
          </p>
          <div className="pf-tablewrap">
            <table className="pf-table">
              <caption className="visually-hidden">Per-class verdicts from the pre-registered test</caption>
              <thead>
                <tr>
                  <th scope="col">Class</th>
                  <th scope="col">Verdict</th>
                  <th scope="col">At 100% of the balance</th>
                  <th scope="col">At 25%</th>
                  <th scope="col">Why</th>
                </tr>
              </thead>
              <tbody>
                {D.k1b.classes.map((c) => (
                  <tr key={c.class}>
                    <th scope="row">{CLASS_NAMES[c.class] ?? c.class}</th>
                    <td className={c.verdict === "valid" ? "pf-ok" : "pf-no"}>{c.verdict === "valid" ? "valid: in the stamp" : "not tested enough: on a named line"}</td>
                    <td>{sizeNote(c.s100)}</td>
                    <td>{sizeNote(c.s25)}</td>
                    <td>{c.s100.reason === "bar met" ? "bar met" : c.s100.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="pf-note">
            Probe run {utc(D.k1b.ranAt)} on commit <span className="data">{D.k1b.commit}</span>. The first probe run is published too
            (<code>bench/k1b-2026-12-11.json</code>); one rule was added between the two, and the log says which and why.
          </p>
        </section>

        <section className="pf-sec" aria-labelledby="spread">
          <h2 id="spread">The error spread, all {K2.n} positions</h2>
          <p className="pf-p">
            Error = (our estimate − the route quote) ÷ the route quote, at 100% of the balance. Below zero means the route paid more than we
            said; above zero means we promised more than it paid.
          </p>
          <ol className="pf-hist" aria-label="Number of positions by error range">
            {hist.map((h) => (
              <li key={h.label} className={h.label === "within ±2%" ? "pf-bar pf-bar-mid" : "pf-bar"}>
                <span className="pf-bar-label">{h.label}</span>
                <span className="pf-bar-track" aria-hidden="true">
                  <span className="pf-bar-fill" style={{ width: `${Math.max(1.5, (h.n / histMax) * 100)}%` }} />
                </span>
                <span className="pf-bar-n data">{h.n}</span>
              </li>
            ))}
          </ol>
          <div className="pf-tablewrap">
            <table className="pf-table pf-table-tight">
              <caption className="visually-hidden">Signed error quantiles</caption>
              <thead>
                <tr>
                  <th scope="col">Size</th>
                  <th scope="col">n</th>
                  <th scope="col">P5</th>
                  <th scope="col">P25</th>
                  <th scope="col">Median</th>
                  <th scope="col">P75</th>
                  <th scope="col">P95</th>
                  <th scope="col">P90 of |error|</th>
                </tr>
              </thead>
              <tbody>
                {([["100%", e100], ["25%", e25]] as const).map(([label, e]) => (
                  <tr key={label}>
                    <th scope="row">{label}</th>
                    <td className="data">{e.n}</td>
                    <td className="data">{signedPct(e.p05)}</td>
                    <td className="data">{signedPct(e.p25)}</td>
                    <td className="data">{signedPct(e.medianSigned)}</td>
                    <td className="data">{signedPct(e.p75)}</td>
                    <td className="data">{signedPct(e.p95)}</td>
                    <td className="data">{pct(e.p90Abs)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="pf-note">
            The misses lean one way: {hist[0].n + hist[1].n + hist[2].n} positions came in more than 10% under the route (it paid more than we
            said) and {hist[6].n} more than 10% over. A split across pools is not the main cause: {K2.underPrediction.samePoolOneHop} of the{" "}
            {K2.underPrediction.below10} under-predictions went through the very pool the model used, in one hop. They are concentrated:{" "}
            {K2.underPrediction.topWalletN} of the {K2.underPrediction.below10} come from one held-out wallet, and the{" "}
            {K2.underPrediction.samePoolOneHop} same-pool misses are {K2.underPrediction.samePoolAllThin ? "all" : "mostly"} positions we
            flagged &ldquo;sells for less&rdquo; ({K2.underPrediction.samePoolPumpSwap} on PumpSwap), where anchoring to the pool&rsquo;s own
            price left the modelled depth at a median {Math.round((K2.underPrediction.samePoolAnchorMedian ?? 0) * 100)}% of the reserve
            CoinGecko reports. That is a candidate cause, not an isolated one, and changing the model would need a new frozen config and a
            new run. Splitting is bounded separately below.
          </p>
        </section>

        <section className="pf-sec" aria-labelledby="naive">
          <h2 id="naive">Does depth add anything? Against a model with no depth at all</h2>
          <p className="pf-p">
            The naive estimate is CoinGecko&rsquo;s price × balance minus the fee of the pool the model picked: nothing about how deep the pool is. If our model is worth its calls it
            should beat that. On the same {K2.n} positions, scored the same way:
          </p>
          <div className="pf-tablewrap">
            <table className="pf-table">
              <thead>
                <tr>
                  <th scope="col">Slice</th>
                  <th scope="col">n</th>
                  <th scope="col">Our model within 10%</th>
                  <th scope="col">Naive within 10%</th>
                </tr>
              </thead>
              <tbody>
                {(
                  [
                    ["All positions", K2.baseline.overall],
                    ["Where we predict a haircut above 5%", K2.baseline.haircutOver5],
                    ["Pools with no trade in 7 days", K2.baseline.stale],
                  ] as const
                ).map(([label, b]) => (
                  <tr key={label}>
                    <th scope="row">{label}</th>
                    <td className="data">{b.model.n}</td>
                    <td className="data">
                      {b.model.agree} ({pct(b.model.share)})
                    </td>
                    <td className="data">
                      {b.naive.agree} ({pct(b.naive.share)})
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="pf-callout">
            <strong>Honest reading.</strong> {naive.agree} of {K2.n} for the naive estimate is not lower than our {K2.agree}. In the slices
            above the depth model does not beat it at full size. What Landed adds is not a better single number for a tiny sale. It is the number for
            the size you actually pick, from one scan, plus the route check that takes a position off the stamp when the two disagree by more
            than 10%, and the named lines for what cannot be sold at all.
          </p>
        </section>

        <section className="pf-sec" aria-labelledby="band">
          <h2 id="band">The band</h2>
          <p className="pf-p">
            The slip prints a range around the stamped figure, derived from the probe run and then scored out of sample. A wallet&rsquo;s real
            route total fell inside the band on{" "}
            <span className="data">
              {K2.band.covered} of {K2.band.wallets}
            </span>{" "}
            held-out wallets ({pct(K2.band.share, 0)}). That is exactly the 80% bar for printing the words &ldquo;likely between&rdquo;, so the
            fraction is printed beside it rather than the words alone.
          </p>
          <p className="pf-note">
            One pool per token is a limit: summing each position&rsquo;s second pool gives an upper bound on what splitting would add, median{" "}
            <span className="data">${K2.splitUpperBound.medianWalletUsd.toLocaleString("en-US")}</span> per wallet against a band half-width of{" "}
            <span className="data">${K2.splitUpperBound.medianBandHalfWidthUsd.toLocaleString("en-US")}</span>. The bound is loose, and splitting is not built.
          </p>
        </section>

        <section className="pf-sec" aria-labelledby="frame">
          <h2 id="frame">The sample, and how to rerun it</h2>
          <dl className="pf-kv">
            <dt>Sample frame</dt>
            <dd>
              <code>{D.frame.file}</code> ({D.frame.version}) · sha256 <span className="data pf-hash">{D.frame.sha256}</span>
            </dd>
            <dt>All {D.frame.positionRows} quoted rows</dt>
            <dd>
              <code>{D.frame.positionsFile}</code> · sha256 <span className="data pf-hash">{D.frame.positionsSha256}</span>
            </dd>
            <dt>Model config hash</dt>
            <dd>
              <span className="data pf-hash">{D.configHash}</span> · frozen before the run (<code>bench/PREDICTION.md</code>)
            </dd>
            <dt>This run&rsquo;s cost</dt>
            <dd>
              {D.calls.k2CoingeckoCalls} CoinGecko calls and {D.calls.jupiterCalls} Jupiter quotes for {D.calls.scans} wallets. One scan took a median of{" "}
              {D.calls.perScanMedian} CoinGecko calls (max {D.calls.perScanMax}).
            </dd>
            <dt>Rerun it</dt>
            <dd>
              <code>npx tsx scripts/bench.ts --reproduce --limit 20</code>: the same procedure on the first 20 routed positions (our first run on 12 Dec: 18 of 20 within 10%,
              59 CoinGecko calls; <code>bench/reproduce-20261212T031426Z.json</code>; re-run on the final build: 20 of 20, 41 calls; <code>bench/reproduce-20261212T152612Z.json</code>). It refuses to run if the code&rsquo;s config hash differs from the frozen one, and it never overwrites the
              committed results.
            </dd>
          </dl>
        </section>

        <section className="pf-sec" aria-labelledby="tx">
          <h2 id="tx">Real transactions</h2>
          {receipts.length > 0 && !receipts.some((r) => r.kind === "reclaim") ? (
            <p className="pf-note">No Reclaim has been signed yet. The K3 sell below was signed through the command-line tool (<code>scripts/sell-cli.ts</code>), not the app&rsquo;s own Sell button; a Sell signed in the app is not listed until it exists.</p>
          ) : null}
          {receipts.length === 0 ? (
            <div className="pf-empty">
              <p>
                <strong>No signed transaction yet.</strong> A Sell and a Reclaim have been built and simulated on mainnet through this deployed app
                ({D.simulated.sell} Sell and {D.simulated.reclaim} Reclaim runs on the deployed URL, {utc(D.simulated.firstAt)} to {utc(D.simulated.lastAt)};{" "}
                <code>{D.simulated.dir}</code>; {D.simulated.localRuns} more ran on a local server), but nothing from a simulation is shown here as a receipt. A transaction appears on this page only
                once its signature is in <code>receipts/</code>.
              </p>
            </div>
          ) : (
            <ul className="pf-receipts">
              {receipts.map((r) => (
                <li key={r.signature} className="pf-stub">
                  <span className="pf-stub-kind">{r.kind === "sell" ? "Sell" : "Reclaim"}</span>
                  <span className="pf-stub-main">
                    <span className="data">
                      {r.landedUi === null ? "landed" : `${r.landedUi} ${r.outLabel ?? ""} landed`}
                      {r.deltaPct !== null ? ` · ${r.deltaPct >= 0 ? "+" : "−"}${Math.abs(r.deltaPct).toFixed(2)}% vs predicted` : ""}
                      {r.closed ? ` · ${r.closed} accounts closed` : ""}
                    </span>
                    <small>
                      {r.owner ? `wallet ${short(r.owner, 5)} · ` : ""}
                      {r.time ? `${utc(r.time)} · ` : ""}
                      {r.k3Pass === null ? "" : r.k3Pass ? "within the 2% bar" : "outside the 2% bar"}
                    </small>
                  </span>
                  <a href={explorerUrl(r.signature)} target="_blank" rel="noopener" className="data pf-sig">
                    {short(r.signature, 6)} ↗
                  </a>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="pf-sec" aria-labelledby="who">
          <h2 id="who">Who has used it</h2>
          <ScanCounter since={COUNTER_SINCE} />
        </section>

        <footer className="footer">
          <Attribution endpoint="wallets/balances · tokens/multi · pools/multi" fetchedAt={`${K2.ranAt.slice(0, 10)} (bench run)`} />
        </footer>
      </article>
    </main>
  );
}

const CLASS_NAMES: Record<string, string> = {
  cpmm: "Constant product (Raydium, PumpSwap…)",
  clmm: "Concentrated liquidity (Orca, Raydium CLMM…)",
  bin: "Bins (Meteora DLMM)",
  curve: "Bonding curves",
  unknown: "Unknown programs",
};

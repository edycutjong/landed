import { Fragment } from "react";
import type { Metadata } from "next";
import { openGraph } from "@/lib/site-meta";
import { Attribution } from "../../_components/Attribution";
import { Masthead } from "../../_components/Masthead";
import data from "@/lib/proof-data.json";

export const metadata: Metadata = {
  openGraph: openGraph("/integrations/coingecko", "How Landed uses CoinGecko · Landed", "Every CoinGecko endpoint Landed calls, what each one is for, and what the day-0 probe found on Solana."),
  title: "How Landed uses CoinGecko · Landed",
  description: "Every CoinGecko endpoint Landed calls, what each one is for, what the day-0 probe found on Solana, and what a route quote alone could not do.",
};

const C = data.calls;

const PRODUCT: { endpoint: string; takes: string; without: string; code: string }[] = [
  {
    endpoint: "GET /onchain/wallets/{address}/balances?networks=solana",
    takes: "Every holding of the wallet with its USD price, value and the token's total reserve across pools (`total_reserve_in_usd`), 100 rows a page, up to 10 pages (1,000 holdings); 150 positions are modelled.",
    without: "A token-account scan plus a price source plus a liquidity source for every mint.",
    code: "lib/cg.ts getBalances",
  },
  {
    endpoint: "GET /onchain/networks/solana/tokens/multi/{mints}?include=top_pools&include_composition=true&include_inactive_source=true",
    takes: "For each token its top pools with both reserves, the pool's own spot price and the time of the last trade. 30 mints a call.",
    without: "A decoder for every DEX program's pool account layout to read reserves.",
    code: "lib/cg.ts getTokensMulti",
  },
  {
    endpoint: "GET /onchain/networks/solana/pools/multi/{pools}?include=dex,base_token,quote_token&include_composition=true",
    takes: "DEX, reserves and launchpad state (bonding-curve or migrated) per pool: how a pool is classed and which pools are eligible.",
    without: "A DEX table and a launchpad state reader maintained by hand.",
    code: "lib/cg.ts getPoolsMulti",
  },
  {
    endpoint: "GET /onchain/networks/solana/tokens/{mint}/pools",
    takes: "The deeper pool list for the biggest positions, after the slip has painted, so the model can pick the deepest eligible pool.",
    without: "A pool indexer.",
    code: "lib/cg.ts getTokenPools",
  },
];

const BENCH: { endpoint: string; use: string }[] = [
  { endpoint: "GET /onchain/pools/megafilter", use: "scripts/seed.ts: thin Solana pools from fixed queries, to find held-out wallets nobody chose by hand." },
  { endpoint: "GET /onchain/networks/solana/tokens/{mint}/top_traders", use: "scripts/seed.ts: the wallets that hold those thin tokens (the sample frame, bench/sample-frame.json)." },
  { endpoint: "GET /key", use: "scripts/seed.ts and scripts/bench.ts: the key's usage before and after a run, written into the bench files." },
];

const PROBED_CUT: { endpoint: string; found: string }[] = [
  { endpoint: "GET /onchain/networks/{network}/pools/{pool}/liquidity_events", found: "Tracked only for PumpSwap and Meteora DAMM v2; Raydium, Orca, Raydium CLMM, Meteora DLMM, Byreal and pump.fun answer 400. Coverage 0% against a 70% bar." },
  { endpoint: "GET /onchain/networks/{network}/wallets/{address}/transfers", found: "Returns Solana data, but only 7 days by default and at most 30 days per window. Coverage 16.7% against the same bar." },
  { endpoint: "GET /onchain/networks/{network}/wallets/{address}/trades", found: "Same window limit as transfers. Cut with the other two: the 'why is it stuck' lines are not in the product." },
];

export default function CoinGeckoPage() {
  return (
    <main className="frame">
      <Masthead />
      <article className="pf">
        <header className="pf-head">
          <p className="pf-eyebrow">Integration</p>
          <h1>
            What CoinGecko does <span className="stamp-word">in this app.</span>
          </h1>
          <p className="pf-lede">
            One wallet address becomes one number in a median of {C.perScanMedian} CoinGecko calls, and that one scan answers every sell size on
            the slider. Below: each endpoint, what the day-0 probe found on Solana, and what a route quote alone could not do.
          </p>
        </header>

        <section className="pf-sec" aria-labelledby="product">
          <h2 id="product">The four endpoints the product calls</h2>
          <div className="pf-tablewrap">
            <table className="pf-table">
              <caption className="visually-hidden">CoinGecko endpoints in the product</caption>
              <thead>
                <tr>
                  <th scope="col">Endpoint</th>
                  <th scope="col">What Landed takes from it</th>
                  <th scope="col">Without it</th>
                  <th scope="col">Code</th>
                </tr>
              </thead>
              <tbody>
                {PRODUCT.map((p) => (
                  <tr key={p.endpoint}>
                    <th scope="row" className="data pf-ep">
                      <Ep s={p.endpoint} />
                    </th>
                    <td><Inline s={p.takes} /></td>
                    <td><Inline s={p.without} /></td>
                    <td className="data">{p.code}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="pf-note">
            Through the official <code>@coingecko/coingecko-typescript</code> SDK, behind one metered fetch: at most 100 requests a minute for
            this app (the key is shared with other apps), a monthly budget of 100,000, a 10-minute cache per address and a limit per network that
            says so and stops rather than spending past the budget.
          </p>
        </section>

        <section className="pf-sec" aria-labelledby="probe">
          <h2 id="probe">What the day-0 probe found on Solana</h2>
          <p className="pf-p">
            Before any product code, each of these was called live on Solana mainnet (2026-12-11). Raw output is in <code>bench/k1-2026-12-11.json</code> and <code>bench/k5-2026-12-11.json</code>,
            the write-up in <code>docs/KILL-TEST.md</code>.
          </p>
          <ul className="pf-list">
            <li>
              <strong>Pool fee is null.</strong> <code>pool_fee_percentage</code> came back null on all 94 Solana pools whose response the day-0 probe recorded (96 were probed; see <code>docs/KILL-TEST.md</code>), and on all
              149 recorded pools later. Landed reads the fee from on-chain pool state instead, by the program that owns the pool.
            </li>
            <li>
              <strong>Reserves are vault totals.</strong> On the three pools checked against the chain, CoinGecko&rsquo;s reserves matched the vault
              balances to within 0.3%. For concentrated-liquidity and bin pools that is not the depth at the current price, so the model anchors on
              the pool&rsquo;s own spot price and each pool class was tested separately (see <a href="/proof">/proof</a>).
            </li>
            <li>
              <strong>Inactive tokens need a flag.</strong> With <code>include_inactive_source=true</code> top pools came back for 29 of 29 tokens
              with no trade in over 7 days; without it, 3 of 29 (<code>bench/k5-2026-12-11.json</code>).
            </li>
            <li>
              <strong>Holdings were complete on the four wallets checked.</strong> All 811 non-zero token mints the RPC listed on four wallets came back from the
              balances endpoint (0 missing).
            </li>
            <li>
              <strong>Time fields are strings.</strong> <code>last_trade_timestamp</code> is Unix seconds as a string, not ISO-8601.
            </li>
          </ul>
        </section>

        <section className="pf-sec" aria-labelledby="compare">
          <h2 id="compare">Why not just ask for a route quote?</h2>
          <p className="pf-p">
            A route quote answers one question well: what would I get for this size of this token right now. It needs a size, it needs a route
            per token, and it cannot be re-asked for each position of the slider without another call. Landed uses the quote as the <em>check</em>{" "}
            on the estimate, not as the source of it. From the benchmark scans ({C.scans} held-out wallets, 2026-12-11); the first figure is measured, the second is computed from a measured median:
          </p>
          <dl className="pf-facts pf-facts-2">
            <div>
              <dt>CoinGecko calls per scan</dt>
              <dd className="data">
                median {C.perScanMedian} · max {C.perScanMax}
              </dd>
              <dd className="pf-fact-note">From the call meter, {C.k2CoingeckoCalls} calls across {C.scans} scans. Answers every size on the slider (5% to 100% in 5% steps), in the browser, with no further call.</dd>
            </div>
            <div>
              <dt>Quotes a quote-only design would need (computed)</dt>
              <dd className="data">
                {C.qualifyingPositionsMedian} positions × {C.sizesBenched} sizes = {C.quoteOnlyQuotesPerScan} per scan
              </dd>
              <dd className="pf-fact-note">
                Computed: the measured median of positions per scan that qualify for the stamp, times the two sizes the bench checked (the bench itself sent about 75 quotes per scan). One more quote for every further size the
                slider settles on.
              </dd>
            </div>
          </dl>
          <p className="pf-p" style={{ marginTop: 16 }}>
            In the benchmark {data.k2.noRoute} of {data.k2.unconditional.n} sampled positions had no route at all (a quote-only design has nothing to say
            about them). CoinGecko still describes their pool, reserves and last trade, and the app lists them on a named line, never as dollars in
            the stamp. These numbers are the benchmark&rsquo;s; Landed&rsquo;s own live scans also send each stamped position for a live quote, so the comparison is about what answers the slider, not about avoiding quotes.
          </p>
        </section>

        <section className="pf-sec" aria-labelledby="bench">
          <h2 id="bench">Also used, outside the product</h2>
          <div className="pf-tablewrap">
            <table className="pf-table">
              <thead>
                <tr>
                  <th scope="col">Endpoint</th>
                  <th scope="col">Used for</th>
                </tr>
              </thead>
              <tbody>
                {BENCH.map((b) => (
                  <tr key={b.endpoint}>
                    <th scope="row" className="data pf-ep">
                      <Ep s={b.endpoint} />
                    </th>
                    <td><Inline s={b.use} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="pf-sec" aria-labelledby="cut">
          <h2 id="cut">Probed and cut: three endpoints that did not clear the bar</h2>
          <p className="pf-p">
            We planned a &ldquo;why is it stuck&rdquo; line for Stuck tokens from three more endpoints. Each line needed 70% coverage on a proxy for stuck rows (30 tokens from 2 wallets: pool reserve under $1,000, or no trade in 30 days)
            before it could ship. None did, so the lines are not in the product, and nothing here pretends they are.
          </p>
          <div className="pf-tablewrap">
            <table className="pf-table">
              <thead>
                <tr>
                  <th scope="col">Endpoint</th>
                  <th scope="col">What the probe found</th>
                </tr>
              </thead>
              <tbody>
                {PROBED_CUT.map((b) => (
                  <tr key={b.endpoint}>
                    <th scope="row" className="data pf-ep">
                      <Ep s={b.endpoint} />
                    </th>
                    <td>{b.found}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="pf-note">Raw rows: <code>bench/k5-2026-12-11.json</code>. Friction we met along the way, dated: <code>docs/CG-FRICTION.md</code>.</p>
        </section>

        <footer className="footer">
          <Attribution />
        </footer>
      </article>
    </main>
  );
}

/** An endpoint path that may wrap only after "/", "?", "&" or "," (never mid-word). */
function Ep({ s }: { s: string }) {
  const parts = s.split(/(?<=[/?&,])/);
  return (
    <>
      {parts.map((x, i) => (
        <Fragment key={i}>
          {x}
          {i < parts.length - 1 ? <wbr /> : null}
        </Fragment>
      ))}
    </>
  );
}

/** Plain text where `backticked` spans render as code. */
function Inline({ s }: { s: string }) {
  return (
    <>
      {s.split("`").map((x, i) => (i % 2 ? <code key={i}>{x}</code> : <Fragment key={i}>{x}</Fragment>))}
    </>
  );
}

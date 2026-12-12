"use client";
// The slip for one wallet. Paints from the server scan (steps 1, 3, 4), then streams in step 2 (deeper pools), step 8
// (every token account: rent and the unpriced count) and the route check of every stamp-contributing position. The
// model runs here in the browser (lib/slip-view.ts → lib/exit-model.ts) so the slider is instant and sends no quote.
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Attribution } from "../../_components/Attribution";
import { ReclaimAction, SellAction, StubSale, WalletCard, useActions } from "./Actions";
import { buildView, quoteTargets, type AccountsInfo, type Row, type SlipView } from "@/lib/slip-view";
import { amount, gapCell, pct, short, signedPct, sol, usd, utc } from "@/lib/format";
import { ROUTE_DISAGREE } from "@/lib/exit-model";
import { sellable as canSellRow } from "@/lib/action-gate";
import { SCAN_CAP } from "@/lib/normalize";
import { mergeDeepened } from "@/lib/merge-deepen";
import type { EmptyAccount, MeterEntry, Quote, Scan } from "@/lib/types";

type ScanResp = { scan: Scan; solPriceUsd: number | null; serverMs: number };
type AccountsResp = {
  empties: EmptyAccount[];
  emptiesTotal: number;
  closableLamports: number;
  closableCount: number;
  inputAccountLamports: Record<string, { lamports: number; accounts: number }>;
  nonZeroMints: string[];
  totalAccounts: number;
  readAt: string;
};

const QUOTE_CONCURRENCY = 3;
const ROW_PAGE = 25;

const subscribeRM = (f: () => void) => {
  const m = window.matchMedia("(prefers-reduced-motion: reduce)");
  m.addEventListener("change", f);
  return () => m.removeEventListener("change", f);
};
function useReducedMotion() {
  return useSyncExternalStore(subscribeRM, () => window.matchMedia("(prefers-reduced-motion: reduce)").matches, () => false);
}

const HOLD_MS = 900;

export function SlipApp({ address }: { address: string }) {
  const t0 = useRef<number>(0);
  const [scanResp, setScanResp] = useState<ScanResp | null>(null);
  const [scanErr, setScanErr] = useState<string | null>(null);
  const [deepen, setDeepen] = useState<"pending" | "done" | "failed">("pending");
  const [acct, setAcct] = useState<AccountsResp | null>(null);
  const [acctErr, setAcctErr] = useState<string | null>(null);
  const [quotes, setQuotes] = useState<Map<string, Quote>>(() => new Map());
  const [pending, setPending] = useState<Set<string>>(() => new Set());
  const [fraction, setFraction] = useState(1);
  const [paintMs, setPaintMs] = useState<number | null>(null);
  const [routesDoneMs, setRoutesDoneMs] = useState<number | null>(null);
  const [jupCalls, setJupCalls] = useState(0);
  const actions = useActions();
  const simOutcomes = actions?.simOutcomes;
  const requested = useRef(new Set<string>());
  const queue = useRef<{ key: string; mint: string; amount: string; outputMint: string }[]>([]);
  const running = useRef(0);

  // 1. paint: steps 1, 3, 4
  useEffect(() => {
    t0.current = performance.now();
    let dead = false;
    fetch(`/api/scan?address=${address}`)
      .then(async (r) => {
        const body = await r.json();
        if (dead) return;
        if (!r.ok) setScanErr(body.error ?? `Scan failed (${r.status})`);
        else setScanResp(body);
      })
      .catch((e) => !dead && setScanErr(`Scan failed: ${String(e).slice(0, 120)}`));
    return () => {
      dead = true;
    };
  }, [address]);

  // 2. after the scan answers: step 2 (deeper pools) and step 8 (token accounts), in parallel
  const painted = !!scanResp;

  // The reveal waits for step 2 (at most HOLD_MS): on a fresh scan step 2 lands ~0.6 s after the scan and refines the
  // figure (e.g. 20 -> 19 tokens), which used to re-type the claim mid-reveal. A later refinement re-presses the stamp.
  const [holdOver, setHoldOver] = useState(false);
  useEffect(() => {
    if (!painted) return;
    const id = setTimeout(() => setHoldOver(true), HOLD_MS);
    return () => clearTimeout(id);
  }, [painted]);
  const revealed = painted && (deepen !== "pending" || holdOver);

  // time-to-slip: the first frame with a figure on it (the reveal starts)
  useEffect(() => {
    if (revealed && paintMs === null) requestAnimationFrame(() => setPaintMs(Math.round(performance.now() - t0.current)));
  }, [revealed, paintMs]);
  useEffect(() => {
    if (!painted) return;
    let dead = false;
    fetch(`/api/deepen?address=${address}`)
      .then(async (r) => {
        const body = await r.json();
        if (dead) return;
        if (!r.ok || !body.scan) return setDeepen("failed");
        setScanResp((prev) => (prev ? { ...prev, scan: mergeDeepened(prev.scan, body.scan) } : prev));
        setDeepen(body.scan.deepened ? "done" : "failed");
      })
      .catch(() => !dead && setDeepen("failed"));
    fetch(`/api/token-accounts?address=${address}`)
      .then(async (r) => {
        const body = await r.json();
        if (dead) return;
        if (!r.ok) setAcctErr(body.error ?? "RPC read failed");
        else setAcct(body);
      })
      .catch((e) => !dead && setAcctErr(String(e).slice(0, 120)));
    return () => {
      dead = true;
    };
  }, [painted, address]);

  const scan = scanResp?.scan ?? null;
  const accounts: AccountsInfo | null = useMemo(() => {
    if (!acct || !scan) return null;
    const listed = new Set([...scan.positions.map((p) => p.mint), ...(scan.beyondCapMints ?? [])]);
    return {
      empties: acct.empties,
      closable: { lamports: acct.closableLamports, count: acct.closableCount },
      inputAccountLamports: acct.inputAccountLamports,
      notInList: acct.nonZeroMints.filter((m) => !listed.has(m)).length,
      totalAccounts: acct.totalAccounts,
      readAt: acct.readAt,
    };
  }, [acct, scan]);

  const view: SlipView | null = useMemo(
    () => (scan ? buildView({ ...scan, solPriceUsd: scanResp?.solPriceUsd }, fraction, quotes, accounts, undefined, simOutcomes) : null),
    [scan, scanResp?.solPriceUsd, fraction, quotes, accounts, simOutcomes],
  );
  // the size ladder: the same wallet, the same pools, selling 10% / 50% / 100% of each token (model only, no quotes)
  const ladder = useMemo(
    () => (scan ? [0.1, 0.5, 1].map((f) => ({ f, v: buildView({ ...scan, solPriceUsd: scanResp?.solPriceUsd }, f, quotes, null, undefined, simOutcomes) })) : null),
    [scan, scanResp?.solPriceUsd, quotes, simOutcomes],
  );
  const fullView = useMemo(
    () => (scan ? (fraction === 1 ? view : buildView({ ...scan, solPriceUsd: scanResp?.solPriceUsd }, 1, quotes, accounts, undefined, simOutcomes)) : null),
    [scan, scanResp?.solPriceUsd, fraction, quotes, accounts, view, simOutcomes],
  );

  // 3. route checks: every stamp-contributing position, largest first, at full size into the model pool's exit asset
  const pumpRef = useRef<() => void>(() => {});
  const pump = useCallback(() => pumpRef.current(), []);
  useEffect(() => {
    pumpRef.current = () => {
    while (running.current < QUOTE_CONCURRENCY && queue.current.length) {
      const job = queue.current.shift()!;
      running.current++;
      setJupCalls((n) => n + 1);
      fetch(`/api/quote?mint=${job.mint}&amount=${job.amount}&outputMint=${job.outputMint}`)
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(r.status === 429 ? "rate-limited" : `HTTP ${r.status}`))))
        .then((q: Quote) => {
          if (q && q.inputMint) setQuotes((m) => new Map(m).set(job.mint, q));
        })
        .catch((e: unknown) => {
          const q: Quote = { inputMint: job.mint, outputMint: job.outputMint, inRaw: job.amount, outRaw: null, outDecimals: 0, outUsd: null, thresholdOut: null, routePools: [], fetchedAt: new Date().toISOString(), status: "unavailable", error: e instanceof Error ? e.message : "network" };
          setQuotes((m) => new Map(m).set(job.mint, q));
        })
        .finally(() => {
          running.current--;
          setPending((s) => {
            const n = new Set(s);
            n.delete(job.mint);
            return n;
          });
          pumpRef.current();
        });
    }
    };
  }, []);

  useEffect(() => {
    if (!fullView) return;
    const targets = quoteTargets(fullView.rows);
    let added = false;
    for (const t of targets) {
      const key = `${t.mint}:${t.amount}:${t.outputMint}`;
      if (requested.current.has(key)) continue;
      requested.current.add(key);
      queue.current.push({ key, mint: t.mint, amount: t.amount, outputMint: t.outputMint });
      added = true;
    }
    if (added) {
      setPending((s) => {
        const n = new Set(s);
        for (const j of queue.current) n.add(j.mint);
        return n;
      });
      pump();
    }
  }, [fullView, pump]);

  useEffect(() => {
    if (painted && deepen !== "pending" && pending.size === 0 && jupCalls > 0 && routesDoneMs === null)
      setRoutesDoneMs(Math.round(performance.now() - t0.current));
  }, [painted, deepen, pending.size, jupCalls, routesDoneMs]);

  if (scanErr) {
    return (
      <div className="slip-wrap">
        <div className="slip">
          <div className="slip-main">
            <SlipHead address={address} fetchedAt={null} />
            <div className="failure" role="alert">
              <strong>No slip: the scan failed.</strong>
              <p style={{ margin: "6px 0 0" }}>{scanErr}</p>
              <p style={{ margin: "6px 0 0" }} className="muted">
                Nothing is shown from an older scan. <a href={`/w/${address}`}>Try again</a>, or go to the <Link href="/">home page</Link> to paste another wallet or read a real slip saved there (dated).
              </p>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="result">
      <div>
        <SlipCard address={address} scan={revealed ? scan : null} view={revealed ? view : null} fraction={fraction} acct={acct} acctErr={acctErr} ladder={revealed ? ladder : null} />
        {revealed && view && scan ? (
          <Buckets view={view} scan={scan} pending={pending} fraction={fraction} address={address} acct={acct} acctErr={acctErr} />
        ) : null}
        <footer className="footer">
          <Attribution fetchedAt={revealed && scan ? utc(scan.fetchedAt) : undefined} />
          <span>Routes checked with Jupiter quotes; token accounts read from Solana mainnet RPC.</span>
        </footer>
      </div>
      <Rail
        address={address}
        scan={revealed ? scan : null}
        view={revealed ? view : null}
        fraction={fraction}
        setFraction={setFraction}
        acct={acct}
        acctErr={acctErr}
        jupCalls={jupCalls}
        pendingN={pending.size}
        paintMs={paintMs}
        routesDoneMs={routesDoneMs}
        deepen={deepen}
      />
    </div>
  );
}

function SlipHead({ address, fetchedAt }: { address: string; fetchedAt: string | null }) {
  return (
    <div className="slip-head">
      <h1 className="slip-title">Appraisal slip</h1>
      <p className="slip-meta">
        <span className="muted">wallet</span> <span className="data">{short(address, 5)}</span> <CopyButton text={address} label="Copy wallet address" />
        <span className="muted"> · priced </span>
        <span className="data">{fetchedAt ? utc(fetchedAt) : <span className="ghost-time">0000-00-00 00:00:00 UTC</span>}</span>
        
      </p>
    </div>
  );
}

function CopyButton({ text, label, children }: { text: string; label: string; children?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="copy"
      aria-label={label}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        navigator.clipboard?.writeText(text).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1200);
        });
      }}
    >
      {done ? "copied" : (children ?? "copy")}
    </button>
  );
}

const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;

function SlipCard(props: {
  address: string;
  scan: Scan | null;
  view: SlipView | null;
  fraction: number;
  acct: AccountsResp | null;
  acctErr: string | null;
  ladder: { f: number; v: SlipView }[] | null;
}) {
  const { address, scan, view, fraction, acct, acctErr, ladder } = props;
  const reduced = useReducedMotion();
  const s = view?.summary;
  const lt = view?.longTail;
  // scope: the long-tail tokens (what a sale is about) by default; SOL, USDC and USDT are stated as already landed
  const [scopeChoice, setScope] = useState<"longtail" | "wallet" | null>(null);
  const scope: "longtail" | "wallet" = scopeChoice ?? (lt && lt.n > 0 ? "longtail" : "wallet");
  const claim = !s ? 0 : scope === "longtail" && lt ? lt.claimUsd : s.claimTotalUsd;
  const lands = !s ? 0 : scope === "longtail" && lt ? lt.landsUsd : s.landsTotalUsd;
  const haircut = !s ? null : scope === "longtail" && lt ? lt.haircut : s.haircut;
  const band = scope === "longtail" ? lt?.band : view?.band;
  const claimStr = s ? usd(claim) : "";
  const landsStr = s ? usd(lands) : "";

  // the frozen moment: the claim is typed, struck, then the figure that lands is stamped
  const [typed, setTyped] = useState(0);
  const [stage, setStage] = useState<0 | 1 | 2 | 3>(0);
  const [slammed, setSlammed] = useState(false);
  const TYPE_STEPS = 13; // enough keystrokes for "$1,234,567.89"; a longer figure is shown whole once struck
  const hasS = !!s;
  useEffect(() => {
    if (!hasS || reduced) return; // reduced motion: the final state is derived below
    let i = 0;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const id = setInterval(() => {
      i++;
      setTyped(i);
      setStage((x) => (x === 0 ? 1 : x));
      if (i >= TYPE_STEPS) {
        clearInterval(id);
        timers.push(setTimeout(() => setStage(2), 120));
        timers.push(setTimeout(() => setStage(3), 620));
      }
    }, 34);
    return () => {
      clearInterval(id);
      timers.forEach(clearTimeout);
    };
  }, [hasS, reduced]);
  let stageEff: 0 | 1 | 2 | 3 = s && stage === 0 ? 1 : stage;
  if (reduced) stageEff = 3; // prefers-reduced-motion: no typing, no strike draw, no slam; the figure still updates
  const slammedEff = reduced || slammed;

  const worstLoss = view ? view.rows.filter((r) => r.a.eligible && !r.a.exitAsset && (r.a.haircut ?? 0) > 0.05).length : 0;
  const lowGap = !!s && haircut !== null && haircut < 0.05 && worstLoss === 0;
  const exitOnly = !!s && s.routeChecked.of === 0 && s.landedAlready.n > 0;
  const shownClaim = stageEff >= 2 ? claimStr : claimStr.slice(0, typed);
  const exclusions = s && view ? exclusionLines(view, acct, acctErr, fraction) : [];
  const share = typeof window !== "undefined" ? window.location.href : `/w/${address}`;

  return (
    <div className="slip-wrap">
      <article className={`slip${stageEff === 3 && !slammedEff ? " thud" : ""}`} aria-labelledby="slip-h" aria-busy={!s}>
        <div className="slip-main">
          <SlipHead address={address} fetchedAt={scan?.fetchedAt ?? null} />
          {s && lt && lt.n > 0 && s.landedAlready.n > 0 ? (
            <div className="scope" role="group" aria-label="What the slip appraises">
              <button type="button" aria-pressed={scope === "longtail"} onClick={() => setScope("longtail")}>
                {plural(lt.n, "token")} appraised
              </button>
              <button type="button" aria-pressed={scope === "wallet"} onClick={() => setScope("wallet")}>
                + SOL, USDC, USDT
              </button>
            </div>
          ) : !s ? (
            <div className="scope scope-ghost" aria-hidden="true">
              <button type="button" tabIndex={-1}>tokens appraised</button>
              <button type="button" tabIndex={-1}>+ SOL, USDC, USDT</button>
            </div>
          ) : null}
          <span className="slip-label" id="slip-h">
            CoinGecko prices {scope === "longtail" && lt && lt.n > 0 ? (lt.n === 1 ? "it" : "them") : "it"} at
          </span>
          <p className={`claim${stageEff >= 2 ? " struck" : ""}`} aria-label={s ? `CoinGecko prices it at ${claimStr}, struck through` : "counting"}>
            {s ? shownClaim : ""}
            {!s || stageEff === 1 ? <span className="caret" aria-hidden="true" /> : null}
          </p>
          <p className="claim-note">CoinGecko&rsquo;s price × your balance: true for a tiny sale, but selling it all moves the price.</p>

          <span className="slip-label">About this would land <span className="label-src">· our model on CoinGecko pool data</span></span>
          <div className="stamp-zone" aria-live="polite">
            {!s ? (
              <p className="counting">
                counting<span className="caret">…</span>
              </p>
            ) : stageEff === 3 ? (
              <div key={landsStr} className={`stamp ${slammedEff ? "repress" : "slam"}`} onAnimationEnd={() => setSlammed(true)} aria-label={`About ${landsStr} would land`}>
                <span className="stamp-cap">{haircut !== null && haircut > 0.0005 ? `lands · −${pct(haircut)}` : "lands"}</span>
                <span className="stamp-fig">
                  {landsStr.replace(/\.\d\d$/, "")}
                  <span className="cents">{landsStr.match(/\.\d\d$/)?.[0] ?? ""}</span>
                </span>
              </div>
            ) : (
              <span className="visually-hidden">{`About ${landsStr} would land`}</span>
            )}
          </div>
          {s && !exitOnly && claim > 0 ? (
            lands - claim >= 0.005 ? (
              // small sizes can land ABOVE CoinGecko's figure (the pools trade above its price): say so, never "−−$x"
              <p className="loss">
                <span className="num">+{usd(lands - claim)}</span> <span className="nb">above CoinGecko&rsquo;s figure</span>{" "}
                <span className="loss-note">at this size the pools pay {pct(haircut !== null ? -haircut : null)} more than its price</span>
              </p>
            ) : (
              <p className="loss">
                <span className="num">−{usd(Math.max(0, claim - lands))}</span> <span className="nb">never reaches you</span> <span className="loss-note">{pct(haircut !== null ? Math.max(0, haircut) : null)} of CoinGecko&rsquo;s figure</span>
              </p>
            )
          ) : null}
          {exitOnly ? (
            <p className="band muted">all of it is SOL, USDC or USDT: counted at CoinGecko&rsquo;s price, nothing to sell</p>
          ) : s && band ? (
            band.label === "likely between" ? (
              <>
                <p className="band">
                  likely between {usd(band.lo)} and {usd(band.hi)}
                </p>
              </>
            ) : band.label === "bench error range" ? (
              <p className="band">
                accuracy-test error range {usd(band.lo)} – {usd(band.hi)} <span className="muted">({band.benchDate})</span>
              </p>
            ) : (
              <p className="band muted">
                the accuracy-test error range here ({usd(band.lo)} – {usd(band.hi)}) reaches CoinGecko&rsquo;s price, so this gap is within the model&rsquo;s error
              </p>
            )
          ) : null}
          {s && view && view.summary.routeChecked.of > 0 ? (
            <p className="checked-line">
              {view.summary.routeChecked.n === view.summary.routeChecked.of
                ? `${view.summary.routeChecked.n} of ${view.summary.routeChecked.of} checked against a live sale quote from Jupiter`
                : `checking against live sale quotes from Jupiter: ${view.summary.routeChecked.n} of ${view.summary.routeChecked.of}`}
            </p>
          ) : null}
          {s && !exitOnly ? (
            <a className="to-act" href="#act">
              Sell or reclaim
            </a>
          ) : null}
          {s ? (
            <details className="howsure">
              <summary>How sure is this, and how does it add up?</summary>
              {band && !exitOnly ? (
                <p>
                  The range is the model&rsquo;s own measured error: we checked it against live Jupiter quotes on wallets it was never
                  tuned on{band.benchDate ? ` (${band.benchDate})` : ""}. Method, misses and raw numbers: <Link href="/proof">Proof</Link>.
                </p>
              ) : null}
            <p className="slip-total">
              {(() => {
                const landed = scope === "longtail" && lt && lt.n > 0 ? s.landedAlready.usd : 0;
                const notIn = s.totalScannedClaimUsd - claim - landed;
                return (
                  <>
                    It adds up to CoinGecko&rsquo;s {fraction < 1 ? `${Math.round(fraction * 100)}% ` : ""}wallet figure: <span className="num">{usd(claim)}</span> appraised
                    {landed > 0 ? (
                      <>
                        {" "}+ <span className="num">{usd(landed)}</span> SOL/USDC/USDT already landed
                      </>
                    ) : null}{" "}
                    + <a href="#not-in">{usd(Math.max(0, notIn))} left out (why)</a> = <span className="num">{usd(s.totalScannedClaimUsd)}</span>.
                    {landed > 0 ? " SOL, USDC and USDT count at CoinGecko’s price." : ""}
                  </>
                );
              })()}
            </p>
            </details>
          ) : null}
          {view && !exitOnly ? <Bites rows={view.rows} /> : null}
          {ladder && !exitOnly && lt && lt.n > 0 ? <Ladder ladder={ladder} scope={scope} /> : null}
          {lowGap && s ? (
            <div className="lowgap">
              <strong>{exitOnly ? "Nothing here has to be sold into a thin market: what is appraised is SOL, USDC or USDT." : "Small gap: no token here loses more than 5% at this size."}</strong>{" "}
              {s.buckets.stuck.n > 0 ? `${plural(s.buckets.stuck.n, "token")} can't be sold. ` : ""}
              {acct && acct.closableCount > 0 ? `${sol(acct.closableLamports)} SOL of rent is waiting in ${plural(acct.closableCount, "empty account")}. ` : ""}
              <Link href="/#try">See a long-tail wallet →</Link>
            </div>
          ) : null}

          {s ? (
            <section className="gap" aria-label="Where the gap goes">
              <h2>{s.gapUsd < 0 ? <>Where the extra {usd(-s.gapUsd)} comes from</> : <>Where the {usd(s.gapUsd)} goes</>}</h2>
              <ul className="ledger">
                <li>
                  <span>
                    {s.gapSplit.basisUsd < 0
                      ? "before you sell any, the pools pay more than CoinGecko's price (trading fee included)"
                      : "price gap before you sell any (CoinGecko vs where it trades, incl. the trading fee)"}
                  </span>
                  <span className="num">{gapCell(Math.round(s.gapSplit.basisUsd * 100))}</span>
                </li>
                <li>
                  <span>
                    your own sale moving the price, plus the network fee
                    {view && view.solPriceUsd === null ? " (not priced: CoinGecko returned no SOL price, so it is left out)" : ""}
                  </span>
                  {/* basis + size = gap exactly (lib/slip.ts); printed from the rounded cents so the rows foot to the printed total */}
                  <span className="num">{gapCell(Math.round(s.gapUsd * 100) - Math.round(s.gapSplit.basisUsd * 100))}</span>
                </li>
                <li className="sum">
                  <span>{s.gapUsd < 0 ? "lands above CoinGecko's figure" : "never reaches you"}</span>
                  <span className="num">{gapCell(Math.round(s.gapUsd * 100))}</span>
                </li>
                {s.gapSplit.staleStratumUsd > 0 ? (
                  <li className="sub">
                    <span>of the gap, on tokens with no trade in 7 days</span>
                    <span className="num">{gapCell(Math.round(s.gapSplit.staleStratumUsd * 100))}</span>
                  </li>
                ) : null}
              </ul>
              {exclusions.length ? (
                <div className="excl" id="not-in">
                  <h2>Not in the number</h2>
                  <ul className="ledger">
                    {exclusions.map((l) => (
                      <li key={l.key}>
                        <span>
                          {l.text}
                          {l.href ? (
                            <>
                              {" "}
                              <a className="see" href={l.href}>
                                see
                              </a>
                            </>
                          ) : null}
                        </span>
                        <span className="num">{l.fig ?? ""}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </section>
          ) : null}
        </div>
        <aside className="stub" aria-label="Receipt stub">
          <span className="stub-title">Receipt</span>
          {s ? (
            <>
              <span className="stub-note">{scope === "longtail" && lt && lt.n > 0 ? `${plural(lt.n, "token")} · SOL, USDC, USDT not included` : "whole wallet"}</span>
              <StubItem k="CoinGecko" v={claimStr} struck />
              <StubItem k="lands" v={landsStr} />
              <StubItem k="priced" v={scan ? utc(scan.fetchedAt).slice(11, 16) + " UTC" : "—"} />
              <StubSale />
              <CopyButton text={share} label="Copy link to this slip">
                copy link
              </CopyButton>
            </>
          ) : (
            <span className="stub-note">waiting for the scan</span>
          )}
        </aside>
      </article>
    </div>
  );
}

/** The three tokens that lose the most dollars, each as a struck/landed line with its live-quote check. */
function Bites({ rows }: { rows: Row[] }) {
  const bites = rows
    .filter((r) => r.a.eligible && !r.a.exitAsset && (r.a.haircut ?? 0) > 0.05)
    .sort((x, y) => y.a.claimUsd - y.a.netUsd - (x.a.claimUsd - x.a.netUsd))
    .slice(0, 3);
  if (!bites.length) return null;
  return (
    <section className="bites" aria-label="Biggest losses">
      <h2>Biggest bites</h2>
      <ul className="ledger">
        {bites.map(({ pos, a }) => (
          <li key={pos.mint}>
            <span>
              <strong>{pos.symbol || short(pos.mint)}</strong>{" "}
              <span className="badge-inline">
                {a.routeBadge === "route-checked" && a.errorVsQuote != null ? `live quote agrees within ${pct(Math.abs(a.errorVsQuote))}` : "live quote pending"}
              </span>
            </span>
            <span className="num bite-figs">
              <s>{usd(a.claimUsd)}</s> → <b>{usd(a.netUsd)}</b> <span className="bite-h">−{pct(a.haircut, a.haircut !== null && a.haircut < 0.1 ? 1 : 0)}</span>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Same wallet, same pools: what the loss is at 10%, 50% and all of each token. The size is the difference. */
function Ladder({ ladder, scope }: { ladder: { f: number; v: SlipView }[]; scope: "longtail" | "wallet" }) {
  return (
    <section className="ladder" aria-label="Loss by how much you sell">
      <h2>The more you sell, the more it costs</h2>
      <p className="claim-note">same tokens, same pools, selling part of each one (pool maths; no extra quotes)</p>
      <ol>
        {ladder.map(({ f, v }) => {
          const h = scope === "longtail" ? v.longTail.haircut : v.summary.haircut;
          return (
            <li key={f}>
              <span className="muted">sell {Math.round(f * 100)}%</span>
              <span className="num">{h === null ? "—" : `−${pct(Math.max(0, h))}`}</span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function StubItem({ k, v, struck }: { k: string; v: string; struck?: boolean }) {
  return (
    <span className="stub-item">
      <span>{k}</span>
      <span className={`num${struck ? " stub-struck" : ""}`}>{v}</span>
    </span>
  );
}

type ExLine = { key: string; text: string; fig?: string; href?: string };

function exclusionLines(view: SlipView, acct: AccountsResp | null, acctErr: string | null, fraction: number): ExLine[] {
  const s = view.summary;
  const L: ExLine[] = [];
  const e = s.excluded;
  if (s.dust.n) L.push({ key: "dust", text: `${plural(s.dust.n, "too-small position")}: CoinGecko prices them at ${usd(s.dust.claimUsd)}, up to ${usd(s.dust.netUsd)} would land`, href: "#x-dust" });
  if (s.buckets.stuck.n) L.push({ key: "stuck", text: `${plural(s.buckets.stuck.n, "token")} CoinGecko prices but nobody can sell right now`, fig: usd(s.buckets.stuck.claimUsd), href: "#b-stuck" });
  const ro = e["model-invalid"].n + e["route-only"].n;
  if (ro) L.push({ key: "ro", text: `${plural(ro, "token")} we can only price by asking Jupiter for a live quote`, fig: usd(e["model-invalid"].claimUsd + e["route-only"].claimUsd), href: "#x-route-only" });
  if (e["route-disagrees"].n) L.push({ key: "rd", text: `${plural(e["route-disagrees"].n, "token")} where the pool maths and Jupiter's live quote are more than ${Math.round(ROUTE_DISAGREE * 100)}% apart`, fig: usd(e["route-disagrees"].claimUsd), href: "#x-route-disagrees" });
  if (e["other-quote"].n) L.push({ key: "oq", text: `${plural(e["other-quote"].n, "token")} that only sell for another token, not SOL, USDC or USDT`, fig: usd(e["other-quote"].claimUsd), href: "#x-other-quote" });
  if (e["pool-above-price"].n) L.push({ key: "pa", text: `${plural(e["pool-above-price"].n, "token")} whose pool price is over 10% above CoinGecko's, too far off to trust`, fig: usd(e["pool-above-price"].claimUsd), href: "#x-pool-above-price" });
  if (e.unresolved.n) L.push({ key: "unres", text: `${plural(e.unresolved.n, "token")} with incomplete pool data`, fig: usd(e.unresolved.claimUsd), href: "#x-unresolved" });
  if (e["not-appraised"].n) L.push({ key: "na", text: `${plural(e["not-appraised"].n, "token")} with no pool data found`, fig: usd(e["not-appraised"].claimUsd), href: "#x-not-appraised" });
  if (s.beyondCap) L.push({ key: "cap", text: `${plural(s.beyondCap, "more position")} past the ${SCAN_CAP}-position scan limit (smallest first)` });
  if (s.notScanned) L.push({ key: "ns", text: `${plural(s.notScanned, "holding")} past the end of CoinGecko's balances list, not scanned` });
  if (s.cgUnpriced) L.push({ key: "unp", text: `${plural(s.cgUnpriced, "token")} CoinGecko does not price${acct ? "" : " (so far)"}`, href: "#x-unpriced" });
  if (acctErr) L.push({ key: "rent-x", text: "rent to take back: unavailable (the chain read failed)" });
  else if (!acct) L.push({ key: "rent-w", text: "checking rent and unpriced accounts…" });
  else {
    if (acct.closableCount) L.push({ key: "rent", text: `+ ${sol(acct.closableLamports)} SOL rent back if you close ${plural(acct.closableCount, "empty account")} (never added to the stamp)`, href: "#b-rent" });
    const saleRent = fraction === 1 ? s.rentBack.lamports - acct.closableLamports : 0;
    if (saleRent > 0) L.push({ key: "rent-sale", text: `+ ${sol(saleRent)} SOL more when selling all of a token also closes its account` });
  }
  return L;
}

const BADGE = (r: Row, pending: Set<string>, fraction: number): { text: string; cls: string } | null => {
  const a = r.a;
  if (a.exitAsset) return { text: "already landed", cls: "ok" };
  if (a.bucket === "stuck") return null; // the reason says it
  if (pending.has(r.pos.mint)) return { text: "checking against live routes…", cls: "checking" };
  if (a.routeBadge === "route-checked") {
    if (a.errorVsQuote !== undefined && a.errorVsQuote !== null) {
      const ok = Math.abs(a.errorVsQuote) <= ROUTE_DISAGREE;
      const t = ok ? (Math.abs(a.errorVsQuote) < 0.0005 ? "matches the live quote" : `live quote within ${pct(Math.abs(a.errorVsQuote))}`) : `live quote differs by ${pct(Math.abs(a.errorVsQuote))}`;
      return { text: fraction < 1 ? `${t} (checked at 100%)` : t, cls: ok ? "ok" : "" };
    }
    return { text: "checked against a live quote", cls: "ok" };
  }
  if (a.routeBadge === "checking") return { text: "checking against live routes…", cls: "checking" };
  if (a.routeBadge === "route check unavailable") return { text: "live quote unavailable", cls: "" };
  return a.eligible ? { text: "not yet checked against a live quote", cls: "" } : null;
};

function whyText(r: Row): string {
  const a = r.a;
  if (a.exitAsset) return "";
  if (a.bucket === "stuck") return a.stuckReason ?? "can't be sold";
  if (a.eligible) {
    if (a.haircut !== null && Math.abs(a.haircut) < 0.0005) return "matches CoinGecko's price"; // would print "0.0%"
    if (a.haircut !== null && a.haircut < 0) return `${pct(-a.haircut)} above CoinGecko`;
    if (a.thinLabel === "almost nothing lands") return `almost nothing lands — loses ${pct(a.haircut, 0)}`;
    return `loses ${pct(a.haircut, a.haircut !== null && a.haircut < 0.1 ? 1 : 0)}`;
  }
  switch (a.excludedReason) {
    case "dust":
      return "too small: under $1 would land";
    case "unpriced":
      return "CoinGecko does not price it";
    case "unresolved":
      return "pool data incomplete";
    case "model-invalid":
      return "pool kind the model failed its accuracy test on";
    case "route-only":
      return "no CoinGecko pool; Jupiter has a route";
    case "route-disagrees":
      return "pool maths and live quote disagree";
    case "pool-above-price":
      return "pool price over 10% above CoinGecko's";
    case "not-appraised":
      return "no pool data found";
    case "other-quote":
      return "pools pay out in another token";
    default:
      return "";
  }
}

function Buckets({ view, scan, pending, fraction, address, acct, acctErr }: { view: SlipView; scan: Scan; pending: Set<string>; fraction: number; address: string; acct: AccountsResp | null; acctErr: string | null }) {
  const by = (f: (r: Row) => boolean) => view.rows.filter(f).sort((x, y) => (y.a.claimUsd || y.pos.claimUsd || 0) - (x.a.claimUsd || x.pos.claimUsd || 0));
  const landed = by((r) => r.a.exitAsset && r.a.eligible);
  const sellable = by((r) => r.a.eligible && r.a.bucket === "sellable");
  const thin = by((r) => r.a.eligible && r.a.bucket === "thin");
  const stuck = by((r) => r.a.bucket === "stuck");
  const ex = (k: string) => by((r) => !r.a.eligible && r.a.excludedReason === k);
  const s = view.summary;
  const gate = `Watch-only: connect ${short(address)} to act`;
  return (
    <div className="buckets">
      {/* a2a judge r04: the heading counts and sums the long-tail rows only, so the two bucket headings add up to the
          struck figure; SOL/USDC/USDT are still listed here, named in the note with their own total */}
      <Bucket
        id="b-sellable"
        title="Sells fine"
        count={sellable.length}
        sum={s.buckets.sellable.claimUsd}
        note={`Loses 5% or less. The figure beside each heading is CoinGecko's price × balance for those tokens.${landed.length ? ` Also listed: ${landed.map((r) => r.pos.symbol || short(r.pos.mint)).join(", ")} (${usd(s.landedAlready.usd)}), already landed and not in that figure.` : ""} Open any row to see its pool and sell it.`}
        rows={[...landed, ...sellable]}
        {...{ pending, fraction, scan, gate }}
      />
      <Bucket id="b-thin" title="Sells for less" count={thin.length} sum={s.buckets.thin.claimUsd} note="Every row says what it loses against CoinGecko's price. Open a row to see its pool and sell it." rows={thin} {...{ pending, fraction, scan, gate }} />
      <Bucket id="b-stuck" title="Can't be sold" count={stuck.length} sum={s.buckets.stuck.claimUsd} note="By mechanism: no route at this size right now, no pool data and no route found, or cannot be transferred or sold." rows={stuck} {...{ pending, fraction, scan, gate }} />
      <section className="bucket" id="b-rent">
        <h2>
          SOL deposits you can take back{" "}
          <span className="num">{acct ? `${sol(acct.closableLamports)} SOL · ${acct.closableCount} accounts` : acctErr ? "unavailable" : "reading…"}</span>
        </h2>
        <p>Every token account holds a small SOL deposit (Solana calls it rent); closing an empty one returns it to you.</p>
        {acct ? (
          <p className="muted" style={{ fontSize: 15 }}>
            {acct.totalAccounts} token accounts read from the chain at {utc(acct.readAt)}; {acct.emptiesTotal} empty
            {acct.emptiesTotal > acct.closableCount ? `, ${acct.emptiesTotal - acct.closableCount} of them not closable (reason listed)` : ""}
            {acct.emptiesTotal > acct.empties.length ? ` · list shows ${acct.empties.length}, +${acct.emptiesTotal - acct.empties.length} more` : ""}.
          </p>
        ) : acctErr ? (
          <p>The RPC read failed: {acctErr}</p>
        ) : null}
        {acct && acct.empties.some((e) => !e.closable) ? (
          <details className="more">
            <summary>Empty accounts that cannot be closed</summary>
            <ul className="ledger">
              {acct.empties
                .filter((e) => !e.closable)
                .map((e) => (
                  <li key={e.account}>
                    <span className="data">{short(e.account, 6)}</span>
                    <span>{e.reason}</span>
                  </li>
                ))}
            </ul>
          </details>
        ) : null}
      </section>
      <section className="bucket" id="b-excluded">
        <h2>
          Left out, token by token <span className="num">{view.rows.filter((r) => !r.a.eligible && r.a.bucket !== "stuck").length} positions</span>
        </h2>
        <p>Each group has its own line on the slip above. None of these is inside the crossed-out price or the stamp.</p>
        {(
          [
            ["x-dust", "Too small (under $1 would land)", ex("dust")],
            ["x-route-only", "Only a live swap quote can price these", [...ex("route-only"), ...ex("model-invalid")]],
            ["x-route-disagrees", "Live quote and pool maths disagree", ex("route-disagrees")],
            ["x-other-quote", "Sell only into another token", ex("other-quote")],
            ["x-pool-above-price", "Pool price far above CoinGecko's", ex("pool-above-price")],
            ["x-unresolved", "Pool data incomplete", ex("unresolved")],
            ["x-not-appraised", "No pool data found", ex("not-appraised")],
            ["x-unpriced", "CoinGecko does not price", ex("unpriced")],
          ] as [string, string, Row[]][]
        )
          .filter(([, , rows]) => rows.length)
          .map(([id, title, rows]) => (
            <details key={id} id={id} className="more">
              <summary>
                {title} <span className="num muted">({rows.length})</span>
              </summary>
              <RowList rows={rows} {...{ pending, fraction, scan, gate }} />
            </details>
          ))}
      </section>
    </div>
  );
}

function Bucket({ id, title, count, sum, note, rows, pending, fraction, scan, gate }: { id: string; title: string; count: number; sum: number; note: string; rows: Row[]; pending: Set<string>; fraction: number; scan: Scan; gate: string }) {
  return (
    <section className="bucket" id={id}>
      <h2>
        {title}{" "}
        <span className="num">
          {count} · {usd(sum)}
        </span>
      </h2>
      <p>{note}</p>
      {rows.length ? <RowList rows={rows} {...{ pending, fraction, scan, gate }} /> : <p className="muted">none</p>}
    </section>
  );
}

function RowList({ rows, pending, fraction, scan, gate }: { rows: Row[]; pending: Set<string>; fraction: number; scan: Scan; gate: string }) {
  const [n, setN] = useState(ROW_PAGE);
  return (
    <>
      <ul className="rows">
        {rows.slice(0, n).map((r) => (
          <PositionRow key={r.pos.mint} r={r} pending={pending} fraction={fraction} scan={scan} gate={gate} />
        ))}
      </ul>
      {rows.length > n ? (
        <button type="button" className="btn ghost small" style={{ marginTop: 8 }} onClick={() => setN(n + 50)}>
          Show {Math.min(50, rows.length - n)} more of {rows.length - n}
        </button>
      ) : null}
    </>
  );
}

function PositionRow({ r, pending, fraction, scan }: { r: Row; pending: Set<string>; fraction: number; scan: Scan; gate: string }) {
  const { pos, a } = r;
  const b = BADGE(r, pending, fraction);
  const claim = a.claimUsd || (pos.claimUsd ?? 0) * (a.exitAsset ? 1 : fraction);
  const pool = a.pool;
  const symOf = (m: string) => (m === pos.mint ? pos.symbol : m.startsWith("So1111") ? "SOL" : m.startsWith("EPjFW") ? "USDC" : m.startsWith("Es9vM") ? "USDT" : short(m));
  const q = a.quote;
  const routeOut = q && q.status === "ok" && q.outRaw ? Number(q.outRaw) / 10 ** q.outDecimals : null;
  return (
    <li className="row">
      <details>
        <summary>
          <span className="tok">
            <strong>{pos.symbol || short(pos.mint)}</strong> <span className="muted">{amount(pos.balance * (a.exitAsset ? 1 : fraction))}</span>
            <span className="mint">{short(pos.mint, 5)}</span>
          </span>
          <span className={`cell-claim${a.eligible && claim > 0 && (a.netUsd >= claim || usd(a.netUsd) === usd(claim)) ? " not-over" : ""}`} title="CoinGecko price × amount">
            {a.exitAsset ? "" : claim ? usd(claim) : "—"}
          </span>
          <span className="cell-lands">{a.eligible ? usd(a.netUsd) : a.bucket === "stuck" ? "$0.00" : a.excludedReason === "dust" ? `≤ ${usd(a.netUsd)}` : "—"}</span>
          <span className="cell-why">
            {whyText(r)} {b ? <span className={`badge ${b.cls}`}>{b.text}</span> : null}
          </span>
        </summary>
        <div className="drawer">
          <dl>
            <dt>Token</dt>
            <dd>
              {pos.name} <span className="data">{short(pos.mint, 6)}</span> <CopyButton text={pos.mint} label={`Copy ${pos.symbol} mint`} />
            </dd>
            {pool ? (
              <>
                <dt>Pool used</dt>
                <dd>
                  <a href={`https://www.geckoterminal.com/solana/pools/${pool.address}?utm_source=landed&utm_medium=referral`} target="_blank" rel="noopener">
                    {pool.name ?? short(pool.address)}
                  </a>{" "}
                  on {pool.dex}
                </dd>
                <dt>Pool kind</dt>
                <dd>
                  {pool.dexClass === "cpmm" ? "constant product" : pool.dexClass === "clmm" ? "concentrated liquidity" : pool.dexClass === "bin" ? "liquidity bins (DLMM)" : pool.dexClass === "curve" ? "launch bonding curve" : "unknown"}
                  {a.classVerdict ? ` · ${a.classVerdict === "valid" ? "passed" : "failed"} the accuracy test for this kind` : ""}
                </dd>
                <dt>Fee</dt>
                <dd className="data">
                  {pool.feePct !== null ? `${pool.feePct}%` : "unknown"} {pool.feeSource ? `(${pool.feeSource === "onchain" ? "read on-chain" : pool.feeSource === "dex-default" ? "the exchange's published default" : "CoinGecko"})` : ""}
                </dd>
                <dt>In the pool</dt>
                <dd className="data">
                  {amount(pool.baseReserve)} {symOf(pool.baseMint)} / {amount(pool.quoteReserve)} {symOf(pool.quoteMint)} · {usd(pool.reserveUsd)}
                </dd>
              </>
            ) : null}
            {a.outAmountFull !== null ? (
              <>
                <dt>Pool maths, selling all</dt>
                <dd className="data">
                  {amount(a.outAmountFull)} {a.outputLabel}
                </dd>
              </>
            ) : null}
            {q ? (
              <>
                <dt>Jupiter live quote, all</dt>
                <dd className="data">
                  {q.status === "ok" ? `${amount(routeOut)} ${a.outputLabel ?? ""}` : q.status === "no-route" ? "no route found" : "unavailable"}
                  {a.errorVsQuote !== undefined && a.errorVsQuote !== null ? ` · pool maths ${signedPct(a.errorVsQuote)} vs the quote` : ""}
                </dd>
              </>
            ) : null}
            {pos.lastTradeAt ? (
              <>
                <dt>Last trade</dt>
                <dd className="data">{utc(new Date(pos.lastTradeAt * 1000).toISOString())}</dd>
              </>
            ) : null}
          </dl>
          <details>
            <summary>Sources</summary>
            <ul className="ledger" style={{ fontSize: 14 }}>
              <li>
                <span>CoinGecko /onchain/wallets/&#123;address&#125;/balances (price, balance)</span>
                <span className="num">{utc(scan.fetchedAt)}</span>
              </li>
              {pool ? (
                <li>
                  <span>CoinGecko /onchain/networks/solana/tokens/multi + pools/multi (pool, reserves, spot)</span>
                  <span className="num">{utc(scan.fetchedAt)}</span>
                </li>
              ) : null}
              {q ? (
                <li>
                  <span>Jupiter /quote (route check, full balance)</span>
                  <span className="num">{utc(q.fetchedAt)}</span>
                </li>
              ) : null}
            </ul>
          </details>
          {!a.exitAsset ? (
            <SellAction
              mint={pos.mint}
              symbol={pos.symbol || short(pos.mint)}
              fraction={fraction}
              sellable={canSellRow(a)}
              why={a.bucket === "stuck" ? `Can't be sold: ${a.stuckReason ?? "no route"}.` : !a.outputMint ? "No pool into SOL, USDC or USDT: nothing to sell it into here." : undefined}
            />
          ) : null}
        </div>
      </details>
    </li>
  );
}

function Rail({ address, scan, view, fraction, setFraction, acct, acctErr, jupCalls, pendingN, paintMs, routesDoneMs, deepen }: { address: string; scan: Scan | null; view: SlipView | null; fraction: number; setFraction: (f: number) => void; acct: AccountsResp | null; acctErr: string | null; jupCalls: number; pendingN: number; paintMs: number | null; routesDoneMs: number | null; deepen: string }) {
  const rc = view?.summary.routeChecked;
  const v = Math.round(fraction * 100);
  return (
    <aside className="rail" id="act" aria-label="Controls">
      <WalletCard address={address} />
      <section className="card">
        <h2>
          <label htmlFor="sell-frac">Sell how much of each token</label>
        </h2>
        <div className="slider-row">
          <input
            id="sell-frac"
            type="range"
            min={5}
            max={100}
            step={5}
            value={v}
            style={{ ["--pct" as string]: `${((v - 5) / 95) * 100}%` }}
            onChange={(e) => setFraction(Number(e.target.value) / 100)}
            aria-valuetext={`${v}% of each token`}
            disabled={!view}
          />
          <output htmlFor="sell-frac">{v}%</output>
        </div>
        <p>Selling in pieces into the same pool lands about the same total. It only helps if the pool refills between sales.</p>
        <p className="muted" style={{ fontSize: 14 }}>
          The model recomputes here from the fetched pools; moving this sends no quote.
        </p>
      </section>
      <section className="card">
        <h2>Reclaim</h2>
        <p>
          {acct ? (
            <>
              <span className="num">{acct.closableCount}</span> empty token accounts each still hold a small SOL deposit. Closing them gives back about{" "}
              <span className="num">{sol(acct.closableLamports)} SOL</span>
              {view?.solPriceUsd ? (
                <>
                  {" "}
                  (<span className="num">{usd((acct.closableLamports / 1e9) * view.solPriceUsd)}</span> at CoinGecko&rsquo;s SOL price)
                </>
              ) : null}
              . This cannot touch any token you still hold.
            </>
          ) : acctErr ? (
            "Rent check unavailable: the RPC read failed."
          ) : (
            "checking rent and unpriced accounts…"
          )}
        </p>
        <ReclaimAction count={acct ? acct.closableCount : null} />
      </section>
      <section className="card">
        <h2>This scan</h2>
        <ul className="ledger scan-facts">
          <li>
            <span>slip on screen after</span>
            <span className="num">{paintMs !== null ? `${(paintMs / 1000).toFixed(1)} s` : "…"}</span>
          </li>
          <li>
            <span>checked against live sale quotes (Jupiter)</span>
            <span className="num">{rc ? `${rc.n} of ${rc.of}` : "…"}</span>
          </li>
          <li>
            <span>{scan?.cached ? "new CoinGecko calls" : "CoinGecko calls"}</span>
            <span className="num">{scan ? scan.meter.calls : "…"}</span>
          </li>
          {scan?.cached ? (
            <li>
              <span>calls in all (this slip was scanned under 10 min ago and reused)</span>
              <span className="num">{scan.originalCalls ?? "?"}</span>
            </li>
          ) : null}
        </ul>
        <details className="scan-more">
          <summary>More about this scan</summary>
          <ul className="ledger scan-facts">
          <li>
            <span>{pendingN ? `${pendingN} quotes still running` : "all quotes back after"}</span>
            <span className="num">{pendingN ? "" : routesDoneMs !== null ? `${(routesDoneMs / 1000).toFixed(1)} s` : jupCalls ? "…" : "—"}</span>
          </li>
          <li>
            <span>deeper pool search (top tokens)</span>
            <span className="num">{deepen === "pending" ? "looking…" : deepen === "done" ? "done" : "unavailable"}</span>
          </li>
          </ul>
          <p className="endpoints">
            CoinGecko endpoints: <span className="data">/onchain/wallets/{"{address}"}/balances · tokens/multi · pools/multi</span>
            {scan ? <> · fetched <span className="data">{utc(scan.fetchedAt)}</span></> : null}
          </p>
        {scan && scan.meter.entries.length ? (
          <>
            <p className="endpoints">Every CoinGecko call this visit:</p>
            <ul className="meter-list">
              {scan.meter.entries.map((m: MeterEntry, i: number) => (
                <li key={i}>
                  <span>{m.endpoint}</span>
                  <span>{m.status}</span>
                  <span>{m.ms} ms</span>
                </li>
              ))}
            </ul>
          </>
        ) : null}
        </details>
      </section>
    </aside>
  );
}


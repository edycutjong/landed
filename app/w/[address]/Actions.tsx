"use client";
// B4 — acting on the slip: connect, Sell one token, Reclaim the empty accounts, and the receipt stub.
//
// Every transaction is built by the server with the CLIs' own code (lib/sell-tx.ts → lib/build-tx.ts), then the browser
// asks /api/simulate for exactly the bytes it will hand the wallet. The Sign button reads `canSign` (lib/action-gate.ts):
// I7 (connected wallet = scanned address) and I3 (a passing simulation of these bytes, invariant check included, still
// fresh). /api/send broadcasts only bytes with a passing simulation ticket. Watch-only visitors can PREVIEW (build +
// simulate, never sign) — the Sell and Reclaim buttons themselves stay disabled with the reason beside them.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { WalletReadyState } from "@solana/wallet-adapter-base";
import { VersionedTransaction } from "@solana/web3.js";
import { actionGate, canSign, DEFAULT_SLIPPAGE_BPS, RECLAIM_APP_MAX, SLIPPAGE_CHOICES, type Gate } from "@/lib/action-gate";
import { amount, short, signedPct, sol, usd, utc } from "@/lib/format";
import type { SimulationOutcome } from "@/lib/types";

// ───────────── wire types (the routes' JSON) ─────────────
type Ticket = { exp: number; mac: string };
type Expect = Record<string, unknown> & { kind: "sell" | "reclaim" };
type SellSummary = {
  symbol: string;
  mint: string;
  owner: string;
  fraction: number;
  amountInUi: number;
  decimals: number;
  outputLabel: string | null;
  outputMint: string | null;
  outDecimals: number | null;
  modelOutRaw: string | null;
  modelOutUi: number | null;
  routeOutRaw: string | null;
  minOutRaw: string | null;
  routeLabels: string[];
  usesModelPool: boolean | null;
  modelVsRoutePct: number | null;
  routeFetchedAt: string | null;
  slippageBps: number;
  claimUsd: number | null;
  netUsd: number | null;
  haircut: number | null;
  bucket: string | null;
  pool: { address: string; dex: string; dexClass: string; reserveUsd: number | null } | null;
  priceUsd: number | null;
  outPriceUsd: number | null;
  coingeckoFetchedAt: string;
};
type SellBuild =
  | { ok: false; stage: string; plain: string; sell?: SellSummary }
  | {
      ok: true;
      tx: string;
      message: string;
      blockhash: string;
      lastValidBlockHeight: number;
      builtAt: string;
      buildMs: number;
      bytes: number;
      closesInput: boolean;
      closeSkipped: string | null;
      expect: Expect;
      ticket: Ticket;
      sell: SellSummary;
    };
type Batch = { tx: string; message: string; accounts: string[]; bytes: number; lamports: string; feeLamports: string; expect: Expect; ticket: Ticket };
type ReclaimBuild =
  | { ok: false; plain: string }
  | {
      ok: true;
      readAt: string;
      buildMs: number;
      tokenAccounts: number;
      holding: number;
      closable: number;
      closableLamports: number;
      chosen: number;
      chosenLamports: number;
      batched: number;
      batchedLamports: string;
      remaining: number;
      leftAlone: Array<{ account: string; mint: string; lamports: number; reason: string }>;
      leftAloneByReason: Record<string, number>;
      refused: Array<{ account: string; error: string }>;
      blockhash: string;
      lastValidBlockHeight: number;
      batches: Batch[];
    };
type SimResp = {
  ok: boolean;
  plain?: string;
  kind?: "sell" | "reclaim";
  simulatedAt?: string;
  ms?: number;
  slot?: number;
  unitsConsumed?: number | null;
  feeLamports?: string;
  simulation?: { ok: boolean; outcome: SimulationOutcome & { plain: string }; logsTail: string[] };
  check?: { name: "I1" | "I2"; ok: boolean; violations: string[]; received?: string; minOut?: string; debited?: string; rent?: { returned: string; locked: string }; lamportsReturned?: string; closed?: number };
  simTicket?: Ticket | null;
  /** the exact message bytes the server simulated (base64): the I3 identity guard compares it with what will be signed */
  message?: string;
};
export type ReceiptJson = {
  signature: string;
  kind: "sell" | "reclaim";
  owner: string;
  outMint: string;
  outDecimals: number;
  predictedOut: string | null;
  routeQuoteOut: string | null;
  routeMinOut: string | null;
  landedOut: string;
  landedOutUi: number;
  networkFeeLamports: number;
  ataRentLamports: number;
  rent: { locked: string; returned: string; created: string[]; closed: string[] };
  fill: boolean;
  deltaPct: number | null;
  routeDeltaPct: number | null;
  usd: { outPriceUsd: number | null; predicted: number | null; landed: number | null; priceFetchedAt: string | null };
  slot: number;
  time: string | null;
  err: unknown;
};
export type SessionReceipt = { label: string; outLabel: string; receipt: ReceiptJson; record: Record<string, unknown> };

/** The tolerance the stub's tick states: the K3 bar (|landed − predicted| ≤ 2% of predicted, output-token units). */
export const MATCH_TOLERANCE_PCT = 2;
const FRESH_MS = 55_000; // a confirmed blockhash lives ~60–90 s; the Sign button gives up a little before that

const b64ToBytes = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const bytesToB64 = (u: Uint8Array) => {
  let s = "";
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
};
const raw = (x: string | null | undefined, decimals: number | null | undefined) => (x == null || decimals == null ? null : Number(x) / 10 ** decimals);
const explorer = (sig: string) => `https://solscan.io/tx/${sig}`;

async function postJson<T>(path: string, body: unknown): Promise<T> {
  const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = (await r.json().catch(() => ({ ok: false, plain: `HTTP ${r.status}` }))) as T;
  return j;
}

// ───────────── the slippage choice (persisted per browser) ─────────────
const slipListeners = new Set<() => void>();
let slipMem: number | null = null;
const slipStore = {
  subscribe(f: () => void) {
    slipListeners.add(f);
    return () => slipListeners.delete(f);
  },
  get(): number {
    if (slipMem !== null) return slipMem;
    let v = DEFAULT_SLIPPAGE_BPS;
    try {
      const x = Number(localStorage.getItem("landed:slippageBps"));
      if (SLIPPAGE_CHOICES.includes(x as (typeof SLIPPAGE_CHOICES)[number])) v = x;
    } catch {}
    return (slipMem = v);
  },
  set(n: number) {
    slipMem = n;
    try {
      localStorage.setItem("landed:slippageBps", String(n));
    } catch {}
    slipListeners.forEach((f) => f());
  },
};
const noSubscribe = () => () => {};

// ───────────── context ─────────────
type SheetReq = { kind: "sell"; mint: string; symbol: string; fraction: number; preview: boolean } | { kind: "reclaim"; preview: boolean };
type Ctx = {
  address: string;
  gate: Gate;
  slippageBps: number;
  setSlippageBps: (n: number) => void;
  open: (s: SheetReq) => void;
  simOutcomes: ReadonlyMap<string, SimulationOutcome>;
  receipts: SessionReceipt[];
};
const ActionsCtx = createContext<Ctx | null>(null);
export const useActions = () => useContext(ActionsCtx);

export function ActionsProvider({ address, children }: { address: string; children: ReactNode }) {
  const { publicKey } = useWallet();
  const connected = publicKey?.toBase58() ?? null;
  const gate = useMemo(() => actionGate(address, connected), [address, connected]);
  const slippageBps = useSyncExternalStore(slipStore.subscribe, slipStore.get, () => DEFAULT_SLIPPAGE_BPS);
  const setSlippageBps = useCallback((n: number) => slipStore.set(n), []);
  const [sheet, setSheet] = useState<SheetReq | null>(null);
  const [simOutcomes, setSimOutcomes] = useState<ReadonlyMap<string, SimulationOutcome>>(() => new Map());
  const [receipts, setReceipts] = useState<SessionReceipt[]>([]);
  const noteOutcome = useCallback((mint: string, o: SimulationOutcome) => {
    if (o.kind !== "token-specific") return; // only the token's own refusal changes the row (Stuck: cannot be transferred or sold)
    setSimOutcomes((m) => new Map(m).set(mint, { kind: o.kind, message: o.message }));
  }, []);
  const addReceipt = useCallback((r: SessionReceipt) => setReceipts((xs) => [r, ...xs]), []);
  const value = useMemo<Ctx>(() => ({ address, gate, slippageBps, setSlippageBps, open: setSheet, simOutcomes, receipts }), [address, gate, slippageBps, setSlippageBps, simOutcomes, receipts]);
  return (
    <ActionsCtx.Provider value={value}>
      {children}
      {sheet ? (
        <Sheet onClose={() => setSheet(null)} title={sheet.kind === "sell" ? `${sheet.preview ? "Preview: sell" : "Sell"} ${sheet.fraction < 1 ? `${Math.round(sheet.fraction * 100)}% of ` : ""}${sheet.symbol}` : sheet.preview ? "Preview: reclaim deposits" : "Reclaim deposits"}>
          {sheet.kind === "sell" ? (
            <SellFlow req={sheet} ctx={value} noteOutcome={noteOutcome} addReceipt={addReceipt} />
          ) : (
            <ReclaimFlow preview={sheet.preview} ctx={value} addReceipt={addReceipt} />
          )}
        </Sheet>
      ) : null}
    </ActionsCtx.Provider>
  );
}

// ───────────── the dialog ─────────────
function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    // no close() in a cleanup: it fires "close" → onClose, which would unmount a sheet that is re-mounting
  }, []);
  return (
    <dialog ref={ref} className="sheet" aria-labelledby="sheet-title" onClose={onClose} onCancel={(e) => {
        // Esc: let the dialog close itself (that restores focus); its "close" event then unmounts it
        e.preventDefault();
        ref.current?.close();
      }}>
      <div className="sheet-head">
        <h2 id="sheet-title">{title}</h2>
        <button type="button" className="sheet-x" aria-label="Close" onClick={() => (ref.current?.open ? ref.current.close() : onClose())}>
          ×
        </button>
      </div>
      <div className="sheet-body">{children}</div>
    </dialog>
  );
}

type StepState = "todo" | "run" | "ok" | "fail";
/** Once the receipt prints, the five checks fold into one line so the receipt is the whole view. */
function StepsWrap({ done, children }: { done: boolean; children: ReactNode }) {
  if (!done) return <>{children}</>;
  return (
    <details className="steps-done">
      <summary>All five checks passed before you signed</summary>
      {children}
    </details>
  );
}
function Steps({ steps }: { steps: Array<{ k: string; s: StepState; v?: ReactNode }> }) {
  return (
    <ol className="steps" aria-live="polite">
      {steps.map((x) => (
        <li key={x.k} className={`step ${x.s}`}>
          <span className="step-dot" aria-hidden="true" />
          <span className="step-k">{x.k}</span>
          <span className="step-v">{x.s === "run" ? "…" : x.v}</span>
          <span className="sr-only">{x.s === "ok" ? "done" : x.s === "fail" ? "failed" : x.s === "run" ? "running" : "waiting"}</span>
        </li>
      ))}
    </ol>
  );
}

function useCountdown(until: number | null) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (until === null) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [until]);
  return until === null ? null : Math.max(0, Math.ceil((until - now) / 1000));
}

function Slippage({ value, onChange, disabled }: { value: number; onChange: (n: number) => void; disabled?: boolean }) {
  return (
    <fieldset className="slippage" disabled={disabled}>
      <legend>Worst price you&rsquo;ll accept (slippage)</legend>
      <div className="seg">
        {SLIPPAGE_CHOICES.map((b) => (
          <label key={b} className={b === value ? "on" : ""}>
            <input type="radio" name="slippage" value={b} checked={b === value} onChange={() => onChange(b)} />
            {b / 100}%
          </label>
        ))}
      </div>
      <p className="hint">If the price moves more than this before the sale lands, it cancels and you keep your tokens (only the network fee is spent). Changing it asks for a new quote.</p>
    </fieldset>
  );
}

// ───────────── signing (shared by Sell and Reclaim) ─────────────
type Sent = { signature: string; resimulated: boolean };
function useSigner() {
  const { signTransaction, wallet } = useWallet();
  return useCallback(
    async (txB64: string, message: string, expect: Expect, ticket: Ticket, simTicket: Ticket): Promise<Sent> => {
      if (!signTransaction) throw new Error("This wallet cannot sign transactions here.");
      const versions = wallet?.adapter.supportedTransactionVersions;
      if (versions && !versions.has(0)) throw new Error("This wallet does not sign version-0 transactions.");
      const tx = VersionedTransaction.deserialize(b64ToBytes(txB64));
      const signed = await signTransaction(tx);
      const r = await postJson<{ ok: boolean; signature?: string; resimulated?: boolean; plain?: string }>("/api/send", {
        tx: bytesToB64(signed.serialize()),
        message,
        expect,
        ticket,
        simTicket,
      });
      if (!r.ok || !r.signature) throw new Error(r.plain ?? "The transaction was not sent.");
      return { signature: r.signature, resimulated: !!r.resimulated };
    },
    [signTransaction, wallet],
  );
}

/** One wallet prompt for several transactions (a2a r03: five Reclaim batches share one blockhash, ~55 s, and one
 * prompt per batch could outlive it). Each signed transaction still goes through /api/send's ticket + simulation checks
 * on its own; a refusal for one does not stop the others. Null when the wallet cannot sign several at once. */
type BatchItem = { tx: string; message: string; expect: Expect; ticket: Ticket; simTicket: Ticket };
function useSignAll() {
  const { signAllTransactions, wallet } = useWallet();
  const run = useCallback(
    async (items: BatchItem[]): Promise<Array<Sent | { error: string }>> => {
      if (!signAllTransactions) throw new Error("This wallet cannot sign several transactions at once.");
      const versions = wallet?.adapter.supportedTransactionVersions;
      if (versions && !versions.has(0)) throw new Error("This wallet does not sign version-0 transactions.");
      const signed = await signAllTransactions(items.map((it) => VersionedTransaction.deserialize(b64ToBytes(it.tx))));
      if (signed.length !== items.length) throw new Error(`The wallet returned ${signed.length} signed transactions for ${items.length} batches; nothing was sent.`);
      const out: Array<Sent | { error: string }> = [];
      for (let k = 0; k < items.length; k++) {
        const it = items[k];
        const r = await postJson<{ ok: boolean; signature?: string; resimulated?: boolean; plain?: string }>("/api/send", {
          tx: bytesToB64(signed[k].serialize()),
          message: it.message,
          expect: it.expect,
          ticket: it.ticket,
          simTicket: it.simTicket,
        });
        out.push(r.ok && r.signature ? { signature: r.signature, resimulated: !!r.resimulated } : { error: r.plain ?? "The transaction was not sent." });
      }
      return out;
    },
    [signAllTransactions, wallet],
  );
  return signAllTransactions ? run : null;
}

async function pollReceipt(body: { signature: string; message: string; expect: Expect; ticket: Ticket; lastValidBlockHeight: number }, onTick: (s: string) => void) {
  const t0 = Date.now();
  for (;;) {
    const r = await postJson<{ status: string; plain?: string; receipt?: ReceiptJson }>("/api/receipt", body).catch(() => ({ status: "pending" }) as { status: string; plain?: string; receipt?: ReceiptJson });
    if (r.status === "landed" || r.status === "failed" || r.status === "never-landed" || r.status === "error") return r;
    onTick(`waiting for the network · ${Math.round((Date.now() - t0) / 1000)} s`);
    await new Promise((res) => setTimeout(res, 1500));
    if (Date.now() - t0 > 180_000) return { status: "error", plain: "No confirmation after 3 minutes. Check the explorer link; the receipt can be produced later with scripts/receipt.ts." };
  }
}

// ───────────── Sell ─────────────
type SellProps = { req: Extract<SheetReq, { kind: "sell" }>; ctx: Ctx; noteOutcome: (mint: string, o: SimulationOutcome) => void; addReceipt: (r: SessionReceipt) => void };
function SellFlow(p: SellProps) {
  const [nonce, setNonce] = useState(0); // a new quote = a fresh run (remount), never a half-reset one
  return <SellRun key={`${p.ctx.slippageBps}:${nonce}`} {...p} refresh={() => setNonce((n) => n + 1)} />;
}

function SellRun({ req, ctx, noteOutcome, addReceipt, refresh }: SellProps & { refresh: () => void }) {
  const sign = useSigner();
  const [b, setB] = useState<SellBuild | null>(null);
  const [sim, setSim] = useState<SimResp | null>(null);
  const [phase, setPhase] = useState<"build" | "sim" | "ready" | "signing" | "sending" | "confirming" | "done" | "error">("build");
  const [msg, setMsg] = useState<string | null>(null);
  const [rc, setRc] = useState<ReceiptJson | null>(null);
  const [sent, setSent] = useState<Sent | null>(null);
  const [builtAt, setBuiltAt] = useState<number | null>(null);
  const { slippageBps, setSlippageBps } = ctx;

  useEffect(() => {
    let live = true;
    (async () => {
      const built = await postJson<SellBuild>("/api/sell/build", { owner: ctx.address, mint: req.mint, fraction: req.fraction, slippageBps });
      if (!live) return;
      setB(built);
      if (!built.ok) {
        setPhase("error");
        return;
      }
      setBuiltAt(Date.now());
      setPhase("sim");
      const s = await postJson<SimResp>("/api/simulate", { tx: built.tx, expect: built.expect, ticket: built.ticket });
      if (!live) return;
      setSim(s);
      if (s.simulation) noteOutcome(req.mint, s.simulation.outcome);
      setPhase(s.ok ? "ready" : "error");
    })().catch((e) => live && (setMsg((e as Error).message), setPhase("error")));
    return () => {
      live = false;
    };
  }, [ctx.address, req.mint, req.fraction, slippageBps, noteOutcome]);

  const expiresAt = builtAt !== null && b?.ok ? builtAt + FRESH_MS : null;
  const left = useCountdown(phase === "ready" ? expiresAt : null);
  const verdict = canSign({
    gate: ctx.gate,
    messageB64: b?.ok ? b.message : null,
    sim: b?.ok && sim?.ok !== undefined ? { messageB64: sim.message ?? "", ok: !!sim.simulation?.ok, checkOk: !!sim.check?.ok } : null,
    expiresAt,
    busy: phase !== "ready",
  });

  const s = b?.sell;
  const outL = s?.outputLabel ?? "";
  const route = raw(s?.routeOutRaw, s?.outDecimals);
  const minOut = raw(s?.minOutRaw, s?.outDecimals);
  const received = raw(sim?.check?.received, s?.outDecimals);
  const rentBack = b?.ok && b.closesInput && sim?.check?.rent ? Number(sim.check.rent.returned) : null;

  const onSign = async () => {
    if (!b?.ok || !sim?.simTicket || !verdict.ok) return;
    setMsg(null);
    setPhase("signing");
    try {
      const st = await sign(b.tx, b.message, b.expect, b.ticket, sim.simTicket);
      setSent(st);
      setPhase("confirming");
      const r = await pollReceipt({ signature: st.signature, message: b.message, expect: b.expect, ticket: b.ticket, lastValidBlockHeight: b.lastValidBlockHeight }, setMsg);
      if (r.receipt) {
        setRc(r.receipt);
        addReceipt({
          label: `${b.sell.symbol} → ${outL}`,
          outLabel: outL,
          receipt: r.receipt,
          record: appRecord(b, sim, st, r.receipt),
        });
      }
      setMsg(r.status === "landed" ? null : (r.plain ?? (r.status === "failed" ? "The transaction failed on chain: nothing was sold; only the network fee was spent." : null)));
      setPhase(r.status === "landed" ? "done" : "error");
    } catch (e) {
      setMsg((e as Error).message);
      setPhase("ready");
    }
  };

  return (
    <div className="flow">
      {s ? (
        <p className="plain">
          You send <strong className="num">{amount(s.amountInUi)} {s.symbol}</strong>. Expected to receive about{" "}
          <strong className="num">
            {amount(s.modelOutUi)} {outL}
          </strong>
          {minOut !== null ? (
            <>
              . Worst case{" "}
              <strong className="num">
                {amount(minOut)} {outL}
              </strong>
            </>
          ) : null}
          .
          {b?.ok && b.closesInput ? (
            <>
              {" "}
              It also closes this token&rsquo;s account, so its SOL deposit comes back{rentBack !== null ? (
                <>
                  : <strong className="num">{sol(rentBack, 5)} SOL</strong>
                </>
              ) : null}
              .
            </>
          ) : null}
        </p>
      ) : (
        <p className="plain muted">Re-pricing this token from its pools and asking Jupiter for one route at this size…</p>
      )}
      {sim?.ok && received !== null && s ? (
        <p className="plain sim-says">
          The simulation, run on Solana just now, says you would receive{" "}
          <strong className="num">
            {amount(received)} {outL}
          </strong>
          . Only {s.symbol} leaves your wallet, plus a network fee of at most <span className="num">{sol(Number(sim.feeLamports ?? 0), 6)} SOL</span>.
        </p>
      ) : null}
      {b?.ok && b.closeSkipped ? (
        <p className="hint">
          The emptied token account stays open ({b.closeSkipped.startsWith("closing") ? "closing it in the same transaction would fail" : "it did not fit in this transaction"}); Reclaim can close it later.
        </p>
      ) : null}

      <StepsWrap done={!!rc}>
      <Steps
        steps={[
          { k: "Pools re-read from CoinGecko", s: !b ? "run" : s ? "ok" : "fail", v: s ? `${utc(s.coingeckoFetchedAt).slice(11, 19)} UTC${s.pool ? ` · ${s.pool.dex}` : ""}` : null },
          {
            k: "Live Jupiter quote for this amount",
            s: !b ? "run" : route !== null ? "ok" : "fail",
            v: route !== null ? `${amount(route)} ${outL}${s?.modelVsRoutePct != null ? ` · our pool maths ${signedPct(s.modelVsRoutePct / 100, 2)} from it` : ""}` : b && !b.ok ? "none" : null,
          },
          { k: "Transaction built", s: !b ? "run" : b.ok ? "ok" : "fail", v: b?.ok ? <>one swap through Jupiter, no fee to this app <span className="tech">technical: a v0 transaction, {b.bytes} bytes</span></> : b ? "no" : null },
          {
            k: "Simulated on Solana mainnet",
            s: phase === "build" ? "todo" : phase === "sim" ? "run" : sim?.simulation?.ok ? "ok" : sim ? "fail" : "todo",
            v: sim?.simulation?.ok ? <>would succeed if signed now <span className="tech">slot {sim.slot} · {sim.unitsConsumed} compute units</span></> : (sim?.simulation?.outcome.plain ?? sim?.plain ?? null),
          },
          {
            k: "Safety check on the simulated balances",
            s: !sim ? (phase === "sim" ? "run" : "todo") : sim.check?.ok ? "ok" : "fail",
            v: sim?.check?.ok ? `you receive ${amount(received)} ${outL}, at least the worst case; no other token leaves and nothing is handed over` : sim?.check ? sim.check.violations.join("; ") : null,
          },
        ]}
      />
      </StepsWrap>

      {b && !b.ok ? (
        <p className="failure" role="alert">
          {b.plain}
        </p>
      ) : null}
      {msg && phase !== "confirming" ? (
        <p className="failure" role="alert">
          {msg}
        </p>
      ) : null}
      {sim && !sim.ok && sim.simulation?.outcome.kind === "token-specific" ? (
        <p className="hint">This token itself refuses to move, so the slip now lists it under &ldquo;Can&rsquo;t be sold&rdquo;.</p>
      ) : null}

      {rc ? null : <Slippage value={slippageBps} onChange={setSlippageBps} disabled={phase === "signing" || phase === "confirming"} />}

      {rc ? (
        <ReceiptCard receipt={rc} outLabel={outL} predictedLabel="we predicted" resimulated={sent?.resimulated} record={appRecord(b as Extract<SellBuild, { ok: true }>, sim!, sent!, rc)} claimUsd={s?.claimUsd} outPriceUsd={s?.outPriceUsd} symbol={s?.symbol} />
      ) : (
        <div className="sign-row">
          {req.preview || !ctx.gate.canAct ? (
            <p className="gate">{ctx.gate.canAct ? "Preview only: nothing is signed." : `${ctx.gate.text}. This preview builds and simulates the sale; nothing is signed.`}</p>
          ) : (
            <>
              <button type="button" className="btn sell" disabled={!verdict.ok} onClick={onSign} aria-describedby="sign-why">
                {phase === "signing" ? "Waiting for your wallet…" : phase === "confirming" ? "Sent: confirming…" : `Sign and sell`}
              </button>
              <span className="gate" id="sign-why">
                {phase === "confirming"
                  ? msg
                  : verdict.ok
                    ? `Valid for ${left ?? "…"} s`
                    : verdict.why === "working"
                      ? phase === "build" || phase === "sim"
                        ? "simulating before you can sign"
                        : "finishing…"
                      : verdict.why}
              </span>
            </>
          )}
          {(left === 0 || phase === "error") && phase !== "confirming" ? (
            <button type="button" className="btn ghost small" onClick={refresh}>
              Refresh the quote
            </button>
          ) : null}
        </div>
      )}
      {sent && !rc ? (
        <p className="hint">
          Signature{" "}
          <a href={explorer(sent.signature)} target="_blank" rel="noopener">
            {short(sent.signature, 8)} ↗
          </a>
        </p>
      ) : null}
    </div>
  );
}

function appRecord(b: Extract<SellBuild, { ok: true }>, sim: SimResp, sent: Sent, receipt: ReceiptJson): Record<string, unknown> {
  // shaped like a scripts/sell-cli.ts plan file, so `scripts/receipt.ts <sig> --prediction <this file>` reproduces it
  const s = b.sell;
  return {
    kind: "sell",
    label: "app",
    mode: "built, simulated and signed in the app",
    prediction: {
      owner: s.owner,
      mint: s.mint,
      symbol: s.symbol,
      fraction: s.fraction,
      amountInRaw: (b.expect as { maxDebit?: string }).maxDebit,
      predictedOutRaw: s.modelOutRaw,
      predictedOutUi: s.modelOutUi,
      outDecimals: s.outDecimals,
      appraisal: { outputMint: s.outputMint, outputLabel: s.outputLabel, haircut: s.haircut, bucket: s.bucket, claimUsd: s.claimUsd, netUsd: s.netUsd },
      route: { outRaw: s.routeOutRaw, minOutRaw: s.minOutRaw, slippageBps: s.slippageBps, labels: s.routeLabels, usesModelPool: s.usesModelPool, modelVsRoutePct: s.modelVsRoutePct, fetchedAt: s.routeFetchedAt },
      coingecko: { fetchedAt: s.coingeckoFetchedAt, priceUsd: s.priceUsd, outPriceUsd: s.outPriceUsd },
      pool: s.pool,
    },
    build: { builtAt: b.builtAt, blockhash: b.blockhash, lastValidBlockHeight: b.lastValidBlockHeight, bytes: b.bytes, closesInput: b.closesInput, closeSkipped: b.closeSkipped },
    simulation: { at: sim.simulatedAt, slot: sim.slot, unitsConsumed: sim.unitsConsumed, check: sim.check },
    sent: { signature: sent.signature, walletChangedTheMessage: sent.resimulated },
    receipt,
  };
}

// ───────────── Reclaim ─────────────
type ReclaimProps = { preview: boolean; ctx: Ctx; addReceipt: (r: SessionReceipt) => void };
function ReclaimFlow(p: ReclaimProps) {
  const [nonce, setNonce] = useState(0);
  return <ReclaimRun key={nonce} {...p} refresh={() => setNonce((n) => n + 1)} />;
}

function ReclaimRun({ preview, ctx, addReceipt, refresh }: ReclaimProps & { refresh: () => void }) {
  const sign = useSigner();
  const signAll = useSignAll();
  const [b, setB] = useState<ReclaimBuild | null>(null);
  const [sims, setSims] = useState<Record<number, SimResp>>({});
  const [done, setDone] = useState<Record<number, ReceiptJson | string>>({});
  const [busy, setBusy] = useState<number | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [builtAt, setBuiltAt] = useState<number | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      const built = await postJson<ReclaimBuild>("/api/reclaim/build", { owner: ctx.address });
      if (!live) return;
      setB(built);
      if (!built.ok || !built.batches.length) return;
      setBuiltAt(Date.now());
      // the browser simulates each batch's exact bytes; Sign stays off until its own simulation passed
      const out: Record<number, SimResp> = {};
      await Promise.all(
        built.batches.map(async (x, i) => {
          out[i] = await postJson<SimResp>("/api/simulate", { tx: x.tx, expect: x.expect, ticket: x.ticket });
          if (live) setSims((m) => ({ ...m, [i]: out[i] }));
        }),
      );
    })().catch((e) => live && setMsg((e as Error).message));
    return () => {
      live = false;
    };
  }, [ctx.address]);

  const expiresAt = builtAt !== null ? builtAt + FRESH_MS : null;
  const left = useCountdown(b?.ok ? expiresAt : null);
  const onSign = async (i: number) => {
    if (!b?.ok) return;
    const x = b.batches[i];
    const s = sims[i];
    if (!s?.simTicket) return;
    setBusy(i);
    setMsg(null);
    try {
      const st = await sign(x.tx, x.message, x.expect, x.ticket, s.simTicket);
      await settle(i, st);
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const settle = async (i: number, st: Sent) => {
    if (!b?.ok) return;
    const x = b.batches[i];
    const s = sims[i];
    {
      const r = await pollReceipt({ signature: st.signature, message: x.message, expect: x.expect, ticket: x.ticket, lastValidBlockHeight: b.lastValidBlockHeight }, setMsg);
      if (r.receipt) {
        setDone((d) => ({ ...d, [i]: r.receipt! }));
        addReceipt({
          label: `${x.accounts.length} empty accounts closed`,
          outLabel: "SOL",
          receipt: r.receipt,
          record: { kind: "reclaim", label: "app", mode: "built, simulated and signed in the app", owner: ctx.address, planned: x.accounts, predictedLamports: x.lamports, build: { blockhash: b.blockhash, lastValidBlockHeight: b.lastValidBlockHeight, bytes: x.bytes }, simulation: { slot: s?.slot, check: s?.check }, sent: st, receipt: r.receipt },
        });
      } else setDone((d) => ({ ...d, [i]: r.plain ?? r.status }));
      setMsg(r.status === "landed" ? null : (r.plain ?? null));
    }
  };
  /** Every batch whose own simulation passed and that is not done yet, signed with ONE wallet prompt. `busy` is left out
   * here (the button's `disabled` carries it) so the button stays on screen, reading "Signing…", while the wallet is open. */
  const ready = b?.ok
    ? b.batches
        .map((x, i) => ({ x, i, s: sims[i] }))
        .filter(({ x, i, s }) => !done[i] && !!s?.simTicket && canSign({ gate: ctx.gate, messageB64: x.message, sim: { messageB64: s.message ?? "", ok: !!s.simulation?.ok, checkOk: !!s.check?.ok }, expiresAt, busy: false }).ok)
    : [];
  const onSignAll = async () => {
    if (!b?.ok || !signAll || ready.length < 2) return;
    setBusy(-1);
    setMsg(null);
    try {
      const sent = await signAll(ready.map(({ x, s }) => ({ tx: x.tx, message: x.message, expect: x.expect, ticket: x.ticket, simTicket: s!.simTicket! })));
      await Promise.all(
        sent.map((r, k) => ("error" in r ? (setDone((d) => ({ ...d, [ready[k].i]: r.error })), Promise.resolve()) : settle(ready[k].i, r))),
      );
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  if (!b)
    return (
      <div className="flow">
        <p className="plain muted">Reading every token account of {short(ctx.address)} from Solana now, then simulating each batch of closes…</p>
      </div>
    );
  if (!b.ok)
    return (
      <div className="flow">
        <p className="failure" role="alert">
          {b.plain}
        </p>
      </div>
    );
  const back = b.batches.reduce((t, x) => t + Number(x.lamports), 0);
  const n = b.batches.reduce((t, x) => t + x.accounts.length, 0);
  const finished = Object.values(done).filter((x): x is ReceiptJson => typeof x !== "string");
  const landed = finished.filter((r) => r.fill);
  const failedOnChain = finished.filter((r) => !r.fill);
  return (
    <div className="flow">
      <p className="plain">
        Close <strong className="num">{n}</strong> empty account{n === 1 ? "" : "s"}. You get back about <strong className="num">{sol(back, 5)} SOL</strong>. This cannot touch any token you still hold.
      </p>
      {b.remaining > 0 ? (
        <p className="hint">
          This round takes the {b.batched} with the largest deposits of {b.closable} closable{b.batched < b.chosen ? ` (${b.chosen - b.batched} refused in simulation, left open)` : ""}. After these land, Reclaim again for the next {Math.min(RECLAIM_APP_MAX, b.remaining)}.
        </p>
      ) : null}
      <p className="hint">
        Every token account holds a small SOL deposit (&ldquo;rent&rdquo;). Closing an empty one returns it. Solana fits at most 26 closes in one transaction, so they go in batches: if your wallet can sign several at once, sign them all in one prompt; otherwise one batch at a time.
      </p>
      <details className="accts">
        <summary>
          <span className="accts-open">Show the accounts</span>{" "}
          Read at {utc(b.readAt).slice(11, 19)} UTC: {b.tokenAccounts} token accounts · {b.holding} hold tokens · {b.closable} empty and closable
          {b.leftAlone.length ? ` · ${b.leftAlone.length} empty but left alone` : ""}
        </summary>
        <ul className="ledger acct-list">
          {b.batches.flatMap((x) => x.accounts).map((a) => (
            <li key={a}>
              <span className="data">{short(a, 6)}</span>
              <span className="num">closes</span>
            </li>
          ))}
          {b.leftAlone.slice(0, 40).map((x) => (
            <li key={x.account}>
              <span className="data">{short(x.account, 6)}</span>
              <span className="muted">left alone: {x.reason}</span>
            </li>
          ))}
          {b.refused.map((x) => (
            <li key={x.account}>
              <span className="data">{short(x.account, 6)}</span>
              <span className="muted">refused by simulation, left open</span>
            </li>
          ))}
        </ul>
      </details>
      <ol className="batches">
        {b.batches.map((x, i) => {
          const s = sims[i];
          const d = done[i];
          const v = canSign({ gate: ctx.gate, messageB64: x.message, sim: s ? { messageB64: s.message ?? "", ok: !!s.simulation?.ok, checkOk: !!s.check?.ok } : null, expiresAt, busy: busy !== null });
          return (
            <li key={i} className="batch">
              <span className="batch-k">
                Batch {i + 1} of {b.batches.length} · {x.accounts.length} closes · <span className="num">{sol(Number(x.lamports), 5)} SOL</span>
              </span>
              <span className="batch-sim">
                {!s ? "simulating…" : s.ok ? "simulated just now: only these empty accounts close, every deposit comes back to you" : `refused: ${s.simulation?.outcome.plain ?? s.plain ?? s.check?.violations.join("; ")}`}
              </span>
              {d ? (
                typeof d === "string" ? (
                  <span className="failure">{d}</span>
                ) : (
                  <a className="batch-done" href={explorer(d.signature)} target="_blank" rel="noopener">
                    {d.fill ? `✓ ${sol(Number(d.landedOut), 5)} SOL back` : "failed on chain"} · {short(d.signature, 6)} ↗
                  </a>
                )
              ) : preview || !ctx.gate.canAct ? null : (
                <span className="batch-act">
                  <button type="button" className="btn small" disabled={!v.ok} onClick={() => onSign(i)}>
                    {busy === i ? "Signing…" : `Sign batch ${i + 1}`}
                  </button>
                  {!v.ok && v.why !== "working" ? <span className="gate">{v.why === "not simulated yet" ? "simulating first" : v.why}</span> : null}
                </span>
              )}
            </li>
          );
        })}
      </ol>
      {!b.batches.length ? <p className="hint">Nothing to close: no empty account this wallet may close.</p> : null}
      {msg ? (
        <p className="failure" role="alert">
          {msg}
        </p>
      ) : null}
      <div className="sign-row">
        {preview || !ctx.gate.canAct ? (
          <p className="gate">{ctx.gate.canAct ? "Preview only: nothing is signed." : `${ctx.gate.text}. This preview builds and simulates; nothing is signed.`}</p>
        ) : (
          <>
            {signAll && ready.length >= 2 ? (
              <button type="button" className="btn" disabled={busy !== null} onClick={onSignAll}>
                {busy === -1 ? "Signing…" : `Sign all ${ready.length} batches (one wallet prompt)`}
              </button>
            ) : null}
            <span className="gate">{left !== null && left > 0 ? `Valid for ${left} s` : left === 0 ? "expired: refresh" : ""}</span>
          </>
        )}
        {left === 0 ? (
          <button type="button" className="btn ghost small" onClick={refresh}>
            Refresh
          </button>
        ) : null}
      </div>
      {failedOnChain.length ? (
        <p className="failure" role="alert">
          {failedOnChain.length} batch{failedOnChain.length === 1 ? "" : "es"} failed on chain and closed nothing (network fee only):{" "}
          {failedOnChain.map((r, i) => (
            <span key={r.signature}>
              {i ? " · " : ""}
              <a href={explorer(r.signature)} target="_blank" rel="noopener">
                {short(r.signature, 4)} ↗
              </a>
            </span>
          ))}
        </p>
      ) : null}
      {landed.length ? (
        <ReceiptCard
          receipt={{
            ...landed[0],
            landedOut: String(landed.reduce((t, r) => t + Number(r.landedOut), 0)),
            landedOutUi: landed.reduce((t, r) => t + r.landedOutUi, 0),
            // one batch without a reading makes the total unknown, not smaller
            predictedOut: landed.every((r) => r.predictedOut != null) ? String(landed.reduce((t, r) => t + Number(r.predictedOut), 0)) : null,
            networkFeeLamports: landed.reduce((t, r) => t + r.networkFeeLamports, 0),
            deltaPct: null,
          }}
          signatures={landed.map((r) => r.signature)}
          outLabel="SOL"
          predictedLabel="deposits read before signing"
          batches={landed.length}
        />
      ) : null}
    </div>
  );
}

// ───────────── the receipt stub (the moment) ─────────────
export function matched(r: Pick<ReceiptJson, "predictedOut" | "landedOut" | "fill">): boolean | null {
  if (!r.fill || r.predictedOut == null) return null;
  const p = BigInt(r.predictedOut);
  if (p <= BigInt(0)) return null;
  const d = BigInt(r.landedOut) - p;
  return (d < BigInt(0) ? -d : d) * BigInt(100) <= BigInt(MATCH_TOLERANCE_PCT) * p;
}

export function ReceiptCard({
  receipt: r,
  outLabel,
  predictedLabel,
  resimulated,
  record,
  batches,
  claimUsd,
  outPriceUsd,
  symbol,
  signatures,
}: {
  receipt: ReceiptJson;
  outLabel: string;
  predictedLabel: string;
  resimulated?: boolean;
  record?: Record<string, unknown>;
  batches?: number;
  claimUsd?: number | null;
  outPriceUsd?: number | null;
  symbol?: string;
  signatures?: string[];
}) {
  const ok = matched(r);
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    // a block body: scrollIntoView returns a Promise in current Chromium, and an effect must not return one
    const el = ref.current;
    const calm = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (el && typeof el.scrollIntoView === "function") void el.scrollIntoView({ block: "center", behavior: calm ? "auto" : "smooth" });
  }, []);
  const pred = raw(r.predictedOut, r.outDecimals);
  const route = raw(r.routeQuoteOut, r.outDecimals);
  const delta = pred !== null && pred > 0 ? ((r.landedOutUi - pred) / pred) * 100 : null;
  const landedUsd = outPriceUsd ? r.landedOutUi * outPriceUsd : null;
  const vsClaim = claimUsd && landedUsd !== null ? landedUsd / claimUsd - 1 : null;
  const reclaim = r.kind === "reclaim";
  const lines: Array<[string, string, string?]> = [
    ...(claimUsd ? ([["CoinGecko priced it at", usd(claimUsd), "rcpt-claim"]] as Array<[string, string, string]>) : []),
    [predictedLabel, pred !== null ? `${amount(pred)} ${outLabel}` : "—"],
    ...(route !== null ? ([["Jupiter quoted", `${amount(route)} ${outLabel}`]] as Array<[string, string]>) : []),
    [reclaim ? "came back" : "landed", `${amount(r.landedOutUi)} ${outLabel}`, "landed"],
    ...(landedUsd !== null && !reclaim ? ([[`worth, at CoinGecko's ${outLabel} price`, `≈ ${usd(landedUsd)}`]] as Array<[string, string]>) : []),
    ...(delta !== null ? ([[reclaim ? "vs deposits read" : "vs our prediction", signedPct(delta / 100, 2)]] as Array<[string, string]>) : []),
    [batches && batches > 1 ? `network fees (${batches} landed transactions)` : "network fee", `${sol(r.networkFeeLamports, 6)} SOL`],
    ...(r.kind === "sell" && Number(r.rent.returned) > 0 ? ([["account deposit back", `${sol(Number(r.rent.returned), 5)} SOL`]] as Array<[string, string]>) : []),
  ];
  const download = () => {
    if (!record) return;
    const blob = new Blob([JSON.stringify(record, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `app-${r.kind}-${r.signature.slice(0, 8)}.plan.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  };
  const stamp = !r.fill
    ? reclaim
      ? "Failed on chain · nothing closed"
      : "Failed on chain · nothing sold"
    : ok === true
      ? reclaim
        ? BigInt(r.landedOut) >= BigInt(r.predictedOut ?? "0")
          ? "Deposits returned in full"
          : `Deposits returned · within ${MATCH_TOLERANCE_PCT}%`
        : (
            <>
              Matched our prediction<small> · within {MATCH_TOLERANCE_PCT}%</small>
            </>
          )
      : ok === false
        ? reclaim
          ? `Differs from the deposits read by ${signedPct(delta !== null ? delta / 100 : null, 2)}`
          : `Off our prediction by ${signedPct(delta !== null ? delta / 100 : null, 2)}`
        : "Landed";
  const subLine = [
    landedUsd !== null ? `Paid in ${outLabel}: ${amount(r.landedOutUi)} ${outLabel}, valued at CoinGecko's ${outLabel} price` : null,
    vsClaim !== null ? (vsClaim < 0 ? `${signedPct(vsClaim, 1).replace(/^[−-]/, "")} less than the value shown for ${symbol ?? "it"}` : `${signedPct(vsClaim, 1).replace(/^\+/, "")} more than the value shown for ${symbol ?? "it"}`) : null,
    ok === true && delta !== null
    ? `${Math.abs(delta) < 0.005 ? "the same as" : `${signedPct(delta / 100, 2)} from`} what we predicted before you signed`
    : ok === false && delta !== null
    ? `${signedPct(delta / 100, 2)} off what we predicted before you signed`
    : null,
  ]
    .filter(Boolean)
    .join("; ");
  const sigs = signatures ?? [r.signature];
  return (
    <figure ref={ref} className={`rcpt${r.fill ? "" : " failed"}`} aria-label="Receipt">
      {/* the stub stays behind; the body pulls away along the perforation */}
      <div className="rcpt-perf" aria-hidden="true" />
      <div className="rcpt-body">
        <figcaption className="rcpt-title">
          Receipt <span className="data">No. {r.signature.slice(0, 6).toUpperCase()}</span>
          <span className="rcpt-brand">landed · landed-slip.vercel.app</span>
        </figcaption>
        {r.fill ? (
          <p className="rcpt-hero">
            {reclaim ? (
              <>
                You got back <span className="num">{amount(r.landedOutUi)} SOL</span>
              </>
            ) : claimUsd && landedUsd !== null ? (
              <>
                CoinGecko said <s className="num">{usd(claimUsd)}</s> · you got <span className="num">≈&nbsp;{usd(landedUsd)}</span>
              </>
            ) : (
              <>
                You got <span className="num">{amount(r.landedOutUi)} {outLabel}</span>
              </>
            )}
            {!reclaim && subLine ? <span className="rcpt-sub">{subLine}.</span> : null}
          </p>
        ) : null}
        <dl className="rcpt-lines">
          {lines.map(([k, v, cls], i) => (
            <div key={k} className={`rcpt-line${cls ? ` ${cls}` : ""}`} style={{ animationDelay: `${120 + i * 110}ms` }}>
              <dt>{k}</dt>
              <dd className="num">{v}</dd>
            </div>
          ))}
        </dl>
        <div role="status" className={`rcpt-stamp ${r.fill && ok ? "ok" : "off"}`} style={{ animationDelay: `${180 + lines.length * 110}ms` }}>
          {stamp}
        </div>
        <p className="rcpt-foot">
          {sigs.map((sg, i) => (
            <span key={sg}>
              {i ? " · " : ""}
              <a href={explorer(sg)} target="_blank" rel="noopener">
                {short(sg, sigs.length > 1 ? 4 : 8)} on Solscan ↗
              </a>
            </span>
          ))}
          {r.time ? <span className="muted"> · {utc(r.time).slice(11, 19)} UTC</span> : null}
          {resimulated ? <span className="muted"> · your wallet changed the transaction; the changed version was simulated and checked before sending</span> : null}
        </p>
        {record ? (
          <button type="button" className="btn ghost small" onClick={download}>
            Download receipt (JSON)
          </button>
        ) : null}
      </div>
    </figure>
  );
}

// ───────────── slip-side pieces ─────────────
export function WalletCard({ address }: { address: string }) {
  const a = useActions();
  const { wallets, select, connecting, disconnect, wallet } = useWallet();
  const mobile = useSyncExternalStore(noSubscribe, () => /Android|iPhone|iPad|iPod/i.test(navigator.userAgent), () => false);
  const here = useSyncExternalStore(noSubscribe, () => location.href, () => "");
  // installed wallets register before hydration; the server cannot know them, so the list renders after hydration only
  const hydrated = useSyncExternalStore(noSubscribe, () => true, () => false);
  if (!a) return null;
  const usable = wallets.filter((w) => w.readyState === WalletReadyState.Installed || w.readyState === WalletReadyState.Loadable);
  const g = a.gate;
  return (
    <section className="card wallet-card" aria-label="Your wallet">
      <h2>Act on this slip</h2>
      {g.kind === "match" ? (
        <>
          <p className="ok-line">
            <span className="tick" aria-hidden="true">
              ✓
            </span>{" "}
            {wallet?.adapter.name ?? "Wallet"} connected as <span className="data">{short(address)}</span>: Sell and Reclaim are on. Every transaction is simulated before you sign, and checked again if your wallet changes it.
          </p>
          <button type="button" className="btn ghost small" onClick={() => disconnect()}>
            Disconnect
          </button>
        </>
      ) : g.kind === "other" ? (
        <>
          <p>
            {g.text}: it can only watch this slip.
          </p>
          <div className="actions">
            <a className="btn small" href={`/w/${g.connected}`}>
              Scan the connected wallet instead
            </a>
            <button type="button" className="btn ghost small" onClick={() => disconnect()}>
              Disconnect
            </button>
          </div>
        </>
      ) : (
        <>
          <p>
            Watch-only. Connect <span className="data">{short(address)}</span> to sell or reclaim; anyone can preview a sale, built and simulated on mainnet, without signing.
          </p>
          {!hydrated ? (
            <p className="hint">Looking for a Solana wallet in this browser…</p>
          ) : usable.length ? (
            <div className="wallet-list">
              {usable.map((w) => (
                <button key={w.adapter.name} type="button" className="btn ghost small" disabled={connecting} onClick={() => select(w.adapter.name)}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  {w.adapter.icon ? <img src={w.adapter.icon} alt="" width={20} height={20} /> : null}
                  {connecting && wallet?.adapter.name === w.adapter.name ? "Connecting…" : `Connect ${w.adapter.name}`}
                </button>
              ))}
            </div>
          ) : mobile && here ? (
            <div className="wallet-list">
              <a className="btn ghost small" href={`https://phantom.app/ul/browse/${encodeURIComponent(here)}?ref=${encodeURIComponent(new URL(here).origin)}`}>
                Open in Phantom
              </a>
              <a className="btn ghost small" href={`https://solflare.com/ul/v1/browse/${encodeURIComponent(here)}?ref=${encodeURIComponent(new URL(here).origin)}`}>
                Open in Solflare
              </a>
            </div>
          ) : (
            <p className="hint">No Solana wallet found in this browser (Phantom, Solflare and Backpack are detected automatically).</p>
          )}
        </>
      )}
      <Slippage value={a.slippageBps} onChange={a.setSlippageBps} />
    </section>
  );
}

export function SellAction({ mint, symbol, fraction, sellable, why }: { mint: string; symbol: string; fraction: number; sellable: boolean; why?: string }) {
  const a = useActions();
  if (!a) return null;
  const label = `Sell ${fraction < 1 ? `${Math.round(fraction * 100)}%` : "all"}`;
  if (!sellable)
    return (
      <div className="actions" style={{ marginTop: 10 }}>
        <span className="gate">{why ?? "Nothing to sell this into here."}</span>
      </div>
    );
  return (
    <div className="actions" style={{ marginTop: 10 }}>
      <button type="button" className="btn sell small" disabled={!a.gate.canAct} aria-describedby={`g-${mint}`} onClick={() => a.open({ kind: "sell", mint, symbol, fraction, preview: false })}>
        {label}
      </button>
      {!a.gate.canAct ? (
        <>
          <span className="gate" id={`g-${mint}`}>
            {a.gate.text}
          </span>
          <button type="button" className="linkish" onClick={() => a.open({ kind: "sell", mint, symbol, fraction, preview: true })}>
            Preview this sale (simulate, nothing signed)
          </button>
        </>
      ) : null}
    </div>
  );
}

export function ReclaimAction({ count }: { count: number | null }) {
  const a = useActions();
  if (!a) return null;
  const none = count === 0;
  return (
    <>
      <button type="button" className="btn ghost small" disabled={!a.gate.canAct || none} aria-describedby="g-reclaim" onClick={() => a.open({ kind: "reclaim", preview: false })}>
        Reclaim
      </button>
      {!a.gate.canAct ? (
        <p className="gate" id="g-reclaim">
          {a.gate.text}{" "}
          {!none ? (
            <button type="button" className="linkish" onClick={() => a.open({ kind: "reclaim", preview: true })}>
              Preview (simulate, nothing signed)
            </button>
          ) : null}
        </p>
      ) : none ? (
        <p className="gate" id="g-reclaim">
          No empty account to close.
        </p>
      ) : null}
    </>
  );
}

/** The slip's own perforated stub: after a sale it holds the last receipt. */
export function StubSale() {
  const a = useActions();
  const last = a?.receipts.find((r) => r.receipt.kind === "sell") ?? a?.receipts[0];
  if (!last) return <span className="stub-note">sale: none yet</span>;
  const r = last.receipt;
  const ok = matched(r);
  const pred = raw(r.predictedOut, r.outDecimals);
  return (
    <span className="stub-sale">
      <span className="stub-note">{last.label}</span>
      {pred !== null ? (
        <span className="stub-item">
          <span>predicted</span>
          <span className="num">
            {amount(pred)} {last.outLabel}
          </span>
        </span>
      ) : null}
      <span className="stub-item">
        <span>landed</span>
        <span className="num">
          {amount(r.landedOutUi)} {last.outLabel} {ok ? <span className="tick">✓</span> : null}
        </span>
      </span>
      {pred !== null && pred > 0 ? (
        <span className="stub-item">
          <span>off by</span>
          <span className="num">{signedPct((r.landedOutUi - pred) / pred, 2)}</span>
        </span>
      ) : null}
      <a className="stub-note" href={explorer(r.signature)} target="_blank" rel="noopener">
        {short(r.signature, 4)} ↗
      </a>
    </span>
  );
}


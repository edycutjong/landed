// @vitest-environment jsdom
// Reclaim "Sign all" on the real sheet (app/w/[address]/Actions.tsx), a2a r03: the batches of one Reclaim share one
// blockhash, so one wallet prompt signs every batch whose OWN simulation passed. The wallet and the app's routes are
// mocked; the component, its gate (lib/action-gate.ts canSign) and its signing path are not.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import { Keypair, SystemProgram, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";

// jsdom installs its own Uint8Array; @solana/buffer-layout checks `instanceof Uint8Array` against Node Buffers. Use Node's.
globalThis.Uint8Array = Object.getPrototypeOf(Buffer.prototype).constructor as Uint8ArrayConstructor;

const owner = Keypair.generate();
const OWNER = owner.publicKey.toBase58();
const BLOCKHASH = "GHtXQBsoZHVnNFa9YevAzFr17DJjgHXk3ycTKD5xD3Zi";

const signAllSpy = vi.fn(async (txs: VersionedTransaction[]) => txs);
const wallet = {
  signTransaction: vi.fn(async (tx: VersionedTransaction) => tx),
  signAllTransactions: signAllSpy as typeof signAllSpy | undefined,
};
vi.mock("@solana/wallet-adapter-react", () => ({
  useWallet: () => ({
    publicKey: owner.publicKey,
    signTransaction: wallet.signTransaction,
    signAllTransactions: wallet.signAllTransactions,
    wallet: { adapter: { name: "Mock", supportedTransactionVersions: new Set([0]) } },
    wallets: [],
    select: vi.fn(),
    connecting: false,
    disconnect: vi.fn(),
  }),
}));

import { ActionsProvider, useActions } from "../app/w/[address]/Actions";

const b64 = (u: Uint8Array) => Buffer.from(u).toString("base64");
/** a distinct, deserializable v0 transaction per batch (the tag byte makes each message differ); never sent anywhere */
function batchTx(tag: number) {
  const msg = new TransactionMessage({
    payerKey: owner.publicKey,
    recentBlockhash: BLOCKHASH,
    instructions: [new TransactionInstruction({ programId: SystemProgram.programId, keys: [{ pubkey: owner.publicKey, isSigner: true, isWritable: true }], data: Buffer.from([2, 0, 0, 0, tag, 0, 0, 0, 0, 0, 0, 0]) })],
  }).compileToV0Message();
  const tx = new VersionedTransaction(msg);
  return { tx: b64(tx.serialize()), message: b64(tx.message.serialize()) };
}
const N = 3;
const batches = Array.from({ length: N }, (_, i) => {
  const t = batchTx(i + 1);
  const accounts = [Keypair.generate().publicKey.toBase58(), Keypair.generate().publicKey.toBase58()];
  return { ...t, accounts, bytes: 300, lamports: String(2 * 2_039_280), feeLamports: "5000", expect: { kind: "reclaim", owner: OWNER, accounts, feeLamports: "5000" }, ticket: { exp: 1, mac: `b${i}` } };
});
const build = {
  ok: true,
  readAt: "2026-12-12T00:00:00Z",
  buildMs: 1,
  tokenAccounts: 2 * N + 1,
  holding: 1,
  closable: 2 * N,
  closableLamports: 2 * N * 2_039_280,
  chosen: 2 * N,
  chosenLamports: 2 * N * 2_039_280,
  batched: 2 * N,
  batchedLamports: String(2 * N * 2_039_280),
  remaining: 0,
  leftAlone: [],
  leftAloneByReason: {},
  refused: [],
  blockhash: BLOCKHASH,
  lastValidBlockHeight: 1,
  batches,
};
/** the simulation the server returns for a given batch's bytes: it echoes the message it simulated (the I3 identity) */
let simFor: (tx: string) => unknown;
const simPass = (tx: string) => {
  const i = batches.findIndex((x) => x.tx === tx);
  return { ok: true, kind: "reclaim", slot: 480441508, unitsConsumed: 9000, simulation: { ok: true, outcome: { kind: "ok", plain: "Simulation passed" }, logsTail: [] }, check: { name: "I1", ok: true, violations: [], lamportsReturned: batches[i].lamports, closed: 2 }, simTicket: { exp: 2, mac: `s${i}` }, message: batches[i].message };
};
const failed = (sig: string) => ({ status: "failed", plain: `test receipt for ${sig.slice(0, 4)}` });

const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
let sendCount = 0;
beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
});
beforeEach(() => {
  calls.length = 0;
  sendCount = 0;
  wallet.signTransaction.mockClear();
  signAllSpy.mockClear();
  wallet.signAllTransactions = signAllSpy;
  simFor = simPass;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: { body: string }) => {
      const body = JSON.parse(init.body);
      calls.push({ url, body });
      const json =
        url === "/api/reclaim/build"
          ? build
          : url === "/api/simulate"
            ? simFor(body.tx)
            : url === "/api/send"
              ? { ok: true, signature: String(++sendCount).repeat(88), resimulated: false }
              : url === "/api/receipt"
                ? failed(String(body.signature))
                : { ok: false };
      return { status: 200, json: async () => json } as Response;
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Opener() {
  const a = useActions();
  useEffect(() => a?.open({ kind: "reclaim", preview: false }), []); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}
const renderSheet = () =>
  render(
    <ActionsProvider address={OWNER}>
      <Opener />
    </ActionsProvider>,
  );

describe("Reclaim sheet — Sign all (one wallet prompt)", () => {
  it("signs every simulated batch in ONE wallet call, exactly the simulated bytes, and sends each with its own tickets", async () => {
    renderSheet();
    const btn = await screen.findByRole("button", { name: `Sign all ${N} batches (one wallet prompt)` });
    await act(async () => fireEvent.click(btn));
    await waitFor(() => expect(calls.filter((c) => c.url === "/api/send")).toHaveLength(N));
    expect(signAllSpy).toHaveBeenCalledTimes(1);
    expect(wallet.signTransaction).not.toHaveBeenCalled();
    const signed = signAllSpy.mock.calls[0][0];
    expect(signed.map((t) => b64(t.message.serialize()))).toEqual(batches.map((x) => x.message));
    const sends = calls.filter((c) => c.url === "/api/send");
    sends.forEach((s, k) => {
      expect(s.body.message).toBe(batches[k].message);
      expect(s.body.ticket).toEqual(batches[k].ticket);
      expect(s.body.simTicket).toEqual({ exp: 2, mac: `s${k}` });
    });
    // every batch got its own receipt poll and its own outcome line
    await waitFor(() => expect([...document.querySelectorAll(".batch .failure")].map((e) => e.textContent)).toEqual(["test receipt for 1111", "test receipt for 2222", "test receipt for 3333"]));
  });

  it("while the wallet is open the button stays on screen, disabled, reading Signing… (no second prompt can start)", async () => {
    let release: () => void = () => {};
    signAllSpy.mockImplementationOnce((txs: VersionedTransaction[]) => new Promise((res) => (release = () => res(txs))));
    renderSheet();
    const btn = await screen.findByRole("button", { name: `Sign all ${N} batches (one wallet prompt)` });
    await act(async () => fireEvent.click(btn));
    const busyBtn = await screen.findByRole("button", { name: "Signing…" });
    expect((busyBtn as HTMLButtonElement).disabled).toBe(true);
    await act(async () => fireEvent.click(busyBtn));
    expect(signAllSpy).toHaveBeenCalledTimes(1);
    await act(async () => release());
    await waitFor(() => expect(calls.filter((c) => c.url === "/api/send")).toHaveLength(N));
  });

  it("leaves out a batch whose simulation was refused: only the passing ones are signed", async () => {
    simFor = (tx) => (tx === batches[1].tx ? { ok: false, kind: "reclaim", simulation: { ok: false, outcome: { kind: "generic", plain: "account not empty" }, logsTail: [] }, check: { name: "I1", ok: false, violations: ["x"] }, simTicket: null, message: batches[1].message } : simPass(tx));
    renderSheet();
    const btn = await screen.findByRole("button", { name: "Sign all 2 batches (one wallet prompt)" });
    await act(async () => fireEvent.click(btn));
    await waitFor(() => expect(calls.filter((c) => c.url === "/api/send")).toHaveLength(2));
    const signed = signAllSpy.mock.calls[0][0];
    expect(signed.map((t) => b64(t.message.serialize()))).toEqual([batches[0].message, batches[2].message]);
  });

  it("a batch whose server simulation is of OTHER bytes is never offered to the wallet (I3 identity)", async () => {
    simFor = (tx) => (tx === batches[2].tx ? { ...(simPass(tx) as object), message: Buffer.from("other bytes").toString("base64") } : simPass(tx));
    renderSheet();
    const btn = await screen.findByRole("button", { name: "Sign all 2 batches (one wallet prompt)" });
    await act(async () => fireEvent.click(btn));
    await waitFor(() => expect(signAllSpy).toHaveBeenCalledTimes(1));
    const signed = signAllSpy.mock.calls[0][0];
    expect(signed.map((t) => b64(t.message.serialize()))).toEqual([batches[0].message, batches[1].message]);
  });

  it("a wallet without signAllTransactions gets no Sign-all button; per-batch Sign still works", async () => {
    wallet.signAllTransactions = undefined;
    renderSheet();
    const one = await screen.findByRole("button", { name: "Sign batch 1" });
    await waitFor(() => expect((one as HTMLButtonElement).disabled).toBe(false));
    expect(screen.queryByRole("button", { name: /Sign all/ })).toBeNull();
  });
});

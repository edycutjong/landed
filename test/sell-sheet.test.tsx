// @vitest-environment jsdom
// I3 and I7 on the real Sell sheet (app/w/[address]/Actions.tsx): the wallet and the app's routes are mocked, the
// component, its gate and its signing path are not. A failed simulation leaves Sign disabled and the wallet is never
// asked; watch-only shows no Sign at all; a passing simulation signs exactly the simulated bytes and prints the receipt.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import { Keypair, SystemProgram, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";

// jsdom installs its own Uint8Array; @solana/buffer-layout checks `instanceof Uint8Array` against Node Buffers. Use Node's.
globalThis.Uint8Array = Object.getPrototypeOf(Buffer.prototype).constructor as Uint8ArrayConstructor;

const owner = Keypair.generate();
const OWNER = owner.publicKey.toBase58();
const OTHER = Keypair.generate().publicKey.toBase58();
const MINT = "F9CpWoyeBJfoRB8f2pBe2ZNPbPsEE76mWZWme3StsvHK";
const SIG = "5".repeat(88);

const wallet = { publicKey: owner.publicKey as { toBase58(): string } | null, signTransaction: vi.fn(async (tx: VersionedTransaction) => tx) };
vi.mock("@solana/wallet-adapter-react", () => ({
  useWallet: () => ({
    publicKey: wallet.publicKey,
    signTransaction: wallet.signTransaction,
    wallet: { adapter: { name: "Mock", supportedTransactionVersions: new Set([0]) } },
    wallets: [],
    select: vi.fn(),
    connecting: false,
    disconnect: vi.fn(),
  }),
}));

import { ActionsProvider, useActions } from "../app/w/[address]/Actions";

const b64 = (u: Uint8Array) => Buffer.from(u).toString("base64");
function builtTx() {
  const msg = new TransactionMessage({
    payerKey: owner.publicKey,
    recentBlockhash: "GHtXQBsoZHVnNFa9YevAzFr17DJjgHXk3ycTKD5xD3Zi",
    // a raw instruction (no buffer-layout encode: jsdom realms trip its Uint8Array check); never sent anywhere
    instructions: [new TransactionInstruction({ programId: SystemProgram.programId, keys: [{ pubkey: owner.publicKey, isSigner: true, isWritable: true }], data: Buffer.from([2, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0]) })],
  }).compileToV0Message();
  const tx = new VersionedTransaction(msg);
  return { tx: b64(tx.serialize()), message: b64(tx.message.serialize()) };
}
const T = builtTx();
const expectJson = { kind: "sell", owner: OWNER, inputMint: MINT, maxDebit: "1000", outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", minOut: "3291577", feeLamports: "5000", closesInput: null, outDecimals: 6, predictedOut: "3358752", routeQuoteOut: "3358752", outPriceUsd: 1, priceFetchedAt: "2026-12-12T00:00:00Z" };
const build = {
  ok: true,
  ...T,
  blockhash: "GHtXQBsoZHVnNFa9YevAzFr17DJjgHXk3ycTKD5xD3Zi",
  lastValidBlockHeight: 1,
  builtAt: "2026-12-12T00:00:00Z",
  buildMs: 1,
  bytes: 432,
  closesInput: false,
  closeSkipped: null,
  expect: expectJson,
  ticket: { exp: 1, mac: "m" },
  sell: { symbol: "PEPE", mint: MINT, owner: OWNER, fraction: 0.5, amountInUi: 22129.1, decimals: 6, outputLabel: "USDC", outputMint: expectJson.outputMint, outDecimals: 6, modelOutRaw: "3358752", modelOutUi: 3.358752, routeOutRaw: "3358752", minOutRaw: "3291577", routeLabels: ["Raydium"], usesModelPool: true, modelVsRoutePct: 0, routeFetchedAt: "2026-12-12T00:00:00Z", slippageBps: 200, claimUsd: 3.4, netUsd: 3.35, haircut: 0.01, bucket: "sellable", pool: null, priceUsd: 0.00015, outPriceUsd: 1, coingeckoFetchedAt: "2026-12-12T00:00:00Z" },
};
const simFail = { ok: false, kind: "sell", slot: 1, unitsConsumed: 0, simulation: { ok: false, outcome: { kind: "generic", plain: "the price moved past your slippage limit since the quote; refresh the quote or raise the limit" }, logsTail: [] }, check: { name: "I2", ok: false, violations: ["received 0 < route minimum 3291577"] }, simTicket: null };
const simPass = { ok: true, kind: "sell", slot: 480414079, unitsConsumed: 21253, simulation: { ok: true, outcome: { kind: "ok", plain: "Simulation passed" }, logsTail: [] }, check: { name: "I2", ok: true, violations: [], received: "3358752", minOut: "3291577", rent: { returned: "0", locked: "0" } }, simTicket: { exp: 2, mac: "s" }, message: T.message };
const receipt = { signature: SIG, kind: "sell", owner: OWNER, outMint: expectJson.outputMint, outDecimals: 6, predictedOut: "3358752", routeQuoteOut: "3358752", routeMinOut: "3291577", landedOut: "3358752", landedOutUi: 3.358752, networkFeeLamports: 5000, ataRentLamports: 0, rent: { locked: "0", returned: "0", created: [], closed: [] }, fill: true, deltaPct: 0, routeDeltaPct: 0, usd: { outPriceUsd: 1, predicted: 3.358752, landed: 3.358752, priceFetchedAt: null }, slot: 2, time: "2026-12-12T00:01:00Z", err: null };

let simResponse: unknown = simFail;
const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
beforeAll(() => {
  // jsdom has no <dialog> modal API
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
});
beforeEach(() => {
  calls.length = 0;
  wallet.publicKey = owner.publicKey;
  wallet.signTransaction.mockClear();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: { body: string }) => {
      const body = JSON.parse(init.body);
      calls.push({ url, body });
      const json = url === "/api/sell/build" ? build : url === "/api/simulate" ? simResponse : url === "/api/send" ? { ok: true, signature: SIG, resimulated: false } : url === "/api/receipt" ? { status: "landed", receipt } : { ok: false };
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
  useEffect(() => a?.open({ kind: "sell", mint: MINT, symbol: "PEPE", fraction: 0.5, preview: false }), []); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}
const renderSheet = (scanned = OWNER) =>
  render(
    <ActionsProvider address={scanned}>
      <Opener />
    </ActionsProvider>,
  );

describe("Sell sheet — I3", () => {
  it("a failed simulation leaves Sign disabled and the wallet is never asked", async () => {
    simResponse = simFail;
    renderSheet();
    await screen.findByText(/price moved past your slippage limit/);
    const btn = screen.getByRole("button", { name: /Sign and sell/ });
    expect((btn as HTMLButtonElement).disabled).toBe(true);
    await act(async () => fireEvent.click(btn));
    expect(wallet.signTransaction).not.toHaveBeenCalled();
    expect(calls.some((c) => c.url === "/api/send")).toBe(false);
    // the simulation was asked for exactly the built bytes
    expect(calls.find((c) => c.url === "/api/simulate")!.body.tx).toBe(T.tx);
  });

  it("a passing simulation enables Sign; the wallet signs the simulated bytes; the receipt prints and matches", async () => {
    simResponse = simPass;
    renderSheet();
    const btn = await screen.findByRole("button", { name: /Sign and sell/ });
    await waitFor(() => expect((btn as HTMLButtonElement).disabled).toBe(false));
    await act(async () => fireEvent.click(btn));
    await waitFor(() => expect(document.querySelector(".rcpt-stamp")?.textContent).toMatch(/Matched our prediction · within 2%/));
    expect(wallet.signTransaction).toHaveBeenCalledTimes(1);
    const signed = wallet.signTransaction.mock.calls[0][0] as VersionedTransaction;
    expect(b64(signed.message.serialize())).toBe(T.message);
    const send = calls.find((c) => c.url === "/api/send")!;
    expect(send.body.simTicket).toEqual(simPass.simTicket);
    expect(send.body.message).toBe(T.message);
    expect(screen.getByText(/You send/).textContent).toMatch(/Expected to receive about 3\.3588 USDC\. Worst case 3\.2916 USDC/);
  });
});

describe("Sell sheet — I3 identity (a2a r03: the guard compares the SERVER's simulated message, not the built one twice)", () => {
  it("a passing simulation of OTHER bytes leaves Sign disabled and the wallet is never asked", async () => {
    simResponse = { ...simPass, message: Buffer.from("other bytes").toString("base64") };
    renderSheet();
    const btn = await screen.findByRole("button", { name: /Sign and sell/ });
    await waitFor(() => expect(calls.some((c) => c.url === "/api/simulate")).toBe(true));
    await act(async () => new Promise((r) => setTimeout(r, 100))); // let the simulation result render
    expect((btn as HTMLButtonElement).disabled).toBe(true);
    await act(async () => fireEvent.click(btn));
    expect(wallet.signTransaction).not.toHaveBeenCalled();
    expect(calls.some((c) => c.url === "/api/send")).toBe(false);
  });
});

describe("Sell sheet — I7", () => {
  it("another connected wallet: a preview with no Sign button, the reason written", async () => {
    simResponse = simPass;
    wallet.publicKey = { toBase58: () => OTHER };
    renderSheet();
    await screen.findByText(/This preview builds and simulates the sale; nothing is signed/);
    expect(screen.queryByRole("button", { name: /Sign and sell/ })).toBeNull();
    expect(screen.getByText(/Watch-only: the connected wallet/)).toBeTruthy();
  });
});

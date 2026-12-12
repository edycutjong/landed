// @vitest-environment jsdom
// The receipt says only what the numbers back: "within 2%" is not "exactly", a missing prediction claims no match,
// and "Deposits returned in full" needs every planned lamport back.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";

vi.mock("@solana/wallet-adapter-react", () => ({ useWallet: () => ({}) }));
import { ReceiptCard, type ReceiptJson } from "../app/w/[address]/Actions";

afterEach(cleanup);
const base: ReceiptJson = {
  signature: "5".repeat(88),
  kind: "sell",
  owner: "o",
  outMint: "So11111111111111111111111111111111111111112",
  outDecimals: 9,
  predictedOut: "19825000000",
  routeQuoteOut: "19864600000",
  routeMinOut: null,
  landedOut: "19864600000",
  landedOutUi: 19.8646,
  networkFeeLamports: 5000,
  ataRentLamports: 0,
  rent: { locked: "0", returned: "0", created: [], closed: [] },
  fill: true,
  deltaPct: null,
  routeDeltaPct: null,
  usd: { outPriceUsd: null, predicted: null, landed: null, priceFetchedAt: null },
  slot: 1,
  time: null,
  err: null,
};
const text = (sel: string) => document.querySelector(sel)?.textContent ?? "";

describe("receipt copy", () => {
  it("a 0.2% miss is 'within 2%' and shows the real delta, never 'exactly'", () => {
    render(<ReceiptCard receipt={base} outLabel="SOL" predictedLabel="we predicted" claimUsd={1273.96} outPriceUsd={57.58} symbol="MOMO" />);
    expect(text(".rcpt-stamp")).toMatch(/Matched our prediction · within 2%/);
    expect(text(".rcpt-sub")).toMatch(/\+0\.20% from what we predicted/);
    expect(text(".rcpt")).not.toMatch(/exactly/i);
    expect(text(".rcpt-hero")).toMatch(/you got ≈/); // a valuation, not cash
    expect(text(".rcpt-sub")).toMatch(/Paid in SOL: 19\.8646 SOL/);
  });
  it("no prediction: no match claimed either way", () => {
    render(<ReceiptCard receipt={{ ...base, predictedOut: null }} outLabel="SOL" predictedLabel="we predicted" claimUsd={1273.96} outPriceUsd={57.58} symbol="MOMO" />);
    expect(text(".rcpt-stamp")).toBe("Landed");
    expect(text(".rcpt-sub")).not.toMatch(/predicted/);
  });
  it("nothing to say: no sub-line at all (no stray period)", () => {
    render(<ReceiptCard receipt={{ ...base, predictedOut: null }} outLabel="SOL" predictedLabel="we predicted" />);
    expect(document.querySelector(".rcpt-sub")).toBeNull();
  });
  it("a miss over 2% says so with the number", () => {
    render(<ReceiptCard receipt={{ ...base, landedOut: "18800000000", landedOutUi: 18.8 }} outLabel="SOL" predictedLabel="we predicted" />);
    expect(text(".rcpt-stamp")).toMatch(/Off our prediction by −5\.17%/);
  });
  it("Reclaim: 'in full' only on every lamport; a short return says within 2%", () => {
    const rc = { ...base, kind: "reclaim" as const, predictedOut: "56320320", landedOut: "56320320", landedOutUi: 0.05632032, routeQuoteOut: null };
    render(<ReceiptCard receipt={rc} outLabel="SOL" predictedLabel="deposits read before signing" />);
    expect(text(".rcpt-stamp")).toBe("Deposits returned in full");
    cleanup();
    render(<ReceiptCard receipt={{ ...rc, landedOut: "56000000", landedOutUi: 0.056 }} outLabel="SOL" predictedLabel="deposits read before signing" />);
    expect(text(".rcpt-stamp")).toBe("Deposits returned · within 2%");
  });
  it("a failed transaction never claims a sale", () => {
    render(<ReceiptCard receipt={{ ...base, fill: false }} outLabel="SOL" predictedLabel="we predicted" />);
    expect(text(".rcpt-stamp")).toBe("Failed on chain · nothing sold");
    expect(document.querySelector(".rcpt-hero")).toBeNull();
  });
});

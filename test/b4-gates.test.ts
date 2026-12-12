// B4: the gates the Sell and Reclaim buttons read (I7, I3), the transaction tickets /api/send relies on, the
// plain-word simulation classifier, and the Stuck reason a token-specific simulation failure writes onto its row.
import { describe, expect, it } from "vitest";
import { actionGate, canSign, type SignState } from "../lib/action-gate";
import { canonical, issue, verify, TICKET_TTL_MS, type SellExpectJson } from "../lib/tx-ticket";
import { classifySimulation } from "../lib/sim-outcome";
import { buildView } from "../lib/slip-view";
import { recordedWallet } from "./helpers";

const A = "Evi9u3B5E5FhkPecKwn8EJ7GuMWghSBv8aR8sBurbcM2";
const B = "8KuvVbtMXVE29PdWgmQAA1A8VYQXabXvQFUazgF7sdrT";

describe("I7 — act only as the scanned wallet", () => {
  it("watch-only with no wallet, with another wallet; enabled only on an exact match", () => {
    expect(actionGate(A, null)).toMatchObject({ kind: "none", canAct: false });
    expect(actionGate(A, null).text).toMatch(/^Watch-only: connect Evi9…bcM2 to act$/);
    const other = actionGate(A, B);
    expect(other).toMatchObject({ kind: "other", canAct: false, connected: B });
    expect(other.text).toMatch(/Watch-only/);
    expect(actionGate(A, A)).toMatchObject({ kind: "match", canAct: true });
    expect(actionGate(A, A.toLowerCase()).canAct).toBe(false); // base58 is case-sensitive: no fuzzy match
  });
});

describe("I3 — never ask for a signature before a passing simulation of these exact bytes", () => {
  const ok: SignState = { gate: { canAct: true }, messageB64: "AAA", sim: { messageB64: "AAA", ok: true, checkOk: true }, expiresAt: 10_000, busy: false };
  it("enables Sign only when every condition holds", () => expect(canSign(ok, 0)).toEqual({ ok: true }));
  it.each([
    ["watch-only", { ...ok, gate: { canAct: false } }],
    ["nothing built yet", { ...ok, messageB64: null }],
    ["not simulated yet", { ...ok, sim: null }],
    ["the simulation failed", { ...ok, sim: { messageB64: "AAA", ok: false, checkOk: false } }],
    ["the safety check on the simulated balances failed", { ...ok, sim: { messageB64: "AAA", ok: true, checkOk: false } }],
    ["the simulated transaction is not the one to sign", { ...ok, sim: { messageB64: "BBB", ok: true, checkOk: true } }],
    ["working", { ...ok, busy: true }],
  ] as Array<[string, SignState]>)("disabled: %s", (why, s) => expect(canSign(s, 0)).toEqual({ ok: false, why }));
  it("disabled once the blockhash window has passed", () => expect(canSign(ok, 10_000)).toEqual({ ok: false, why: "expired: refresh" }));
});

describe("transaction tickets", () => {
  const e: SellExpectJson = {
    kind: "sell",
    owner: A,
    inputMint: B,
    maxDebit: "100",
    outputMint: "So11111111111111111111111111111111111111112",
    minOut: "90",
    feeLamports: "5000",
    closesInput: null,
    outDecimals: 9,
    predictedOut: "95",
    routeQuoteOut: "96",
    outPriceUsd: 130.5,
    priceFetchedAt: "2026-12-12T00:00:00.000Z",
  };
  const now = 1_000_000;
  const t = issue("build", "MSG", e, now);
  it("verifies the bytes and expectations it was issued for", () => expect(verify("build", "MSG", e, t, now)).toBe(true));
  it("refuses other bytes, edited expectations, the other purpose, a forged MAC", () => {
    expect(verify("build", "MSG2", e, t, now)).toBe(false);
    expect(verify("build", "MSG", { ...e, minOut: "1" }, t, now)).toBe(false);
    expect(verify("build", "MSG", { ...e, closesInput: B }, t, now)).toBe(false);
    expect(verify("sim", "MSG", e, t, now)).toBe(false); // a build ticket is not a passing simulation
    expect(verify("build", "MSG", e, { ...t, mac: t.mac.slice(0, -2) + "AA" }, now)).toBe(false);
    expect(verify("build", "MSG", e, { ...t, exp: t.exp + 1 }, now)).toBe(false);
    expect(verify("build", "MSG", e, null, now)).toBe(false);
  });
  it("expires; the receipt route's grace reads an expired ticket for up to its window", () => {
    expect(verify("build", "MSG", e, t, now + TICKET_TTL_MS + 1)).toBe(false);
    expect(verify("build", "MSG", e, t, now + TICKET_TTL_MS + 1, 60 * 60 * 1000)).toBe(true);
    expect(verify("build", "MSG", e, t, now + TICKET_TTL_MS + 60 * 60 * 1000 + 1, 60 * 60 * 1000)).toBe(false);
  });
  it("does not depend on the key order the browser sends back", () => {
    const shuffled = Object.fromEntries(Object.entries(e).reverse()) as SellExpectJson;
    expect(canonical(shuffled)).toBe(canonical(e));
    expect(verify("build", "MSG", shuffled, t, now)).toBe(true);
  });
});

describe("simulation outcomes in plain words", () => {
  it("passes", () => expect(classifySimulation(null, []).kind).toBe("ok"));
  it("a frozen account or a non-transferable mint is the token's own refusal", () => {
    expect(classifySimulation({ InstructionError: [3, { Custom: 17 }] }, ["Program log: Error: Account is frozen", "Program TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA failed: custom program error: 0x11"])).toMatchObject({ kind: "token-specific" });
    expect(classifySimulation({ InstructionError: [2, { Custom: 37 }] }, ["Program log: Error: Transfer is disabled for this mint"])).toMatchObject({ kind: "token-specific", plain: expect.stringMatching(/non-transferable/) });
  });
  it("slippage, no SOL for the fee and an expired blockhash belong to the moment, not the token", () => {
    expect(classifySimulation({ InstructionError: [4, { Custom: 6001 }] }, ["Program JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4 failed: custom program error: 0x1771"])).toMatchObject({ kind: "generic", plain: expect.stringMatching(/slippage/) });
    expect(classifySimulation("AccountNotFound", [])).toMatchObject({ kind: "generic", plain: expect.stringMatching(/SOL to pay the network fee/) });
    expect(classifySimulation("BlockhashNotFound", [])).toMatchObject({ kind: "generic", plain: expect.stringMatching(/expired/) });
  });
  it("anything else is quoted, never guessed", () => {
    const o = classifySimulation({ InstructionError: [1, "InvalidAccountData"] }, ["Program log: something"]);
    expect(o.kind).toBe("generic");
    expect(o.plain).toMatch(/InvalidAccountData/);
  });
});

describe("Stuck reasons from the Sell sheet's simulation", () => {
  const w = recordedWallet("Evi9u3");
  const scan = { positions: w.positions, beyondCap: w.beyondCap, notScanned: 0 };
  const base = buildView(scan, 1, new Map(), null);
  const target = base.rows.find((r) => r.a.eligible && !r.a.exitAsset)!;
  it("a token-specific refusal moves that row (only) to Can't be sold: cannot be transferred or sold", () => {
    const v = buildView(scan, 1, new Map(), null, undefined, new Map([[target.pos.mint, { kind: "token-specific" as const, message: "frozen" }]]));
    const row = v.rows.find((r) => r.pos.mint === target.pos.mint)!;
    expect(row.a.bucket).toBe("stuck");
    expect(row.a.stuckReason).toBe("cannot be transferred or sold");
    expect(row.a.eligible).toBe(false);
    expect(v.rows.filter((r) => r.a.bucket === "stuck").length).toBe(base.rows.filter((r) => r.a.bucket === "stuck").length + 1);
  });
  it("a refusal that belongs to the moment changes nothing", () => {
    const v = buildView(scan, 1, new Map(), null, undefined, new Map([[target.pos.mint, { kind: "generic" as const }]]));
    expect(v.rows.find((r) => r.pos.mint === target.pos.mint)!.a.bucket).toBe(target.a.bucket);
  });
});

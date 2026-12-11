// K2 scoring rules (build-plan "K2 and K3"): first 200 routed in fixed order, no route = miss in the unconditional
// rate, agree within 10%, pass at ≥ 160 of 200, n < 200 is never a pass, the thin supplement excludes the 200.
import { describe, expect, it } from "vitest";
import { summarize, type Row } from "../scripts/bench";
import { deriveBandConfig } from "../lib/band";

type K2Row = Row & { order: number; inK2Frame: boolean; thinCandidate: boolean };

function row(i: number, e: number | null, over: Partial<K2Row> = {}): K2Row {
  const routed = e !== null;
  const modelOut = 1;
  const routeOut = routed ? modelOut / (1 + e!) : null;
  return {
    mode: "k2",
    wallet: over.wallet ?? "W1",
    mint: over.mint ?? `M${String(i).padStart(4, "0")}`,
    symbol: "X",
    size: 1,
    dex: "raydium",
    dexClass: "cpmm",
    pumpswap: false,
    pool: "P",
    poolReserveUsd: 10_000,
    claimShareOfReserve: 0.001,
    feePct: 0.25,
    feeSource: "onchain",
    claimUsd: 10,
    modelUsd: 9,
    netUsd: 8.999,
    haircut: 0.1,
    bucket: "thin",
    eligible: true,
    excludedReason: null,
    stale: false,
    anchorRatio: 1,
    outputMint: "So11111111111111111111111111111111111111112",
    outputLabel: "SOL",
    outPriceUsd: 9,
    inRaw: "1000",
    modelOut,
    routeStatus: routed ? "ok" : "no-route",
    routeOut,
    routeUsd: routeOut === null ? null : routeOut * 9,
    routeUsedModelPool: routed ? true : null,
    routeHops: routed ? 1 : 0,
    routeError: null,
    e,
    naiveOut: 1.1,
    eNaive: routed ? 1.1 / routeOut! - 1 : null,
    secondPoolUsd: null,
    scanFetchedAt: "2026-12-12T00:00:00Z",
    quoteAt: "2026-12-12T00:00:10Z",
    lagSec: 10,
    order: i,
    inK2Frame: true,
    thinCandidate: false,
    ...over,
  };
}

const band = deriveBandConfig(
  Array.from({ length: 20 }, (_, i) => ({ dexClass: "cpmm" as const, size: 1, e: (i - 10) / 100 })),
  "2026-12-11",
);
const ctx = (rows: K2Row[]) => ({ hash: "h", band, verdicts: {}, wallets: ["W1"], perWallet: [], rowsFile: "x", usageBefore: null, usageAfter: null, calls: 0, rows });

describe("K2 summary", () => {
  it("takes the first 200 routed in order, counts no-route as an unconditional miss, passes at 160", () => {
    const rows: K2Row[] = [];
    for (let i = 0; i < 230; i++) rows.push(row(i, i % 10 === 0 ? null : i < 170 ? 0.05 : 0.5));
    const s = summarize(rows, ctx(rows));
    expect(s.killTest.n).toBe(200);
    // routed i in order: every i except multiples of 10; the 200th routed is i = 222 → sampled 223 positions
    expect(s.frame.sampledPositions).toBe(223);
    expect(s.frame.noRoute).toBe(23);
    const agreeExpected = rows.slice(0, 223).filter((r) => r.e !== null && Math.abs(r.e) <= 0.1).length;
    expect(s.killTest.agree).toBe(agreeExpected);
    expect(s.unconditional.agree).toBe(agreeExpected);
    expect(s.unconditional.n).toBe(223);
    expect(s.killTest.pass).toBe(agreeExpected >= 160);
  });

  it("is never a PASS with fewer than 200 routed positions, even at 100% agreement", () => {
    const rows = Array.from({ length: 150 }, (_, i) => row(i, 0.01));
    const s = summarize(rows, ctx(rows));
    expect(s.killTest.n).toBe(150);
    expect(s.killTest.pass).toBe(false);
    expect(s.killTest.verdict).toMatch(/n = 150/);
  });

  it("agree is |e| ≤ 10% inclusive on both sides; the order field, not array order, decides the sample", () => {
    const rows = Array.from({ length: 200 }, (_, i) => row(i, i % 2 ? 0.1 : -0.1)).reverse();
    const s = summarize(rows, ctx(rows));
    expect(s.killTest.agree).toBe(200);
    expect(s.killTest.pass).toBe(true);
  });

  it("thin supplement never re-uses one of the 200 and the naive baseline is scored on the same quotes", () => {
    const rows = Array.from({ length: 210 }, (_, i) => row(i, 0.02, { thinCandidate: i % 3 === 0 }));
    const s = summarize(rows, ctx(rows));
    // thin candidates beyond the first 200: i = 201, 204, 207
    expect(s.thinSupplement.n).toBe(3);
    expect(s.thinSupplement.underSampled).toBe(true);
    expect(s.baseline.overall.naive.n).toBe(200);
  });

  it("wallet band coverage compares route proceeds net of the network fee with the frozen band", () => {
    const rows = Array.from({ length: 5 }, (_, i) => row(i, 0));
    const s = summarize(rows, ctx(rows));
    expect(s.bandCoverage.wallets).toBe(1);
    expect(s.perWallet[0].covered).toBe(true);
  });
});

// Picks the SAMPLED demo wallet (seed-data.md item 2) from CoinGecko's own data, with the app's own pipeline:
// scan (steps 1, 3, 4) → deepen (step 2) → route checks (step 6) → token accounts (step 8) → the slip's I5 sums.
// Candidates: wallets the seed frame REJECTED for the bench (bench/sample-frame.json `rejected`, frame order) whose
// rejection line reports >= 40 holdings — so the pick is never a bench (probe or holdout) wallet. Keeps the FIRST
// candidate meeting ALL criteria (never relaxed): >= 40 holdings, >= 5 Stuck, claim >= 2x lands over the stamp set,
// >= 10 empty token accounts, no SNS favourite domain. Writes seed/demo-wallets.json `sampled` and
// bench/sampled-pick-<date>.json (every candidate looked at, with its measured shape and why it failed).
// Speed-up only (never a criterion): a candidate whose MODEL-ONLY claim/lands is below 1.5 after step 2 skips the route
// checks; routes can only move positions out of the stamp set, and such a wallet is recorded as "prefiltered".
//   npx tsx scripts/pick-sampled.ts [maxCandidates=12] [skip=0] [run=1]
import "./env";
import { readFileSync, writeFileSync } from "node:fs";
import { PublicKey } from "@solana/web3.js";
import { deepenScan, scanWallet } from "../lib/scan";
import { buildView, quoteTargets } from "../lib/slip-view";
import { routeCheck } from "../lib/route-check";
import { rpcConnection } from "../lib/pool-fee-rpc";
import { planReclaim, readTokenAccounts } from "../lib/reclaim";
import { getKeyUsage } from "../lib/cg";
import type { Quote } from "../lib/types";

const NAME_OFFERS = new PublicKey("85iDfUvr3HJyLM2zcq5BXSiDvUWfw6cSE1FfNBo8Ap29");
const CRITERIA = { minHoldings: 40, minStuck: 5, minClaimOverLands: 2, minEmpties: 10 };

async function hasFavouriteDomain(owner: string): Promise<boolean> {
  const [k] = PublicKey.findProgramAddressSync([Buffer.from("favourite_domain"), new PublicKey(owner).toBuffer()], NAME_OFFERS);
  return !!(await rpcConnection().getAccountInfo(k));
}

async function main() {
  const max = Number(process.argv[2] ?? 12);
  const skip = Number(process.argv[3] ?? 0);
  const run = process.argv[4] ?? "1";
  const frame = JSON.parse(readFileSync("bench/sample-frame.json", "utf8")) as { rejected: { address: string; reason: string }[] };
  const bench = new Set<string>();
  for (const f of ["seed/probe-wallets.json", "seed/holdout-wallets.json"]) {
    const d = JSON.parse(readFileSync(f, "utf8")) as { wallets: ({ address: string } | string)[] };
    for (const w of d.wallets) bench.add(typeof w === "string" ? w : w.address);
  }
  const candidates = frame.rejected
    .map((r) => ({ ...r, holdings: Number(/holdings (\d+)/.exec(r.reason)?.[1] ?? 0) }))
    .filter((r) => r.holdings >= CRITERIA.minHoldings && !bench.has(r.address));
  console.log(`${candidates.length} candidates in bench/sample-frame.json rejected with >= ${CRITERIA.minHoldings} holdings; checking up to ${max}`);
  const before = (await getKeyUsage()) as unknown as { current_remaining_monthly_calls?: number };
  const looked: Record<string, unknown>[] = [];
  let picked: Record<string, unknown> | null = null;
  for (const c of candidates.slice(skip, skip + max)) {
    const t0 = Date.now();
    try {
      const painted = await scanWallet(c.address, { fresh: true });
      const scan = await deepenScan(painted);
      const quotes = new Map<string, Quote>();
      let view = buildView(scan, 1, quotes, null);
      const m = view.summary;
      const modelRatio = m.landsTotalUsd > 0 ? m.claimTotalUsd / m.landsTotalUsd : null;
      if (scan.totalHoldings < CRITERIA.minHoldings || (modelRatio !== null && modelRatio < 1.5)) {
        looked.push({ address: c.address, holdings: scan.totalHoldings, modelOnlyClaimOverLands: modelRatio && +modelRatio.toFixed(3), pass: false, fails: ["prefiltered: model-only claim/lands < 1.5 (no route checks run)"] });
        console.log(`${c.address.slice(0, 6)} prefiltered (model-only ratio ${modelRatio?.toFixed(2)})`);
        continue;
      }
      for (const t of quoteTargets(view.rows)) quotes.set(t.mint, await routeCheck(t.mint, t.amount, t.outputMint));
      const accts = await readTokenAccounts(rpcConnection(), c.address);
      const plan = planReclaim(c.address, accts);
      view = buildView(scan, 1, quotes, { empties: [], closable: { lamports: plan.lamports, count: plan.closable.length }, inputAccountLamports: {}, notInList: 0, totalAccounts: accts.length, readAt: plan.readAt });
      const s = view.summary;
      const ratio = s.landsTotalUsd > 0 ? s.claimTotalUsd / s.landsTotalUsd : null;
      const sns = await hasFavouriteDomain(c.address);
      const shape = {
        address: c.address,
        holdings: scan.totalHoldings,
        stuck: s.buckets.stuck.n,
        claimUsd: +s.claimTotalUsd.toFixed(2),
        landsUsd: +s.landsTotalUsd.toFixed(2),
        claimOverLands: ratio === null ? null : +ratio.toFixed(3),
        empties: plan.closable.length,
        snsFavouriteDomain: sns,
        routeChecks: quotes.size,
        coingeckoCalls: scan.meter.calls,
        fetchedAt: scan.fetchedAt,
        ms: Date.now() - t0,
      };
      const fails = [
        scan.totalHoldings < CRITERIA.minHoldings && `holdings ${scan.totalHoldings} < ${CRITERIA.minHoldings}`,
        s.buckets.stuck.n < CRITERIA.minStuck && `stuck ${s.buckets.stuck.n} < ${CRITERIA.minStuck}`,
        (ratio === null || ratio < CRITERIA.minClaimOverLands) && `claim/lands ${ratio?.toFixed(2) ?? "n/a"} < ${CRITERIA.minClaimOverLands}`,
        plan.closable.length < CRITERIA.minEmpties && `empties ${plan.closable.length} < ${CRITERIA.minEmpties}`,
        sns && "has an SNS favourite domain",
      ].filter(Boolean) as string[];
      looked.push({ ...shape, pass: fails.length === 0, fails });
      console.log(`${c.address.slice(0, 6)} holdings ${shape.holdings} stuck ${shape.stuck} claim ${shape.claimUsd} lands ${shape.landsUsd} ratio ${shape.claimOverLands} empties ${shape.empties} sns ${sns} → ${fails.length ? "FAIL " + fails.join("; ") : "PASS"}`);
      if (!fails.length) {
        picked = shape;
        break;
      }
    } catch (e) {
      looked.push({ address: c.address, error: String(e).slice(0, 200) });
      console.log(`${c.address.slice(0, 6)} error ${String(e).slice(0, 120)}`);
    }
  }
  const after = (await getKeyUsage()) as unknown as { current_remaining_monthly_calls?: number };
  const date = new Date().toISOString().slice(0, 10);
  const record: Record<string, unknown> = {
    date,
    ranAt: new Date().toISOString(),
    criteria: CRITERIA,
    snsCheck: "favourite_domain PDA under the SNS name-offers program (85iDfU…) absent; method not verified against a wallet known to hold a favourite domain (the public SNS APIs were unreachable and the RPC refuses getProgramAccounts on the name service)",
    candidateSource: "bench/sample-frame.json rejected, frame order, rejection line reports >= 40 holdings, not in seed/probe or seed/holdout",
    coingeckoCallsByKeyUsage:
      before.current_remaining_monthly_calls !== undefined && after.current_remaining_monthly_calls !== undefined
        ? before.current_remaining_monthly_calls - after.current_remaining_monthly_calls
        : null,
    looked,
    picked: picked ? (picked as { address: string }).address : null,
  };
  const out = `bench/sampled-pick-${date}-run${run}.json`;
  writeFileSync(out, JSON.stringify(record, null, 1) + "\n");
  record.candidatesChecked = { skip, max };
  writeFileSync(out, JSON.stringify(record, null, 1) + "\n");
  const demo = JSON.parse(readFileSync("seed/demo-wallets.json", "utf8"));
  demo.sampled = picked
    ? { address: (picked as { address: string }).address, date, criteria: `seed-data.md item 2 (all met; see ${out})`, measured: picked }
    : null;
  demo.sampledNote = picked ? "chosen by scripts/pick-sampled.ts from model-shape criteria; never a bench wallet" : `no candidate met every criterion on ${date} (${out}): the button is dropped, criteria not relaxed`;
  writeFileSync("seed/demo-wallets.json", JSON.stringify(demo, null, 1) + "\n");
  console.log(picked ? `picked ${(picked as { address: string }).address}` : "no wallet met every criterion; button dropped");
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});

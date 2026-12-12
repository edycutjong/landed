// The prediction a Sell is judged against, recomputed from FRESH data immediately before a transaction is built
// (architecture step 9; build-plan K3): the holding from RPC, the token's pools from CoinGecko `tokens/multi` +
// `tokens/{mint}/pools` and their reserves + spot from `pools/multi` (no scan cache; CoinGecko's edge cache is ≤ 10 s),
// pool fees from on-chain state, then the frozen exit model. One route quote at the same size goes beside it.
// Used by scripts/sell-cli.ts now and by /api/build-swap in B4, so the CLI and the UI predict the same way.
import { Connection, PublicKey } from "@solana/web3.js";
import { getPoolsMulti, getTokenPools, getTokensMulti, type BalanceRow, type Resource } from "./cg";
import { buildPositions, toPool } from "./normalize";
import { appraise, networkFeeUsd, orient, outTokens } from "./exit-model";
import { readOnchainFees } from "./pool-fee-rpc";
import { VERDICTS } from "./frozen";
import { USDC_MINT, USDT_MINT, WSOL_MINT, isExitQuote } from "./mints";
import { quote as jupQuote, routePools, JupiterError, type JupQuote } from "./jupiter";
import { readVaultReserves, VAULT_LAYOUTS, type VaultDiag } from "./vaults";
import type { Appraisal, Position, Quote } from "./types";

const strip = (id: string) => id.replace(/^solana_/, "");
export const OUT_DECIMALS: Readonly<Record<string, number>> = { [WSOL_MINT]: 9, [USDC_MINT]: 6, [USDT_MINT]: 6 };

export interface Holding {
  account: string;
  program: string;
  amountRaw: bigint;
  decimals: number;
  /** every account of this mint the wallet has (a wallet can hold a mint in more than one account) */
  accounts: number;
}

/** The wallet's largest account of `mint` (Token or Token-2022), read over RPC now. null = holds none. */
export async function readHolding(conn: Connection, owner: string, mint: string): Promise<Holding | null> {
  const r = await conn.getParsedTokenAccountsByOwner(new PublicKey(owner), { mint: new PublicKey(mint) }, "confirmed");
  let best: Holding | null = null;
  for (const v of r.value) {
    const info = (v.account.data as { parsed: { info: { tokenAmount: { amount: string; decimals: number }; state: string } } }).parsed.info;
    const amt = BigInt(info.tokenAmount.amount);
    if (info.state !== "initialized") continue;
    if (!best || amt > best.amountRaw)
      best = { account: v.pubkey.toBase58(), program: v.account.owner.toBase58(), amountRaw: amt, decimals: info.tokenAmount.decimals, accounts: 0 };
  }
  if (best) best.accounts = r.value.length;
  return best && best.amountRaw > BigInt(0) ? best : null;
}

/** floor(amount × fraction) in raw units; fraction 1 = the whole balance exactly. */
export function sizeRaw(amountRaw: bigint, fraction: number): bigint {
  if (!(fraction > 0 && fraction <= 1)) throw new Error(`fraction must be in (0, 1], got ${fraction}`);
  if (fraction === 1) return amountRaw;
  return (amountRaw * BigInt(Math.round(fraction * 1_000_000))) / BigInt(1_000_000);
}

export const toQuote = (q: JupQuote | null, input: string, output: string, inRaw: bigint, err?: JupiterError): Quote => ({
  inputMint: input,
  outputMint: output,
  inRaw: inRaw.toString(),
  outRaw: q?.outAmount ?? null,
  outDecimals: OUT_DECIMALS[output] ?? 0,
  outUsd: null,
  thresholdOut: q?.otherAmountThreshold ?? null,
  routePools: q ? routePools(q) : [],
  fetchedAt: new Date().toISOString(),
  status: q ? "ok" : err && (err.code === "COULD_NOT_FIND_ANY_ROUTE" || err.code === "NO_ROUTES_FOUND" || err.code === "TOKEN_NOT_TRADABLE") ? "no-route" : "unavailable",
  error: err?.message,
});

export interface SellPrediction {
  owner: string;
  mint: string;
  symbol: string;
  holding: { account: string; program: string; amountRaw: string; decimals: number; accounts: number };
  fraction: number;
  amountInRaw: string;
  /** CoinGecko fetch window for this prediction (tokens → pools), ISO */
  coingecko: { fetchStartedAt: string; fetchedAt: string; priceUsd: number | null; solPriceUsd: number | null; outPriceUsd: number | null; poolsSeen: number };
  appraisal: Pick<Appraisal, "bucket" | "thinLabel" | "classVerdict" | "dexClass" | "haircut" | "claimUsd" | "usd" | "netUsd" | "eligible" | "excludedReason" | "stuckReason" | "outputLabel" | "outputMint" | "basisHaircut" | "errorVsQuote" | "routeBadge" | "stale">;
  pool: null | { address: string; dex: string; dexClass: string; feePct: number | null; feeSource: string | null; baseReserve: number | null; quoteReserve: number | null; reserveUsd: number | null; spotQuotePerBase: number | null; lastTradeAt: number | null };
  /** THE gated number: the model's output in raw units of the output token. */
  predictedOutRaw: string | null;
  predictedOutUi: number | null;
  outDecimals: number | null;
  route: null | { outRaw: string; minOutRaw: string; slippageBps: number; pools: string[]; labels: string[]; usesModelPool: boolean; modelVsRoutePct: number | null; contextSlot: number | null; fetchedAt: string };
  routeError?: string;
  /** "no-route" (Jupiter answered: no route) vs "unavailable" (429 / 5xx / unreachable — says nothing about the token). */
  routeStatus?: "ok" | "no-route" | "unavailable" | null;
  /** cpmm only, reported beside the gate: the same closed form on the pool's own vault balances read now */
  vault: (VaultDiag & { predictedOutRaw?: string; vsGatedPct?: number; note?: string }) | { status: "skipped"; reason: string };
  quote: JupQuote | null;
}

/**
 * Fresh prediction for selling `fraction` of `owner`'s `mint`. `extraPools` (e.g. the plan's pre-registered model pool)
 * are always fetched too, so the record shows whether the model still picks it.
 */
export async function predictSell(
  conn: Connection,
  p: { owner: string; mint: string; fraction: number; slippageBps: number; extraPools?: string[]; holding?: Holding | null },
): Promise<SellPrediction> {
  const holding = p.holding === undefined ? await readHolding(conn, p.owner, p.mint) : p.holding;
  if (!holding) throw new Error(`${p.owner} holds no ${p.mint}`);
  const amountIn = sizeRaw(holding.amountRaw, p.fraction);
  if (amountIn <= BigInt(0)) throw new Error("size rounds to 0 raw units");

  const fetchStartedAt = new Date().toISOString();
  const tokens = await getTokensMulti([p.mint, WSOL_MINT, USDC_MINT, USDT_MINT]);
  const listed = await getTokenPools(p.mint);
  const poolIds = [
    ...new Set([
      ...tokens.included.filter((r) => r.type === "pool").map((r) => strip(r.id)),
      ...listed.data.map((r) => (r.attributes.address as string) ?? strip(r.id)),
      ...(p.extraPools ?? []),
    ]),
  ];
  const pools = poolIds.length ? await getPoolsMulti(poolIds) : { data: [] as Resource[], included: [] as Resource[] };
  const fetchedAt = new Date().toISOString();
  const fees = await readOnchainFees(conn, pools.data.map((x) => x.attributes.address as string));
  const owners = new Map(fees.accounts.map((a) => [a.address, a.owner]));

  const tok = tokens.data.find((t) => (t.attributes.address as string) === p.mint);
  const sol = tokens.data.find((t) => (t.attributes.address as string) === WSOL_MINT);
  const priceUsd = tok ? Number(tok.attributes.price_usd) : NaN;
  const solPriceUsd = sol ? Number(sol.attributes.price_usd) : NaN;
  const ui = Number(holding.amountRaw) / 10 ** holding.decimals;
  const row: BalanceRow = {
    address: p.mint,
    balance: String(ui),
    balance_raw: holding.amountRaw.toString(),
    coingecko_coin_id: (tok?.attributes.coingecko_coin_id as string) ?? null,
    decimals: holding.decimals,
    name: (tok?.attributes.name as string) ?? p.mint,
    network: "solana",
    price_usd: tok ? (tok.attributes.price_usd as string) : null,
    symbol: (tok?.attributes.symbol as string) ?? "?",
    token_type: "non_native",
    total_reserve_in_usd: (tok?.attributes.total_reserve_in_usd as string) ?? null,
    value_usd: Number.isFinite(priceUsd) ? String(ui * priceUsd) : null,
  } as BalanceRow;
  // step 1 (tokens/multi top_pools) exactly as the scan builds it, then step 2's rule (lib/scan.ts deepenScan): every
  // tokens/{mint}/pools row whose other side is SOL/USDC/USDT and is not attached yet, plus the plan's own pool
  const built = buildPositions({ balances: [row], tokens, pools, fees: fees.fees, owners, scanCap: 1 });
  const pos: Position | undefined = built.positions[0];
  if (!pos) throw new Error("position could not be built from CoinGecko data");
  const byAddr = new Map(pools.data.map((r) => [strip(r.id), r]));
  for (const addr of poolIds) {
    if (pos.pools.some((x) => x.address === addr)) continue;
    const pool = toPool(byAddr.get(addr), undefined, fees.fees, owners);
    if (!pool) continue;
    const other = pool.baseMint === p.mint ? pool.quoteMint : pool.quoteMint === p.mint ? pool.baseMint : null;
    if (other && isExitQuote(other)) pos.pools.push(pool);
  }
  // no SOL price → the network fee cannot be priced: refuse rather than predict with a fee of 0 (a2a r03)
  if (!Number.isFinite(solPriceUsd) || solPriceUsd <= 0) throw new Error("CoinGecko returned no SOL price just now, so the network fee cannot be priced. Try again in a moment");
  const fee = networkFeeUsd(solPriceUsd);
  const modelOnly = appraise(pos, { fraction: p.fraction, verdicts: VERDICTS, networkFeeUsd: fee });
  const outMint = modelOnly.outputMint;
  const outDecimals = outMint ? OUT_DECIMALS[outMint] ?? null : null;
  const outTok = outMint ? tokens.data.find((t) => (t.attributes.address as string) === outMint) : undefined;
  const outPriceUsd = outTok && Number(outTok.attributes.price_usd) > 0 ? Number(outTok.attributes.price_usd) : null;

  // one route quote at the same size, into the model pool's exit asset
  let q: JupQuote | null = null;
  let routeErr: JupiterError | undefined;
  if (outMint) {
    try {
      q = await jupQuote({ inputMint: p.mint, outputMint: outMint, amount: amountIn, slippageBps: p.slippageBps });
    } catch (e) {
      if (e instanceof JupiterError) routeErr = e;
      else throw e;
    }
  }
  const routeQ = outMint ? toQuote(q, p.mint, outMint, amountIn, routeErr) : undefined;
  // the product's appraisal with the route beside it (route disagreement > 10% etc. is decided by the same code)
  const a = p.fraction === 1 && routeQ ? appraise(pos, { fraction: 1, verdicts: VERDICTS, networkFeeUsd: fee, route: routeQ }) : modelOnly;

  const predictedOutUi = modelOnly.outAmount;
  const predictedOutRaw = predictedOutUi !== null && outDecimals !== null ? BigInt(Math.floor(predictedOutUi * 10 ** outDecimals)) : null;
  const pool = modelOnly.pool;

  // vault diagnostic: cpmm only
  let vault: SellPrediction["vault"] = { status: "skipped", reason: "model pool is not class cpmm" };
  if (pool && modelOnly.dexClass === "cpmm" && outMint && outDecimals !== null) {
    const d = await readVaultReserves(conn, pool.address);
    const L = d.status === "ok" ? Object.values(VAULT_LAYOUTS).find((x) => x.label === d.layout) : undefined;
    if (d.status === "ok" && L && !L.depthIsVault) vault = { ...d, note: `no vault prediction: ${L.depthNote}` };
    else if (d.status === "ok") {
      const xRaw = BigInt(d.reserves[p.mint] ?? "0");
      const yRaw = BigInt(d.reserves[outMint] ?? "0");
      const o = orient(pool, p.mint);
      if (xRaw > BigInt(0) && yRaw > BigInt(0) && o.ok) {
        const x = Number(xRaw) / 10 ** holding.decimals;
        const y = Number(yRaw) / 10 ** outDecimals;
        const out = outTokens(Number(amountIn) / 10 ** holding.decimals, { y, xVirt: x, f: o.side.f });
        const outRaw = BigInt(Math.floor(out * 10 ** outDecimals));
        vault = {
          ...d,
          predictedOutRaw: outRaw.toString(),
          vsGatedPct: predictedOutRaw && predictedOutRaw > BigInt(0) ? +((Number(outRaw) / Number(predictedOutRaw) - 1) * 100).toFixed(3) : undefined,
        };
      } else vault = { ...d };
    } else vault = d;
  }

  const route = q
    ? {
        outRaw: q.outAmount,
        minOutRaw: q.otherAmountThreshold,
        slippageBps: q.slippageBps,
        pools: routePools(q),
        labels: q.routePlan.map((r) => r.swapInfo.label ?? "?"),
        usesModelPool: !!pool && routePools(q).includes(pool.address),
        modelVsRoutePct: predictedOutRaw !== null && BigInt(q.outAmount) > BigInt(0) ? +((Number(predictedOutRaw) / Number(q.outAmount) - 1) * 100).toFixed(3) : null,
        contextSlot: (q.contextSlot as number | undefined) ?? null,
        fetchedAt: new Date().toISOString(),
      }
    : null;

  return {
    owner: p.owner,
    mint: p.mint,
    symbol: pos.symbol,
    holding: { account: holding.account, program: holding.program, amountRaw: holding.amountRaw.toString(), decimals: holding.decimals, accounts: holding.accounts },
    fraction: p.fraction,
    amountInRaw: amountIn.toString(),
    coingecko: { fetchStartedAt, fetchedAt, priceUsd: Number.isFinite(priceUsd) ? priceUsd : null, solPriceUsd: Number.isFinite(solPriceUsd) ? solPriceUsd : null, outPriceUsd, poolsSeen: pools.data.length },
    appraisal: {
      bucket: a.bucket,
      thinLabel: a.thinLabel,
      classVerdict: a.classVerdict,
      dexClass: a.dexClass,
      haircut: a.haircut,
      claimUsd: a.claimUsd,
      usd: a.usd,
      netUsd: a.netUsd,
      eligible: a.eligible,
      excludedReason: a.excludedReason,
      stuckReason: a.stuckReason,
      outputLabel: a.outputLabel,
      outputMint: a.outputMint,
      basisHaircut: a.basisHaircut,
      errorVsQuote: a.errorVsQuote,
      routeBadge: a.routeBadge,
      stale: a.stale,
    },
    pool: pool
      ? { address: pool.address, dex: pool.dex, dexClass: pool.dexClass, feePct: pool.feePct, feeSource: pool.feeSource, baseReserve: pool.baseReserve, quoteReserve: pool.quoteReserve, reserveUsd: pool.reserveUsd, spotQuotePerBase: pool.spotQuotePerBase, lastTradeAt: pool.lastTradeAt }
      : null,
    predictedOutRaw: predictedOutRaw?.toString() ?? null,
    predictedOutUi,
    outDecimals,
    route,
    routeError: routeErr?.message,
    routeStatus: routeQ ? (routeQ.status as "ok" | "no-route" | "unavailable") : null,
    vault,
    quote: q,
  };
}

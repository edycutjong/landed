// Server-only: read pool fee state over RPC and decode it with the pure decoders in pool-fee.ts.
import { Connection, PublicKey } from "@solana/web3.js";
import {
  PROGRAMS,
  decodeDammV2BaseFee,
  decodeDlmmBaseFee,
  decodePumpSwapGlobalFee,
  decodeRaydiumAmmV4Fee,
  decodeRaydiumClmmConfigFee,
  decodeRaydiumCpmmConfigFee,
  decodeWhirlpoolFee,
  raydiumClmmConfigBytes,
  raydiumCpmmConfigBytes,
  type DecodedFee,
} from "./pool-fee";

export interface RawAccount {
  address: string;
  owner: string;
  data: Uint8Array;
}

const DECODERS: Record<string, (d: Uint8Array) => DecodedFee> = {
  [PROGRAMS.orca]: decodeWhirlpoolFee,
  [PROGRAMS.raydiumAmmV4]: decodeRaydiumAmmV4Fee,
  [PROGRAMS.meteoraDlmm]: decodeDlmmBaseFee,
  [PROGRAMS.meteoraDammV2]: decodeDammV2BaseFee,
};

/** Pools whose fee lives in a separate config account: where the pointer sits, and how to decode the config. */
const CONFIG_POOLS: Record<string, { pointer: (d: Uint8Array) => Uint8Array; decode: (d: Uint8Array) => DecodedFee }> = {
  [PROGRAMS.raydiumClmm]: { pointer: raydiumClmmConfigBytes, decode: decodeRaydiumClmmConfigFee },
  [PROGRAMS.raydiumCpmm]: { pointer: raydiumCpmmConfigBytes, decode: decodeRaydiumCpmmConfigFee },
};

/** Every PumpSwap pool pays the fee in the program's one GlobalConfig account. */
export const PUMPSWAP_GLOBAL_CONFIG = PublicKey.findProgramAddressSync([Buffer.from("global_config")], new PublicKey(PROGRAMS.pumpSwap))[0].toBase58();

/** Config account addresses (pool → config) for pools whose fee lives in a config account. */
export function configAddresses(accounts: RawAccount[]): Map<string, string> {
  const m = new Map<string, string>();
  for (const a of accounts) {
    if (a.owner === PROGRAMS.pumpSwap) {
      m.set(a.address, PUMPSWAP_GLOBAL_CONFIG);
      continue;
    }
    const c = CONFIG_POOLS[a.owner];
    if (!c) continue;
    try {
      m.set(a.address, new PublicKey(c.pointer(a.data)).toBase58());
    } catch {
      /* skip: falls back to the DEX default */
    }
  }
  return m;
}

/** Pure: decode fees from pool accounts (+ config accounts). The program owner decides the decoder, never the DEX label. */
export function decodeFees(accounts: RawAccount[], configs: ReadonlyMap<string, RawAccount>): Map<string, DecodedFee> {
  const out = new Map<string, DecodedFee>();
  const cfgOf = configAddresses(accounts);
  for (const a of accounts) {
    try {
      const dec = DECODERS[a.owner];
      if (dec) {
        out.set(a.address, dec(a.data));
        continue;
      }
      const cfg = configs.get(cfgOf.get(a.address) ?? "");
      if (!cfg || cfg.owner !== a.owner) continue;
      if (a.owner === PROGRAMS.pumpSwap) out.set(a.address, decodePumpSwapGlobalFee(cfg.data));
      else out.set(a.address, CONFIG_POOLS[a.owner].decode(cfg.data));
    } catch {
      /* a layout check failed: no on-chain fee for this pool; resolveFee falls back to the labelled default */
    }
  }
  return out;
}

/** RPC Fast rejects getMultipleAccounts with more than 5 keys ("Too many inputs provided; max 5", measured 2026-12-12). */
export const RPC_MULTI_MAX = 5;
const RPC_CONCURRENCY = 16; // RPC Fast: 500 req/s; 16 × 5-key batches in flight

async function getAccounts(conn: Connection, addresses: string[]): Promise<RawAccount[]> {
  const batches: string[][] = [];
  for (let i = 0; i < addresses.length; i += RPC_MULTI_MAX) batches.push(addresses.slice(i, i + RPC_MULTI_MAX));
  const out: RawAccount[][] = new Array(batches.length);
  let next = 0;
  const worker = async () => {
    while (next < batches.length) {
      const i = next++;
      const keys = batches[i];
      const infos = await conn.getMultipleAccountsInfo(keys.map((k) => new PublicKey(k)));
      out[i] = [];
      infos.forEach((info, j) => {
        if (info) out[i].push({ address: keys[j], owner: info.owner.toBase58(), data: new Uint8Array(info.data) });
      });
    }
  };
  await Promise.all(Array.from({ length: Math.min(RPC_CONCURRENCY, batches.length) }, worker));
  return out.flat();
}

/** Reads pool accounts (and CLMM configs) for the given pools. Returns the raw accounts too, so scripts can record them. */
export async function readOnchainFees(
  conn: Connection,
  poolAddresses: string[],
): Promise<{ fees: Map<string, DecodedFee>; accounts: RawAccount[]; configs: RawAccount[] }> {
  const accounts = await getAccounts(conn, [...new Set(poolAddresses)]);
  const cfgAddrs = [...new Set(configAddresses(accounts).values())];
  const configs = cfgAddrs.length ? await getAccounts(conn, cfgAddrs) : [];
  const fees = decodeFees(accounts, new Map(configs.map((c) => [c.address, c])));
  return { fees, accounts, configs };
}

export function rpcConnection(): Connection {
  const url = process.env.SOLANA_RPC_URL ?? process.env.RPC_URL;
  const token = process.env.SOLANA_RPC_TOKEN ?? process.env.RPC_TOKEN;
  if (!url) throw new Error("SOLANA_RPC_URL is not set (server env)");
  return new Connection(url, {
    commitment: "confirmed",
    httpHeaders: token ? { "x-token": token } : undefined,
    // resolve the global fetch at call time (web3.js otherwise captures it once at module load)
    fetch: (input, init) => globalThis.fetch(input as RequestInfo, init as RequestInit),
  });
}

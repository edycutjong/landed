// The wallets WE picked: seed lists (probe, holdout), the demo wallets. Scans of these do not move the /proof counter,
// so "wallets scanned (team excluded)" is not inflated by our own demo clicks and test runs.
import probe from "../seed/probe-wallets.json";
import holdout from "../seed/holdout-wallets.json";
import demo from "../seed/demo-wallets.json";

type W = { address?: string } | null | undefined;
type List = { wallets: W[] };

function fromDemo(d: unknown): string[] {
  return Object.values(d as Record<string, unknown>)
    .map((v) => (v && typeof v === "object" ? (v as W)?.address : undefined))
    .filter((a): a is string => typeof a === "string");
}

export const TEAM_WALLETS: ReadonlySet<string> = new Set([
  ...(probe as List).wallets.map((w) => w?.address),
  ...(holdout as List).wallets.map((w) => w?.address),
  ...fromDemo(demo),
].filter((a): a is string => typeof a === "string"));

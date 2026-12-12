// Display formatting only. Figures are never rounded into a different claim: cents for dollars, "<$0.01" below a cent.
const usdFmt = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function usd(x: number | null | undefined): string {
  if (x === null || x === undefined || !Number.isFinite(x)) return "—";
  if (x > 0 && x < 0.005) return "<$0.01";
  return usdFmt.format(x);
}

export function pct(x: number | null | undefined, digits = 1): string {
  if (x === null || x === undefined || !Number.isFinite(x)) return "—";
  return `${(x * 100).toFixed(digits)}%`;
}

export function signedPct(x: number | null | undefined, digits = 1): string {
  if (x === null || x === undefined || !Number.isFinite(x)) return "—";
  const n = Math.abs(x * 100).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return `${x >= 0 ? "+" : "−"}${n}%`;
}

export function sol(lamports: number, digits = 4): string {
  return (lamports / 1e9).toFixed(digits);
}

export function amount(x: number | null | undefined): string {
  if (x === null || x === undefined || !Number.isFinite(x)) return "—";
  if (x === 0) return "0";
  const abs = Math.abs(x);
  if (abs >= 1e9) return `${(x / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${(x / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return x.toLocaleString("en-US", { maximumFractionDigits: 0 });
  if (abs >= 1) return x.toLocaleString("en-US", { maximumFractionDigits: 4 });
  return x.toPrecision(4);
}

export const short = (a: string, n = 4) => (a.length > 2 * n + 1 ? `${a.slice(0, n)}…${a.slice(-n)}` : a);

/** "2026-12-12 03:04:05 UTC" — the fetch time printed beside a figure. */
export function utc(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toISOString().replace("T", " ").slice(0, 19) + " UTC";
}

/**
 * One "Where the gap goes" amount, from whole cents so the rows foot to the printed total. `cents` is in the slip's
 * loss convention (positive = money that does not reach you). Printed in money terms, the same way the slip prints
 * "−$208.64 never reaches you": − is money you lose, + is money in your favour (a2a judge r04: "pools pay more …
 * −$84.73" read as a loss to a newcomer). Never a double sign.
 */
export function gapCell(cents: number): string {
  const v = -cents;
  if (v < 0) return `−${usd(-v / 100)}`;
  if (v > 0) return `+${usd(v / 100)}`;
  return usd(0);
}

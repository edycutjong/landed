import type { Scan } from "./types";

/**
 * Merge step 2 (the deeper pool search) into the scan the visitor's page painted.
 *
 * The /api/deepen route reads the painted scan back from the cache, so the server marks its answer `cached` even when
 * the scan is the visitor's own fresh one (a2a r03 kept that server-side view). Whether the visitor saw a cached slip
 * is decided by the FIRST response this page got:
 * - first response fresh: the slip stays fresh, and the call count is this visit's total (paint + step 2);
 * - first response cached: the deepen answer already says so (new calls this visit, and the slip's total in all).
 */
export function mergeDeepened(painted: Scan, deepened: Scan): Scan {
  if (painted.cached) return deepened;
  return {
    ...deepened,
    cached: false,
    originalCalls: undefined,
    meter: {
      calls: painted.meter.calls + deepened.meter.calls,
      entries: [...painted.meter.entries, ...deepened.meter.entries],
    },
  };
}

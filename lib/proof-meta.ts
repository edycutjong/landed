// What the /proof scan counter counts, in one place so the page can say it in words.
// EPOCH: the counter keys carry it. Scans made before the epoch began (our build and QA scans of 12 Dec, which went to
// the unversioned keys) are not in it; bump the epoch (and COUNTER_SINCE) to start the count again, e.g. before the
// judging window, after the team's own final checks.
export const COUNTER_EPOCH = "e1";
export const COUNTER_SINCE = "2026-12-12";

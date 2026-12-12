"use client";
import { useEffect, useState } from "react";

type State = { phase: "loading" } | { phase: "ok"; scans: number; wallets: number; since: string } | { phase: "unavailable"; since: string };

/** "Wallets scanned (team excluded)": read live from the shared store; if it cannot be read the page says so and prints no number. */
export function ScanCounter({ since }: { since: string }) {
  const [s, setS] = useState<State>({ phase: "loading" });
  useEffect(() => {
    let live = true;
    fetch("/api/counter")
      .then((r) => r.json())
      .then((j) => live && setS(j.ok ? { phase: "ok", scans: j.scans, wallets: j.wallets, since: j.since } : { phase: "unavailable", since: j.since ?? since }))
      .catch(() => live && setS({ phase: "unavailable", since }));
    return () => {
      live = false;
    };
  }, [since]);
  return (
    <div className="pf-counter" aria-live="polite">
      <span className="pf-counter-fig data">{s.phase === "ok" ? s.wallets.toLocaleString("en-US") : "—"}</span>
      <span className="pf-counter-label">
        <strong>wallets scanned (our seed and demo wallets excluded)</strong>
        <small>
          {s.phase === "loading" && "reading the shared counter…"}
          {s.phase === "ok" && `${s.scans.toLocaleString("en-US")} scans since ${s.since}; distinct wallets are estimated (HyperLogLog, about 1% error). The wallets we picked ourselves are not counted.`}
          {s.phase === "unavailable" && "The shared counter cannot be read right now, so no number is shown. It is never estimated."}
        </small>
      </span>
    </div>
  );
}

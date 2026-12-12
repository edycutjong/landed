"use client";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { parseAddress } from "@/lib/address";

export function PasteForm() {
  const router = useRouter();
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const go = (raw: string) => {
    const a = parseAddress(raw);
    if (!a) {
      setError(raw.trim() ? "That is not a Solana address: base58, 32 to 44 characters." : "Paste a Solana wallet address first.");
      return;
    }
    setError("");
    start(() => router.push(`/w/${a}`));
  };
  return (
    <form
      className="paste-form"
      onSubmit={(e) => {
        e.preventDefault();
        go(value);
      }}
      noValidate
    >
      <label htmlFor="addr" className="visually-hidden">
        Solana wallet address
      </label>
      <div className="paste-row">
        <input
          id="addr"
          className="field"
          inputMode="text"
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          placeholder="paste any Solana wallet address"
          value={value}
          aria-invalid={!!error}
          aria-describedby="addr-err"
          onChange={(e) => {
            setValue(e.target.value);
            if (error) setError("");
          }}
          onPaste={(e) => {
            const t = e.clipboardData.getData("text");
            if (parseAddress(t)) {
              e.preventDefault();
              setValue(t.trim());
              go(t);
            }
          }}
        />
        <button className="btn" type="submit" disabled={pending} aria-busy={pending}>
          {pending ? "Opening the slip…" : "Find what lands"}
        </button>
      </div>
      <p id="addr-err" className="paste-error" role="alert">
        {error}
      </p>
    </form>
  );
}

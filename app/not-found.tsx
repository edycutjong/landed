import Link from "next/link";
import { Masthead } from "./_components/Masthead";

export default function NotFound() {
  return (
    <main className="frame">
      <Masthead />
      <h1 style={{ fontFamily: "var(--font-display)", fontWeight: 400 }}>No slip here</h1>
      <p>That is not a Solana wallet address (base58, 32 to 44 characters).</p>
      <p>
        <Link href="/">Paste another wallet</Link>
      </p>
    </main>
  );
}

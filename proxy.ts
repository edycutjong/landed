// /w/<not an address> → a real 404 (the page streams, so notFound() inside it cannot change the status code).
import { NextResponse, type NextRequest } from "next/server";

const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export function proxy(req: NextRequest) {
  const seg = decodeURIComponent(req.nextUrl.pathname.slice(3)).trim();
  if (!ADDRESS.test(seg)) return NextResponse.rewrite(new URL("/_no-such-address", req.url));
  return NextResponse.next();
}

export const config = { matcher: "/w/:path*" };

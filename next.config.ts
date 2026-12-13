import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  // this repo is public at submission: no generated agent files inside it
  agentRules: false,
  experimental: { agentUpgrade: false },
  // /proof reads receipts/*.receipt.json at render time: make sure they ship with the deployment
  outputFileTracingIncludes: { "/proof": ["./receipts/**/*"] },
  // the landing page and the pitch deck are static files in public/; serve them at /landing and /deck
  async rewrites() {
    return {
      beforeFiles: [
        { source: "/landing", destination: "/landing/index.html" },
        { source: "/deck", destination: "/deck/index.html" },
        { source: "/blog/:slug", destination: "/blog/:slug/index.html" },
      ],
    };
  },
};

export default nextConfig;

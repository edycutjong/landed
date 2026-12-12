import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  // this repo is public at submission: no generated agent files inside it
  agentRules: false,
  experimental: { agentUpgrade: false },
  // /proof reads receipts/*.receipt.json at render time: make sure they ship with the deployment
  outputFileTracingIncludes: { "/proof": ["./receipts/**/*"] },
};

export default nextConfig;

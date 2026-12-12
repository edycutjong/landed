import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  // this repo is public at submission: no generated agent files inside it
  agentRules: false,
  experimental: { agentUpgrade: false },
};

export default nextConfig;

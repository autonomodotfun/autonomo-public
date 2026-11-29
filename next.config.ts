import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // PGlite ships WASM + data files that must be loaded from node_modules at runtime.
  serverExternalPackages: ["@electric-sql/pglite"],
  images: { remotePatterns: [{ protocol: "https", hostname: "**" }] },
  // The ERC-8004 agent registration file, readable from agent explorers in the browser.
  async headers() {
    return [{ source: "/.well-known/:path*", headers: [{ key: "Access-Control-Allow-Origin", value: "*" }] }];
  },
  // A retired official API's project page goes to the API that replaced it (src/lib/gateway/retired.ts), so old links land
  // somewhere useful. retired.test.ts checks this list against that file.
  // A plain /projects is answered by /explore, the same directory page without search options, which is cached whole.
  // Any address that carries one of the directory's own options still goes to /projects and renders per visit.
  // Options the directory doesn't know are ignored, so adding one can't get past the cache. Keep this list in step
  // with readState in src/app/projects/directory.tsx.
  async rewrites() {
    const options = ["view", "q", "category", "network", "topic", "price", "all", "sort", "page"];
    return {
      beforeFiles: [
        { source: "/projects", missing: options.map((key) => ({ type: "query" as const, key })), destination: "/explore" },
      ],
      afterFiles: [],
      fallback: [],
    };
  },
  async redirects() {
    return [{ source: "/projects/token-price", destination: "/projects/token-lookup", permanent: true }];
  },
};

export default nextConfig;

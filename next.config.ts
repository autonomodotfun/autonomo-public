import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // PGlite ships WASM + data files that must be loaded from node_modules at runtime.
  serverExternalPackages: ["@electric-sql/pglite"],
  images: { remotePatterns: [{ protocol: "https", hostname: "**" }] },
  // The ERC-8004 agent registration file, readable from agent explorers in the browser.
  async headers() {
    // The public API routes that are cached whole can't have an OPTIONS handler of their own (see cachedRoute in
    // src/lib/api.ts), so the headers a browser's preflight needs are set here.
    const cors = [
      { key: "Access-Control-Allow-Origin", value: "*" },
      { key: "Access-Control-Allow-Methods", value: "GET, OPTIONS" },
    ];
    return [
      { source: "/.well-known/:path*", headers: [{ key: "Access-Control-Allow-Origin", value: "*" }] },
      ...["/api/v1/stats", "/api/v1/gateways", "/api/v1/projects", "/api/v1/projects-first", "/openapi.json"].map((source) => ({ source, headers: cors })),
    ];
  },
  // A retired official API's project page goes to the API that replaced it (src/lib/gateway/retired.ts), so old links land
  // somewhere useful. retired.test.ts checks this list against that file.
  // A plain /projects is answered by /explore, the same directory page without search options, which is cached whole.
  // Any address that carries one of the directory's own options still goes to /projects and renders per visit.
  // Options the directory doesn't know are ignored, so adding one can't get past the cache. Keep this list in step
  // with readState in src/app/projects/directory.tsx.
  async rewrites() {
    const options = ["view", "q", "category", "network", "topic", "price", "all", "sort", "page"];
    // Keep in step with PROJECT_OPTIONS in src/app/api/v1/projects/list.ts.
    const apiOptions = ["q", "category", "network", "active", "topic", "price", "sort", "page", "limit"];
    return {
      beforeFiles: [
        { source: "/projects", missing: options.map((key) => ({ type: "query" as const, key })), destination: "/explore" },
        // The same for the directory's API: without one of its options it is the first page, cached whole.
        { source: "/api/v1/projects", missing: apiOptions.map((key) => ({ type: "query" as const, key })), destination: "/api/v1/projects-first" },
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

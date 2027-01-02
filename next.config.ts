import { withBotId } from "botid/next/config";
import type { NextConfig } from "next";

// The owner's session cookie: SESSION_COOKIE in src/lib/auth/session.ts, which can't be loaded here.
// dashboard-config.test.ts checks the two are the same.
const signedIn = { type: "cookie" as const, key: "autonomo_session" };

// The partners' logos (src/components/*-logo.tsx). By name, so a picture that changes often never lands here by accident.
const LOGOS = [
  "/borro-logo.png", "/enclaus-logo.jpg", "/gloam-wordmark-white.svg", "/hey-research-logo.png", "/kann-audits-logo.jpg", "/latens-logo.jpg",
  "/nomad-logo.jpg", "/oak-logo.jpg", "/offrouter-logo.jpg", "/orbio-logo.jpg", "/paparazzi-logo.jpg", "/priors-logo.jpg", "/qhooks-logo.png",
  "/raeto-logo.jpg", "/tokyo-futuro-logo.png",
];

const nextConfig: NextConfig = {
  // PGlite ships WASM + data files that must be loaded from node_modules at runtime.
  serverExternalPackages: ["@electric-sql/pglite"],
  // The picture of a shared report reads its font from disk, so the two files go along with it.
  outputFileTracingIncludes: { "/r/[id]/card.png": ["./src/assets/fonts/*.ttf"] },
  // No page has its pictures resized (they are plain <img> tags), so the resizer takes nothing: no other site's
  // pictures and none of ours, only the build's own files, which Next.js always lets in. Keep both lists here. Without
  // localPatterns it takes every picture on this site, and `unoptimized` doesn't close it, because Vercel's build
  // adapter ignores it. A page that needs next/image adds the exact paths it uses. image-resizer.test.ts checks this.
  images: { remotePatterns: [], localPatterns: [] },
  // The ERC-8004 agent registration file, readable from agent explorers in the browser.
  async headers() {
    // The public API routes that are cached whole can't have an OPTIONS handler of their own (see cachedRoute in
    // src/lib/api.ts), so the headers a browser's preflight needs are set here.
    const cors = [
      { key: "Access-Control-Allow-Origin", value: "*" },
      { key: "Access-Control-Allow-Methods", value: "GET, OPTIONS" },
    ];
    return [
      // The page where a user lets an AI app pay from their key (src/app/connect): never inside another site's frame, and
      // its address, which carries the app's request, isn't passed on.
      {
        source: "/connect/:path*",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
          { key: "Referrer-Policy", value: "no-referrer" },
        ],
      },
      // A browser keeps a partner's logo for a day instead of asking about it on every visit. A new logo gets a new name.
      ...LOGOS.map((source) => ({ source, headers: [{ key: "Cache-Control", value: "public, max-age=86400, stale-while-revalidate=604800" }] })),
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
  // A visit to /dashboard with no session cookie is answered by /dashboard-start, the signed-out view, which is cached
  // whole. A cookie that is there but expired or made up still reaches /dashboard, which shows the same view.
  async rewrites() {
    const options = ["view", "q", "category", "network", "topic", "price", "all", "sort", "page"];
    // Keep in step with PROJECT_OPTIONS in src/app/api/v1/projects/list.ts.
    const apiOptions = ["q", "category", "network", "active", "topic", "price", "sort", "page", "limit"];
    return {
      beforeFiles: [
        { source: "/projects", missing: options.map((key) => ({ type: "query" as const, key })), destination: "/explore" },
        // The same for the directory's API: without one of its options it is the first page, cached whole.
        { source: "/api/v1/projects", missing: apiOptions.map((key) => ({ type: "query" as const, key })), destination: "/api/v1/projects-first" },
        { source: "/dashboard", missing: [signedIn], destination: "/dashboard-start" },
      ],
      afterFiles: [],
      fallback: [],
    };
  },
  // The pages inside the dashboard send a visitor who isn't signed in to /dashboard. Without a session cookie that is
  // known before any page runs, so it is done here.
  async redirects() {
    return [
      { source: "/projects/token-price", destination: "/projects/token-lookup", permanent: true },
      // The allowance page lived under the Playground until Dec 17, 2026; it belongs to the hosted MCP server.
      { source: "/playground/allowance", destination: "/mcp/allowance", permanent: true },
      // The admin's APIs and Directory pages became one, Listings, on Dec 28, 2026.
      { source: "/admin/:old(apis|directory)", destination: "/admin/listings", permanent: false },
      { source: "/dashboard/:path+", missing: [signedIn], destination: "/dashboard", permanent: false },
    ];
  },
};

// Vercel BotID: adds the two proxy paths its browser check loads through (appended to beforeFiles above). The check
// guards the docs agent's questions (/api/docs/ask); see src/app/docs/search/docs-search.tsx.
export default withBotId(nextConfig);

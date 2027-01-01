// The paths each official API's gateway serves. Every official API is a route of the same upstream
// (official-apis/tools, https://tools.autonomo.fun/v1) behind the same key, so a gateway that forwarded any path would
// sell another API's answer at its own price. The gateway (src/app/x/[slug]/[[...path]]/route.ts) answers 404 for
// any other path, before a price is offered, so nobody is charged.
//
// A new official API needs its paths here (official-apis/README.md, "Adding a new official API"): until then its
// gateway serves nothing, if it uses the shared upstream. official-paths.test.ts checks this list against the tools
// API's routes, the Router's paths and the paths the Playground and the Bazaar show.
//
// A pattern is matched segment by segment; ":name" is one segment of plain characters (an address, a hash, a quote
// id), never empty, encoded or a dot segment. The query string isn't part of the path and passes as it is.

export const OFFICIAL_PATHS: Readonly<Record<string, readonly string[]>> = {
  "new-launches": ["/launches"],
  "token-lookup": ["/price/:token"],
  // Retired (src/lib/gateway/retired.ts), kept so it still works if it is ever turned back on.
  "token-price": ["/price/:token"],
  "token-risk": ["/risk/:token"],
  "holders-bundles": ["/holders/:token"],
  "buyers-sellers": ["/buyers/:token"],
  "dev-wallet": ["/dev/:token"],
  "token-report": ["/report/:token"],
  "safe-swap": ["/swap/quote", "/swap/build", "/swap/build/:quote"],
  "stock-token-gap": ["/gap", "/gap/:token"],
  "pool-depth": ["/depth/:token"],
  "sell-check": ["/sell-check/:token"],
  "trade-check": ["/trade/buy/:token", "/trade/sell/:token"],
  "token-compare": ["/compare"],
  "token-chart": ["/chart/:token"],
  "insider-check": ["/insider/:token"],
  "wallet-portfolio": ["/portfolio/:wallet"],
  "trader-profile": ["/trader/:wallet"],
  "address-profile": ["/address/:address"],
  "tx-explainer": ["/tx/:hash"],
  "tx-preview": ["/preview"],
  "payment-check": ["/payment/:hash"],
  "gas-now": ["/gas"],
  "endpoint-health": ["/endpoint"],
  "website-check": ["/site"],
  "page-reader": ["/page"],
  "ostrapad-offer-finder": ["/offers"],
  "tokyo-futuro-job-finder": ["/jobs"],
  "wallet-check": ["/wallet-check/:address"],
  "key-exposure": ["/exposure/:address"],
  "stock-company": ["/company", "/company/:token"],
  "macro-brief": ["/macro"],
  "public-data": ["/data/:source"],
};

/** The host every official API shares. */
export const TOOLS_HOST = "tools.autonomo.fun";

// Plain characters only: $ is there for /price/$autonomo, the dot for quote ids (payload.signature).
const PARAM = /^[A-Za-z0-9_.$-]{1,512}$/;

export function pathMatches(pattern: string, path: string) {
  const want = pattern.split("/");
  const got = path.split("/");
  if (want.length !== got.length) return false;
  return want.every((w, i) => (w.startsWith(":") ? PARAM.test(got[i]) && got[i] !== "." && got[i] !== ".." : w === got[i]));
}

/**
 * Whether an official API's gateway may forward this path (the part after /x/<slug>, without the query). An official
 * API with no list here is refused everything when it uses the shared upstream, and left alone when it has an
 * upstream of its own, where it can only reach itself.
 */
export function officialPathAllowed(g: { slug: string; upstreamUrl: string }, path: string) {
  // The bare address (/x/<slug>) keeps answering its price list, which directories and health checks read. A payment
  // there buys nothing: the upstream's root answers 404, so it never settles.
  if (path === "/" || path === "") return true;
  const patterns = OFFICIAL_PATHS[g.slug];
  if (patterns) return patterns.some((p) => pathMatches(p, path));
  let host = "";
  try {
    host = new URL(g.upstreamUrl).host.toLowerCase();
  } catch {}
  return host !== TOOLS_HOST;
}

/** Only answer with a query, which a form with one field can't give. Sell Check and Trade Check also ask for the caller's
 * own wallet, which must not be asked for on the page for private calls. */
const NEEDS_QUERY = new Set(["sell-check", "trade-check", "token-compare", "tx-preview", "endpoint-health", "website-check", "page-reader", "tokyo-futuro-job-finder", "public-data", "safe-swap"]);

/** How a form with one field asks an official API: its path, and what goes in it, null when it takes nothing. Null for an API that needs more. */
export function oneFieldPath(slug: string): { path: string; needs: string | null } | null {
  if (NEEDS_QUERY.has(slug)) return null;
  // The path that takes something first (/gap/:token), and only then the one without (/gap, which needs a query).
  const paths = OFFICIAL_PATHS[slug]?.filter((p) => p.split(":").length <= 2) ?? [];
  const path = paths.find((p) => p.includes(":")) ?? paths[0];
  return path ? { path, needs: /:(\w+)/.exec(path)?.[1] ?? null } : null;
}

/** The paths an official API serves, as a caller reads them: /report/<token>. */
export function officialPathsText(slug: string) {
  return (OFFICIAL_PATHS[slug] ?? []).map((p) => p.replace(/:(\w+)/g, "<$1>")).join(", ");
}

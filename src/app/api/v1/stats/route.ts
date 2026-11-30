import { cachedRoute, json } from "@/lib/api";
import { getStats } from "@/lib/directory/queries";

// Cached whole (see cachedRoute): one stored answer for every caller, whatever query is added to the address. It has
// no OPTIONS handler of its own, because a route with one is never stored; next.config.ts answers its preflight.
export const dynamic = "force-static";
export const revalidate = 300;

export const GET = cachedRoute(async () => {
  return json({ data: await getStats() });
});

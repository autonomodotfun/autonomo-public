import { cachedRoute } from "@/lib/api";
import { projectList } from "../projects/list";

// The directory's first page with no search options: what /api/v1/projects answers when the address carries none of
// them (the rewrite in next.config.ts). Cached whole (see cachedRoute), so a made-up query on that address is answered
// from the cache too. It has no OPTIONS handler of its own, because a route with one is never stored; next.config.ts
// answers its preflight.
export const dynamic = "force-static";
export const revalidate = 300;

export const GET = cachedRoute(() => projectList({}));

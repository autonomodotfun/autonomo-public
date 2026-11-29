import type { Metadata } from "next";
import { Directory, directoryMetadata } from "../projects/directory";

// The directory's first page with no search options. It reads nothing from the request, so it is rendered once and
// served to every visitor from the cache (see src/lib/prerender.ts), then rebuilt when its data changes. A plain
// /projects is answered by this page through the rewrite in next.config.ts, which keeps a burst of visits, or a flood
// of automated ones, away from the server. Its links and its canonical address all point to /projects.

export const metadata: Metadata = directoryMetadata({});

export default function ExplorePage() {
  return <Directory params={{}} />;
}

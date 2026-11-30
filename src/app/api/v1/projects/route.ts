import type { NextRequest } from "next/server";
import { options, withUpdating } from "@/lib/api";
import { projectList } from "./list";

export { options as OPTIONS };

// A directory search with options in the address (a search, a filter, a page). It reads the address, so it runs per
// request. An address with none of the directory's options never gets here: next.config.ts sends it to
// /api/v1/projects-first, which is cached whole.
export const GET = withUpdating(async (request: NextRequest) => {
  return projectList(Object.fromEntries(request.nextUrl.searchParams));
});

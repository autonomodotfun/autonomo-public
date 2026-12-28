import { json, tooBusy } from "@/lib/api";
import { parseProjectQuery, searchProjects } from "@/lib/directory/queries";
import { isTooBusy } from "@/lib/flood/flood-limits";

// The options a directory search reads from the address. Keep in step with parseProjectQuery, and with the rewrite in
// next.config.ts that sends an address carrying none of them to the cached first page.
export const PROJECT_OPTIONS = ["q", "category", "network", "active", "topic", "price", "sort", "page", "limit"];

/** One page of the directory as the API answers it. */
export async function projectList(params: Record<string, string | string[] | undefined>) {
  const found = await searchProjects(parseProjectQuery(params)).catch((e) => {
    if (isTooBusy(e)) return null;
    throw e;
  });
  if (!found) return tooBusy("Too many searches right now. Try again in a minute.");
  const { rows, total, page, limit, sort } = found;
  return json({
    data: rows.map(({ id: _id, ...p }) => ({
      ...p,
      minPriceUsd: p.minPriceUsd === null ? null : Number(p.minPriceUsd),
      url: `/projects/${p.slug}`,
    })),
    meta: { total, page, limit, sort, pages: Math.ceil(total / limit) },
  });
}

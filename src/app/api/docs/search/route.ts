import { loadDocs } from "@/lib/docs/corpus";
import { searchDocs } from "@/lib/docs/docs-text";

// Search on /docs/search: the docs sections that best match the words typed, as the visitor types. No model runs,
// so it costs nothing and has no daily limit. The same search is the same answer for everyone, so the CDN keeps it
// for a few minutes.

const MAX_QUERY_CHARS = 200;

export async function GET(request: Request) {
  const q = (new URL(request.url).searchParams.get("q") ?? "").trim().slice(0, MAX_QUERY_CHARS);
  if (!q) return Response.json({ hits: [] });
  try {
    const hits = searchDocs(await loadDocs(), q);
    return Response.json({ hits }, { headers: { "cache-control": "public, max-age=60, s-maxage=300" } });
  } catch (e) {
    console.error("docs search failed:", e);
    return Response.json({ error: "Search can't read the docs right now. Try again in a minute." }, { status: 503 });
  }
}

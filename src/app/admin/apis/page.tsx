import { and, desc, eq, ilike, inArray, or, sql, type SQL } from "drizzle-orm";
import { Link } from "../link";
import { connection } from "next/server";
import { getDb, schema } from "@/db";
import { shortAddress } from "@/lib/admin/review";
import { examplePath } from "@/lib/admin/review-checks";
import { isOfficial, payeeOf } from "@/lib/gateway/gateway";
import { setApiStatus, setProjectFlags } from "../actions";
import { ActionForm, LookupForm, SubmitButton } from "../forms";
import { apiSteps, pricesOf } from "../items";
import { Opening } from "../nav";
import { Tag, Title, when } from "../ui";
import { ApiChecker } from "./checker";

const SHOW = { all: "All", listed: "Listed", pending: "Waiting", unlisted: "Not listed", rejected: "Rejected", paused: "Paused" } as const;
type ApiFilter = keyof typeof SHOW;
const LIMIT = 200;

/** Every API launched through Autonomo, with what it earns, its live checks and the switches for each. */
export default async function ApisPage({ searchParams }: { searchParams: Promise<{ q?: string; show?: string }> }) {
  await connection();
  const params = await searchParams;
  const q = (params.q ?? "").trim().slice(0, 80);
  const show: ApiFilter = params.show && params.show in SHOW ? (params.show as ApiFilter) : "all";
  const db = await getDb();
  const { gateways, gatewayCalls, projects } = schema;
  const filters: SQL[] = [];
  if (q) {
    const like = `%${q.replace(/[%_\\]/g, "\\$&")}%`;
    filters.push(or(ilike(gateways.name, like), ilike(gateways.slug, like), ilike(gateways.owner, like))!);
  }
  if (show === "paused") filters.push(eq(gateways.status, "paused"));
  else if (show !== "all") filters.push(eq(gateways.listing, show));

  const rows = await db
    .select({ g: gateways, projectSlug: projects.slug, projectStatus: projects.status, featured: projects.featured })
    .from(gateways)
    .leftJoin(projects, eq(projects.id, gateways.projectId))
    .where(filters.length ? and(...filters) : undefined)
    .orderBy(desc(gateways.createdAt))
    .limit(LIMIT);
  const ids = rows.map((r) => r.g.id);
  const calls = ids.length
    ? await db
        .select({
          id: gatewayCalls.gatewayId,
          calls: sql<number>`count(*)::int`,
          settled: sql<number>`count(*) filter (where ${gatewayCalls.settled})::int`,
          last: sql<Date | string | null>`max(${gatewayCalls.createdAt})`,
        })
        .from(gatewayCalls)
        .where(and(inArray(gatewayCalls.gatewayId, ids), sql`${gatewayCalls.createdAt} > now() - interval '30 days'`))
        .groupBy(gatewayCalls.gatewayId)
    : [];
  const byApi = new Map(calls.map((c) => [c.id, c]));
  const href = (patch: { show?: ApiFilter; q?: string }) => {
    const p = new URLSearchParams();
    const s = patch.show ?? show;
    const query = patch.q ?? q;
    if (s !== "all") p.set("show", s);
    if (query) p.set("q", query);
    return p.size ? `/admin/apis?${p}` : "/admin/apis";
  };
  // What "Check it" starts from: a path that's known to answer.
  const paths = new Map(await Promise.all(rows.filter(({ g }) => isOfficial(g) || byApi.get(g.id)?.settled).map(async ({ g }) => [g.id, await examplePath(g)] as const)));

  return (
    <div className="mt-8">
      <section>
        <Title about="Every API launched through Autonomo, newest first. Paid calls are for the last 30 days.">All APIs</Title>

        <LookupForm action="/admin/apis" className="mt-4 flex flex-wrap gap-2 text-sm">
          {show !== "all" && <input type="hidden" name="show" value={show} />}
          <input name="q" type="search" defaultValue={q} placeholder="Name, paid address or creator wallet" aria-label="Search APIs" className="field w-72 py-1.5" />
          <SubmitButton busy="Searching…">Search</SubmitButton>
          {q && (
            <Link href={href({ q: "" })} className="inline-flex items-center gap-1.5 self-center text-muted underline">
              Clear <Opening />
            </Link>
          )}
        </LookupForm>
        <nav aria-label="Filter" className="mt-3 flex flex-wrap gap-1 text-sm">
          {(Object.keys(SHOW) as ApiFilter[]).map((k) => (
            <Link key={k} href={href({ show: k })} aria-current={show === k ? "page" : undefined} className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 ${show === k ? "bg-surface font-medium text-ink" : "text-muted hover:text-ink"}`}>
              {SHOW[k]}
              <Opening />
            </Link>
          ))}
        </nav>

        {rows.length === 0 ? (
          <p className="mt-6 rounded-lg border border-dashed border-line p-6 text-sm text-muted">{q || show !== "all" ? "Nothing matches." : "No API has been launched yet."}</p>
        ) : (
          <ul className="mt-4 divide-y divide-line rounded-lg border border-line">
            {rows.map(({ g, projectSlug, projectStatus, featured }) => {
              const c = byApi.get(g.id);
              const hidden = projectStatus === "hidden";
              return (
                <li key={g.id} className="p-4 text-sm">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                    <p className="font-medium">
                      {g.name} <span className="font-mono text-xs font-normal text-faint">/x/{g.slug}</span>
                    </p>
                    <p className="flex flex-wrap gap-1.5 text-xs">
                      <Tag tone={g.status === "active" ? "ok" : "warn"}>{g.status === "active" ? "Taking payments" : "Paused"}</Tag>
                      <Tag tone={g.listing === "listed" && !hidden ? "ok" : g.listing === "rejected" || hidden ? "warn" : "muted"}>
                        {hidden ? "Hidden" : { listed: "Listed", pending: "Waiting for review", unlisted: "Not listed", rejected: "Rejected" }[g.listing]}
                      </Tag>
                      {featured && <Tag tone="ok">Featured</Tag>}
                    </p>
                  </div>
                  <p className="mt-1 font-mono text-xs break-words text-muted">
                    {pricesOf(g).join(" or ") || "no price"} · creator{" "}
                    <Link href={href({ q: g.owner })} className="underline" title={g.owner}>
                      {shortAddress(g.owner)}
                    </Link>
                    {g.payTo ? ` · paid at ${shortAddress(payeeOf(g))}` : ""} · launched {when(g.createdAt).slice(0, 10)}
                  </p>
                  <p className="mt-1 text-xs text-muted">
                    {c ? `${c.calls} paid ${c.calls === 1 ? "call" : "calls"}, ${c.settled} settled, last ${when(new Date(c.last as string)).slice(0, 16)}` : "No paid calls in 30 days"}
                    <span className="text-faint"> · {g.upstreamUrl}</span>
                  </p>
                  <ApiChecker item={{ kind: "api", id: g.id, key: `api-${g.id}`, version: g.updatedAt.toISOString(), steps: apiSteps(g) }} path={paths.get(g.id) ?? ""}>
                    <ActionForm action={setApiStatus}>
                      <input type="hidden" name="id" value={g.id} />
                      <input type="hidden" name="status" value={g.status === "active" ? "paused" : "active"} />
                      <SubmitButton busy={g.status === "active" ? "Pausing…" : "Resuming…"} className="px-2.5 py-1">
                        {g.status === "active" ? "Pause" : "Resume"}
                      </SubmitButton>
                    </ActionForm>
                    {projectSlug && (
                      <>
                        <ActionForm action={setProjectFlags}>
                          <input type="hidden" name="slug" value={projectSlug} />
                          <input type="hidden" name="status" value={hidden ? "approved" : "hidden"} />
                          <SubmitButton busy={hidden ? "Showing…" : "Hiding…"} className="px-2.5 py-1">
                            {hidden ? "Show in directory" : "Hide from directory"}
                          </SubmitButton>
                        </ActionForm>
                        <ActionForm action={setProjectFlags}>
                          <input type="hidden" name="slug" value={projectSlug} />
                          <input type="hidden" name="featured" value={featured ? "off" : "on"} />
                          <SubmitButton busy={featured ? "Removing…" : "Featuring…"} className="px-2.5 py-1">
                            {featured ? "Stop featuring" : "Feature"}
                          </SubmitButton>
                        </ActionForm>
                        <Link href={`/projects/${projectSlug}`} className="text-muted underline hover:text-ink">
                          Directory page
                        </Link>
                      </>
                    )}
                  </ApiChecker>
                </li>
              );
            })}
          </ul>
        )}
        {rows.length === LIMIT && <p className="mt-3 text-sm text-muted">Showing the newest {LIMIT}. Search to find an older one.</p>}
      </section>

      <section className="mt-12">
        <Title about="For directory projects that weren't launched here, such as imported ones. Use the last part of the project's page address as its slug.">
          Hide or feature another project
        </Title>
        <ActionForm action={setProjectFlags} clears className="mt-3 flex flex-wrap items-end gap-3 text-sm">
          <label className="grid gap-1">
            Slug
            <input name="slug" required className="field w-56" placeholder="e.g. corbits" />
          </label>
          <label className="grid gap-1">
            Directory
            <select name="status" className="field w-36" defaultValue="">
              <option value="">No change</option>
              <option value="approved">Show</option>
              <option value="hidden">Hide</option>
            </select>
          </label>
          <label className="grid gap-1">
            Featured
            <select name="featured" className="field w-36" defaultValue="">
              <option value="">No change</option>
              <option value="on">Feature</option>
              <option value="off">Stop featuring</option>
            </select>
          </label>
          <SubmitButton look="brand" busy="Saving…" className="px-3 py-2">
            Save
          </SubmitButton>
        </ActionForm>
      </section>
    </div>
  );
}

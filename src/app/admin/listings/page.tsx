import { and, asc, desc, eq, ilike, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { connection } from "next/server";
import { Avatar } from "@/components/project-row";
import { getDb, schema } from "@/db";
import type { Gateway } from "@/db/schema";
import { examplePath } from "@/lib/admin/review-checks";
import { DIRECT, listingEndpoints } from "@/lib/directory/attach-endpoint";
import { isOfficial, payeeOf } from "@/lib/gateway/gateway";
import { formatUsd, networkLabel } from "@/lib/payments/networks";
import { detachListingEndpoint, editListing, setApiStatus, setProjectFlags } from "../actions";
import { ActionForm, SubmitButton, Switch } from "../forms";
import { apiSteps, pricesOf } from "../items";
import { Link } from "../link";
import { Opening } from "../nav";
import { box, codeBox, Fact, Facts, Field, Note, Panel, Panels, Picks, pickClass, PickText, quiet, Sub } from "../panels";
import { Out, Wallet, when } from "../ui";
import { AttachEndpoint } from "./attach";
import { ApiChecker } from "./checker";
import { FindForm } from "./find";
import { SHOW, type Show } from "./show";

const LIMIT = 200;
const PROJECTS = 40;

type Params = { q?: string; show?: string; api?: string; listing?: string };
type Calls = { calls: number; settled: number; last: Date | string | null };

const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

/**
 * Every API with an Autonomo gateway together with its directory page, and any other directory listing. The first panel
 * finds one, the second edits its page, the third has its switches, its paid addresses and its live checks.
 */
export default async function ListingsPage({ searchParams }: { searchParams: Promise<Params> }) {
  await connection();
  const params = await searchParams;
  // A name, a wallet, or the address of a page: only its last part counts.
  const q = (params.q ?? "").trim().replace(/^.*\/(?:projects|x)\//, "").slice(0, 80);
  const show: Show = params.show && Object.hasOwn(SHOW, params.show) ? (params.show as Show) : "all";
  const picked = Boolean(params.api || params.listing);

  const [apis, others] = await Promise.all([findApis(q, show), findOthers(q, show)]);
  const calls = await callsOf(apis.map((r) => r.g.id));

  const first = apis[0] ? { api: apis[0].g.slug } : others[0] ? { listing: others[0].slug } : {};
  const found = await openOne(picked ? params : first);
  const on = found?.g ? `api:${found.g.slug}` : found?.page ? `listing:${found.page.project.slug}` : "";

  const search = (patch: Params) => {
    const p = new URLSearchParams();
    if (q) p.set("q", q);
    if (show !== "all") p.set("show", show);
    for (const [k, v] of Object.entries(patch)) if (v) p.set(k, v);
    return p.size ? `/admin/listings?${p}` : "/admin/listings";
  };
  const name = found?.g?.name ?? found?.page?.project.name;

  return (
    <Panels>
      <Panel n={1} title="Find one" list away={picked}>
        <FindForm key={`${q} ${show}`} q={q} show={show} />
        {apis.length + others.length === 0 ? (
          <Note>{q || show !== "all" ? "Nothing matches." : "No API has been added yet."}</Note>
        ) : (
          <Picks>
            {apis.map(({ g, hidden, featured }) => {
              const c = calls.get(g.id);
              const state = stateOf(g, hidden);
              return (
                <li key={g.id}>
                  <Link href={search({ api: g.slug })} aria-current={on === `api:${g.slug}` ? "true" : undefined} className={pickClass(on === `api:${g.slug}`)}>
                    <PickText
                      name={g.name}
                      about={`${c ? plural(c.calls, "paid call") : "No paid calls"}${featured ? ", featured" : ""}`}
                      state={
                        <span className={`inline-flex items-center gap-2 ${state.color}`}>
                          <Opening /> {state.text}
                        </span>
                      }
                    />
                  </Link>
                </li>
              );
            })}
            {others.map((p) => (
              <li key={p.slug}>
                <Link href={search({ listing: p.slug })} aria-current={on === `listing:${p.slug}` ? "true" : undefined} className={pickClass(on === `listing:${p.slug}`)}>
                  <PickText
                    name={p.name}
                    about={`Not our API${p.featured ? ", featured" : ""}`}
                    state={
                      <span className="inline-flex items-center gap-2 text-muted">
                        <Opening /> {p.status === "hidden" ? "Hidden" : p.status === "pending" ? "Waiting" : ""}
                      </span>
                    }
                  />
                </Link>
              </li>
            ))}
            {(apis.length === LIMIT || others.length === PROJECTS) && <li className="border-t border-line px-3.5 py-3 text-base text-ink/80">There are more. Search to find one.</li>}
          </Picks>
        )}
        {!q && show === "all" && <Note>Search to find a listing that isn&apos;t our API.</Note>}
      </Panel>

      <Panel
        n={2}
        title={name ?? "Its page"}
        live={Boolean(found) || picked}
        away={!picked}
        back={
          <Link href={search({})} className={quiet}>
            ← All listings
          </Link>
        }
      >
        {found ? <ItsPage found={found} calls={found.g ? (calls.get(found.g.id) ?? (await callsOf([found.g.id])).get(found.g.id)) : undefined} /> : picked && <Note warn>There&apos;s no listing called &quot;{params.api ?? params.listing}&quot;.</Note>}
      </Panel>

      <Panel n={3} title="Settings" live={Boolean(found)} away={!picked}>
        {found && <Settings found={found} />}
      </Panel>
    </Panels>
  );
}

// ---------- finding ----------

const like = (text: string) => `%${text.replace(/[%_\\]/g, "\\$&")}%`;

async function findApis(q: string, show: Show) {
  const db = await getDb();
  const { gateways, projects } = schema;
  const filters: (SQL | undefined)[] = [];
  if (q) filters.push(or(ilike(gateways.name, like(q)), ilike(gateways.slug, like(q)), ilike(gateways.owner, like(q)), ilike(gateways.payTo, like(q))));
  if (show === "paused") filters.push(eq(gateways.status, "paused"));
  else if (show === "hidden") filters.push(eq(projects.status, "hidden"));
  else if (show !== "all") filters.push(eq(gateways.listing, show));
  return (
    await db
      .select({ g: gateways, status: projects.status, featured: projects.featured })
      .from(gateways)
      .leftJoin(projects, eq(projects.id, gateways.projectId))
      .where(and(...filters))
      .orderBy(desc(gateways.createdAt))
      .limit(LIMIT)
  ).map((r) => ({ ...r, hidden: r.status === "hidden" }));
}

/** Directory listings with no Autonomo gateway, such as imported ones. There are thousands, so only when they're searched
 * for, or the hidden ones. */
async function findOthers(q: string, show: Show) {
  if (!(q && show === "all") && show !== "hidden") return [];
  const db = await getDb();
  const { gateways, projects } = schema;
  return db
    .select({ slug: projects.slug, name: projects.name, status: projects.status, featured: projects.featured })
    .from(projects)
    .leftJoin(gateways, eq(gateways.projectId, projects.id))
    .where(and(isNull(gateways.id), q ? or(ilike(projects.name, like(q)), ilike(projects.slug, like(q))) : undefined, show === "hidden" ? eq(projects.status, "hidden") : undefined))
    .orderBy(asc(projects.name))
    .limit(PROJECTS);
}

/** Paid calls of the last 30 days. */
async function callsOf(ids: number[]): Promise<Map<number, Calls>> {
  if (!ids.length) return new Map();
  const db = await getDb();
  const { gatewayCalls } = schema;
  const rows = await db
    .select({
      id: gatewayCalls.gatewayId,
      calls: sql<number>`count(*)::int`,
      settled: sql<number>`count(*) filter (where ${gatewayCalls.settled})::int`,
      last: sql<Date | string | null>`max(${gatewayCalls.createdAt})`,
    })
    .from(gatewayCalls)
    .where(and(inArray(gatewayCalls.gatewayId, ids), sql`${gatewayCalls.createdAt} > now() - interval '30 days'`))
    .groupBy(gatewayCalls.gatewayId);
  return new Map(rows.map((r) => [r.id, r]));
}

type Found = { g: Gateway | null; page: Awaited<ReturnType<typeof listingEndpoints>>; featured: boolean };

/** One API with its directory page, one of the two, or null when neither is there. */
async function openOne({ api, listing }: Params): Promise<Found | null> {
  if (!api && !listing) return null;
  const db = await getDb();
  const { gateways, projects } = schema;
  const [row] = api
    ? await db.select({ g: gateways, slug: projects.slug, featured: projects.featured }).from(gateways).leftJoin(projects, eq(projects.id, gateways.projectId)).where(eq(gateways.slug, api)).limit(1)
    : await db.select({ g: gateways, slug: projects.slug, featured: projects.featured }).from(projects).leftJoin(gateways, eq(gateways.projectId, projects.id)).where(eq(projects.slug, listing!)).limit(1);
  if (!row) return null;
  return { g: row.g, page: row.slug ? await listingEndpoints(row.slug) : null, featured: row.featured ?? false };
}

const LISTING = { listed: "Listed", pending: "Waiting", unlisted: "Not listed", rejected: "Rejected" } as const;

/** How an API stands, in a word. Nothing for one that's listed and takes payments. */
function stateOf(g: Gateway, hidden: boolean): { text: string; color: string } {
  if (g.status === "paused") return { text: "Paused", color: "text-warn" };
  if (hidden) return { text: "Hidden", color: "text-muted" };
  if (g.listing === "pending") return { text: "Waiting", color: "text-accent" };
  return { text: g.listing === "listed" ? "" : LISTING[g.listing], color: "text-muted" };
}

// ---------- the second panel ----------

function ItsPage({ found: { g, page }, calls }: { found: Found; calls: Calls | undefined }) {
  // An Autonomo gateway's description and website come from the gateway, so only its logo and other links are typed here.
  const gateway = page ? page.project.source === "gateway" : true;
  return (
    <>
      {gateway && (g?.description || page?.project.description ? <p className="break-words">{g?.description || page?.project.description}</p> : <Note warn>No description.</Note>)}
      {g && (
        <Facts>
          <Fact label="Price">{pricesOf(g).join(" or ") || "None"}</Fact>
          <Fact label={isOfficial(g) ? "Official API at" : "Paid address"}>
            <Out href={`/x/${g.slug}`}>/x/{g.slug}</Out>
          </Fact>
          <Fact label="Its API">
            <Out href={g.upstreamUrl}>{g.upstreamUrl}</Out>
          </Fact>
          <Fact label="Creator">
            <Wallet address={g.owner} />
          </Fact>
          <Fact label="Gets paid at">{payeeOf(g).toLowerCase() === g.owner ? "The same wallet" : <Wallet address={payeeOf(g)} />}</Fact>
          <Fact label="Their APIs">
            <Link href={`/admin/listings?q=${g.owner}`} className={quiet}>
              Show them
            </Link>
          </Fact>
          <Fact label="Paid in 30 days">
            {calls ? (
              <>
                {plural(calls.calls, "call")}, {calls.settled} settled
                <br />
                Last {when(new Date(calls.last as string))}
              </>
            ) : (
              "No calls"
            )}
          </Fact>
          <Fact label="Added">{when(g.createdAt).slice(0, 10)}</Fact>
        </Facts>
      )}
      {page ? <EditPage key={page.project.slug} project={page.project} gateway={gateway} /> : <Note>It has no directory page yet. One is made when it&apos;s listed.</Note>}
    </>
  );
}

function EditPage({ project: p, gateway }: { project: NonNullable<Found["page"]>["project"]; gateway: boolean }) {
  return (
    <ActionForm action={editListing} className="grid gap-5">
      <input type="hidden" name="slug" value={p.slug} />
      {gateway ? (
        <div className="border-t border-line pt-5">
          <Sub>Its links and logo</Sub>
          <Note>Its description and website come from its creator.</Note>
        </div>
      ) : (
        <>
          <Field label="Description">
            <textarea name="description" required maxLength={1000} rows={7} defaultValue={p.description} className={`${box} py-3`} />
          </Field>
          <Field label="Website">
            <input name="website" type="url" defaultValue={p.website ?? ""} placeholder="https://" spellCheck={false} className={codeBox} />
          </Field>
        </>
      )}
      <div className="grid gap-5 sm:grid-cols-2 sm:gap-3">
        <Field label="Docs">
          <input name="docs" type="url" defaultValue={p.docs ?? ""} placeholder="https://" spellCheck={false} className={codeBox} />
        </Field>
        <Field label="GitHub">
          <input name="github" type="url" defaultValue={p.github ?? ""} placeholder="https://" spellCheck={false} className={codeBox} />
        </Field>
      </div>
      <Field label="X handle">
        <input name="twitter" defaultValue={p.twitter ?? ""} placeholder="handle" spellCheck={false} className={codeBox} />
      </Field>
      <Field label="Logo" aside={<span className="text-ink/80">A file of this site, like /qhooks-logo.png, or an https:// image.</span>}>
        <span className="flex items-center gap-3">
          <Avatar name={p.name} src={p.logoUrl} />
          <input name="logoUrl" defaultValue={p.logoUrl ?? ""} placeholder="/logo.png" spellCheck={false} className={codeBox} />
        </span>
      </Field>
      <div>
        <SubmitButton look="brand" busy="Saving…" className="min-h-14 w-full px-4">
          Save
        </SubmitButton>
        <p className="mt-3 text-base text-ink/80">It shows right away. An empty box takes that link off.</p>
      </div>
    </ActionForm>
  );
}

// ---------- the third panel ----------

const SHOWN = 6;

function Settings({ found: { g, page, featured } }: { found: Found }) {
  const p = page?.project;
  return (
    <>
      <div>
        {g && <Switch label="Takes payments" on={g.status === "active"} action={setApiStatus} fields={{ id: g.id, status: g.status === "active" ? "paused" : "active" }} />}
        {/* One that waits is decided in Waiting. */}
        {p && p.status !== "pending" ? (
          <Switch label="In the directory" on={p.status === "approved"} action={setProjectFlags} fields={{ slug: p.slug, status: p.status === "approved" ? "hidden" : "approved" }} />
        ) : (
          <div className="flex items-center justify-between gap-4 border-t border-line py-3.5 first:border-0">
            In the directory
            {!g || g.listing === "pending" ? (
              <Link href="/admin" className={quiet}>
                Waiting for you
              </Link>
            ) : (
              <span className="text-muted">{LISTING[g.listing]}</span>
            )}
          </div>
        )}
        {p && <Switch label="Featured" on={featured} action={setProjectFlags} fields={{ slug: p.slug, featured: featured ? "off" : "on" }} />}
        {g && p && g.listing !== "listed" && <Note>{g.listing === "pending" ? "It's also waiting for your answer." : `Its listing is "${LISTING[g.listing].toLowerCase()}" for its creator.`}</Note>}
      </div>

      {page && (
        <div>
          <Sub>Paid addresses</Sub>
          {page.project.networks.length > 0 && <Note>On {page.project.networks.map(networkLabel).join(", ")}</Note>}
          <ul className="mt-1.5">
            {page.endpoints.slice(0, SHOWN).map((e) => (
              <Address key={e.id} e={e} slug={page.project.slug} />
            ))}
          </ul>
          {page.endpoints.length > SHOWN && (
            <details className="border-t border-line pt-2.5">
              <summary className="cursor-pointer">{page.endpoints.length - SHOWN} more</summary>
              <ul className="mt-2.5">
                {page.endpoints.slice(SHOWN).map((e) => (
                  <Address key={e.id} e={e} slug={page.project.slug} />
                ))}
              </ul>
            </details>
          )}
          {page.endpoints.length === 0 && <Note>None yet.</Note>}
          {page.project.source === "gateway" ? <Note>It comes from the API itself, so there&apos;s nothing to add here.</Note> : <AttachEndpoint key={page.project.slug} slug={page.project.slug} />}
        </div>
      )}

      {p && (
        <p>
          <Out href={`/projects/${p.slug}`}>Its directory page</Out>
        </p>
      )}
      {g && <CheckIt g={g} />}
    </>
  );
}

/** Starts from a path that's known to answer, when there is one. */
async function CheckIt({ g }: { g: Gateway }) {
  return <ApiChecker key={g.id} item={{ kind: "api", id: g.id, key: `api-${g.id}`, version: g.updatedAt.toISOString(), steps: apiSteps(g) }} path={await examplePath(g)} />;
}

function Address({ e, slug }: { e: NonNullable<Found["page"]>["endpoints"][number]; slug: string }) {
  return (
    <li className="border-t border-line py-2.5 text-base first:border-0">
      <div className="flex items-baseline justify-between gap-4">
        <span className="min-w-0 font-mono text-[15px] wrap-anywhere">
          {e.method} {e.url.replace(/^https:\/\//, "")}
        </span>
        <span className="shrink-0">{formatUsd(e.priceUsd)}</span>
      </div>
      <div className="mt-1 flex flex-wrap items-baseline justify-between gap-x-4 text-ink/80">
        <span>
          {e.network ? networkLabel(e.network) : "No chain"}
          {e.payTo && (
            <>
              , pays <Wallet address={e.payTo} copy={false} />
            </>
          )}
        </span>
        {e.facilitator === DIRECT ? (
          <ActionForm action={detachListingEndpoint}>
            <input type="hidden" name="slug" value={slug} />
            <input type="hidden" name="id" value={e.id} />
            <SubmitButton look="quiet" busy="Removing…" className="text-ink">
              Remove
            </SubmitButton>
          </ActionForm>
        ) : (
          e.facilitator !== "autonomo" && <span>From the {e.facilitator} import</span>
        )}
      </div>
    </li>
  );
}

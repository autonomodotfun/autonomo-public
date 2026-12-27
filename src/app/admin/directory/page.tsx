import { asc, ilike, or } from "drizzle-orm";
import { Link } from "../link";
import { connection } from "next/server";
import { getDb, schema } from "@/db";
import { formatUsd, networkLabel } from "@/lib/payments/networks";
import { DIRECT, listingEndpoints } from "@/lib/directory/attach-endpoint";
import { Avatar } from "@/components/project-row";
import { detachListingEndpoint, editListing, setProjectFlags } from "../actions";
import { ActionForm, LookupForm, SubmitButton } from "../forms";
import { Opening } from "../nav";
import { Title } from "../ui";
import { AttachEndpoint } from "./attach";

const MATCHES = 20;

/** Listings whose name or slug has the text in it. */
async function matching(text: string) {
  const db = await getDb();
  const { projects } = schema;
  const like = `%${text.replace(/[%_\\]/g, "\\$&")}%`;
  return db
    .select({ slug: projects.slug, name: projects.name, logoUrl: projects.logoUrl, status: projects.status })
    .from(projects)
    .where(or(ilike(projects.name, like), ilike(projects.slug, like)))
    .orderBy(asc(projects.name))
    .limit(MATCHES);
}

/** Opens a directory listing to add paid endpoints from each endpoint's own 402, and to edit its description, links
 * and logo. */
export default async function DirectoryPage({ searchParams }: { searchParams: Promise<{ listing?: string }> }) {
  await connection();
  const { listing } = await searchParams;
  const text = (listing ?? "").trim().replace(/^.*\/projects\//, "").slice(0, 80);
  const data = text ? await listingEndpoints(text) : null;
  const matches = text && !data ? await matching(text) : [];

  return (
    <section id="endpoints" className="mt-8">
      <Title about="Open a listing to edit its description, links and logo, or to add paid endpoints.">Directory listings</Title>

      {/* Keyed by the listing shown, so the field says which one is open. */}
      <LookupForm key={text} action="/admin/directory" className="mt-4 flex flex-wrap items-end gap-3 text-sm">
        <label className="grid gap-1">
          Name, or the address of its page
          <input name="listing" type="search" required defaultValue={text} placeholder="qproof" spellCheck={false} className="field w-72" />
        </label>
        <SubmitButton busy="Looking…" className="px-3 py-2">
          Find it
        </SubmitButton>
      </LookupForm>

      {text && !data && matches.length === 0 && <p className="mt-4 text-sm text-warn">No listing has &quot;{text}&quot; in its name.</p>}
      {matches.length > 0 && (
        <ul className="mt-4 divide-y divide-line rounded-lg border border-line text-sm">
          {matches.map((m) => (
            <li key={m.slug}>
              <Link href={`/admin/directory?listing=${m.slug}`} className="flex items-center gap-3 p-3 hover:bg-surface">
                <Avatar name={m.name} src={m.logoUrl} />
                <span className="font-medium">{m.name}</span>
                <span className="font-mono text-xs text-faint">/projects/{m.slug}</span>
                {m.status === "hidden" && <span className="text-xs text-warn">hidden</span>}
                <span className="ml-auto">
                  <Opening />
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {matches.length === MATCHES && <p className="mt-2 text-sm text-muted">Showing the first {MATCHES}. Type more of the name.</p>}
      {data && (
        <div className="mt-4 rounded-lg border border-line bg-surface p-5 text-sm">
          <p className="flex items-center gap-3 font-medium">
            <Avatar name={data.project.name} src={data.project.logoUrl} />
            {data.project.name}
            <a href={`/projects/${data.project.slug}`} className="font-normal text-muted underline">
              /projects/{data.project.slug}
            </a>
            {/* Only a listing that is shown can be hidden, and the other way round: one that waits for review is decided there. */}
            {(data.project.status === "approved" || data.project.status === "hidden") && (
              <ActionForm action={setProjectFlags} className="ml-auto">
                <input type="hidden" name="slug" value={data.project.slug} />
                <input type="hidden" name="status" value={data.project.status === "hidden" ? "approved" : "hidden"} />
                <SubmitButton busy={data.project.status === "hidden" ? "Showing…" : "Hiding…"} className="px-2.5 py-1">
                  {data.project.status === "hidden" ? "Show in directory" : "Hide from directory"}
                </SubmitButton>
              </ActionForm>
            )}
          </p>
          <p className="mt-1 text-muted">
            {data.endpoints.length} {data.endpoints.length === 1 ? "endpoint" : "endpoints"}
            {data.project.networks.length > 0 && `, on ${data.project.networks.map(networkLabel).join(", ")}`}
          </p>

          {data.endpoints.length > 0 && (
            <ul className="mt-3 grid gap-2">
              {data.endpoints.map((e) => (
                <li key={e.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line pt-2">
                  <span className="font-mono text-xs break-words">
                    <span className="text-accent">{e.method}</span> {e.url}
                  </span>
                  <span className="font-mono text-xs">{formatUsd(e.priceUsd)}</span>
                  <span className="text-xs text-muted">{e.network ? networkLabel(e.network) : "no chain"}</span>
                  <span className="font-mono text-xs text-faint">{e.payTo}</span>
                  {e.facilitator === DIRECT ? (
                    <ActionForm action={detachListingEndpoint} className="ml-auto">
                      <input type="hidden" name="slug" value={data.project.slug} />
                      <input type="hidden" name="id" value={e.id} />
                      <SubmitButton look="quiet" busy="Removing…" className="text-xs">
                        Remove
                      </SubmitButton>
                    </ActionForm>
                  ) : (
                    <span className="ml-auto text-xs text-faint">from the {e.facilitator} import</span>
                  )}
                </li>
              ))}
            </ul>
          )}

          {data.project.source === "gateway" ? (
            <p className="mt-4 text-muted">This is an Autonomo gateway: its endpoint is managed by the gateway itself.</p>
          ) : (
            <AttachEndpoint key={data.project.slug} slug={data.project.slug} name={data.project.name} />
          )}
        </div>
      )}

      {data && <EditListing project={data.project} />}
    </section>
  );
}

type EditableListing = NonNullable<Awaited<ReturnType<typeof listingEndpoints>>>["project"];

/** The listing's description, links and logo. Blank fields are cleared. An Autonomo gateway's description and website
 * come from the gateway, so only its logo and other links are editable here. */
function EditListing({ project: p }: { project: EditableListing }) {
  const gateway = p.source === "gateway";
  return (
    <ActionForm key={p.slug} id="edit" action={editListing} className="mt-6 grid scroll-mt-6 gap-3 rounded-lg border border-line bg-surface p-5 text-sm">
      <h3 className="font-semibold">Edit {p.name}</h3>
      <input type="hidden" name="slug" value={p.slug} />
      {gateway ? (
        <p className="text-muted">An Autonomo gateway: its description and website come from the gateway itself.</p>
      ) : (
        <>
          <label className="grid gap-1">
            Description
            <textarea name="description" required maxLength={1000} rows={4} defaultValue={p.description} className="field" />
          </label>
          <label className="grid gap-1">
            Website, the page people should open
            <input name="website" type="url" defaultValue={p.website ?? ""} placeholder="https://example.com" spellCheck={false} className="field font-mono" />
          </label>
        </>
      )}
      <label className="grid gap-1">
        Docs
        <input name="docs" type="url" defaultValue={p.docs ?? ""} placeholder="https://example.com/docs" spellCheck={false} className="field font-mono" />
      </label>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="grid gap-1">
          GitHub
          <input name="github" type="url" defaultValue={p.github ?? ""} placeholder="https://github.com/…" spellCheck={false} className="field font-mono" />
        </label>
        <label className="grid gap-1">
          X handle
          <input name="twitter" defaultValue={p.twitter ?? ""} placeholder="handle" spellCheck={false} className="field font-mono" />
        </label>
      </div>
      <label className="grid gap-1">
        Logo: a file in /public, like /qhooks-logo.png, or an https:// image
        <span className="flex items-center gap-3">
          <Avatar name={p.name} src={p.logoUrl} />
          <input name="logoUrl" defaultValue={p.logoUrl ?? ""} placeholder="/logo.png" spellCheck={false} className="field flex-1 font-mono" />
        </span>
      </label>
      <p className="text-xs text-faint">A blank field clears that link. Changes show on the listing straight away.</p>
      <div>
        <SubmitButton look="brand" busy="Saving…" className="px-3 py-2">
          Save {p.name}
        </SubmitButton>
      </div>
    </ActionForm>
  );
}

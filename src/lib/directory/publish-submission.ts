import "server-only";
import { and, eq } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { CATEGORIES, type Category } from "@/lib/constants";
import { attachRead, type EndpointRead } from "./attach-endpoint";
import { parseListingFields } from "./edit-listing";
import { findDuplicates, readSubmitted, type CheckDeps } from "./submission-check";
import { slugify } from "./slug";

// Publishes a directory submission from /admin in one step: the listing, and its paid address with the price, chains,
// token and wallet the address answers with at that moment. The form carries only the text, the website and which
// address to ask, so nothing about payment is ever typed in or drafted.

export type PublishInput = {
  id: number;
  description: string;
  category: string;
  website: string;
  /** The paid address to read. Blank publishes without one. */
  endpointUrl: string;
  /** Publish even though a listing that looks like the same thing exists. */
  separate: boolean;
};

export type PublishResult = { ok: true; name: string; slug: string; message: string; attached?: string } | { ok: false; error: string };

/** The pending submission, or null once someone has decided on it. */
async function pending(id: number) {
  if (!Number.isInteger(id)) return null;
  const db = await getDb();
  const [sub] = await db.select().from(schema.submissions).where(and(eq(schema.submissions.id, id), eq(schema.submissions.status, "pending"))).limit(1);
  return sub ?? null;
}

/** Takes the submission, so a second click can't publish it twice. `giveBack` puts it back in the queue. */
async function claim(id: number): Promise<boolean> {
  const db = await getDb();
  const taken = await db
    .update(schema.submissions)
    .set({ status: "approved", reviewedAt: new Date() })
    .where(and(eq(schema.submissions.id, id), eq(schema.submissions.status, "pending")))
    .returning({ id: schema.submissions.id });
  return taken.length > 0;
}

async function giveBack(id: number) {
  const db = await getDb();
  await db.update(schema.submissions).set({ status: "pending", reviewedAt: null, projectId: null }).where(eq(schema.submissions.id, id));
}

const GONE = "That submission isn't waiting any more.";

/** Publishes the submission as a new listing. */
export async function publishSubmission(input: PublishInput, deps?: CheckDeps): Promise<PublishResult> {
  const sub = await pending(input.id);
  if (!sub) return { ok: false, error: GONE };
  const fields = parseListingFields({ description: input.description, website: input.website, docs: "", github: "", twitter: "", logoUrl: "" });
  if (!fields.ok) return { ok: false, error: `${sub.name}: ${fields.error}` };
  const { description, website } = fields.fields;
  if (!description) return { ok: false, error: `${sub.name}: the description can't be empty.` };
  const category = (CATEGORIES as readonly string[]).includes(input.category) ? (input.category as Category) : sub.category;

  let read: EndpointRead | null = null;
  const endpointUrl = input.endpointUrl.trim();
  if (endpointUrl) {
    const answer = await readSubmitted(endpointUrl, deps);
    if (!answer.ok) return { ok: false, error: `${sub.name} wasn't published. Its paid address couldn't be read: ${answer.error} Clear the paid address to publish without it.` };
    read = answer;
  }
  const duplicates = await findDuplicates({ ...sub, website: website ?? sub.website, endpointUrl: endpointUrl || null }, read);
  const same = duplicates.find((d) => d.certain);
  if (same && !input.separate) {
    return { ok: false, error: `${sub.name} wasn't published: it may already be /projects/${same.slug} (${same.why.toLowerCase()}). Tick "Publish a separate listing anyway" if it isn't.` };
  }

  if (!(await claim(sub.id))) return { ok: false, error: GONE };
  const db = await getDb();
  const { projects, submissions } = schema;
  let project: { id: number; slug: string } | undefined;
  try {
    const taken = new Set((await db.select({ slug: projects.slug }).from(projects)).map((r) => r.slug));
    let slug = slugify(sub.name);
    for (let i = 2; taken.has(slug); i++) slug = `${slugify(sub.name)}-${i}`;
    [project] = await db
      .insert(projects)
      .values({ slug, name: sub.name, description, category, website, github: sub.github, twitter: sub.twitter, status: "approved", source: "submission" })
      .returning({ id: projects.id, slug: projects.slug });

    const attached = read ? await attachRead(slug, read) : null;
    if (attached && !attached.ok) throw new Error(attached.error);
    await db.update(submissions).set({ projectId: project.id }).where(eq(submissions.id, sub.id));
    return { ok: true, name: sub.name, slug, message: `${sub.name} is published. ${attached?.message ?? "It has no paid address yet."}`, attached: attached?.message };
  } catch (e) {
    // Half a listing is worse than none: take it down again and leave the submission waiting.
    if (project) await db.delete(projects).where(eq(projects.id, project.id));
    await giveBack(sub.id);
    return { ok: false, error: `${sub.name} wasn't published: ${e instanceof Error ? e.message : "something went wrong. Try again."}` };
  }
}

/** Settles a submission into a listing that already exists: adds its paid address there, or only marks it done when
 * there's none to add. The listing's text and links stay as they are. */
export async function mergeSubmission(input: { id: number; into: string; endpointUrl: string }, deps?: CheckDeps): Promise<PublishResult> {
  const sub = await pending(input.id);
  if (!sub) return { ok: false, error: GONE };
  const db = await getDb();
  const { projects, submissions } = schema;
  const [project] = await db.select({ id: projects.id, slug: projects.slug, source: projects.source }).from(projects).where(eq(projects.slug, input.into.trim())).limit(1);
  if (!project) return { ok: false, error: `No listing at /projects/${input.into}.` };

  let read: EndpointRead | null = null;
  const endpointUrl = input.endpointUrl.trim();
  if (endpointUrl && project.source !== "gateway") {
    const answer = await readSubmitted(endpointUrl, deps);
    if (!answer.ok) return { ok: false, error: `${sub.name}: its paid address couldn't be read, so nothing changed. ${answer.error}` };
    read = answer;
  }
  if (!(await claim(sub.id))) return { ok: false, error: GONE };
  try {
    const attached = read ? await attachRead(project.slug, read) : null;
    if (attached && !attached.ok) throw new Error(attached.error);
    await db.update(submissions).set({ projectId: project.id }).where(eq(submissions.id, sub.id));
    return { ok: true, name: sub.name, slug: project.slug, message: attached?.message ?? `${sub.name} is marked as /projects/${project.slug}. The listing wasn't changed.`, attached: attached?.message };
  } catch (e) {
    await giveBack(sub.id);
    return { ok: false, error: `${sub.name}: ${e instanceof Error ? e.message : "something went wrong. Try again."}` };
  }
}

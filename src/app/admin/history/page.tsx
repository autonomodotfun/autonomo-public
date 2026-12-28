import { connection } from "next/server";
import { ADMIN_EVENT_LABELS, recentAdminEvents, type AdminEventKind } from "@/lib/admin/admin-log";
import { when } from "../ui";
import { Entries, type Entry } from "./entries";

const GROUPS: Record<string, { label: string; about: string; kinds?: AdminEventKind[] }> = {
  all: { label: "Everything", about: "Every decision made in here" },
  listings: { label: "API listings", about: "Listed or rejected", kinds: ["listing_approved", "listing_rejected"] },
  apis: { label: "Switches", about: "Paused, hidden or featured", kinds: ["api_paused", "api_resumed", "project_hidden", "project_shown", "project_featured", "project_unfeatured"] },
  directory: { label: "Directory", about: "Sent in, edited, paid addresses", kinds: ["submission_approved", "submission_rejected", "endpoint_attached", "endpoint_detached", "endpoint_moved", "listing_edited"] },
  payouts: { label: "Payouts and wallets", about: "Where creators get paid", kinds: ["pay_to_set", "pay_to_request_approved", "pay_to_request_rejected", "wallet_switched"] },
  router: { label: "Router", about: "Tested, saved or taken out", kinds: ["routing_enabled", "routing_stopped", "routing_settings"] },
};
const LIMIT = 200;
const WARN: AdminEventKind[] = ["listing_rejected", "submission_rejected", "pay_to_request_rejected", "api_paused", "project_hidden"];

/** Every decision made from /admin, newest first: what to show, the list, then the whole of the picked one. */
export default async function HistoryPage({ searchParams }: { searchParams: Promise<{ group?: string }> }) {
  await connection();
  const { group: raw = "all" } = await searchParams;
  const group = Object.hasOwn(GROUPS, raw) ? raw : "all";
  const events = await recentAdminEvents(LIMIT, GROUPS[group].kinds);
  const entries = events?.map((e): Entry => {
    const kind = e.kind as AdminEventKind;
    return { id: e.id, what: ADMIN_EVENT_LABELS[kind] ?? e.kind, warn: WARN.includes(kind), subject: e.subject, detail: e.detail, note: e.note, at: when(e.createdAt), page: pageOf(e.subject) };
  });
  return <Entries key={group} group={group} groups={Object.entries(GROUPS).map(([key, { label, about }]) => ({ key, label, about }))} entries={entries ?? null} full={events?.length === LIMIT} />;
}

/** Where in Listings the thing an entry is about can be opened. */
function pageOf(subject: string): string | null {
  const [, api] = /^\/x\/([a-z0-9-]+)$/.exec(subject) ?? [];
  if (api) return `/admin/listings?api=${api}`;
  if (/^0x[0-9a-f]{40}$/i.test(subject)) return `/admin/listings?q=${subject}`;
  const [, project] = /^(?:\/projects\/)?([a-z0-9-]+)$/.exec(subject) ?? [];
  return project ? `/admin/listings?listing=${project}` : null;
}

import type { getTrackRecords, listAutonomoGateways } from "@/lib/directory/queries";
import { shelve } from "@/lib/directory/api-shelves";

// The APIs on Autonomo as the directory and the homepage list them, and which of them are paid the most.

export type AutonomoApi = Awaited<ReturnType<typeof listAutonomoGateways>>[number];
type TrackRecords = Awaited<ReturnType<typeof getTrackRecords>>;

/** Paid calls an API settled in the track-record window. */
export const paidCalls = (records: TrackRecords | null, slug: string) => records?.[slug]?.settledCalls ?? 0;

/** The most-paid Autonomo APIs over the track-record window, in shelf order when tied. */
export function mostPaid(apis: AutonomoApi[], records: TrackRecords | null, count: number): AutonomoApi[] {
  const inShelfOrder = shelve(apis).flatMap((s) => s.apis);
  return [...inShelfOrder].sort((a, b) => paidCalls(records, b.slug) - paidCalls(records, a.slug)).slice(0, count);
}

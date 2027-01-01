import "server-only";
import { cache } from "react";
import { getDb } from "@/db";
import { isShareId, reportShareOn } from "@/lib/agent/report-share";
import { readShare } from "@/lib/agent/report-share-store";

/** The shared report behind a link, or null: switched off, unknown, ended or taken down all look the same. */
export const sharedReport = cache(async (id: string) => (reportShareOn() && isShareId(id) ? readShare(await getDb(), id) : null));

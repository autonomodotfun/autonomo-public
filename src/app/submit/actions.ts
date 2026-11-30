"use server";

import { headers } from "next/headers";
import { z } from "zod";
import { getDb, schema } from "@/db";
import { CATEGORIES } from "@/db/schema";
import { webVisitorId } from "@/lib/agent/agent-limits";
import { submissionsOpen, submissionsVisitorDaily, takeVisitorSubmission } from "@/lib/directory/submission-limit";

const optionalUrl = z
  .string()
  .trim()
  .max(500)
  .transform((v) => v || undefined)
  .pipe(z.url({ protocol: /^https?$/, message: "Must be an http(s) URL" }).optional());

const SubmissionInput = z.object({
  name: z.string().trim().min(2, "Name is too short").max(80),
  website: z.url({ protocol: /^https?$/, message: "Enter the project's website (https://…)" }).max(500),
  category: z.enum(CATEGORIES, { message: "Choose a category" }),
  description: z.string().trim().min(20, "Write at least a sentence (20+ characters)").max(600),
  github: optionalUrl,
  twitter: z
    .string()
    .trim()
    .max(50)
    .regex(/^@?\w{0,30}$/, "Just the handle, e.g. @yourproject")
    .transform((v) => v.replace(/^@/, "") || undefined),
  endpointUrl: optionalUrl,
  contact: z.string().trim().max(200).transform((v) => v || undefined),
  claim: z.string().trim().max(80).transform((v) => v || undefined),
});

export type SubmitState = { ok: boolean; errors?: Record<string, string>; values?: Record<string, string> };

export async function submitProject(_prev: SubmitState, form: FormData): Promise<SubmitState> {
  const values = Object.fromEntries(
    ["name", "website", "category", "description", "github", "twitter", "endpointUrl", "contact", "claim"].map((k) => [
      k,
      String(form.get(k) ?? ""),
    ]),
  );
  // Honeypot: real users never see or fill this field.
  if (String(form.get("company") ?? "")) return { ok: true };

  const parsed = SubmissionInput.safeParse(values);
  if (!parsed.success) {
    const errors: Record<string, string> = {};
    for (const issue of parsed.error.issues) errors[String(issue.path[0])] ??= issue.message;
    return { ok: false, errors, values };
  }
  // The form needs no sign-in, so the number it takes in a day is capped, for everyone together and for one visitor
  // (src/lib/directory/submission-limit.ts). The shared ceiling is asked first, so a full day uses up nobody's share.
  if (!(await submissionsOpen())) {
    return { ok: false, errors: { form: "We've had more requests than usual today, so the form is paused. Please send yours again tomorrow." }, values };
  }
  if (!(await takeVisitorSubmission(webVisitorId(await headers())))) {
    return { ok: false, errors: { form: `You've sent ${submissionsVisitorDaily()} requests today, which is the most we take from one visitor in a day. Please send the rest tomorrow.` }, values };
  }
  const { claim, ...data } = parsed.data;
  const db = await getDb();
  await db.insert(schema.submissions).values({
    ...data,
    reviewNote: claim ? `Edit request for /projects/${claim}` : null,
  });
  return { ok: true };
}

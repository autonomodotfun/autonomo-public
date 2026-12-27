import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/db";
import { updating } from "@/lib/api";
import { cleanWhy, feedbackEnabled, feedbackLink, RATE_TEXT, readCode, WHY_WORDS, type RateResult } from "@/lib/feedback/feedback-rules";
import { rateCode } from "@/lib/feedback/feedback-store";

// The link a paid answer carries (src/lib/feedback), made to be answered by opening it:
//   /f/<code>            says how, and records nothing
//   /f/<code>/good       the answer was right
//   /f/<code>/bad?why=…  it wasn't; why is optional, one of WHY_WORDS or a few words
// A GET records the vote, since many agents can only open a link. That is safe here: only the payer has the link, it
// works once, and all it does is leave an opinion. POST works too. HEAD records nothing: link checkers send it.

const SITE = (process.env.NEXT_PUBLIC_SITE_URL ?? "https://autonomo.fun").replace(/\/+$/, "");
const HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Cache-Control": "no-store",
  "X-Robots-Tag": "noindex",
};
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: HEADERS });
const STATUS: Record<RateResult, number> = { saved: 200, already: 409, expired: 410, unknown: 404 };

async function handle(request: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  if (!feedbackEnabled()) return json({ saved: false, message: "Feedback isn't switched on yet." }, 503);
  const [first, word, ...rest] = (await ctx.params).path;
  const code = readCode(first);
  if (!code || rest.length > 0) return json({ saved: false, message: RATE_TEXT.unknown }, 404);
  const link = feedbackLink(SITE, code);
  const how = { good: `${link}/good`, bad: `${link}/bad?why=${WHY_WORDS[0]}`, why: `Optional: ${WHY_WORDS.join(", ")}, or a few words of your own. Only the API's owner reads it.` };
  if (word === undefined) return json({ saved: false, message: "Was the answer you paid for right? Open one of these, once.", ...how });
  if (word !== "good" && word !== "bad") return json({ saved: false, message: "End the link with /good or /bad.", ...how }, 404);
  try {
    const result = await rateCode(await getDb(), code, { ok: word === "good", why: cleanWhy(request.nextUrl.searchParams.get("why")) });
    return json({ saved: result === "saved", message: RATE_TEXT[result] }, STATUS[result]);
  } catch (e) {
    console.error("feedback save failed", e instanceof Error ? e.message : e);
    return updating();
  }
}

export { handle as GET, handle as POST };
export const HEAD = () => new NextResponse(null, { status: 204, headers: HEADERS });
export const OPTIONS = () => new NextResponse(null, { status: 204, headers: HEADERS });

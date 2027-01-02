import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ImageResponse } from "next/og";
import { cardLineOf, cardTitleOf, SHARE_VERDICT, short, shareDate } from "@/lib/agent/report-share";
import { sharedReport } from "../shared";
import { Card } from "./card";

// The picture X shows with a shared report's link. It holds only plain Latin letters (cardTitleOf, cardLineOf): for
// anything else the drawing library would fetch a font from Google, or an emoji from a CDN, for words a stranger chose.

/** The site's own font, in the two weights the picture uses. Read once, and again after a failure. */
let fonts: Promise<{ name: string; data: Buffer; weight: 500 | 700; style: "normal" }[]> | null = null;
const loadFonts = () =>
  (fonts ??= Promise.all([
    readFile(join(process.cwd(), "src/assets/fonts/Geist-Medium.ttf")).then((data) => ({ name: "Geist", data, weight: 500 as const, style: "normal" as const })),
    readFile(join(process.cwd(), "src/assets/fonts/Geist-Bold.ttf")).then((data) => ({ name: "Geist", data, weight: 700 as const, style: "normal" as const })),
  ]).catch((e) => {
    fonts = null;
    throw e;
  }));

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const r = await sharedReport((await params).id);
  if (!r) return new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });
  // The picture is drawn once an hour at most: an address with anything added to it goes to the plain one.
  const { pathname, search } = new URL(request.url);
  if (search) return new Response(null, { status: 308, headers: { location: pathname } });
  return new ImageResponse(
    (
      <Card
        title={cardTitleOf(r)}
        address={short(r.token)}
        date={shareDate(r.at)}
        verdict={r.verdict}
        label={SHARE_VERDICT[r.verdict].label}
        line={cardLineOf(r)}
        score={r.score}
        largest={r.largestPercent}
        top10={r.top10Percent}
        exitUsd={r.exitUsd}
      />
    ),
    // An hour at most in any cache, so a page taken down loses its picture too.
    { width: 1200, height: 630, fonts: await loadFonts(), headers: { "cache-control": "public, max-age=3600, s-maxage=3600" } },
  );
}

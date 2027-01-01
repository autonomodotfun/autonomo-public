import { ImageResponse } from "next/og";
import type { Verdict } from "@/lib/agent/research";
import { cardTitleOf, SHARE_VERDICT, short, shareDate } from "@/lib/agent/report-share";
import { sharedReport } from "../shared";

// The picture X shows with a shared report's link. It holds only plain Latin letters (cardTitleOf): for anything else the
// drawing library would fetch a font from Google, or an emoji from a CDN, for words a stranger chose.

const COLOR: Record<Verdict, string> = { okay: "#e8e6e1", careful: "#d9b23f", high: "#f0897a" };

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const r = await sharedReport((await params).id);
  if (!r) return new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });
  // The picture is drawn once an hour at most: an address with anything added to it goes to the plain one.
  const { pathname, search } = new URL(request.url);
  if (search) return new Response(null, { status: 308, headers: { location: pathname } });
  const title = cardTitleOf(r);
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", justifyContent: "space-between", background: "#0d0d0e", color: "#e8e6e1", padding: 64 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 32, color: "#a09e98" }}>
          <div style={{ display: "flex", alignItems: "center" }}>
            <svg width="56" height="56" viewBox="0 0 64 64">
              <rect width="64" height="64" rx="10" fill="#ffce00" />
              <path d="M32 9 49 41h-10L32 27.5 25 41H15Z" fill="#111111" />
              <rect x="27.5" y="33" width="9" height="8" rx="1.5" fill="#111111" />
              <rect x="11" y="46" width="42" height="7" rx="1.5" fill="#111111" />
            </svg>
            <div style={{ display: "flex", marginLeft: 20 }}>Autonomo token check</div>
          </div>
          <div style={{ display: "flex" }}>{shareDate(r.at)}</div>
        </div>
        <div style={{ display: "flex", flexDirection: "column" }}>
          <div style={{ display: "flex", fontSize: title.length > 10 ? 64 : 104, lineHeight: 1.1 }}>{title}</div>
          <div style={{ display: "flex", marginTop: 16, fontSize: 64, lineHeight: 1.15, color: COLOR[r.verdict] }}>{SHARE_VERDICT[r.verdict].label}</div>
          <div style={{ display: "flex", marginTop: 16, fontSize: 36, color: "#a09e98" }}>{`${r.score === null ? "" : `Risk score ${r.score} · `}${short(r.token)}`}</div>
        </div>
        <div style={{ display: "flex", fontSize: 28, color: "#a09e98", borderTop: "2px solid #26262a", paddingTop: 28 }}>
          {`Read from public on-chain data that day. ${r.score === null ? "Not financial advice." : "A low score doesn't make a token safe."}`}
        </div>
      </div>
    ),
    // An hour at most in any cache, so a page taken down loses its picture too.
    { width: 1200, height: 630, headers: { "cache-control": "public, max-age=3600, s-maxage=3600" } },
  );
}

import type { Verdict } from "@/lib/agent/research";

// The picture of a shared Token Report, as next/og draws it: the result first, big enough to read in a timeline, then the
// worst warning and four numbers. Autonomo's robot says it too, without a word.

export type CardFacts = {
  title: string;
  address: string;
  date: string;
  verdict: Verdict;
  label: string;
  line: { text: string; warning: boolean };
  score: number | null;
  largest: number | null;
  top10: number | null;
  exitUsd: number | null;
};
/** From here a score is high (official-apis/tools/api/_riskscore.js). It isn't out of 100, so the picture says so. */
export const HIGH_FROM = 6;

const TONE: Record<Verdict, { main: string; glow: string; eyes: keyof typeof EYES }> = {
  okay: { main: "#5ad282", glow: "rgba(90,210,130,0.20)", eyes: "open" },
  careful: { main: "#ffce00", glow: "rgba(255,206,0,0.20)", eyes: "wide" },
  high: { main: "#ff6f5e", glow: "rgba(255,111,94,0.26)", eyes: "dizzy" },
};

// The robot of src/components/holiday/art.ts, without its Christmas hat.
const INK: Record<string, string> = { y: "#FFCE00", o: "#D09A00", k: "#111111", g: "#3A3A42", G: "#232328", e: "#FFF6C8" };
const ROBOT = [
  ".yyyyyyyyyyo.", ".ykkkkkkkkko.", ".ykkkkkkkkko.", ".ykkkkkkkkko.", ".ykkkkkkkkko.", ".yyyyyyyyyoo.",
  "...yyykyyo...", "..oyykkkyoo..", ".oyykkykkooo.", ".y.yyyyyyo.y.", "...ykkkkko...", "....gg.gg....", "....gg.gg....", "...GGG.GGG...",
];
const EYES = {
  open: [[4, 2, 2, 2], [8, 2, 2, 2]],
  wide: [[3, 1, 3, 3], [7, 1, 3, 3]],
  dizzy: [[3, 1, 1, 1], [5, 1, 1, 1], [4, 2, 1, 1], [3, 3, 1, 1], [5, 3, 1, 1], [7, 1, 1, 1], [9, 1, 1, 1], [8, 2, 1, 1], [7, 3, 1, 1], [9, 3, 1, 1]],
};
function Robot({ eyes, size }: { eyes: keyof typeof EYES; size: number }) {
  return (
    <svg width={size} height={(size * 14) / 13} viewBox="0 0 13 14" shapeRendering="crispEdges">
      {ROBOT.flatMap((row, y) => [...row].map((c, x) => (INK[c] ? <rect key={`${x}-${y}`} x={x} y={y} width={1.02} height={1.02} fill={INK[c]} /> : null)))}
      {EYES[eyes].map(([x, y, w, h], i) => (
        <rect key={`e${i}`} x={x} y={y} width={w} height={h} fill={INK.e} />
      ))}
    </svg>
  );
}

/** How wide a name may get, in pixels: the robot starts right after. */
export const TITLE_WIDTH = 800;
/**
 * The size a name fits in, by the width of its letters in Geist Bold (rounded up), not by how many there are:
 * "$WWWWWWWWW" would cover the robot's face.
 */
export function titleSize(title: string) {
  const ems = [...title].reduce((sum, c) => sum + (/[W@]/.test(c) ? 1 : /[MmOw%…]/.test(c) ? 0.92 : /[A-Z&]/.test(c) ? 0.78 : /[ijlI!'.,:;|]/.test(c) ? 0.38 : 0.68), 0);
  return Math.min(92, Math.floor(TITLE_WIDTH / ems));
}

const pct = (v: number) => `${v.toFixed(1)}%`;
const usd = (v: number) => (v >= 1e6 ? `$${(v / 1e6).toFixed(1)}M` : v >= 1e4 ? `$${(v / 1e3).toFixed(1)}K` : `$${Math.round(v).toLocaleString("en-US")}`);

const Stat = ({ label, value, scale, color = "#f4f2ed" }: { label: string; value: string; scale?: string; color?: string }) => (
  <div style={{ display: "flex", flexDirection: "column", flex: 1, background: "rgba(255,255,255,0.05)", border: "2px solid rgba(255,255,255,0.08)", borderRadius: 18, padding: "16px 22px 18px" }}>
    <div style={{ display: "flex", fontSize: 25, color: "#a8a6a0" }}>{label}</div>
    <div style={{ display: "flex", alignItems: "center", marginTop: 4 }}>
      <div style={{ display: "flex", fontSize: 46, fontWeight: 700, letterSpacing: -1, color }}>{value}</div>
      {scale && <div style={{ display: "flex", marginLeft: 14, marginTop: 6, fontSize: 25, color: "#a8a6a0" }}>{scale}</div>}
    </div>
  </div>
);

export function Card(c: CardFacts) {
  const t = TONE[c.verdict];
  return (
    <div style={{ width: 1200, height: 630, display: "flex", flexDirection: "column", position: "relative", backgroundColor: "#0d0d0e", backgroundImage: `radial-gradient(circle at 82% 34%, ${t.glow} 0%, rgba(13,13,14,0) 62%)`, color: "#f4f2ed", fontFamily: "Geist", fontWeight: 500, padding: "44px 60px 40px" }}>
      <div style={{ display: "flex", position: "absolute", left: 0, top: 0, width: 12, height: 630, background: t.main }} />
      <div style={{ display: "flex", position: "absolute", right: 84, top: 112 }}>
        <Robot eyes={t.eyes} size={228} />
      </div>

      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 29, color: "#a8a6a0" }}>
        <div style={{ display: "flex", alignItems: "center" }}>
          <svg width="46" height="46" viewBox="0 0 64 64">
            <rect width="64" height="64" rx="10" fill="#ffce00" />
            <path d="M32 9 49 41h-10L32 27.5 25 41H15Z" fill="#111111" />
            <rect x="27.5" y="33" width="9" height="8" rx="1.5" fill="#111111" />
            <rect x="11" y="46" width="42" height="7" rx="1.5" fill="#111111" />
          </svg>
          <div style={{ display: "flex", marginLeft: 16 }}>Autonomo token check</div>
        </div>
        <div style={{ display: "flex" }}>{c.date}</div>
      </div>

      <div style={{ display: "flex", flexDirection: "column", width: TITLE_WIDTH, marginTop: 16 }}>
        <div style={{ display: "flex" }}>
          <div style={{ display: "flex", fontSize: titleSize(c.title), fontWeight: 700, letterSpacing: -3, lineHeight: 1.1 }}>{c.title}</div>
        </div>
        <div style={{ display: "flex", marginTop: 12, alignItems: "center" }}>
          <div style={{ display: "flex", background: t.main, color: "#0d0d0e", fontSize: 40, fontWeight: 700, letterSpacing: -0.5, borderRadius: 14, padding: "8px 22px 10px" }}>{c.label}</div>
          {/* A token without a name to draw has its address as the title already. */}
          {c.title !== c.address && <div style={{ display: "flex", marginLeft: 22, fontSize: 28, color: "#a8a6a0" }}>{c.address}</div>}
        </div>
        {/* Two lines at most, and a word too long for one is broken: a warning can hold a contract's own name. */}
        <div style={{ display: "block", lineClamp: 2, wordBreak: "break-word", marginTop: 16, fontSize: 28, lineHeight: 1.25, color: c.line.warning ? "#f4f2ed" : "#a8a6a0" }}>{c.line.text}</div>
      </div>

      <div style={{ display: "flex", gap: 16, marginTop: "auto" }}>
        {c.score !== null && <Stat label="Risk score" value={String(c.score)} scale={`high from ${HIGH_FROM}`} color={t.main} />}
        {c.largest !== null && <Stat label="Largest wallet" value={pct(c.largest)} />}
        {c.top10 !== null && <Stat label="Top 10 wallets" value={pct(c.top10)} />}
        {c.exitUsd !== null && <Stat label="Exit liquidity" value={usd(c.exitUsd)} />}
      </div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 20, fontSize: 25, color: "#a8a6a0" }}>
        <div style={{ display: "flex" }}>{`${c.score === null ? "A token can change completely in a day." : "A low score doesn't make a token safe."} Not financial advice.`}</div>
        <div style={{ display: "flex", color: "#ffce00", fontSize: 32, fontWeight: 700 }}>autonomo.fun</div>
      </div>
    </div>
  );
}

import { createHash, createHmac, hkdfSync, timingSafeEqual } from "node:crypto";
import type { CreatorRecord, HoldersCheck, Report, ResearchEvent, Verdict } from "@/lib/agent/research";

// The public page of a Playground report (/r/<id>): what it may say, and how it comes to exist.
//
// Nothing is public until the visitor presses Share, or asks their AI app to (report-share-mcp.ts). When a report ends, the server sends the page a ticket: the few
// facts below, signed. Pressing Share sends the ticket back, and only then is anything saved. So the page can't be asked
// to show a report that this server didn't make, and a report nobody shares leaves nothing behind.
//
// Only the short version is public: the verdict, the score, up to three warning signs and four figures. What the creator
// did, who is linked to whom, the launch, the wallets and the written read stay in the full report. No wallet address is
// kept, not even the creator's, and nothing says who shared it.
//
// A token can change completely in a day, and a good result can be passed around to sell a bad token. So the page never
// says a token is safe, always gives the date, and past FRESH_MS says first that the result is old. Links end after
// KEPT_MS.
//
// OFF unless REPORT_SHARE=on and SESSION_SECRET has 32 characters or more.

/** What the public page knows. Everything in it is checked again when it is read (factsFrom). */
export type ShareFacts = {
  token: string;
  chain: "robinhood" | "base" | null;
  name: string | null;
  symbol: string | null;
  verdict: Verdict;
  /** Null when the report judged the token worse than its score does: a low score would speak against the result. */
  score: number | null;
  /** The worst first. */
  flags: { severity: "high" | "medium" | "info"; text: string }[];
  /** How many more the full report lists. */
  moreFlags: number;
  holders: number | null;
  top10Percent: number | null;
  /** How much the largest wallet holds, never which one. Null in a report shared before these two were kept. */
  largestPercent: number | null;
  /** What can be taken out of the token's main pool, in dollars. */
  exitUsd: number | null;
  /** When the report was made, in ms. */
  at: number;
};

const HOUR = 3_600_000;
/** A ticket can be used this long after its report. */
export const TICKET_MS = 24 * HOUR;
/** Past this, the page says the result is old before anything else. */
export const FRESH_MS = 24 * HOUR;
/** How long a link works. */
export const KEPT_MS = 30 * 24 * HOUR;
const MOST_FLAGS = 3;
const MOST_TICKET = 4_000;

const key = () => {
  const secret = process.env.SESSION_SECRET ?? "";
  return secret.length >= 32 ? secret : null;
};
export const reportShareOn = () => process.env.REPORT_SHARE?.trim() === "on" && key() !== null;

// ---------- text written by strangers ----------

/**
 * An address of a site, a handle or an invitation. A name like that would turn this page into an ad for it, and X makes a
 * link of any "word.word" in a post. So nothing shaped like one passes, whatever its ending, nor a known ending spaced out.
 */
const LINK = /:\/\/|\bwww\b|@|\bdiscord\b|[\p{L}\p{N}-][.。]\p{L}{2,}|[\p{L}\p{N}]\s?[.。]\s?(com|net|org|io|xyz|fun|app|dev|gg|me|co|ai|info|site|online|top|vip|club|live|finance|exchange|cash|link|claims?|airdrop)\b/iu;

/** Whoever launched the token wrote its name, so it can hold anything: nothing invisible, nothing that reorders text, no link. */
function plain(v: unknown, most: number): string | null {
  if (typeof v !== "string") return null;
  const text = v.slice(0, 1_000).normalize("NFKC").replace(/\p{Cf}+/gu, "").replace(/[\p{C}\p{Z}\s]+/gu, " ").replace(/\p{M}{3,}/gu, "").trim();
  // Tested whole: cut first, "evil.com" could end as "evil.c…" and pass.
  if (!text || LINK.test(text)) return null;
  const letters = [...text];
  return letters.length > most ? `${letters.slice(0, most - 1).join("").trimEnd()}…` : text;
}
/**
 * Warnings about people: the creator, whoever they sent tokens to, the first buyers. Some are only probable, and nobody can
 * answer them here, so they stay in the full report. The Risk Checker writes some of these itself, beside its warnings
 * about the token, so they are told apart by their words. The page still counts them.
 */
const PEOPLE = /\bcreators?\b|\bone owner\b|\blaunch block\b|\blinked\b|\bsnip(?:e|ed|er|ers|ing)\b|\bsame source\b/i;
/** A warning can carry a contract's own name or the symbol it trades against, so it gets the same test, and no address. */
const flagOf = (f: unknown): ShareFacts["flags"][number] | null => {
  const text = plain((f as { text?: unknown } | null)?.text, 160);
  return text && !PEOPLE.test(text) && !/0x[0-9a-f]{4,}/i.test(text) ? { severity: severityOf((f as { severity?: unknown }).severity), text } : null;
};

// ---------- the facts ----------

const VERDICTS: readonly Verdict[] = ["okay", "careful", "high"];
const WORST_VERDICT: Record<Verdict, number> = { okay: 0, careful: 1, high: 2 };
const WORST = { high: 0, medium: 1, info: 2 } as const;
const severityOf = (v: unknown) => (v === "high" || v === "medium" ? v : "info");
const figure = (v: unknown, most: number) => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= most ? v : null);

const EXPLORERS: Record<string, ShareFacts["chain"]> = { "robinhoodchain.blockscout.com": "robinhood", "base.blockscout.com": "base", "basescan.org": "base" };
function chainOf(explorer: string | null): ShareFacts["chain"] {
  try {
    return EXPLORERS[new URL(explorer ?? "").hostname] ?? null;
  } catch {
    return null;
  }
}

/**
 * Tokenized shares and funds, by the names their issuers give them. The score is made for new tokens: one wallet holding
 * most of the supply is how an issuer works, and it reads "High risk" for a share of a listed company. Someone's copy of one
 * isn't told apart either, and could come out with no red flag. So these get no public page, whoever made them.
 */
const SHARE_OF_STOCK = /\btokenized\b|\brobinhood\s+token\b|\bxstocks?\b/iu;

/** What a Playground report's later checks found, gathered as they come (noteLater). */
export type LaterChecks = { dev: CreatorRecord | null; holders: HoldersCheck | null; /** Warnings from the launch and the wallets. */ others: number };
export const noLaterChecks = (): LaterChecks => ({ dev: null, holders: null, others: 0 });
export function noteLater(later: LaterChecks, e: ResearchEvent) {
  if (e.type === "dev") later.dev = e.record;
  else if (e.type === "holders") later.holders = e.check;
  else if (e.type === "launch") later.others += e.launch.flags.length;
  else if (e.type === "wallet") later.others += e.check.flags.length;
}

/** From here a figure is a warning, and from the second one a serious one: the paid Token Report's limits (T in official-apis/tools/api/swap.js). */
export const LATER_LIMITS = { largestWallet: [8, 15], top10Wallets: [25, 40], linkedGroups: [5, 15], snipersStillHold: [3, 10] } as const;
const SERIAL_LAUNCHES = 10;

/**
 * The result at the top of a Playground report is the risk score's alone: what the later checks find is told lower down,
 * and the page has no lower down. So they are judged here as the Token Report judges them. `turn`: one serious warning, or
 * two of any kind. `count`: how many the full report lists.
 */
function laterWarnings({ dev, holders, others }: LaterChecks): { turn: boolean; count: number } {
  const grade = (v: number | null | undefined, [warns, serious]: readonly [number, number]) => (typeof v !== "number" || v < warns ? 0 : v < serious ? 1 : 2);
  const moved = dev ? dev.soldPercent + dev.sentPercent : 0;
  const grades = [
    grade(holders?.largestWalletPercent, LATER_LIMITS.largestWallet), grade(holders?.top10WalletsPercent, LATER_LIMITS.top10Wallets),
    grade(holders?.linkedGroupsPercent, LATER_LIMITS.linkedGroups), grade(holders?.snipersStillHoldPercent, LATER_LIMITS.snipersStillHold),
    dev && dev.boughtPercent >= 1 && moved >= dev.boughtPercent / 2 ? 1 : 0, (dev?.otherLaunches ?? 0) >= SERIAL_LAUNCHES ? 1 : 0,
  ].filter((g) => g > 0);
  const listed = [...(dev?.flags ?? []), ...(holders?.flags ?? [])].filter((f) => f.severity !== "info").length;
  return { turn: grades.includes(2) || grades.length >= 2, count: Math.max(listed, grades.length) + others };
}

/** What a finished report may show in public, or null when it gets no public page. */
export function shareFacts(report: Report, at: number, later: LaterChecks = noLaterChecks()): ShareFacts | null {
  if (SHARE_OF_STOCK.test(`${report.name ?? ""}`.normalize("NFKC").replace(/\p{Cf}+/gu, ""))) return null;
  // A good score with serious warnings after it: the page says to be careful, and leaves out the score and the remarks
  // that would speak against that, as it does for a Token Report. High risk stays the score's own word.
  const { turn, count } = laterWarnings(later);
  const worse = turn && report.verdict === "okay";
  const scored = report.flags.filter((f) => !(worse && f.severity === "info"));
  const flags = scored.flatMap((f) => flagOf(f) ?? []).sort((a, b) => WORST[a.severity] - WORST[b.severity]).slice(0, MOST_FLAGS);
  return factsFrom({ ...report, ...(worse ? { verdict: "careful", score: null } : {}), chain: chainOf(report.explorer), flags, moreFlags: scored.length + count - flags.length, at });
}

const LIGHTS: Record<string, Verdict> = { green: "okay", orange: "careful", red: "high" };
const LEVELS: Record<string, Verdict> = { low: "okay", medium: "careful", high: "high" };
/**
 * The Token Report's own warnings that may be public: what the market does with the token. Those about people stay in the
 * report (the creator, linked wallets, snipers, wallets the launch exempted, the website), as with a Playground report.
 */
const MARKET_FLAGS: ReadonlySet<string> = new Set([
  "thin_liquidity", "price_crash", "sale_reverts", "sale_reverts_at_size", "main_pool_refuses", "no_sell_route",
  "round_trip", "round_trip_at_size", "round_trip_unsure", "exit_money", "exit_money_at_size", "unknown_contracts",
]);

/**
 * The same for the paid Token Report's answer (official-apis/tools/api/report.js), which apps get through the hosted MCP.
 * It judges a token by more than its risk score, so the result here is the worse of its light and the score's level:
 * a page must never look better than the report its reader was sold.
 */
export function shareFactsFromTokenReport(answer: unknown, at: number): ShareFacts | null {
  if (!answer || typeof answer !== "object") return null;
  const d = answer as Record<string, any>;
  const [light, level] = [LIGHTS[d.verdict?.light], LEVELS[d.risk?.level]];
  if (!light || !level || figure(d.risk.score, 100) === null || typeof d.token?.address !== "string" || !Array.isArray(d.verdict.flags) || !Array.isArray(d.risk.flags)) return null;
  if (SHARE_OF_STOCK.test(`${d.token.name ?? ""}`.normalize("NFKC").replace(/\p{Cf}+/gu, ""))) return null;
  // The score's own warnings are listed one by one, so the line that repeats them all doesn't count as another.
  const worse = WORST_VERDICT[light] > WORST_VERDICT[level];
  // Where the light is worse than the score, a remark of the score's such as "no scam pattern found" would speak against
  // the result above it.
  const scored = (d.risk.flags as { severity?: unknown; text?: unknown }[]).filter((f) => f && !(worse && severityOf(f.severity) === "info"));
  const own = (d.verdict.flags as { level?: unknown; code?: unknown; message?: unknown }[]).filter((f) => f && !/^risk_/.test(String(f.code)));
  const sellInto = scored.some((f) => /to sell into/.test(String(f.text)));
  const market = own.filter((f) => MARKET_FLAGS.has(String(f.code)) && !(f.code === "thin_liquidity" && sellInto));
  const all = [...scored, ...market.map((f) => ({ severity: f.level === "block" ? "high" : "medium", text: f.message }))];
  const flags = all.flatMap((f) => flagOf(f) ?? []).sort((a, b) => WORST[a.severity] - WORST[b.severity]).slice(0, MOST_FLAGS);
  return factsFrom({
    token: d.token.address, name: d.token.name, symbol: d.token.symbol, chain: d.token.chain, verdict: worse ? light : level, score: worse ? null : d.risk.score,
    flags, moreFlags: scored.length + own.length - flags.length, holders: d.holders?.count, top10Percent: d.holders?.top10WalletsPercent,
    largestPercent: d.holders?.largestWalletPercent, exitUsd: d.price?.exitLiquidityUsd, at,
  });
}

/** Reads the facts out of anything, or null when they aren't whole. The page and the card only ever see what this gives. */
export function factsFrom(v: unknown): ShareFacts | null {
  if (!v || typeof v !== "object") return null;
  const d = v as Record<string, unknown>;
  // Left out only where shareFactsFromTokenReport does: never with a good result.
  const score = d.score === null && d.verdict !== "okay" ? null : (figure(d.score, 100) ?? undefined);
  const at = figure(d.at, 8.64e15);
  if (typeof d.token !== "string" || !/^0x[0-9a-f]{40}$/i.test(d.token) || !VERDICTS.includes(d.verdict as Verdict) || score === undefined || !at) return null;
  return {
    token: d.token.toLowerCase(),
    chain: d.chain === "robinhood" || d.chain === "base" ? d.chain : null,
    name: plain(d.name, 40),
    symbol: plain(d.symbol, 16)?.replace(/^\$+/, "") || null,
    verdict: d.verdict as Verdict,
    score,
    flags: (Array.isArray(d.flags) ? d.flags : []).slice(0, MOST_FLAGS).flatMap((f) => flagOf(f) ?? []),
    moreFlags: Math.floor(figure(d.moreFlags, 100) ?? 0),
    holders: figure(d.holders, 1e9),
    top10Percent: figure(d.top10Percent, 100),
    largestPercent: figure(d.largestPercent, 100),
    exitUsd: figure(d.exitUsd, 1e12),
    at,
  };
}

// ---------- the ticket ----------

/** With a key of its own, made from SESSION_SECRET: nothing else signed with that secret can pass for a ticket. */
const sign = (body: string, secret: string) => createHmac("sha256", Buffer.from(hkdfSync("sha256", secret, "autonomo", "report-share", 32))).update(body).digest("base64url");

/** The facts, signed, for the page that made the report. Null while sharing is off. */
export function ticketFor(facts: ShareFacts | null): string | null {
  const secret = key();
  if (!facts || !secret || !reportShareOn()) return null;
  const body = Buffer.from(JSON.stringify(facts)).toString("base64url");
  return `${body}.${sign(body, secret)}`;
}

/** What a ticket holds, when this server signed it less than TICKET_MS ago. */
export function readTicket(ticket: unknown, now: number): ShareFacts | null {
  const secret = key();
  if (!secret || typeof ticket !== "string" || ticket.length > MOST_TICKET) return null;
  const [body, mac, ...rest] = ticket.split(".");
  if (!body || !mac || rest.length) return null;
  const [given, right] = [Buffer.from(mac), Buffer.from(sign(body, secret))];
  if (given.length !== right.length || !timingSafeEqual(given, right)) return null;
  try {
    const facts = factsFrom(JSON.parse(Buffer.from(body, "base64url").toString("utf8")));
    return facts && now - facts.at < TICKET_MS && facts.at <= now + 60_000 ? facts : null;
  } catch {
    return null;
  }
}

/** The link's name: the same for the same report, so pressing Share twice gives one link. */
export const shareId = (ticket: string) => createHash("sha256").update(ticket).digest("base64url").replace(/[-_]/g, "").slice(0, 12);
export const isShareId = (id: unknown): id is string => typeof id === "string" && /^[A-Za-z0-9]{12}$/.test(id);

// ---------- the words ----------

export const SHARE_VERDICT: Record<Verdict, { label: string; line: string }> = {
  okay: { label: "No major red flags found", line: "The checks found no major warning sign. That doesn't make a token safe." },
  careful: { label: "Be careful", line: "The checks found warning signs." },
  high: { label: "High risk", line: "The checks found strong warning signs." },
};

/** Anyone can launch a token with another's symbol, so wherever the symbol is shown, some of the address is too. */
export const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
/** What to call the token. */
export const titleOf = (f: Pick<ShareFacts, "symbol" | "token">) => (f.symbol ? `$${f.symbol}` : short(f.token));
/** The picture's letters only cover Latin text: for any other, the drawing library would go and fetch a font. */
const DRAWN = /^[\x20-\x7e]+$/;
/** The same for the picture. */
export const cardTitleOf = (f: Pick<ShareFacts, "symbol" | "token">) => (f.symbol && DRAWN.test(f.symbol) ? `$${f.symbol}` : short(f.token));

/**
 * The one sentence the picture has room for: the worst warning and how many more there are. A picture travels without its
 * page, so a bad result never stands there without a word, and a good one doesn't hide that the report lists something.
 */
export function cardLineOf(f: Pick<ShareFacts, "verdict" | "flags" | "moreFlags">): { text: string; warning: boolean } {
  const warnings = f.flags.filter((x) => x.severity !== "info");
  const shown = warnings.find((x) => DRAWN.test(x.text));
  const more = warnings.length - (shown ? 1 : 0) + f.moreFlags;
  const cut = (text: string) => (text.length > 84 ? `${text.slice(0, 83).trimEnd()}…` : text);
  if (shown) return { text: `${cut(shown.text)}${more ? ` (+${more} more)` : ""}`, warning: true };
  const inReport = more ? ` ${more} ${more === 1 ? "point" : "points"} to read in the full report.` : "";
  if (f.verdict === "okay") return { text: `No major warning sign that day.${inReport}`, warning: false };
  return { text: `${SHARE_VERDICT[f.verdict].line}${inReport}`, warning: true };
}

export const shareDate = (at: number) => new Date(at).toLocaleDateString("en-US", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
export const shareTime = (at: number) => `${shareDate(at)}, ${new Date(at).toISOString().slice(11, 16)} UTC`;
export const isOld = (f: Pick<ShareFacts, "at">, now: number) => now - f.at > FRESH_MS;

/** What X's box opens with. The visitor can change every word of it. */
export function postText(f: Pick<ShareFacts, "symbol" | "token" | "verdict" | "score" | "at">) {
  return `${titleOf(f)}${f.symbol ? ` (${short(f.token)})` : ""}, checked with @useautonomo on ${shareDate(f.at)}. ${SHARE_VERDICT[f.verdict].label}${f.score === null ? "" : `, risk score ${f.score}`}.`;
}

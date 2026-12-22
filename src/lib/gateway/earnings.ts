// What the dashboard says about a creator's APIs, kept free of server-only imports so it can be tested on its own: the
// totals, and a line per API with its light, what that means in words, and the one thing worth doing about it. The
// numbers come from ownerEarnings() in gateway.ts; amounts are atomic strings, the creator's share after the burn.

/** What was earned in a stretch of time: dollars (USDG and USDC on Base, both 6 decimals), $AUTONOMO, and paid calls. */
export type Sum = { usd: string; tokens: string; paid: number };

/**
 * One API's earnings. Today starts at 00:00 UTC, and the week is today and the 6 UTC days before it, for the money, the
 * calls and the light alike, so a row and the totals always count the same calls.
 */
export type ApiEarnings = {
  today: Sum;
  week: Sum;
  all: Sum;
  /** The week's calls that came with a valid payment (refused ones, 402, left out). */
  attempts: number;
  /** The week's valid payments the API didn't answer (5xx): nobody was charged. */
  failed: number;
};

const NOTHING: Sum = { usd: "0", tokens: "0", paid: 0 };
/** An API nobody has called. */
export const NO_EARNINGS: ApiEarnings = { today: NOTHING, week: NOTHING, all: NOTHING, attempts: 0, failed: 0 };

/** Sums added up: the amounts stay exact, as atomic strings. */
export function addUp(sums: Sum[]): Sum {
  let usd = 0n;
  let tokens = 0n;
  let paid = 0;
  for (const s of sums) {
    usd += BigInt(s.usd);
    tokens += BigInt(s.tokens);
    paid += s.paid;
  }
  return { usd: usd.toString(), tokens: tokens.toString(), paid };
}

/** Failed calls that turn an API's light red, once they are also half its paid attempts in the week. */
export const FAILING_MIN = 3;

/** Green earns, orange waits for calls, red fails, grey is paused. */
export type Tone = "green" | "orange" | "red" | "grey";
export type ApiLine = { tone: Tone; says: string; ask: { label: string; href: string } | null };

/**
 * One API's line. `ask` is the one thing most worth doing about it, in this order: fix it when it fails, get it into
 * the directory, see what an agent sees when it's there and nobody has paid yet. A paused API is the creator's choice,
 * so it asks for nothing, and one waiting for review only says so.
 */
export function apiLine(api: { slug: string; status: string; listing: string }, e: ApiEarnings): ApiLine {
  const page = `/dashboard/${api.slug}`;
  const waits = api.listing === "pending" ? " · waiting for review" : "";
  if (api.status !== "active") return { tone: "grey", says: `Paused${waits}`, ask: null };
  if (e.failed >= FAILING_MIN && e.failed * 2 >= e.attempts) {
    return { tone: "red", says: `${e.failed.toLocaleString("en")} of ${e.attempts.toLocaleString("en")} calls failed this week${waits}`, ask: { label: "Check it", href: page } };
  }
  const calls = `${e.week.paid.toLocaleString("en")} paid ${e.week.paid === 1 ? "call" : "calls"} this week`;
  const says = e.week.paid > 0 ? calls : e.all.paid > 0 ? "No paid calls this week" : "No paid calls yet";
  const ask =
    api.listing === "rejected"
      ? { label: "See why it wasn't listed", href: page }
      : api.listing === "unlisted"
        ? { label: "Show it in the directory", href: page }
        : api.listing === "listed" && e.all.paid === 0
          ? { label: "See what an agent sees", href: `${page}#try` }
          : null;
  return { tone: e.week.paid > 0 ? "green" : "orange", says: says + waits, ask };
}

const RANK: Record<Tone, number> = { red: 0, green: 1, orange: 2, grey: 3 };

/** Failing first, then the ones earning (most dollars this week, then most calls), then the quiet ones, then the paused. */
export function byNeed(a: { tone: Tone; week: Sum }, b: { tone: Tone; week: Sum }): number {
  const dollars = BigInt(b.week.usd) - BigInt(a.week.usd);
  return RANK[a.tone] - RANK[b.tone] || (dollars > 0n ? 1 : dollars < 0n ? -1 : 0) || b.week.paid - a.week.paid;
}

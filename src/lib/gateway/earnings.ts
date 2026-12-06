// What the dashboard says about a creator's earnings, kept free of server-only imports so it can be tested on its own:
// each of the last 30 days, a light per API, and the one next step worth taking. The numbers come from
// ownerEarnings() in gateway.ts; amounts are atomic strings, the creator's share after the burn.

const DAY_MS = 86_400_000;

/** A day's earnings: dollars (USDG and USDC on Base, both 6 decimals) and $AUTONOMO, in atomic units. */
export type DayEarnings = { day: string; usd: string; tokens: string; paid: number };

/** The last `days` UTC days, oldest first, today last, with a zero row for each day nothing was paid. */
export function lastDays(rows: DayEarnings[], now: number, days = 30): DayEarnings[] {
  const byDay = new Map(rows.map((r) => [r.day, r]));
  return Array.from({ length: days }, (_, i) => {
    const day = new Date(now - (days - 1 - i) * DAY_MS).toISOString().slice(0, 10);
    return byDay.get(day) ?? { day, usd: "0", tokens: "0", paid: 0 };
  });
}

/** Days added up: the amounts stay exact, as atomic strings. */
export function addUp(days: DayEarnings[]): Omit<DayEarnings, "day"> {
  let usd = 0n;
  let tokens = 0n;
  let paid = 0;
  for (const d of days) {
    usd += BigInt(d.usd || "0");
    tokens += BigInt(d.tokens || "0");
    paid += d.paid;
  }
  return { usd: usd.toString(), tokens: tokens.toString(), paid };
}

/** An API's last 7 days, from the gateway's own call log. */
export type ApiWeek = {
  status: string;
  /** Calls whose payment settled: the payer was charged and the creator earned. */
  paid: number;
  /** Calls that came with a valid payment (refused ones, 402, left out). */
  attempts: number;
  /** Valid payments the API didn't answer (5xx): nobody was charged. */
  failed: number;
  /** The last settled call, ever. */
  lastPaidAt: Date | null;
};

export type Light = { tone: "green" | "orange" | "red" | "grey"; label: string; note: string };

/** Failed calls that turn an API's light red, once they are also half its paid attempts in the week. */
export const FAILING_MIN = 3;

export function apiLight(a: ApiWeek, now: number): Light {
  if (a.status !== "active") return { tone: "grey", label: "Paused", note: "Agents can't pay for it until you resume it." };
  if (a.failed >= FAILING_MIN && a.failed * 2 >= a.attempts) {
    return { tone: "red", label: "Failing", note: `${a.failed} of ${a.attempts} paid calls failed this week. Nobody was charged for them.` };
  }
  if (a.paid > 0) return { tone: "green", label: "Earning", note: `${a.paid.toLocaleString("en")} paid ${a.paid === 1 ? "call" : "calls"} this week.` };
  if (a.lastPaidAt) return { tone: "orange", label: "Quiet", note: `No paid calls this week. The last was ${ago(now - a.lastPaidAt.getTime())}.` };
  return { tone: "orange", label: "Waiting", note: "No paid calls yet." };
}

/** "3 hours ago", "2 days ago": rounded down, never "0 minutes". */
export function ago(ms: number): string {
  const units: [number, string][] = [
    [DAY_MS, "day"],
    [3_600_000, "hour"],
    [60_000, "minute"],
  ];
  for (const [size, name] of units) {
    const n = Math.floor(ms / size);
    if (n >= 1) return `${n} ${name}${n === 1 ? "" : "s"} ago`;
  }
  return "just now";
}

export type DashboardApi = { slug: string; name: string; listing: string; light: Light; everPaid: boolean };
export type Step = { title: string; body: string; href: string; label: string };

/**
 * The one thing most worth doing next, in this order: fix a failing API, get an API listed, make a first paid call,
 * add a bond once something earns, then launch another. A paused API is the creator's choice, so it's never nagged.
 */
export function nextStep(apis: DashboardApi[], bond: { on: boolean; bonded: boolean }): Step {
  const failing = apis.find((a) => a.light.tone === "red");
  if (failing) {
    return {
      title: `Check ${failing.name}`,
      body: `${failing.light.note} Make sure the address it forwards to still answers.`,
      href: `/dashboard/${failing.slug}`,
      label: `Open ${failing.name}`,
    };
  }
  const active = apis.filter((a) => a.light.tone !== "grey");
  const rejected = active.find((a) => a.listing === "rejected");
  if (rejected) {
    return { title: `See why ${rejected.name} wasn't listed`, body: "The note from the review is on its page. Change what it asks, then ask again.", href: `/dashboard/${rejected.slug}`, label: "Read the note" };
  }
  const unlisted = active.find((a) => a.listing === "unlisted");
  if (unlisted) {
    return {
      title: `Ask for ${unlisted.name} to be listed`,
      body: "Listed APIs show in the directory, where agents look for APIs to pay for. Each one is reviewed by hand.",
      href: `/dashboard/${unlisted.slug}`,
      label: "Ask to be listed",
    };
  }
  const unpaid = active.find((a) => !a.everPaid);
  if (unpaid) {
    return {
      title: `See what an agent sees`,
      body: `Call ${unpaid.name}'s paid address without paying: it answers with the price, which is how an agent learns what a call costs.`,
      href: `/dashboard/${unpaid.slug}#try`,
      label: "Show me the command",
    };
  }
  if (bond.on && !bond.bonded && apis.some((a) => a.everPaid)) {
    return { title: "Add a bond", body: "Lock a bond to show agents you stand behind your APIs. Bonded APIs carry a badge in the directory.", href: "#bond", label: "See how it works" };
  }
  return { title: "Launch another API", body: "Each one gets its own paid address and its own price.", href: "/dashboard/new", label: "Launch an API" };
}

// The Christmas gifts on the homepage: five boxes under the tree, one opened each day from 24 to 28 December, each
// with a new API inside, and a gold one for holders that lands on 30 December, ready to open. All at 3 pm UTC. The rules only: no
// network, no database, so they can be tested on their own. Served by /api/gifts, drawn by components/holiday/tree.tsx.
//
// This code is public, so what is in a box is never written here. It is read from the environment, and /api/gifts names an
// API only once its day has come.
//
// Env: GIFT_APIS          the five gateway slugs in the order they open, comma-separated: "first,second,third,fourth,fifth".
//                         An empty place, or a slug that isn't listed yet, shows as "still being wrapped" on its day.
//      GIFT_GOLD_NOTE     what the gold gift says once it is open. Without it, the gold gift
//                         stays closed and says "any moment now".
//      GIFT_PREVIEW_NOW   development only: the time to pretend it is, "2026-12-26T16:00:00Z".

const DAY_MS = 86_400_000;
/** The hour (UTC) of everything here. What visitors read is OPENS_AT in components/holiday/stage.ts: change both. */
export const GIFT_HOUR = 15;
const FIRST = Date.UTC(2026, 11, 24, GIFT_HOUR);
export const GIFT_COUNT = 5;
export const GOLD_LANDS = Date.UTC(2026, 11, 30, GIFT_HOUR);
/** It opens as soon as it is there. */
export const GOLD_OPENS = GOLD_LANDS;

/** When each gift opens. */
export const GIFT_TIMES = Array.from({ length: GIFT_COUNT }, (_, i) => FIRST + i * DAY_MS);

/** An API as its gift shows it. */
export type GiftApi = {
  slug: string;
  name: string;
  line: string;
  price: string;
  tokens: string | null;
  usage: string;
  page: string;
  example: string | null;
  official: boolean;
};
/** locked: its day hasn't come. wrapping: its day has come, but its API isn't listed yet. open: `api` is there. */
export type Gift = { day: string; state: "locked" | "wrapping" } | { day: string; state: "open"; api: GiftApi };
/** The page a gift leads to, and what its button says. Only ever sent with a gift that is open. */
export type GiftLink = { href: string; text: string };
/** wrapping: its day has come, but there is nothing to show yet. `link` is the page it leads to, when it has one. */
export type GoldGift = { state: "hidden" | "closed" | "wrapping" } | { state: "open"; note: string; link?: GiftLink };
/** The last paid call to a listed API, when it was only just made. Never who made it, and a name only when it can be trusted. */
export type LatestCall = { name: string | null; at: number; isNew: boolean };
export type Gifts = { gifts: Gift[]; gold: GoldGift; call?: LatestCall | null; /** When this answer was made. */ made?: number };

export function giftNow(raw = process.env.GIFT_PREVIEW_NOW, production = process.env.NODE_ENV === "production") {
  const at = !production && raw ? Date.parse(raw) : NaN;
  return Number.isFinite(at) ? at : Date.now();
}

/** The slug in each gift, in the order they open; "" where none is set. */
export function giftSlugs(raw = process.env.GIFT_APIS): string[] {
  const slugs = (raw ?? "").split(",").map((s) => s.trim().toLowerCase());
  return GIFT_TIMES.map((_, i) => slugs[i] ?? "");
}

/** The APIs whose gift can be opened by now: the only ones that may be named. */
export function openGiftSlugs(now = giftNow(), slugs = giftSlugs()): Set<string> {
  return new Set(slugs.filter((slug, i) => slug && now >= GIFT_TIMES[i]));
}

/** Slugs whose gift is still closed: nothing may name them yet, not even the news of a call. */
export function closedGiftSlugs(now = giftNow(), slugs = giftSlugs()): Set<string> {
  return new Set(slugs.filter((slug, i) => slug && now < GIFT_TIMES[i]));
}

/** What a visitor may know now. `find` gives a listed API by its slug, and is never asked about a gift that is still locked. */
export function giftsAt(now: number, find: (slug: string) => GiftApi | null, slugs = giftSlugs(), note = process.env.GIFT_GOLD_NOTE?.trim(), link?: GiftLink): Gifts {
  const gifts = GIFT_TIMES.map((at, i): Gift => {
    const day = new Date(at).toISOString().slice(0, 10);
    if (now < at) return { day, state: "locked" };
    const api = slugs[i] ? find(slugs[i]) : null;
    return api ? { day, state: "open", api } : { day, state: "wrapping" };
  });
  const gold: GoldGift = now < GOLD_LANDS ? { state: "hidden" } : now < GOLD_OPENS ? { state: "closed" } : note ? { state: "open", note, ...(link ? { link } : {}) } : { state: "wrapping" };
  return { gifts, gold };
}

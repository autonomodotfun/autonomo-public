// What a visitor typed into the homepage's launch field, carried through sign-in to the launch form. It stays in this
// browser tab (session storage), never in an address: an API's address can hold a key someone pasted by mistake.

import { usdPriceValid } from "@/lib/gateway/gateway-rules";

export type LaunchDraft = { url: string; name: string; slug: string };

export type ReadAddress = { ok: true; url: string; name: string; slug: string } | { ok: false; empty?: true; error: string };

// Parts of an address that say nothing about the API. Covers every reserved paid address (launch-draft.test.ts).
const GENERIC = /^(v\d+(\.\d+)*|api|apis|rest|graphql|rpc|docs|new|pro|admin|dashboard|www|index|x|x402|public|latest|autonomo)$/;
const PRIVATE = /^(localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|\[)/;
const SLUG_MAX = 40;
const NOT_AN_ADDRESS = "That isn't an address yet. It looks like https://api.example.com/weather";

const toSlug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

/** A paid address is 3 to 40 characters. A longer one is cut between two words. */
function fits(slug: string): string {
  const cut = slug.slice(0, SLUG_MAX);
  const whole = slug.length > SLUG_MAX && slug[SLUG_MAX] !== "-" ? cut.replace(/-[^-]*$/, "") : cut;
  const s = whole.replace(/-+$/, "");
  return s.length < 3 ? `${s || "my"}-api` : s;
}

/** An API's name as its paid address: Macro Brief is macro-brief. Empty when the name has nothing to make one from. */
export function paidAddressFor(name: string): string {
  const slug = toSlug(name.normalize("NFKD").replace(/[\u0300-\u036f'’]/g, ""));
  return !slug || GENERIC.test(slug) ? "" : fits(slug);
}

/** The name in a host: open-meteo in api.open-meteo.com, my-app in my-app.vercel.app. */
function hostWord(host: string): string {
  const labels = host.toLowerCase().split(".");
  const words = labels.slice(0, -1).filter((l) => !GENERIC.test(l) && l !== "data" && l !== "gateway");
  return toSlug(words[0] ?? labels[0]);
}

/**
 * The address someone pasted, as the launch form takes it, with a name and a paid address to start from. Anything
 * after a ? or # is dropped: the form refuses it, and it can hold a key. Whether the API can be reached and the paid
 * address is free is checked by the form.
 */
export function readAddress(raw: string): ReadAddress {
  let text = raw.trim();
  if (!text) return { ok: false, empty: true, error: "Paste your API's address first." };
  if (/\s/.test(text)) return { ok: false, error: NOT_AN_ADDRESS };
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `https://${text}`;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { ok: false, error: NOT_AN_ADDRESS };
  }
  if (url.protocol !== "https:") return { ok: false, error: "Your API's address has to start with https." };
  if (url.username || url.password) return { ok: false, error: "Leave the key out of the address. The form has a place for it." };
  if (!url.hostname.includes(".") || PRIVATE.test(url.hostname)) return { ok: false, error: "Use a public address that agents can reach." };

  const host = hostWord(url.hostname);
  const last = url.pathname
    .split("/")
    .filter((p) => /^[a-z][\w.-]{1,30}$/i.test(p) && !GENERIC.test(p.toLowerCase()))
    .pop();
  const path = toSlug(last?.replace(/\.(json|php|aspx?)$/i, "") ?? "");
  let slug = path && path !== host ? toSlug(`${host}-${path}`) : host;
  // A generic word may be reserved.
  slug = GENERIC.test(slug) ? `${slug}-api` : fits(slug);
  const name = slug
    .split("-")
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(" ");
  return { ok: true, url: `${url.origin}${url.pathname.replace(/\/+$/, "")}`, name, slug };
}

/** A number of dollars the way the launch form takes it: up to 6 decimals, no exponent. Null when it isn't a price. */
export function readPrice(raw: string): string | null {
  const text = raw.trim().replace(",", ".").replace(/^\$/, "").replace(/^\./, "0.").replace(/\.$/, "");
  return usdPriceValid(text) ? text : null;
}

/** Dollars in plain digits: 0.0095, 0.10, 12. */
export function dollars(n: number): string {
  const s = n.toFixed(6).replace(/0+$/, "").replace(/\.$/, "");
  return `$${/\.\d$/.test(s) ? `${s}0` : s}`;
}

// ---------- in the browser ----------

const KEY = "autonomo:launch";
/** A draft left alone this long is forgotten, so signing in later doesn't open a launch nobody is thinking of. */
export const DRAFT_MS = 60 * 60 * 1000;

export function saveDraft(draft: LaunchDraft) {
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ ...draft, at: Date.now() }));
  } catch {
    // Storage can be blocked. The form then opens empty.
  }
}

/** A stored draft, checked again: anything on the page could have written it. Null when there's none worth using. */
export function parseDraft(stored: string | null, now: number): LaunchDraft | null {
  if (!stored) return null;
  try {
    const d = JSON.parse(stored) as Partial<LaunchDraft> & { at?: number };
    if (typeof d.at !== "number" || now - d.at > DRAFT_MS || now < d.at) return null;
    const read = readAddress(String(d.url ?? ""));
    return read.ok ? { url: read.url, name: read.name, slug: read.slug } : null;
  } catch {
    return null;
  }
}

export function readDraft(): LaunchDraft | null {
  try {
    return parseDraft(sessionStorage.getItem(KEY), Date.now());
  } catch {
    return null;
  }
}

export function clearDraft() {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // Nothing to clear.
  }
}

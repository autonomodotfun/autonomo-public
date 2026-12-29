// A click on a link asks for the next page's data, and Next.js waits for the answer for as long as it takes. When it
// never comes (a connection that died while the computer slept, a phone that changed networks), the visitor is left
// with the grey placeholder, or with the old page as if the click did nothing. A refused or failed request is no
// problem: Next.js then loads the page in the ordinary way. This does the same for one that stays silent.
//
// On a slow connection the answer is late, not lost. A page load started then would throw away the page that arrives a
// moment later, with whatever the visitor clicked in it. So the page is asked for once more first, and only when that
// answer comes and the visitor is still waiting is it loaded in the ordinary way.
//
// It looks at the page rather than at the request, so it also helps when something else keeps the placeholder up. A page
// loaded in the ordinary way isn't watched, so this can never reload in a circle.

/** How long a page change may take. The slowest pages answer in under two seconds. */
export const PAGE_CHANGE_MS = 6_000;

/** How long the second request gets. After that the page is loaded in the ordinary way without its answer. */
export const SECOND_TRY_MS = 12_000;

/** After that answer, the time the page still has to show its own: a connection that wakes up brings both at once. */
const LAST_CHANCE_MS = 1_000;

/** Asks for a page, and is done once it starts to answer, whatever the answer is, or when it has taken too long. */
async function answers(url: string, signal: AbortSignal) {
  try {
    const answer = await fetch(url, { cache: "no-store", headers: { accept: "text/html" }, signal: AbortSignal.any([signal, AbortSignal.timeout(SECOND_TRY_MS)]) });
    await answer.body?.cancel();
  } catch {
    // No answer: the browser shows its own error when the page is loaded.
  }
}

const withoutHash = (href: string) => href.split("#")[0];

export type PageChange = {
  /** The address when the link was clicked. */
  from: string;
  /** The address it leads to. */
  to: string;
  /** The address now. */
  at: string;
  /** Whether a loading.tsx placeholder is on the screen. */
  placeholder: boolean;
  /** Whether the visitor has typed something since. */
  typed: boolean;
};

/** The address to load in the ordinary way, or null when the page change is over. */
export function stuckOn({ from, to, at, placeholder, typed }: PageChange): string | null {
  if (placeholder) return at === from ? to : at;
  // The old page is still there. A link that led back to it (a redirect) looks the same, so what is typed is kept.
  const still = at === from && withoutHash(to) !== withoutHash(from);
  return still && !typed ? to : null;
}

let watched: { to: string; timer: number; stop: () => void } | null = null;

/** Watches one page change. `url` is where it goes, as Next.js gives it (it can be relative). */
export function watchPageChange(url: string) {
  const from = location.href;
  const to = new URL(url, from).href;
  // A second click on the same link doesn't start the wait again.
  if (watched?.to === to) return;
  watched?.stop();

  let typed = false;
  const onInput = () => (typed = true);
  const secondTry = new AbortController();
  const stop = () => {
    window.removeEventListener("input", onInput, true);
    window.removeEventListener("beforeunload", stop);
    window.clearTimeout(mine.timer);
    secondTry.abort();
    if (watched === mine) watched = null;
  };
  const stuck = () => stuckOn({ from, to, at: location.href, placeholder: document.querySelector("[data-page-loading]") !== null, typed });
  const look = async () => {
    // Without a connection the browser would only show its own error page: wait for it to come back.
    if (!navigator.onLine) {
      mine.timer = window.setTimeout(look, PAGE_CHANGE_MS);
      return;
    }
    const asked = stuck();
    if (asked !== null) {
      await answers(asked, secondTry.signal);
      await new Promise((done) => window.setTimeout(done, LAST_CHANCE_MS));
    }
    // Another click took over while this waited.
    if (secondTry.signal.aborted) return;
    stop();
    const next = stuck();
    if (next === null) return;
    if (withoutHash(next) === withoutHash(location.href)) location.reload();
    else location.assign(next);
  };
  const mine = { to, timer: window.setTimeout(look, PAGE_CHANGE_MS), stop };
  watched = mine;
  window.addEventListener("input", onInput, true);
  // Next.js is already loading the page in the ordinary way.
  window.addEventListener("beforeunload", stop);
}

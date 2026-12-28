// A click on a link asks for the next page's data, and Next.js waits for the answer for as long as it takes. When it
// never comes (a connection that died while the computer slept, a phone that changed networks), the visitor is left
// with the grey placeholder, or with the old page as if the click did nothing. A refused or failed request is no
// problem: Next.js then loads the page in the ordinary way. This does the same for one that stays silent.
//
// It looks at the page rather than at the request, so it also helps when something else keeps the placeholder up. A page
// loaded in the ordinary way isn't watched, so this can never reload in a circle.

/** How long a page change may take. The slowest pages answer in under two seconds. */
export const PAGE_CHANGE_MS = 6_000;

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

let watched: { to: string; timer: number } | null = null;

/** Watches one page change. `url` is where it goes, as Next.js gives it (it can be relative). */
export function watchPageChange(url: string) {
  const from = location.href;
  const to = new URL(url, from).href;
  // A second click on the same link doesn't start the wait again.
  if (watched?.to === to) return;
  if (watched) window.clearTimeout(watched.timer);

  let typed = false;
  const onInput = () => (typed = true);
  const stop = () => {
    window.removeEventListener("input", onInput, true);
    window.removeEventListener("beforeunload", stop);
    window.clearTimeout(mine.timer);
    if (watched === mine) watched = null;
  };
  const look = () => {
    // Without a connection the browser would only show its own error page: wait for it to come back.
    if (!navigator.onLine) {
      mine.timer = window.setTimeout(look, PAGE_CHANGE_MS);
      return;
    }
    stop();
    const next = stuckOn({ from, to, at: location.href, placeholder: document.querySelector("[data-page-loading]") !== null, typed });
    if (next === null) return;
    if (withoutHash(next) === withoutHash(location.href)) location.reload();
    else location.assign(next);
  };
  const mine = { to, timer: window.setTimeout(look, PAGE_CHANGE_MS) };
  watched = mine;
  window.addEventListener("input", onInput, true);
  // Next.js is already loading the page in the ordinary way.
  window.addEventListener("beforeunload", stop);
}

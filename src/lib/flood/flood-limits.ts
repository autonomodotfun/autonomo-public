// What keeps a flood that got past the firewall from doing work for each request. Everything here is counted in memory,
// per server instance: it costs nothing, needs no database, and a flood keeps each instance busy enough to notice. Limits
// that must hold for all instances together are counted in the database where they are used (holder-price.ts, limit.ts).

/** What a caller gets when a limit here is reached: nothing is broken, and the next minute starts over. */
export class TooBusy extends Error {
  constructor(what: string) {
    super(`too many ${what} this minute`);
    this.name = "TooBusy";
  }
}

export const isTooBusy = (e: unknown): boolean => e instanceof Error && e.name === "TooBusy";

/** At most `limit` of something in each minute of the clock. */
export function minuteBudget(limit: number, now: () => number = Date.now) {
  let minute = -1;
  let used = 0;
  const turn = () => {
    const m = Math.floor(now() / 60_000);
    if (m !== minute) [minute, used] = [m, 0];
  };
  return {
    /** Uses one, and says whether it was still within the limit. */
    take() {
      turn();
      if (used >= limit) return false;
      used++;
      return true;
    },
    /** Whether the limit is reached, without using any. */
    spent() {
      turn();
      return used >= limit;
    },
  };
}

/** Every name in the directory and every gateway's name fits this. Anything else is refused without a look. */
const NAME = /^[a-z0-9][a-z0-9-]{0,99}$/;

/**
 * Stops made-up names (/projects/<random>, /x/<random>) from asking the database once each. In ordinary times a name that
 * nothing is known about is looked up as always, so a listing made a second ago is found. Once `free` lookups in a minute
 * found nothing, names are checked against the whole list instead, read at most every `listMs`.
 */
export function nameCheck(list: () => Promise<string[]>, { free = 60, listMs = 30_000, now = Date.now }: { free?: number; listMs?: number; now?: () => number } = {}) {
  const misses = minuteBudget(free, now);
  let kept: { until: number; names: Promise<Set<string>> } | null = null;
  const names = () => {
    if (!kept || kept.until <= now()) kept = { until: now() + listMs, names: list().then((all) => new Set(all)) };
    return kept.names;
  };
  return {
    /** False when nothing has this name, true when it has to be looked up. */
    async mayExist(name: string) {
      if (!NAME.test(name)) return false;
      if (!misses.spent()) return true;
      // A list that can't be read refuses nobody.
      return names().then((all) => all.has(name), () => true);
    },
    /** Call when a lookup found nothing. */
    missed() {
      misses.take();
    },
  };
}

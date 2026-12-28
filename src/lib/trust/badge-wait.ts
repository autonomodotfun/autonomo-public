import { PHASE_PRODUCTION_BUILD } from "next/constants";

// A badge is an extra: no visitor should wait for one. But a page that is made for its first visitor waits for every
// read it uses, also for a cached one that is only due for a refresh (Next.js stores the page, so it wants today's
// value in it). When the chain's public RPC is busy it answers "try again in 10 seconds", several times over, and each
// new page waited through all of them: up to a minute on Dec 25 and 26, 2026.
//
// So a refresh gets a few seconds. After that it counts as failed, and a cached read then serves the last value it has.
// For a minute after that nobody waits at all. The read itself goes on, and what it finds is used by the next refresh.

export const BADGE_WAIT_MS = 3_000;
const REST_MS = 60_000;

/** Puts that limit on a read of the chain. For the function inside a cached read, not for the cached read itself. */
export function shortWait<A extends unknown[], R>(
  read: (...args: A) => Promise<R>,
  { ms = BADGE_WAIT_MS, restMs = REST_MS, now = Date.now, phase = process.env.NEXT_PHASE }: { ms?: number; restMs?: number; now?: () => number; phase?: string } = {},
): (...args: A) => Promise<R> {
  type State = { running: Promise<R> | null; late: { value: R; at: number } | null; restUntil: number };
  const states = new Map<string, State>();

  return async (...args) => {
    // Nobody waits for a page while the site is being built; limitedAtBuild has its own, longer limit.
    if (phase === PHASE_PRODUCTION_BUILD) return read(...args);
    const key = JSON.stringify(args);
    let state = states.get(key);
    if (!state) states.set(key, (state = { running: null, late: null, restUntil: 0 }));
    const s = state;

    // Found after the last page stopped waiting: good for one refresh, while it is new.
    const late = s.late;
    s.late = null;
    if (late && now() - late.at < restMs) return late.value;
    if (now() < s.restUntil) throw new Error("the chain was slow or refused less than a minute ago");

    let gaveUp = false;
    const running = (s.running ??= read(...args).finally(() => (s.running = null)));
    running.then(
      (value) => {
        s.restUntil = 0;
        if (gaveUp) s.late = { value, at: now() };
      },
      () => (s.restUntil = now() + restMs),
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        gaveUp = true;
        s.restUntil = now() + restMs;
        reject(new Error(`no answer from the chain in ${ms / 1000} seconds`));
      }, ms);
    });
    try {
      return await Promise.race([running, limit]);
    } finally {
      clearTimeout(timer);
    }
  };
}

import { NextResponse } from "next/server";

const HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Cache-Control": "public, s-maxage=300, stale-while-revalidate=600",
};

export function json(data: unknown, init?: { status?: number }) {
  return NextResponse.json(data, { status: init?.status ?? 200, headers: HEADERS });
}

export function options() {
  return new NextResponse(null, { status: 204, headers: HEADERS });
}

// What agents and apps get while the site is being updated (e.g. the database is briefly unavailable): a clear 503
// they can retry, instead of a bare 500. Never cached, so the API recovers the moment the site does.
export const UPDATING = {
  error: "temporarily_unavailable",
  message: "Autonomo is being updated right now. Please check back later.",
  retryAfter: 60,
};

export function updating(extraHeaders: Record<string, string> = {}) {
  return NextResponse.json(UPDATING, {
    status: 503,
    headers: { ...HEADERS, ...extraHeaders, "Cache-Control": "no-store", "Retry-After": String(UPDATING.retryAfter) },
  });
}

/** What a free route answers when a limit in src/lib/flood is reached. Never cached: the next minute starts over. */
export function tooBusy(message: string) {
  return NextResponse.json({ error: "too_many_requests", message }, { status: 429, headers: { ...HEADERS, "Cache-Control": "no-store", "Retry-After": "60" } });
}

/** Wraps a route handler so unexpected failures answer with updating() instead of a 500. */
export function withUpdating<A extends unknown[]>(handler: (...args: A) => Promise<Response>) {
  return async (...args: A) => {
    try {
      return await handler(...args);
    } catch (e) {
      console.error(e);
      return updating();
    }
  };
}

/**
 * A GET route that takes no options and is cached whole. Its file also sets `dynamic = "force-static"` and a
 * `revalidate` time, so every caller gets the stored answer, rebuilt in the background, and an address with a made-up
 * query can't get past the cache to run the route again (the stored answer does not depend on the query).
 *
 * Such a route must not export an OPTIONS handler (or any method but GET): Next.js never stores a route that has
 * one. Its preflight is answered by Next.js, with the CORS headers that next.config.ts sets for its address.
 *
 * A read that fails throws: the cache then keeps serving the last good answer, where a 503 would be stored in its
 * place. The one exception is a build on the embedded local database, which a build's parallel workers can't share
 * (see src/lib/prerender.ts): there the build gets a 503, which Next.js does not store, so the route is left to run
 * per request as it did before.
 */
export function cachedRoute(handler: () => Promise<Response>) {
  return async () => {
    if (!process.env.DATABASE_URL && process.env.NEXT_PHASE === "phase-production-build") return updating();
    return handler();
  };
}

// What the test call on "List your API" means for the person listing it: go on, ask for the API's key, or fix something
// first. Pure, so every answer an API can give is tested without one (listing-check.test.ts).

import type { UpstreamTest } from "@/lib/gateway/gateway";

export type AfterTest = {
  next: "ready" | "key" | "fix";
  text: string;
  /** It answered, but with a 4xx other than "refused": fine when the address alone isn't one of the API's paths. */
  unsure?: boolean;
};

/**
 * An answer of any kind lets an API be listed, unless it refused the call (401, 403) or failed on its own side (5xx):
 * a paid call would end the same way, and an agent isn't charged for those, so the API would never earn anything.
 */
export function afterTest(t: UpstreamTest, withKey: boolean): AfterTest {
  if (!t.ok) return { next: "fix", text: t.error };
  if (t.status === 401 || t.status === 403) {
    return {
      next: "key",
      text: withKey
        ? `Your API still answered ${t.status}, so it didn't take this key. Check the header name and the key.`
        : `Your API answered ${t.status}, which means it refused the call.`,
    };
  }
  if (t.status >= 500) return { next: "fix", text: `Your API answered ${t.status}, which is an error on its side. Fix that first, then check again.` };
  if (t.status >= 400) return { next: "ready", text: `Your API answered ${t.status} in ${t.ms} ms`, unsure: true };
  return { next: "ready", text: `Your API answered in ${t.ms} ms` };
}

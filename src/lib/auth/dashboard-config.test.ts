// A visit to the dashboard with no session cookie is answered before any page runs (next.config.ts).
// Run: npx tsx --conditions=react-server --test src/lib/auth/dashboard-config.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";
import nextConfig from "../../../next.config";
import { SESSION_COOKIE } from "@/lib/auth/session";

const noSession = [{ type: "cookie", key: SESSION_COOKIE }];

test("without the session cookie, /dashboard is answered by the stored signed-out page", async () => {
  const rewrites = await nextConfig.rewrites?.();
  assert.ok(rewrites && !Array.isArray(rewrites));
  assert.deepEqual(
    rewrites.beforeFiles?.filter((r) => r.source.startsWith("/dashboard")),
    [{ source: "/dashboard", missing: noSession, destination: "/dashboard-start" }],
  );
});

test("without the session cookie, a page inside the dashboard goes to /dashboard", async () => {
  const redirects = (await nextConfig.redirects?.()) ?? [];
  assert.deepEqual(
    redirects.filter((r) => r.source.startsWith("/dashboard")),
    [{ source: "/dashboard/:path+", missing: noSession, destination: "/dashboard", permanent: false }],
  );
});

test("the stored page is not inside the dashboard, where it would be redirected and could be an API's name", async () => {
  const rewrites = await nextConfig.rewrites?.();
  assert.ok(rewrites && !Array.isArray(rewrites));
  for (const r of rewrites.beforeFiles ?? []) assert.ok(!r.destination.startsWith("/dashboard/"), r.destination);
});

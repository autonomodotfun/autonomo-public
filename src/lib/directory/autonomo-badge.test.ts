// The directory's "Autonomo" badge: a project gets it when it has a listed, active Autonomo gateway with an
// $AUTONOMO price, the same rule as the Autonomo tab. Run on a real Postgres in memory (PGlite) with every migration
// applied, so the SQL is the SQL production runs. No network.
// Run: npx tsx --conditions=react-server --test src/lib/directory/autonomo-badge.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";
import { asc } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { schema } from "@/db";
import { hasAutonomoGateway } from "@/lib/directory/queries";
import { blankPg } from "../../../scripts/test-pg.mjs";

test("only projects with a listed, active gateway priced in $AUTONOMO are tagged Autonomo", async () => {
  const db = drizzle(blankPg(), { schema });
  await migrate(db, { migrationsFolder: "drizzle" });
  const { projects, gateways } = schema;

  // Imported projects first, so the gateways' ids and their projects' ids differ, as they do in production.
  const slugs = ["imported-a", "imported-b", "token-report", "unlisted-api", "usd-only-api", "paused-api"];
  const ids = new Map<string, number>();
  for (const slug of slugs) {
    const [row] = await db.insert(projects).values({ slug, name: slug, category: "service", source: "test" }).returning({ id: projects.id });
    ids.set(slug, row.id);
  }
  const gateway = (slug: string, over: Partial<typeof gateways.$inferInsert> = {}) => ({
    slug,
    owner: "0x0870df267e76ce27f81ea43273e152d0faefaa7a",
    name: slug,
    upstreamUrl: "https://tools.example/v1",
    priceUsd: "0.05",
    autonomoAmount: "151",
    listing: "listed" as const,
    status: "active" as const,
    projectId: ids.get(slug)!,
    ...over,
  });
  await db.insert(gateways).values([
    gateway("token-report"),
    gateway("unlisted-api", { listing: "unlisted" }),
    gateway("usd-only-api", { autonomoAmount: null }),
    gateway("paused-api", { status: "paused" }),
  ]);

  const rows = await db.select({ slug: projects.slug, autonomo: hasAutonomoGateway }).from(projects).orderBy(asc(projects.id));
  assert.deepEqual(
    Object.fromEntries(rows.map((r) => [r.slug, r.autonomo])),
    { "imported-a": false, "imported-b": false, "token-report": true, "unlisted-api": false, "usd-only-api": false, "paused-api": false },
  );
});

import { eq, sql } from "drizzle-orm";
import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";
import { getDb, schema } from "@/db";
import { AdminNav } from "./nav";
import { Toasts } from "./toasts";

export const metadata: Metadata = { title: "Admin", robots: { index: false } };

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return (
    <Toasts>
      <h1 className="sr-only">Admin</h1>
      <AdminNav
        waiting={
          <Suspense fallback={null}>
            <Waiting />
          </Suspense>
        }
      />
      {children}
    </Toasts>
  );
}

/** How many things are waiting for a decision. */
async function Waiting() {
  await connection();
  const db = await getDb();
  const { gateways, submissions, payToRequests } = schema;
  const n = sql<number>`count(*)::int`;
  const [[apis], [subs], [payouts]] = await Promise.all([
    db.select({ n }).from(gateways).where(eq(gateways.listing, "pending")),
    db.select({ n }).from(submissions).where(eq(submissions.status, "pending")),
    db.select({ n }).from(payToRequests).where(eq(payToRequests.status, "pending")),
  ]);
  const total = apis.n + subs.n + payouts.n;
  if (!total) return null;
  return (
    <span className="rounded-full bg-brand px-2 text-sm font-semibold text-on-brand">
      {total}
      <span className="sr-only"> waiting</span>
    </span>
  );
}

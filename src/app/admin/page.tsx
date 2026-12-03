import { redirect } from "next/navigation";
import { connection } from "next/server";
import { Inbox } from "./inbox";
import { waitingItems } from "./items";

// Addresses from when every section was a tab of this page.
const MOVED = new Set(["apis", "router", "desk", "directory", "payouts", "history"]);

export default async function AdminPage({ searchParams }: { searchParams: Promise<{ tab?: string; listing?: string }> }) {
  await connection();
  const { tab, listing } = await searchParams;
  if (tab && MOVED.has(tab)) redirect(`/admin/${tab}${listing ? `?${new URLSearchParams({ listing })}` : ""}`);
  return <Inbox items={await waitingItems()} now={new Date().getTime()} />;
}

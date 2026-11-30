import type { Metadata } from "next";
import { SignedOut } from "../dashboard/signed-out";

export const metadata: Metadata = { title: "Dashboard", robots: { index: false } };

// What /dashboard shows a visitor who isn't signed in, stored whole. A visit to /dashboard with no session cookie is
// answered from here (see the rewrite in next.config.ts), so it runs nothing. Signing in sets the cookie, and the
// next request for /dashboard reaches the real page.
export default function DashboardStartPage() {
  return <SignedOut />;
}

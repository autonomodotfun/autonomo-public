import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { CONNECTION_COOKIE, connectionCookie, freshConnection, noConnectionCookie, openConnection, orbioAccount, orbioConnectEnabled, revokeConnection } from "@/lib/agent/orbio-connect";

// The Playground's Orbio panel: GET says whether Sign in with Orbio is on, whether this visitor is connected, and their
// balance and our app fee as Orbio reports them. DELETE disconnects.

export async function GET() {
  if (!orbioConnectEnabled()) return NextResponse.json({ enabled: false, connected: false });
  const saved = openConnection((await cookies()).get(CONNECTION_COOKIE)?.value);
  if (!saved) return NextResponse.json({ enabled: true, connected: false });
  let { connection, changed } = await freshConnection(saved);
  const account = connection ? await orbioAccount(connection.at) : null;
  // Orbio no longer takes the token, so the connection is over.
  if (account && !account.ok && account.signedOut) {
    connection = null;
    changed = true;
  }
  const res = NextResponse.json({
    enabled: true,
    connected: Boolean(connection),
    balanceUsd: account?.ok ? account.balanceUsd : null,
    feePercent: account?.ok ? account.feePercent : null,
  });
  if (changed) res.cookies.set(connection ? connectionCookie(connection) : noConnectionCookie());
  res.headers.set("cache-control", "no-store");
  return res;
}

export async function DELETE() {
  const saved = openConnection((await cookies()).get(CONNECTION_COOKIE)?.value);
  if (saved && orbioConnectEnabled()) await revokeConnection(saved);
  const res = NextResponse.json({ connected: false });
  res.cookies.set(noConnectionCookie());
  return res;
}

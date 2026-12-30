import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Providers } from "@/app/dashboard/privy";
import { privyAppId } from "@/lib/auth/privy-config";
import { freeCallsOn } from "@/lib/connect/free-chain";
import { connectOn } from "@/lib/connect/http";
import { hasPayeeRule } from "@/lib/mcp/allowance-rules";
import { AppsBrowser, AppsPrivy, type AppsProps } from "../connect";
import { Shell } from "../shell";

// Where someone who connected an app stops it: the same ways to use a wallet as /connect, on a phone too. The Agent keys
// page only knows the wallet inside the browser.

// The same page for everyone (the connections are read in the browser), so it is stored and made again every five minutes.
export const revalidate = 300;
/** While Connect is off the page is a 404, and its title doesn't say otherwise. */
export const generateMetadata = (): Metadata => (connectOn() ? { title: "Connected apps", robots: { index: false, follow: false } } : {});

export default function ConnectedAppsPage() {
  const contract = connectOn();
  if (!contract) notFound();
  const props: AppsProps = { contract, payeeRule: hasPayeeRule(contract), startBlock: process.env.AGENT_ALLOWANCE_START_BLOCK?.trim() || "0", free: freeCallsOn() };
  return (
    <Shell>
      {privyAppId ? (
        <Providers appId={privyAppId}>
          <AppsPrivy {...props} />
        </Providers>
      ) : (
        <AppsBrowser {...props} />
      )}
    </Shell>
  );
}

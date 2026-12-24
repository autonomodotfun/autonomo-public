import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Providers } from "@/app/dashboard/privy";
import { privyAppId } from "@/lib/auth/privy-config";
import { checkRequest, issuer } from "@/lib/connect/connect-rules";
import { connectOn } from "@/lib/connect/http";
import { getOfficialPayees } from "@/lib/directory/queries";
import { hasPayeeRule } from "@/lib/mcp/allowance-rules";
import { Shell } from "./shell";
import { ConnectBrowser, ConnectPrivy, type ConnectProps } from "./connect";

// Where an AI app sends its user to connect Autonomo (OAuth's authorization endpoint; src/lib/connect). The user sees
// which app asks, picks a budget, opens it from their wallet, and goes back to the app. Shown in no search and no frame
// (next.config.ts).

export const dynamic = "force-dynamic";
/** While Connect is off the page is a 404, and its title doesn't say otherwise. */
export const generateMetadata = (): Metadata => (connectOn() ? { title: "Connect Autonomo", robots: { index: false, follow: false }, referrer: "no-referrer" } : {});

export default async function ConnectPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const contract = connectOn();
  if (!contract) notFound();
  const params = await searchParams;
  const check = checkRequest(params, issuer());

  if (!check.ok) {
    return (
      <Shell>
        <h1 className="heading text-2xl">This link can&apos;t be used</h1>
        <p className="mt-3 text-sm leading-relaxed text-muted">{check.message}</p>
        {check.redirect && (
          <a href={check.redirect} className="mt-6 inline-flex h-11 items-center rounded-md border border-line px-5 text-sm text-ink hover:border-faint">
            Back to your app
          </a>
        )}
      </Shell>
    );
  }

  const names = await getOfficialPayees().catch(() => [] as string[]);
  const one = (k: string) => (typeof params[k] === "string" ? (params[k] as string) : undefined);
  const props: ConnectProps = {
    app: check.request.app,
    // Sent back as it came: the server checks it again before it gives a code.
    request: Object.fromEntries(["client_id", "redirect_uri", "response_type", "state", "code_challenge", "code_challenge_method", "resource", "scope"].flatMap((k) => (one(k) === undefined ? [] : [[k, one(k)!]]))),
    challenge: check.request.challenge,
    contract,
    payeeRule: hasPayeeRule(contract),
    startBlock: process.env.AGENT_ALLOWANCE_START_BLOCK?.trim() || "0",
    officialPayees: names.map((n) => n.toLowerCase()),
    cancelUrl: cancelUrl(check.request.redirectUri, check.request.state),
  };
  return (
    <Shell>
      {privyAppId ? (
        <Providers appId={privyAppId}>
          <ConnectPrivy {...props} />
        </Providers>
      ) : (
        <ConnectBrowser {...props} />
      )}
    </Shell>
  );
}

function cancelUrl(redirectUri: string, state: string | null) {
  const u = new URL(redirectUri);
  u.searchParams.set("error", "access_denied");
  if (state !== null) u.searchParams.set("state", state);
  u.searchParams.set("iss", issuer());
  return u.toString();
}

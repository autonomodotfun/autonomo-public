import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Providers } from "@/app/dashboard/privy";
import { privyAppId } from "@/lib/auth/privy-config";
import { checkRequest, fromAnApp, issuer } from "@/lib/connect/connect-rules";
import { freeCallsOn } from "@/lib/connect/free-chain";
import { autonomoBudgetsOn, connectOn } from "@/lib/connect/http";
import { getOfficialPayees } from "@/lib/directory/queries";
import { hasPayeeRule } from "@/lib/mcp/allowance-rules";
import { todaysPrices } from "@/app/mcp/allowance/prices";
import { Shell } from "./shell";
import { StartPage } from "./start";
import { ConnectBrowser, ConnectPrivy, type ConnectProps } from "./connect";

// Where an AI app sends its user to connect Autonomo (OAuth's authorization endpoint; src/lib/connect). The user sees
// which app asks, picks a budget, opens it from their wallet, and goes back to the app. A holder with free calls
// (src/lib/connect/free-calls.ts) needs no budget: one free signature is enough. Shown in no search and no frame
// (next.config.ts). Someone who opens it by themselves gets the start page instead: a button for each app.

export const dynamic = "force-dynamic";

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/** While Connect is off the page is a 404, and its title doesn't say otherwise. */
export async function generateMetadata({ searchParams }: Props): Promise<Metadata> {
  if (!connectOn()) return {};
  if (fromAnApp(await searchParams)) return { title: "Connect Autonomo", robots: { index: false, follow: false }, referrer: "no-referrer" };
  return {
    title: "Use Autonomo in Claude, Cursor, ChatGPT or Grok",
    description: "Add Autonomo to your AI app and ask about tokens, wallets and markets. Answers cost a few cents, paid from a budget you set in your own wallet.",
    alternates: { canonical: "/connect" },
  };
}

export default async function ConnectPage({ searchParams }: Props) {
  const contract = connectOn();
  if (!contract) notFound();
  const params = await searchParams;
  if (!fromAnApp(params)) return <StartPage free={freeCallsOn()} />;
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

  const [names, prices] = await Promise.all([getOfficialPayees().catch(() => [] as string[]), autonomoBudgetsOn() ? todaysPrices() : null]);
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
    prices: prices ?? { usdg: { report: "0.2" }, autonomo: null },
    free: freeCallsOn(),
  };
  return (
    <div data-robot-off className="mx-auto max-w-5xl px-4 pt-10 pb-24 sm:px-6 sm:pt-14">
      {privyAppId ? (
        <Providers appId={privyAppId}>
          <ConnectPrivy {...props} />
        </Providers>
      ) : (
        <ConnectBrowser {...props} />
      )}
    </div>
  );
}

function cancelUrl(redirectUri: string, state: string | null) {
  const u = new URL(redirectUri);
  u.searchParams.set("error", "access_denied");
  if (state !== null) u.searchParams.set("state", state);
  u.searchParams.set("iss", issuer());
  return u.toString();
}

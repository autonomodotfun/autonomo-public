import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHead } from "@/components/page-head";
import { TOKEN } from "@/lib/constants";
import {
  QUOTA_HEADER,
  QUOTA_LEFT_HEADER,
  QUOTA_MAX_AGENTS,
  QUOTA_REASON_HEADER,
  QUOTA_TIERS,
  quotaAgentsEnabled,
  quotaEnabled,
  starterCalls,
} from "@/lib/quota/quota-rules";
import { freeCallsOn } from "@/lib/connect/free-chain";
import { PageLink } from "@/components/page-link";
import { holderMinUsd } from "@/lib/payments/holder-rules";
import { QuotaCheck } from "./quota-check";

export const metadata: Metadata = {
  title: "Holder calls",
  description: `Hold ${TOKEN.symbol}, and your agents get calls to Autonomo's official APIs every day, paid for by the project. Check a wallet and get today's pass.`,
};

const whole = (n: number) => n.toLocaleString("en-US");

// The holder quota (src/lib/quota): what it is, a check for any wallet, and for a connected wallet its day pass and,
// while linking is on, the agent wallets it links. Not found while the quota is off.
export default function QuotaPage() {
  if (!quotaEnabled()) notFound();
  const linking = quotaAgentsEnabled();
  const [starter, inApps] = [starterCalls(), freeCallsOn()];
  const columns = ["sm:grid-cols-2", "sm:grid-cols-3", "sm:grid-cols-2 lg:grid-cols-4"][Number(linking) + Number(starter > 0)];
  const [top, first] = [QUOTA_TIERS[0], QUOTA_TIERS[QUOTA_TIERS.length - 1]];
  const curl = [
    `# Once a day: sign "Autonomo quota · <your wallet, lower case> · <UTC day>" with the wallet, then`,
    `curl -X POST https://autonomo.fun/api/v1/quota/<wallet> -H 'content-type: application/json' -d '{"signature":"0x…"}'`,
    ``,
    `# Each call: the pass from that answer, no payment`,
    `curl -i https://autonomo.fun/x/<api>/<path> -H '${QUOTA_HEADER}: <pass>'`,
  ].join("\n");

  return (
    <div className="mx-auto max-w-6xl px-4 sm:px-6 [&>ol]:max-w-3xl [&>p]:max-w-3xl [&>ul]:max-w-3xl">
      <PageHead label="Holder calls" title="API calls every day, for holders" link={{ href: "#check", label: "Check a wallet" }}>
        Hold {TOKEN.symbol}, and your agents get calls to Autonomo&apos;s official APIs every day, paid for by the project.
      </PageHead>
      <p className="text-muted">
        Your wallet signs one message a day. No top-up, no credit token, nothing to approve on chain. The calls are still
        paid: once a day the project pays each API for them, the same as any paid call, burn included.
      </p>

      <div className={`reveal mt-8 grid gap-px overflow-hidden rounded-lg border border-line bg-line ${columns}`}>
        {starter > 0 && <Stat label={`Hold $${holderMinUsd()} of ${TOKEN.symbol}`} value={`${starter} calls a day`} note="And one Token Report every 7 days" />}
        <Stat label={`Hold ${whole(first.minTokens)} ${TOKEN.symbol}`} value={`${first.calls} calls a day`} note="On average over the previous full UTC day" />
        <Stat label={`Hold ${whole(top.minTokens)} ${TOKEN.symbol}`} value={`${top.calls} calls a day`} note="The same average, five times as much" />
        {linking && <Stat label="Agents" value={`Up to ${QUOTA_MAX_AGENTS} wallets`} note="Linked by the holder; they share its calls" />}
      </div>

      {inApps && (
        <p className="mt-8 text-lg">
          The easy way:{" "}
          <PageLink href="/connect" className="text-ink underline decoration-brand decoration-2 underline-offset-4">
            add Autonomo to Claude, ChatGPT, Grok or Cursor
          </PageLink>
          , connect this wallet and sign once. Your calls are there every day, and you sign again after 180 days.
        </p>
      )}

      <h2 id="check" className="heading mt-12 scroll-mt-6 text-2xl">
        Check a wallet
      </h2>
      <QuotaCheck symbol={TOKEN.symbol} linking={linking} />

      <h2 className="heading mt-12 text-2xl">How it works</h2>
      <ol className="mt-4 list-decimal space-y-2 pl-5 text-muted">
        <li>
          Your calls for a day come from what the wallet held on average over the day before, from midnight to midnight UTC.
          A wallet that buys today has calls from tomorrow.
        </li>
        <li>
          Once a day, the wallet signs <code className="font-mono text-sm">Autonomo quota · &lt;wallet&gt; · &lt;UTC day&gt;</code>.
          Signing is free and sends no transaction. You get back a pass that works until midnight UTC.
        </li>
        <li>
          Each call to an official API carries the pass in the <code className="font-mono text-sm">{QUOTA_HEADER}</code> header,
          with no payment. The answer says how many calls are left in <code className="font-mono text-sm">{QUOTA_LEFT_HEADER}</code>.
        </li>
        <li>
          Most calls count as one. A dearer API counts as one per two full cents of its holder price: a Token Report counts as 5.
          {starter > 0 && <> A wallet with {starter} calls a day gets one of those every 7 days instead, beside its calls.</>}
        </li>
        <li>
          When none are left, the call gets the usual 402 at your holder price, and{" "}
          <code className="font-mono text-sm">{QUOTA_REASON_HEADER}</code> says why. A call the API fails doesn&apos;t count.
        </li>
        <li>Unused calls end at midnight UTC. They can&apos;t be sold or moved.</li>
      </ol>

      <h2 className="heading mt-12 text-2xl">{linking ? "Agents" : "From code"}</h2>
      {linking && (
        <p className="mt-4 text-muted">
          Link up to {QUOTA_MAX_AGENTS} agent wallets from the box above: the holder signs once for each, and unlinking applies
          at once. A linked agent signs its own daily message with its own wallet and gets a pass on the holder&apos;s calls.
          Paid calls beyond those still come from the agent&apos;s wallet.
        </p>
      )}
      <pre className="mt-4 max-w-3xl overflow-x-auto rounded-lg border border-line p-4 font-mono text-xs leading-relaxed text-muted">{curl}</pre>
      <p className="mt-4 text-sm text-muted">
        The holder price itself is explained on the <Link href="/docs/token#holder-price" className="underline hover:text-ink">token docs</Link>.
        Autonomo&apos;s own wallets have no quota.
      </p>
    </div>
  );
}

function Stat({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className="bg-bg p-4">
      <p className="text-xs text-faint">{label}</p>
      <p className="mt-1 font-mono text-lg">{value}</p>
      <p className="mt-1 text-xs text-muted">{note}</p>
    </div>
  );
}

import Link from "next/link";
import type { ReactNode } from "react";
import { TOKEN } from "@/lib/constants";
import { GATEWAY_USAGE } from "@/lib/agent/playground";
import { apiInfo, byJob, exampleOf, JOBS } from "@/lib/directory/api-jobs";
import { callWays, examplePath, plainWords } from "@/lib/directory/api-page";
import { MIN_CALLS, OFFICIAL_OWNER, type TrackRecord } from "@/lib/directory/track-record";
import type { getProject, PaidCall } from "@/lib/directory/queries";
import { offersBase } from "@/lib/gateway/gateway";
import { fmtAutonomo, shortAddr, txUrl } from "@/lib/gateway/gateway-format";
import { AUTONOMO_DISCOUNT_LABEL } from "@/lib/gateway/gateway-rules";
import { burnPercent } from "@/lib/payments/burn";
import { HOLDER_LABEL, holderMinUsd, holderPriceEnabled, partnerPasses } from "@/lib/payments/holder-rules";
import { formatUsd } from "@/lib/payments/networks";
import type { AutonomoApi } from "@/components/api-card";
import { BondedBadge } from "@/components/bonded";
import { CodeTabs } from "@/components/code-tabs";
import { CopyButton } from "@/components/copy-button";
import { JsonView } from "@/components/json-view";
import { Fold, HowItWorks, SectionHead } from "@/components/page-head";
import { Avatar } from "@/components/project-row";
import { Receipt } from "@/components/receipt";
import { Term } from "@/components/term";
import { RecordBadge, TrackRecordFacts } from "@/components/track-record";
import { VerifiedBadge } from "@/components/verified";

// The page of an API that runs on an Autonomo gateway: what it does and costs, its track record as four numbers, a real
// answer, how to call it, and the receipts of its latest paid calls. Every number is read live; a section with nothing
// real to show is left out. Other listings keep the directory's project page.

type Project = NonNullable<Awaited<ReturnType<typeof getProject>>>["project"];

const day = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", timeZone: "UTC" });
const when = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "UTC" });
const speed = (ms: number) => (ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`);
/** "Risk Checker (Robinhood Chain)" is shown as "Risk Checker", as on the homepage. */
const shortName = (name: string) => name.replace(/ \([^)]*\)$/, "");
export const LIGHT_DOT: Record<string, string> = { green: "bg-green-600 dark:bg-green-400", orange: "bg-orange-500 dark:bg-orange-400", red: "bg-red-600 dark:bg-red-400" };

function Icon({ d }: { d: string }) {
  return (
    <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

export function ApiProduct({
  project: p,
  api: g,
  record,
  apis,
  calls,
  verified,
  bonded,
  bond,
}: {
  project: Project;
  api: AutonomoApi;
  record: TrackRecord | undefined;
  /** Every listed Autonomo API, for the ones next to it. */
  apis: AutonomoApi[];
  calls: PaidCall[];
  verified: boolean;
  bonded: boolean;
  /** The bond block, for an API whose paid wallet has one. */
  bond: ReactNode;
}) {
  const official = g.owner.toLowerCase() === OFFICIAL_OWNER;
  const info = apiInfo(g.slug);
  const job = JOBS.find((j) => j.id === info?.job);
  const name = shortName(g.name);
  const site = (process.env.NEXT_PUBLIC_SITE_URL ?? "https://autonomo.fun").replace(/^https?:\/\//, "").replace(/\/$/, "");
  const usage = GATEWAY_USAGE[g.slug] ?? "";
  const address = `https://${site}/x/${g.slug}${examplePath(usage)}`;
  const base = offersBase(g);
  const usd = g.acceptUsdg && g.priceUsd ? formatUsd(g.priceUsd) : null;
  const tokens = g.autonomoAmount ? `${Number(g.autonomoAmount).toLocaleString("en")} ${TOKEN.symbol}` : null;
  const example = exampleOf(g.slug);
  const plain = plainWords(g.slug);
  const burn = burnPercent();
  // A creator's own links; the official APIs' are the site's.
  const links = official
    ? []
    : [
        { label: "Website", url: p.website },
        { label: "Docs", url: p.docs },
        { label: "GitHub", url: p.github },
        { label: "X", url: p.twitter ? `https://x.com/${p.twitter.replace(/^@/, "")}` : null },
      ].filter((l): l is { label: string; url: string } => !!l.url);
  const nextTo = job ? (byJob(apis).find((s) => s.job.id === job.id)?.apis ?? []).filter((a) => a.slug !== g.slug).slice(0, 3) : [];

  return (
    <article className="mx-auto max-w-6xl px-4 sm:px-6">
      <nav aria-label="Breadcrumb" className="pt-10 text-sm text-muted">
        <Link href="/projects" className="hover:text-ink">Explore</Link>
        <span className="mx-2 text-faint">/</span>
        {job ? (
          <Link href={`/#job-${job.id}`} className="hover:text-ink">{job.title}</Link>
        ) : (
          <Link href="/projects?view=autonomo" className="hover:text-ink">Autonomo APIs</Link>
        )}
      </nav>

      <header className="grid gap-10 pt-8 pb-12 sm:pb-16 lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-end lg:gap-16">
        <div className="min-w-0">
          <div className="flex items-center gap-3">
            {info ? (
              <span className="grid size-10 shrink-0 place-items-center rounded-md bg-accent-soft text-accent">
                <Icon d={info.icon} />
              </span>
            ) : (
              <Avatar name={name} src={p.logoUrl} />
            )}
            <p className="font-mono text-xs tracking-wide text-accent uppercase">
              {job ? `${job.title} · ` : ""}
              {official ? "made by Autonomo" : "runs on Autonomo"}
            </p>
          </div>
          <h1 className="heading page-title mt-5 break-words">{name}</h1>
          {(verified || bonded || record?.isNew) && (
            <p className="mt-3 flex flex-wrap items-center gap-2">
              {verified && <VerifiedBadge />}
              {bonded && <BondedBadge />}
              {record && <RecordBadge record={record} />}
            </p>
          )}
          <p className="mt-5 max-w-xl text-lg leading-relaxed text-muted">{info?.line ?? g.description}</p>
          <div className="mt-8 flex flex-wrap items-center gap-3">
            {official && (
              <Link href="/playground" className="btn-brand flex h-12 items-center px-6 text-sm">
                Try it in the Playground
              </Link>
            )}
            <CopyButton
              text={address}
              label={`Copy ${name}'s paid address`}
              caption="Copy its paid address"
              className="h-12 cursor-pointer rounded-md border border-line px-5 text-sm hover:border-faint"
            />
          </div>
          {links.length > 0 && (
            <p className="mt-5 flex flex-wrap gap-x-5 gap-y-2 text-sm">
              {links.map((l) => (
                <a key={l.label} href={l.url} target="_blank" rel="noopener noreferrer nofollow" className="text-muted underline-offset-4 hover:text-ink hover:underline">
                  {l.label} ↗
                </a>
              ))}
            </p>
          )}
        </div>

        <div className="rounded-lg border border-line bg-surface">
          <p className="flex items-baseline gap-2 border-b border-line px-5 pt-5 pb-4">
            <span className="heading text-5xl leading-none">{usd ?? tokens ?? "—"}</span>
            <span className="heading text-xl text-muted">a call</span>
          </p>
          <dl className="divide-y divide-line px-5 text-sm">
            {usd && tokens && (
              <Row label="Or in the token">
                {tokens}, {AUTONOMO_DISCOUNT_LABEL}
              </Row>
            )}
            {official && holderPriceEnabled() && <Row label={`Hold $${holderMinUsd()} of the token`}>{HOLDER_LABEL}</Row>}
            {official &&
              partnerPasses().map((p) => (
                <Row key={p.symbol} label={`Or hold ${p.minTokens.toLocaleString("en-US")} ${p.symbol}`}>
                  {HOLDER_LABEL}
                </Row>
              ))}
            <Row label="Pay with">
              {g.acceptUsdg && (
                <>
                  <Term t="usdg">USDG</Term> or{" "}
                </>
              )}
              <Term t="token">{TOKEN.symbol}</Term>
              {base && (
                <>
                  , or <Term t="usdc">USDC</Term> on <Term t="base">Base</Term>
                </>
              )}
            </Row>
          </dl>
        </div>
      </header>

      {record && (
        <ul aria-label={`Track record, last ${record.windowDays} days`} className="reveal grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-line bg-line lg:grid-cols-4">
          <Tile value={record.outsidePayers.toLocaleString("en")}>
            {record.outsidePayers === 1 ? "wallet" : "wallets"} paid for it in the last {record.windowDays} days. <Term t="payer">Who counts?</Term>
          </Tile>
          {record.successRate === null ? (
            <Tile value="—">
              <Term t="answered">Answered</Term>: shown once verified customers have made {MIN_CALLS} paid calls.
            </Tile>
          ) : (
            <Tile value={`${Math.floor(record.successRate * 1000) / 10}%`}>
              of paid calls <Term t="answered">answered</Term> without an error.
            </Tile>
          )}
          {record.medianMs === null ? (
            <Tile value="—">
              <Term t="typical">Typical answer</Term>: shown once verified customers have made {MIN_CALLS} paid calls.
            </Tile>
          ) : (
            <Tile value={speed(record.medianMs)}>
              <Term t="typical">typical answer</Term>, from {record.settledCalls.toLocaleString("en")} paid calls.
            </Tile>
          )}
          <Tile value={day.format(new Date(record.liveSince))}>
            {new Date(record.liveSince).getUTCFullYear()}, the day it went live. Paid on <Term t="rhc">{TOKEN.chainName}</Term>
            {base && (
              <>
                {" "}
                and <Term t="base">Base</Term>
              </>
            )}
            .
          </Tile>
        </ul>
      )}

      {example && (
        <section className="mt-20 sm:mt-24">
          <SectionHead title="What comes back">
            A real answer, shortened: data your agent can use{plain.length ? ", and the same thing in plain words for you" : ""}.
          </SectionHead>
          <div className={`reveal-each mt-8 grid items-start gap-5 ${plain.length ? "lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]" : ""}`}>
            <div className="min-w-0 overflow-hidden rounded-lg border border-line bg-surface">
              <p className="overflow-x-auto border-b border-line px-5 py-3 font-mono text-[13px] whitespace-nowrap [scrollbar-width:none]">
                <span className="font-medium text-accent">GET</span> /x/{g.slug}
                {examplePath(usage)}
              </p>
              <JsonView text={JSON.stringify(example, null, 2)} className="max-h-100 px-5 py-4" />
            </div>
            {plain.length > 0 && (
              <dl className="divide-y divide-line rounded-lg border border-line">
                {plain.map(([label, value]) => (
                  <div key={label} className="grid gap-1 px-5 py-4 sm:grid-cols-[8.5rem_minmax(0,1fr)] sm:gap-4">
                    <dt className="text-sm text-faint">{label}</dt>
                    <dd className="text-[15px]">
                      {label === "Light" && <span aria-hidden className={`mr-2 inline-block size-2.5 rounded-full align-middle ${LIGHT_DOT[value.toLowerCase()] ?? "bg-faint"}`} />}
                      {value}
                    </dd>
                  </div>
                ))}
              </dl>
            )}
          </div>
        </section>
      )}

      <section className="mt-20 sm:mt-24">
        <SectionHead title="Use it from anywhere" link={{ href: "/docs/agents", label: "Connect your agent" }}>
          Your agent needs a small wallet of its own. No sign-up, no API key.
        </SectionHead>
        <div className="reveal mt-8">
          <CodeTabs label={`Ways to call ${name}`} tabs={callWays({ slug: g.slug, name, usage, site })} />
        </div>
      </section>

      {calls.length > 0 && (
        <section className="mt-20 sm:mt-24">
          <SectionHead title="Latest paid calls">
            Every paid call leaves a <Term t="receipt">receipt</Term> on the chain. Open any of them. What was asked and who paid
            aren&apos;t shown here.
          </SectionHead>
          <div className="reveal -mx-4 mt-8 grid snap-x snap-mandatory auto-cols-[82%] grid-flow-col gap-5 overflow-x-auto px-4 pt-1 pb-5 sm:mx-0 sm:auto-cols-auto sm:grid-flow-row sm:grid-cols-2 sm:overflow-visible sm:px-0 lg:grid-cols-4">
            {calls.map((c) => (
              <Receipt
                key={c.tx}
                className="snap-start"
                kind="Paid call"
                date={`${when.format(new Date(c.at))} UTC`}
                amount={paidAmount(c)}
                note={["Paid on", c.rail === "usdc_base" ? "Base" : TOKEN.chainName]}
                lines={[["Answered in", speed(c.latencyMs)], ...(c.private ? [["Paid", "privately, via Gloam"] as [string, string]] : [])]}
                foot={{ id: shortAddr(c.tx), href: txUrl(c.rail, c.tx), label: "Open on chain" }}
              />
            ))}
          </div>
        </section>
      )}

      {bond}

      <section className="mt-20 grid gap-4 sm:mt-24">
        <HowItWorks title="How paying for it works">
          <p>
            <b className="text-ink">1. Your agent calls the address.</b> The answer is a <Term t="402">402</Term>: &ldquo;payment
            required&rdquo;, with the price.
          </p>
          <p>
            <b className="text-ink">2. It pays from its own wallet,</b> in {g.acceptUsdg ? "USDG or " : ""}
            {TOKEN.symbol} on {TOKEN.chainName}
            {base ? ", or USDC on Base" : ""}. This is <Term t="x402">x402</Term>.
          </p>
          <p>
            <b className="text-ink">3. It asks again and gets the answer.</b> If the API fails, the payment isn&apos;t taken.
          </p>
          {burn !== undefined && (
            <p>
              <b className="text-ink">Where the money goes:</b> {100 - burn}% to {official ? "Autonomo, which runs this API" : "the API's creator"}, and{" "}
              {burn}% is <Term t="burn">burned</Term>.
            </p>
          )}
        </HowItWorks>
        {record && (
          <Fold title="Every number, and how it's counted">
            <div className="px-5 py-5">
              <TrackRecordFacts record={record} />
            </div>
          </Fold>
        )}
      </section>

      {nextTo.length > 0 && job && (
        <section className="mt-20 sm:mt-24">
          <SectionHead title={<>More in &ldquo;{job.title}&rdquo;</>} />
          <ul className="reveal-each mt-8 grid gap-4 sm:grid-cols-3">
            {nextTo.map((a) => (
              <li key={a.slug} className="min-w-0">
                <Link href={`/projects/${a.projectSlug}`} className="flex h-full flex-col rounded-lg border border-line bg-surface p-5 hover:border-faint">
                  <b className="font-semibold">{shortName(a.name)}</b>
                  <span className="mt-1.5 text-sm leading-snug text-muted">{apiInfo(a.slug)?.line ?? a.description}</span>
                  <span className="mt-auto pt-4 font-mono text-sm">{a.acceptUsdg && a.priceUsd ? `${formatUsd(a.priceUsd)} a call` : `${Number(a.autonomoAmount).toLocaleString("en")} ${TOKEN.symbol} a call`}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      <p className="mt-16 text-sm text-faint">
        {official ? (
          <>
            How every official API is doing: <Link href="/proof" className="underline hover:text-ink">the proof</Link>.
          </>
        ) : (
          <>
            Is this your API?{" "}
            <Link href={`/submit?claim=${p.slug}`} rel="nofollow" className="underline hover:text-ink">
              Suggest an edit
            </Link>
            .
          </>
        )}
      </p>
    </article>
  );
}

/** Dollar coins as $0.10, the token as its amount. */
function paidAmount(c: PaidCall) {
  if (c.rail === "autonomo") return fmtAutonomo(c.amount);
  const dollars = formatUsd(Number(c.amount ?? 0) / 1e6);
  return `${dollars} ${c.rail === "usdc_base" ? "USDC" : "USDG"}`;
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-3">
      <dt className="shrink-0 text-muted">{label}</dt>
      <dd className="text-right font-medium">{children}</dd>
    </div>
  );
}

function Tile({ value, children }: { value: string; children: ReactNode }) {
  return (
    <li className="bg-bg px-4 py-5 sm:px-5 sm:py-6">
      <span className="heading block text-3xl leading-none sm:text-4xl">{value}</span>
      <span className="mt-3 block text-sm leading-snug text-muted sm:text-[15px]">{children}</span>
    </li>
  );
}

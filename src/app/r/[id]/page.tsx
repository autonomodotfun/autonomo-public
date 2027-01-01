import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { CopyButton } from "@/components/copy-button";
import { PageLink } from "@/components/page-link";
import { cardTitleOf, isOld, postText, SHARE_VERDICT, shareDate, shareTime, short, titleOf } from "@/lib/agent/report-share";
import type { Verdict } from "@/lib/agent/research";
import { sharedReport } from "./shared";

// A report someone shared from the Playground: the short version, for anyone with the link. What it may say is decided
// in src/lib/agent/report-share.ts. Read on every visit, so a page taken down is gone at once and an old one says so.

type Props = { params: Promise<{ id: string }> };

export const dynamic = "force-dynamic";

// Search engines are asked not to list these pages: a result about a token is only worth something near its date.
const robots = { index: false, follow: true };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  const r = await sharedReport(id);
  if (!r) return { title: "Report not found", robots };
  const title = `${cardTitleOf(r)}: ${SHARE_VERDICT[r.verdict].label}`;
  const description = `Token ${short(r.token)}, ${r.score === null ? "checked" : `risk score ${r.score}`} on ${shareDate(r.at)}, read from public on-chain data. ${r.score === null ? "Not financial advice." : "A low score doesn't make a token safe."}`;
  const images = [{ url: `/r/${id}/card.png`, width: 1200, height: 630, alt: `${title}. ${r.score === null ? "" : `Risk score ${r.score}, `}${shareDate(r.at)}.` }];
  return {
    title,
    description,
    robots,
    openGraph: { title, description, url: `/r/${id}`, siteName: "Autonomo", type: "article", images },
    twitter: { card: "summary_large_image", site: "@useautonomo", title, description, images },
  };
}

const TONE: Record<Verdict, string> = { okay: "border-line text-ink", careful: "border-accent text-accent", high: "border-warn text-warn" };
const DOT = { high: "bg-warn", medium: "bg-accent", info: "bg-faint" };
const CHAIN = { robinhood: "Robinhood", base: "Base" };

export default async function SharedReport({ params }: Props) {
  const { id } = await params;
  const r = await sharedReport(id);
  if (!r) notFound();
  const v = SHARE_VERDICT[r.verdict];
  const old = isOld(r, Date.now());
  const full = `/playground?mode=research&token=${r.token}`;
  const url = new URL(`/r/${id}`, process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000").href;
  const figures = [
    ...(r.score === null ? [] : [["Risk score", String(r.score)]]),
    ...(r.holders === null ? [] : [["Holders", r.holders.toLocaleString("en-US")]]),
    ...(r.top10Percent === null ? [] : [["Top 10 hold", `${r.top10Percent.toFixed(1)}%`]]),
  ];

  return (
    <div className="mx-auto max-w-2xl px-4 pt-10 pb-20 sm:px-6 sm:pt-16">
      <p className="font-mono text-sm text-accent uppercase">Token check</p>
      <h1 className="heading page-title mt-3 [overflow-wrap:anywhere]">{titleOf(r)}</h1>
      <p className="mt-3 text-base text-muted [overflow-wrap:anywhere]">
        {r.name && <>{r.name} · </>}
        {r.chain && <>{CHAIN[r.chain]} · </>}
        <span className="font-mono text-sm break-all">{r.token}</span>
      </p>

      {old && (
        <p className="mt-6 rounded-md border border-accent px-4 py-3 text-base text-accent">
          This report is from {shareDate(r.at)}. A token can change completely in a day: run a new one before you rely on it.
        </p>
      )}

      <article className="mt-6 rounded-lg border border-line bg-surface">
        <header className={`rounded-t-lg border-b-2 p-5 sm:p-6 ${TONE[r.verdict]}`}>
          <p className="heading text-3xl leading-tight">{v.label}</p>
          <p className="mt-2 text-base text-muted">
            Checked on <time dateTime={new Date(r.at).toISOString()}>{shareTime(r.at)}</time>
          </p>
        </header>
        <div className="p-5 sm:p-6">
          <p className="text-lg">{v.line}</p>
          {r.flags.length > 0 && (
            <ul className="mt-4 space-y-2">
              {r.flags.map((f) => (
                <li key={f.text} className="flex gap-2.5 text-base">
                  <span aria-hidden className={`mt-2 size-2 shrink-0 rounded-full ${DOT[f.severity]}`} />
                  <span className="min-w-0 [overflow-wrap:anywhere]">{f.text}</span>
                </li>
              ))}
            </ul>
          )}
          {r.moreFlags > 0 && (
            <p className="mt-3 text-base text-muted">
              {r.flags.length > 0 ? `${r.moreFlags} more in the full report.` : r.moreFlags === 1 ? "It's in the full report." : `${r.moreFlags} of them, all in the full report.`}
            </p>
          )}
          <dl className="mt-6 grid grid-cols-3 gap-4 border-t border-line pt-5">
            {figures.map(([label, value]) => (
              <div key={label}>
                <dt className="text-base text-muted">{label}</dt>
                <dd className="mt-0.5 font-mono">{value}</dd>
              </div>
            ))}
          </dl>
        </div>
        <footer className="border-t border-line p-5 text-base text-muted sm:px-6">
          Made automatically from public on-chain data at that time.{" "}
          {r.score === null ? "A token can change completely in a day." : "The score only counts warning signs: a low one doesn't make a token safe."} Not financial advice.
        </footer>
      </article>

      <div className="mt-6 flex flex-wrap gap-3">
        <PageLink href={full} className="btn-brand flex min-h-12 w-full items-center justify-center px-6 text-base sm:w-auto">
          {old ? "Run a new report" : "Get the full report"}
        </PageLink>
        <a
          href={`https://x.com/intent/post?text=${encodeURIComponent(postText(r))}&url=${encodeURIComponent(url)}`}
          target="_blank"
          rel="noreferrer"
          className="flex min-h-12 flex-1 items-center justify-center rounded-md border border-line px-5 text-base hover:border-accent hover:text-accent sm:flex-none"
        >
          Post on X
        </a>
        <CopyButton
          text={url}
          label="Copy the link"
          caption="Copy link"
          className="min-h-12 flex-1 rounded-md border border-line px-5 text-base hover:border-accent hover:text-accent sm:flex-none"
        />
      </div>
      <p className="mt-4 text-base text-muted">The full report adds what the creator did, who really holds it, the launch and the main wallets.</p>
    </div>
  );
}

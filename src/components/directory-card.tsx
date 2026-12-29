import type { ReactNode } from "react";
import { ApiLogo } from "@/components/api-logo";
import type { AutonomoApi } from "@/components/api-card";
import { PageLink } from "@/components/page-link";
import { compact } from "@/components/project-row";
import { TOKEN } from "@/lib/constants";
import { apiInfo } from "@/lib/directory/api-jobs";
import { CATEGORY_INFO } from "@/lib/directory/categories";
import { chainLine, plainText } from "@/lib/directory/card-text";
import type { ProjectListItem } from "@/lib/directory/queries";
import { offersBase } from "@/lib/gateway/gateway";
import { formatUsd } from "@/lib/payments/networks";

// One look for everything the directory lists: a paid API, one of Autonomo's own, or a project of the ecosystem. The
// logo and the name, where it is, what it does in two lines, and at the foot what a call costs and who paid.

function Card({ href, logo, name, where, marks = [], text, left, right }: {
  href: string;
  logo: ReactNode;
  name: string;
  where: string;
  /** Verified and Bonded, when they hold. */
  marks?: string[];
  text: string;
  left?: ReactNode;
  right?: ReactNode;
}) {
  return (
    <li className="min-w-0">
      <PageLink wait href={href} className="flex h-full flex-col rounded-[10px] border border-line bg-surface p-[18px] hover:border-faint">
        <span className="flex min-w-0 items-center gap-[13px]">
          {logo}
          <span className="min-w-0 flex-1">
            <b className="block truncate text-[17px] leading-snug font-semibold tracking-[-0.01em]">{name}</b>
            <span className="block truncate text-[15px] leading-snug text-muted">{where}</span>
          </span>
        </span>
        <span className="mt-3 mb-4 last:mb-0 line-clamp-2 leading-normal break-words text-ink/85">{text}</span>
        {marks.length > 0 && <span className="-mt-1.5 mb-3 text-[15px] text-accent">{marks.join(" · ")}</span>}
        {(left || right) && (
          <span className="mt-auto flex flex-wrap items-baseline justify-between gap-x-3 text-[15px] whitespace-nowrap text-muted">
            <span>{left}</span>
            <span>{right}</span>
          </span>
        )}
      </PageLink>
    </li>
  );
}

const Price = ({ children }: { children: ReactNode }) => <span className="font-mono text-base font-medium text-ink">{children}</span>;

const marksOf = (verified: boolean, bonded: boolean) => [verified && "✓ Verified", bonded && "Bonded"].filter((m) => typeof m === "string");

/** A paid service. It shows the address most wallets pay for, and its cheapest one when the list is about price. */
export function ServiceCard({ p, network, cheapest = false, gateway, verified, bonded }: {
  p: ProjectListItem;
  /** The chain the list is filtered on, named first. */
  network?: string;
  cheapest?: boolean;
  /** Its gateway's slug, when it is one of Autonomo's own APIs. */
  gateway?: string;
  verified: boolean;
  bonded: boolean;
}) {
  const price = cheapest ? p.minPriceUsd : (p.lead?.priceUsd ?? p.minPriceUsd);
  const wallets = p.lead?.payers ?? p.payers30d;
  const lead = plainText(p.lead?.text);
  return (
    <Card
      href={`/projects/${p.slug}`}
      logo={<ApiLogo name={p.name} host={p.host} src={p.logoUrl} autonomo={gateway} />}
      name={p.name}
      where={[p.autonomo && "Autonomo", chainLine(p.networks, network)].filter(Boolean).join(" · ")}
      marks={marksOf(verified, bonded)}
      text={(gateway && apiInfo(gateway)?.line) || (lead.length >= 15 && lead) || plainText(p.description) || lead}
      left={
        price ? (
          <>
            {cheapest && "from "}
            <Price>{formatUsd(price)}</Price> a call
          </>
        ) : (
          "Price not listed"
        )
      }
      right={p.testsOnly ? "Only tests or fees" : wallets ? `${compact(wallets)} ${wallets === 1 ? "wallet" : "wallets"} paid` : null}
    />
  );
}

/** One of Autonomo's own APIs, on the Autonomo tab. */
export function AutonomoCard({ g, verified, bonded }: { g: AutonomoApi; verified: boolean; bonded: boolean }) {
  const tokens = g.autonomoAmount ? `${Number(g.autonomoAmount).toLocaleString("en")} ${TOKEN.symbol}` : null;
  return (
    <Card
      href={`/projects/${g.projectSlug}`}
      logo={<ApiLogo name={g.name} src={g.logoUrl} autonomo={g.slug} />}
      name={g.name}
      where={offersBase(g) ? `${TOKEN.chainName} and Base` : TOKEN.chainName}
      marks={marksOf(verified, bonded)}
      text={apiInfo(g.slug)?.line ?? plainText(g.description)}
      left={
        g.acceptUsdg ? (
          <>
            <Price>{formatUsd(g.priceUsd)}</Price> a call
          </>
        ) : (
          tokens && <Price>{tokens}</Price>
        )
      }
      right={g.acceptUsdg && tokens ? `or ${tokens}` : null}
    />
  );
}

/** A project of the ecosystem: a facilitator, an SDK, a tool. */
export function ProjectCard({ p, verified, bonded }: { p: ProjectListItem; verified: boolean; bonded: boolean }) {
  return (
    <Card
      href={`/projects/${p.slug}`}
      logo={<ApiLogo name={p.name} host={p.host} src={p.logoUrl} />}
      name={p.name}
      where={CATEGORY_INFO[p.category].label}
      marks={marksOf(verified, bonded)}
      text={plainText(p.description)}
      left={chainLine(p.networks)}
    />
  );
}

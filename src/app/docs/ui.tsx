import Link from "next/link";
import { Children } from "react";
import { CopyButton } from "@/components/copy-button";
import { GroupLabel } from "./docs-nav";
import { NAV } from "./nav";

// Building blocks shared by the docs pages.

/**
 * A docs page. Above the title sits `eyebrow`, or the menu group the page belongs to ("Build an agent").
 *
 * `wide` is for a guide with code beside its steps (see split.tsx). From xl up the page then takes the whole width:
 * the side menu and "On this page" become two fold-outs above the guide (`.docs-shell` in globals.css). Its text
 * keeps the usual reading width, and only a `<Section wide>` uses the extra room.
 */
export function Page({ eyebrow, title, wide = false, children }: { eyebrow?: string; title: string; wide?: boolean; children: React.ReactNode }) {
  return (
    <article data-full={wide || undefined} className={`min-w-0 ${wide ? "" : "max-w-3xl"}`}>
      <p className="font-mono text-xs tracking-wide text-accent uppercase">{eyebrow ?? <GroupLabel groups={NAV} fallback="Guide" />}</p>
      <h1 className="heading mt-2 text-4xl sm:text-5xl">{title}</h1>
      <div className={`docs-body mt-6 space-y-4 ${wide ? "[&>*]:max-w-3xl" : ""}`}>{children}</div>
    </article>
  );
}

const slug = (title: string) => title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/**
 * A section of a guide. Each has an id (its own, or one made from the title), so "On this page" can link to it.
 * On a wide page, `wide` lets a `<Split>` inside it use the full width; the section's text stays at reading width.
 */
export function Section({ id, title, wide = false, children }: { id?: string; title: string; wide?: boolean; children: React.ReactNode }) {
  return (
    <section id={id ?? slug(title)} className={`scroll-mt-6 space-y-4 pt-10 ${wide ? "max-w-none! [&>*:not([data-split])]:max-w-3xl" : ""}`}>
      <h2 className="heading text-2xl">{title}</h2>
      {children}
    </section>
  );
}

export function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <div className="space-y-2 pt-1">
      <h3 className="flex items-baseline gap-2 font-medium">
        <span className="font-mono text-xs text-accent">{String(n).padStart(2, "0")}</span>
        {title}
      </h3>
      {children}
    </div>
  );
}

/** A joined grid of cards. Empty cells fill the last row, so the grid stays whole with any number of cards. */
export function Cards({ children, cols = 3 }: { children: React.ReactNode; cols?: 2 | 3 }) {
  const fill = (cols - (Children.count(children) % cols)) % cols;
  return (
    <div className={`grid gap-px overflow-hidden rounded-lg border border-line bg-line ${cols === 3 ? "sm:grid-cols-3" : "sm:grid-cols-2"}`}>
      {children}
      {Array.from({ length: fill }, (_, i) => (
        <div key={`fill-${i}`} aria-hidden className="hidden bg-bg sm:block" />
      ))}
    </div>
  );
}

/** A card; a link when `href` is set. */
export function Card({ title, body, href }: { title: string; body: string; href?: string }) {
  const inner = (
    <>
      <span className="font-medium text-ink">
        {title}
        {href ? " →" : ""}
      </span>
      <span className="mt-1 block text-sm text-muted">{body}</span>
    </>
  );
  if (!href) return <div className="bg-bg p-4">{inner}</div>;
  return (
    <Link href={href} className="bg-bg p-4 no-underline hover:bg-surface">
      {inner}
    </Link>
  );
}

export function Code({ code, lang }: { code: string; lang: string }) {
  return (
    <div className="relative rounded-lg border border-line bg-surface">
      <div className="flex items-center justify-between border-b border-line px-3 py-1.5">
        <span className="font-mono text-xs text-faint">{lang}</span>
        <CopyButton text={code} label="Copy code" className="font-mono text-xs text-muted uppercase hover:text-ink" />
      </div>
      <pre className="overflow-x-auto p-4 font-mono text-[13px] leading-relaxed">
        <code>{code}</code>
      </pre>
    </div>
  );
}

export function Table({ rows, mono = false }: { rows: [React.ReactNode, React.ReactNode][]; mono?: boolean }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-line">
      <table className="w-full text-sm">
        <tbody className="divide-y divide-line">
          {rows.map(([a, b], i) => (
            <tr key={i}>
              <td className={`py-2.5 pr-4 pl-4 align-top ${mono ? "font-mono text-xs whitespace-nowrap" : ""}`}>{a}</td>
              <td className="py-2.5 pr-4 align-top text-muted">{b}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Faq({ items }: { items: [string, React.ReactNode][] }) {
  return (
    <dl className="divide-y divide-line border-y border-line">
      {items.map(([q, a]) => (
        <div key={q} className="py-4">
          <dt className="font-medium">{q}</dt>
          <dd className="mt-1 text-muted">{a}</dd>
        </div>
      ))}
    </dl>
  );
}

/** A screenshot with a caption. `width`/`height` are the image's size in CSS pixels (half its pixel size). */
export function Shot({ src, alt, caption, width, height, narrow = false }: { src: string; alt: string; caption: string; width: number; height: number; narrow?: boolean }) {
  return (
    <figure className={`space-y-2 ${narrow ? "max-w-sm" : ""}`}>
      <img
        src={src}
        alt={alt}
        width={width}
        height={height}
        loading="lazy"
        decoding="async"
        className="h-auto w-full rounded-lg border border-line"
      />
      <figcaption className="text-xs text-muted">{caption}</figcaption>
    </figure>
  );
}

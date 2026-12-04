"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { SIDES, sideOf, type NavGroup, type Side } from "./nav";

// What sits around every docs page: the side menu with its Agents / Creators / Reference switch, the "On this page"
// list, the group label above a guide's title and the previous / next links. Also redirects for links to sections
// that moved off the docs home.

// Old /docs#section links, from before the docs were split into pages.
const MOVED: Record<string, string> = {
  launch: "/docs/launch",
  "official-apis": "/docs/official-apis",
  "official-wallets": "/docs/official-apis#official-wallets",
  "first-outside-payer": "/docs/official-apis#first-outside-payer",
  mcp: "/docs/agents#mcp",
  agents: "/docs/agents#code",
  telegram: "/docs/agents#telegram",
  api: "/api-docs",
  token: "/docs/token",
  burn: "/docs/token#burn",
  data: "/docs/directory#data",
  directory: "/docs/directory",
  "how-x402-works": "/docs/x402",
  faq: "/docs/faq",
  roadmap: "/roadmap",
};

/** A menu entry that is a page of its own, not a section of another page. */
const isPage = (href: string) => !href.includes("#");

export function DocsNav({ groups }: { groups: NavGroup[] }) {
  const pathname = usePathname();
  const router = useRouter();
  // The menu shows one side at a time. It follows the page being read: a guide for agents opens the agents' side.
  // A click on the switch shows another side, and lasts until the reader opens a page, where it follows again.
  const [picked, setPicked] = useState<{ side: Side; on: string } | null>(null);
  const side = picked?.on === pathname ? picked.side : (sideOf(pathname, groups) ?? "agents");

  useEffect(() => {
    if (pathname !== "/docs") return;
    const to = MOVED[window.location.hash.slice(1)];
    if (to) router.replace(to);
  }, [pathname, router]);

  const home = pathname === "/docs";
  const shown = groups.filter((g) => g.side === side);
  // The menu is drawn as a file tree, in the site's monospace: the three sides are path segments, each group is a
  // folder, and its guides hang off a line (`.docs-tree` in globals.css). Rows are tight, so a whole side fits a laptop
  // screen without the menu scrolling on its own.
  const list = (
    <div className="docs-menu-list space-y-2.5 font-mono text-[13px]">
      <div className="space-y-2">
        <Link
          href="/docs"
          aria-current={home ? "page" : undefined}
          className={`flex items-center gap-1.5 leading-5 ${home ? "font-medium text-ink" : "text-muted hover:text-ink"}`}
        >
          Docs home
          {home && <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-accent" />}
        </Link>
        <Link
          href="/docs/search"
          aria-current={pathname === "/docs/search" ? "page" : undefined}
          className={`flex items-center gap-1.5 leading-5 ${pathname === "/docs/search" ? "font-medium text-ink" : "text-muted hover:text-ink"}`}
        >
          Search or ask
          {pathname === "/docs/search" && <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-accent" />}
        </Link>
        <div role="group" aria-label="Show the guides for" className="flex flex-wrap gap-x-2.5 gap-y-1 border-b border-line pb-2 text-xs">
          {SIDES.map((s) => (
            <button
              key={s.id}
              type="button"
              aria-pressed={s.id === side}
              aria-label={s.label}
              onClick={() => setPicked({ side: s.id, on: pathname })}
              className={s.id === side ? "font-medium text-accent" : "text-muted hover:text-ink"}
            >
              {s.id}/
            </button>
          ))}
        </div>
      </div>
      {shown.map((g) => (
        <div key={g.title}>
          <h2 className="text-xs leading-5 font-normal text-ink lowercase">{g.title}</h2>
          <ul className="docs-tree">
            {g.items.map((item) => {
              const active = item.href === pathname;
              return (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    aria-current={active ? "page" : undefined}
                    className={`flex items-center gap-1.5 leading-5 ${active ? "font-medium text-ink" : "text-muted hover:text-ink"}`}
                  >
                    <span className="truncate">{item.label}</span>
                    {active && <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-accent" />}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </div>
  );

  return (
    <aside className="docs-menu text-sm lg:sticky lg:top-24 lg:max-h-[calc(100vh-7.5rem)] lg:self-start lg:overflow-y-auto lg:[scrollbar-color:var(--color-line)_transparent] lg:[scrollbar-width:thin]">
      <details className="rounded-lg border border-line px-4 py-3 lg:hidden">
        <summary className="cursor-pointer font-medium">Docs menu</summary>
        <div className="mt-4">{list}</div>
      </details>
      <nav aria-label="Docs" className="hidden lg:block">
        {list}
      </nav>
    </aside>
  );
}

/** The group a guide belongs to, shown above its title: "Build an agent", "Ways to pay". */
export function GroupLabel({ groups, fallback }: { groups: NavGroup[]; fallback: string }) {
  const pathname = usePathname();
  return <>{groups.find((g) => g.items.some((i) => i.href === pathname))?.title ?? fallback}</>;
}

type Heading = { id: string; text: string };

/** The page's sections, read from the page itself, and the one being read now. */
function useSections(pathname: string) {
  const [sections, setSections] = useState<Heading[]>([]);
  const [current, setCurrent] = useState<string | null>(null);

  useEffect(() => {
    const read = () => {
      const found = [...document.querySelectorAll<HTMLElement>("article section[id] > h2")].map((h) => ({
        id: h.parentElement?.id ?? "",
        text: h.textContent ?? "",
      }));
      setSections((old) => (old.map((s) => s.id).join() === found.map((s) => s.id).join() ? old : found));
    };
    read();
    // A page that loads data arrives after its skeleton.
    const root = document.getElementById("docs-content");
    const watch = new MutationObserver(read);
    if (root) watch.observe(root, { childList: true, subtree: true });
    return () => watch.disconnect();
  }, [pathname]);

  useEffect(() => {
    if (!sections.length) return;
    let frame = 0;
    const mark = () => {
      frame = 0;
      let now: string | null = null;
      for (const s of sections) {
        const el = document.getElementById(s.id);
        if (el && el.getBoundingClientRect().top <= 140) now = s.id;
      }
      setCurrent(now);
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(mark);
    };
    mark();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [sections]);

  return { sections, current };
}

/**
 * "On this page": a guide's sections. Beside the guide on wide screens (`side`), and a fold-out above it on narrower
 * ones (`top`). Short pages and the docs home don't get one.
 */
export function DocsToc({ variant }: { variant: "side" | "top" }) {
  const pathname = usePathname();
  const { sections, current } = useSections(pathname);
  if (pathname === "/docs" || sections.length < 3) return null;

  const links = (
    <ul className="space-y-1.5">
      {sections.map((s) => (
        <li key={s.id}>
          <a
            href={`#${s.id}`}
            aria-current={s.id === current ? "location" : undefined}
            className={`block no-underline ${s.id === current ? "font-medium text-ink" : "text-muted hover:text-ink"}`}
          >
            {s.text}
          </a>
        </li>
      ))}
    </ul>
  );

  if (variant === "top") {
    return (
      // A wide guide (one with code beside its steps) has no room for the side list, so it keeps this fold-out
      // on every screen: see `.docs-shell` in globals.css.
      <details className="docs-toc-top mb-8 rounded-lg border border-line px-4 py-3 text-sm xl:hidden">
        <summary className="cursor-pointer font-medium">On this page</summary>
        <div className="mt-3">{links}</div>
      </details>
    );
  }
  return (
    <aside className="docs-toc-side hidden w-44 text-sm xl:sticky xl:top-24 xl:block xl:max-h-[calc(100vh-7.5rem)] xl:self-start xl:overflow-y-auto">
      <h2 className="mb-2 text-xs font-medium tracking-wide text-faint uppercase">On this page</h2>
      <nav aria-label="On this page">{links}</nav>
    </aside>
  );
}

/** Previous and next guide, in the menu's order, among the guides on the same side as this one. */
export function DocsPager({ groups }: { groups: NavGroup[] }) {
  const pathname = usePathname();
  const side = sideOf(pathname, groups);
  const pages = groups
    .filter((g) => g.side === side)
    .flatMap((g) => g.items.filter((i) => isPage(i.href)).map((i) => ({ ...i, group: g.title })));
  const at = pages.findIndex((p) => p.href === pathname);
  if (at < 0) return null;
  const prev = pages[at - 1];
  const next = pages[at + 1];
  const card = "rounded-lg border border-line p-4 no-underline hover:bg-surface";

  return (
    <nav aria-label="More guides" className="mt-14 grid max-w-3xl gap-3 sm:grid-cols-2">
      {prev ? (
        <Link href={prev.href} className={card}>
          <span className="block font-mono text-xs tracking-wide text-faint uppercase">← Previous</span>
          <span className="mt-1 block font-medium text-ink">{`${prev.group}: ${prev.label}`}</span>
        </Link>
      ) : (
        <span className="hidden sm:block" />
      )}
      {next && (
        <Link href={next.href} className={`${card} sm:text-right`}>
          <span className="block font-mono text-xs tracking-wide text-faint uppercase">Next →</span>
          <span className="mt-1 block font-medium text-ink">{`${next.group}: ${next.label}`}</span>
        </Link>
      )}
    </nav>
  );
}

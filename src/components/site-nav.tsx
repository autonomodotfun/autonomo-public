"use client";

import { usePathname } from "next/navigation";
import { PageLink } from "@/components/page-link";

// The header's links: a few plain links to the most important pages, with the one for the page the visitor is on
// underlined. Nothing opens or expands. Which links there are is decided in layout.tsx; the footer lists every page.

export type NavItem = { href: string; label: string };

/** The href of the link that matches this page, if any: the longest one, so /docs/launch would beat /docs. */
export function activeNav(pathname: string, items: NavItem[]): string | null {
  const here = items.filter((n) => pathname === n.href || pathname.startsWith(`${n.href}/`));
  return here.sort((a, b) => b.href.length - a.href.length)[0]?.href ?? null;
}

export function SiteNav({ links, className = "", itemClassName = "" }: { links: NavItem[]; className?: string; itemClassName?: string }) {
  const active = activeNav(usePathname(), links);
  return (
    <nav aria-label="Main" className={className}>
      {links.map((n) => (
        <PageLink
          key={n.href}
          href={n.href}
          aria-current={n.href === active ? "page" : undefined}
          className={`nav-link flex items-center rounded-md font-medium whitespace-nowrap text-muted hover:text-ink aria-[current=page]:text-ink ${itemClassName}`}
        >
          {n.label}
        </PageLink>
      ))}
    </nav>
  );
}

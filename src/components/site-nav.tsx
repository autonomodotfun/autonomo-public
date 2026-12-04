"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Logo } from "@/components/logo";
import { GITHUB, SOCIALS } from "@/components/socials";
import { TokenChip } from "@/components/token-chip";

// The header menu. On wider screens: a few menus, each a button that opens its links, and one plain link. On phones: a
// button that opens every link as a full-screen list. The menu for the page the visitor is on is highlighted. Which
// links there are is decided in layout.tsx, as some pages can be switched off.

/** A link in a menu. `about` is the line of help under it; `plain` links (an anchor on the homepage) load as the
 * browser loads them, so the anchor is followed even from the homepage itself. */
export type NavItem = { href: string; label: string; about?: string; plain?: boolean };

/** One menu. `side` is a second column of links with a heading; `token` shows the contract address on top. */
export type NavGroup = { label: string; items: NavItem[]; side?: { title: string; items: NavItem[] }; token?: boolean };

const external = (href: string) => /^https?:/.test(href);

/** The href of the menu item that matches this page, if any: the longest one, so /docs/launch beats /docs. */
export function activeNav(pathname: string, items: NavItem[]): string | null {
  const here = items.filter((n) => pathname === n.href || pathname.startsWith(`${n.href}/`));
  return here.sort((a, b) => b.href.length - a.href.length)[0]?.href ?? null;
}

function Chevron({ className = "" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

type ItemProps = { item: NavItem; active?: string | null; onClick: () => void; className: string; children: React.ReactNode };

function ItemLink({ item, active, onClick, className, children }: ItemProps) {
  if (external(item.href)) {
    return (
      <a href={item.href} target="_blank" rel="noopener noreferrer" onClick={onClick} className={className}>
        {children}
      </a>
    );
  }
  if (item.plain) {
    return (
      <a href={item.href} onClick={onClick} className={className}>
        {children}
      </a>
    );
  }
  return (
    <Link href={item.href} onClick={onClick} aria-current={item.href === active ? "page" : undefined} className={className}>
      {children}
    </Link>
  );
}

function Menu({ group, active }: { group: NavGroup; active: string | null }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const id = `menu-${group.label.toLowerCase()}`;
  const here = group.items.some((i) => i.href === active);
  const close = () => setOpen(false);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div
      ref={wrap}
      className="relative"
      // Tabbing out of an open menu closes it.
      onBlur={(e) => {
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget as Node)) close();
      }}
    >
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((o) => !o)}
        className={`flex h-10 cursor-pointer items-center gap-1.5 rounded-md px-2.5 font-medium whitespace-nowrap hover:bg-ink/5 ${open ? "bg-ink/5" : ""} ${
          here ? "underline decoration-brand decoration-2 underline-offset-[6px]" : ""
        }`}
      >
        {group.label}
        <Chevron className={`h-3 w-3 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      <div
        id={id}
        hidden={!open}
        className={`absolute top-full left-0 z-20 mt-2.5 rounded-b-lg border border-t-[3px] border-line border-t-brand bg-surface p-2 shadow-xl shadow-black/10 ${
          group.side ? "grid w-[33rem] grid-cols-2 gap-x-2 [&[hidden]]:hidden" : "w-76"
        }`}
      >
        <div>
          {group.side && <p className="px-2.5 pt-2 pb-1 font-mono text-[11px] tracking-wide text-faint uppercase">Find one</p>}
          {group.token && <TokenChip long className="mx-1 my-1.5 flex h-9 w-[calc(100%-0.5rem)]" />}
          <ul>
            {group.items.map((i) => (
              <li key={i.href}>
                <ItemLink item={i} active={active} onClick={close} className="block rounded-md px-2.5 py-2 hover:bg-bg aria-[current=page]:bg-bg">
                  <span className="block font-semibold text-ink">{i.label}</span>
                  {i.about && <span className="block text-[13px] text-muted">{i.about}</span>}
                </ItemLink>
              </li>
            ))}
          </ul>
        </div>
        {group.side && (
          <div>
            <p className="px-2.5 pt-2 pb-1 font-mono text-[11px] tracking-wide text-faint uppercase">{group.side.title}</p>
            <ul>
              {group.side.items.map((i) => (
                <li key={i.href}>
                  <ItemLink item={i} onClick={close} className="block rounded-md px-2.5 py-1.5 text-ink hover:bg-bg">
                    {i.label}
                  </ItemLink>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}

export function SiteNav({ groups, links }: { groups: NavGroup[]; links: NavItem[] }) {
  const active = activeNav(usePathname(), [...groups.flatMap((g) => g.items), ...links]);
  return (
    <nav aria-label="Main" className="hidden items-center text-[15px] md:flex">
      {groups.map((g) => (
        <Menu key={g.label} group={g} active={active} />
      ))}
      {links.map((n) => (
        <Link
          key={n.href}
          href={n.href}
          aria-current={n.href === active ? "page" : undefined}
          className="nav-link flex h-10 items-center rounded-md px-2.5 font-medium whitespace-nowrap hover:bg-ink/5"
        >
          {n.label}
        </Link>
      ))}
    </nav>
  );
}

const SQUARE = "grid h-9 w-9 shrink-0 cursor-pointer place-items-center rounded-md border border-line text-ink";

/** The phone menu: a button in the header that opens every link as a full-screen list. */
export function MobileMenu({ groups, links }: { groups: NavGroup[]; links: NavItem[] }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const lists = [...groups, { label: "Autonomo", items: links } as NavGroup];
  const active = activeNav(usePathname(), lists.flatMap((g) => g.items));
  const close = () => dialog.current?.close();

  // The menu is for phones only: if the window grows to where the bar shows its links, close it.
  useEffect(() => {
    const wide = window.matchMedia("(min-width: 768px)");
    const onChange = () => wide.matches && dialog.current?.close();
    wide.addEventListener("change", onChange);
    return () => wide.removeEventListener("change", onChange);
  }, []);

  return (
    <>
      <button type="button" aria-label="Open menu" aria-haspopup="dialog" onClick={() => dialog.current?.showModal()} className={`${SQUARE} md:hidden`}>
        <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          <path d="M4 7h16M4 12h16M4 17h16" />
        </svg>
      </button>
      {/* A modal dialog: the browser keeps focus inside it, closes it on Escape and gives focus back to the button. */}
      <dialog ref={dialog} aria-label="Menu" className="site-menu m-0 h-dvh max-h-none w-full max-w-none overflow-y-auto bg-bg p-0 text-ink">
        <div className="flex min-h-full flex-col">
          <div className="flex h-16 items-center justify-between border-b border-line px-4 sm:h-18 sm:px-6">
            <Link href="/" onClick={close} aria-label="Autonomo home">
              <Logo className="h-6 w-auto sm:h-7" />
            </Link>
            <button type="button" aria-label="Close menu" onClick={close} className={SQUARE}>
              <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                <path d="M6 6l12 12M18 6 6 18" />
              </svg>
            </button>
          </div>
          <nav aria-label="Main" className="flex flex-1 flex-col px-4 pt-4 pb-6 sm:px-6">
            <TokenChip long className="flex h-11 w-full text-[13px]" />
            {lists.map((g) => (
              <div key={g.label} className="mt-5">
                <p className="font-mono text-[11px] tracking-wide text-faint uppercase">{g.label}</p>
                <ul>
                  {g.items
                    .filter((i) => !external(i.href))
                    .map((i) => (
                      <li key={i.href} className="border-b border-line">
                        <ItemLink item={i} active={active} onClick={close} className="block py-2.5 text-[17px] font-medium aria-[current=page]:text-accent">
                          {i.label}
                        </ItemLink>
                      </li>
                    ))}
                </ul>
              </div>
            ))}
            <div className="mt-auto pt-6">
              <ul className="flex gap-2">
                {[GITHUB, ...SOCIALS].map((s) => (
                  <li key={s.label} className="flex-1">
                    <a href={s.href} target="_blank" rel="noopener noreferrer" className="flex h-10 items-center justify-center gap-2 rounded-md border border-line bg-surface text-sm">
                      <svg viewBox="0 0 24 24" className="h-4 w-4" fill="currentColor" aria-hidden="true">
                        <path d={s.path} />
                      </svg>
                      {s.label}
                    </a>
                  </li>
                ))}
              </ul>
              <Link href="/dashboard" onClick={close} className="btn-brand mt-3 block px-3 py-3 text-center text-sm">
                Launch your API
              </Link>
            </div>
          </nav>
        </div>
      </dialog>
    </>
  );
}

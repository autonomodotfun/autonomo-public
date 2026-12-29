"use client";

import Link, { useLinkStatus } from "next/link";
import { useEffect, useRef, useState } from "react";
import { isHeavy } from "@/components/heavy-pages";

/** How long the pointer rests on a link before its page loads, so moving across a menu doesn't load every choice. */
const REST_MS = 120;

/**
 * A link to a page of this site. A heavy page (heavy-pages.ts) starts loading when the visitor points at the link,
 * touches it or reaches it with the keyboard; any other page loads ahead as Next.js does it, once the link is on screen.
 *
 * With `wait` nothing loads ahead until the visitor rests on the link, touches it or reaches it with the keyboard, and
 * then the whole page does, so a click often finds it there. It is for a long list of links, where loading every page on
 * screen would have the server build many that nobody opens. While a click waits for its page, the link holds a
 * `data-link-loading` mark, which globals.css uses to show it.
 */
export function PageLink({ href, wait = false, onMouseEnter, onMouseLeave, onTouchStart, onFocus, children, ...props }: Omit<React.ComponentProps<typeof Link>, "href" | "prefetch"> & { href: string; wait?: boolean }) {
  const [wanted, setWanted] = useState(false);
  const rest = useRef<number>(undefined);
  useEffect(() => () => window.clearTimeout(rest.current), []);
  return (
    <Link
      {...props}
      href={href}
      prefetch={wait ? wanted : isHeavy(href) && !wanted ? false : null}
      onMouseEnter={(e) => {
        if (wait) rest.current = window.setTimeout(() => setWanted(true), REST_MS);
        else setWanted(true);
        onMouseEnter?.(e);
      }}
      onMouseLeave={(e) => {
        window.clearTimeout(rest.current);
        onMouseLeave?.(e);
      }}
      onTouchStart={(e) => {
        setWanted(true);
        onTouchStart?.(e);
      }}
      onFocus={(e) => {
        setWanted(true);
        onFocus?.(e);
      }}
    >
      {children}
      {wait && <Loading />}
    </Link>
  );
}

function Loading() {
  return useLinkStatus().pending ? <span hidden data-link-loading /> : null;
}

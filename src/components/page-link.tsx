"use client";

import Link from "next/link";
import { useState } from "react";
import { isHeavy } from "@/components/heavy-pages";

/**
 * A link to a page of this site. A heavy page (heavy-pages.ts) starts loading when the visitor points at the link,
 * touches it or reaches it with the keyboard; any other page loads ahead as Next.js does it, once the link is on screen.
 */
export function PageLink({ href, onMouseEnter, onTouchStart, onFocus, ...props }: Omit<React.ComponentProps<typeof Link>, "href" | "prefetch"> & { href: string }) {
  const [wanted, setWanted] = useState(false);
  return (
    <Link
      {...props}
      href={href}
      prefetch={isHeavy(href) && !wanted ? false : null}
      onMouseEnter={(e) => {
        setWanted(true);
        onMouseEnter?.(e);
      }}
      onTouchStart={(e) => {
        setWanted(true);
        onTouchStart?.(e);
      }}
      onFocus={(e) => {
        setWanted(true);
        onFocus?.(e);
      }}
    />
  );
}

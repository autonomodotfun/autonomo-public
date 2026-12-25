// The pages that carry a lot of script of their own, mostly wallet sign-in: 140 to 350 KB beyond a plain page (measured
// Dec 25, 2026). Next.js loads a page ahead, its scripts included, as soon as a link to it is on screen, so one plain
// link to any of these made every visitor download all of it. PageLink waits for them instead; heavy-pages.test.ts
// finds a plain link that slipped in.
export const HEAVY_PAGES = ["/dashboard", "/connect", "/mcp/allowance", "/arena"];

/** Whether an address on this site leads to one of the heavy pages, or to a page under it. */
export function isHeavy(href: string): boolean {
  const path = href.split(/[?#]/)[0];
  return HEAVY_PAGES.some((p) => path === p || path.startsWith(`${p}/`));
}

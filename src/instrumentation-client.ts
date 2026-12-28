import { watchPageChange } from "@/lib/page-change";

// Next.js runs this file in the browser before the page starts, and calls this at the start of every page change.
export function onRouterTransitionStart(url: string) {
  watchPageChange(url);
}

/** What the list can be narrowed to. */
export const SHOW = { all: "All", listed: "Listed", pending: "Waiting", unlisted: "Not listed", rejected: "Rejected", paused: "Paused", hidden: "Hidden" } as const;
export type Show = keyof typeof SHOW;

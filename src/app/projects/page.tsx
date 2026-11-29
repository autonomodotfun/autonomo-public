import type { Metadata } from "next";
import { Directory, directoryMetadata, type Params } from "./directory";

// The directory with search options in the address (a search, a filter, a tab, a page). It reads the address, so it
// renders per visit. A plain /projects never gets here: next.config.ts sends it to /explore, which is cached.

type Props = { searchParams: Promise<Params> };

export async function generateMetadata({ searchParams }: Props): Promise<Metadata> {
  return directoryMetadata(await searchParams);
}

export default async function ProjectsPage({ searchParams }: Props) {
  return <Directory params={await searchParams} />;
}

import type { Metadata } from "next";
import { Page } from "../ui";
import { DocsSearch } from "./docs-search";

export const metadata: Metadata = {
  title: "Search the docs",
  description: "Search every Autonomo guide as you type, or ask the docs agent a question and get an answer that links the sections it came from.",
};

export default function DocsSearchPage() {
  return (
    <Page eyebrow="Docs" title="Search the docs">
      <DocsSearch />
    </Page>
  );
}

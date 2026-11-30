import type { Metadata } from "next";
import { SubmitBody } from "./submit-form";

export const metadata: Metadata = {
  title: "List your project",
  description: "List an x402 API, tool, SDK, wallet or agent on Autonomo so AI agents can find it and pay for it per call.",
};

// Stored whole. The page's one option, ?claim=<slug>, is read in the browser (see SubmitBody), so every address of
// this page, whatever its query, is answered from the cache and runs nothing. Crawlers follow the "Suggest an edit"
// link of every project page, which used to render this page once for each.
export default function SubmitPage() {
  return <SubmitBody />;
}

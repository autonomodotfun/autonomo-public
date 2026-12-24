import { redirect } from "next/navigation";

// The research agent lives in the Agent Playground now, as its full reports.
export default function ResearchPage() {
  redirect("/playground?mode=research");
}

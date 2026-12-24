import "server-only";
import type { AgentEvent, AgentReceipt } from "@/lib/agent/agent-events";
import { exampleQuestion } from "@/lib/agent/playground";
import { SAMPLE_PRICE } from "@/lib/agent/research-sample";
import { listAutonomoGateways } from "@/lib/directory/queries";

// Sample answers for the Playground's questions, for working on its page locally: the same events the agent sends, at
// about its pace, with a made-up answer. No API or model is called and nothing is paid. Like the sample reports, it
// only runs in development (researchSampleMode in research-sample.ts).
//
//   an example question from the wall   pays that API
//   "… and who holds it?"              pays Risk Checker, then Holders & Bundles
//   a question with "fail" in it       pays Risk Checker, then stops
//   a question with "hello" in it      answers without paying

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

export async function sampleAnswer(question: string, send: (e: AgentEvent) => void) {
  const gateways = await listAutonomoGateways().catch(() => []);
  const example = gateways.find((g) => exampleQuestion(g.slug, g.name) === question);
  const fails = /\bfail/i.test(question);
  const slugs = example ? [example.slug] : /\bhello\b/i.test(question) ? [] : fails || /\bholds?\b/i.test(question) ? ["token-risk", "holders-bundles"] : ["token-risk"];
  const receipts: AgentReceipt[] = [];

  send({ type: "conversation", id: "sample", freeLeft: 4 });
  await wait(1200);
  for (const [i, slug] of slugs.entries()) {
    const gateway = gateways.find((g) => g.slug === slug);
    const api = gateway?.name ?? slug;
    const amount = gateway ? Number(gateway.autonomoAmount).toLocaleString("en-US") : SAMPLE_PRICE;
    const id = `sample-${i}`;
    send({ type: "call", id, api, state: "quoting", detail: "Reading the live price…" });
    await wait(700);
    send({ type: "call", id, api, state: "paying", detail: `Paying ${amount} $AUTONOMO…` });
    await wait(1600);
    if (fails && i > 0) {
      send({ type: "call", id, api, state: "fail", detail: "The API answered 503, so no payment was taken." });
      continue;
    }
    const receipt = { api, amount, tx: `0x${"ab".repeat(32)}`, explorer: "https://robinhoodchain.blockscout.com" };
    receipts.push(receipt);
    send({ type: "call", id, api, state: "done", detail: "Settled on Robinhood Chain", receipt });
    await wait(500);
  }
  await wait(900);

  const text =
    slugs.length > 1 && !fails
      ? "A sample answer: $SFROG looks risky. The ten largest wallets hold 81% of the supply, and 6 wallets bought 22% of it in the launch block.\n\nTwo groups of top holders were first funded by the same wallet and hold 38.6% together, so they are probably the same people. That is likely, not proven."
      : "This is a sample answer, so the page can be tried without paying. On the live site the agent writes here what the API told it, in a few short sentences.";
  for (const word of text.split(/(?<= )/)) {
    send({ type: "text", delta: word });
    await wait(25);
  }
  send({ type: "answer", text, receipts, usage: null, lookups: [] });
}

// The docs agent on /docs/search, with the model replaced by a stand-in.
// Run: npx tsx --conditions=react-server --test src/lib/docs/docs-agent.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import type { BetaMessageStreamParams } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { askDocs, docsRequest, type DocsAgentDeps } from "./docs-agent";
import type { DocsEvent } from "./docs-events";
import type { DocsPage } from "./docs-text";

const pages: DocsPage[] = [
  {
    href: "/docs/cli",
    title: "Use Autonomo from your terminal",
    group: "Build an agent",
    sections: [{ href: "/docs/cli#limits", page: "Use Autonomo from your terminal", title: "Limits", text: "0.5 a call and 5 a day." }],
  },
];

test("the docs sit after the rules with a one-hour cache mark, and earlier turns come before the question", () => {
  const req = docsRequest("claude-opus-5-5", pages, "And per day?", [{ question: "What's the limit per call?", answer: "0.5." }]);
  const system = req.system as Anthropic.Beta.BetaTextBlockParam[];
  assert.equal(system.length, 2);
  assert.equal(system[0].cache_control, undefined);
  assert.match(system[0].text, /Answer from the docs only/);
  assert.deepEqual(system[1].cache_control, { type: "ephemeral", ttl: "1h" });
  assert.match(system[1].text, /^<docs>\n<page href="\/docs\/cli"[\s\S]*## Limits \(\/docs\/cli#limits\)[\s\S]*<\/docs>$/);
  assert.deepEqual(
    req.messages.map((m) => [m.role, m.content]),
    [
      ["user", "What's the limit per call?"],
      ["assistant", "0.5."],
      ["user", "And per day?"],
    ],
  );
  assert.equal(req.fallbacks, "default");
  assert.deepEqual(req.betas, ["server-side-fallback-2026-07-01"]);
  assert.equal(docsRequest("claude-haiku-5-5", pages, "q", []).fallbacks, undefined, "Haiku has no fallback to ask for");
});

/** A model stand-in that streams `deltas` and then ends with `stop` (or throws `error`). */
function fakeModel(deltas: string[], stop: Anthropic.Beta.BetaMessage["stop_reason"] = "end_turn", error?: Error) {
  const seen: BetaMessageStreamParams[] = [];
  const deps: DocsAgentDeps = {
    loadDocs: async () => pages,
    streamMessage: (params) => {
      seen.push(params);
      let onText: (d: string) => void = () => {};
      return {
        on: (_: "text", listener: (d: string) => void) => (onText = listener),
        abort: () => {},
        finalMessage: async () => {
          for (const d of deltas) onText(d);
          if (error) throw error;
          return {
            model: "claude-opus-5-5",
            stop_reason: stop,
            content: [{ type: "text", text: deltas.join("") }],
            usage: { input_tokens: 12, output_tokens: 34, cache_read_input_tokens: 50_000, cache_creation_input_tokens: 0 },
          } as unknown as Anthropic.Beta.BetaMessage;
        },
      };
    },
  };
  return { deps, seen };
}

test("an answer streams, then arrives whole with the docs it links and the questions left", async () => {
  const { deps, seen } = fakeModel(["It's 5 a day. See ", "[Limits](/docs/cli#limits)."]);
  const events: DocsEvent[] = [];
  const result = await askDocs("Daily limit?", [], pages, (e) => events.push(e), 19, deps);
  assert.equal(seen.length, 1);
  assert.deepEqual(events, [
    { type: "text", delta: "It's 5 a day. See " },
    { type: "text", delta: "[Limits](/docs/cli#limits)." },
    { type: "answer", text: "It's 5 a day. See [Limits](/docs/cli#limits).", sources: [{ href: "/docs/cli#limits", label: "Use Autonomo from your terminal › Limits" }], left: 19 },
  ]);
  assert.equal(result.outcome, "answer");
  assert.deepEqual(result.usage, { model: "claude-opus-5-5", inputTokens: 12, cachedTokens: 50_000, cacheWriteTokens: 0, outputTokens: 34 });
});

test("a refusal, even after some text, ends without an answer; so does a model that runs out of time", async () => {
  const refused: DocsEvent[] = [];
  const r1 = await askDocs("q", [], pages, (e) => refused.push(e), 3, fakeModel(["Partly"], "refusal").deps);
  assert.equal(r1.outcome, "fail");
  assert.deepEqual(refused.at(-1), { type: "fail", detail: "The agent can't help with that question." });

  const late: DocsEvent[] = [];
  const r2 = await askDocs("q", [], pages, (e) => late.push(e), 3, fakeModel([], "end_turn", new Anthropic.APIUserAbortError()).deps);
  assert.equal(r2.outcome, "fail");
  assert.equal(r2.usage, null);
  assert.deepEqual(late, [{ type: "fail", detail: "The agent took too long. Try a shorter question." }]);
});

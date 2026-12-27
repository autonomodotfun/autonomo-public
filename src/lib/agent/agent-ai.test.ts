import assert from "node:assert/strict";
import { afterEach, before, beforeEach, test } from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { getDb, schema } from "@/db";
import type { BetaMessageStreamParams } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { generatePrivateKey } from "viem/accounts";
import { askAgentWithLimits, orbioFailure, runAiAgent, type AiAgentDeps, type AiAgentOptions } from "./agent-ai";
import type { AgentEvent } from "./agent-events";
import { reserveCostlyCall, returnCostlyCall, type Allowance } from "./agent-limits";
import { blankPg } from "../../../scripts/test-pg.mjs";

// Answered questions are saved and counted, so they go to a database of their own.
before(async () => {
  // getDb() hands out whatever sits here: an in-memory database for this file, never ./.pglite or DATABASE_URL.
  (globalThis as unknown as { __db?: unknown }).__db = Promise.resolve(drizzle(blankPg(), { schema }));
  await migrate((await getDb()) as never, { migrationsFolder: "drizzle" });
});

const env = { ...process.env };
beforeEach(() => {
  delete process.env.AGENT_MODEL;
});
afterEach(() => {
  process.env = { ...env };
});

const reply = (text: string) =>
  ({
    model: "claude-haiku-5-5",
    usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    stop_reason: "end_turn",
    content: [{ type: "text", text }],
  }) as unknown as Anthropic.Beta.BetaMessage;

/** A model that answers `text`, after failing the first `failures` requests with those errors. */
function model(text: string, failures: Error[] = []) {
  const asked: BetaMessageStreamParams[] = [];
  const deps: AiAgentDeps = {
    streamMessage: (params) => {
      asked.push(params);
      const failure = failures.shift();
      return { on: () => undefined, finalMessage: () => (failure ? Promise.reject(failure) : Promise.resolve(reply(text))) };
    },
    liveGateways: async () => [],
    quote: async () => {
      throw new Error("no calls in these tests");
    },
    payAndCall: async () => {
      throw new Error("no calls in these tests");
    },
  };
  return { asked, deps };
}

const collect = () => {
  const events: AgentEvent[] = [];
  return { events, send: (e: AgentEvent) => events.push(e) };
};

test("on Orbio the model runs under Orbio's id, without Anthropic's server-side fallback", async () => {
  process.env.AGENT_MODEL = "claude-opus-5-5";
  const { asked, deps } = model("An answer.");
  const { events, send } = collect();
  await runAiAgent("What is gas now?", send, { orbioToken: "orbio_at_x" }, deps);

  assert.equal(asked[0].model, "anthropic/claude-opus-5.5");
  assert.equal("betas" in asked[0], false);
  assert.deepEqual(asked[0].output_config, { effort: "medium" });
  assert.equal(events.at(-1)?.type, "answer");
});

test("off Orbio the request is unchanged", async () => {
  process.env.AGENT_MODEL = "claude-opus-5-5";
  const { asked, deps } = model("An answer.");
  await runAiAgent("What is gas now?", collect().send, {}, deps);
  assert.equal(asked[0].model, "claude-opus-5-5");
  assert.deepEqual((asked[0] as { betas?: string[] }).betas, ["server-side-fallback-2026-07-01"]);
});

test("if Orbio turns the request down, it's asked once more without the effort setting", async () => {
  const refused = Anthropic.APIError.generate(400, { error: { type: "invalid_request_error", message: "unknown field" } }, "unknown field", new Headers());
  const { asked, deps } = model("An answer.", [refused]);
  const { events, send } = collect();
  await runAiAgent("What is gas now?", send, { orbioToken: "orbio_at_x" }, deps);

  assert.equal(asked.length, 2);
  assert.equal("output_config" in asked[1], false);
  assert.ok(events.some((e) => e.type === "retract"));
  assert.equal(events.at(-1)?.type, "answer");
});

test("a second refusal from Orbio isn't retried", async () => {
  const refused = () => Anthropic.APIError.generate(400, { error: { type: "invalid_request_error", message: "bad" } }, "bad", new Headers());
  const { asked, deps } = model("An answer.", [refused(), refused()]);
  await assert.rejects(runAiAgent("What is gas now?", collect().send, { orbioToken: "orbio_at_x" }, deps));
  assert.equal(asked.length, 2);
});

test("Orbio's refusals are explained to the visitor", () => {
  const err = (status: number, code?: string) => Anthropic.APIError.generate(status, code ? { error: { code, type: code, message: "x" } } : undefined, "x", new Headers());
  assert.match(orbioFailure(err(402, "insufficient_quota")), /balance ran out/);
  assert.match(orbioFailure(err(402, "wallet_not_activated")), /balance ran out/);
  assert.match(orbioFailure(err(401, "invalid_api_key")), /Sign in with Orbio again/);
  assert.match(orbioFailure(err(403, "insufficient_scope")), /Sign in with Orbio again/);
  assert.match(orbioFailure(err(429)), /busy/);
  assert.match(orbioFailure(new Error("socket")), /couldn't answer/);
});

// ------------------------------------------------------------------------------------------------ askAgentWithLimits

const payer = { token: "orbio_at_x", sub: "user_1" };

function limits(free: Allowance, onOrbio: Allowance = { ok: true, subject: "orbio-subject", left: 29 }) {
  const calls = { orbio: [] as unknown[], answered: [] as AiAgentOptions[] };
  return {
    calls,
    deps: {
      reserveQuestion: async () => free,
      reserveOnOrbio: async (p: unknown) => {
        calls.orbio.push(p);
        return onOrbio;
      },
    },
    answer: async (_q: string, send: (e: AgentEvent) => void, opts: AiAgentOptions = {}) => {
      calls.answered.push(opts);
      send({ type: "answer", text: "ok", receipts: [], usage: null, lookups: [] });
    },
  };
}

const usedUp: Allowance = { ok: false, detail: "You've used today's 5 free questions. Come back tomorrow." };

test("free questions come first, even for a visitor signed in with Orbio", async () => {
  process.env.PLAYGROUND_AGENT_PRIVATE_KEY = generatePrivateKey();
  const { calls, deps, answer } = limits({ ok: true, subject: "s", left: 4 });
  const { events, send } = collect();
  await askAgentWithLimits("web", "1.2.3.4", "Gas?", send, { orbio: payer }, answer, deps);

  assert.equal(calls.orbio.length, 0);
  assert.equal(calls.answered[0].orbioToken, undefined);
  const start = events.find((e) => e.type === "conversation");
  assert.equal(start?.type === "conversation" && start.freeLeft, 4);
  assert.equal(start?.type === "conversation" && start.orbioLeft, undefined);
});

test("once the free questions are used, a visitor without Orbio is offered it", async () => {
  process.env.PLAYGROUND_AGENT_PRIVATE_KEY = generatePrivateKey();
  const { calls, deps, answer } = limits(usedUp);
  const { events, send } = collect();
  await askAgentWithLimits("web", "1.2.3.4", "Gas?", send, {}, answer, deps);

  assert.equal(calls.answered.length, 0);
  assert.deepEqual(events, [{ type: "fail", detail: usedUp.ok ? "" : usedUp.detail, receipts: [], usage: null, outOfFree: true }]);
});

test("once the free questions are used, a visitor signed in with Orbio goes on with their own token", async () => {
  process.env.PLAYGROUND_AGENT_PRIVATE_KEY = generatePrivateKey();
  const { calls, deps, answer } = limits(usedUp);
  const { events, send } = collect();
  await askAgentWithLimits("web", "1.2.3.4", "Gas?", send, { orbio: payer }, answer, deps);

  assert.deepEqual(calls.orbio, [payer]);
  assert.equal(calls.answered[0].orbioToken, "orbio_at_x");
  const start = events.find((e) => e.type === "conversation");
  assert.equal(start?.type === "conversation" && start.freeLeft, 0);
  assert.equal(start?.type === "conversation" && start.orbioLeft, 29);
  assert.equal(events.at(-1)?.type, "answer");
});

test("an Orbio refusal (low balance, daily limit) is passed on without offering sign-in again", async () => {
  process.env.PLAYGROUND_AGENT_PRIVATE_KEY = generatePrivateKey();
  const low: Allowance = { ok: false, detail: "Your Orbio balance is under $0.20. Add CREDIT at orbio.so, then try again." };
  const { calls, deps, answer } = limits(usedUp, low);
  const { events, send } = collect();
  await askAgentWithLimits("web", "1.2.3.4", "Gas?", send, { orbio: payer }, answer, deps);

  assert.equal(calls.answered.length, 0);
  assert.deepEqual(events, [{ type: "fail", detail: low.ok ? "" : low.detail, receipts: [], usage: null }]);
});

test("Orbio is never used without Playground payments, or outside the website", async () => {
  delete process.env.PLAYGROUND_AGENT_PRIVATE_KEY;
  const web = limits(usedUp);
  await askAgentWithLimits("web", "1.2.3.4", "Gas?", collect().send, { orbio: payer }, web.answer, web.deps);
  assert.equal(web.calls.orbio.length, 0);

  process.env.PLAYGROUND_AGENT_PRIVATE_KEY = generatePrivateKey();
  const telegram = limits(usedUp);
  const { events, send } = collect();
  await askAgentWithLimits("telegram", "42", "Gas?", send, { orbio: payer }, telegram.answer, telegram.deps);
  assert.equal(telegram.calls.orbio.length, 0);
  assert.equal(events[0].type === "fail" && events[0].outOfFree, undefined);
});

// ---------- spending on one question ----------

/** A model that asks for these tools at once, then answers. Payments are made up; `paid` is what was sent to pay. */
function spender(uses: [name: string, input: object][], prices: Record<string, string>) {
  const results: string[] = [];
  const paid: { url: string; amount: string; options: unknown }[] = [];
  let turn = 0;
  const deps: AiAgentDeps = {
    streamMessage: (params) => {
      const last = params.messages.at(-1)!;
      if (turn > 0) results.push(...(last.content as Anthropic.Beta.BetaToolResultBlockParam[]).map((c) => String(c.content)));
      const message = turn++ ? reply("Done.") : { ...reply(""), stop_reason: "tool_use", content: uses.map(([name, input], i) => ({ type: "tool_use", id: `t${i}`, name, input })) };
      return { on: () => undefined, finalMessage: () => Promise.resolve(message as unknown as Anthropic.Beta.BetaMessage) };
    },
    liveGateways: async () => Object.entries(prices).map(([slug, autonomoAmount]) => ({ slug, name: slug, autonomoAmount })),
    quote: async () => ({ ok: true, status: 402, offers: [{ token: "$AUTONOMO", amount: "1", network: "Robinhood Chain" }] }) as unknown as Awaited<ReturnType<AiAgentDeps["quote"]>>,
    payAndCall: async (url, amount, options) => {
      paid.push({ url, amount, options });
      return { ok: true, amount, data: { ok: true }, tx: null, explorer: null };
    },
  };
  return { deps, results, paid };
}

const ADDRESS = `0x${"a".repeat(40)}`;
const slugOf = (p: { url: string }) => new URL(p.url).pathname.split("/")[2];

test("one question can buy two dear reports, but nothing more that goes over its limit", async () => {
  const reports = ["a", "b"].map((c): [string, object] => ["token_report", { address: `0x${c.repeat(40)}` }]);
  const { deps, results, paid } = spender([...reports, ["token_risk", { address: ADDRESS }]], { "token-report": "1430", "token-risk": "214" });
  await runAiAgent("Report on both", () => {}, {}, deps);
  assert.deepEqual(paid.map(slugOf), ["token-report", "token-report"]);
  assert.match(results[2], /may spend on one question/);
});

test("Insider Check is paid once in a question, beside an ordinary call, with more time and the higher limit", async () => {
  const { deps, results, paid } = spender([["token_risk", { address: ADDRESS }], ["insider_check", { address: ADDRESS }], ["insider_check", { address: ADDRESS, twins: true }]], { "insider-check": "7148", "token-risk": "214" });
  await runAiAgent("Is it safe, and who is behind it?", () => {}, {}, deps);
  assert.deepEqual(paid.map(slugOf), ["token-risk", "insider-check"]);
  assert.deepEqual(paid.map((p) => p.options), [{ costly: undefined, timeoutMs: 45_000 }, { costly: true, timeoutMs: 65_000 }]);
  assert.match(results[2], /once for one question/);
});

test("an input that can't become a call is explained to the model, and nothing is paid", async () => {
  const { deps, results, paid } = spender([["safe_swap", { token_in: "ETH", token_out: "ETH", amount: "1", wallet: ADDRESS }]], { "safe-swap": "160" });
  const { events, send } = collect();
  await runAiAgent("Swap ETH to ETH", send, {}, deps);
  assert.equal(paid.length, 0);
  assert.match(results[0], /are the same/);
  assert.ok(!events.some((e) => e.type === "call"));
});

test("the dearest calls are counted for everyone together, and one that wasn't paid for is handed back", async () => {
  delete process.env.AGENT_COSTLY_DAILY;
  for (let i = 0; i < 3; i++) assert.equal(await reserveCostlyCall(), true);
  assert.equal(await reserveCostlyCall(), false);
  await returnCostlyCall();
  assert.equal(await reserveCostlyCall(), true);
  assert.equal(await reserveCostlyCall(), false);
});

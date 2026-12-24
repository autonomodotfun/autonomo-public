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
import type { Allowance } from "./agent-limits";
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

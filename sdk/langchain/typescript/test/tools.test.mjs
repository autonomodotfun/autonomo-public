// Offline tests: a fake Autonomo and a fake RPC on localhost, no wallet balance, no payments. Run with `npm test`
// after `npm run build`.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import { AIMessage, ToolMessage } from "@langchain/core/messages";
import { Autonomo, memoryQuotaStore, memoryStore } from "autonomo-sdk";
import { AutonomoToolkit } from "../dist/index.js";

const KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d"; // a throwaway test key
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
const PAY_TO = "0x00000000000000000000000000000000000000aa";
const ADDR = "0x86b57bcb9d249cf096cf8e21426c9dc9cafdec49";
const TX = `0x${"ef".repeat(32)}`;

const APIS = [
  ["new-launches", "New Launches", "Newest token launches on Robinhood Chain", "/launches?limit=10"],
  ["token-risk", "Token Risk", "Rug-risk check for a launchpad token: holders, creator, safety score", "/risk/<token contract address>"],
  ["wallet-portfolio", "Wallet Portfolio", "What a wallet holds, with USD values", "/portfolio/<wallet address>"],
];

// A fake RPC that says the wallet holds plenty of every token, so the SDK goes on to sign. Nothing real is paid.
let rpc;
let RPC_URL;
before(async () => {
  rpc = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const one = (r) => ({ jsonrpc: "2.0", id: r.id, result: r.method === "eth_call" ? `0x${(10n ** 30n).toString(16).padStart(64, "0")}` : "0x1253" });
      const parsed = JSON.parse(body);
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(Array.isArray(parsed) ? parsed.map(one) : one(parsed)));
    });
  });
  await new Promise((r) => rpc.listen(0, "127.0.0.1", r));
  RPC_URL = `http://127.0.0.1:${rpc.address().port}`;
});
after(() => rpc.close());

// A fake autonomo.fun: the gateway list, a 402 price list, and an answer once a payment is sent. With `quota`
// ({ calls, used }) the wallet has a holder quota: it gets a day pass, and Token Risk (the official API here) is
// served from it while calls are left. Without it the quota is switched off (404). `upstream` is what Token Risk
// answers a covered call with.
function fakeFetch({ price = "10000", answer = { score: 12 }, status = 200, quota = null, upstream = 200 } = {}) {
  const calls = [];
  const f = async (url, init = {}) => {
    const headers = init.headers ?? {};
    calls.push({ url: String(url), paid: Boolean(headers["PAYMENT-SIGNATURE"]), pass: headers["X-Autonomo-Quota"] ?? null });
    const u = new URL(String(url));
    if (u.pathname === "/api/v1/gateways") {
      return Response.json({
        data: APIS.map(([slug, name, description, usage]) => ({
          slug,
          name,
          description,
          usage,
          price: { usdg: 0.01 },
          ...(slug === "token-risk" ? { holderPrice: { usdg: 0.005 } } : {}),
          verified: true,
          trackRecord: { successRate: 1, paidCalls: 5 },
        })),
      });
    }
    const wallet = /^\/api\/v1\/quota\/(0x[0-9a-fA-F]{40})$/.exec(u.pathname);
    if (wallet) {
      if (!quota) return Response.json({ error: "not_found" }, { status: 404 });
      const day = new Date().toISOString().slice(0, 10);
      const data = { wallet: wallet[1].toLowerCase(), holder: wallet[1].toLowerCase(), day, calls: quota.calls, used: quota.used, left: quota.calls - quota.used, averageTokens: quota.calls ? 2_000_000 : 12, measuredDay: day, expires: new Date(Date.now() + 86_400_000).toISOString() };
      if ((init.method ?? "GET") === "GET") return Response.json({ data });
      if (!quota.calls) return Response.json({ error: "no_quota" }, { status: 403 });
      return Response.json({ data: { ...data, pass: "pass-1" } });
    }
    const priceList = (extra = {}) => {
      const accepts = [{ scheme: "exact", network: "eip155:4663", asset: USDG, amount: price, payTo: PAY_TO, maxTimeoutSeconds: 300, extra: { name: "Global Dollar", version: "1" } }];
      const required = { x402Version: 2, accepts, resource: { url: String(url) } };
      return new Response("{}", { status: 402, headers: { "payment-required": Buffer.from(JSON.stringify(required)).toString("base64"), ...extra } });
    };
    if (quota && headers["X-Autonomo-Quota"] === "pass-1") {
      const left = () => `${quota.calls - quota.used}/${quota.calls}`;
      if (!u.pathname.startsWith("/x/token-risk/")) return priceList({ "x-autonomo-quota-left": left(), "x-autonomo-quota-reason": "not-covered" });
      if (quota.used >= quota.calls) return priceList({ "x-autonomo-quota-left": left(), "x-autonomo-quota-reason": "used" });
      if (upstream >= 400) return Response.json({ error: "not_found", message: "No such token." }, { status: upstream, headers: { "x-autonomo-quota-left": left() } });
      quota.used++;
      return Response.json(answer, { headers: { "x-autonomo-quota-left": left() } });
    }
    if (headers["PAYMENT-SIGNATURE"]) {
      const settled = Buffer.from(JSON.stringify({ transaction: TX })).toString("base64");
      return Response.json(answer, { status, headers: status === 200 ? { "payment-response": settled } : {} });
    }
    return priceList();
  };
  f.paid = () => calls.filter((c) => c.paid).length;
  f.withPass = () => calls.filter((c) => c.pass).length;
  return f;
}

// The day pass is kept in memory, so no test writes ~/.autonomo.
const client = (f, opts = {}) =>
  new Autonomo({ privateKey: KEY, payWith: "usdg", fetch: f, rpcUrl: RPC_URL, spendStore: memoryStore(), quotaStore: memoryQuotaStore(), ...opts });
const byName = (kit) => Object.fromEntries(kit.getTools().map((t) => [t.name, t]));
const run = async (t, args) => JSON.parse(await t.invoke(args));

test("without a wallet, only the free tools", () => {
  const f = fakeFetch();
  assert.deepEqual(Object.keys(byName(new AutonomoToolkit({ fetch: f }))).sort(), ["autonomo_find_apis", "autonomo_get_price"]);
  assert.ok(byName(new AutonomoToolkit({ client: client(f) })).autonomo_call_api);
  assert.equal(byName(new AutonomoToolkit({ client: client(f), maxCalls: 0 })).autonomo_call_api, undefined);
});

test("finding APIs is free and filters by the input", async () => {
  const f = fakeFetch();
  const { autonomo_find_apis: find } = byName(new AutonomoToolkit({ client: client(f) }));
  const out = await run(find, { query: "is this token safe", input: ADDR });
  assert.equal(out.apis[0].slug, "token-risk");
  assert.equal(out.apis[0].path, "/risk/<token contract address>");
  assert.equal((await run(find, {})).apis[0].slug, "new-launches");
  assert.equal(f.paid(), 0);
});

test("a price check pays nothing", async () => {
  const f = fakeFetch();
  const out = await run(byName(new AutonomoToolkit({ client: client(f) })).autonomo_get_price, { slug: "token-risk", input: ADDR });
  assert.equal(out.url, `https://autonomo.fun/x/token-risk/risk/${ADDR}`);
  assert.deepEqual(out.offers, [{ scheme: "exact", token: "USDG", amount: "0.01", private: false }]);
  assert.equal(f.paid(), 0);
});

test("a call pays and returns the answer and a receipt", async () => {
  const f = fakeFetch();
  const kit = new AutonomoToolkit({ client: client(f) });
  const out = await run(byName(kit).autonomo_call_api, { slug: "token-risk", path: `/risk/${ADDR}` });
  assert.deepEqual(out.data, { score: 12 });
  assert.deepEqual([out.receipt.route, out.receipt.amount, out.receipt.token, out.receipt.tx], ["usdg", "0.01", "USDG", TX]);
  assert.ok(out.receipt.explorer.endsWith(TX));
  assert.equal(kit.paidCalls, 1);
  assert.equal(f.paid(), 1);
});

test("over the per-call cap: the model is told why, and nothing is signed", async () => {
  const f = fakeFetch({ price: "600000" }); // 0.60 USDG, above the default 0.5 cap
  const kit = new AutonomoToolkit({ client: client(f) });
  const out = await run(byName(kit).autonomo_call_api, { query: "newest launches" });
  assert.equal(out.error, "cannot_pay");
  assert.match(out.message, /per-call cap/);
  assert.equal(f.paid(), 0);
  assert.equal(kit.paidCalls, 0);
});

test("stops after maxCalls, even when the tools are fetched again", async () => {
  const f = fakeFetch();
  const kit = new AutonomoToolkit({ client: client(f), maxCalls: 2 });
  const call = byName(kit).autonomo_call_api;
  await run(call, { query: "newest launches" });
  await run(call, { query: "newest launches" });
  assert.equal((await run(call, { query: "newest launches" })).error, "over_limit");
  assert.equal((await run(byName(kit).autonomo_call_api, { query: "newest launches" })).error, "over_limit");
  assert.equal(f.paid(), 2);
});

test("calls at the same time can't pass maxCalls together", async () => {
  const f = fakeFetch();
  const kit = new AutonomoToolkit({ client: client(f), maxCalls: 2 });
  const call = byName(kit).autonomo_call_api;
  const outs = await Promise.all([1, 2, 3, 4].map(() => run(call, { query: "newest launches" })));
  assert.equal(outs.filter((o) => o.receipt).length, 2);
  assert.equal(outs.filter((o) => o.error === "over_limit").length, 2);
  assert.equal(f.paid(), 2);
});

test("a failed API isn't counted", async () => {
  const f = fakeFetch({ status: 500, answer: { error: "upstream down" } });
  const kit = new AutonomoToolkit({ client: client(f), maxCalls: 1 });
  const out = await run(byName(kit).autonomo_call_api, { query: "newest launches" });
  assert.equal(out.error, "payment_refused");
  assert.match(out.message, /aren't charged/);
  assert.equal(kit.paidCalls, 0);
});

test("long answers are cut", async () => {
  const f = fakeFetch({ answer: { text: "x".repeat(5000) } });
  const out = await run(byName(new AutonomoToolkit({ client: client(f), maxOutputChars: 1000 })).autonomo_call_api, { query: "newest launches" });
  assert.equal(typeof out.data, "string");
  assert.match(out.data, /\[cut:/);
  assert.ok(out.data.length < 1200);
  assert.equal(out.receipt.tx, TX);
});

test("private without Gloam never pays publicly", async () => {
  const f = fakeFetch();
  const out = await run(byName(new AutonomoToolkit({ client: client(f) })).autonomo_call_api, { query: "newest launches", private: true });
  assert.equal(out.error, "no_gloam");
  assert.equal(f.paid(), 0);
});

test("options or a client, not both", () => {
  const f = fakeFetch();
  assert.throws(() => new AutonomoToolkit({ client: client(f), privateKey: KEY }), /not both/);
  assert.throws(() => new AutonomoToolkit({ maxCalls: -1 }), /maxCalls/);
  assert.ok(new AutonomoToolkit({ privateKey: KEY, fetch: f, spendStore: memoryStore(), quotaStore: memoryQuotaStore() }).canPay);
});

test("calls the holder quota covers pay nothing and don't count toward maxCalls", async () => {
  const f = fakeFetch({ quota: { calls: 10, used: 0 } });
  const kit = new AutonomoToolkit({ client: client(f), maxCalls: 1 });
  const call = byName(kit).autonomo_call_api;
  for (let i = 0; i < 2; i++) {
    const out = await run(call, { slug: "token-risk", path: `/risk/${ADDR}` });
    assert.deepEqual(out.data, { score: 12 });
    assert.deepEqual([out.receipt.route, out.receipt.amount, out.receipt.tx], ["quota", "0", null]);
    assert.deepEqual(out.receipt.quota, { covered: true, holder: kit.client.address.toLowerCase(), left: `${9 - i}/10` });
  }
  assert.deepEqual([kit.paidCalls, kit.coveredCalls, f.paid()], [0, 2, 0]);
  // New Launches isn't an official API here: it's paid, says why the quota didn't cover it, and uses maxCalls up.
  const paid = await run(call, { query: "newest launches" });
  assert.deepEqual([paid.receipt.route, paid.receipt.amount, paid.receipt.quota.reason], ["usdg", "0.01", "not-covered"]);
  assert.equal((await run(call, { query: "newest launches" })).error, "over_limit");
  assert.deepEqual([kit.paidCalls, kit.coveredCalls, f.paid()], [1, 2, 1]);
});

test("once today's calls are used, calls are paid", async () => {
  const f = fakeFetch({ quota: { calls: 10, used: 10 } });
  const kit = new AutonomoToolkit({ client: client(f) });
  const out = await run(byName(kit).autonomo_call_api, { slug: "token-risk", path: `/risk/${ADDR}` });
  assert.deepEqual([out.receipt.route, out.receipt.quota.reason, out.receipt.quota.left], ["usdg", "used", "0/10"]);
  assert.deepEqual([kit.paidCalls, kit.coveredCalls, f.paid()], [1, 0, 1]);
});

test("an API that fails on a covered call: nothing paid, nothing counted", async () => {
  const f = fakeFetch({ quota: { calls: 10, used: 0 }, upstream: 404 });
  const kit = new AutonomoToolkit({ client: client(f), maxCalls: 1 });
  const out = await run(byName(kit).autonomo_call_api, { slug: "token-risk", path: `/risk/${ADDR}` });
  assert.equal(out.error, "api_error");
  assert.match(out.message, /nothing was paid/);
  assert.deepEqual([kit.paidCalls, kit.coveredCalls, f.paid()], [0, 0, 0]);
});

test("the holder quota tool: free, and only for a wallet that can use the quota", async () => {
  const f = fakeFetch({ quota: { calls: 10, used: 3 } });
  const tools = byName(new AutonomoToolkit({ client: client(f) }));
  const out = await run(tools.autonomo_holder_quota, {});
  assert.deepEqual([out.quota.calls, out.quota.used, out.quota.left], [10, 3, 7]);
  assert.match(out.note, /official/);
  assert.equal(f.paid() + f.withPass(), 0);
  // Not offered without a wallet, with quota: false, or when the toolkit can't call at all.
  assert.equal(byName(new AutonomoToolkit({ fetch: f })).autonomo_holder_quota, undefined);
  assert.equal(byName(new AutonomoToolkit({ client: client(f, { quota: false }) })).autonomo_holder_quota, undefined);
  assert.equal(byName(new AutonomoToolkit({ privateKey: KEY, fetch: f, quota: false })).autonomo_holder_quota, undefined);
  assert.equal(byName(new AutonomoToolkit({ client: client(f), maxCalls: 0 })).autonomo_holder_quota, undefined);
  // A wallet with none today, and the quota switched off on Autonomo.
  assert.match((await run(byName(new AutonomoToolkit({ client: client(fakeFetch({ quota: { calls: 0, used: 0 } })) })).autonomo_holder_quota, {})).note, /no holder quota today/);
  const off = await run(byName(new AutonomoToolkit({ client: client(fakeFetch()) })).autonomo_holder_quota, {});
  assert.equal(off.quota, null);
  assert.match(off.note, /switched off/);
});

test("with quota: false, a call is paid without a day pass", async () => {
  const f = fakeFetch({ quota: { calls: 10, used: 0 } });
  const out = await run(byName(new AutonomoToolkit({ client: client(f, { quota: false }) })).autonomo_call_api, { slug: "token-risk", path: `/risk/${ADDR}` });
  assert.equal(out.receipt.route, "usdg");
  assert.equal(out.receipt.quota, undefined);
  assert.equal(f.withPass(), 0);
});

test("finding APIs says which are official", async () => {
  const out = await run(byName(new AutonomoToolkit({ client: client(fakeFetch()) })).autonomo_find_apis, {});
  assert.deepEqual(Object.fromEntries(out.apis.map((a) => [a.slug, a.official])), { "new-launches": false, "token-risk": true, "wallet-portfolio": false });
});

test("a model can use the tools", async () => {
  // A scripted model asks for the tools by name, as a real one would, and gets their answers back.
  const f = fakeFetch();
  const tools = byName(new AutonomoToolkit({ client: client(f) }));
  const script = [
    new AIMessage({ content: "", tool_calls: [{ id: "1", name: "autonomo_find_apis", args: { query: "token risk", input: ADDR } }] }),
    new AIMessage({ content: "", tool_calls: [{ id: "2", name: "autonomo_call_api", args: { slug: "token-risk", path: `/risk/${ADDR}` } }] }),
    new AIMessage("Risk score 12."),
  ];
  const results = [];
  for (const ai of script) {
    for (const tc of ai.tool_calls ?? []) {
      const msg = await tools[tc.name].invoke({ ...tc, type: "tool_call" });
      assert.ok(msg instanceof ToolMessage);
      results.push(JSON.parse(msg.content));
    }
  }
  assert.equal(results[0].apis[0].slug, "token-risk");
  assert.equal(results[1].receipt.tx, TX);
  assert.equal(f.paid(), 1);
});

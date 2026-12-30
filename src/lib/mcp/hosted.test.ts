import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { checkOfficialPath, gatewayUrl, hostedServer, PAY_TOKENS, type AllowancePayer } from "./hosted";
import { claudeCodeAddWithKey, HOSTED_TOOLS } from "./hosted-info";
import { cantPay, type CantPay } from "./payable";
import { PAYMENT_META, PAYMENT_RESPONSE_META } from "./x402-pass";

const ORIGIN = "https://autonomo.test";
const TOKEN = "0xe83c85e1ead16fcfe85401e2b337fb4fb5b5cc96";

const GATEWAYS = {
  data: [
    { slug: "token-risk", name: "Risk Checker", description: "Rug-risk check for a token", usage: "/risk/<token contract address>", price: { usdg: 0.01, autonomo: 20, usdcBase: 0.01 }, verified: true },
    { slug: "gas-now", name: "Gas Now", description: "The gas price right now", usage: "/gas", price: { usdg: 0.005, autonomo: 10, usdcBase: 0.005 }, verified: true },
  ],
};

const REQUIRED = {
  x402Version: 2,
  resource: { description: "Rug-risk check" },
  accepts: [
    { scheme: "exact", network: "eip155:4663", asset: PAY_TOKENS[0].address, amount: "10000", payTo: "0x0000000000000000000000000000000000000001" },
    { scheme: "exact", network: "eip155:4663", asset: PAY_TOKENS[1].address, amount: "20000000000000000000", payTo: "0x0000000000000000000000000000000000000001" },
    { scheme: "exact", network: "eip155:8453", asset: PAY_TOKENS[2].address, amount: "10000", payTo: "0x0000000000000000000000000000000000000002" },
    { scheme: "gloam-cashout", network: "eip155:4663", asset: PAY_TOKENS[0].address, amount: "10142", payTo: "0x0000000000000000000000000000000000000003" },
  ],
};

const HOLDER = "0x00000000000000000000000000000000000000aa";
const PAYMENT = { x402Version: 2, accepted: REQUIRED.accepts[0], payload: { signature: "0xsig", authorization: { from: HOLDER } } };
const SETTLED = { success: true, transaction: "0x" + "ab".repeat(32), network: "eip155:4663", payer: HOLDER };
const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64");

/** The price list a gateway gives a wallet that has the holder price: every amount halved. */
const HALVED = { ...REQUIRED, accepts: REQUIRED.accepts.map((a) => ({ ...a, amount: String(Math.ceil(Number(a.amount) / 2)) })) };

/**
 * A stand-in for the site: the gateway list, gateways that answer 402 without a payment and 200 with one, and a 404 for
 * anything else. It records what was asked. `upstream` is the status the API answers once paid.
 */
function fakeSite({ upstream = 200, reject = false }: { upstream?: number; reject?: boolean } = {}) {
  const asked: { url: string; headers: Headers }[] = [];
  const doFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    asked.push({ url, headers });
    const { pathname } = new URL(url);
    if (pathname === "/api/v1/gateways") return Response.json(GATEWAYS);
    if (pathname === "/api/v1/projects") return Response.json({ data: [{ name: "Weather", description: "Forecasts", networks: ["base"], minPriceUsd: 0.01, calls30d: 5, website: "https://w.example", url: "/projects/weather" }] });
    if (/^\/x\/(token-risk|token-report|holders-bundles|dev-wallet|new-launches|gas-now)\//.test(pathname)) {
      const holder = headers.get("x-autonomo-payer") === HOLDER;
      const prices = holder ? HALVED : REQUIRED;
      const priceHeaders = { "payment-required": b64(prices), ...(holder ? { "x-autonomo-holder-price": "half" } : {}) };
      const payment = headers.get("payment-signature");
      if (!payment) return new Response("{}", { status: 402, headers: priceHeaders });
      if (reject) return new Response("{}", { status: 402, headers: { "payment-required": b64({ ...prices, error: "invalid_signature" }) } });
      // Like the gateway: the payment settles only when the API answers below 400.
      if (upstream >= 400) return Response.json({ error: "upstream_failed", message: "The API didn't answer." }, { status: upstream });
      return Response.json({ ok: true, path: pathname }, { headers: { "payment-response": b64(SETTLED) } });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  return { asked, doFetch };
}

async function connect(doFetch: typeof fetch, allowance: AllowancePayer | null = null, keys: { badKey: boolean } | null = null, cantPay: (() => Promise<CantPay>) | null = null) {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await hostedServer({ origin: ORIGIN, fetch: doFetch, allowance, keys, cantPay }).connect(serverSide);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(clientSide);
  return client;
}

const answer = (result: Awaited<ReturnType<Client["callTool"]>>) => {
  const [first] = result.content as { type: string; text: string }[];
  return result.isError ? first.text : JSON.parse(first.text);
};

const FREE = ["find_apis", "get_price", "how_to_pay"];
const PAID = ["call_api", "dev_wallet", "holders_bundles", "new_launches", "token_report", "token_risk"];

test("the hosted server lists the free tools as read-only and the paid ones as paid", async () => {
  const client = await connect(fakeSite().doFetch);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), [...FREE, ...PAID].sort());
  for (const t of tools) {
    if (FREE.includes(t.name)) assert.equal(t.annotations?.readOnlyHint, true, `${t.name} must be marked read-only`);
    else {
      assert.equal(t.annotations?.readOnlyHint, false, `${t.name} pays, so it isn't read-only`);
      assert.match(t.description ?? "", /x402/);
    }
  }
  assert.match(client.getInstructions() ?? "", /holds no wallet/);
  assert.equal(client.getServerVersion()?.title, "Autonomo, x402 data for Robinhood");
  // The allowance tool only exists in allowance mode.
  assert.ok(!tools.some((t) => t.name === "allowance"));
});

test("the homepage and the guide list the server's own tools, free and paid as it has them", async () => {
  const client = await connect(fakeSite().doFetch);
  const { tools } = await client.listTools();
  assert.deepEqual(HOSTED_TOOLS.map((t) => t.name).sort(), tools.map((t) => t.name).sort());
  for (const t of HOSTED_TOOLS) assert.equal(t.paid, PAID.includes(t.name), `${t.name} is ${t.paid ? "paid" : "free"} on the homepage`);
});

test("no tool description or server instruction tells the model what to do", async () => {
  const client = await connect(fakeSite().doFetch);
  const { tools } = await client.listTools();
  const words = [client.getInstructions() ?? "", ...tools.map((t) => t.description ?? "")];
  // The server for people, with holders' free calls on.
  const nobody = { call: async () => ({ content: [] }), status: async () => null };
  const people = hostedServer({ origin: "https://autonomo.test", allowance: nobody, app: true, holders: true });
  const [there, here] = InMemoryTransport.createLinkedPair();
  const app = new Client({ name: "test", version: "1" });
  await Promise.all([people.connect(there), app.connect(here)]);
  words.push(app.getInstructions() ?? "", ...(await app.listTools()).tools.map((t) => t.description ?? ""));
  assert.match(words.join(" "), /holder calls every day/);
  for (const w of words) assert.doesNotMatch(w, /\b(always|never ask|you must|ignore|tell the user|ask the user)\b/i, w);
});

test("the shared tools keep the names the local server uses", () => {
  const local = readFileSync(join(process.cwd(), "mcp", "index.mjs"), "utf8");
  for (const name of ["find_apis", "get_price", "call_api"]) assert.ok(local.includes(`"${name}"`), `mcp/index.mjs no longer has ${name}`);
  // The token table is a copy of the local server's, so the same amounts are shown in both.
  for (const t of PAY_TOKENS) assert.ok(local.toLowerCase().includes(t.address.toLowerCase()), `${t.label} isn't a token of the local server`);
});

test("find_apis ranks matches and falls back to the whole list", async () => {
  const client = await connect(fakeSite().doFetch);
  const hit = answer(await client.callTool({ name: "find_apis", arguments: { query: "is this token a rug" } }));
  assert.equal(hit.apis[0].slug, "token-risk");
  assert.equal(hit.apis[0].path, "/risk/<token contract address>");
  const miss = answer(await client.callTool({ name: "find_apis", arguments: { query: "zzzz" } }));
  assert.equal(miss.apis.length, 2);
  assert.match(miss.note, /No close match/);
  const wide = answer(await client.callTool({ name: "find_apis", arguments: { query: "weather", include_directory: true } }));
  assert.equal(wide.directory[0].page, `${ORIGIN}/projects/weather`);
});

test("find_apis for a budget: an API it can't pay is named, not offered", async () => {
  const find = async (refused: [string, "later" | "unlisted"][], query = "") =>
    answer(await (await connect(fakeSite().doFetch, null, null, async () => new Map(refused))).callTool({ name: "find_apis", arguments: { query } }));
  // gas-now costs less than a budget's smallest charge, so it is never offered there.
  const all = await find([]);
  assert.deepEqual(all.apis.map((a: { slug: string }) => a.slug), ["token-risk"]);
  assert.deepEqual(all.not_offered, { apis: ["gas-now"], why: "These can't be paid from a budget yet." });
  // Asked for by name: said, and the rest offered.
  const asked = await find([["token-risk", "unlisted"]], "is this token a rug");
  assert.deepEqual([asked.apis.length, asked.not_offered.apis, asked.note], [0, ["token-risk"], undefined]);
  assert.equal((await find([], "rug")).not_offered, undefined, "only those that fit the question");
  const later = await find([["token-risk", "later"]]);
  assert.match(later.apis[0].needs, /mcp\/allowance/);
  // Paid by x402, with no budget: everything is offered, as before.
  const open = answer(await (await connect(fakeSite().doFetch)).callTool({ name: "find_apis", arguments: {} }));
  assert.deepEqual([open.apis.length, open.not_offered], [2, undefined]);
});

test("what a budget can't pay: asked once per payee, kept five minutes, and nothing when it can't be read", async () => {
  const asked: string[] = [];
  const rows = [{ slug: "a", holder: "0xAA" }, { slug: "b", holder: "0xaa" }, { slug: "c", holder: "0xbb" }, { slug: "d", holder: "0xcc" }];
  const states = { "0xaa": "payable", "0xbb": "unlisted", "0xcc": "later" } as const;
  const deps = (now: number, payees = async () => rows) => ({ payees, now: () => now, payee: async (_: string, r: string) => (asked.push(r), states[r as keyof typeof states]) });
  assert.deepEqual([...(await cantPay("0x01", deps(0)))], [["c", "unlisted"], ["d", "later"]]);
  assert.deepEqual([...(await cantPay("0x01", deps(1_000)))].length, 2);
  assert.deepEqual(asked, ["0xaa", "0xbb", "0xcc"]);
  assert.deepEqual([...(await cantPay(null, deps(0)))], [["c", "unlisted"]], "a new budget pays every listed payee");
  assert.equal((await cantPay("0x02", deps(0, async () => Promise.reject(new Error("down"))))).size, 0);
});

test("get_price reads the 402 in whole tokens and sends no payment", async () => {
  const site = fakeSite();
  const client = await connect(site.doFetch);
  const price = answer(await client.callTool({ name: "get_price", arguments: { slug: "token-risk", path: `/risk/${TOKEN}` } }));
  assert.equal(price.url, `${ORIGIN}/x/token-risk/risk/${TOKEN}`);
  assert.deepEqual(
    price.offers.map((o: { token: string; amount: string; chain: string }) => `${o.amount} ${o.token} (${o.chain})`),
    ["0.01 USDG (Robinhood Chain)", "20 AUTONOMO (Robinhood Chain)", "0.01 USDC on Base (Base)", "0.010142 USDG (Robinhood Chain)"],
  );
  // Only the Gloam option is marked private, so the plain USDG price is the one to quote.
  assert.deepEqual(price.offers.map((o: { private?: boolean }) => Boolean(o.private)), [false, false, false, true]);
  assert.match(price.offers[3].note, /Gloam/);
  for (const { headers } of site.asked) {
    assert.equal(headers.get("payment-signature"), null);
    assert.equal(headers.get("x-payment"), null);
  }
});

test("get_price says so when the API or path doesn't exist", async () => {
  const client = await connect(fakeSite().doFetch);
  const result = await client.callTool({ name: "get_price", arguments: { slug: "nope", path: "/x" } });
  assert.equal(result.isError, true);
  assert.match(answer(result), /No such API or path/);
});

test("how_to_pay gives the commands for this call and never a way to send a key here", async () => {
  const client = await connect(fakeSite().doFetch);
  const how = answer(await client.callTool({ name: "how_to_pay", arguments: { slug: "token-risk", path: `/risk/${TOKEN}?chain=base` } }));
  const cli = how.ways.find((w: { name: string }) => w.name === "Command line");
  assert.equal(cli.checkPrice, `npx -y autonomo-sdk call --slug token-risk --path "/risk/${TOKEN}?chain=base" --dry-run`);
  assert.equal(cli.pay, `npx -y autonomo-sdk call --slug token-risk --path "/risk/${TOKEN}?chain=base" --json`);
  assert.match(how.note, /holds no wallet/);
  assert.match(how.ways[0].how, /x402\/payment/);
  assert.equal(how.offers.length, 4);
  // The only key in the whole answer is the placeholder of the local server's own add command.
  const text = JSON.stringify(how);
  assert.deepEqual(text.match(/0x[0-9a-fA-F]{64}/g), null);
  assert.equal(text.match(/AUTONOMO_WALLET_KEY=(\S+)/)?.[1], "0xYOUR_AGENT_WALLET_KEY");
});

test("a path that a shell would act on is never put into a command", async () => {
  const client = await connect(fakeSite().doFetch);
  for (const path of ["/risk/$(whoami)", "/risk/`id`", '/risk/a";rm', "/risk/a|b", "/risk/a'b"]) {
    const result = await client.callTool({ name: "how_to_pay", arguments: { slug: "token-risk", path } });
    if (result.isError) continue;
    // Either the placeholder, or the path as the address carries it: percent-encoded, with nothing a shell reads.
    const { checkPrice, pay } = answer(result).ways.find((w: { name: string }) => w.name === "Command line") as { checkPrice: string; pay: string };
    for (const command of [checkPrice, pay]) {
      assert.match(
        command,
        /^npx -y autonomo-sdk call --slug (token-risk --path "[A-Za-z0-9/_.~%?&=:,+@-]*"|<slug> --path <path>) --(dry-run|json)$/,
        `${path} reached a command`,
      );
    }
  }
});

test("gatewayUrl only builds addresses under this site's /x/<slug>", () => {
  assert.equal(gatewayUrl(ORIGIN, "gas-now"), `${ORIGIN}/x/gas-now/`);
  assert.equal(gatewayUrl(ORIGIN, "gas-now", "gas?chain=base"), `${ORIGIN}/x/gas-now/gas?chain=base`);
  for (const [slug, path] of [["../admin", "/"], ["gas-now", "/../../admin"], ["gas-now", "//evil.example/x"], ["Gas", "/"], ["gas-now", "/a b"], ["gas-now", "/a\\b"]]) {
    assert.throws(() => gatewayUrl(ORIGIN, slug, path), `${slug} ${path} should be refused`);
  }
});

test("over HTTP: one stateless request lists the tools as plain JSON", async () => {
  const post = async (body: unknown) => {
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await hostedServer({ origin: ORIGIN, fetch: fakeSite().doFetch }).connect(transport);
    return transport.handleRequest(
      new Request(`${ORIGIN}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify(body),
      }),
    );
  };
  const init = await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } });
  assert.equal(init.status, 200);
  assert.match(init.headers.get("content-type") ?? "", /application\/json/);
  assert.equal(init.headers.get("mcp-session-id"), null, "stateless: no session is handed out");
  assert.equal((await init.json()).result.serverInfo.name, "autonomo");
  // No session, so a fresh request can list the tools without an initialize before it.
  const list = await post({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  assert.equal(list.status, 200);
  assert.equal((await list.json()).result.tools.length, 9);
  // A paid call over HTTP: the payment in params._meta reaches the gateway, and the settlement comes back in _meta.
  const call = await post({
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: { name: "token_risk", arguments: { token: TOKEN }, _meta: { [PAYMENT_META]: PAYMENT } },
  });
  const { result } = await call.json();
  assert.equal(result.isError, undefined);
  assert.deepEqual(result._meta[PAYMENT_RESPONSE_META], SETTLED);
});

// ---------- x402 over MCP ----------

test("an unpaid paid tool answers with the gateway's price list, in the x402 MCP shape", async () => {
  const site = fakeSite();
  const client = await connect(site.doFetch);
  const result = await client.callTool({ name: "token_risk", arguments: { token: TOKEN } });
  assert.equal(result.isError, true);
  assert.deepEqual(result.structuredContent, REQUIRED);
  assert.deepEqual(JSON.parse((result.content as { text: string }[])[0].text), REQUIRED);
  const gateway = site.asked.find((a) => a.url.includes("/x/"));
  assert.equal(gateway?.url, `${ORIGIN}/x/token-risk/risk/${TOKEN}`);
  assert.equal(gateway?.headers.get("payment-signature"), null);
  assert.equal(gateway?.headers.get("x-autonomo-payer"), null);
});

test("a paid call forwards the payment to the gateway and returns the answer and the settlement", async () => {
  const site = fakeSite();
  const client = await connect(site.doFetch);
  const result = await client.callTool({ name: "token_risk", arguments: { token: TOKEN }, _meta: { [PAYMENT_META]: PAYMENT } });
  assert.equal(result.isError, undefined);
  assert.deepEqual(answer(result), { ok: true, path: `/x/token-risk/risk/${TOKEN}` });
  assert.deepEqual(result._meta?.[PAYMENT_RESPONSE_META], SETTLED);
  const sent = site.asked.find((a) => a.url.includes("/x/"))!.headers.get("payment-signature");
  assert.deepEqual(JSON.parse(Buffer.from(sent!, "base64").toString("utf8")), PAYMENT);
});

test("a failed API settles nothing and says so", async () => {
  const client = await connect(fakeSite({ upstream: 502 }).doFetch);
  const result = await client.callTool({ name: "token_risk", arguments: { token: TOKEN }, _meta: { [PAYMENT_META]: PAYMENT } });
  assert.equal(result.isError, true);
  assert.equal(result._meta?.[PAYMENT_RESPONSE_META], undefined);
  assert.match(answer(result), /answered 502: The API didn't answer\. Nothing was charged\./);
});

test("a payment the gateway refuses comes back as a price list with the reason", async () => {
  const client = await connect(fakeSite({ reject: true }).doFetch);
  const result = await client.callTool({ name: "token_risk", arguments: { token: TOKEN }, _meta: { [PAYMENT_META]: PAYMENT } });
  assert.equal(result.isError, true);
  assert.equal((result.structuredContent as { error: string }).error, "invalid_signature");
});

test("the holder price: payer is named to the gateway on the unpaid call and on the paid one", async () => {
  const site = fakeSite();
  const client = await connect(site.doFetch);
  const unpaid = await client.callTool({ name: "token_report", arguments: { token: TOKEN, payer: HOLDER } });
  assert.deepEqual(unpaid.structuredContent, HALVED);
  const price = answer(await client.callTool({ name: "get_price", arguments: { slug: "token-risk", path: `/risk/${TOKEN}`, payer: HOLDER } }));
  assert.equal(price.holderPrice, true);
  assert.equal(price.offers[0].amount, "0.005");
  await client.callTool({ name: "token_report", arguments: { token: TOKEN, payer: HOLDER }, _meta: { [PAYMENT_META]: PAYMENT } });
  const calls = site.asked.filter((a) => a.url.includes("/x/"));
  assert.ok(calls.length >= 3);
  for (const c of calls) assert.equal(c.headers.get("x-autonomo-payer"), HOLDER);
});

test("the named tools call their own API's path, with only the options given", async () => {
  const site = fakeSite();
  const client = await connect(site.doFetch);
  await client.callTool({ name: "token_report", arguments: { token: TOKEN, chain: "base", since: 1795000000 } });
  await client.callTool({ name: "holders_bundles", arguments: { token: TOKEN } });
  await client.callTool({ name: "dev_wallet", arguments: { token: TOKEN, depth: "basic" } });
  await client.callTool({ name: "dev_wallet", arguments: { token: TOKEN, depth: "full" } });
  await client.callTool({ name: "new_launches", arguments: { limit: 5 } });
  await client.callTool({ name: "new_launches", arguments: { min_holders: 3, group: false } });
  await client.callTool({ name: "new_launches", arguments: { group: true } });
  assert.deepEqual(
    site.asked.map((a) => a.url.slice(ORIGIN.length)),
    [
      `/x/token-report/report/${TOKEN}?chain=base&since=1795000000`,
      `/x/holders-bundles/holders/${TOKEN}`,
      `/x/dev-wallet/dev/${TOKEN}?depth=basic`,
      `/x/dev-wallet/dev/${TOKEN}`,
      "/x/new-launches/launches?limit=5",
      "/x/new-launches/launches?min_holders=3&group=0",
      "/x/new-launches/launches",
    ],
  );
});

test("bad inputs are refused before anything is asked of a gateway", async () => {
  const site = fakeSite();
  const client = await connect(site.doFetch);
  const tries: [string, Record<string, unknown>, RegExp][] = [
    ["token_risk", { token: "0x123" }, /40 hex/],
    ["token_risk", { token: TOKEN, payer: "me" }, /40 hex/],
    ["token_risk", { token: TOKEN, chain: "solana" }, /robinhood|base|Invalid/i],
    ["call_api", { slug: "token-risk", path: "/gas" }, /token-risk serves \/risk\/<token>/],
    ["call_api", { slug: "token-risk", path: "/../admin" }, /plain path/],
  ];
  for (const [name, args, message] of tries) {
    const result = await client.callTool({ name, arguments: args });
    assert.equal(result.isError, true, `${name} ${JSON.stringify(args)}`);
    assert.match(answer(result), message);
  }
  assert.equal(site.asked.length, 0);
});

test("call_api only reaches a listed API", async () => {
  const site = fakeSite();
  const client = await connect(site.doFetch);
  const result = await client.callTool({ name: "call_api", arguments: { slug: "not-listed", path: "/a" } });
  assert.match(answer(result), /No listed API has the slug not-listed/);
  assert.ok(!site.asked.some((a) => a.url.includes("/x/")));
  const listed = await client.callTool({ name: "call_api", arguments: { slug: "gas-now", path: "/gas" } });
  assert.deepEqual(listed.structuredContent, REQUIRED);
});

test("a payment that isn't a payload object is refused", async () => {
  const site = fakeSite();
  const client = await connect(site.doFetch);
  for (const bad of ["0xsig", ["a"], { big: "x".repeat(20_000) }]) {
    const result = await client.callTool({ name: "token_risk", arguments: { token: TOKEN }, _meta: { [PAYMENT_META]: bad } });
    assert.equal(result.isError, true);
    assert.match(answer(result), /x402\/payment/);
  }
  assert.ok(!site.asked.some((a) => a.headers.get("payment-signature")));
});

test("official paths: only the ones the API serves", () => {
  assert.doesNotThrow(() => checkOfficialPath("token-report", `/report/${TOKEN}?since=1`));
  assert.doesNotThrow(() => checkOfficialPath("safe-swap", "/swap/quote"));
  assert.doesNotThrow(() => checkOfficialPath("some-creator-api", "/anything/at/all"));
  assert.throws(() => checkOfficialPath("token-report", "/risk/0xabc"), /token-report serves \/report\/<token>/);
});

// ---------- One place decides how a call is paid ----------

test("allowance mode: an unpaid call is paid from the allowance, a call with an x402 payment still pays by x402", async () => {
  const site = fakeSite();
  const calls: string[] = [];
  const allowance: AllowancePayer = {
    call: async (slug, path) => (calls.push(`${slug} ${path}`), { content: [{ type: "text", text: JSON.stringify({ paidFrom: "allowance" }) }] }),
    status: async () => ({ left: "1" }),
  };
  const client = await connect(site.doFetch, allowance);
  const { tools } = await client.listTools();
  assert.ok(tools.some((t) => t.name === "allowance"));
  assert.deepEqual(answer(await client.callTool({ name: "token_risk", arguments: { token: TOKEN, chain: "base" } })), { paidFrom: "allowance" });
  assert.deepEqual(calls, [`token-risk /risk/${TOKEN}?chain=base`]);
  assert.ok(!site.asked.some((a) => a.url.includes("/x/")), "the allowance call doesn't go through the x402 gateway");
  const x402 = await client.callTool({ name: "token_risk", arguments: { token: TOKEN }, _meta: { [PAYMENT_META]: PAYMENT } });
  assert.deepEqual(x402._meta?.[PAYMENT_RESPONSE_META], SETTLED);
  assert.deepEqual(answer(await client.callTool({ name: "allowance", arguments: {} })), { left: "1" });
});

test("agent keys on: an unpaid call says where a key is made, under a price list that hasn't changed", async () => {
  const unpaid = async (keys: { badKey: boolean } | null) => {
    const result = await (await connect(fakeSite().doFetch, null, keys)).callTool({ name: "token_risk", arguments: { token: TOKEN } });
    return { result, content: result.content as { text: string }[] };
  };
  const off = await unpaid(null);
  assert.equal(off.content.length, 1, "keys off: nothing is added");

  const none = await unpaid({ badKey: false });
  assert.equal(none.result.isError, true);
  assert.deepEqual(none.result.structuredContent, REQUIRED);
  assert.deepEqual(JSON.parse(none.content[0].text), REQUIRED);
  assert.equal(none.content.length, 2);
  assert.match(none.content[1].text, new RegExp(`${ORIGIN}/mcp/allowance`));
  assert.match(none.content[1].text, /Nothing was charged/);

  const bad = await unpaid({ badKey: true });
  assert.deepEqual(bad.result.structuredContent, REQUIRED);
  assert.match(bad.content[1].text, /isn't an Autonomo agent key/);
  assert.match(bad.content[1].text, new RegExp(`${ORIGIN}/mcp/allowance`));
});

test("agent keys on: a paid answer, a refused payment and a free tool get no note", async () => {
  const pay = { name: "token_risk", arguments: { token: TOKEN }, _meta: { [PAYMENT_META]: PAYMENT } };
  const paid = await (await connect(fakeSite().doFetch, null, { badKey: true })).callTool(pay);
  assert.equal((paid.content as unknown[]).length, 1);
  const refused = await (await connect(fakeSite({ reject: true }).doFetch, null, { badKey: false })).callTool(pay);
  assert.equal((refused.content as unknown[]).length, 1);
  const free = await (await connect(fakeSite().doFetch, null, { badKey: true })).callTool({ name: "find_apis", arguments: {} });
  assert.equal((free.content as unknown[]).length, 1);
});

test("the instructions name the key page only while keys are on and the client came without one", async () => {
  const says = async (allowance: AllowancePayer | null, keys: { badKey: boolean } | null) => /\/mcp\/allowance/.test((await connect(fakeSite().doFetch, allowance, keys)).getInstructions() ?? "");
  const payer = { call: async () => ({ content: [] }), status: async () => ({}) } as unknown as AllowancePayer;
  assert.deepEqual([await says(null, null), await says(null, { badKey: false }), await says(payer, { badKey: false })], [false, true, false]);
});

test("the Claude Code command carries the whole key, in quotes, after the address", () => {
  const key = `0x${"a".repeat(40)}.${"b".repeat(64)}`;
  assert.equal(key.length, 107, "the length the bad-key note gives");
  assert.equal(claudeCodeAddWithKey(key), `claude mcp add --scope user --transport http autonomo https://autonomo.fun/mcp --header "Authorization: Bearer ${key}"`);
});

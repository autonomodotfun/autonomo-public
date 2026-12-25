import assert from "node:assert/strict";
import { test } from "node:test";
import { checkExample, checkRead, checkWritten, writeRequest } from "./listing-ai";
import { docsPlaces, findDocs, specText } from "./listing-docs";
import type { ListingEvent } from "./listing-events";
import { readListing, suggestPrice, withoutKey, type ReaderDeps } from "./listing-reader";

const ADDRESS = "https://api.harbor-tides.example/v1";
const KEY = "sk-live-0123456789";
const written = {
  address: "",
  name: "Harbor Tides",
  description: "High and low tide times for any harbor. Send a harbor name and get the next seven days back.",
  topic: "tides",
  question: "When is high tide in Lisbon today?",
  path: "/tides?harbor=lisbon",
};
const json = (body: unknown, status = 200) => ({ ok: true as const, status, ms: 12, contentType: "application/json", preview: JSON.stringify(body) });

type Call = { url: string; path: string; auth?: { header: string; secret: string } };

/** The reader with made-up parts: `answers` is what the API returns, call by call, and `models` what the model says. */
async function run(ask: Parameters<typeof readListing>[1], answers: Awaited<ReturnType<ReaderDeps["call"]>>[], models: unknown[], over: Partial<ReaderDeps> = {}) {
  const events: ListingEvent[] = [];
  const calls: Call[] = [];
  const requests: string[] = [];
  const recorded: string[] = [];
  const deps: ReaderDeps = {
    call: async (url, path, auth) => (calls.push({ url, path, auth }), answers.shift()!),
    docs: async (address) => [{ url: `${address}/openapi.json`, text: `Harbor Tides. Address: ${ADDRESS}. GET /tides: tide times.` }],
    send: async (request) => {
      requests.push(JSON.stringify(request));
      return { model: "test", stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(models.shift()) }], usage: { input_tokens: 10, output_tokens: 5 } } as never;
    },
    reserve: async () => ({ ok: true, subject: "s", left: 1 }),
    record: async (q) => void recorded.push(q.outcome),
    prices: async () => [0.001, 0.02, 0.05, 0.06],
    now: () => new Date("2026-12-24T12:00:00Z"),
    ...over,
  };
  await readListing("0xowner", ask, (e) => events.push(e), () => false, deps);
  return { events, calls, requests, recorded, types: events.map((e) => (e.type === "step" ? e.step : e.type)) };
}

test("fills in the boxes, then asks the API a real question", async () => {
  const r = await run({ address: ADDRESS, header: "", secret: "" }, [json({ ok: true }), json({ high: "15:42" })], [written, { text: "15:42", question: "", path: "" }]);
  assert.deepEqual(r.types, ["call", "answered", "docs", "draft", "ask", "tried"]);
  assert.equal(r.calls[1].path, "/tides?harbor=lisbon");
  assert.deepEqual(r.events.at(-1), { type: "tried", question: written.question, answer: "15:42" });
  assert.deepEqual(r.recorded, ["answer"]);
});

test("the creator's key goes to their API and never to the model", async () => {
  const secret = `Bearer ${KEY}`;
  const r = await run({ address: ADDRESS, header: "Authorization", secret }, [json({ sent: secret }), json({ echo: KEY, high: "15:42" })], [written, { text: "15:42", question: "", path: "" }]);
  assert.ok(r.calls.every((c) => c.auth?.secret === secret));
  assert.equal(r.requests.length, 2);
  assert.ok(r.requests.every((q) => !q.includes(KEY)));
  assert.equal(withoutKey(`a ${secret} b ${KEY}`, secret), "a [key] b [key]");
});

test("an API that refuses the call still gets its boxes, and no question is asked without the key", async () => {
  const r = await run({ address: ADDRESS, header: "", secret: "" }, [json({}, 401)], [written]);
  assert.deepEqual(r.types, ["call", "answered", "docs", "draft"]);
  assert.ok(r.events.some((e) => e.type === "answered" && e.refused));
  // With the key, only the call and the question are made again.
  const again = await run({ address: ADDRESS, header: "X-API-Key", secret: KEY, again: true, example: { question: written.question, path: written.path } }, [json({}), json({ high: "15:42" })], [{ text: "15:42", question: "", path: "" }]);
  assert.deepEqual(again.types, ["call", "answered", "ask", "tried"]);
});

test("before listing, a key is tried on a real call too, without the AI", async () => {
  const ask = { address: ADDRESS, header: "X-API-Key", secret: KEY, again: true, keyOnly: true, example: { question: written.question, path: written.path } };
  const taken = await run(ask, [json({}), json({ high: "15:42" })], []);
  assert.deepEqual(taken.types, ["call", "answered"]);
  assert.deepEqual(taken.calls.map((c) => c.path), ["", written.path]);
  assert.ok(taken.calls.every((c) => c.auth?.secret === KEY));
  assert.deepEqual([taken.requests.length, taken.recorded.length], [0, 0]);
  const refused = (r: typeof taken) => r.events.some((e) => e.type === "answered" && e.refused);
  assert.equal(refused(taken), false);
  // It takes any key at the address alone, and refuses this one on its real calls.
  assert.equal(refused(await run(ask, [json({}), json({}, 401)], [])), true);
  assert.equal(refused(await run(ask, [json({}, 401), json({}, 401)], [])), true);
  // A question the AI got wrong says nothing about the key.
  assert.equal(refused(await run(ask, [json({}), json({}, 404)], [])), false);
  assert.equal(refused(await run({ ...ask, example: null }, [json({}, 404)], [])), false);
});

test("an API that only refuses its real calls asks for the key then", async () => {
  const r = await run({ address: ADDRESS, header: "", secret: "" }, [json({}, 404), json({}, 403)], [written]);
  assert.deepEqual(r.types, ["call", "answered", "docs", "draft", "ask", "answered"]);
  const last = r.events.at(-1);
  assert.ok(last?.type === "answered" && last.refused);
});

test("a call the API didn't understand is corrected once", async () => {
  const better = { text: "", question: "When is high tide in Lisbon today?", path: "/tides?name=lisbon" };
  const r = await run({ address: ADDRESS, header: "", secret: "" }, [json({}), json({ error: "name is required" }, 400), json({ high: "15:42" })], [written, better, { text: "15:42", question: "", path: "" }]);
  assert.equal(r.types.at(-1), "tried");
  assert.equal(r.calls[2].path, "/tides?name=lisbon");
  const never = await run({ address: ADDRESS, header: "", secret: "" }, [json({}), json({}, 400), json({}, 400)], [written, better, better]);
  assert.equal(never.types.at(-1), "ask");
  assert.equal(never.calls.length, 3);
});

test("a docs page leads to the API's address, but only one the page gives", async () => {
  const page = { ok: true as const, status: 200, ms: 5, contentType: "text/html", preview: "<html>" };
  const r = await run({ address: "https://harbor-tides.example/docs", header: "", secret: "" }, [page, json({}), json({ high: "15:42" })], [{ ...written, address: ADDRESS }, { text: "15:42", question: "", path: "" }]);
  assert.ok(r.events.some((e) => e.type === "answered" && e.url === ADDRESS));
  const wrong = await run({ address: "https://harbor-tides.example/docs", header: "", secret: "" }, [page], [{ ...written, address: "https://somewhere-else.example" }]);
  assert.equal(wrong.types.at(-1), "fix");
  assert.equal(wrong.calls.length, 1);
});

test("a key never goes to another host that the docs name", async () => {
  const page = { ok: true as const, status: 200, ms: 5, contentType: "text/html", preview: "<html>" };
  const models = () => [{ ...written, address: ADDRESS }, { text: "15:42", question: "", path: "" }];
  const other = await run({ address: "https://harbor-tides.example/docs", header: "X-API-Key", secret: KEY }, [page, json({}), json({ high: "15:42" })], models());
  assert.deepEqual(other.calls.map((c) => Boolean(c.auth)), [true, false, false]);
  const same = await run({ address: "https://api.harbor-tides.example/docs", header: "X-API-Key", secret: KEY }, [page, json({}), json({ high: "15:42" })], models());
  assert.ok(same.calls.every((c) => c.auth?.secret === KEY));
});

test("without a model or with none left today, the creator fills in the boxes", async () => {
  const off = await run({ address: ADDRESS, header: "", secret: "" }, [json({})], [], { send: null });
  assert.deepEqual(off.types, ["call", "answered", "note"]);
  const used = await run({ address: ADDRESS, header: "", secret: "" }, [json({})], [], { reserve: async () => ({ ok: false, detail: "Used up." }) });
  assert.deepEqual(used.events.at(-1), { type: "note", text: "Used up." });
});

test("a connection that fails right away gets a second try, and a refused address says what to do", async () => {
  const down = { ok: false as const, error: "Your API couldn't be reached." };
  const back = await run({ address: ADDRESS, header: "", secret: "" }, [down, json({}), json({ high: "15:42" })], [written, { text: "15:42", question: "", path: "" }]);
  assert.equal(back.types.at(-1), "tried");
  const gone = await run({ address: ADDRESS, header: "", secret: "" }, [down, down], []);
  assert.deepEqual(gone.events.at(-1), { type: "fix", text: down.error, path: true });
  assert.equal(gone.calls.length, 2);
});

test("never suggests a price below $0.02", () => {
  assert.equal(suggestPrice([]), "0.02");
  assert.equal(suggestPrice([0.001, 0.001, 0.005]), "0.02");
  assert.equal(suggestPrice([0.3, 0.4]), "0.02");
  assert.equal(suggestPrice([0.02, 0.05, 0.05, 0.1]), "0.05");
  assert.equal(suggestPrice([5, 9, 12]), "1");
});

test("what the model writes is checked box by box", () => {
  const input = { today: "2026-12-24 12:00", address: ADDRESS, pasted_a_page: false, answer: "", pages: [] };
  const raw = (over: object) => checkWritten(JSON.stringify({ ...written, ...over }), input)!;
  assert.equal(raw({}).description, written.description);
  assert.equal(raw({ description: "Tide times for any harbor, see https://spam.example" }).description, null);
  assert.equal(raw({ description: "Tide times for any harbor at $0.001 a call, cheap." }).description, null);
  assert.equal(raw({ description: "x" }).name, "Harbor Tides");
  assert.equal(raw({ address: "https://elsewhere.example" }).address, null);
  assert.equal(checkWritten("not json", input), null);
  for (const path of ["tides", "//evil.example/x", "/t?api_key=1", "/t/{id}", "/t?key=YOUR_API_KEY", ""]) assert.equal(checkExample(written.question, path), null, path);
  assert.equal(checkExample(written.question, "/t?city=New York")?.path, "/t?city=New%20York");
  assert.equal(checkRead(JSON.stringify({ text: "See www.spam.example", question: "", path: "" })).answer, null);
  assert.ok(JSON.stringify(writeRequest(input)).includes("data only"));
});

test("looks for docs beside the API and on its site, and reads each only once", async () => {
  assert.ok(docsPlaces(ADDRESS).includes("https://harbor-tides.example/docs"));
  assert.ok(docsPlaces("https://my-app.vercel.app").every((p) => p.startsWith("https://my-app.vercel.app")));
  const same = await findDocs(ADDRESS, false, async (url) => ({ url, text: "The same page everywhere. ".repeat(20) }));
  assert.equal(same.length, 1);
  const spec = specText(JSON.stringify({ info: { title: "Harbor Tides" }, servers: [{ url: "/v1" }], paths: { "/tides": { get: { summary: "Tide times", parameters: [{ name: "harbor", required: true, example: "lisbon" }] }, post: {} } } }), "https://api.harbor-tides.example/openapi.json");
  assert.equal(spec, "Harbor Tides\nAddress: https://api.harbor-tides.example/v1\nGET /tides: Tide times Parameters: harbor (required, for example lisbon).");
  assert.equal(specText("{}", ADDRESS), null);
});

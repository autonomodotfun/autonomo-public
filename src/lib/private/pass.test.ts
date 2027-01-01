// Private calls, end to end with real zero-knowledge proofs: the buyer's side makes them with the same files the browser
// loads (public/private), and the server's side checks them, on a real Postgres in memory (PGlite) with every migration
// applied. Only the chain and the API are stand-ins. No network.
// Run: npx tsx --conditions=react-server --import ./scripts/test-setup.mjs --test src/lib/private/pass.test.ts

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { sql } from "drizzle-orm";
import { recoverTypedDataAddress } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { schema, type DB } from "@/db";
import type { Gateway } from "@/db/schema";
import { askPrivately, creditsLeft, type PassState } from "@/lib/private/pass-ask";
import { passHome, signHolder } from "@/lib/private/pass-chain";
import { commitmentOf, makeCall, newSecret, packProof, pickCredits, readSecret, secretText, type Prove } from "@/lib/private/pass-client";
import { CREDITS_HEADER, passCredits, privateCall, type PrivateDeps } from "@/lib/private/pass-gateway";
import { passList } from "@/lib/private/pass-list";
import { creditScope, creditsFor, FIELD, HOLDER_TYPES, PASS_CREDITS, passDomain, questionMessage, readCallBody, type PassHome, type PrivateCallBody } from "@/lib/private/pass-rules";
import { countCall, holdCredits, releaseCredits, spendCredits } from "@/lib/private/pass-store";
import { PassRoots, passPlace } from "@/lib/private/pass-tree";
import { verifyCredit, verifyGroth16 } from "@/lib/private/pass-verify";
import { blankPg } from "../../../scripts/test-pg.mjs";

const HOME: PassHome = { chainId: 4663, contract: "0x00000000000000000000000000000000000000aa" };
const TOKEN = "0x000000000000000000000000000000000000dead";
const RISK = { api: "token-risk", path: `/risk/${TOKEN}`, query: "" };
const REPORT = { api: "token-report", path: `/report/${TOKEN}`, query: "" };

// ---------- the prover the browser uses ----------

(globalThis as { self?: unknown }).self ??= globalThis;
vm.runInThisContext(readFileSync("public/private/snarkjs-0.8.1.min.js", "utf8"));
const snarkjs = (globalThis as unknown as { snarkjs: { groth16: Record<string, (...a: unknown[]) => Promise<never>> } }).snarkjs;
const [wasm, zkey] = ["wasm", "zkey"].map((x) => new Uint8Array(readFileSync(`public/private/semaphore-16.${x}`)));
const prove: Prove = async (input) => {
  const r = (await snarkjs.groth16.fullProve(input, wasm, zkey, undefined, undefined, { singleThread: true })) as { proof: never; publicSignals: string[] };
  return { points: packProof(r.proof), values: r.publicSignals };
};

// ---------- a list of passes, an API and a database ----------

const mine = newSecret();
const other = newSecret();
/** For the test that uses up a pass. */
const own = newSecret();
const LIST = [commitmentOf(newSecret()), commitmentOf(mine), commitmentOf(own), commitmentOf(other), commitmentOf(newSecret())];

let database: Promise<DB> | undefined;
const testDb = () =>
  (database ??= (async () => {
    const db = drizzle(blankPg(), { schema });
    await migrate(db, { migrationsFolder: "drizzle" });
    return db as unknown as DB;
  })());
type Rows = { execute: (q: unknown) => Promise<{ rows: Record<string, unknown>[] }> };
const rows = async (q: unknown) => (await ((await testDb()) as unknown as Rows).execute(q)).rows;
/** Which of these credits are spent or held. */
const goneAmong = async (nullifiers: string[]) => {
  const all = (await rows(sql`select nullifier from pass_spends`)).map((r) => String(r.nullifier));
  return nullifiers.filter((n) => all.includes(n));
};

const api = (slug: string, priceUsd = "0.03", over: Partial<Gateway> = {}) =>
  ({ id: 1, slug, name: slug, owner: "official", status: "active", priceUsd, upstreamUrl: "https://tools.autonomo.fun/v1", ...over }) as unknown as Gateway;

const APIS: Record<string, Gateway> = {
  "token-risk": api("token-risk"),
  "token-report": api("token-report", "0.2"),
  "gas-now": api("gas-now", "0.01"),
  "safe-swap": api("safe-swap", "0.03", { status: "paused" }),
  creators: api("creators", "0.03", { owner: "someone" }),
};

function setup(over: Partial<PrivateDeps> = {}) {
  const asked: { url: string; headers: string[]; method: string }[] = [];
  const list = passList({ count: async () => LIST.length, commitments: async (from, max) => LIST.slice(from, from + max) });
  const deps: PrivateDeps = {
    home: HOME,
    db: testDb,
    gateway: async (slug) => APIS[slug] ?? null,
    official: (g) => g.owner === "official",
    forward: async (_g, request) => {
      asked.push({ url: request.url, headers: [...request.headers.keys()], method: request.method });
      return Response.json({ light: "green" });
    },
    rootAt: (n) => list.rootAt(n),
    ...over,
  };
  return { deps, asked };
}
let visitor = 0;
const send = (body: unknown, deps: PrivateDeps, headers: Record<string, string> = {}) =>
  privateCall(
    new Request("https://autonomo.fun/api/private/call", {
      method: "POST",
      headers: { "x-forwarded-for": `198.51.100.${++visitor % 250}`, ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
    deps,
  );
let nextCredit = 0;
const call = (question = RISK, credits = [nextCredit++], secret = mine, list = LIST) => makeCall({ home: HOME, secret, list, question, credits, prove });

// ---------- the rules ----------

test("a credit is two cents of list price, and an API over ten credits isn't sold", () => {
  for (const [price, credits] of [["0.01", 1], ["0.02", 1], ["0.03", 1], ["0.04", 2], ["0.05", 2], ["0.20", 10], [0.2, 10], ["0.219999", 10], ["0.22", null], ["0", null], ["-1", null], ["1e3", null], ["", null]] as const) {
    assert.equal(creditsFor(price), credits, String(price));
  }
});

test("each credit has its own scope, and it changes with the contract and the chain", () => {
  const scopes = new Set(Array.from({ length: PASS_CREDITS }, (_, i) => creditScope(HOME, i)));
  assert.equal(scopes.size, PASS_CREDITS);
  assert.ok([...scopes].every((s) => s < FIELD));
  assert.ok(!scopes.has(creditScope({ ...HOME, chainId: 1 }, 0)));
  assert.ok(!scopes.has(creditScope({ ...HOME, contract: "0x00000000000000000000000000000000000000ab" }, 0)));
  for (const c of [-1, PASS_CREDITS, 1.5, NaN]) assert.throws(() => creditScope(HOME, c));
});

test("the parts of a question can't run into each other", () => {
  const m = (api: string, path: string, query: string) => questionMessage(HOME, { api, path, query });
  assert.notEqual(m("a", "/b", "c"), m("a", "/bc", ""));
  assert.notEqual(m("a", "/b", "c"), m("a/", "b", "c"));
  assert.equal(m("a", "/b", "c"), m("a", "/b", "c"));
});

test("a body has one valid form", () => {
  const proof = { credit: 0, nullifier: "5", points: Array(8).fill("1") };
  const good = { v: 1, ...RISK, count: 5, proofs: [proof] };
  assert.equal(readCallBody(good).ok, true);
  const bad: unknown[] = [
    null, [], "x", { ...good, v: 2 }, { ...good, wallet: "0x1" }, { ...good, api: "../x" }, { ...good, path: "risk" }, { ...good, path: "/a/../b" }, { ...good, path: "/a/%2e%2e/b" },
    { ...good, path: "/a?b=1" }, { ...good, query: "a=1#x" }, { ...good, query: "a b" }, { ...good, query: 1 }, { ...good, count: 0 }, { ...good, count: 1.5 }, { ...good, count: 65537 }, { ...good, count: "5" },
    { ...good, proofs: [] }, { ...good, proofs: [null] }, { ...good, proofs: [proof, proof] }, { ...good, proofs: [proof, { ...proof, nullifier: "6" }] }, { ...good, proofs: [proof, { ...proof, credit: 1 }] },
    { ...good, proofs: Array.from({ length: 11 }, (_, i) => ({ ...proof, credit: i, nullifier: String(i + 1) })) },
    { ...good, proofs: [{ ...proof, credit: 100 }] }, { ...good, proofs: [{ ...proof, credit: -1 }] }, { ...good, proofs: [{ ...proof, points: Array(7).fill("1") }] },
    // Other ways to write the same number, which would each look like a new credit.
    ...["05", "+5", "-5", "0x5", " 5", "5.0", "5e0", (5n + FIELD).toString(), FIELD.toString(), "", 5].map((nullifier) => ({ ...good, proofs: [{ ...proof, nullifier }] })),
  ];
  bad.forEach((b, i) => assert.equal(readCallBody(b).ok, false, `case ${i}: ${JSON.stringify(b)}`));
});

// ---------- the buyer's side ----------

test("a secret is saved as text and read back, and nothing else is taken for one", () => {
  const s = newSecret();
  assert.equal(readSecret(secretText(s)), s);
  assert.equal(readSecret(` ${secretText(s)}\n`), s);
  for (const t of ["", "autonomo-pass-1:", secretText(0n), secretText(s).slice(0, -1), secretText(s) + "0", `autonomo-pass-1:${"f".repeat(64)}`]) assert.equal(readSecret(t), null, t);
  assert.throws(() => newSecret((n) => new Uint8Array(n)));
});

test("credits are picked at random among those left, never one twice", () => {
  const used = new Set<number>();
  const first: number[] = [];
  for (let i = 0; i < 10; i++) {
    const got = pickCredits(used, 10)!;
    first.push(got[0]);
    for (const c of got) {
      assert.ok(!used.has(c) && c >= 0 && c < PASS_CREDITS);
      used.add(c);
    }
  }
  assert.equal(used.size, PASS_CREDITS);
  assert.notDeepEqual(first, [...first].sort((a, b) => a - b));
  assert.equal(pickCredits(used, 1), null);
  assert.equal(pickCredits(Array.from({ length: 95 }, (_, i) => i), 6), null);
  assert.throws(() => pickCredits([], 11));
  // The ones already shown with a failed call come last.
  const most = Array.from({ length: 97 }, (_, i) => i).filter((i) => i !== 3 && i !== 4);
  assert.deepEqual(pickCredits(most, 3, { last: [3, 4] })!.sort((a, b) => a - b), [97, 98, 99].slice(0, 3));
  assert.deepEqual(new Set(pickCredits(most, 5, { last: [3, 4] })), new Set([3, 4, 97, 98, 99]));
});

test("a place in the tree and the roots kept by the server agree at every length", () => {
  const leaves = Array.from({ length: 40 }, (_, i) => BigInt(i + 1));
  const roots = new PassRoots();
  leaves.forEach((l, i) => {
    roots.add(l);
    for (let at = 0; at <= i; at++) assert.equal(passPlace(leaves.slice(0, i + 1), at).root, roots.at(i + 1), `${at} of ${i + 1}`);
  });
  assert.equal(roots.at(0), null);
  assert.equal(roots.at(41), null);
  // What Semaphore's own packages give (@semaphore-protocol/group and identity 4.14.5).
  assert.equal(roots.at(3), 13816780880028945690020260331303642730075999758909899334839547418969502592169n);
  assert.equal(roots.at(5), 11512324111804726054755717642058292259866309947044530224809882918003853859592n);
  assert.equal(commitmentOf(1103763444026388539264611700176762434436169732338214192867992762341266901789n), 7804833832672395882515812472427450719852808741376932307908139961768701852401n);
  for (const bad of [0n, FIELD, -1n]) assert.throws(() => new PassRoots().add(bad));
  assert.throws(() => passPlace(leaves, 40));
  assert.throws(() => passPlace(leaves, -1));
});

test("a secret that isn't in the list makes no call", async () => {
  await assert.rejects(call(RISK, [90], newSecret()), /isn't in the list/);
});

test("a prover that answers for something else is caught before a credit goes out", async () => {
  for (const at of [0, 1, 2, 3]) {
    const lying: Prove = async () => ({ points: Array(8).fill("1"), values: (await honest).map((v, i) => (i === at ? "9" : v)) });
    await assert.rejects(makeCall({ home: HOME, secret: mine, list: LIST, question: RISK, credits: [91], prove: lying }), /doesn't match/, `value ${at}`);
  }
});
const honest = (async () => {
  let values: string[] = [];
  await makeCall({ home: HOME, secret: mine, list: LIST, question: RISK, credits: [91], prove: async (i) => prove(i).then((r) => ((values = r.values), r)) });
  return values;
})();

// ---------- proofs ----------

test("a proof holds for its question, credit, list, contract and chain, and for nothing else", async () => {
  const c = await call(RISK, [92]);
  const roots = new PassRoots();
  LIST.forEach((l) => roots.add(l));
  const root = roots.at(5)!;
  const [p] = c.proofs;
  assert.equal(verifyCredit(HOME, root, RISK, p), true);
  assert.equal(verifyCredit(HOME, root, { ...RISK, path: "/risk/0x1" }, p), false);
  assert.equal(verifyCredit(HOME, root, { ...RISK, query: "a=1" }, p), false);
  assert.equal(verifyCredit(HOME, root, { ...RISK, api: "gas-now" }, p), false);
  assert.equal(verifyCredit(HOME, root, RISK, { ...p, credit: 93 }), false);
  assert.equal(verifyCredit(HOME, roots.at(4)!, RISK, p), false);
  assert.equal(verifyCredit({ ...HOME, chainId: 1 }, root, RISK, p), false);
  assert.equal(verifyCredit({ ...HOME, contract: "0x00000000000000000000000000000000000000ab" }, root, RISK, p), false);
  assert.equal(verifyCredit(HOME, root, RISK, { ...p, nullifier: (BigInt(p.nullifier) + 1n).toString() }), false);
  // The number plus the field is the same number to the curve: it must not count as another credit.
  assert.equal(verifyCredit(HOME, root, RISK, { ...p, nullifier: (BigInt(p.nullifier) + FIELD).toString() }), false);
  for (let i = 0; i < 8; i++) {
    const points = p.points.map((v, k) => (k === i ? (BigInt(v) + 1n).toString() : v));
    assert.equal(verifyCredit(HOME, root, RISK, { ...p, points }), false, `point ${i}`);
  }
  assert.equal(verifyCredit(HOME, root, RISK, { ...p, points: Array(8).fill("0") }), false);
  assert.equal(verifyGroth16(p.points, [root]), false);
  assert.equal(verifyGroth16(p.points.slice(1), [root, 1n, 1n, 1n]), false);

  // The same answers as snarkjs, on this proof and on damaged ones.
  const key = JSON.parse(readFileSync("src/lib/private/vkey-16.json", "utf8"));
  const values = [root, BigInt(p.nullifier), questionMessage(HOME, RISK), creditScope(HOME, p.credit)];
  for (let i = -1; i < 4; i++) {
    const v = values.map((x, k) => (k === i ? x + 1n : x));
    const q = p.points;
    const theirs = await snarkjs.groth16.verify(key, v.map(String), { protocol: "groth16", curve: "bn128", pi_a: [q[0], q[1], "1"], pi_b: [[q[3], q[2]], [q[5], q[4]], ["1", "0"]], pi_c: [q[6], q[7], "1"] });
    assert.equal(verifyGroth16(q, v), theirs);
    assert.equal(theirs, i === -1);
  }
});

test("another pass's credits, and the same pass's other credits, share nothing visible", async () => {
  const [a, b, c] = [await call(RISK, [94]), await call(RISK, [94], other), await call(RISK, [95])];
  assert.equal(new Set([a, b, c].map((x) => x.proofs[0].nullifier)).size, 3);
  // The commitment, the secret and the place in the list are nowhere in what is sent.
  const sent = JSON.stringify(a);
  for (const secret of [mine.toString(), mine.toString(16), commitmentOf(mine).toString(), "secret", "index", "siblings"]) assert.ok(!sent.includes(secret));
  // The same credit for the same question proves differently each time: only its nullifier says it is the same.
  const again = await call(RISK, [94]);
  assert.equal(again.proofs[0].nullifier, a.proofs[0].nullifier);
  assert.notDeepEqual(again.proofs[0].points, a.proofs[0].points);
});

// ---------- calls ----------

test("a call is answered once per credit, and the API learns nothing of the caller", async () => {
  const { deps, asked } = setup();
  const body = await call({ api: "gas-now", path: "/gas", query: "unit=gwei" });
  const res = await send(body, deps, { "user-agent": "someone/1.0", "x-real-ip": "203.0.113.9", referer: "https://x.com" });
  assert.equal(res.status, 200, await res.clone().text());
  assert.deepEqual(await res.json(), { light: "green" });
  assert.equal(res.headers.get(CREDITS_HEADER), "spent");
  assert.equal(res.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(asked, [{ url: "https://private.invalid/gas?unit=gwei", headers: ["accept"], method: "GET" }]);

  const again = await send(body, deps);
  assert.equal(again.status, 409);
  assert.deepEqual((await again.json()).used, [body.proofs[0].credit]);
  // The same credit with a fresh proof and another question: still used.
  assert.equal((await send(await call(RISK, [body.proofs[0].credit]), deps)).status, 409);
  assert.equal(asked.length, 1);
});

test("what the database keeps of a call says neither who, nor what, nor when", async () => {
  const { deps } = setup();
  const body = await call();
  assert.equal((await send(body, deps)).status, 200);
  assert.deepEqual(await rows(sql`select * from pass_spends where nullifier = ${body.proofs[0].nullifier}`), [{ nullifier: body.proofs[0].nullifier, hold: null, held_at: null }]);
  const usage = await rows(sql`select * from pass_usage`);
  assert.ok(usage.length > 0 && usage.every((r) => Object.keys(r).sort().join() === "api,calls,credits,day"));
  // No other table was written to.
  for (const t of ["gateway_calls", "quota_calls", "call_feedback"]) assert.equal((await rows(sql.raw(`select count(*)::int as n from ${t}`)))[0].n, 0, t);
});

test("nothing about a call reaches the log, even when everything breaks", async () => {
  const real = console.error;
  const said: string[] = [];
  console.error = (...a: unknown[]) => void said.push(a.map(String).join(" "));
  try {
    const leaky = () => {
      throw new Error(`failed at /risk/${TOKEN} for 198.51.100.7`);
    };
    const body = await call();
    for (const over of [{ forward: leaky }, { db: leaky }, { rootAt: leaky }, { gateway: leaky }] as unknown as Partial<PrivateDeps>[]) {
      const res = await send(body, setup(over).deps);
      assert.ok(res.status >= 500);
      assert.equal(res.headers.get(CREDITS_HEADER), "kept");
      assert.ok(!(await res.text()).includes(TOKEN));
    }
    assert.ok(said.length >= 4);
    assert.ok(said.every((s) => !s.includes(TOKEN) && !s.includes("198.51") && !s.includes(body.proofs[0].nullifier)), said.join("\n"));
    // And the credit still works.
    assert.equal((await send(body, setup().deps)).status, 200);
  } finally {
    console.error = real;
  }
});

test("a dearer call takes all its credits or none", async () => {
  const { deps, asked } = setup();
  const short = await send(await call(REPORT, [40]), deps);
  assert.equal(short.status, 402);
  assert.equal((await short.json()).credits, 10);
  // Too many for a cheap one is refused too, rather than spent for nothing.
  assert.equal((await send(await call(RISK, [40, 41]), deps)).status, 402);

  assert.equal((await send(await call(RISK, [45]), deps)).status, 200);
  const ten = await call(REPORT, [40, 41, 42, 43, 44, 45, 46, 47, 48, 49]);
  const res = await send(ten, deps);
  assert.equal(res.status, 409);
  assert.deepEqual((await res.json()).used, [45]);
  assert.deepEqual(await goneAmong(ten.proofs.filter((p) => p.credit !== 45).map((p) => p.nullifier)), [], "the nine others are free again");
  assert.equal(asked.length, 1);
});

test("a Token Report comes with its ticket, and nothing else does or changes", async () => {
  const asked: string[] = [];
  const ticket = (answer: string) => (asked.push(answer), "a.b");
  const ten = (from: number) => Array.from({ length: 10 }, (_, i) => from + i);
  const res = await send(await call(REPORT, ten(50)), setup({ ticket }).deps);
  assert.deepEqual([res.status, await res.json(), res.headers.get(CREDITS_HEADER), res.headers.get("cache-control")], [200, { light: "green", share_ticket: "a.b" }, "spent", "private, no-store"]);
  assert.deepEqual(asked, ['{"light":"green"}']);
  // Not another API's answer, and not a refusal.
  assert.deepEqual(await (await send(await call(), setup({ ticket }).deps)).json(), { light: "green" });
  assert.deepEqual(await (await send(await call(REPORT, ten(60)), setup({ ticket, forward: async () => Response.json({ error: "x" }, { status: 404 }) }).deps)).json(), { error: "x" });
  assert.equal(asked.length, 1);
  // It is paid for: a ticket that can't be made never costs the reader the report. What broke isn't in the log.
  const real = console.error;
  const said: string[] = [];
  console.error = (...x: unknown[]) => void said.push(x.map(String).join(" "));
  try {
    const broken = await send(await call(REPORT, ten(60)), setup({ ticket: () => { throw new Error(TOKEN); } }).deps);
    assert.deepEqual([broken.status, await broken.json()], [200, { light: "green" }]);
    const none = await send(await call(REPORT, ten(70)), setup({ ticket: () => null }).deps);
    assert.deepEqual(await none.json(), { light: "green" });
    const cut = await send(await call(REPORT, ten(80)), setup({ ticket, forward: async () => new Response(new ReadableStream({ start: (c) => c.error(new Error(TOKEN)) }), { status: 200 }) }).deps);
    assert.deepEqual([cut.status, cut.headers.get(CREDITS_HEADER)], [502, "spent"]);
    assert.ok(said.length === 2 && said.every((x) => !x.includes(TOKEN)), said.join("\n"));
  } finally {
    console.error = real;
  }
});

test("when the API fails the credit is kept, and works again", async () => {
  const failing = setup({ forward: async () => Response.json({ error: "no such token" }, { status: 404 }) });
  const body = await call();
  const res = await send(body, failing.deps);
  assert.equal(res.status, 404);
  assert.equal(res.headers.get(CREDITS_HEADER), "kept");
  assert.equal((await send(body, setup().deps)).status, 200);
  assert.equal((await send(body, setup().deps)).status, 409);
});

test("twenty copies of a call at once are answered once", async () => {
  const { deps, asked } = setup();
  const body = await call();
  const all = await Promise.all(Array.from({ length: 20 }, () => send(body, deps)));
  assert.equal(all.filter((r) => r.status === 200).length, 1);
  assert.equal(all.filter((r) => r.status === 409).length, 19);
  assert.equal(asked.length, 1);
});

test("a proof caught on its way can't be used for another question", async () => {
  const { deps, asked } = setup();
  const body = await call();
  assert.equal((await send({ ...body, path: "/risk/0x0000000000000000000000000000000000000001" }, deps)).status, 402);
  assert.equal((await send({ ...body, api: "gas-now", path: "/gas" }, deps)).status, 402);
  assert.equal((await send({ ...body, query: "x=1" }, deps)).status, 402);
  assert.equal((await send({ ...body, count: 4 }, deps)).status, 402);
  assert.equal((await send({ ...body, proofs: [{ ...body.proofs[0], credit: 99 }] }, deps)).status, 402);
  assert.equal(asked.length, 0);
  assert.equal((await send(body, deps)).status, 200);
});

test("a proof on a list the buyer made up is refused", async () => {
  const { deps } = setup();
  const fake = newSecret();
  assert.equal((await send(await call(RISK, [1], fake, [...LIST.slice(0, 4), commitmentOf(fake)]), deps)).status, 402);
  // A list longer than what was sold.
  assert.equal((await send(await call(RISK, [1], fake, [...LIST, commitmentOf(fake)]), deps)).status, 409);
});

test("only Autonomo's own active APIs, on their own paths", async () => {
  const { deps, asked } = setup();
  const body = await call();
  for (const over of [{ api: "creators", path: "/x" }, { api: "safe-swap", path: "/swap/quote" }, { api: "nothing", path: "/x" }, { path: "/report/0x1" }, { path: "/" }]) {
    assert.equal((await send({ ...body, ...over }, deps)).status, 404, JSON.stringify(over));
  }
  assert.equal(asked.length, 0);
  assert.equal(passCredits(APIS["token-risk"], true), 1);
  assert.equal(passCredits(APIS["token-risk"], false), null);
  assert.equal(passCredits(api("arena-pack", "0.1"), true), null);
});

test("a request that says who is asking is refused", async () => {
  const { deps, asked } = setup();
  const body = await call();
  assert.equal((await send(body, deps, { cookie: "session=abc" })).status, 400);
  assert.equal((await send(body, deps, { authorization: "Bearer x" })).status, 400);
  assert.equal(asked.length, 0);
});

test("junk is refused before any work", async () => {
  const { deps } = setup({ rootAt: async () => assert.fail("read the chain for junk") });
  assert.equal((await send("{", deps)).status, 400);
  assert.equal((await send("", deps)).status, 400);
  assert.equal((await send("[]", deps)).status, 400);
  assert.equal((await send("x".repeat(40_000), deps)).status, 413);
  // A body that doesn't say how large it is.
  const big = new ReadableStream({ pull: (c) => c.enqueue(new Uint8Array(20_000)) });
  assert.equal((await privateCall(new Request("https://autonomo.fun/", { method: "POST", body: big, duplex: "half" } as RequestInit), deps)).status, 413);
});

test("an address that sends bad proofs has to wait, and others don't", async () => {
  const { deps } = setup({ now: () => 1_900_000_000_000 });
  const body = await call();
  const from = { "x-forwarded-for": "203.0.113.50" };
  for (let i = 0; i < 20; i++) assert.equal((await send({ ...body, query: "x=1" }, deps, from)).status, 402);
  assert.equal((await send(body, deps, from)).status, 429);
  assert.equal((await send(body, deps, { "x-forwarded-for": "203.0.113.51" })).status, 200);
  assert.equal((await send(body, setup({ now: () => 1_900_000_060_000 }).deps, from)).status, 409);
});

// ---------- the buyer's side of a call ----------

/** Asks as the page does, and keeps every state that was written down. */
function buyer(secret: bigint, deps: PrivateDeps, state: Partial<PassState> = {}) {
  const sent: PrivateCallBody[] = [];
  let pass: PassState = { secret, used: [], shown: [], ...state };
  const ask = (question = RISK, cost = 1, post: (b: PrivateCallBody) => Promise<Response> = (b) => send(b, deps)) =>
    askPrivately({
      home: HOME,
      pass,
      list: LIST,
      question,
      cost,
      prove,
      save: (p) => void (pass = p),
      send: (b) => {
        sent.push(b);
        // Written down before it leaves.
        assert.ok(b.proofs.every((p) => pass.used.includes(p.credit)));
        return post(b);
      },
    });
  return { ask, sent, pass: () => pass };
}

test("a buyer's credits: used when spent, set apart when a call fails, gone when an answer is lost", async () => {
  let fails = false;
  const { deps } = setup({ forward: async () => (fails ? Response.json({ error: "x" }, { status: 502 }) : Response.json({ ok: 1 })) });
  const b = buyer(other, deps);
  const ok = await b.ask();
  assert.deepEqual([ok.status, ok.kept, creditsLeft(b.pass()), b.pass().shown.length], [200, false, 99, 0]);
  fails = true;
  const no = await b.ask();
  assert.deepEqual([no.status, no.kept, creditsLeft(b.pass())], [502, true, 99]);
  assert.deepEqual(b.pass().shown, b.sent[1].proofs.map((p) => p.credit));
  fails = false;
  await b.ask();
  // Another question goes out with another credit, so the two can't be tied together.
  assert.ok(!b.pass().shown.includes(b.sent[2].proofs[0].credit));
  await assert.rejects(b.ask(RISK, 1, async () => Promise.reject(new TypeError("network"))), TypeError);
  assert.equal(creditsLeft(b.pass()), 97);
  assert.ok(b.pass().used.includes(b.sent[3].proofs[0].credit));
});

test("a pass used on two devices finds its way, and keeps the proofs that are still good", async () => {
  const { deps, asked } = setup();
  const db = await testDb();
  // The first device used credits 0 to 79.
  const spent = Array.from({ length: 80 }, (_, i) => i);
  const body = { ...(await makeCall({ home: HOME, secret: own, list: LIST, question: RISK, credits: spent.slice(74), prove })) };
  const held = await holdCredits(db, body.proofs.map((p) => p.nullifier));
  assert.ok(held.ok);
  await spendCredits(db, held.hold);
  // The second one only knows about 0 to 73.
  const b = buyer(own, deps, { used: spent.slice(0, 74) });
  const got = await b.ask(REPORT, 10);
  assert.equal(got.status, 200);
  assert.equal(asked.length, 1);
  const last = b.sent.at(-1)!.proofs.map((p) => p.credit);
  assert.equal(last.length, 10);
  assert.ok(last.every((c) => c >= 80));
  // Proofs made in an earlier round were sent again, not made again.
  if (b.sent.length > 1) assert.ok(b.sent[1].proofs.some((p) => b.sent[0].proofs.includes(p)));
  // Another report takes the rest, and then there is nothing left.
  assert.equal((await b.ask({ ...REPORT, path: "/report/0x0000000000000000000000000000000000000001" }, 10)).status, 200);
  await assert.rejects(b.ask(), /costs 1 credit and the pass has/);
});

// ---------- the rows ----------

test("a hold left by a call that died runs out; a spent credit never does", async () => {
  const db = await testDb();
  const first = await holdCredits(db, ["101", "102"]);
  assert.ok(first.ok);
  assert.deepEqual(await holdCredits(db, ["102", "103"]), { ok: false, taken: ["102"] });
  assert.deepEqual(await goneAmong(["103"]), []);
  await db.execute(sql`update pass_spends set held_at = now() - interval '6 minutes' where hold is not null`);
  const second = await holdCredits(db, ["102", "103"]);
  assert.ok(second.ok);
  // The first call wakes up late: it can't give back or spend what the second one holds now.
  await releaseCredits(db, first.hold);
  assert.deepEqual(await goneAmong(["101", "102", "103"]), ["102", "103"]);
  await spendCredits(db, second.hold);
  await db.execute(sql`update pass_spends set held_at = now() - interval '1 day'`);
  assert.deepEqual(await holdCredits(db, ["102"]), { ok: false, taken: ["102"] });
  await db.execute(sql`update pass_spends set held_at = null`);
  await assert.rejects(holdCredits(db, []));
  await assert.rejects(holdCredits(db, ["7", "7"]));
});

test("calls are only counted per API and day", async () => {
  const db = await testDb();
  await countCall(db, "2027-01-02", "token-risk", 1);
  await countCall(db, "2027-01-02", "token-risk", 10);
  assert.deepEqual(await rows(sql`select calls, credits from pass_usage where day = '2027-01-02'`), [{ calls: 2, credits: 11 }]);
});

// ---------- the list ----------

test("the list is read once, then only its new end, and again from the start if the chain changed", async () => {
  let chain = Array.from({ length: 1_200 }, (_, i) => BigInt(i + 1));
  const reads: string[] = [];
  let clock = 0;
  const list = passList(
    {
      count: async () => (reads.push("count"), chain.length),
      commitments: async (from, max) => (reads.push(`${from}+${max}`), chain.slice(from, from + max)),
    },
    () => clock,
  );
  const [a, b] = await Promise.all([list.rootAt(1_200), list.rootAt(3)]);
  assert.ok(a && b);
  assert.deepEqual(reads, ["count", "0+500", "500+500", "1000+200"]);
  // Asked for more than there is: not read again within a second.
  assert.equal(await list.rootAt(1_201), null);
  assert.equal(reads.length, 4);
  clock += 1_000;
  chain = [...chain, 5_000n];
  assert.ok(await list.rootAt(1_201));
  assert.deepEqual(reads.slice(4), ["count", "1199+1", "1200+1"]);
  // A block taken back: the last pass is another one.
  clock += 1_000;
  chain = [...chain.slice(0, 1_200), 6_000n, 7_000n];
  const fresh = new PassRoots();
  chain.forEach((c) => fresh.add(c));
  assert.equal(await list.rootAt(1_202), fresh.at(1_202));
  assert.equal(await list.rootAt(1_201), fresh.at(1_201));
});

test("a read of the list that breaks off goes on where it stopped", async () => {
  const chain = Array.from({ length: 900 }, (_, i) => BigInt(i + 1));
  let broken = true;
  let clock = 0;
  const list = passList(
    {
      count: async () => chain.length,
      commitments: async (from, max) => {
        if (broken && from >= 500) throw new Error("rpc");
        return chain.slice(from, from + max);
      },
    },
    () => clock,
  );
  await assert.rejects(list.rootAt(900), /rpc/);
  assert.ok(await list.rootAt(500), "the part that was read is good");
  broken = false;
  clock += 1_000;
  const whole = new PassRoots();
  chain.forEach((c) => whole.add(c));
  assert.equal(await list.rootAt(900), whole.at(900));
});

// ---------- the holder price ----------

test("the holder price is signed for one wallet, one contract and one hour", async () => {
  const key = generatePrivateKey();
  process.env.PRIVATE_PASS_PRICER_KEY = key;
  const buyer = "0x000000000000000000000000000000000000dEaD";
  const s = await signHolder(HOME, buyer, 1_900_000_000_000);
  assert.equal(s!.until, "1900003600");
  const at = (h: PassHome, b: `0x${string}`) =>
    recoverTypedDataAddress({ domain: passDomain(h), types: HOLDER_TYPES, primaryType: "HolderPrice", message: { buyer: b, until: BigInt(s!.until) }, signature: s!.signature });
  const signer = privateKeyToAccount(key).address;
  assert.equal(await at(HOME, buyer), signer);
  assert.notEqual(await at(HOME, "0x0000000000000000000000000000000000000001"), signer);
  assert.notEqual(await at({ ...HOME, contract: "0x00000000000000000000000000000000000000ab" }, buyer), signer);
  delete process.env.PRIVATE_PASS_PRICER_KEY;
  assert.equal(await signHolder(HOME, buyer), null);
});

test("private calls are off unless they are switched on with a real address", () => {
  const a = "0x00000000000000000000000000000000000000aa";
  assert.equal(passHome(undefined, a), null);
  assert.equal(passHome("off", a), null);
  assert.equal(passHome("on", ""), null);
  assert.equal(passHome("on", "0x12"), null);
  assert.equal(passHome(" ON ", ` ${a} `)?.contract.toLowerCase(), a);
});

test("a refusal from in front of our route costs no credit, and a server error without a word does", async () => {
  const ask = async (status: number) => {
    let pass: PassState = { secret: mine, used: [], shown: [] };
    const got = await askPrivately({ home: HOME, pass, list: LIST, question: RISK, cost: 1, prove, send: async () => new Response(null, { status }), save: (p) => (pass = p) });
    return [got.kept, pass.used.length, pass.shown.length];
  };
  // The host's firewall, a site where private calls are off, a rate limit.
  for (const status of [403, 404, 429]) assert.deepEqual(await ask(status), [true, 0, 1]);
  // Our route may have run and spent them.
  for (const status of [500, 504]) assert.deepEqual(await ask(status), [false, 1, 0]);
});

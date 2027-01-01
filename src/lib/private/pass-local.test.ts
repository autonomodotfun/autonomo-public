// A pass on its owner's own computer, end to end: the local program's own prover and files (mcp-private), relays that run
// here, the desk, and the site's real handler on a real Postgres in memory. Only the chain and the API are stand-ins.
// Run: npx tsx --conditions=react-server --import ./scripts/test-setup.mjs --test src/lib/private/pass-local.test.ts

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { generateSecretKey } from "nostr-tools/pure";
import { schema, type DB } from "@/db";
import type { Gateway } from "@/db/schema";
import { officialPathAllowed, OFFICIAL_PATHS } from "@/lib/gateway/official-paths";
import { closing, relay } from "@/lib/private/fake-relay";
import { NoLine } from "@/lib/private/line-client";
import { lineDesk } from "@/lib/private/line-desk";
import { relayLink } from "@/lib/private/line-relay";
import { PASS_APIS } from "@/lib/private/pass-apis";
import { commitmentOf, newSecret, packProof, secretText, type Prove } from "@/lib/private/pass-client";
import { CREDITS_HEADER, privateCall } from "@/lib/private/pass-gateway";
import { passList } from "@/lib/private/pass-list";
import { passClient, PassStop, type LocalPassStore } from "@/lib/private/pass-local";
import { PASS_CREDITS, type PassHome, type PrivateCallBody } from "@/lib/private/pass-rules";
import { splitTicket, withTicket } from "@/lib/private/pass-ticket";
import { verifyCredit } from "@/lib/private/pass-verify";
import { blankPg } from "../../../scripts/test-pg.mjs";

const HOME: PassHome = { chainId: 4663, contract: "0x00000000000000000000000000000000000000aa" };
const TOKEN = "0x000000000000000000000000000000000000dead";
const here = (p: string) => new URL(`../../../${p}`, import.meta.url);
const FOLDER = here("public/private/");
const SNARKJS = here("mcp-private/node_modules/snarkjs/package.json");

const { passStore } = (await import(here("mcp-private/src/store.mjs").href)) as { passStore: (dir: string, secret: string) => LocalPassStore };
const { passFile, passProofs, FILES } = (await import(here("mcp-private/pass-proof.mjs").href)) as {
  passFile: (name: string, folder?: URL) => Uint8Array;
  passProofs: (pack: typeof packProof, folder?: URL) => Promise<Prove>;
  FILES: Record<string, string>;
};

after(() => closing.splice(0).forEach((c) => c()));

test("the APIs the program offers are real, a pass can pay for them, and none asks for the caller's wallet", () => {
  for (const a of PASS_APIS) {
    assert.ok(OFFICIAL_PATHS[a.api], `${a.api} has no gateway`);
    const path = a.paths.split(/[?, ]/)[0].startsWith("/") ? a.paths.replace(/<[^>]+>.*/, TOKEN).split(/[?,]/)[0] : "";
    assert.ok(officialPathAllowed({ slug: a.api, upstreamUrl: "https://tools.autonomo.fun/v1" }, path) && path !== "/", `${a.api} ${path}`);
  }
  assert.equal(new Set(PASS_APIS.map((a) => a.api)).size, PASS_APIS.length);
  // The last one costs more than a pass can pay in one call.
  for (const no of ["sell-check", "trade-check", "safe-swap", "insider-check"]) assert.ok(!PASS_APIS.some((a) => a.api === no), no);
});

test("the ticket goes in and comes out, and the answer is left as it was", () => {
  const answer = { light: "green", list: [1], n: null };
  assert.deepEqual(splitTicket(JSON.parse(withTicket(JSON.stringify(answer), "abc.def"))), { body: answer, ticket: "abc.def" });
  assert.deepEqual(splitTicket(answer), { body: answer, ticket: null });
  for (const odd of ["[1]", "null", '"x"', "3"]) assert.equal(withTicket(odd, "t"), odd);
  for (const odd of [null, undefined, "x", 3, [1]]) assert.deepEqual(splitTicket(odd), { body: odd, ticket: null });
  assert.equal(splitTicket({ share_ticket: 5 }).ticket, null);
});

test("what is kept between runs, and under what name", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pass-"));
  const text = secretText(newSecret());
  const s = passStore(dir, text);
  assert.equal(s.read(), null);
  s.write({ used: [1, 2], shown: [3] });
  assert.deepEqual(passStore(dir, text).read(), { used: [1, 2], shown: [3] });
  assert.equal(passStore(dir, secretText(newSecret())).read(), null, "another pass has a file of its own");
  const [file] = readdirSync(dir);
  assert.ok(!text.includes(file.slice(0, 8)) && !readFileSync(join(dir, file), "utf8").includes(text.slice(16, 40)));
  writeFileSync(join(dir, file), '{"used":[1],"shown":["x"]}');
  assert.equal(s.read(), null);
});

test("the circuit files must be the right ones", () => {
  const dir = mkdtempSync(join(tmpdir(), "files-"));
  for (const name of Object.keys(FILES)) assert.ok(passFile(name, FOLDER).length > 1_000_000);
  writeFileSync(join(dir, "semaphore-16.wasm"), "x");
  assert.throws(() => passFile("semaphore-16.wasm", pathToFileURL(`${dir}/`)), /isn't the file this program was made with/);
});

/** The site, a desk and one relay. */
async function world(list: bigint[]) {
  const db = drizzle(blankPg(), { schema });
  await migrate(db, { migrationsFolder: "drizzle" });
  const read = passList({ count: async () => list.length, commitments: async (from, max) => list.slice(from, from + max) });
  const api = (slug: string, priceUsd: string) => ({ id: 1, slug, name: slug, owner: "official", status: "active", priceUsd, upstreamUrl: "https://tools.autonomo.fun/v1" }) as unknown as Gateway;
  const apis: Record<string, Gateway> = { "token-risk": api("token-risk", "0.03"), "token-report": api("token-report", "0.2"), "gas-now": api("gas-now", "0.06") };
  const asked: string[] = [];
  const w = { down: false, asked, arrived: [] as PrivateCallBody[] };
  const site = (b: PrivateCallBody) =>
    privateCall(new Request("https://autonomo.fun/api/private/call", { method: "POST", headers: { "x-forwarded-for": "203.0.113.9" }, body: JSON.stringify(b) }), {
      home: HOME, db: async () => db as unknown as DB, gateway: async (slug) => apis[slug] ?? null, official: () => true, rootAt: (n) => read.rootAt(n),
      forward: async (_g, request) => {
        asked.push(new URL(request.url).pathname);
        return w.down ? Response.json({ error: "down" }, { status: 500 }) : Response.json({ light: "green" });
      },
      ticket: () => "signed.ticket",
    });
  const r = await relay();
  const d = lineDesk({
    secret: generateSecretKey(),
    publish: (e) => void link.send(e),
    rootAt: (n) => read.rootAt(n),
    holds: (c, p, root) => verifyCredit(HOME, root, { api: c.api, path: c.path, query: c.query }, p),
    forward: async (c) => {
      w.arrived.push(c);
      const res = await site(c);
      return { status: res.status, credits: res.headers.get(CREDITS_HEADER) as "kept" | "spent" | null, type: res.headers.get("content-type")!, text: await res.text() };
    },
  });
  const link = relayLink({ url: r.url, me: d.key, heard: (e) => d.hear(e, 0) });
  closing.push(() => link.close());
  return Object.assign(w, { line: { key: d.key, relays: [r.url] }, saw: r.saw });
}

test("a pass answers for an AI app on its owner's computer", { skip: existsSync(SNARKJS) ? false : "run `npm ci --ignore-scripts` in mcp-private to test the prover" }, async () => {
  const mine = newSecret();
  const list = [commitmentOf(newSecret()), commitmentOf(mine), commitmentOf(newSecret())];
  const w = await world(list);
  const dir = mkdtempSync(join(tmpdir(), "pass-"));
  const prove = await passProofs(packProof, FOLDER);
  const reads: string[] = [];
  const client = (secret = mine, where = dir, from = list) =>
    passClient({
      secret, home: HOME, line: w.line, prove, store: passStore(where, secretText(secret)),
      node: { unix: async () => Math.floor(Date.now() / 1000), list: async () => (reads.push("all"), from) },
    });
  const a = client();
  const RISK = { api: "token-risk", path: `/risk/${TOKEN}`, query: "" };
  assert.deepEqual(await a.status(), { left: 100, of: 100, among: 3 });

  const got = await a.ask(RISK);
  assert.deepEqual([got.status, got.kept, got.credits, got.body], [200, false, 1, { light: "green" }]);
  assert.equal((await client().status()).left, 99, "another run knows");

  // A dear answer takes its ten, and the ticket for a public page doesn't reach the AI app.
  const report = await a.ask({ api: "token-report", path: `/report/${TOKEN}`, query: "" });
  assert.deepEqual([report.status, report.credits, report.body], [200, 10, { light: "green" }]);
  assert.equal((await a.status()).left, 89);

  // A price the program doesn't know: the refusal says it, costs nothing, and the same question goes out once more.
  const before = w.arrived.length;
  const gas = await a.ask({ api: "gas-now", path: "/gas", query: "" });
  assert.deepEqual([gas.status, gas.credits, gas.kept, w.arrived.length - before], [200, 3, false, 2]);
  assert.equal((await a.status()).left, 86);

  // An answer that fails costs nothing.
  w.down = true;
  const failed = await a.ask(RISK);
  assert.deepEqual([failed.status, failed.kept], [500, true]);
  assert.equal((await a.status()).left, 86);
  w.down = false;

  // The page spent some too: this computer doesn't know which, finds its way, and learns them.
  const other = mkdtempSync(join(tmpdir(), "pass-"));
  const gone = passStore(dir, secretText(mine)).read()!.used;
  passStore(other, secretText(mine)).write({ used: Array.from({ length: PASS_CREDITS }, (_, i) => i).filter((i) => !gone.slice(0, 3).includes(i) && i !== [...Array(100).keys()].find((j) => !gone.includes(j))), shown: [] });
  const there = client(mine, other);
  assert.equal((await there.ask(RISK)).status, 200);

  // Two at once take turns, and never the same credit.
  const two = await Promise.all([a.ask(RISK), client().ask(RISK)]);
  assert.deepEqual(two.map((x) => x.status), [200, 200]);

  // Every question came on a line of its own, nobody asked for one place in the list, and the relay read nothing.
  assert.ok(reads.every((x) => x === "all"));
  assert.ok(!JSON.stringify(w.saw).includes(TOKEN) && !JSON.stringify(w.saw).includes("token-risk"));
  const sent = JSON.stringify(w.arrived);
  assert.ok(!sent.includes(commitmentOf(mine).toString()) && !sent.includes(mine.toString()));

  // What stops before anything is asked.
  const asked = w.arrived.length;
  await assert.rejects(client(newSecret()).ask(RISK), (e) => e instanceof PassStop && /isn't among the passes/.test(e.message));
  await assert.rejects(a.ask({ api: "token-risk", path: "/../x", query: "" }), PassStop);
  passStore(dir, secretText(mine)).write({ used: Array.from({ length: 95 }, (_, i) => i), shown: [] });
  await assert.rejects(a.ask({ api: "token-report", path: `/report/${TOKEN}`, query: "" }), /costs 10 credits and the pass has 5 left/);
  const lost = passClient({ secret: mine, home: HOME, line: { key: w.line.key, relays: ["ws://127.0.0.1:1"] }, prove, store: passStore(dir, secretText(mine)), node: { unix: async () => Math.floor(Date.now() / 1000), list: async () => list }, open: async () => Promise.reject(new NoLine("none")) });
  await assert.rejects(lost.ask(RISK), NoLine);
  assert.equal((await a.status()).left, 5, "no line, no credit gone");
  assert.equal(w.arrived.length, asked);
});

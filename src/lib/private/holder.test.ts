// Holders' private calls: the list, the proof's circuit, the holder's program, the desk and the site, with relays that run
// here and a real Postgres in memory. The chain, the API and, in most tests, the proof are stand-ins. No outside network.
// Run: npx tsx --conditions=react-server --import ./scripts/test-setup.mjs --test src/lib/private/holder.test.ts

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { generateSecretKey } from "nostr-tools/pure";
import { createServer } from "node:http";
import { decodeFunctionData, encodeAbiParameters, encodeEventTopics, encodeFunctionResult, erc20Abi, multicall3Abi, zeroAddress, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { schema, type DB } from "@/db";
import type { Gateway } from "@/db/schema";
import { closing, relay } from "@/lib/private/fake-relay";
import { holderClient, HolderStop, pickNumbers, type HolderState, type HolderStore, type Prove } from "@/lib/private/holder-client";
import { holderDesk } from "@/lib/private/holder-desk";
import { deskSignature, deskSigned, holderApis, holderCall, holderCallsOn, holderCost, weekLimit } from "@/lib/private/holder-gateway";
import { holderChain, nodeSaid } from "@/lib/private/holder-chain";
import { firstBlockAt, holderList, holderPlace, holderRoot, ListIncomplete, midnightBlocks, type Holder, type HolderChain } from "@/lib/private/holder-list";
import {
  callsForSum,
  DAY_S,
  dayAt,
  dayOpen,
  DESK_HEADER,
  HOLDER_CALL,
  holderQuestion,
  PROOF_BYTES,
  publicValues,
  readHolderCall,
  weekOf,
  weekOpen,
  weekScope,
  weekStart,
  type HolderAsk,
  type HolderHome,
} from "@/lib/private/holder-rules";
import { holderSeek } from "@/lib/private/holder-seek";
import { NoLine } from "@/lib/private/line-client";
import { lineDesk, type DeskAnswer } from "@/lib/private/line-desk";
import { relayLink } from "@/lib/private/line-relay";
import { GATEWAY_USAGE } from "@/lib/agent/playground";
import { OFFICIAL_PATHS } from "@/lib/gateway/official-paths";
import { FIELD } from "@/lib/private/pass-rules";
import { blankPg } from "../../../scripts/test-pg.mjs";

const HOME: HolderHome = { chainId: 4663, token: "0x00000000000000000000000000000000000000bb" };
const RISK = { api: "token-risk", path: "/risk/0x000000000000000000000000000000000000dead", query: "" };
const SECRET = "d".repeat(40);
process.env.PRIVATE_DESK_SECRET = SECRET;
const UNIT = 10n ** 18n;

// ---------- a chain ----------

/** Monday, 4 January 2027, noon. */
const NOON = 1_799_064_000;
const TODAY = dayAt(NOON);

/** A chain with a block every 40 to 90 seconds, and balances that change on given days. */
function chainOf(balances: Record<string, (day: number) => number>, over: { now?: () => number; hide?: string[]; contracts?: string[] } = {}) {
  const now = over.now ?? (() => NOON);
  const start = NOON - 12 * DAY_S;
  const unixAt = (n: number) => start + n * 65 + ((n * 7919) % 23);
  const asked: { wallets: Hex[]; block: number }[] = [];
  let reads = 0;
  const held = (w: string, block: number) => BigInt(balances[w]?.(dayAt(unixAt(block))) ?? 0) * UNIT;
  const chain: HolderChain & { contracts: (w: Hex[]) => Promise<boolean[]> } = {
    latest: async () => {
      let n = Math.floor((now() - start) / 65);
      while (unixAt(n) > now()) n--;
      return { block: n, unix: unixAt(n) };
    },
    unixOf: async (b) => (reads++, unixAt(b)),
    supply: async (block) => Object.keys(balances).reduce((s, w) => s + held(w, block), 0n),
    balances: async (wallets, block) => (asked.push({ wallets, block }), wallets.map((w) => held(w, block))),
    contracts: async (wallets) => wallets.map((w) => over.contracts?.includes(w) ?? false),
  };
  return { chain, asked, unixAt, reads: () => reads };
}

const KEYS = Array.from({ length: 6 }, () => generatePrivateKey());
const W = KEYS.map((k) => privateKeyToAccount(k).address.toLowerCase() as Hex);
const POOL = "0x00000000000000000000000000000000000000cc";
const DUST = "0x00000000000000000000000000000000000000dd";
const BALANCES: Record<string, (day: number) => number> = {
  [W[0]]: () => 300_000,
  [W[1]]: () => 1_000_000,
  [W[2]]: () => 6_000_000,
  // Bought 1,000,000 the day before yesterday, so held some at two midnights: 285,714 on average.
  [W[3]]: (d) => (d >= TODAY - 1 ? 1_000_000 : 0),
  // Sold everything yesterday.
  [W[4]]: (d) => (d < TODAY ? 3_000_000 : 0),
  [W[5]]: () => 249_999,
  [POOL]: () => 90_000_000,
  [DUST]: () => 3,
};

test("the rules: tiers, weeks and what a proof shows", () => {
  const at = (n: number) => callsForSum(BigInt(n) * UNIT * 7n, 18);
  assert.deepEqual([0, 249_999, 250_000, 999_999, 1_000_000, 2_500_000, 4_999_999, 5_000_000, 1e9].map(at), [0, 0, 20, 20, 40, 100, 100, 200, 200]);
  assert.equal(callsForSum(250_000n * UNIT * 7n - 1n, 18), 0, "one unit short is short");

  assert.equal(new Date(weekStart(weekOf(TODAY)) * 1000).toISOString(), "2027-01-04T00:00:00.000Z");
  for (let d = TODAY - 20; d < TODAY + 20; d++) {
    const day = new Date(d * DAY_S * 1000).getUTCDay();
    assert.equal(weekOf(d) - weekOf(d - 1), day === 1 ? 1 : 0, "a week starts on Monday and only then");
    assert.ok(weekStart(weekOf(d)) <= d * DAY_S && d * DAY_S < weekStart(weekOf(d) + 1));
  }
  const monday = weekStart(weekOf(TODAY));
  assert.ok(weekOpen(weekOf(TODAY), monday) && weekOpen(weekOf(TODAY) - 1, monday + 599) && !weekOpen(weekOf(TODAY) - 1, monday + 600) && !weekOpen(weekOf(TODAY) + 1, monday));
  assert.ok(dayOpen(TODAY, NOON) && dayOpen(TODAY - 1, NOON) && !dayOpen(TODAY - 2, NOON) && !dayOpen(TODAY + 1, NOON));

  // Nothing that should tell two proofs apart may be left out of them.
  const other: HolderHome = { ...HOME, token: "0x00000000000000000000000000000000000000ee" };
  const scopes = [weekScope(HOME, 1), weekScope(HOME, 2), weekScope(other, 1), weekScope({ ...HOME, chainId: 1 }, 1)];
  const questions = [RISK, { ...RISK, api: "token-ris" }, { ...RISK, path: `${RISK.path}/k` }, { ...RISK, query: "a=1" }].map((q) => holderQuestion(HOME, q)).concat(holderQuestion(other, RISK));
  assert.equal(new Set([...scopes, ...questions]).size, 9);
  assert.ok([...scopes, ...questions].every((v) => v > 0n && v < FIELD));
  assert.deepEqual(publicValues({ home: HOME, root: 5n, week: 1, question: RISK, tags: ["7", "8"] }), [5n, scopes[0], questions[0], 2n, 7n, 8n, 0n, 0n, 0n]);
});

const proofText = Buffer.alloc(PROOF_BYTES, 1).toString("base64");
const message = (over: Record<string, unknown> = {}) => ({ v: HOLDER_CALL, ...RISK, day: TODAY, week: weekOf(TODAY), tags: ["5"], proof: proofText, ...over });

test("a call's message has one valid form", () => {
  assert.ok(readHolderCall(message()).ok);
  assert.ok(readHolderCall(message({ tags: ["1", "2", "3", "4", "5"] })).ok);
  const bad = [
    null, [], "x", message({ v: 1 }), message({ wallet: W[0] }), message({ api: "../x" }), message({ path: "/a/../b" }), message({ query: "a b" }), message({ day: 1.5 }), message({ week: "3" }),
    message({ tags: [] }), message({ tags: ["1", "2", "3", "4", "5", "6"] }), message({ tags: ["5", "5"] }), message({ tags: ["0"] }), message({ tags: ["05"] }), message({ tags: [5] }), message({ tags: ["-5"] }),
    // The same number written past the field: it would look like a call never spent.
    message({ tags: [String(FIELD)] }), message({ tags: [String(5n + FIELD)] }),
    message({ proof: proofText.slice(4) }), message({ proof: `${proofText}AAAA` }), message({ proof: `!${proofText.slice(1)}` }), message({ proof: undefined }),
  ];
  for (const b of bad) assert.equal(readHolderCall(b).ok, false, JSON.stringify(b)?.slice(0, 120));
});

test("a midnight's first block is found, whatever the times between blocks", async () => {
  let seed = 7;
  const random = () => (seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648;
  for (let round = 0; round < 60; round++) {
    const times = [1000];
    // Long quiet stretches, many blocks in one second, and everything between.
    while (times.length < 400) times.push(times.at(-1)! + Math.floor(random() ** (1 + (round % 6)) * 50));
    const chain = { unixOf: async (b: number) => times[b] };
    for (let k = 0; k < 20; k++) {
      const t = 1001 + Math.floor(random() * (times.at(-1)! - 1001));
      assert.equal(await firstBlockAt(chain, t, { block: 0, unix: times[0] }, { block: 399, unix: times[399] }), times.findIndex((x) => x >= t));
    }
    assert.equal(await firstBlockAt(chain, times[399] + 1, { block: 0, unix: 1000 }, { block: 399, unix: times[399] }), null);
  }
  const { chain, unixAt } = chainOf(BALANCES);
  const blocks = await midnightBlocks(chain, TODAY);
  blocks.forEach((b, i) => {
    const t = (TODAY - 6 + i) * DAY_S;
    assert.ok(unixAt(b) >= t && unixAt(b - 1) < t);
  });
  await assert.rejects(midnightBlocks(chain, TODAY + 1), /isn't there yet/);
});

test("the list: seven-day averages, and nobody can be left out", async () => {
  const { chain } = chainOf(BALANCES);
  const everyone = Object.keys(BALANCES);
  const list = await holderList({ chain, day: TODAY, decimals: 18, candidates: everyone });
  const calls = Object.fromEntries(list.holders.map((h) => [h.wallet, h.calls]));
  // W4 held 3,000,000 at six midnights of seven: 2,571,428.
  assert.deepEqual(calls, { [W[0]]: 20, [W[1]]: 40, [W[2]]: 200, [W[3]]: 20, [W[4]]: 100, [POOL]: 200 });
  // The three tokens of one wallet can be left out, and nobody else.
  assert.deepEqual(list.enough, everyone.filter((w) => w !== DUST).sort());

  // Everyone with calls is missed, and nobody has fewer or more calls for it.
  for (const h of list.holders) await assert.rejects(holderList({ chain, day: TODAY, decimals: 18, candidates: everyone.filter((x) => x !== h.wallet) }), ListIncomplete, h.wallet);
  assert.equal((await holderList({ chain, day: TODAY, decimals: 18, candidates: list.enough })).root, list.root);

  // Exactly the smallest holder with calls: missed. Crumbs in 3,000 wallets: not in the way.
  const exact = `0x${"7".repeat(40)}`;
  const crumbs = Object.fromEntries(Array.from({ length: 3_000 }, (_, i) => [`0x${String(i).padStart(40, "9")}`, () => 1]));
  const alone = chainOf({ ...BALANCES, [exact]: () => 250_000 }).chain;
  await assert.rejects(holderList({ chain: alone, day: TODAY, decimals: 18, candidates: everyone }), ListIncomplete);
  const more = chainOf({ ...BALANCES, [exact]: () => 250_000, ...crumbs }).chain;
  await assert.rejects(holderList({ chain: more, day: TODAY, decimals: 18, candidates: everyone }), ListIncomplete);
  const full = await holderList({ chain: more, day: TODAY, decimals: 18, candidates: [...everyone, exact, ...Object.keys(crumbs)] });
  assert.ok(full.enough.length === everyone.length && full.enough.includes(exact as Hex));
  assert.equal((await holderList({ chain: more, day: TODAY, decimals: 18, candidates: full.enough })).root, full.root);
  // More addresses, twice the same, capitals and nonsense change nothing.
  const padded = await holderList({ chain, day: TODAY, decimals: 18, candidates: [...everyone, W[0].toUpperCase().replace("0X", "0x"), ...everyone, "0x1", "hello", `0x${"1".repeat(40)}`] });
  assert.equal(padded.root, list.root);
  assert.deepEqual(padded.enough, list.enough);

  // The place in the tree leads to the root, for each of them and only with their own number of calls.
  const { poseidon2 } = await import("poseidon-lite/poseidon2");
  for (const h of list.holders) {
    const place = holderPlace(list.holders, h.wallet)!;
    const climb = (c: number) => place.path.reduce((n, side, i) => (place.right[i] ? poseidon2([side, n]) : poseidon2([n, side])), poseidon2([BigInt(h.wallet), BigInt(c)]));
    assert.equal(climb(h.calls), list.root);
    assert.notEqual(climb(h.calls + 1), list.root);
  }
  assert.equal(holderPlace(list.holders, W[5]), null);
  assert.notEqual(holderRoot(list.holders.slice(1)), list.root);
});

test("old balances from a node that forgets them: today's, less the transfers since", async () => {
  // A token with mints, burns and transfers, on a node that keeps the last 500 blocks' balances, and every transfer.
  const people = [...W, POOL as Hex, DUST as Hex];
  const moves: { block: number; from: Hex; to: Hex; value: bigint }[] = [];
  const state = new Map<string, bigint>();
  const history = new Map<number, Map<string, bigint>>([[0, new Map()]]);
  let seed = 7;
  const random = (n: number) => (seed = (seed * 48_271) % 2_147_483_647) % n;
  const apply = (block: number, from: Hex, to: Hex, value: bigint) => {
    if (from !== zeroAddress) state.set(from, (state.get(from) ?? 0n) - value);
    if (to !== zeroAddress) state.set(to, (state.get(to) ?? 0n) + value);
    moves.push({ block, from, to, value });
    history.set(block, new Map(state));
  };
  people.forEach((p, i) => apply(1 + i, zeroAddress, p, 1_000n * UNIT));
  let top = 250_000;
  const more = (from: number, to: number, step: number) => {
    for (let b = from; b <= to; b += step) {
      const from = people[random(people.length)];
      const kind = random(10);
      const value = ((state.get(from) ?? 0n) * BigInt(random(100))) / 100n;
      if (kind === 0) apply(b, zeroAddress, from, 5n * UNIT);
      else if (kind === 1) apply(b, from, zeroAddress, value);
      // To itself and to another in the same block, now and then.
      else apply(b, from, people[random(people.length)], value);
    }
  };
  more(1_000, top, 611);
  const at = (block: number) => history.get(Math.max(...[...history.keys()].filter((b) => b <= block)))!;
  const supplyAt = (block: number) => [...at(block).values()].reduce((x, y) => x + y, 0n);
  const calls: string[] = [];
  let refuse = 0;
  const server = createServer(async (req, res) => {
    let text = "";
    for await (const c of req) text += c;
    const { id, method, params } = JSON.parse(text);
    calls.push(text);
    const say = (x: object) => (res.setHeader("content-type", "application/json"), res.end(JSON.stringify({ jsonrpc: "2.0", id, ...x })));
    if (method === "eth_blockNumber") return say({ result: `0x${top.toString(16)}` });
    if (method === "eth_getLogs") {
      const [from, to] = [Number(params[0].fromBlock), Number(params[0].toBlock)];
      const found = moves.filter((m) => m.block >= from && m.block <= to);
      if (found.length > 60) return refuse++, say({ error: { code: -32_000, message: "query returned more than 60 results" } });
      return say({
        result: found.map((m, i) => ({
          address: HOME.token, blockNumber: `0x${m.block.toString(16)}`, blockHash: `0x${"1".repeat(64)}`, transactionHash: `0x${"2".repeat(64)}`, transactionIndex: "0x0", logIndex: `0x${i.toString(16)}`, removed: false,
          topics: encodeEventTopics({ abi: erc20Abi, eventName: "Transfer", args: { from: m.from, to: m.to } }), data: encodeAbiParameters([{ type: "uint256" }], [m.value]),
        })),
      });
    }
    const block = Number(params[1]);
    if (top - block > 500) return say({ error: { code: -32_000, message: "historical state is not available" } });
    if (String(params[0].to).toLowerCase() === HOME.token) return say({ result: encodeFunctionResult({ abi: erc20Abi, functionName: "totalSupply", result: supplyAt(block) }) });
    const { args } = decodeFunctionData({ abi: multicall3Abi, data: params[0].data });
    const result = (args as unknown as [{ callData: Hex }[]])[0].map((c) => {
      const who = (decodeFunctionData({ abi: erc20Abi, data: c.callData }).args as [Hex])[0].toLowerCase();
      return { success: true, returnData: encodeFunctionResult({ abi: erc20Abi, functionName: "balanceOf", result: at(block).get(who) ?? 0n }) };
    });
    return say({ result: encodeFunctionResult({ abi: multicall3Abi, functionName: "aggregate3", result }) });
  });
  await new Promise<void>((go) => server.listen(0, "127.0.0.1", go));
  try {
    let clock = 0;
    const chain = holderChain({ rpcUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}`, token: HOME.token, now: () => clock });
    const wallets = [...people, zeroAddress as Hex];
    const same = async (block: number) => {
      const [supply, held] = await Promise.all([chain.supply(block), chain.balances(wallets, block)]);
      assert.equal(supply, supplyAt(block), `the supply at ${block}`);
      assert.deepEqual(held, wallets.map((w) => at(block).get(w) ?? 0n), `the balances at ${block}`);
    };
    for (const block of [20_000, 60_000, 99_999, 100_000, 150_611, 200_000, 240_000]) await same(block);
    assert.ok(refuse > 0, "a search that is too large is cut in two");
    // Numbers in the address or the request say nothing: only the node's own status and words do.
    const wrapped = Object.assign(new Error("URL: http://127.0.0.1:42935 rate limit"), { cause: Object.assign(new Error("x"), { status: 503, details: "query returned more than 60 results" }) });
    assert.deepEqual(nodeSaid(wrapped), { status: 503, words: "query returned more than 60 results" });
    assert.deepEqual([nodeSaid(null), nodeSaid(new Error("429"))], [{ status: null, words: "" }, { status: null, words: "" }]);
    // The program stays on: a day later only the new blocks are searched, and both old and new midnights are right.
    clock += 86_400_000;
    top = 300_000;
    more(250_500, top, 433);
    const before = calls.length;
    for (const block of [60_000, 280_000, 299_990, 20_000, 100_000]) await same(block);
    const searched = calls.slice(before).map((c) => JSON.parse(c)).filter((c) => c.method === "eth_getLogs").map((c) => Number(c.params[0].fromBlock));
    assert.ok(searched.length && searched.every((b) => b > 249_000), "what was read before isn't read again");
    // Asleep for long: it starts again from the block it needs.
    clock += 30 * 86_400_000;
    more(top + 611, top + 500_000, 611);
    top += 500_000;
    for (const block of [top - 90_000, top - 300_000, top - 10]) await same(block);
    // Nothing in any request points at one wallet.
    assert.ok(calls.every((c) => !/"topics":\[[^\]]*,/.test(c)));
  } finally {
    server.close();
    server.closeAllConnections();
  }
});

test("the addresses to look at come from the explorer, page by page", async () => {
  const asked: string[] = [];
  const transfer = (n: number, block: number) => ({ from: `0x${"a".repeat(39)}${n % 10}`, to: `0x${String(n).padStart(40, "0")}`, blockNumber: String(block) });
  const all = Array.from({ length: 12_345 }, (_, i) => transfer(i, 100 + Math.floor(i / 50)));
  let fails = 2;
  const seek = holderSeek({
    key: "k3y", chainId: 4663, token: HOME.token, waitMs: 0,
    fetch: (async (u: URL) => {
      asked.push(String(u));
      if (fails-- > 0) return new Response("busy", { status: 429 });
      const q = u.searchParams;
      if (u.pathname.endsWith("/holders")) return Response.json(q.get("n") ? { items: [{ address: { hash: "0xBBB" } }], next_page_params: null } : { items: [{ address: { hash: "0xAAA" } }], next_page_params: { n: 2 } });
      const from = all.filter((t) => Number(t.blockNumber) >= Number(q.get("startblock")));
      const at = (Number(q.get("page")) - 1) * 1000;
      return Response.json({ result: from.slice(at, at + 1000) });
    }) as unknown as typeof fetch,
  });
  const found = await seek(100);
  assert.ok(found.has("0xaaa") && found.has("0xbbb"));
  assert.equal([...found].filter((a) => a.startsWith("0x0000")).length, 12_345);
  const broken = holderSeek({ key: "k3y", chainId: 4663, token: HOME.token, waitMs: 0, fetch: (async () => new Response("", { status: 500 })) as unknown as typeof fetch });
  await assert.rejects(broken(1), (e: Error) => !e.message.includes("k3y"), "the key never ends up in an error");
});

// ---------- the site ----------

let database: Promise<DB> | undefined;
const testDb = () =>
  (database ??= (async () => {
    const db = drizzle(blankPg(), { schema });
    await migrate(db, { migrationsFolder: "drizzle" });
    return db as unknown as DB;
  })());
type Rows = { execute: (q: unknown) => Promise<{ rows: Record<string, unknown>[] }> };
const rows = async (q: unknown) => (await ((await testDb()) as unknown as Rows).execute(q)).rows;

const api = (slug: string, priceUsd = "0.03", over: Partial<Gateway> = {}) =>
  ({ id: 1, slug, name: slug, description: "What it does", owner: "official", status: "active", priceUsd, upstreamUrl: "https://tools.autonomo.fun/v1", ...over }) as unknown as Gateway;
const APIS: Record<string, Gateway> = {
  "token-risk": api("token-risk"),
  "token-report": api("token-report", "0.2"),
  "gas-now": api("gas-now", "0.01"),
  "safe-swap": api("safe-swap", "0.03", { status: "paused" }),
  creators: api("creators", "0.03", { owner: "someone" }),
  "whale-watch": api("whale-watch", "0.5"),
};
const official = (g: { slug: string }) => APIS[g.slug]?.owner === "official";

function site(over: { answer?: () => Response | Promise<Response> } = {}) {
  const asked: { url: string; headers: string[] }[] = [];
  const deps = {
    db: testDb,
    gateway: async (slug: string) => APIS[slug] ?? null,
    official,
    now: () => NOON * 1000,
    forward: async (_g: Gateway, request: Request) => {
      asked.push({ url: request.url, headers: [...request.headers.keys()] });
      return over.answer ? over.answer() : Response.json({ light: "green" });
    },
  };
  const post = (body: unknown, header: string | null = deskSignature(JSON.stringify(body), NOON, SECRET)) =>
    holderCall(new Request("https://autonomo.fun/api/private/holder-call", { method: "POST", headers: header === null ? {} : { [DESK_HEADER]: header }, body: JSON.stringify(body) }), deps);
  return { asked, deps, post };
}
let nextTag = 1_000n;
const tags = (n = 1) => Array.from({ length: n }, () => String(nextTag++));

test("only the desk can bring a holder's call to the site", async () => {
  assert.equal(holderCallsOn("on", SECRET), true);
  for (const [on, secret] of [["on", ""], ["on", "short"], ["off", SECRET], ["", SECRET]]) assert.equal(holderCallsOn(on, secret), false);
  assert.equal(holderCallsOn(), false, "off unless switched on");

  const s = site();
  const ask = { ...RISK, tags: tags() };
  const text = JSON.stringify(ask);
  const good = deskSignature(text, NOON, SECRET);
  const wrong = [null, "", "x", deskSignature(text, NOON - 121, SECRET), deskSignature(text, NOON + 121, SECRET), deskSignature(text, NOON, "e".repeat(40)), deskSignature(`${text} `, NOON, SECRET), good.slice(0, -1), `${NOON + 1}${good.slice(10)}`];
  for (const h of wrong) assert.equal((await s.post(ask, h)).status, 403, String(h));
  assert.equal(s.asked.length, 0);
  assert.equal(deskSigned(good, text, NOON, null), false, "nothing is signed without a secret");
  assert.equal((await s.post(ask, good)).status, 200);
  assert.deepEqual(s.asked[0].headers, ["accept"], "the API gets nothing but the question");
});

test("a call is spent once, given back when the API fails, and counted apart", async () => {
  await rows(sql`delete from pass_usage`);
  const s = site();
  const ask = { ...RISK, tags: tags() };
  const first = await s.post(ask);
  assert.deepEqual([first.status, first.headers.get("x-autonomo-credits")], [200, "spent"]);
  const again = await s.post(ask);
  assert.equal(again.status, 409);
  assert.deepEqual(((await again.json()) as { used: number[] }).used, [0]);

  // Twenty at the same moment, with the same call: one answer.
  const once = { ...RISK, tags: tags() };
  const all = await Promise.all(Array.from({ length: 20 }, () => s.post(once)));
  assert.equal(all.filter((r) => r.status === 200).length, 1);

  // Five calls for a report. With one of them spent, none of the others is touched.
  const five = tags(5);
  assert.equal((await s.post({ api: "token-report", path: "/report/0x000000000000000000000000000000000000dead", query: "", tags: [ask.tags[0], ...five.slice(1)] })).status, 409);
  assert.equal((await s.post({ api: "token-report", path: "/report/0x000000000000000000000000000000000000dead", query: "", tags: five })).status, 200);

  for (const answer of [() => Response.json({ error: "no" }, { status: 404 }), () => new Response("", { status: 502 }), () => Promise.reject(new Error("down"))]) {
    const f = site({ answer });
    const t = { ...RISK, tags: tags() };
    const r = await f.post(t);
    assert.ok(r.status >= 400 && r.headers.get("x-autonomo-credits") === "kept");
    assert.equal((await s.post(t)).status, 200, "still good after a failure");
  }
  const usage = await rows(sql`select api, calls, credits from pass_usage where api like ${"holder/%"} order by api`);
  assert.deepEqual(usage.map((u) => [u.api, Number(u.credits)]), [["holder/token-report", 5], ["holder/token-risk", 5]]);
});

test("all holders together have a limit for the week, and only answered calls count", async () => {
  const before = process.env.HOLDER_PRIVATE_WEEK;
  const left = async () => Number((await rows(sql`select credits from pass_usage where api = 'holders-week'`))[0]?.credits ?? 0);
  const report = () => ({ api: "token-report", path: "/report/0x000000000000000000000000000000000000dead", query: "", tags: tags(5) });
  try {
    await rows(sql`delete from pass_usage`);
    process.env.HOLDER_PRIVATE_WEEK = "12";
    const s = site();
    assert.equal((await s.post(report())).status, 200);
    // Failed, refused or already used: the week gets them back.
    const once = { ...RISK, tags: tags() };
    assert.equal((await site({ answer: () => new Response("", { status: 502 }) }).post(once)).status, 502);
    assert.equal(await left(), 5);
    assert.equal((await s.post(once)).status, 200);
    assert.equal((await s.post(once)).status, 409);
    assert.equal(await left(), 6);
    // Forty at the same moment, six of them left.
    const all = await Promise.all(Array.from({ length: 40 }, () => s.post({ ...RISK, tags: tags() })));
    assert.deepEqual([all.filter((r) => r.status === 200).length, all.filter((r) => r.status === 429).length, await left()], [6, 34, 12]);
    const full = all.find((r) => r.status === 429)!;
    assert.equal(full.headers.get("x-autonomo-credits"), "kept");
    assert.equal(((await full.json()) as { error: string }).error, "week_full");
    // A tag that was turned away is still good the week after, and that week starts from nothing.
    await rows(sql`update pass_usage set day = day - 7`);
    assert.equal((await s.post(report())).status, 200);
    process.env.HOLDER_PRIVATE_WEEK = "0";
    assert.equal((await s.post({ ...RISK, tags: tags() })).status, 429);
  } finally {
    if (before === undefined) delete process.env.HOLDER_PRIVATE_WEEK;
    else process.env.HOLDER_PRIVATE_WEEK = before;
  }
  assert.deepEqual(["", "abc", "-5", "1.5", undefined, "500"].map((x) => weekLimit(x ?? "")), [14_000, 14_000, 14_000, 14_000, 14_000, 500]);
});

test("only Autonomo's own APIs, at their weight", async () => {
  const s = site();
  const at = async (a: string, n: number, path = RISK.path) => (await s.post({ api: a, path, query: "", tags: tags(n) })).status;
  assert.deepEqual([await at("creators", 1), await at("safe-swap", 1), await at("whale-watch", 5), await at("nothing", 1), await at("token-risk", 1, "/admin"), await at("token-risk", 1, "/")], [404, 404, 404, 404, 404, 404]);
  assert.deepEqual([await at("token-risk", 2), await at("token-report", 1, "/report/0x000000000000000000000000000000000000dead")], [402, 402]);
  assert.equal(s.asked.length, 0);
  assert.deepEqual(["gas-now", "token-risk", "token-report", "whale-watch"].map((x) => holderCost(APIS[x], true)), [1, 1, 5, null]);
  assert.deepEqual(holderApis(Object.values(APIS).filter((g) => g.status === "active"), official).map((x) => [x.api, x.calls]), [["token-risk", 1], ["token-report", 5], ["gas-now", 1]]);
  // The ones that ask for the caller's own wallet aren't offered.
  assert.deepEqual(["sell-check", "trade-check", "safe-swap"].map((x) => holderCost({ slug: x, status: "active", priceUsd: "0.03" }, true)), [null, null, null]);
  // How to ask is the Playground's own text, whole: the program cuts it at 400 characters.
  const offered = holderApis(Object.keys(OFFICIAL_PATHS).map((x) => api(x)), () => true, GATEWAY_USAGE);
  for (const x of offered) assert.ok(x.paths.startsWith("/") && x.paths.length <= 400, `${x.api}: ${x.paths.length}`);
  assert.match(offered.find((x) => x.api === "token-compare")!.paths, /\?tokens=/);
});

// ---------- all of it together, with a stand-in for the proof ----------

/** Shows what a real proof would, and says so in its first bytes, so the stand-in for the check can compare. */
const seen: { numbers: number[]; calls: number }[] = [];
const tagOf = (key: bigint, week: bigint, n: number) => ((key % 1_000_003n) * 1_000_000n + week * 1_000n + BigInt(n)) % FIELD || 1n;
const pretend = (values: bigint[]) => {
  const b = Buffer.alloc(PROOF_BYTES);
  values.forEach((v, i) => Buffer.from(v.toString(16).padStart(64, "0"), "hex").copy(b, i * 32));
  return b.toString("base64");
};
const prove: Prove = async ({ key, place, numbers, week, question }) => {
  assert.ok(numbers.every((n) => n < place.calls));
  seen.push({ numbers, calls: place.calls });
  const t = Array.from({ length: 5 }, (_, i) => (i < numbers.length ? tagOf(key, week, numbers[i]) : 0n));
  const values = [place.root, week, question, BigInt(numbers.length), ...t];
  return { proof: pretend(values), values };
};
const verify = async (proof: string, values: bigint[]) => proof === pretend(values);

function memory(): HolderStore & { kept: HolderState | null; writes: HolderState[] } {
  let turn: Promise<unknown> = Promise.resolve();
  const m = {
    kept: null as HolderState | null,
    writes: [] as HolderState[],
    alone: <T>(work: () => Promise<T>) => {
      const mine = turn.then(work);
      turn = mine.catch(() => {});
      return mine;
    },
    read: () => m.kept,
    write: (s: HolderState) => void m.writes.push((m.kept = structuredClone(s))),
  };
  return m;
}

/** A desk on two relays, with today's list. */
async function world(over: { answer?: () => Response | Promise<Response>; tell?: (text: string) => string; now?: () => number; forward?: (ask: HolderAsk) => Promise<DeskAnswer>; verify?: typeof verify; balances?: typeof BALANCES } = {}) {
  await rows(sql`delete from pass_spends`);
  const relays = [await relay(), await relay()];
  const s = site({ answer: over.answer });
  const now = over.now ?? (() => NOON * 1000);
  const { chain } = chainOf(over.balances ?? BALANCES, { now: () => now() / 1000 });
  const forward = async (ask: HolderAsk): Promise<DeskAnswer> => {
    const r = await s.post(ask);
    return { status: r.status, credits: r.headers.get("x-autonomo-credits") as "kept" | "spent" | null, type: "application/json", text: await r.text() };
  };
  const h = holderDesk({ home: HOME, decimals: 18, chain, seek: async () => Object.keys(over.balances ?? BALANCES), verify: over.verify ?? verify, forward: over.forward ?? forward, now });
  await h.refresh();
  h.offer(holderApis(Object.values(APIS), official));
  const holders = { ...h.holders, list: () => (over.tell ? over.tell(h.holders.list()!) : h.holders.list()) };
  const d = lineDesk({ secret: generateSecretKey(), publish: (e, to) => to.forEach((i) => links[i].send(e)), rootAt: async () => null, holds: () => false, forward: async () => assert.fail("not a pass"), holders, now });
  const links = relays.map((r, i) => relayLink({ url: r.url, me: d.key, heard: (e) => d.hear(e, i) }));
  closing.push(() => links.forEach((l) => l.close()));
  const line = { key: d.key, relays: relays.map((r) => r.url) };
  const client = (i: number, more: Partial<Parameters<typeof holderClient>[0]> = {}) => {
    const store = memory();
    const mine = chainOf(over.balances ?? BALANCES, { now: () => now() / 1000, contracts: [POOL] });
    return { store, asked: mine.asked, c: holderClient({ key: BigInt(KEYS[i]), wallet: W[i], home: HOME, decimals: 18, line, chain: mine.chain, prove, store, now, ...more }) };
  };
  return { s, h, line, relays, client };
}

test("a holder asks, and the desk only ever sees the question", async () => {
  const w = await world();
  const { c, store, asked } = w.client(2);
  const before = await c.status();
  assert.deepEqual([before.calls, before.left, before.among, before.renews], [200, 200, 5, weekStart(weekOf(TODAY) + 1)]);
  const got = await c.ask(RISK);
  assert.deepEqual([got.status, got.kept, got.body], [200, false, { light: "green" }]);
  const report = await c.ask({ api: "token-report", path: "/report/0x000000000000000000000000000000000000dead", query: "" });
  assert.deepEqual([report.status, report.calls], [200, 5]);
  assert.equal((await c.status()).left, 194);
  assert.equal(store.kept!.used.length, 6);
  // The node is asked for everybody, never for this wallet alone.
  assert.ok(asked.length && asked.every((a) => a.wallets.length === Object.keys(BALANCES).length - 1));
  // Relays see events of the line's sizes only, and nothing with the wallet or the question in it.
  const all = JSON.stringify(w.relays.flatMap((r) => r.saw));
  assert.ok(!all.includes(W[2].slice(2)) && !all.includes("risk"));
  // One key for the list and one per question: they can't be tied together.
  const callers = new Set(w.relays[0].saw.map((e) => e.pubkey).filter((k) => k !== w.line.key));
  assert.equal(callers.size, 3);
});

test("the week's calls end with the tier's number, across copies of the program", async () => {
  const w = await world();
  const [a, b] = [w.client(0), w.client(0)];
  let good = 0;
  const stops: string[] = [];
  for (let i = 0; i < 12; i++) {
    for (const { c } of [a, b]) await c.ask(RISK).then((r) => void (r.status === 200 && good++), (e: Error) => stops.push(e.message));
  }
  assert.equal(good, 20);
  assert.ok(stops.length === 4 && stops.every((m) => /0 are left|another copy/.test(m)), stops.join());
});

test("a new week gives new calls, and last week's can't be used", async () => {
  let t = NOON * 1000;
  const w = await world({ now: () => t });
  const { c, store } = w.client(0);
  await c.ask(RISK);
  assert.equal((await c.status()).left, 19);
  t += 7 * DAY_S * 1000;
  // The desk's list is a week old now: said so, and nothing is asked with it.
  await assert.rejects(c.ask(RISK), HolderStop);
  store.kept = { ...store.kept!, week: weekOf(TODAY) };
  const now = await world();
  for (const [week, says] of [[0, null], [-1, 409], [1, 409]] as const) assert.equal(now.h.holders.late(message({ week: weekOf(TODAY) + week }) as never)?.status ?? null, says);
});

test("a list that isn't the chain's is refused, and nothing is asked", async () => {
  const cut = (f: (d: Record<string, unknown> & { holders: string[] }) => void) => (text: string) => {
    const d = JSON.parse(text);
    f(d);
    return JSON.stringify(d);
  };
  const lies: [string, (text: string) => string, RegExp][] = [
    ["half the holders", cut((d) => (d.holders = d.holders.filter((_, i) => i % 2))), /leaves out some holders/],
    ["one missing", cut((d) => (d.holders = d.holders.filter((w) => w !== W[0]))), /leaves out some holders/],
    ["another root", cut((d) => (d.root = "12345")), /isn't the one on the chain/],
    ["an old day", cut((d) => (d.day = TODAY - 3)), /out of date/],
    ["a day to come", cut((d) => (d.day = TODAY + 1)), /out of date/],
    ["no list", () => "null", /didn't send/],
  ];
  for (const [what, tell, says] of lies) {
    const w = await world({ tell });
    const { c } = w.client(2);
    await assert.rejects(c.ask(RISK), says, what);
    assert.equal(w.s.asked.length, 0);
  }
  // Wrong first blocks only cost time: they are searched for again.
  const w = await world({ tell: cut((d) => (d.midnights = [5, 6, 7, 8, 9, 10, 11])) });
  assert.equal((await w.client(2).c.ask(RISK)).status, 200);
});

test("what becomes of a call when something goes wrong", async () => {
  // The API failed: kept, and used last.
  const w = await world({ answer: () => Response.json({ error: "x" }, { status: 404 }) });
  const { c, store } = w.client(0);
  const r = await c.ask(RISK);
  assert.deepEqual([r.status, r.kept, store.kept!.used.length, store.kept!.shown.length], [404, true, 0, 1]);
  const shown = store.kept!.shown[0];
  assert.ok(Array.from({ length: 200 }, () => pickNumbers(20, { used: [], shown: [shown] }, 1)![0]).every((n) => n !== shown));

  // Written down as used before it leaves.
  const at = store.writes.findIndex((s) => s.used.length === 1);
  assert.ok(at >= 0 && store.writes[at + 1].used.length === 0);

  // The answer got lost: nobody knows, so it stays used.
  const lost = await world({ forward: async () => Promise.reject(new Error("cut")) });
  const l = lost.client(0);
  const said = await l.c.ask(RISK);
  assert.deepEqual([said.status, said.kept, l.store.kept!.used.length], [502, false, 1]);

  // The check itself broke: kept.
  const broken = await world({ verify: async () => Promise.reject(new Error("tool gone")) });
  const b = broken.client(0);
  assert.deepEqual([(await b.c.ask(RISK)).status, b.store.kept!.used.length], [503, 0]);

  // No relay to be reached: said so, the call is untouched, and no other way is tried.
  const real = globalThis.fetch;
  let direct = 0;
  globalThis.fetch = (async () => (direct++, new Response("{}"))) as typeof fetch;
  try {
    const off = w.client(0, { open: async () => Promise.reject(new NoLine("no relay")) });
    off.store.kept = { ...store.kept!, shown: [] };
    await assert.rejects(off.c.ask(RISK), NoLine);
    assert.deepEqual([off.store.kept!.used, off.store.kept!.shown, direct], [[], [], 0]);
  } finally {
    globalThis.fetch = real;
  }
});

test("wallets without calls, unknown APIs and false proofs get nothing", async () => {
  const w = await world();
  await assert.rejects(w.client(5).c.ask(RISK), /isn't in today's list/);
  assert.equal((await w.client(5).c.status()).calls, 0);
  await assert.rejects(w.client(2).c.ask({ ...RISK, api: "creators" }), /No API called creators/);
  await assert.rejects(w.client(2).c.ask({ ...RISK, path: "risk" }), HolderStop);
  // A proof for another question, changed on its way out.
  const swap = w.client(2, { prove: async (a) => ({ ...(await prove(a)), proof: pretend([1n]) }) });
  const r = await swap.c.ask(RISK);
  assert.deepEqual([r.status, r.kept], [402, true]);
  // A prover that shows something else is caught before anything leaves.
  const odd = w.client(2, { prove: async (a) => { const p = await prove(a); p.values[2] += 1n; return p; } });
  await assert.rejects(odd.c.ask(RISK), /something else/);
  assert.equal(w.s.asked.length, 0);
});

test("no list goes out before the desk knows the APIs", async () => {
  const { chain } = chainOf(BALANCES);
  const h = holderDesk({ home: HOME, decimals: 18, chain, seek: async () => Object.keys(BALANCES), verify, forward: async () => assert.fail("nothing is asked"), now: () => NOON * 1000 });
  await h.refresh();
  assert.equal(h.holders.list(), null, "a program would keep a list without APIs all day");
  h.offer([]);
  assert.equal(h.holders.list(), null);
  h.offer(holderApis(Object.values(APIS), official));
  const first = JSON.parse(h.holders.list()!) as { apis: unknown[]; day: number };
  assert.deepEqual([first.apis.length > 0, first.day], [true, TODAY]);
  // The site answers with none for a moment: what was known stays.
  h.offer([]);
  assert.deepEqual(JSON.parse(h.holders.list()!), first);
});

test("the desk moves on to the new day's list, and yesterday's still works meanwhile", async () => {
  let t = NOON * 1000;
  const w = await world({ now: () => t });
  assert.equal(await w.h.refresh(), false, "once a day");
  const first = JSON.parse(w.h.holders.list()!) as { day: number };
  t += DAY_S * 1000;
  assert.equal(await w.h.refresh(), true);
  assert.equal((JSON.parse(w.h.holders.list()!) as { day: number }).day, first.day + 1);
  const call = (day: number) => ({ ...message({ day }), week: weekOf(TODAY) }) as never;
  assert.equal(w.h.holders.late(call(first.day)), null);
  assert.equal(w.h.holders.late(call(first.day + 1)), null);
  assert.equal(w.h.holders.late(call(first.day - 1))?.status, 409);
  t += DAY_S * 1000;
  await w.h.refresh();
  assert.equal(w.h.holders.late(call(first.day))?.status, 409);
  // The chain can't be read for two days: the last list isn't good for ever.
  assert.equal(w.h.holders.late(call(first.day + 2)), null);
  t += 2 * DAY_S * 1000;
  assert.equal(w.h.holders.late(call(first.day + 2))?.status, 409);
});

test("the file kept between runs", async () => {
  const { holderStore } = (await import(new URL("../../../mcp-private/src/store.mjs", import.meta.url).href)) as { holderStore: (dir: string, wallet: string) => HolderStore };
  const dir = mkdtempSync(join(tmpdir(), "holder-"));
  const [a, b] = [holderStore(dir, W[0]), holderStore(dir, W[0])];
  assert.equal(a.read(), null);
  const s: HolderState = { week: 1, used: [3], shown: [], list: null };
  a.write(s);
  assert.deepEqual(b.read(), s);
  // Two copies never work at the same time.
  let inside = 0;
  let most = 0;
  const work = async () => {
    most = Math.max(most, ++inside);
    await new Promise((go) => setTimeout(go, 20));
    inside--;
  };
  await Promise.all([a.alone(work), b.alone(work), a.alone(work), b.alone(work), a.alone(() => Promise.reject(new Error("x"))).catch(() => {})]);
  assert.equal(most, 1);
  const { readdirSync } = await import("node:fs");
  const files = readdirSync(dir);
  assert.ok(files.length === 1 && !files[0].includes(W[0].slice(2, 10)), "the name doesn't tell the wallet");
  if (process.platform !== "win32") assert.equal(statSync(join(dir, files[0])).mode & 0o077, 0);
  writeFileSync(join(dir, files[0]), '{"week":1,"used":["x"');
  assert.equal(a.read(), null, "a damaged file is as good as none");
});

test("the public file the proofs are built on must be the right one", async () => {
  type Setup = { points: number; sha256: string };
  const { setupFolder, fingerprint, POINTS, TAU_G2 } = (await import(new URL("../../../mcp-private/setup.mjs", import.meta.url).href)) as {
    setupFolder: (folder: string, setup?: Setup) => Promise<string>; fingerprint: (b: Buffer) => string; POINTS: number; TAU_G2: string;
  };
  const good = Buffer.alloc(POINTS * 32, 3);
  const setup = { points: POINTS, sha256: fingerprint(good) };
  const dir = join(mkdtempSync(join(tmpdir(), "setup-")), "s");
  const at = join(dir, "bn254_g1_compressed.dat");
  const real = globalThis.fetch;
  let serve: (url: string, range: string | null) => Response = () => new Response("", { status: 500 });
  const asked: string[] = [];
  globalThis.fetch = (async (u: string, o: RequestInit) => (asked.push(u), serve(u, new Headers(o.headers).get("range")))) as typeof fetch;
  try {
    await assert.rejects(setupFolder(dir, { ...setup, sha256: "" }), /isn't filled in/);
    await assert.rejects(setupFolder(dir, setup), /can't be downloaded/);
    assert.ok(asked.length === 2 && asked.every((u) => u.startsWith("https://")));
    const evil = Buffer.from(good);
    evil[40] ^= 1;
    serve = () => new Response(evil, { status: 206 });
    await assert.rejects(setupFolder(dir, setup), /isn't the right one/);
    assert.equal(existsSync(at), false, "a wrong file is never written");
    serve = (_u, range) => (range === `bytes=0-${POINTS * 32 - 1}` ? new Response(good, { status: 206 }) : assert.fail("the whole file was asked for"));
    assert.equal(await setupFolder(dir, setup), dir);
    // Kept, and not fetched again. Changed on disk, it is.
    asked.length = 0;
    await setupFolder(dir, setup);
    assert.equal(asked.length, 0);
    writeFileSync(at, evil);
    await setupFolder(dir, setup);
    assert.deepEqual([asked.length, fingerprint(readFileSync(at))], [1, setup.sha256]);
    assert.equal(readFileSync(join(dir, "bn254_g2.dat")).toString("hex"), TAU_G2);
  } finally {
    globalThis.fetch = real;
  }
  // The tool itself is told where that folder is, in the one way it listens to.
  const code = readFileSync(new URL("../../../mcp-private/proof.mjs", import.meta.url), "utf8");
  assert.match(code, /process\.env\.CRS_PATH = await setupFolder\(folder\);/);
  assert.match(code, /backend: BackendType\.NativeUnixSocket/);
});

// ---------- the circuit itself ----------

const NOIR = new URL("../../../mcp-private/node_modules/@noir-lang/noir_js/package.json", import.meta.url);
test("the circuit: who gets through, and who doesn't", { skip: existsSync(NOIR) ? false : "run `npm ci --ignore-scripts` in mcp-private to test the circuit" }, async () => {
  const { Noir } = (await import(new URL("../../../mcp-private/node_modules/@noir-lang/noir_js/lib/index.mjs", import.meta.url).href)) as { Noir: new (c: unknown) => { execute: (i: object) => Promise<{ returnValue: string[] }> } };
  const noir = new Noir(JSON.parse(readFileSync(new URL("../../../mcp-private/circuit.json", import.meta.url), "utf8")));
  const LIMB = (1n << 120n) - 1n;
  const holders: Holder[] = W.map((wallet, i) => ({ wallet, calls: [20, 40, 100, 200, 20, 40][i] }));
  // A wallet whose key is so small that the key plus the curve's order still fits in 256 bits.
  const SMALL = 5n;
  const small = privateKeyToAccount(`0x${SMALL.toString(16).padStart(64, "0")}`).address.toLowerCase() as Hex;
  holders.push({ wallet: small, calls: 20 });
  const root = holderRoot(holders);
  type Over = Partial<{ key: bigint; calls: number; numbers: number[]; count: number; root: bigint; week: string; question: string; place: Hex }>;
  const run = async (i: number, o: Over = {}) => {
    const key = o.key ?? BigInt(KEYS[i]);
    const place = holderPlace(holders, o.place ?? W[i])!;
    const numbers = o.numbers ?? [0];
    const r = await noir.execute({
      key: [key & LIMB, (key >> 120n) & LIMB, key >> 240n].map(String),
      calls: o.calls ?? place.calls,
      numbers: Array.from({ length: 5 }, (_, n) => numbers[n] ?? 0),
      path: place.path.map(String), right: place.right,
      root: String(o.root ?? root), week: o.week ?? "9", question: o.question ?? "4", count: o.count ?? numbers.length,
    });
    return r.returnValue.map(BigInt);
  };
  const mine = await run(0, { numbers: [0, 19] });
  assert.ok(mine[0] > 0n && mine[1] > 0n && mine[0] !== mine[1] && mine.slice(2).every((t) => t === 0n));
  // The same call gives the same tag whatever is asked. Another call, week or wallet gives another.
  assert.equal((await run(0, { question: "5" }))[0], mine[0]);
  const others = [(await run(0, { week: "10" }))[0], (await run(1))[0], (await run(0, { numbers: [1] }))[0]];
  assert.equal(new Set([mine[0], ...others]).size, 4);
  assert.equal((await run(3, { numbers: [199] })).length, 5);

  assert.ok((await run(0, { place: small, key: SMALL }))[0] > 0n);
  const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
  const no: [string, () => Promise<unknown>][] = [
    ["a call past the tier", () => run(0, { numbers: [20] })],
    ["one of five past the tier", () => run(0, { numbers: [0, 1, 2, 3, 20] })],
    ["a higher tier than the list says", () => run(0, { calls: 200, numbers: [150] })],
    ["a wallet that isn't in the list", () => run(0, { key: BigInt(generatePrivateKey()) })],
    ["someone else's place", () => run(0, { place: W[3] })],
    ["another list", () => run(0, { root: root + 1n })],
    ["no calls at all", () => run(0, { numbers: [], count: 0 })],
    ["six calls", () => run(3, { numbers: [0, 1, 2, 3, 4], count: 6 })],
    ["the key plus the curve's order: the same wallet, other tags", () => run(0, { place: small, key: SMALL + N })],
    ["no key", () => run(0, { key: 0n })],
  ];
  for (const [what, go] of no) await assert.rejects(go, Error, what);
});

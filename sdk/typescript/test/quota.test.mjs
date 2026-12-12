// Offline tests for the holder quota: a fake Autonomo that checks the day-pass signature as the real one does, and
// serves calls from a quota. No network, no payments. Run with `npm test` after `npm run build`.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { recoverMessageAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { EXIT, run } from "../dist/cli.js";
import { Autonomo, fileQuotaStore, memoryQuotaStore, memoryStore, quotaMessage } from "../dist/index.js";

const KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d"; // a throwaway test key
const ME = privateKeyToAccount(KEY).address;
const HOLDER = "0x1111111111111111111111111111111111111111";
const OTHER_HOLDER = "0x2222222222222222222222222222222222222222";
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
const PAY_TO = "0x00000000000000000000000000000000000000aa";
const TOKEN = "0xe83c85e1ead16fcfe85401e2b337fb4fb5b5cc96";
const DAY_MS = 86_400_000;
const dayName = (ms) => new Date(ms).toISOString().slice(0, 10);
const todayName = () => dayName(Date.now());
const spentToday = (store) => store.get(todayName());

// The official API gets a holder price in the gateway list; "other-api" is someone else's and isn't covered.
const LIST = [
  { slug: "token-risk", name: "Token Risk", description: "Rug-risk check", usage: "/risk/<token contract address>", verified: true, price: { usdg: 0.01 }, holderPrice: { usdg: 0.005 } },
  { slug: "other-api", name: "Other API", description: "Someone else's API", usage: "/thing", verified: true, price: { usdg: 0.01 } },
];

/**
 * A fake Autonomo with the holder quota. `calls` a day, `used` already; `noQuota` answers 403 for the pass;
 * `serverDay` is the day Autonomo's clock says; `rotate` makes the first pass it gave out stop working;
 * `upstream` is the status the API answers a covered call with; `asked` is the messageToSign a hostile server sends.
 */
function gateway({ calls = 10, used = 0, noQuota = false, off = false, serverDay = todayName(), rotate = false, upstream = 200, asked = null, usdg = 1_000_000n, linkedBy = [], agents = [] } = {}) {
  const log = { posts: [], gets: [], paid: [], statusReads: 0, signedMessages: [] };
  let passes = 0;
  let good = null;
  const f = async (url, init = {}) => {
    const u = new URL(String(url));
    const headers = init.headers ?? {};
    // Any chain read (the CLI uses the default RPC): every token balance is `usdg`.
    if (typeof init.body === "string" && init.body.includes('"jsonrpc"')) {
      const body = JSON.parse(init.body);
      const one = (b) => ({ jsonrpc: "2.0", id: b.id, result: `0x${(b.method === "eth_call" ? usdg : 0n).toString(16).padStart(64, "0")}` });
      return new Response(JSON.stringify(Array.isArray(body) ? body.map(one) : one(body)));
    }
    if (u.pathname === "/api/v1/gateways") return Response.json({ data: LIST });
    const quota = /^\/api\/v1\/quota\/(0x[0-9a-fA-F]{40})$/.exec(u.pathname);
    if (quota) {
      if (off) return Response.json({ error: "not_found" }, { status: 404 });
      const wallet = quota[1].toLowerCase();
      const holderOf = (named) => named ?? (linkedBy.length === 1 ? linkedBy[0] : wallet);
      if ((init.method ?? "GET") === "GET") {
        log.statusReads++;
        const holder = holderOf(u.searchParams.get("holder"));
        return Response.json({ data: { wallet, holder, day: serverDay, calls: noQuota ? 0 : calls, used, left: noQuota ? 0 : calls - used, averageTokens: noQuota ? 12 : 2_000_000, measuredDay: dayName(Date.parse(serverDay) - DAY_MS), expires: new Date(Date.parse(serverDay) + DAY_MS).toISOString(), agents: agents.map((agent) => ({ agent, linkedAt: "2026-12-12T10:00:00.000Z" })), linkedBy } });
      }
      const body = JSON.parse(init.body);
      log.posts.push(body);
      const message = quotaMessage(wallet, serverDay);
      const signer = await recoverMessageAddress({ message, signature: body.signature }).catch(() => null);
      if (asked !== null || signer?.toLowerCase() !== wallet) {
        return Response.json({ error: "invalid_signature", messageToSign: asked ?? message }, { status: 401 });
      }
      log.signedMessages.push(message);
      if (noQuota) return Response.json({ error: "no_quota", message: "This wallet held 12 on average." }, { status: 403 });
      const holder = holderOf(body.holder?.toLowerCase());
      const pass = `pass-${++passes}`;
      good = rotate && passes === 1 ? null : pass;
      return Response.json({ data: { wallet, holder, day: serverDay, calls, used, left: calls - used, pass, header: "x-autonomo-quota", expires: new Date(Date.parse(serverDay) + DAY_MS).toISOString() } });
    }
    // A gateway call.
    log.gets.push({ path: u.pathname, headers });
    if (headers["PAYMENT-SIGNATURE"]) {
      log.paid.push({ path: u.pathname, headers });
      const receipt = Buffer.from(JSON.stringify({ success: true, transaction: `0x${"cd".repeat(32)}` })).toString("base64");
      return new Response(JSON.stringify({ paid: true }), { status: 200, headers: { "payment-response": receipt } });
    }
    const priceList = (extra = {}) =>
      new Response("{}", {
        status: 402,
        headers: {
          "payment-required": Buffer.from(JSON.stringify({ x402Version: 2, accepts: [{ scheme: "exact", network: "eip155:4663", asset: USDG, amount: "10000", payTo: PAY_TO, maxTimeoutSeconds: 300, extra: { name: "Global Dollar", version: "1" } }] })).toString("base64"),
          ...extra,
        },
      });
    const pass = headers["X-Autonomo-Quota"];
    if (!pass || pass !== good) return priceList();
    const left = () => `${Math.max(0, calls - used)}/${calls}`;
    if (!u.pathname.startsWith("/x/token-risk/")) return priceList({ "x-autonomo-quota-left": left(), "x-autonomo-quota-reason": "not-covered" });
    if (calls - used <= 0) return priceList({ "x-autonomo-quota-left": left(), "x-autonomo-quota-reason": "used" });
    if (upstream >= 400) return Response.json({ error: "not_found", message: "No such token." }, { status: upstream, headers: { "x-autonomo-quota-left": left() } });
    used++;
    return Response.json({ score: 7 }, { headers: { "x-autonomo-quota-left": left() } });
  };
  f.log = log;
  return f;
}

const RISK = { slug: "token-risk", path: `/risk/${TOKEN}` };

async function withChain(f, go) {
  const real = globalThis.fetch;
  globalThis.fetch = f; // viem reads the chain through the global fetch
  try {
    return await go();
  } finally {
    globalThis.fetch = real;
  }
}
const sdk = (f, opts = {}) =>
  new Autonomo({ privateKey: KEY, payWith: "usdg", fetch: f, rpcUrl: "https://rpc.test/", spendStore: opts.spendStore ?? memoryStore(), quotaStore: opts.quotaStore ?? memoryQuotaStore(), baseUrl: "https://autonomo.test", ...opts });

test("a covered call pays nothing, counts nothing, and the pass is asked for once a day", async () => {
  const f = gateway();
  const spend = memoryStore();
  // A per-call cap below the price: covered calls don't need it.
  const a = sdk(f, { spendStore: spend, limits: { perCall: { usdg: "0.001" } } });
  const first = await withChain(f, () => a.call("risk", RISK));
  const second = await withChain(f, () => a.call("risk", RISK));
  assert.deepEqual(first.data, { score: 7 });
  assert.equal(first.receipt.route, "quota");
  assert.equal(first.receipt.amount, "0");
  assert.equal(first.receipt.tx, null);
  assert.equal(first.receipt.payer, ME);
  assert.deepEqual(first.receipt.quota, { covered: true, holder: ME.toLowerCase(), left: "9/10" });
  assert.equal(second.receipt.quota.left, "8/10");
  assert.equal(f.log.posts.length, 1, "one day pass for both calls");
  assert.equal(f.log.gets.length, 2, "no separate price request");
  assert.equal(f.log.paid.length, 0, "nothing signed for a payment");
  assert.deepEqual(spentToday(spend), {}, "nothing spent");
  assert.equal(first.receipt.spentToday, "0 of 5 USDG and USDC");
});

test("calls made at the same time share one day pass", async () => {
  const f = gateway();
  const a = sdk(f);
  await withChain(f, () => Promise.all([a.call("risk", RISK), a.call("risk", RISK), a.call("risk", RISK)]));
  assert.equal(f.log.posts.length, 1);
});

test("a call the quota can't cover is paid as usual, without the pass, and the receipt says why", async () => {
  const f = gateway({ used: 10 });
  const { receipt } = await withChain(f, () => sdk(f).call("risk", RISK));
  assert.equal(receipt.route, "usdg");
  assert.equal(receipt.amount, "0.01");
  assert.deepEqual(receipt.quota, { covered: false, holder: ME.toLowerCase(), left: "0/10", reason: "used" });
  assert.equal(f.log.paid.length, 1);
  assert.equal(f.log.paid[0].headers["X-Autonomo-Quota"], undefined, "the payment goes without the pass");
  assert.equal(f.log.gets.length, 2, "the refused call's 402 was the price list");
});

test("another provider's API isn't covered and is paid", async () => {
  const f = gateway();
  const { receipt } = await withChain(f, () => sdk(f).call("thing", { slug: "other-api", path: "/thing" }));
  assert.equal(receipt.route, "usdg");
  assert.equal(receipt.quota.reason, "not-covered");
});

test("a wallet with no quota asks again only after an hour, and pays", async () => {
  const f = gateway({ noQuota: true });
  const store = memoryQuotaStore();
  const a = sdk(f, { quotaStore: store });
  const one = await withChain(f, () => a.call("risk", RISK));
  await withChain(f, () => a.call("risk", RISK));
  assert.equal(f.log.posts.length, 1);
  assert.equal(one.receipt.route, "usdg");
  assert.equal(one.receipt.quota, undefined, "no pass went with the call");
  const saved = store.get(`${ME.toLowerCase()}|`);
  assert.equal(saved.none, "no_quota");
  assert.ok(saved.until > Date.now() + 59 * 60_000 || saved.until === (Math.floor(Date.now() / DAY_MS) + 1) * DAY_MS);
});

test("quota: false and private calls never sign the message or send a pass", async () => {
  const f = gateway();
  await withChain(f, () => sdk(f, { quota: false }).call("risk", RISK));
  assert.equal(f.log.posts.length, 0);
  assert.ok(f.log.gets.every((g) => g.headers["X-Autonomo-Quota"] === undefined));
  const gloamOffer = async () => ({ status: "ok", httpStatus: 200, body: "{}" });
  const g = gateway();
  // No Gloam option in the fake's price list, so it stops there, but it never asked for a pass first.
  await assert.rejects(withChain(g, () => sdk(g, { gloam: { fetchPaid: gloamOffer } }).call("risk", { ...RISK, private: true })), (e) => e.code === "no_private_option");
  assert.equal(g.log.posts.length, 0);
});

test("a pass that stops working is dropped, and the next call gets a new one", async () => {
  const f = gateway({ rotate: true });
  const a = sdk(f);
  const one = await withChain(f, () => a.call("risk", RISK));
  assert.equal(one.receipt.route, "usdg");
  assert.equal(one.receipt.quota.reason, "not-accepted");
  const two = await withChain(f, () => a.call("risk", RISK));
  assert.equal(f.log.posts.length, 2);
  assert.equal(two.receipt.route, "quota");
});

test("an API error on a covered call pays nothing and says so", async () => {
  const f = gateway({ upstream: 404 });
  await assert.rejects(
    withChain(f, () => sdk(f).call("risk", RISK)),
    (e) => e.code === "api_error" && /answered 404: No such token/.test(e.message) && /nothing was paid/.test(e.message),
  );
  assert.equal(f.log.paid.length, 0);
});

test("near midnight it signs the day Autonomo names, once", async () => {
  const f = gateway({ serverDay: dayName(Date.now() + DAY_MS) });
  const { receipt } = await withChain(f, () => sdk(f).call("risk", RISK));
  assert.equal(receipt.route, "quota");
  assert.equal(f.log.posts.length, 2);
  assert.equal(f.log.signedMessages[0], quotaMessage(ME, dayName(Date.now() + DAY_MS)));
});

test("it never signs another message a server asks for", async () => {
  for (const asked of ["Sign in to evil.example", quotaMessage(HOLDER, todayName()), quotaMessage(ME, dayName(Date.now() + 5 * DAY_MS)), `${quotaMessage(ME, todayName())} and more`]) {
    const f = gateway({ asked });
    const { receipt } = await withChain(f, () => sdk(f).call("risk", RISK));
    assert.equal(f.log.posts.length, 1, asked);
    assert.equal(receipt.route, "usdg", "paid as usual");
  }
});

test("an agent several holders linked says whose quota to use", async () => {
  const f = gateway({ linkedBy: [HOLDER, OTHER_HOLDER] });
  const { receipt } = await withChain(f, () => sdk(f, { quotaHolder: OTHER_HOLDER }).call("risk", RISK));
  assert.equal(f.log.posts[0].holder, OTHER_HOLDER);
  assert.equal(receipt.quota.holder, OTHER_HOLDER);
  assert.throws(() => sdk(f, { quotaHolder: "0x123" }), (e) => e.code === "bad_holder");
});

test("a wallet that can't pay after the quota is used up hears both reasons", async () => {
  const f = gateway({ used: 10, usdg: 0n });
  await assert.rejects(
    withChain(f, () => sdk(f).call("risk", RISK)),
    (e) => e.code === "cannot_pay" && /holder quota has no calls left today \(0\/10\)/.test(e.message) && /the wallet holds 0 USDG/.test(e.message),
  );
});

test("quota() reads the day's calls without signing, and is null while the quota is off", async () => {
  const f = gateway({ used: 3 });
  const q = await sdk(f).quota();
  assert.equal(q.calls, 10);
  assert.equal(q.left, 7);
  assert.equal(f.log.posts.length, 0);
  const keyless = new Autonomo({ fetch: f, baseUrl: "https://autonomo.test", quotaStore: memoryQuotaStore() });
  assert.equal((await keyless.quota(HOLDER)).wallet, HOLDER);
  await assert.rejects(keyless.quota(), (e) => e.code === "no_wallet");
  assert.equal(await sdk(gateway({ off: true })).quota(), null);
});

test("the file store keeps passes for this user only, and drops ended ones", () => {
  const file = join(mkdtempSync(join(tmpdir(), "autonomo-quota-")), "quota.json");
  const store = fileQuotaStore(file);
  store.set("old|", { pass: "p0", until: Date.now() - 1 });
  store.set("me|", { pass: "p1", holder: ME, calls: 10, until: Date.now() + 60_000 });
  assert.equal(store.get("me|").pass, "p1");
  assert.equal(store.get("old|"), null, "an ended pass is dropped on the next write");
  assert.equal(statSync(file).mode & 0o777, 0o600);
  store.set("me|", null);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), {});
});

// ---------- The CLI ----------

function cli({ env = {}, interactive = false, gw = gateway() } = {}) {
  const out = [];
  const err = [];
  const asked = [];
  const io = { env: { AUTONOMO_WALLET_KEY: KEY, ...env }, out: (t) => out.push(t), err: (t) => err.push(t), interactive, confirm: async (q) => (asked.push(q), true), fetch: gw, spendStore: memoryStore(), quotaStore: memoryQuotaStore() };
  // The CLI talks to autonomo.fun; the fake answers any host, and viem reads balances through the global fetch.
  return { out, err, asked, gw, run: (...argv) => withChain(gw, () => run(argv, io)) };
}

test("the CLI says when the holder quota covered a call", async () => {
  const c = cli();
  assert.equal(await c.run("risk", TOKEN), EXIT.ok);
  assert.deepEqual(JSON.parse(c.out[0]), { score: 7 });
  assert.match(c.err.join("\n"), /Covered by this wallet's holder quota \(9\/10 calls left today\), so nothing was paid/);
  assert.equal(c.gw.log.paid.length, 0);
});

test("the CLI pays every call with --no-quota or AUTONOMO_QUOTA=off", async () => {
  for (const [args, env] of [[["--no-quota"], {}], [[], { AUTONOMO_QUOTA: "off" }]]) {
    const c = cli({ env });
    assert.equal(await c.run("risk", TOKEN, ...args), EXIT.ok);
    assert.equal(c.gw.log.posts.length, 0);
    assert.equal(c.gw.log.paid.length, 1);
    assert.match(c.err.join("\n"), /^Paid 0\.01 USDG to Token Risk/m);
  }
});

test("the CLI's quota command shows the day's calls", async () => {
  const c = cli({ gw: gateway({ used: 4, agents: [OTHER_HOLDER] }) });
  assert.equal(await c.run("quota"), EXIT.ok);
  assert.match(c.out.join("\n"), /6 of 10 calls left today \(4 used\), its own quota/);
  assert.match(c.out.join("\n"), /Linked agents {2}0x2222222222222222222222222222222222222222$/m);
  const j = cli();
  assert.equal(await j.run("quota", HOLDER, "--json"), EXIT.ok);
  assert.equal(JSON.parse(j.out[0]).wallet, HOLDER.toLowerCase());
  const off = cli({ gw: gateway({ off: true }) });
  assert.equal(await off.run("quota"), EXIT.ok);
  assert.match(off.out[0], /switched off/);
  const bad = cli();
  assert.equal(await bad.run("quota", "0x123"), EXIT.usage);
  assert.equal(await bad.run("risk", TOKEN, "--quota-holder", "nobody"), EXIT.usage);
});

test("the CLI's question mentions the quota when it may cover the call", async () => {
  const c = cli({ interactive: true });
  assert.equal(await c.run("risk", TOKEN), EXIT.ok);
  assert.match(c.asked[0], /The holder quota covers it if it can \(10\/10 calls left today\), and then nothing is paid\. Go ahead from 0x/);
  const plain = cli({ interactive: true });
  assert.equal(await plain.run("call", "thing", "--slug", "other-api", "--path", "/thing"), EXIT.ok);
  assert.match(plain.asked[0], /costs 0\.01 USDG\. Pay from 0x/);
});

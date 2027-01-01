// Offline tests for runs with nobody watching: the spend record, the key's second name, and ref codes. No network, no
// wallet balance, no payments. Run with `npm test` after `npm run build`.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { privateKeyToAccount } from "viem/accounts";
import { EXIT, run } from "../dist/cli.js";
import { Autonomo, fileStore, memoryQuotaStore, memoryStore } from "../dist/index.js";

const KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d"; // a throwaway test key
const OTHER = `0x${"22".repeat(32)}`; // another one
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
const PAY_TO = "0x00000000000000000000000000000000000000aa";
const TOKEN = "0x86b57bcb9d249cf096cf8e21426c9dc9cafdec49";
const DAY = () => new Date().toISOString().slice(0, 10);

// A fake Autonomo that prices every call at 0.01 USDG and settles it, on a fake chain where every wallet is funded.
// With `quota`, it also gives any wallet a day pass and serves calls that carry it.
function gateway({ quota = false } = {}) {
  const log = { paid: [], urls: [], passes: 0 };
  const f = async (url, init = {}) => {
    const u = new URL(String(url));
    const headers = init.headers ?? {};
    if (u.hostname.endsWith("robinhood.com") || u.hostname === "rpc.test") {
      const body = JSON.parse(init.body);
      const answer = (b) => ({ jsonrpc: "2.0", id: b.id, result: `0x${(10n ** 12n).toString(16).padStart(64, "0")}` });
      return Response.json(Array.isArray(body) ? body.map(answer) : answer(body));
    }
    if (u.pathname === "/api/v1/gateways") {
      return Response.json({ data: ["token-risk", "new-launches"].map((slug) => ({ slug, name: slug, description: "", usage: "/", price: { usdg: 0.01 } })) });
    }
    if (u.pathname.startsWith("/api/v1/quota")) {
      if (!quota) return Response.json({ error: "no_quota" }, { status: 403 });
      log.passes++;
      const wallet = privateKeyToAccount(KEY).address.toLowerCase();
      return Response.json({ data: { wallet, holder: wallet, day: DAY(), calls: 10, used: 0, left: 10, pass: "pass", header: "x-autonomo-quota", expires: new Date(Date.now() + 3_600_000).toISOString() } });
    }
    log.urls.push(u.pathname + u.search);
    if (quota && headers["X-Autonomo-Quota"] === "pass") return Response.json({ score: 7 }, { headers: { "x-autonomo-quota-left": "9/10" } });
    if (headers["PAYMENT-SIGNATURE"]) {
      log.paid.push(headers);
      const receipt = Buffer.from(JSON.stringify({ success: true, transaction: `0x${"cd".repeat(32)}` })).toString("base64");
      return Response.json({ score: 7 }, { headers: { "payment-response": receipt } });
    }
    const accepts = [{ scheme: "exact", network: "eip155:4663", asset: USDG, amount: "10000", payTo: PAY_TO, maxTimeoutSeconds: 300, extra: { name: "Global Dollar", version: "1" } }];
    return new Response("{}", { status: 402, headers: { "payment-required": Buffer.from(JSON.stringify({ x402Version: 2, accepts })).toString("base64") } });
  };
  f.log = log;
  return f;
}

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
  new Autonomo({ privateKey: KEY, payWith: "usdg", quota: false, fetch: f, rpcUrl: "https://rpc.test/", spendStore: memoryStore(), quotaStore: memoryQuotaStore(), baseUrl: "https://autonomo.test", ...opts });
const RISK = { slug: "token-risk", path: `/risk/${TOKEN}` };

// The command, with its own spend file unless a store is given.
function cli(f, env = {}, extra = {}) {
  const out = [];
  const err = [];
  const io = { env, out: (t) => out.push(t), err: (t) => err.push(t), interactive: false, confirm: async () => true, fetch: f, quotaStore: memoryQuotaStore(), ...extra };
  return { out, err, run: (...argv) => withChain(f, () => run(argv, io)) };
}
const dir = () => mkdtempSync(join(tmpdir(), "autonomo-"));
// A path nobody can write, root included: its folder is a file.
const unwritable = () => {
  const file = join(dir(), "a-file");
  writeFileSync(file, "");
  return join(file, "spend.json");
};

test("--spend-file keeps the day's total between runs, and the daily limit holds across them", async () => {
  const f = gateway();
  const file = join(dir(), "memory", "autonomo", "spend.json");
  const args = ["risk", TOKEN, "--json", "--no-quota", "--daily", "0.02", "--spend-file", file];
  for (const [n, total] of [[1, "10000"], [2, "20000"]]) {
    const c = cli(f, { AUTONOMO_WALLET_KEY: KEY });
    assert.equal(await c.run(...args), EXIT.ok, `call ${n}: ${c.err}`);
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { date: DAY(), usdg: total });
  }
  const third = cli(f, { AUTONOMO_WALLET_KEY: KEY });
  assert.equal(await third.run(...args), EXIT.overLimit);
  assert.equal(f.log.paid.length, 2, "the third call paid nothing");
  const fromEnv = cli(f, { AUTONOMO_SPEND_FILE: file });
  assert.equal(await fromEnv.run("spend", "--json"), EXIT.ok);
  assert.match(fromEnv.out[0], /0\.02/);
});

test("a spend record that can't be written stops the call before it pays", async () => {
  const f = gateway();
  const c = cli(f, { AUTONOMO_WALLET_KEY: KEY });
  assert.equal(await c.run("risk", TOKEN, "--json", "--no-quota", "--spend-file", unwritable()), EXIT.failed);
  const { error } = JSON.parse(c.err[0]);
  assert.equal(error.code, "spend_record");
  assert.match(error.message, /^Not paid: the spend record at .* can't be written/);
  assert.equal(f.log.paid.length, 0);
});

test("a record that fails after the payment still gives the answer, and says so", async () => {
  const f = gateway();
  const store = { get: () => ({ usdg: 5000n }), add: () => { throw new Error("disk full"); } };
  const { data, receipt } = await withChain(f, () => sdk(f, { spendStore: store }).call("risk", RISK));
  assert.deepEqual(data, { score: 7 });
  assert.equal(receipt.spendRecorded, false);
  assert.equal(receipt.spentToday, "0.015 of 5 USDG and USDC", "this call is in the total it reports");
  const c = cli(f, { AUTONOMO_WALLET_KEY: KEY }, { spendStore: store });
  assert.equal(await c.run("risk", TOKEN, "--json", "--no-quota"), EXIT.ok);
  assert.deepEqual(JSON.parse(c.out[0]).data, { score: 7 });
  assert.match(c.err[0], /isn't counted against the daily limit/);
  const fine = await withChain(f, () => sdk(f).call("risk", RISK));
  assert.equal("spendRecorded" in fine.receipt, false, "nothing extra on a normal receipt");
});

test("the file store says it's ready without writing a record", () => {
  const file = join(dir(), "new", "spend.json");
  fileStore(file).ready();
  assert.throws(() => readFileSync(file), /ENOENT/);
});

test("the key's Diel Cloud name works when AUTONOMO_WALLET_KEY isn't set, and never wins over it", async () => {
  const payer = async (env) => {
    const f = gateway();
    const c = cli(f, env, { spendStore: memoryStore() });
    assert.equal(await c.run("risk", TOKEN, "--json", "--no-quota"), EXIT.ok, String(c.err));
    return JSON.parse(c.out[0]).receipt.payer;
  };
  assert.equal(await payer({ AEON_X402_WALLET_PRIVATE_KEY: KEY }), privateKeyToAccount(KEY).address);
  assert.equal(await payer({ AUTONOMO_WALLET_KEY: "", AEON_X402_WALLET_PRIVATE_KEY: KEY }), privateKeyToAccount(KEY).address);
  assert.equal(await payer({ AUTONOMO_WALLET_KEY: OTHER, AEON_X402_WALLET_PRIVATE_KEY: KEY }), privateKeyToAccount(OTHER).address);
});

test("a bad key is refused without being printed", async () => {
  const c = cli(gateway(), { AEON_X402_WALLET_PRIVATE_KEY: "not-a-key-but-secret" }, { spendStore: memoryStore() });
  assert.equal(await c.run("risk", TOKEN, "--json"), EXIT.cannotPay);
  assert.doesNotMatch([...c.out, ...c.err].join("\n"), /not-a-key-but-secret/);
});

test("a ref code goes with the payment, from the flag or AUTONOMO_REF", async () => {
  for (const [args, env, sent] of [[["--ref", "someone"], {}, "SOMEONE"], [[], { AUTONOMO_REF: "Other1" }, "OTHER1"], [[], {}, undefined]]) {
    const f = gateway();
    const c = cli(f, { AUTONOMO_WALLET_KEY: KEY, ...env }, { spendStore: memoryStore() });
    assert.equal(await c.run("risk", TOKEN, "--json", "--no-quota", ...args), EXIT.ok);
    assert.equal(f.log.paid[0]["X-Autonomo-Ref"], sent);
  }
  const c = cli(gateway(), { AUTONOMO_WALLET_KEY: KEY }, { spendStore: memoryStore() });
  assert.equal(await c.run("risk", TOKEN, "--ref", "no spaces"), EXIT.usage);
  assert.equal(await c.run("risk", TOKEN, "--private", "--ref", "SOMEONE"), EXIT.usage);
  assert.throws(() => sdk(gateway(), { ref: "x" }), (e) => e.code === "bad_ref");
});

test("a day pass that can't be saved is still used, so a holder's free call isn't paid for", async () => {
  const f = gateway({ quota: true });
  const quotaStore = { get: () => null, set: () => { throw new Error("read-only file system"); } };
  const { receipt } = await withChain(f, () => sdk(f, { quota: true, quotaStore }).call("risk", RISK));
  assert.equal(receipt.route, "quota");
  assert.equal(f.log.paid.length, 0);
});

test("--min-holders narrows launches, and nothing else", async () => {
  const f = gateway();
  const c = cli(f, {}, { spendStore: memoryStore() });
  assert.equal(await c.run("launches", "20", "--min-holders", "5", "--dry-run"), EXIT.ok);
  assert.deepEqual(f.log.urls, ["/x/new-launches/launches?limit=20&min_holders=5"]);
  for (const bad of [["launches", "--min-holders", "0"], ["launches", "--min-holders", "101"], ["risk", TOKEN, "--min-holders", "5"], ["launches", "--min-holders", "5", "--chain", "base"], ["quote", "newest launches", "--min-holders", "5"]]) {
    assert.equal(await c.run(...bad, "--dry-run"), EXIT.usage, bad.join(" "));
  }
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { keccak256, type Hex } from "viem";
import { allowancePayer, CHARGE_META, type AllowanceDeps, type GatewayLike } from "./allowance-mode";
import { allowanceEnv, allowanceId, isOurCallId, makeCallId, owedName, parseAgentKey, priceIn, refusal, type Allowance } from "./allowance-rules";

const OWNER = "0x00000000000000000000000000000000000000aa" as Hex;
const SECRET = "11".repeat(32);
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
const SAFE = "0x92a99FBD386F87277b6009BFF4C56728Ec5f7354";
const ORIGIN = "https://autonomo.test";
const NOW = new Date("2026-12-20T12:00:00Z");
const TODAY = BigInt(Math.floor(NOW.getTime() / 86_400_000));

const key = parseAgentKey(`Bearer ${OWNER}.${SECRET}`)!;

const open = (over: Partial<Allowance> = {}): Allowance => ({
  owner: OWNER,
  expiry: BigInt(NOW.getTime() / 1000 + 86_400),
  closed: false,
  token: USDG,
  day: 0n,
  totalCap: 5_000_000n,
  spent: 0n,
  perCallCap: 500_000n,
  dailyCap: 2_000_000n,
  daySpent: 0n,
  ...over,
});

const GATEWAY: GatewayLike = { id: 7, slug: "token-risk", name: "Risk Checker", status: "active", owner: "0xowner", payTo: SAFE, upstreamUrl: "https://tools.autonomo.fun/v1" };
const PRICE = { accepts: [{ scheme: "exact", network: "eip155:4663", asset: USDG, amount: "30000", payTo: "0xsplitter" }] };

/** Stand-ins for the chain, the database and the gateway, recording what happened. */
function fakes({ allowance = open(), chargeable = 500_000n, upstream = 200, chargeFails = "" as string, payee = true, price = PRICE } = {}) {
  const log: string[] = [];
  const kv = new Map<string, string>();
  const recorded: { settled: boolean; tx: string | null; amount: string; payer: string }[] = [];
  const reads: string[] = [];
  let n = 0;
  let ids = 0;
  const deps: AllowanceDeps = {
    chain: {
      allowanceOf: async () => (reads.push("allowanceOf"), allowance),
      chargeable: async () => (reads.push("chargeable"), chargeable),
      isPayee: async (r) => (log.push(`isPayee ${r}`), payee),
      charge: async (id, recipient, amount, callId) => {
        log.push(`charge ${recipient} ${amount} ${callId.slice(0, 6)}`);
        if (chargeFails) throw Object.assign(new Error(chargeFails), { name: chargeFails });
        return { tx: `0xtx${++n}` };
      },
      lastCharges: async () => (reads.push("lastCharges"), [{ tx: "0xtx1", amount: 30_000n, recipient: SAFE }]),
    },
    state: {
      acquire: async (name, until, now) => {
        const held = kv.get(name);
        if (held && Date.parse(held) > now.getTime()) return false;
        kv.set(name, until.toISOString());
        return true;
      },
      release: async (name, until) => {
        if (kv.get(name) === until.toISOString()) kv.delete(name);
      },
      get: async (name) => kv.get(name) ?? null,
      set: async (name, value) => void kv.set(name, value),
      remove: async (name) => void kv.delete(name),
    },
    gateway: {
      get: async (slug) => (slug === GATEWAY.slug || slug === "arena-pack" ? { ...GATEWAY, slug } : null),
      forward: async (_g, request, path) => {
        log.push(`forward ${new URL(request.url).pathname} ${path}`);
        return upstream < 400 ? Response.json({ score: "low" }) : Response.json({ message: "The API didn't answer." }, { status: upstream });
      },
      record: async (row) => void recorded.push(row),
      flush: (payee) => void log.push(`flush ${payee}`),
    },
    quote: async (url, payer) => (log.push(`quote ${new URL(url).pathname} as ${payer}`), price),
    alert: async (title) => log.push(`alert ${title}`),
    known: (id) => void log.push(`known ${id.slice(0, 6)}`),
    now: () => NOW,
    callId: () => `0x0${++ids}${"0".repeat(62)}` as Hex,
  };
  return { deps, log, kv, recorded, reads, fail: (name: string) => (chargeFails = name) };
}

const textOf = (r: { content: { text: string }[] }) => r.content[0].text;

test("the agent key: owner and secret, hashed the way the contract computes the id", () => {
  assert.equal(key.owner, OWNER);
  assert.equal(key.keyHash, keccak256(`0x${SECRET}`));
  assert.equal(key.id, allowanceId(OWNER, keccak256(`0x${SECRET}`)));
  assert.equal(parseAgentKey(`Bearer ${OWNER}.0x${SECRET}`)?.id, key.id);
  assert.equal(parseAgentKey(`${OWNER}.${SECRET}`)?.id, key.id, "without Bearer, as some providers send it");
  for (const bad of [null, "", `Basic ${OWNER}.${SECRET}`, `Bearer ${OWNER}`, `Bearer ${OWNER}.${SECRET.slice(2)}`, `Bearer 0x12.${SECRET}`, "Bearer sk-abc"]) {
    assert.equal(parseAgentKey(bad), null, String(bad));
  }
});

test("allowance mode is off unless the switch, the contract and the operator key are all there", () => {
  const all = { HOSTED_MCP_ALLOWANCE: "on", AGENT_ALLOWANCE_ADDRESS: SAFE, AGENT_ALLOWANCE_OPERATOR_KEY: "0xkey" };
  assert.equal(allowanceEnv(all).on, true);
  assert.equal(allowanceEnv({}).on, false);
  assert.equal(allowanceEnv({ ...all, HOSTED_MCP_ALLOWANCE: "" }).on, false);
  assert.equal(allowanceEnv({ ...all, AGENT_ALLOWANCE_ADDRESS: "0x12" }).on, false);
  assert.equal(allowanceEnv({ ...all, AGENT_ALLOWANCE_OPERATOR_KEY: " " }).on, false);
});

test("the price is the gateway's, in the allowance's token on Robinhood Chain only", () => {
  const accepts = [
    { network: "eip155:8453", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", amount: "30000", payTo: "x" },
    { scheme: "gloam-cashout", network: "eip155:4663", asset: USDG, amount: "30500", payTo: "x" },
    { scheme: "exact", network: "eip155:4663", asset: USDG.toLowerCase(), amount: "30000", payTo: "x" },
  ];
  assert.equal(priceIn(accepts, USDG), 30_000n);
  assert.equal(priceIn(accepts, "0xe83c85e1ead16fcfe85401e2b337fb4fb5b5cc96"), null);
  assert.equal(priceIn([{ network: "eip155:4663", asset: USDG, amount: "0", payTo: "x" }], USDG), null);
});

test("refusals: closed, ended, unlisted payee, caps per call, total and day, and what the wallet can cover", () => {
  const ok = (a: Allowance, chargeable = 500_000n, price = 30_000n, payee = true) => refusal(a, chargeable, price, NOW, payee);
  assert.equal(ok(open()), null);
  assert.match(ok(open({ closed: true }))!, /closed/);
  assert.match(ok(open({ expiry: BigInt(NOW.getTime() / 1000 - 1) }))!, /ended/);
  assert.match(ok(open({ expiry: BigInt(NOW.getTime() / 1000 + 60) }))!, /less than two minutes/, "too close to the end for the charge after the call");
  assert.match(ok(open(), 500_000n, 30_000n, false)!, /can't be paid from an allowance/);
  assert.match(ok(open(), 500_000n, 600_000n)!, /cap per call/);
  assert.match(ok(open({ spent: 4_990_000n }))!, /left of the allowance/);
  assert.match(ok(open({ day: TODAY, daySpent: 1_990_000n }))!, /Today's cap/);
  assert.equal(ok(open({ day: TODAY - 1n, daySpent: 2_000_000n })), null, "yesterday's spending doesn't count today");
  assert.match(ok(open(), 10_000n)!, /balance or its approval/);
});

test("a call the allowance covers: priced as the owner, served, then charged to the API's payee", async () => {
  const f = fakes();
  const result = await allowancePayer({ key, origin: ORIGIN, deps: f.deps }).call("token-risk", "/risk/0xabc?chain=base");
  assert.equal(result.isError, undefined);
  assert.deepEqual(JSON.parse(textOf(result)), { score: "low" });
  assert.deepEqual(result._meta?.[CHARGE_META], { charged: "0.03 USDG", network: "eip155:4663", transaction: "0xtx1" });
  assert.deepEqual(f.log, [
    `known ${key.id.slice(0, 6)}`,
    `quote /x/token-risk/risk/0xabc as ${OWNER}`,
    `isPayee ${SAFE}`,
    "forward /x/token-risk/risk/0xabc /risk/0xabc",
    `charge ${SAFE} 30000 0x0100`,
    `flush ${SAFE}`,
  ]);
  assert.deepEqual(
    f.recorded.map((r) => [r.settled, r.tx, r.amount, r.payer]),
    [[true, "0xtx1", "30000", OWNER]],
  );
  assert.equal(f.kv.size, 0, "the lock is released");
});

test("no call is served when the allowance can't cover it", async () => {
  for (const over of [{ chargeable: 10_000n }, { allowance: open({ closed: true }) }, { payee: false }, { allowance: open({ owner: "0x0000000000000000000000000000000000000000" }) }]) {
    const f = fakes(over);
    const result = await allowancePayer({ key, origin: ORIGIN, deps: f.deps }).call("token-risk", "/risk/0xabc");
    assert.equal(result.isError, true, JSON.stringify(over, (_, v) => (typeof v === "bigint" ? String(v) : v)));
    assert.ok(!f.log.some((l) => l.startsWith("forward") || l.startsWith("charge")));
  }
});

test("a failed API call charges nothing", async () => {
  const f = fakes({ upstream: 502 });
  const result = await allowancePayer({ key, origin: ORIGIN, deps: f.deps }).call("token-risk", "/risk/0xabc");
  assert.equal(result.isError, true);
  assert.match(textOf(result), /answered 502: The API didn't answer\. Nothing was charged\./);
  assert.ok(!f.log.some((l) => l.startsWith("charge")));
  assert.deepEqual(f.recorded.map((r) => r.settled), [false]);
});

test("a failed charge is owed by the wallet: retried, same allowance and call id, before any of its keys is served", async () => {
  const f = fakes({ chargeFails: "TransferFailed" });
  const payer = allowancePayer({ key, origin: ORIGIN, deps: f.deps });
  const first = await payer.call("token-risk", "/risk/0xabc");
  assert.deepEqual(first._meta?.[CHARGE_META], { charged: null, owed: "0.03 USDG, charged before this wallet's next call" });
  assert.ok(f.log.includes("alert Allowance charge failed"));
  assert.ok(!f.log.some((l) => l.startsWith("flush")), "nothing to flush when nothing was paid");
  assert.deepEqual(f.recorded.map((r) => r.settled), [false]);
  const owed = JSON.parse(f.kv.get(owedName(OWNER))!);
  assert.deepEqual([owed.id, owed.amount, owed.callId.slice(0, 6), owed.slug], [key.id, "30000", "0x0100", "token-risk"]);

  // Another key of the same wallet: the owed charge is retried first, and while it fails nothing is served.
  const other = parseAgentKey(`${OWNER}.${"22".repeat(32)}`)!;
  const second = await allowancePayer({ key: other, origin: ORIGIN, deps: f.deps }).call("token-risk", "/risk/0xdef");
  assert.equal(second.isError, true);
  assert.match(textOf(second), /earlier call paid from this wallet \(token-risk, 0\.03 USDG\) hasn't been charged/);
  assert.equal(f.log.filter((l) => l.startsWith("forward")).length, 1, "nothing more is served");
  assert.equal(f.log.filter((l) => l === `charge ${SAFE} 30000 0x0100`).length, 2, "the retry is the same charge: same call id");

  // Once the wallet covers it again, the owed charge goes through, then the new call is served and charged.
  f.fail("");
  const third = await allowancePayer({ key: other, origin: ORIGIN, deps: f.deps }).call("token-risk", "/risk/0xdef");
  assert.equal(third.isError, undefined);
  assert.ok(f.log.includes("alert Allowance charge recovered"));
  assert.equal(f.kv.has(owedName(OWNER)), false);
  assert.deepEqual(f.log.filter((l) => l.startsWith("charge")).slice(-2), [`charge ${SAFE} 30000 0x0100`, `charge ${SAFE} 30000 0x0200`]);
});

test("an owed charge that had landed after all (AlreadyCharged) is cleared, not charged again", async () => {
  const f = fakes();
  f.kv.set(owedName(OWNER), JSON.stringify({ id: key.id, recipient: SAFE, amount: "30000", callId: `0x09${"0".repeat(62)}`, token: USDG, slug: "token-risk", at: NOW.toISOString() }));
  f.fail("AlreadyCharged");
  const payer = allowancePayer({ key, origin: ORIGIN, deps: f.deps });
  const charge = f.deps.chain.charge;
  f.deps.chain.charge = async (...args) => {
    const r = charge(...args);
    f.fail("");
    return r;
  };
  const result = await payer.call("token-risk", "/risk/0xabc");
  assert.equal(result.isError, undefined);
  assert.equal(f.kv.has(owedName(OWNER)), false);
  assert.ok(!f.log.includes("alert Allowance charge recovered"), "nothing was recovered: it had been paid");
});

test("calls from one wallet run one at a time, across its keys, so they can't pass its balance or approval together", async () => {
  const f = fakes();
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const forward = f.deps.gateway.forward;
  f.deps.gateway.forward = async (...args) => (await gate, forward(...args));
  const first = allowancePayer({ key, origin: ORIGIN, deps: f.deps }).call("token-risk", "/risk/0xabc");
  await new Promise((r) => setTimeout(r, 10));
  const other = parseAgentKey(`${OWNER}.${"22".repeat(32)}`)!;
  const second = await allowancePayer({ key: other, origin: ORIGIN, deps: f.deps }).call("token-risk", "/risk/0xdef");
  assert.equal(second.isError, true);
  assert.match(textOf(second), /one at a time/);
  release();
  assert.equal((await first).isError, undefined);
  assert.equal(f.log.filter((l) => l.startsWith("charge")).length, 1);
});

test("a call cheaper than a charge's gas isn't paid from an allowance", async () => {
  const cheap = { accepts: [{ scheme: "exact", network: "eip155:4663", asset: USDG, amount: "5000", payTo: "0xsplitter" }] };
  const f = fakes({ price: cheap });
  const result = await allowancePayer({ key, origin: ORIGIN, deps: f.deps }).call("token-risk", "/risk/0xabc");
  assert.match(textOf(result), /less than the gas of a charge/);
  assert.ok(!f.log.some((l) => l.startsWith("forward")));
});

test("call ids are signed: the watch can tell this server's from a stolen operator key's", () => {
  const id = makeCallId("secret", new Uint8Array(16).fill(7));
  assert.match(id, /^0x[0-9a-f]{64}$/);
  assert.equal(isOurCallId("secret", id), true);
  assert.equal(isOurCallId("other", id), false);
  assert.equal(isOurCallId("secret", `${id.slice(0, 40)}${id[40] === "0" ? "1" : "0"}${id.slice(41)}`), false);
  assert.equal(isOurCallId("secret", keccak256("0x01")), false);
});

test("the Arena's calls and unknown APIs are never paid from an allowance", async () => {
  const f = fakes();
  const payer = allowancePayer({ key, origin: ORIGIN, deps: f.deps });
  assert.match(textOf(await payer.call("arena-pack", "/pack")), /Arena/);
  assert.match(textOf(await payer.call("nope", "/x")), /No such API/);
  assert.equal(f.log.length, 0);
});

test("a key whose allowance belongs to someone else is refused", async () => {
  const f = fakes({ allowance: open({ owner: "0x00000000000000000000000000000000000000bb" }) });
  const result = await allowancePayer({ key, origin: ORIGIN, deps: f.deps }).call("token-risk", "/risk/0xabc");
  assert.match(textOf(result), /No open allowance/);
});

test("allowance status for a made-up key: one read, nothing more", async () => {
  const f = fakes({ allowance: open({ owner: "0x0000000000000000000000000000000000000000" }) });
  const s = (await allowancePayer({ key, origin: ORIGIN, deps: f.deps }).status()) as Record<string, unknown>;
  assert.equal(s.open, false);
  assert.deepEqual(f.reads, ["allowanceOf"]);
  assert.ok(!f.log.some((l) => l.startsWith("known")));
});

test("allowance status: what is left, today and in all, and the last charges", async () => {
  const f = fakes({ allowance: open({ spent: 1_000_000n, day: TODAY, daySpent: 500_000n }) });
  const s = (await allowancePayer({ key, origin: ORIGIN, deps: f.deps }).status()) as Record<string, unknown>;
  assert.equal(s.open, true);
  assert.equal(s.token, "USDG");
  assert.equal(s.left, "4");
  assert.equal(s.leftToday, "1.5");
  assert.equal(s.perCallCap, "0.5");
  assert.deepEqual(s.lastCharges, [{ amount: "0.03", to: SAFE, transaction: "0xtx1" }]);
});

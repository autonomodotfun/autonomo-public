import assert from "node:assert/strict";
import { test } from "node:test";
import { keccak256, type Hex } from "viem";
import { allowancePayer, CHARGE_META, settlePending, type AllowanceDeps, type ChargeState, type GatewayLike } from "./allowance-mode";
import {
  allowanceEnv,
  allowanceId,
  heldName,
  HELD_MS,
  isOurCallId,
  lastName,
  lockName,
  makeCallId,
  OWED_PREFIX,
  parseAgentKey,
  parseLast,
  parsePending,
  pendingName,
  PENDING_LOOKS,
  priceIn,
  refusal,
  type Allowance,
} from "./allowance-rules";
import { MAX_ANSWER_CHARS } from "./x402-pass";

const OWNER = "0x00000000000000000000000000000000000000aa" as Hex;
const SECRET = "11".repeat(32);
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
const SAFE = "0x92a99FBD386F87277b6009BFF4C56728Ec5f7354";
const ORIGIN = "https://autonomo.test";
const NOW = new Date("2026-12-20T12:00:00Z");
const TODAY = BigInt(Math.floor(NOW.getTime() / 86_400_000));
const CALL_SECRET = "s".repeat(32);

const key = parseAgentKey(`Bearer ${OWNER}.${SECRET}`)!;
const otherKey = parseAgentKey(`${OWNER}.${"22".repeat(32)}`)!;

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

/** A transaction hash for the fakes. */
const hash = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hex;

/**
 * Stand-ins for the chain, the database and the gateway, recording what happened. A charge fails as `fail` says: by
 * name before anything is sent; or `sent`, after its transaction was signed and sent, which then lands at once
 * (`lands`), can never land (`dies`), or stays unknown until land() or kill().
 */
function fakes({ allowance = open(), chargeable = 500_000n, upstream = 200, payee = true, price = PRICE, answer = { score: "low" } as unknown } = {}) {
  const log: string[] = [];
  const kv = new Map<string, string>();
  const recorded: { id: number; settled: boolean; tx: string | null; amount: string; payer: string; status: number }[] = [];
  const reads: string[] = [];
  /** The contract's charges: call id → transaction. */
  const onChain = new Map<string, string>();
  /** Sent transactions that can never land. */
  const dead = new Set<string>();
  /** Sent transactions not landed yet: call id → transaction. */
  const inFlight = new Map<string, string>();
  let failing = { name: "", sent: false, lands: false, dies: false };
  let n = 0;
  let ids = 0;
  const deps: AllowanceDeps = {
    chain: {
      allowanceOf: async () => (reads.push("allowanceOf"), allowance),
      chargeable: async () => (reads.push("chargeable"), chargeable),
      isPayee: async (r) => (log.push(`isPayee ${r}`), payee),
      charge: async (_id, recipient, amount, callId) => {
        log.push(`charge ${recipient} ${amount} ${callId.slice(0, 6)}`);
        if (onChain.has(callId)) throw Object.assign(new Error("AlreadyCharged"), { name: "AlreadyCharged" });
        if (failing.name && !failing.sent) throw Object.assign(new Error(failing.name), { name: failing.name });
        if (failing.name) {
          const tx = hash(++n);
          if (failing.lands) onChain.set(callId, tx);
          else if (failing.dies) dead.add(tx);
          else inFlight.set(callId, tx);
          throw Object.assign(new Error(failing.name), { name: failing.name, sent: { tx, nonce: n, raw: `0xf8${n}` } });
        }
        const tx = `0xtx${++n}`;
        onChain.set(callId, tx);
        return { tx };
      },
      chargeState: async (p): Promise<ChargeState> => {
        log.push(`chargeState ${p.tx.slice(-2)}`);
        return onChain.has(p.callId) ? "charged" : dead.has(p.tx) ? "failed" : "unknown";
      },
      wasCharged: async (_id, callId) => (log.push(`wasCharged ${callId.slice(0, 6)}`), onChain.has(callId)),
      chargeTx: async (_id, callId) => onChain.get(callId) ?? null,
      lastCharges: async () => (reads.push("lastCharges"), [...onChain.values()].reverse().map((tx) => ({ tx, amount: 30_000n, recipient: SAFE }))),
    },
    state: {
      acquire: async (name, until, now) => {
        log.push(`acquire ${name.split(":")[0]}`);
        const held = kv.get(name);
        if (held && Date.parse(held) > now.getTime()) return false;
        kv.set(name, until.toISOString());
        return true;
      },
      release: async (name, until) => {
        if (kv.get(name) === until.toISOString()) kv.delete(name);
      },
      get: async (name) => (log.push(`get ${name.split(":")[0]}`), kv.get(name) ?? null),
      set: async (name, value) => void kv.set(name, value),
      remove: async (name) => void kv.delete(name),
      list: async (prefix) => [...kv].filter(([name]) => name.startsWith(prefix)).map(([name, value]) => ({ name, value })),
    },
    gateway: {
      get: async (slug) => (slug === GATEWAY.slug || slug === "arena-pack" ? { ...GATEWAY, slug } : null),
      forward: async (_g, request, path) => {
        log.push(`forward ${new URL(request.url).pathname} ${path}`);
        return upstream < 400 ? Response.json(answer) : Response.json({ message: "The API didn't answer." }, { status: upstream });
      },
      record: async (row) => recorded.push({ id: recorded.length + 1, ...row }),
      settle: async (wallet, call, tx) => {
        log.push(`settle ${call.row} ${tx.slice(0, 6)}`);
        const row = recorded.find((r) => r.id === call.row && r.payer === wallet && !r.settled);
        if (row) Object.assign(row, { settled: true, tx });
        return Boolean(row);
      },
      flush: (payee) => void log.push(`flush ${payee}`),
    },
    quote: async (url, payer) => (log.push(`quote ${new URL(url).pathname} as ${payer}`), price),
    alert: async (title) => log.push(`alert ${title}`),
    known: (id) => void log.push(`known ${id.slice(0, 6)}`),
    now: () => NOW,
    callId: (f) => (log.push(`callId ${f.recipient} ${f.amount}`), `0x0${++ids}${"0".repeat(62)}` as Hex),
    sleep: async () => void log.push("sleep"),
  };
  return {
    deps,
    log,
    kv,
    recorded,
    reads,
    onChain,
    fail: (name: string, how: { sent?: boolean; lands?: boolean; dies?: boolean } = {}) => (failing = { name, sent: how.sent ?? false, lands: how.lands ?? false, dies: how.dies ?? false }),
    /** The transactions sent and not landed yet land now. */
    land: () => {
      for (const [callId, tx] of inFlight) onChain.set(callId, tx);
      inFlight.clear();
    },
    /** The transactions sent and not landed yet can never land now. */
    kill: () => {
      for (const tx of inFlight.values()) dead.add(tx);
      inFlight.clear();
    },
  };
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

test("allowance mode is off unless the switch, the contract, the operator key and the call-id secret are all there", () => {
  const all = { HOSTED_MCP_ALLOWANCE: "on", AGENT_ALLOWANCE_ADDRESS: SAFE, AGENT_ALLOWANCE_OPERATOR_KEY: "0xkey", AGENT_ALLOWANCE_CALL_SECRET: CALL_SECRET };
  assert.equal(allowanceEnv(all).on, true);
  assert.equal(allowanceEnv(all).callSecret, CALL_SECRET);
  assert.equal(allowanceEnv({}).on, false);
  assert.equal(allowanceEnv({ ...all, HOSTED_MCP_ALLOWANCE: "" }).on, false);
  assert.equal(allowanceEnv({ ...all, AGENT_ALLOWANCE_ADDRESS: "0x12" }).on, false);
  assert.equal(allowanceEnv({ ...all, AGENT_ALLOWANCE_OPERATOR_KEY: " " }).on, false);
  assert.equal(allowanceEnv({ ...all, AGENT_ALLOWANCE_CALL_SECRET: "" }).on, false, "no secret: no charges");
  assert.equal(allowanceEnv({ ...all, AGENT_ALLOWANCE_CALL_SECRET: "short" }).on, false, "a short secret counts as none");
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

test("a call the allowance covers: key checked, priced as the owner, served, charged, then answered", async () => {
  const f = fakes();
  const result = await allowancePayer({ key, origin: ORIGIN, deps: f.deps }).call("token-risk", "/risk/0xabc?chain=base");
  assert.equal(result.isError, undefined);
  assert.deepEqual(JSON.parse(textOf(result)), { score: "low" });
  assert.deepEqual(result._meta?.[CHARGE_META], { charged: "0.03 USDG", network: "eip155:4663", transaction: "0xtx1" });
  assert.deepEqual(f.log, [
    `known ${key.id.slice(0, 6)}`,
    "acquire mcp_allowance_lock",
    "get mcp_allowance_pending",
    "get mcp_allowance_last",
    `quote /x/token-risk/risk/0xabc as ${OWNER}`,
    `isPayee ${SAFE}`,
    "forward /x/token-risk/risk/0xabc /risk/0xabc",
    `callId ${SAFE} 30000`,
    `charge ${SAFE} 30000 0x0100`,
    `flush ${SAFE}`,
  ]);
  assert.deepEqual(f.reads, ["allowanceOf", "allowanceOf", "chargeable"], "read again inside the wallet's lock");
  assert.deepEqual(
    f.recorded.map((r) => [r.settled, r.tx, r.amount, r.payer]),
    [[true, "0xtx1", "30000", OWNER]],
  );
  assert.deepEqual([...f.kv.keys()], [lastName(key.id)], "the lock is released; only the call kept for a repeat is left");
  assert.deepEqual(parseLast(f.kv.get(lastName(key.id))!), {
    id: key.id,
    slug: "token-risk",
    path: "/risk/0xabc?chain=base",
    at: NOW.toISOString(),
    tx: "0xtx1",
    charged: "0.03 USDG",
    answer: textOf(result),
  });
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

// ---------- No answer without its charge, and nothing owed after a failed one

test("a charge the contract refuses withholds the answer, leaves nothing owed and blocks nothing", async () => {
  const f = fakes();
  f.fail("TransferFailed");
  const payer = allowancePayer({ key, origin: ORIGIN, deps: f.deps });
  const first = await payer.call("token-risk", "/risk/0xabc");
  assert.equal(first.isError, true);
  assert.equal(textOf(first), "The API answered, but the payment from the allowance didn't go through (the wallet's balance or approval didn't cover it), so the answer is withheld. Nothing was charged.");
  assert.ok(!textOf(first).includes("score"), "the answer isn't in it");
  assert.deepEqual(first._meta?.[CHARGE_META], { charged: null });
  assert.ok(f.log.includes("alert Allowance charge failed"));
  assert.ok(!f.log.some((l) => l.startsWith("flush") || l.startsWith("chargeState")), "nothing was sent, so nothing to look for or flush");
  assert.deepEqual(f.recorded.map((r) => r.settled), [false]);
  assert.equal(f.kv.size, 0, "nothing pending, nothing held, the lock released");

  // The wallet's next call, through another key, goes on at once: nothing of the failed one is retried.
  f.fail("");
  const second = await allowancePayer({ key: otherKey, origin: ORIGIN, deps: f.deps }).call("token-risk", "/risk/0xdef");
  assert.equal(second.isError, undefined);
  assert.deepEqual(
    f.log.filter((l) => l.startsWith("charge ")),
    [`charge ${SAFE} 30000 0x0100`, `charge ${SAFE} 30000 0x0200`],
    "one charge per call, never the failed one again",
  );
});

test("a charge that reverted or lost its nonce withholds the answer too", async () => {
  for (const name of ["ChargeReverted", "ChargeReplaced"]) {
    const f = fakes();
    f.fail(name);
    const result = await allowancePayer({ key, origin: ORIGIN, deps: f.deps }).call("token-risk", "/risk/0xabc");
    assert.equal(result.isError, true);
    assert.match(textOf(result), /the answer is withheld\. Nothing was charged\./);
    assert.equal(f.kv.size, 0);
  }
});

test("a charge sent and seen to land while the call waits gives the answer", async () => {
  const f = fakes();
  f.fail("WaitForTransactionReceiptTimeoutError", { sent: true, lands: true });
  const result = await allowancePayer({ key, origin: ORIGIN, deps: f.deps }).call("token-risk", "/risk/0xabc");
  assert.equal(result.isError, undefined);
  assert.deepEqual(JSON.parse(textOf(result)), { score: "low" });
  assert.deepEqual(result._meta?.[CHARGE_META], { charged: "0.03 USDG", network: "eip155:4663", transaction: hash(1) });
  assert.deepEqual(f.recorded.map((r) => [r.settled, r.tx]), [[true, hash(1)]]);
  assert.deepEqual([...f.kv.keys()], [lastName(key.id)], "nothing pending or held: only the call kept for a repeat");
  assert.ok(f.log.includes(`flush ${SAFE}`));
  assert.ok(!f.log.some((l) => l.startsWith("alert")));
});

// ---------- The same call again soon after: its answer again, not a second charge

test("the same call again from the key within two minutes gets the answer it paid for, not a second charge", async () => {
  // Dec 17, 2026: Claude Code gave up on a call after 60 s and asked again; the first request reached us after the
  // second had been answered and charged, and was charged too.
  const f = fakes();
  const payer = allowancePayer({ key, origin: ORIGIN, deps: f.deps });
  const first = await payer.call("token-risk", "/risk/0xabc?chain=robinhood");
  f.deps.now = () => new Date(NOW.getTime() + 15_000);
  const again = await payer.call("token-risk", "/risk/0xabc?chain=robinhood");
  assert.equal(again.isError, undefined);
  assert.equal(textOf(again), textOf(first), "the same answer");
  assert.equal(
    again.content[1].text,
    "The same call as 15 s ago from this agent key: its answer again, not charged again (it was paid 0.03 USDG in 0xtx1).",
  );
  assert.deepEqual(again._meta?.[CHARGE_META], { charged: null, repeatOf: "0xtx1", network: "eip155:4663" });
  assert.equal(f.log.filter((l) => l.startsWith("charge ")).length, 1, "charged once");
  assert.equal(f.log.filter((l) => l.startsWith("forward")).length, 1, "the API was called once");
  assert.equal(f.recorded.length, 1, "logged once");
  assert.ok(!f.kv.has(lockName(OWNER)), "the lock is released");
});

test("another path, another API, another key or past two minutes: a new call, charged as usual", async () => {
  const f = fakes();
  const payer = allowancePayer({ key, origin: ORIGIN, deps: f.deps });
  await payer.call("token-risk", "/risk/0xabc");
  for (const [p, label] of [
    [payer, "/risk/0xdef"],
    [payer, "/risk/0xabc?chain=base"],
  ] as const) {
    const r = await p.call("token-risk", label);
    assert.equal(r.isError, undefined, label);
    assert.equal(r.content.length, 1, `${label}: no repeat note`);
  }
  // Another key of the same wallet: another agent, so its own call.
  const other = await allowancePayer({ key: otherKey, origin: ORIGIN, deps: f.deps }).call("token-risk", "/risk/0xdef");
  assert.equal(other.content.length, 1);
  // Back to the first path, past two minutes after the last paid call of the key.
  await payer.call("token-risk", "/risk/0xabc");
  f.deps.now = () => new Date(NOW.getTime() + 120_001);
  const late = await payer.call("token-risk", "/risk/0xabc");
  assert.equal(late.content.length, 1);
  assert.equal(f.log.filter((l) => l.startsWith("charge ")).length, 6, "every one of them charged, the first path twice in a row only after two minutes");
});

test("a call that wasn't charged leaves nothing to repeat", async () => {
  const f = fakes({ upstream: 502 });
  const payer = allowancePayer({ key, origin: ORIGIN, deps: f.deps });
  await payer.call("token-risk", "/risk/0xabc");
  assert.ok(!f.kv.has(lastName(key.id)), "the API failed: nothing kept");

  const g = fakes();
  g.fail("TransferFailed");
  await allowancePayer({ key, origin: ORIGIN, deps: g.deps }).call("token-risk", "/risk/0xabc");
  assert.ok(!g.kv.has(lastName(key.id)), "the charge was refused: nothing kept");
  g.fail("");
  const r = await allowancePayer({ key, origin: ORIGIN, deps: g.deps }).call("token-risk", "/risk/0xabc");
  assert.equal(r.content.length, 1, "asked again, it is a new call");
  assert.deepEqual(r._meta?.[CHARGE_META], { charged: "0.03 USDG", network: "eip155:4663", transaction: "0xtx1" });
});

test("a call kept for a repeat that the database didn't take still answers", async () => {
  const f = fakes();
  const set = f.deps.state.set;
  f.deps.state.set = async (name, value) => {
    if (name.startsWith("mcp_allowance_last:")) throw Object.assign(new Error("down"), { name: "NeonDbError" });
    return set(name, value);
  };
  const r = await allowancePayer({ key, origin: ORIGIN, deps: f.deps }).call("token-risk", "/risk/0xabc");
  assert.equal(r.isError, undefined);
  assert.deepEqual(JSON.parse(textOf(r)), { score: "low" });
});

test("the watch clears calls kept for a repeat once their two minutes are over", async () => {
  const f = fakes();
  await allowancePayer({ key, origin: ORIGIN, deps: f.deps }).call("token-risk", "/risk/0xabc");
  f.kv.set("mcp_allowance_last:0xbroken", "{");
  await settlePending(f.deps);
  assert.ok(f.kv.has(lastName(key.id)), "still within its two minutes");
  assert.ok(!f.kv.has("mcp_allowance_last:0xbroken"), "unreadable: removed");
  f.deps.now = () => new Date(NOW.getTime() + 120_001);
  await settlePending(f.deps);
  assert.ok(!f.kv.has(lastName(key.id)));
});

test("a kept call is read only when it is whole", () => {
  const ok = { id: key.id, slug: "token-risk", path: "/risk/0xabc", at: NOW.toISOString(), tx: "0xtx1", charged: "0.03 USDG", answer: "{}" };
  assert.deepEqual(parseLast(JSON.stringify(ok)), ok);
  for (const bad of [null, "", "{", JSON.stringify({ ...ok, id: "0x12" }), JSON.stringify({ ...ok, at: "never" }), JSON.stringify({ ...ok, answer: 1 }), JSON.stringify({ ...ok, path: null })]) {
    assert.equal(parseLast(bad), null, String(bad));
  }
});

test("a charge sent that can't land any more, seen while the call waits: answer withheld, nothing owed", async () => {
  const f = fakes();
  f.fail("TimeoutError", { sent: true, dies: true });
  const result = await allowancePayer({ key, origin: ORIGIN, deps: f.deps }).call("token-risk", "/risk/0xabc");
  assert.equal(result.isError, true);
  assert.match(textOf(result), /withheld\. Nothing was charged\./);
  assert.equal(f.log.filter((l) => l.startsWith("chargeState")).length, 1, "known at the first look");
  assert.equal(f.kv.size, 0);
});

test("a charge sent and not seen to land: the answer is held, the wallet waits, and it comes once the charge lands", async () => {
  const f = fakes();
  f.fail("TimeoutError", { sent: true });
  const payer = allowancePayer({ key, origin: ORIGIN, deps: f.deps });
  const first = await payer.call("token-risk", "/risk/0xabc");
  assert.equal(first.isError, true);
  assert.ok(!textOf(first).includes("score"), "the answer isn't given");
  assert.match(textOf(first), new RegExp(`its payment \\(0\\.03 USDG\\) was sent in ${hash(1)} and isn't confirmed yet, so the answer is held`));
  assert.deepEqual(first._meta?.[CHARGE_META], { charged: null, pending: "0.03 USDG", network: "eip155:4663", transaction: hash(1) });
  assert.equal(f.log.filter((l) => l.startsWith("chargeState")).length, PENDING_LOOKS, "looked at again while the call waits");
  assert.equal(f.log.filter((l) => l === "sleep").length, PENDING_LOOKS - 1);
  assert.ok(f.log.includes("alert Allowance charge not confirmed"));
  const pending = parsePending(f.kv.get(pendingName(OWNER))!)!;
  assert.deepEqual([pending.tx, pending.nonce, pending.row, pending.callId.slice(0, 6)], [hash(1), 1, 1, "0x0100"]);
  assert.ok(f.kv.has(heldName(OWNER, pending.callId)));
  assert.deepEqual(f.recorded.map((r) => [r.settled, r.tx]), [[false, null]]);

  // The wallet's next call, through any of its keys, waits: nothing new is sent.
  const second = await allowancePayer({ key: otherKey, origin: ORIGIN, deps: f.deps }).call("token-risk", "/risk/0xdef");
  assert.equal(second.isError, true);
  assert.match(textOf(second), /waiting for its payment: 0\.03 USDG for an earlier call \(token-risk\), sent in 0x0{63}1 and not confirmed yet/);
  assert.equal(f.log.filter((l) => l.startsWith("charge ")).length, 1, "never sent again as a new charge");
  assert.equal(f.log.filter((l) => l.startsWith("forward")).length, 1);
  const s1 = (await payer.status()) as Record<string, unknown>;
  assert.match(String(s1.pending), /not confirmed yet/);
  assert.equal(s1.heldAnswers, undefined, "not given before its charge lands");

  // It lands: the watch settles it, the call is marked paid, and the allowance tool gives the answer.
  f.land();
  assert.deepEqual(await settlePending(f.deps), { settled: 1, dropped: 0 });
  assert.equal(f.kv.has(pendingName(OWNER)), false);
  assert.deepEqual(f.recorded.map((r) => [r.settled, r.tx]), [[true, hash(1)]]);
  assert.ok(f.log.includes(`flush ${SAFE}`));
  assert.ok(f.log.includes("alert Allowance charge landed late"));
  assert.equal(f.kv.has(lockName(OWNER)), false, "the watch released the wallet's lock");
  const s2 = (await payer.status()) as Record<string, unknown>;
  assert.equal(s2.pending, undefined);
  assert.deepEqual(s2.heldAnswers, [{ api: "token-risk", calledAt: NOW.toISOString(), answer: JSON.stringify({ score: "low" }, null, 1) }]);
  const s3 = (await allowancePayer({ key: otherKey, origin: ORIGIN, deps: f.deps }).status()) as Record<string, unknown>;
  assert.equal(s3.heldAnswers, undefined, "only the key that made the call gets its answer");

  // And the wallet's calls go on.
  f.fail("");
  const third = await allowancePayer({ key: otherKey, origin: ORIGIN, deps: f.deps }).call("token-risk", "/risk/0xdef");
  assert.equal(third.isError, undefined);
  assert.equal(await settlePending(f.deps).then((r) => r.settled), 0, "settled once");
});

test("a pending charge is settled by the wallet's next call too, which then goes on", async () => {
  const f = fakes();
  f.fail("TimeoutError", { sent: true });
  await allowancePayer({ key, origin: ORIGIN, deps: f.deps }).call("token-risk", "/risk/0xabc");
  f.fail("");
  f.land();
  const next = await allowancePayer({ key: otherKey, origin: ORIGIN, deps: f.deps }).call("token-risk", "/risk/0xdef");
  assert.equal(next.isError, undefined);
  assert.deepEqual(f.log.filter((l) => l.startsWith("charge ")), [`charge ${SAFE} 30000 0x0100`, `charge ${SAFE} 30000 0x0200`]);
  assert.deepEqual(
    f.recorded.map((r) => [r.settled, r.tx]),
    [
      [true, hash(1)],
      [true, "0xtx2"],
    ],
  );
});

test("a pending charge that can never land is dropped: nothing charged, its answer gone, the wallet free", async () => {
  const f = fakes();
  f.fail("TimeoutError", { sent: true });
  const payer = allowancePayer({ key, origin: ORIGIN, deps: f.deps });
  await payer.call("token-risk", "/risk/0xabc");
  const { callId } = parsePending(f.kv.get(pendingName(OWNER))!)!;
  f.kill();
  f.fail("");
  const next = await allowancePayer({ key: otherKey, origin: ORIGIN, deps: f.deps }).call("token-risk", "/risk/0xdef");
  assert.equal(next.isError, undefined);
  assert.ok(f.log.includes("alert Allowance charge didn't land"));
  assert.equal(f.kv.has(pendingName(OWNER)), false);
  assert.equal(f.kv.has(heldName(OWNER, callId)), false, "its held answer is gone");
  assert.deepEqual(f.recorded.map((r) => [r.settled, r.tx]), [
    [false, null],
    [true, "0xtx2"],
  ]);
});

test("the watch leaves a wallet alone while one of its calls runs", async () => {
  const f = fakes();
  f.fail("TimeoutError", { sent: true });
  await allowancePayer({ key, origin: ORIGIN, deps: f.deps }).call("token-risk", "/risk/0xabc");
  f.land();
  const until = new Date(NOW.getTime() + 60_000);
  assert.equal(await f.deps.state.acquire(lockName(OWNER), until, NOW), true);
  assert.deepEqual(await settlePending(f.deps), { settled: 0, dropped: 0 }, "the running call settles it itself");
  assert.ok(f.kv.has(pendingName(OWNER)));
  await f.deps.state.release(lockName(OWNER), until);
  assert.deepEqual(await settlePending(f.deps), { settled: 1, dropped: 0 });
});

test("held answers go after their hour, unless their charge is still pending", async () => {
  const f = fakes();
  f.fail("TimeoutError", { sent: true });
  await allowancePayer({ key, origin: ORIGIN, deps: f.deps }).call("token-risk", "/risk/0xabc");
  const { callId } = parsePending(f.kv.get(pendingName(OWNER))!)!;
  const later = new Date(NOW.getTime() + HELD_MS + 1);
  f.deps.now = () => later;
  await settlePending(f.deps);
  assert.ok(f.kv.has(heldName(OWNER, callId)), "still pending: kept");
  f.land();
  await settlePending(f.deps);
  assert.equal(f.kv.has(pendingName(OWNER)), false);
  await settlePending(f.deps);
  assert.equal(f.kv.has(heldName(OWNER, callId)), false, "landed and past its hour: gone");
});

test("charges owed under the old rules: marked paid if they landed, else dropped, never charged again", async () => {
  const f = fakes();
  const old = (n: number) => ({ id: key.id, recipient: SAFE, amount: "30000", callId: `0x0${n}${"0".repeat(62)}`, token: USDG, slug: "token-risk", at: NOW.toISOString() });
  f.onChain.set(old(8).callId, hash(8));
  f.kv.set(`${OWED_PREFIX}${OWNER}`, JSON.stringify(old(8)));
  f.kv.set(`${OWED_PREFIX}0x00000000000000000000000000000000000000bb`, JSON.stringify(old(9)));
  assert.deepEqual(await settlePending(f.deps), { settled: 1, dropped: 1 });
  assert.equal([...f.kv.keys()].filter((k) => k.startsWith(OWED_PREFIX)).length, 0);
  assert.ok(f.log.includes("alert Old owed allowance charge dropped"));
  assert.ok(!f.log.some((l) => l.startsWith("charge ")));
});

// ---------- The key before anything of the wallet

test("a key that doesn't open the wallet's allowance is refused before the wallet is locked, read or charged", async () => {
  const f = fakes();
  f.fail("TimeoutError", { sent: true });
  await allowancePayer({ key, origin: ORIGIN, deps: f.deps }).call("token-risk", "/risk/0xabc");
  const pendingBefore = f.kv.get(pendingName(OWNER));
  assert.ok(pendingBefore, "the wallet has a pending charge");

  // A made-up key naming the same wallet: no allowance under its id.
  f.deps.chain.allowanceOf = async () => open({ owner: "0x0000000000000000000000000000000000000000" });
  f.log.length = 0;
  const forged = parseAgentKey(`${OWNER}.${"33".repeat(32)}`)!;
  const result = await allowancePayer({ key: forged, origin: ORIGIN, deps: f.deps }).call("token-risk", "/risk/0xabc");
  assert.equal(textOf(result), "No open allowance for this agent key.");
  assert.deepEqual(f.log, [], "no lock, no state read, no charge state, no charge");
  assert.equal(f.kv.get(pendingName(OWNER)), pendingBefore, "the pending charge is untouched");
  assert.ok(!textOf(result).includes("token-risk") && !textOf(result).includes("0.03"), "nothing of the wallet is told");
  const s = (await allowancePayer({ key: forged, origin: ORIGIN, deps: f.deps }).status()) as Record<string, unknown>;
  assert.deepEqual(s, { open: false, note: "No open allowance for this agent key." });
});

test("a key whose allowance belongs to someone else is refused", async () => {
  const f = fakes({ allowance: open({ owner: "0x00000000000000000000000000000000000000bb" }) });
  const result = await allowancePayer({ key, origin: ORIGIN, deps: f.deps }).call("token-risk", "/risk/0xabc");
  assert.match(textOf(result), /No open allowance/);
  assert.ok(!f.log.some((l) => l.startsWith("acquire")));
});

test("calls from one wallet run one at a time, across its keys, so they can't pass its balance or approval together", async () => {
  const f = fakes();
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const forward = f.deps.gateway.forward;
  f.deps.gateway.forward = async (...args) => (await gate, forward(...args));
  const first = allowancePayer({ key, origin: ORIGIN, deps: f.deps }).call("token-risk", "/risk/0xabc");
  await new Promise((r) => setTimeout(r, 10));
  const second = await allowancePayer({ key: otherKey, origin: ORIGIN, deps: f.deps }).call("token-risk", "/risk/0xdef");
  assert.equal(second.isError, true);
  assert.match(textOf(second), /one at a time/);
  release();
  assert.equal((await first).isError, undefined);
  assert.equal(f.log.filter((l) => l.startsWith("charge ")).length, 1);
});

test("a call cheaper than a charge's gas isn't paid from an allowance", async () => {
  const cheap = { accepts: [{ scheme: "exact", network: "eip155:4663", asset: USDG, amount: "5000", payTo: "0xsplitter" }] };
  const f = fakes({ price: cheap });
  const result = await allowancePayer({ key, origin: ORIGIN, deps: f.deps }).call("token-risk", "/risk/0xabc");
  assert.match(textOf(result), /less than the gas of a charge/);
  assert.ok(!f.log.some((l) => l.startsWith("forward")));
});

// ---------- A call id fits only the charge it was made for

test("call ids are signed for one charge: another allowance, payee, amount, contract or secret doesn't fit", () => {
  const f = { contract: "0xa0840302E0aAC4d5b357e882c1625D9dE67cbf28", id: key.id, recipient: SAFE, amount: 30_000n };
  const callId = makeCallId(CALL_SECRET, f, new Uint8Array(16).fill(7));
  assert.match(callId, /^0x[0-9a-f]{64}$/);
  assert.equal(isOurCallId(CALL_SECRET, { ...f, callId }), true);
  assert.equal(isOurCallId(CALL_SECRET, { ...f, contract: f.contract.toLowerCase(), recipient: SAFE.toLowerCase(), amount: "30000", callId: callId.toUpperCase().replace("0X", "0x") }), true, "case and number form don't matter");
  assert.equal(isOurCallId(CALL_SECRET, { ...f, id: otherKey.id, callId }), false, "another allowance");
  assert.equal(isOurCallId(CALL_SECRET, { ...f, recipient: "0x00000000000000000000000000000000000000bb", callId }), false, "another payee");
  assert.equal(isOurCallId(CALL_SECRET, { ...f, amount: 30_001n, callId }), false, "another amount");
  assert.equal(isOurCallId(CALL_SECRET, { ...f, contract: SAFE, callId }), false, "another contract");
  assert.equal(isOurCallId("t".repeat(32), { ...f, callId }), false, "another secret");
  assert.equal(isOurCallId(CALL_SECRET, { ...f, callId: `${callId.slice(0, 40)}${callId[40] === "0" ? "1" : "0"}${callId.slice(41)}` }), false);
  assert.equal(isOurCallId(CALL_SECRET, { ...f, callId: keccak256("0x01") }), false);
  assert.throws(() => makeCallId("", f, new Uint8Array(16)), /AGENT_ALLOWANCE_CALL_SECRET/, "no secret: no call id, so no charge");
  assert.equal(isOurCallId("", { ...f, callId }), false);
});

// ---------- The same cut as x402 answers

test("a long answer is cut as x402 answers are", async () => {
  const f = fakes({ answer: { text: "x".repeat(MAX_ANSWER_CHARS + 10) } });
  const result = await allowancePayer({ key, origin: ORIGIN, deps: f.deps }).call("token-risk", "/risk/0xabc");
  assert.equal(result.isError, undefined);
  assert.ok(textOf(result).endsWith(`[The answer was cut at ${MAX_ANSWER_CHARS.toLocaleString("en-US")} characters.]`));
  assert.ok(textOf(result).length < MAX_ANSWER_CHARS + 100);
});

test("the Arena's calls and unknown APIs are never paid from an allowance", async () => {
  const f = fakes();
  const payer = allowancePayer({ key, origin: ORIGIN, deps: f.deps });
  assert.match(textOf(await payer.call("arena-pack", "/pack")), /Arena/);
  assert.match(textOf(await payer.call("nope", "/x")), /No such API/);
  assert.equal(f.log.length, 0);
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
  f.onChain.set(`0x01${"0".repeat(62)}`, "0xtx1");
  const s = (await allowancePayer({ key, origin: ORIGIN, deps: f.deps }).status()) as Record<string, unknown>;
  assert.equal(s.open, true);
  assert.equal(s.token, "USDG");
  assert.equal(s.left, "4");
  assert.equal(s.leftToday, "1.5");
  assert.equal(s.perCallCap, "0.5");
  assert.deepEqual(s.lastCharges, [{ amount: "0.03", to: SAFE, transaction: "0xtx1" }]);
});

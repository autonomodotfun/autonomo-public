import assert from "node:assert/strict";
import { test } from "node:test";
import { keccak256, type Hex } from "viem";
import { allowancePayer, CHARGE_META, settlePending, type AllowanceDeps, type ChargeState, type GatewayLike } from "./allowance-mode";
import {
  allowanceEnv,
  allowanceId,
  CALL_BUDGET_MS,
  chargeStateOf,
  contractOf,
  FIRST_VERSION,
  hasPayeeRule,
  heldName,
  HELD_MS,
  isOurCallId,
  lastName,
  listedLater,
  LOCK_MS,
  lockName,
  makeCallId,
  OWED_PREFIX,
  parseAgentKey,
  parseHeld,
  parseLast,
  parsePending,
  pendingName,
  PENDING_LOOKS,
  PENDING_STEP_MS,
  priceIn,
  refusal,
  watchBlockName,
  type Allowance,
  type ChargeReads,
  type PayeeState,
  type Sent,
} from "./allowance-rules";
import { appPayer } from "@/lib/connect/app-payer";
import { MAX_ANSWER_CHARS } from "./x402-pass";

const OWNER = "0x00000000000000000000000000000000000000aa" as Hex;
const SECRET = "11".repeat(32);
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
const SAFE = "0x92a99FBD386F87277b6009BFF4C56728Ec5f7354";
const ORIGIN = "https://autonomo.test";
/** The Agent keys page, as a key is told it. */
const PAGE = `${ORIGIN}/mcp/allowance`;
/** An AgentKeys contract: any address but the first version's. */
const KEYS = "0x1111111111111111111111111111111111111111" as Hex;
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

/** Failures of a charge that was sent and mined: seen in its receipt, so it can never land. */
const AFTER_SEND = new Set(["ChargeReverted", "ChargeReplaced"]);

/**
 * Stand-ins for the chain, the database and the gateway, recording what happened. A charge fails as `fail` says: by
 * name before anything is signed (or, for AFTER_SEND, once mined); or `sent`, after its transaction was signed and
 * sent, which then lands at once (`lands`), can never land (`dies`), or stays unknown until land() or kill(). As the
 * real one does, a charge hands its signed transaction to `onSigned` before sending it, and sends nothing if that
 * throws; and its error never says that anything was sent: only chargeState does. `payee` is what the contract says
 * of the API's payee for this allowance; `contract`, when given, is the contract each charge says it was sent to.
 */
function fakes({
  allowance = open(),
  chargeable = 500_000n,
  upstream = 200,
  payee = "payable" as PayeeState,
  price = PRICE,
  answer = { score: "low" } as unknown,
  contract = undefined as Hex | undefined,
} = {}) {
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
      payee: async (id, r) => (log.push(`payee ${id.slice(0, 6)} ${r}`), payee),
      charge: async (_id, recipient, amount, callId, how) => {
        log.push(`charge ${recipient} ${amount} ${callId.slice(0, 6)}`);
        const { name, sent: goesOut, lands, dies } = failing;
        if (onChain.has(callId)) throw Object.assign(new Error("AlreadyCharged"), { name: "AlreadyCharged" });
        // Refused before anything is signed: nothing to store, nothing sent.
        if (name && !goesOut && !AFTER_SEND.has(name)) throw Object.assign(new Error(name), { name });
        const tx = (name && goesOut ? hash(++n) : `0xtx${++n}`) as Hex;
        const sent: Sent = { tx, nonce: n, raw: `0xf8${n}`, ...(contract ? { contract } : {}) };
        await how.onSigned(sent);
        if (name) {
          if (lands) onChain.set(callId, tx);
          else if (dies || AFTER_SEND.has(name)) dead.add(tx);
          else inFlight.set(callId, tx);
          throw Object.assign(new Error(name), { name });
        }
        onChain.set(callId, tx);
        return { tx };
      },
      chargeState: async (p): Promise<ChargeState> => {
        log.push(`chargeState ${p.tx.slice(-2)}`);
        return onChain.has(p.callId) ? "charged" : dead.has(p.tx) ? "failed" : "unknown";
      },
      wasCharged: async (_id, callId, on) => (log.push(`wasCharged ${callId.slice(0, 6)} on ${on}`), onChain.has(callId)),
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
  const ok = (a: Allowance, chargeable = 500_000n, price = 30_000n, payee: PayeeState = "payable") => refusal(a, chargeable, price, NOW, payee, PAGE);
  assert.equal(ok(open()), null);
  assert.match(ok(open({ closed: true }))!, /closed/);
  assert.match(ok(open({ expiry: BigInt(NOW.getTime() / 1000 - 1) }))!, /ended/);
  assert.match(ok(open({ expiry: BigInt(NOW.getTime() / 1000 + 60) }))!, /less than two minutes/, "too close to the end for the charge after the call");
  assert.match(ok(open(), 500_000n, 30_000n, "unlisted")!, /can't be paid from an allowance/);
  assert.match(ok(open(), 500_000n, 600_000n)!, /cap per call/);
  assert.match(ok(open({ spent: 4_990_000n }))!, /left of the allowance/);
  assert.match(ok(open({ day: TODAY, daySpent: 1_990_000n }))!, /^Today's cap.*resets at 00:00 UTC.*makes a new key at https:\/\/autonomo\.test\/mcp\/allowance\.$/);
  // No daily limit is a day's cap as high as the total: a day can take all of it, and then it is the total that stops it.
  const free = { dailyCap: 5_000_000n, day: TODAY };
  assert.equal(ok(open({ ...free, spent: 4_970_000n, daySpent: 4_970_000n })), null);
  assert.match(ok(open({ ...free, spent: 4_980_000n, daySpent: 4_980_000n }))!, /left of the allowance/);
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
    `payee ${key.id.slice(0, 6)} ${SAFE}`,
    "forward /x/token-risk/risk/0xabc /risk/0xabc",
    `callId ${SAFE} 30000`,
    `charge ${SAFE} 30000 0x0100`,
    "settle 1 0xtx1",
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
  for (const over of [{ chargeable: 10_000n }, { allowance: open({ closed: true }) }, { payee: "unlisted" as const }, { payee: "later" as const }, { allowance: open({ owner: "0x0000000000000000000000000000000000000000" }) }]) {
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

test("an error after a charge is on record never means by itself that nothing was charged", async () => {
  // Fix review, FR-03: the same signed charge reached the chain before the call's own send did, so the call's attempts
  // ended in errors. Before, it took them for its charge's failure: it said "Nothing was charged" of a charge that had
  // landed, and deleted the charge's record and the answer it had paid for.
  for (const name of ["AlreadyCharged", "TransactionExecutionError", "TimeoutError"]) {
    const f = fakes();
    f.fail(name, { sent: true, lands: true });
    const result = await allowancePayer({ key, origin: ORIGIN, deps: f.deps }).call("token-risk", "/risk/0xabc");
    assert.equal(result.isError, undefined, name);
    assert.deepEqual(JSON.parse(textOf(result)), { score: "low" });
    assert.deepEqual(f.recorded.map((r) => [r.settled, r.tx]), [[true, hash(1)]], "the call's row is paid");
    assert.ok(!f.log.some((l) => l.startsWith("alert")), "nothing failed, so nobody is told it did");
  }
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
  f.log.length = 0;
  assert.deepEqual(await settlePending(f.deps), { settled: 0, dropped: 0 }, "the running call settles it itself");
  assert.ok(!f.log.some((l) => l.startsWith("chargeState")), "not even asked about: asking can send it, and that is the call's to do (FR-03)");
  assert.ok(f.kv.has(pendingName(OWNER)));
  await f.deps.state.release(lockName(OWNER), until);
  assert.deepEqual(await settlePending(f.deps), { settled: 1, dropped: 0 });
});

test("the watch does nothing about a charge its call settled just before the watch took the wallet's lock", async () => {
  const f = fakes();
  f.fail("TimeoutError", { sent: true });
  await allowancePayer({ key, origin: ORIGIN, deps: f.deps }).call("token-risk", "/risk/0xabc");
  f.land();
  const { list } = f.deps.state;
  f.deps.state.list = async (prefix) => {
    const rows = await list(prefix);
    f.kv.delete(pendingName(OWNER)); // settled between the watch's list and its lock
    return rows;
  };
  f.log.length = 0;
  assert.deepEqual(await settlePending(f.deps), { settled: 0, dropped: 0 });
  assert.ok(!f.log.some((l) => /^(chargeState|settle|alert|flush)/.test(l)), "read again inside the lock: gone");
  assert.equal(f.kv.has(lockName(OWNER)), false);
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

// ---------- A charge is on record before it is sent (fix review FR-01)

test("the call's row, its answer and the signed charge are stored before the charge is sent, and cleared once it has landed", async () => {
  const f = fakes();
  const charge = f.deps.chain.charge;
  const at: { send: { pending: { tx: string; row: number; callId: string }; held: string | undefined; rows: boolean[]; charged: number } | null } = { send: null };
  f.deps.chain.charge = (id, recipient, amount, callId, how) =>
    charge(id, recipient, amount, callId, {
      ...how,
      onSigned: async (sent) => {
        await how.onSigned(sent);
        // Here the real one sends the transaction.
        at.send = { pending: JSON.parse(f.kv.get(pendingName(OWNER))!), held: parseHeld(f.kv.get(heldName(OWNER, callId))!)?.answer, rows: f.recorded.map((r) => r.settled), charged: f.onChain.size };
      },
    });
  const result = await allowancePayer({ key, origin: ORIGIN, deps: f.deps }).call("token-risk", "/risk/0xabc");
  assert.equal(result.isError, undefined);
  const seen = at.send;
  assert.ok(seen, "the charge was handed over before it was sent");
  assert.deepEqual([seen.pending.tx, seen.pending.row, seen.pending.callId.slice(0, 6)], ["0xtx1", 1, "0x0100"], "the signed charge, with its call's row");
  assert.equal(seen.held, textOf(result), "the answer it pays for");
  assert.deepEqual(seen.rows, [false], "the call's row, not paid yet");
  assert.equal(seen.charged, 0, "all of it before anything is on chain");
  assert.deepEqual(f.recorded.map((r) => [r.settled, r.tx]), [[true, "0xtx1"]], "the same row, marked paid");
  assert.deepEqual([...f.kv.keys()], [lastName(key.id)], "landed and answered: the record is cleared");
});

test("a call stopped while its charge is out leaves the charge on record: it is settled, its call marked paid, its answer given", async () => {
  // Fix review, FR-01. Before, the pending record was written only after the call's own looks: a call stopped
  // before that left a charge that could land with no record, no answer, no row and no alert.
  const f = fakes();
  f.fail("TimeoutError", { sent: true }); // the send timed out at the RPC: signed, maybe delivered, outcome unknown

  // What is stored at the call's first look; then the call never goes on, as when the function is stopped there.
  let snapshot: { pending: boolean; held: boolean; rows: number; sent: number } | null = null;
  f.deps.sleep = () => {
    snapshot = {
      pending: f.kv.has(pendingName(OWNER)),
      held: [...f.kv.keys()].some((k) => k.startsWith("mcp_allowance_held:")),
      rows: f.recorded.length,
      sent: f.log.filter((l) => l.startsWith("charge ")).length,
    };
    return new Promise<void>(() => {});
  };
  const payer = allowancePayer({ key, origin: ORIGIN, deps: f.deps });
  void payer.call("token-risk", "/risk/0xabc");
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(snapshot, { pending: true, held: true, rows: 1, sent: 1 }, "one charge sent, and all of it on record");

  // The transaction lands a few seconds later (as on Dec 13, 2026): the developer has paid.
  f.land();
  assert.equal(f.onChain.size, 1);
  // The allowance tool gives the answer that was paid for, at once.
  const s = (await payer.status()) as Record<string, unknown>;
  assert.equal(s.pending, undefined, "landed: not pending");
  assert.deepEqual(s.heldAnswers, [{ api: "token-risk", calledAt: NOW.toISOString(), answer: JSON.stringify({ score: "low" }, null, 1) }]);
  // The stopped call's lock still stands, so the watch waits for it to run out.
  assert.deepEqual(await settlePending(f.deps), { settled: 0, dropped: 0 });

  // Once it has: the watch settles the charge, marks the call paid and tells the team.
  const later = new Date(NOW.getTime() + LOCK_MS + 1);
  f.deps.now = () => later;
  f.deps.sleep = async () => {};
  assert.deepEqual(await settlePending(f.deps), { settled: 1, dropped: 0 });
  assert.deepEqual(f.recorded.map((r) => [r.settled, r.tx]), [[true, hash(1)]]);
  assert.ok(f.log.includes("alert Allowance charge landed late"));
  assert.ok(f.log.includes(`flush ${SAFE}`));

  // And the wallet carries on, with a row for each of its two paid calls.
  f.fail("");
  const next = await allowancePayer({ key, origin: ORIGIN, deps: f.deps }).call("token-risk", "/risk/0xdef");
  assert.equal(next.isError, undefined);
  assert.equal(f.onChain.size, 2, "two charges on chain");
  assert.deepEqual(f.recorded.map((r) => r.settled), [true, true], "and two paid rows");
});

test("a stopped call whose charge can never land: the next call drops it, and nothing was charged", async () => {
  const f = fakes();
  f.fail("TimeoutError", { sent: true });
  f.deps.sleep = () => new Promise<void>(() => {});
  void allowancePayer({ key, origin: ORIGIN, deps: f.deps }).call("token-risk", "/risk/0xabc");
  await new Promise((r) => setTimeout(r, 20));
  f.kill();
  f.fail("");
  f.deps.now = () => new Date(NOW.getTime() + LOCK_MS + 1);
  f.deps.sleep = async () => {};
  const next = await allowancePayer({ key: otherKey, origin: ORIGIN, deps: f.deps }).call("token-risk", "/risk/0xdef");
  assert.equal(next.isError, undefined);
  assert.ok(f.log.includes("alert Allowance charge didn't land"));
  assert.ok(![...f.kv.keys()].some((k) => k.startsWith("mcp_allowance_held:") || k.startsWith("mcp_allowance_pending:")), "nothing pending, nothing held");
  assert.deepEqual(f.recorded.map((r) => [r.settled, r.tx]), [
    [false, null],
    [true, "0xtx2"],
  ]);
});

test("a charge that can't be put on record isn't sent: the answer is withheld and nothing is charged", async () => {
  for (const failingName of ["mcp_allowance_held:", "mcp_allowance_pending:"]) {
    const f = fakes();
    const set = f.deps.state.set;
    f.deps.state.set = async (name, value) => {
      if (name.startsWith(failingName)) throw Object.assign(new Error("down"), { name: "NeonDbError" });
      return set(name, value);
    };
    const result = await allowancePayer({ key, origin: ORIGIN, deps: f.deps }).call("token-risk", "/risk/0xabc");
    assert.equal(result.isError, true, failingName);
    assert.match(textOf(result), /the answer is withheld\. Nothing was charged\./);
    assert.equal(f.onChain.size, 0, "nothing went out");
    assert.equal(f.kv.size, 0, "nothing pending, nothing held, the lock released");
    assert.ok(f.log.includes("alert Allowance charge failed"));
    assert.deepEqual(f.recorded.map((r) => r.settled), [false]);
  }
});

test("a charge isn't sent when the call has no time left to see it land", async () => {
  const f = fakes();
  const forward = f.deps.gateway.forward;
  // The API's answer came 5 s before the call's time is up.
  f.deps.gateway.forward = async (...args) => {
    f.deps.now = () => new Date(NOW.getTime() + CALL_BUDGET_MS - 5_000);
    return forward(...args);
  };
  const result = await allowancePayer({ key, origin: ORIGIN, deps: f.deps }).call("token-risk", "/risk/0xabc");
  assert.equal(result.isError, true);
  assert.equal(textOf(result), "The API answered, but the payment from the allowance didn't go through (the call took too long for its payment to be made in time), so the answer is withheld. Nothing was charged.");
  assert.equal(f.onChain.size, 0, "nothing went out");
  assert.equal(f.kv.size, 0);
  assert.ok(!f.log.some((l) => l.startsWith("chargeState")));
});

test("the looks at a sent charge stop when the call's time is up, and the call says itself that the answer is held", async () => {
  const f = fakes();
  f.fail("TimeoutError", { sent: true });
  // The API's answer came 11 s before the call's time is up; each wait between looks takes its 3 s.
  let t = NOW.getTime() + CALL_BUDGET_MS - 11_000;
  const forward = f.deps.gateway.forward;
  f.deps.gateway.forward = async (...args) => {
    f.deps.now = () => new Date(t);
    return forward(...args);
  };
  f.deps.sleep = async (ms) => {
    assert.equal(ms, PENDING_STEP_MS);
    t += ms;
    f.log.push("sleep");
  };
  const result = await allowancePayer({ key, origin: ORIGIN, deps: f.deps }).call("token-risk", "/risk/0xabc");
  assert.match(textOf(result), /isn't confirmed yet, so the answer is held/);
  assert.equal(f.log.filter((l) => l.startsWith("chargeState")).length, 4, "looks at 11, 8, 5 and 2 s before the end, none after");
  assert.equal(f.log.filter((l) => l === "sleep").length, 3);
  assert.ok(t < NOW.getTime() + CALL_BUDGET_MS, "it answers within its time");
  assert.ok(f.kv.has(pendingName(OWNER)), "the charge stays on record");
  assert.ok(f.log.includes("alert Allowance charge not confirmed"));
});

test("an answer is still given when its charge's record can't be cleared; the wallet's next call clears it", async () => {
  const f = fakes();
  const remove = f.deps.state.remove;
  f.deps.state.remove = async () => {
    throw Object.assign(new Error("down"), { name: "NeonDbError" });
  };
  const first = await allowancePayer({ key, origin: ORIGIN, deps: f.deps }).call("token-risk", "/risk/0xabc");
  assert.equal(first.isError, undefined);
  assert.deepEqual(JSON.parse(textOf(first)), { score: "low" });
  assert.ok(f.kv.has(pendingName(OWNER)), "the record is still there");
  f.deps.state.remove = remove;
  const next = await allowancePayer({ key, origin: ORIGIN, deps: f.deps }).call("token-risk", "/risk/0xdef");
  assert.equal(next.isError, undefined, "its charge is seen as landed, so nothing waits");
  assert.equal(f.kv.has(pendingName(OWNER)), false);
  assert.equal(f.onChain.size, 2, "one charge per call");
});

// ---------- Where a sent charge stands, read at one block (fix review, hardening note)

/** A charge with nonce 5, read through `over`; counts the times it was sent again. */
function reads(over: Partial<ChargeReads>) {
  const seen = { resent: 0, blocks: [] as (bigint | undefined)[] };
  const r: ChargeReads = {
    charged: async () => false,
    receipt: async () => null,
    blockNumber: async () => 100n,
    minedCount: async () => 5,
    has: async () => true,
    resend: async () => void seen.resent++,
    ...over,
  };
  return { seen, state: () => chargeStateOf(5, r) };
}

test("a sent charge: charged, failed or unknown", async () => {
  assert.equal(await reads({ charged: async () => true }).state(), "charged");
  assert.equal(await reads({ receipt: async () => ({ status: "reverted", blockNumber: 99n }) }).state(), "failed", "mined and reverted");
  assert.equal(await reads({ receipt: async () => ({ status: "success", blockNumber: 99n }), charged: async (b) => b === 99n }).state(), "charged", "asked as of its receipt's block");
  assert.equal(await reads({ minedCount: async () => 6 }).state(), "failed", "its nonce went to another transaction");
  assert.equal(await reads({ minedCount: async () => 6, charged: async (b) => b === 100n }).state(), "charged", "that transaction was this one");
  const waiting = reads({});
  assert.equal(await waiting.state(), "unknown");
  assert.equal(waiting.seen.resent, 0, "the node has it: not sent again");
  const lost = reads({ has: async () => Promise.reject(new Error("not found")) });
  assert.equal(await lost.state(), "unknown");
  assert.equal(lost.seen.resent, 1, "the node lost it: the same transaction goes again");
  assert.equal(await reads({ blockNumber: async () => Promise.reject(new Error("timeout")) }).state(), "unknown", "the chain couldn't say");
});

test("a charge that landed isn't called failed when the RPC's nodes aren't at the same block", async () => {
  // The charge (nonce 5) landed in block 100. One node is at block 100; another, behind, at 99, where the charge
  // isn't there yet. The behind node answers the call-id reads, the one ahead the rest.
  const behind = async (block?: bigint) => {
    if (block !== undefined && block > 99n) throw Object.assign(new Error("header not found"), { name: "RpcRequestError" });
    return false;
  };
  const asked: (bigint | undefined)[] = [];
  const twoNodes = reads({
    charged: (b) => (asked.push(b), behind(b)),
    minedCount: async (b) => (assert.equal(b, 100n, "the count as of the block read once"), 6),
  });
  assert.equal(await twoNodes.state(), "unknown", "the behind node can't answer for block 100, so nothing is concluded");
  assert.deepEqual(asked, [undefined, 100n], "the call id is asked again as of that same block");
  // Read apart, each at its node's own latest block, the same answers would have ended in "failed":
  // the held answer deleted and "Nothing was charged" while the developer was charged.
  assert.equal(await reads({ charged: async () => false, minedCount: async () => 6 }).state(), "failed");
});

// ---------- A closed or ended key stops at the key check (fix review FR-02)

test("a key whose allowance was closed or has ended is refused before the wallet is locked or anything of it is told", async () => {
  // Fix review, FR-02: an owner revokes a leaked key by closing its allowance. Before, such a key still took
  // the wallet's lock on each call and was told the wallet's pending charge.
  const f = fakes();
  const leaked = parseAgentKey(`${OWNER}.${"44".repeat(32)}`)!;
  let revoked = open({ closed: true });
  f.deps.chain.allowanceOf = async (id) => (id === leaked.id ? revoked : open());

  // A pending charge of the wallet, from its open key.
  f.fail("TimeoutError", { sent: true });
  await allowancePayer({ key, origin: ORIGIN, deps: f.deps }).call("token-risk", "/risk/0xabc");
  assert.ok(f.kv.has(pendingName(OWNER)));

  for (const [allowance, told] of [
    [open({ closed: true }), "This allowance was closed by its owner."],
    [open({ expiry: BigInt(NOW.getTime() / 1000 - 1) }), "This allowance has ended."],
  ] as const) {
    revoked = allowance;
    f.log.length = 0;
    const r = await allowancePayer({ key: leaked, origin: ORIGIN, deps: f.deps }).call("token-risk", "/risk/0xdef");
    assert.equal(r.isError, true);
    assert.equal(textOf(r), told, "told only about its own allowance");
    assert.deepEqual([...f.log], [], "no lock, no state read, no quote, and not noted as a known key");

    // The allowance tool still shows it as closed or ended, without the wallet's pending charge.
    const s = (await allowancePayer({ key: leaked, origin: ORIGIN, deps: f.deps }).status()) as Record<string, unknown>;
    assert.equal(s.open, false);
    assert.equal(s.closed, allowance.closed);
    assert.equal(s.pending, undefined);
    assert.equal(s.heldAnswers, undefined);
    assert.ok(!f.log.some((l) => l.startsWith("get mcp_allowance_pending") || l.startsWith("known") || l.startsWith("acquire")), "the wallet's pending charge isn't even read");
  }

  // The wallet's open key is told about its pending charge, as before.
  const mine = (await allowancePayer({ key, origin: ORIGIN, deps: f.deps }).status()) as Record<string, unknown>;
  assert.match(String(mine.pending), /not confirmed yet/);
});

test("a closed key's calls never hold up the wallet's open keys", async () => {
  const f = fakes();
  const leaked = parseAgentKey(`${OWNER}.${"44".repeat(32)}`)!;
  f.deps.chain.allowanceOf = async (id) => (id === leaked.id ? open({ closed: true }) : open());
  // Even with the price list slow, a closed key's call is over before it: it never gets that far.
  let quotes = 0;
  const quote = f.deps.quote;
  f.deps.quote = async (...a) => (quotes++, quote(...a));
  for (let i = 0; i < 5; i++) {
    const closed = await allowancePayer({ key: leaked, origin: ORIGIN, deps: f.deps }).call("token-risk", `/risk/0x${i}`);
    assert.match(textOf(closed), /closed by its owner/);
  }
  assert.equal(quotes, 0);
  assert.ok(!f.log.some((l) => l.startsWith("acquire")), "the wallet's lock was never taken");
  const legit = await allowancePayer({ key, origin: ORIGIN, deps: f.deps }).call("token-risk", "/risk/0x2");
  assert.equal(legit.isError, undefined);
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

  // No daily limit, and some spent on an earlier day: today has what the key has, not its whole total again.
  const free = fakes({ allowance: open({ dailyCap: 5_000_000n, spent: 3_000_000n, day: TODAY - 1n, daySpent: 3_000_000n }) });
  const f2 = (await allowancePayer({ key, origin: ORIGIN, deps: free.deps }).status()) as Record<string, unknown>;
  assert.deepEqual([f2.left, f2.leftToday], ["2", "2"]);
});

test("an app's budget at its daily limit: its user is told when it starts again and how to have other limits", async () => {
  const f = fakes({ allowance: open({ spent: 1_990_000n, day: TODAY, daySpent: 1_990_000n }) });
  const r = await appPayer({ key, origin: ORIGIN, deps: f.deps }).call("token-risk", "/risk/0xabc");
  assert.equal(r.isError, true);
  assert.match(textOf(r), /daily limit is reached.*00:00 UTC.*connect it again and make a new budget.*Nothing was charged/);
  assert.doesNotMatch(JSON.stringify(r.content), /agent key|\/mcp\/allowance/);
  assert.ok(!f.log.some((l) => l.startsWith("forward") || l.startsWith("charge ")), "neither served nor charged");
});

// ---------- AgentKeys: a key pays the payees that were payable when its owner made it, or last accepted the payees

test("refusals: an API listed after the key was made names the page where the key's owner can include it", () => {
  assert.equal(refusal(open(), 500_000n, 30_000n, NOW, "later", PAGE), listedLater(PAGE));
  assert.match(listedLater(PAGE), /The key's owner can include newer APIs at https:\/\/autonomo\.test\/mcp\/allowance, with one transaction/);
  assert.match(listedLater(PAGE), /The key stays the same\.$/);
  // The allowance's own state comes first: a closed or ended key isn't sent to the page for nothing.
  assert.match(refusal(open({ closed: true }), 500_000n, 30_000n, NOW, "later", PAGE)!, /closed/);
  assert.match(refusal(open({ expiry: BigInt(NOW.getTime() / 1000 - 1) }), 500_000n, 30_000n, NOW, "later", PAGE)!, /ended/);
  // And it comes before the caps: accepting is what the owner has to do first.
  assert.equal(refusal(open(), 500_000n, 600_000n, NOW, "later", PAGE), listedLater(PAGE));
});

test("an API listed after the key was made isn't called and nothing is charged; the key is told where its owner can include it", async () => {
  const f = fakes({ payee: "later" });
  // The origin may come with a slash at its end: the page's address has one slash all the same.
  const result = await allowancePayer({ key, origin: `${ORIGIN}/`, deps: f.deps }).call("token-risk", "/risk/0xabc");
  assert.equal(result.isError, true);
  assert.equal(textOf(result), listedLater(PAGE));
  assert.ok(f.log.includes(`payee ${key.id.slice(0, 6)} ${SAFE}`), "asked for this key and the API's payee");
  assert.ok(!f.log.some((l) => l.startsWith("forward") || l.startsWith("charge") || l.startsWith("callId") || l.startsWith("alert")));
  assert.deepEqual(f.recorded, []);
  assert.equal(f.kv.size, 0, "the lock is released and nothing is kept");
});

test("a payee that the key can't pay any more when the charge is made: the answer is withheld, with why", async () => {
  // Payable when the call was checked, then removed and listed again before its charge: the contract refuses it.
  const f = fakes();
  f.fail("PayeeListedLater");
  const result = await allowancePayer({ key, origin: ORIGIN, deps: f.deps }).call("token-risk", "/risk/0xabc");
  assert.equal(result.isError, true);
  assert.equal(
    textOf(result),
    "The API answered, but the payment from the allowance didn't go through (this API was added after the key was made, and the key's owner hasn't included it yet), so the answer is withheld. Nothing was charged.",
  );
  assert.deepEqual(result._meta?.[CHARGE_META], { charged: null });
  assert.equal(f.kv.size, 0);
});

test("the allowance tool says by when the APIs a key pays were listed, on AgentKeys only", async () => {
  const asOf = BigInt(NOW.getTime() / 1000 - 3_600);
  const onKeys = (await allowancePayer({ key, origin: ORIGIN, deps: fakes({ allowance: open({ payeesAsOf: asOf }) }).deps }).status()) as Record<string, unknown>;
  assert.equal(onKeys.paysApisListedBy, new Date(NOW.getTime() - 3_600_000).toISOString());
  // The first version's allowance has no such moment: it pays any payee that is payable when the charge is made.
  const onFirst = (await allowancePayer({ key, origin: ORIGIN, deps: fakes().deps }).status()) as Record<string, unknown>;
  assert.equal("paysApisListedBy" in onFirst, false);
});

test("a charge on record and its answer name the contract the charge was sent to, and are looked for there", async () => {
  const f = fakes({ contract: KEYS });
  f.fail("TimeoutError", { sent: true });
  const payer = allowancePayer({ key, origin: ORIGIN, deps: f.deps });
  assert.match(textOf(await payer.call("token-risk", "/risk/0xabc")), /isn't confirmed yet, so the answer is held/);
  const pending = parsePending(f.kv.get(pendingName(OWNER))!)!;
  assert.equal(pending.contract, KEYS);
  assert.equal(parseHeld(f.kv.get(heldName(OWNER, pending.callId))!)!.contract, KEYS);

  // The allowance tool asks that contract whether the charge landed, for the pending note and for the held answer.
  f.land();
  f.log.length = 0;
  const s = (await payer.status()) as { pending?: string; heldAnswers?: { answer: string }[] };
  assert.deepEqual(f.log.filter((l) => l.startsWith("wasCharged")), [`wasCharged ${pending.callId.slice(0, 6)} on ${KEYS}`, `wasCharged ${pending.callId.slice(0, 6)} on ${KEYS}`]);
  assert.equal(s.pending, undefined, "landed, so not pending");
  assert.deepEqual(s.heldAnswers?.map((h) => JSON.parse(h.answer)), [{ score: "low" }]);
});

test("a record that names no contract is the first version's; one that names something else isn't read", () => {
  assert.equal(contractOf({}), FIRST_VERSION);
  assert.equal(contractOf({ contract: KEYS }), KEYS);
  // Signed before Dec 21, 2026: no contract on record. The allowance tool asks the first version about it.
  const stored = { id: key.id, recipient: SAFE, amount: "30000", callId: hash(9), token: USDG, slug: "token-risk", at: NOW.toISOString(), tx: hash(1), nonce: 3, raw: "0xf801" };
  assert.equal(parsePending(JSON.stringify(stored))?.contract, undefined);
  assert.equal(parsePending(JSON.stringify({ ...stored, contract: KEYS }))?.contract, KEYS);
  assert.equal(parsePending(JSON.stringify({ ...stored, contract: "0x12" })), null);
  assert.equal(parsePending(JSON.stringify({ ...stored, contract: 7 })), null);
  const held = { id: key.id, callId: hash(9), slug: "token-risk", at: NOW.toISOString(), answer: "{}" };
  assert.equal(parseHeld(JSON.stringify({ ...held, contract: KEYS }))?.contract, KEYS);
  assert.equal(parseHeld(JSON.stringify({ ...held, contract: "nowhere" })), null);
});

test("a charge on record from before contracts were named is asked of the first version", async () => {
  const f = fakes();
  f.fail("TimeoutError", { sent: true });
  const payer = allowancePayer({ key, origin: ORIGIN, deps: f.deps });
  await payer.call("token-risk", "/risk/0xabc");
  const pending = parsePending(f.kv.get(pendingName(OWNER))!)!;
  assert.equal(pending.contract, undefined);
  f.log.length = 0;
  await payer.status();
  assert.ok(f.log.includes(`wasCharged ${pending.callId.slice(0, 6)} on ${FIRST_VERSION}`));
});

test("which contract has the payee rule, and where the watch keeps its place on each", () => {
  assert.equal(hasPayeeRule(FIRST_VERSION), false);
  assert.equal(hasPayeeRule(FIRST_VERSION.toLowerCase()), false);
  assert.equal(hasPayeeRule(KEYS), true);
  // The first version keeps the name it had, so its place isn't lost; every other contract has its own.
  assert.equal(watchBlockName(FIRST_VERSION), "mcp_allowance_watch_block");
  assert.equal(watchBlockName(FIRST_VERSION.toUpperCase().replace("0X", "0x")), "mcp_allowance_watch_block");
  assert.equal(watchBlockName("0xABCDEFabcdefABCDEFabcdefABCDEFabcdefABCD"), "mcp_allowance_watch_block:0xabcdefabcdefabcdefabcdefabcdefabcdefabcd");
});

test("from a connected app (/mcp/app), a paid answer ends with its cost and what is left", async () => {
  const f = fakes();
  const payer = appPayer({ key, origin: ORIGIN, deps: f.deps });
  const paid = await payer.call("token-risk", "/risk/0xabc");
  assert.equal(paid.isError, undefined);
  assert.equal(paid.content.at(-1)!.text, "Cost: 0.03 USDG. Left in your budget: 5 USDG, until 2026-12-21.", "read from the chain, which these stand-ins don't move");
  assert.equal(await payer.finished(), null);

  const failed = await appPayer({ key, origin: ORIGIN, deps: fakes({ upstream: 502 }).deps }).call("token-risk", "/risk/0xabc");
  assert.equal(failed.isError, true);
  assert.equal(failed.content.some((c) => c.text.startsWith("Cost")), false, "nothing charged, nothing said");

  const low = appPayer({ key, origin: ORIGIN, deps: fakes({ allowance: open({ spent: 4_990_000n }) }).deps });
  assert.match((await low.call("token-risk", "/risk/0xabc")).content.at(-1)!.text, /Only 0\.01 USDG is left in this budget.*connect it again/);
  assert.equal(await low.finished(), null, "something is left: not finished");
});

test("a budget that can never pay again is finished; a chain that can't be read isn't", async () => {
  const finished = (allowance: Allowance) => appPayer({ key, origin: ORIGIN, deps: fakes({ allowance }).deps }).finished();
  assert.match((await finished(open({ closed: true })))!, /closed or has ended/);
  assert.match((await finished(open({ expiry: 1n })))!, /closed or has ended/);
  assert.match((await finished(open({ spent: 5_000_000n })))!, /used up/);
  const f = fakes();
  f.deps.chain.allowanceOf = async () => Promise.reject(new Error("rpc"));
  assert.equal(await appPayer({ key, origin: ORIGIN, deps: f.deps }).finished(), null);
  assert.equal(await finished(open({ owner: `0x${"0".repeat(40)}`, expiry: 0n, totalCap: 0n })), null, "a node that doesn't know the key yet");
});

test("while a chain node doesn't know a connected key yet, the app is told to try again, not that the key opens nothing", async () => {
  const f = fakes({ allowance: open({ owner: `0x${"0".repeat(40)}`, expiry: 0n, totalCap: 0n, perCallCap: 0n, dailyCap: 0n }) });
  const payer = appPayer({ key, origin: ORIGIN, deps: f.deps });
  const early = await payer.call("token-risk", "/risk/0xabc");
  assert.equal(early.isError, true);
  assert.deepEqual(early.content.map((c) => c.text), ["Your budget is connected, but the chain doesn't show it yet. Nothing was charged. Try again in a few seconds."]);
  assert.deepEqual(await payer.status(), { note: early.content[0].text });
  // A pasted key can be a made-up one, so at /mcp the answer stays as it was.
  assert.equal((await allowancePayer({ key, origin: ORIGIN, deps: f.deps }).call("token-risk", "/risk/0xabc")).content[0].text, "No open allowance for this agent key.");
});

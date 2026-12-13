import assert from "node:assert/strict";
import { test } from "node:test";
import { keccak256, type Hex } from "viem";
import { allowancePayer, CHARGE_META, settleLateCharges, type AllowanceDeps, type GatewayLike } from "./allowance-mode";
import { allowanceEnv, allowanceId, isOurCallId, lockName, makeCallId, owedName, parseAgentKey, parseOwed, priceIn, refusal, type Allowance } from "./allowance-rules";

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

/** A transaction hash for the fakes. */
const hash = (n: number) => `0x${n.toString(16).padStart(64, "0")}`;

/** Stand-ins for the chain, the database and the gateway, recording what happened. */
function fakes({ allowance = open(), chargeable = 500_000n, upstream = 200, chargeFails = "" as string, payee = true, price = PRICE } = {}) {
  const log: string[] = [];
  const kv = new Map<string, string>();
  const recorded: { id: number; settled: boolean; tx: string | null; amount: string; payer: string }[] = [];
  const reads: string[] = [];
  /** The contract's charges: call id → transaction. */
  const onChain = new Map<string, string>();
  /** How charges fail: by name; `sent`, after the transaction was sent (the error carries it); `lands`, it lands all the same. */
  let failing = { name: chargeFails, sent: false, lands: false };
  /** Transactions sent that haven't landed: call id → transaction. */
  const inFlight = new Map<string, string>();
  let n = 0;
  let ids = 0;
  const deps: AllowanceDeps = {
    chain: {
      allowanceOf: async () => (reads.push("allowanceOf"), allowance),
      chargeable: async () => (reads.push("chargeable"), chargeable),
      isPayee: async (r) => (log.push(`isPayee ${r}`), payee),
      charge: async (id, recipient, amount, callId) => {
        log.push(`charge ${recipient} ${amount} ${callId.slice(0, 6)}`);
        if (onChain.has(callId)) throw Object.assign(new Error("AlreadyCharged"), { name: "AlreadyCharged" });
        if (failing.name && !failing.sent) throw Object.assign(new Error(failing.name), { name: failing.name });
        if (failing.name) {
          const tx = hash(++n);
          if (failing.lands) onChain.set(callId, tx);
          else inFlight.set(callId, tx);
          throw Object.assign(new Error(failing.name), { name: failing.name, tx });
        }
        const tx = `0xtx${++n}`;
        onChain.set(callId, tx);
        return { tx };
      },
      wasCharged: async (_id, callId) => (log.push(`wasCharged ${callId.slice(0, 6)}`), onChain.has(callId)),
      chargeTx: async (_id, callId) => onChain.get(callId) ?? null,
      lastCharges: async () => (reads.push("lastCharges"), [...onChain.values()].reverse().map((tx) => ({ tx, amount: 30_000n, recipient: SAFE }))),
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
      list: async (prefix) => [...kv].filter(([name]) => name.startsWith(prefix)).map(([name, value]) => ({ name, value })),
    },
    gateway: {
      get: async (slug) => (slug === GATEWAY.slug || slug === "arena-pack" ? { ...GATEWAY, slug } : null),
      forward: async (_g, request, path) => {
        log.push(`forward ${new URL(request.url).pathname} ${path}`);
        return upstream < 400 ? Response.json({ score: "low" }) : Response.json({ message: "The API didn't answer." }, { status: upstream });
      },
      record: async (row) => recorded.push({ id: recorded.length + 1, ...row }),
      settle: async (wallet, owed, tx) => {
        log.push(`settle ${owed.row} ${tx.slice(0, 6)}`);
        const row = recorded.find((r) => r.id === owed.row && r.payer === wallet && !r.settled);
        if (row) Object.assign(row, { settled: true, tx });
        return Boolean(row);
      },
      flush: (payee) => void log.push(`flush ${payee}`),
    },
    quote: async (url, payer) => (log.push(`quote ${new URL(url).pathname} as ${payer}`), price),
    alert: async (title) => log.push(`alert ${title}`),
    known: (id) => void log.push(`known ${id.slice(0, 6)}`),
    now: () => NOW,
    callId: () => `0x0${++ids}${"0".repeat(62)}` as Hex,
  };
  return {
    deps,
    log,
    kv,
    recorded,
    reads,
    onChain,
    fail: (name: string, how: { sent?: boolean; lands?: boolean } = {}) => (failing = { name, sent: how.sent ?? false, lands: how.lands ?? false }),
    /** The transactions sent and not landed yet land now. */
    land: () => {
      for (const [callId, tx] of inFlight) onChain.set(callId, tx);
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
  assert.ok(!f.log.some((l) => l.startsWith("wasCharged")), "nothing was sent, so the chain isn't asked");
  assert.deepEqual(f.recorded.map((r) => r.settled), [false]);
  const owed = JSON.parse(f.kv.get(owedName(OWNER))!);
  assert.deepEqual([owed.id, owed.amount, owed.callId.slice(0, 6), owed.slug, owed.row, owed.tx], [key.id, "30000", "0x0100", "token-risk", 1, undefined]);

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
  assert.deepEqual(
    f.recorded.map((r) => [r.settled, r.tx]),
    [
      [true, "0xtx1"],
      [true, "0xtx2"],
    ],
    "the owed call is marked paid by its charge",
  );
});

test("an owed charge that landed unseen is settled, not charged again: AlreadyCharged when the chain couldn't say before", async () => {
  const f = fakes();
  const callId = `0x09${"0".repeat(62)}`;
  f.onChain.set(callId, hash(9));
  f.kv.set(owedName(OWNER), JSON.stringify({ id: key.id, recipient: SAFE, amount: "30000", callId, token: USDG, slug: "token-risk", at: NOW.toISOString() }));
  f.deps.chain.wasCharged = async () => null;
  const result = await allowancePayer({ key, origin: ORIGIN, deps: f.deps }).call("token-risk", "/risk/0xabc");
  assert.equal(result.isError, undefined);
  assert.equal(f.kv.has(owedName(OWNER)), false);
  assert.ok(f.log.includes("alert Allowance charge landed late"));
  assert.ok(!f.log.includes("alert Allowance charge recovered"), "nothing was recovered: it had been paid");
  assert.equal(f.log.filter((l) => l.startsWith("charge")).length, 2, "the refused retry, then the new call's charge");
});

test("a charge sent and not seen to land: the answer and the status say so, and the watch settles it once it lands", async () => {
  const f = fakes();
  f.fail("TimeoutError", { sent: true });
  const payer = allowancePayer({ key, origin: ORIGIN, deps: f.deps });
  const first = await payer.call("token-risk", "/risk/0xabc");
  assert.equal(first.isError, undefined, "the call was served");
  assert.deepEqual(first._meta?.[CHARGE_META], {
    charged: null,
    pending: `0.03 USDG, sent in ${hash(1)} and not seen to land yet. If it doesn't land, it is charged before this wallet's next call.`,
  });
  assert.ok(f.log.includes("wasCharged 0x0100"), "the chain is asked before the charge is called owed");
  assert.ok(f.log.includes("alert Allowance charge not confirmed"));
  assert.deepEqual(f.recorded.map((r) => [r.settled, r.tx]), [[false, null]]);
  const owed = parseOwed(f.kv.get(owedName(OWNER))!)!;
  assert.deepEqual([owed.row, owed.tx], [1, hash(1)]);
  assert.match(String(((await payer.status()) as Record<string, unknown>).owed), /0\.03 USDG for an earlier call \(token-risk\), sent in 0x0{63}1 and not seen to land yet/);

  assert.equal(await settleLateCharges(f.deps), 0, "not landed: still owed");
  assert.ok(f.kv.has(owedName(OWNER)));

  f.land();
  assert.equal(((await payer.status()) as Record<string, unknown>).owed, undefined, "landed: not owed any more");
  assert.equal(await settleLateCharges(f.deps), 1);
  assert.equal(f.kv.has(owedName(OWNER)), false);
  assert.deepEqual(f.recorded.map((r) => [r.settled, r.tx]), [[true, hash(1)]], "the call is marked paid by the charge that landed");
  assert.ok(f.log.includes(`flush ${SAFE}`));
  assert.ok(f.log.includes("alert Allowance charge landed late"));
  assert.equal(f.kv.has(lockName(OWNER)), false, "the watch released the wallet's lock");
  assert.equal(await settleLateCharges(f.deps), 0, "settled once");
  assert.equal(f.log.filter((l) => l.startsWith("charge")).length, 1, "never charged again");
});

test("a charge that lands just after the wait for it ended is answered as charged", async () => {
  const f = fakes();
  f.fail("WaitForTransactionReceiptTimeoutError", { sent: true, lands: true });
  const result = await allowancePayer({ key, origin: ORIGIN, deps: f.deps }).call("token-risk", "/risk/0xabc");
  assert.deepEqual(result._meta?.[CHARGE_META], { charged: "0.03 USDG", network: "eip155:4663", transaction: hash(1) });
  assert.deepEqual(f.recorded.map((r) => [r.settled, r.tx]), [[true, hash(1)]]);
  assert.equal(f.kv.has(owedName(OWNER)), false);
  assert.ok(f.log.includes(`flush ${SAFE}`));
  assert.ok(!f.log.some((l) => l.startsWith("alert")));
});

test("a late charge is settled before the wallet's next call, which goes on without a second charge", async () => {
  const f = fakes();
  f.fail("TimeoutError", { sent: true });
  await allowancePayer({ key, origin: ORIGIN, deps: f.deps }).call("token-risk", "/risk/0xabc");
  f.fail("");
  f.land();
  const other = parseAgentKey(`${OWNER}.${"22".repeat(32)}`)!;
  const next = await allowancePayer({ key: other, origin: ORIGIN, deps: f.deps }).call("token-risk", "/risk/0xdef");
  assert.equal(next.isError, undefined);
  assert.deepEqual(f.log.filter((l) => l.startsWith("charge")), [`charge ${SAFE} 30000 0x0100`, `charge ${SAFE} 30000 0x0200`], "the owed charge isn't sent again");
  assert.deepEqual(
    f.recorded.map((r) => [r.settled, r.tx]),
    [
      [true, hash(1)],
      [true, "0xtx2"],
    ],
  );
  assert.ok(f.log.includes("alert Allowance charge landed late"));
});

test("a retried owed charge that is sent and not seen to land keeps the wallet waiting, with its transaction", async () => {
  const f = fakes({ chargeFails: "TransferFailed" });
  await allowancePayer({ key, origin: ORIGIN, deps: f.deps }).call("token-risk", "/risk/0xabc");
  f.fail("TimeoutError", { sent: true });
  const second = await allowancePayer({ key, origin: ORIGIN, deps: f.deps }).call("token-risk", "/risk/0xdef");
  assert.equal(second.isError, true);
  assert.ok(textOf(second).includes(`Its charge was just sent again (${hash(1)}); once it lands, calls go on.`), textOf(second));
  assert.equal(parseOwed(f.kv.get(owedName(OWNER))!)!.tx, hash(1));
  f.land();
  f.fail("");
  const third = await allowancePayer({ key, origin: ORIGIN, deps: f.deps }).call("token-risk", "/risk/0xdef");
  assert.equal(third.isError, undefined);
  assert.deepEqual(
    f.recorded.map((r) => [r.settled, r.tx]),
    [
      [true, hash(1)],
      [true, "0xtx2"],
    ],
  );
});

test("the watch leaves a wallet alone while one of its calls runs", async () => {
  const f = fakes();
  f.fail("TimeoutError", { sent: true });
  await allowancePayer({ key, origin: ORIGIN, deps: f.deps }).call("token-risk", "/risk/0xabc");
  f.land();
  const until = new Date(NOW.getTime() + 60_000);
  assert.equal(await f.deps.state.acquire(lockName(OWNER), until, NOW), true);
  assert.equal(await settleLateCharges(f.deps), 0, "the running call settles it itself");
  assert.ok(f.kv.has(owedName(OWNER)));
  await f.deps.state.release(lockName(OWNER), until);
  assert.equal(await settleLateCharges(f.deps), 1);
});

test("owed charges from before rows and transactions were kept with them still read; bad fields are dropped", () => {
  const old = { id: key.id, recipient: SAFE, amount: "30000", callId: `0x09${"0".repeat(62)}`, token: USDG, slug: "token-risk", at: NOW.toISOString() };
  assert.deepEqual(parseOwed(JSON.stringify(old)), old);
  assert.deepEqual(parseOwed(JSON.stringify({ ...old, row: 7, tx: hash(5) })), { ...old, row: 7, tx: hash(5) });
  assert.deepEqual(parseOwed(JSON.stringify({ ...old, row: -1, tx: "0x12" })), old);
  assert.equal(parseOwed(JSON.stringify({ ...old, amount: "1e3" })), null);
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
  f.onChain.set(`0x01${"0".repeat(62)}`, "0xtx1");
  const s = (await allowancePayer({ key, origin: ORIGIN, deps: f.deps }).status()) as Record<string, unknown>;
  assert.equal(s.open, true);
  assert.equal(s.token, "USDG");
  assert.equal(s.left, "4");
  assert.equal(s.leftToday, "1.5");
  assert.equal(s.perCallCap, "0.5");
  assert.deepEqual(s.lastCharges, [{ amount: "0.03", to: SAFE, transaction: "0xtx1" }]);
});

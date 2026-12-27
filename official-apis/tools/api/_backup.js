// The backup node of the two indexes (the Smart Money index and Token Chart's).
//
// Both follow Robinhood Chain through the public RPC, which is free and sometimes refuses requests for a while: on
// Dec 25, 2026, 20 runs of the Smart Money index failed within half an hour. After `after` runs in a row that failed on
// that node, a run reads through the APIs' own provider (ROBINHOOD_RPC_URL) instead, which bills every read. After
// `retry` runs through the provider one tries the usual node again, and the first that works goes back to it.
//
// Spending has a limit per index and UTC day, in the provider's compute units (INDEX_BACKUP_DAILY_UNITS, DAILY_UNITS
// when it isn't set, 0 for no backup at all). Once it is used up the index is back on its usual node until midnight UTC.
//
// Only failures that came from the usual node count: a database that doesn't answer or a mistake of ours would fail
// through the backup too. What is kept (`backup` in the index's own state table) is written before a run as well as
// after it, so a run cut off at the function's time limit counts as failed, and as paid for.

import { AsyncLocalStorage } from "node:async_hooks";
import { createPublicClient, defineChain, http } from "viem";
import { alertTeam } from "./_alert.js";
import { limited } from "./_lib.js";

const PUBLIC_RPC = "https://rpc.mainnet.chain.robinhood.com";

/** What the provider (Alchemy) bills for each read, in compute units; its price list, Dec 25, 2026. Any other method
 * counts as the dearest of these. */
const UNITS = { eth_blockNumber: 10, eth_getBlockByNumber: 20, eth_getCode: 20, eth_getTransactionReceipt: 20, eth_call: 26, eth_getLogs: 60 };
/** The daily limit of one index when INDEX_BACKUP_DAILY_UNITS isn't set. */
export const DAILY_UNITS = 1_500_000;
/** Written down before a run through the backup, and replaced by what it used once it ends. */
export const RESERVED = 5_000;

const fromUsual = new WeakSet(); // errors the usual node answered with
const reading = new AsyncLocalStorage(); // the client of a run that has one of its own: the backup's, or a paced one

/** The client of the run this is called in when it has one of its own (withBackup, withPace), or null. */
export const backupClient = () => reading.getStore() ?? null;

/** A connection to Robinhood Chain for an index. One request per call: the public RPC refuses batches of several (429).
 * 20 s, not viem's 10: a busy page's Transfer events can take 10 s and more to arrive. */
function connect(url, { onFetchRequest, before, failed, retryCount, turn = (ask) => ask() } = {}) {
  const base = http(url, { timeout: 20_000, onFetchRequest, retryCount });
  return createPublicClient({
    chain: defineChain({ id: 4663, name: "Robinhood Chain", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [url] } } }),
    transport: (config) => {
      const t = base(config);
      return {
        ...t,
        request: async (...args) => {
          before?.();
          try {
            return await turn(() => t.request(...args), args[0]);
          } catch (e) {
            failed?.(e);
            throw e;
          }
        },
      };
    },
  });
}

/** An index's usual connection: the RPC of its own when it has one, or the public RPC. */
export const usualClient = (own) => connect(own?.trim() || PUBLIC_RPC, { failed: (e) => fromUsual.add(e) });

/** Whether an error came from the usual node, itself or as the cause of another. */
export function nodeFailed(e) {
  for (let i = 0; e && typeof e === "object" && i < 10; i++, e = e.cause) if (fromUsual.has(e)) return true;
  return false;
}

/** The provider, counting what is asked of it (each retry too, as it bills them) and refusing once `room` is used up. */
function meteredClient(url, room) {
  const used = { units: 0 };
  const client = connect(url, {
    before: () => {
      if (used.units < room) return;
      const said = "The backup node is used up for today."; // no "limit" in it: logsBetween would split the range
      throw Object.assign(new Error(said), { shortMessage: said });
    },
    onFetchRequest: (_request, init) => {
      for (const { method } of [JSON.parse(init.body)].flat()) used.units += UNITS[method] ?? Math.max(...Object.values(UNITS));
    },
  });
  return { client, used };
}

function dailyUnits() {
  const set = process.env.INDEX_BACKUP_DAILY_UNITS?.trim();
  if (!set) return DAILY_UNITS;
  const n = Number(set);
  return Number.isFinite(n) && n >= 0 ? n : DAILY_UNITS;
}

/**
 * Does one run of an index (`work`), through its usual node or the backup, and returns what it returns: with
 * `backup: { units }` added when the backup was used. A run that says `skipped` counts for nothing.
 *
 * `store`: { get(name), set(name, value) }, the index's state table. When it can't be read or written the run goes on
 * all the same, through the usual node. `name`: the index, in the messages to the team: one when it switches, one when
 * it goes back, one when the day's limit is used up.
 */
export async function withBackup(store, { name, own, after, retry, now = Date.now(), send = alertTeam }, work) {
  const url = process.env.ROBINHOOD_RPC_URL?.trim();
  const limit = dailyUnits();
  if (!url || !limit || url === (own?.trim() || PUBLIC_RPC)) return work();

  const day = new Date(now).toISOString().slice(0, 10);
  let was;
  try {
    was = { fails: 0, runs: 0, on: false, full: false, units: 0, day, ...JSON.parse((await store.get("backup")) ?? "{}") };
  } catch {
    return work();
  }
  if (was.day !== day) Object.assign(was, { day, units: 0, full: false });
  const keep = (state) => store.set("backup", JSON.stringify(state)).catch(() => console.error("index backup: its state couldn't be written"));

  const wanted = was.fails >= after;
  if (wanted && was.units >= limit && !was.full) {
    was.full = true;
    await send(`${name}: the backup node's limit for today is used up`, [
      `${was.units} of ${limit} units used. It reads through its usual node alone until midnight UTC.`,
      "INDEX_BACKUP_DAILY_UNITS sets the limit.",
    ]);
  }

  if (!wanted || was.units >= limit || was.runs >= retry) {
    const failing = { ...was, fails: was.fails + 1, runs: 0 };
    await keep(failing);
    try {
      const run = await work();
      await keep(run?.skipped ? was : { ...was, fails: 0, runs: 0, on: false });
      if (was.on && !run?.skipped) await send(`${name} is back on its usual node`, [`The backup used ${was.units} units today.`]);
      return run;
    } catch (e) {
      if (!nodeFailed(e)) await keep(was);
      throw e;
    }
  }

  const { client, used } = meteredClient(url, limit - was.units);
  await keep({ ...was, runs: was.runs + 1, on: true, units: was.units + RESERVED });
  let run;
  try {
    run = await reading.run(client, work);
    return run && typeof run === "object" ? { ...run, backup: { units: used.units } } : run;
  } finally {
    await keep({ ...was, ...(run?.skipped ? {} : { runs: was.runs + 1, on: true }), units: was.units + used.units });
    if (!was.on && !run?.skipped) {
      await send(`${name} reads through the backup node`, [
        `${was.fails} runs in a row failed on its usual node.`,
        `The backup bills each read: at most ${limit} units a day. The usual node is tried again after every ${retry} runs.`,
      ]);
    }
  }
}

/** The pause after a refusal: a second, twice as long with each refusal in a row, and never longer than this. */
const LONGEST_PAUSE = 15_000;
/** After this many answers in a row one more read goes out at once. */
const WIDEN_AFTER = 10;
/** Worth asking again: the node didn't answer, or something broke on its side. */
const broke = (e) => e?.name === "TimeoutError" || (e?.name === "HttpRequestError" && !(e.status < 500)) || e?.code === -32603;

/**
 * Does `work` on the index's usual node (`own`, or the public RPC) at the pace the node takes, for a job with hours of
 * reading to do (the Smart Money rebuild): `most` reads at a time while it answers, half as many after a refusal, one
 * more again as it goes well. A refusal makes every read wait before it is tried again. Without that, on Dec 27, 2026,
 * some of the rebuild's turns went well and others ended within half a minute: each refused search was repeated within
 * milliseconds, beside all the others, and the node refused nine of ten. `work` gets { refused }, the refusals so far.
 *
 * The searches through every contract's events are the pages read ahead: other reads, which the page being worked out
 * needs, go before them. A read that is still waiting at `until`, or when `work` has ended (a page read ahead), fails with `gaveUp` set.
 */
export async function withPace({ own, until, most = 8, clock = Date.now, wait = (ms) => new Promise((r) => setTimeout(r, ms)) }, work) {
  const queue = [];
  const pace = { refused: 0 };
  let [running, width, answers, refusals, quiet, over] = [0, most, 0, 0, 0, false];
  const giveUp = () => {
    const said = "The node kept refusing until the turn was over."; // no "limit" in it: logsBetween would split the range
    return Object.assign(new Error(said), { shortMessage: said, gaveUp: true });
  };
  const turn = async (ask, { method, params } = {}) => {
    const ahead = method === "eth_getLogs" && !params[0].address;
    while (running >= width) await new Promise((go) => (ahead ? queue.push(go) : queue.unshift(go)));
    running++;
    try {
      for (let broken = 0; ; ) {
        while (!over && quiet < until && clock() < quiet) await wait(quiet - clock());
        if (over || quiet >= until || clock() >= until) throw giveUp();
        try {
          const got = await ask();
          refusals = 0;
          if (++answers >= WIDEN_AFTER && width < most) {
            [answers, width] = [0, width + 1];
            queue.shift()?.();
          }
          return got;
        } catch (e) {
          const refused = limited(e);
          if (!refused && !(broke(e) && broken++ < 3)) throw e;
          if (refused) pace.refused++;
          answers = 0;
          if (clock() < quiet) continue; // refused together with another: one pause for both
          quiet = clock() + Math.min(LONGEST_PAUSE, 1_000 * 2 ** (refused ? refusals++ : 0));
          if (refused) width = Math.max(1, width >> 1);
        }
      }
    } finally {
      running--;
      queue.shift()?.();
    }
  };
  try {
    return await reading.run(connect(own?.trim() || PUBLIC_RPC, { retryCount: 0, turn }), () => work(pace));
  } finally {
    over = true;
  }
}

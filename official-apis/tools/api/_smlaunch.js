// Smart Money: the wallets each launch exempted from its own anti-snipe tax, kept per token (sm_exemptions), so that a
// wallet let in early doesn't look skilled. Run by sm-index.js after each run of the index. Files starting with "_"
// aren't routes.
//
// A wallet exempted at a launch buys before everyone and pays none of the tax: its gains on that token say nothing
// about skill. So gains leave those tokens out (NOT_EXEMPTED in _smstore.js), and a wallet that two launches or more
// chose to exempt is a `launch_insider`, never smart money.
//
// Every launch on the launchpad exempts its own plumbing too: whoever launched, the launcher contract, the curve. As in
// Insider Check (launchFacts in _insider.js), only an account beyond those was chosen (`chosen`), and only those count
// towards the label. The launch's own people are stored as well, since their gains on their own token count for nothing
// either. Checked Dec 18, 2026 against launchFacts on 99 launches that chose someone: the same accounts in all 99.
//
// What is read: the factory's TokenLaunched events and the curves' SnipeTaxExempted events, found together by topic.
// Exemptions are only ever given in the launch transaction itself (6,029 events over 4.5M blocks, Dec 12-18, 2026: the
// only 3 that weren't in one of this factory's launches came from copies of the launchpad). A launch that exempted
// nobody but its deployer, three in four, needs nothing more; the others' receipts say who sent them and through what.
//
// It runs apart from the index's pages, with its own two marks in sm_state, so a failure here never stops the trades:
// `launches_to` follows the index's cursor, and `launches_from` walks back to LOOKBACK before the index started, a few
// ranges a run, newest first.

import { addr, CHAINS, FACTORY, LAUNCHED, LAUNCHPAD_START, logsBetween, patient } from "./_lib.js";
import { inTurns, pageTimer, smClient } from "./_smindex.js";
import { getSmState, setSmState, writeExemptions } from "./_smstore.js";

/** SnipeTaxExempted(address indexed account), from a launch's curve. */
export const SNIPE_TAX_EXEMPTED = "0xe4b7e48fbd47c2f602bacadee76ad33b16542ddb4997cfc0de04c311adcfa8c7";
/** The widest search by topic alone the public RPC answers (Dec 18, 2026). */
export const LAUNCH_SPAN = 30_000n;
/** How far before the index's first block launches are read: about 30 days. The whole launchpad is some half a million
 * launches, most of them long dead; an insider active now shows in the latest ones. */
export const LOOKBACK = 23_000_000n;
/** Ranges read backwards in one run, beside the forward one: 30 days take about 3 hours. */
export const BACK_RANGES = 4;

const low = (a) => String(a ?? "").toLowerCase();

/** The launches in these logs with the accounts each one exempted: [{ token, curve, deployer, tx, block, accounts }].
 * An exemption counts only from the curve of a launch the factory lists, in that launch's own transaction. */
export function launchesIn(logs) {
  const launches = new Map(); // "tx|curve" -> launch
  for (const l of logs) {
    if (l.topics?.[0] !== LAUNCHED || low(l.address) !== FACTORY) continue;
    const [token, curve, deployer] = l.topics.slice(1).map(addr);
    launches.set(`${low(l.transactionHash)}|${curve}`, { token, curve, deployer, tx: low(l.transactionHash), block: Number(BigInt(l.blockNumber)), accounts: new Set() });
  }
  for (const l of logs) {
    if (l.topics?.[0] !== SNIPE_TAX_EXEMPTED || l.topics.length < 2) continue;
    launches.get(`${low(l.transactionHash)}|${low(l.address)}`)?.accounts.add(addr(l.topics[1]));
  }
  return [...launches.values()].map((l) => ({ ...l, accounts: [...l.accounts].filter((a) => a !== l.token && a !== l.curve && a !== FACTORY) }));
}

/** Whether the launch exempted someone besides its deployer, so its receipt has to be read. */
export const needsReceipt = (launch) => launch.accounts.some((a) => a !== launch.deployer);

/**
 * The rows of one launch: { token, account, chosen, tx, block }. The launch's own people are its sender, its deployer,
 * and any account the launcher contract names beside the token in an event of its own (who receives it, who owns it).
 * Anyone else was chosen. The launcher contract itself is left out. `receipt` may be null when needsReceipt is false.
 */
export function exemptionRows(launch, receipt) {
  const launcher = low(receipt?.to);
  const own = new Set([launch.deployer, low(receipt?.from)]);
  for (const l of receipt?.logs ?? []) {
    if (low(l.address) !== launcher || launcher === FACTORY) continue;
    // Some launchers name people in the event's data, not its topics (AgentLaunched's receiver).
    const named = [...l.topics.slice(1), ...(String(l.data ?? "0x").slice(2).match(/.{64}/g) ?? []).map((w) => `0x${w}`)].map(addr);
    if (named.includes(launch.token)) for (const a of named) own.add(a);
  }
  return launch.accounts
    .filter((a) => a !== launcher)
    .map((account) => ({ token: launch.token, account, chosen: !own.has(account), tx: launch.tx, block: launch.block }));
}

async function receiptOf(hash) {
  const r = await patient(() => smClient().request({ method: "eth_getTransactionReceipt", params: [hash] }));
  if (r) return r;
  // A node that hasn't caught up: the range is read again by the next run rather than written with a guess.
  throw Object.assign(new Error(`no receipt for ${hash}`), { shortMessage: `no receipt for ${hash}` });
}

/** What a range of blocks holds, from the chain: { rows, from, to }, the rows with their time, and the range's own times. */
export async function readLaunches(a, b) {
  const chain = { ...CHAINS.robinhood, client: smClient() };
  const [logs, timer] = await Promise.all([patient(() => logsBetween({ topics: [[LAUNCHED, SNIPE_TAX_EXEMPTED]] }, a, b, chain, { minSpan: 1n })), pageTimer(a, b)]);
  const launches = launchesIn(logs);
  const receipts = await inTurns(launches, 4, (l) => (needsReceipt(l) ? receiptOf(l.tx) : null));
  const rows = launches.flatMap((l, i) => exemptionRows(l, receipts[i])).map((r) => ({ ...r, time: timer(r.block) }));
  return { launches: launches.length, rows, from: timer(a), to: timer(b) };
}

/**
 * One run: the blocks the index has covered since the last one, then a few ranges further back. Never throws: what
 * fails is logged and read again by the next run. Returns what it did, for the logs.
 */
export async function runLaunches(db, { deadline = Date.now() + 10_000, read = readLaunches, backRanges = BACK_RANGES } = {}) {
  const done = { launches: 0, exemptions: 0, ranges: 0 };
  try {
    const [cursor, start] = [await getSmState(db, "cursor"), await getSmState(db, "start_block")];
    if (cursor === null || start === null) return { ...done, skipped: "The index hasn't started." };
    const last = BigInt(cursor);
    const floor = BigInt(start) - LOOKBACK > LAUNCHPAD_START ? BigInt(start) - LOOKBACK : LAUNCHPAD_START;
    // The first run starts where the index stands now: what came before is read on the way back.
    let to = BigInt((await getSmState(db, "launches_to")) ?? last);
    let from = BigInt((await getSmState(db, "launches_from")) ?? last + 1n);

    // A range isn't started when one as slow as the slowest so far wouldn't end in time.
    let slowest = 0;
    const inTime = () => Date.now() + slowest < deadline;
    const range = async (a, b, marks) => {
      const began = Date.now();
      const got = await read(a, b);
      await db.tx([writeExemptions(got.rows), ...marks(got)].filter(Boolean));
      slowest = Math.max(slowest, Date.now() - began);
      done.ranges++;
      done.launches += got.launches;
      done.exemptions += got.rows.length;
    };

    while (to < last && inTime()) {
      const [a, b] = [to + 1n, to + LAUNCH_SPAN < last ? to + LAUNCH_SPAN : last];
      await range(a, b, (got) => [setSmState("launches_to", b), setSmState("launches_to_time", got.to)]);
      to = b;
    }
    for (let i = 0; i < backRanges && from > floor && inTime(); i++) {
      const [a, b] = [from - LAUNCH_SPAN > floor ? from - LAUNCH_SPAN : floor, from - 1n];
      await range(a, b, (got) => [
        setSmState("launches_from", a),
        setSmState("launches_from_time", got.from),
        // The first range back also says how far forward the launches are read.
        ...(b === last ? [setSmState("launches_to", b), setSmState("launches_to_time", got.to)] : []),
      ]);
      from = a;
    }
    return { ...done, ...(from > floor ? { blocksLeft: Number(from - floor) } : {}) };
  } catch (e) {
    // shortMessage leaves out the RPC address, which can carry a provider key.
    const said = e?.shortMessage ?? e?.name ?? "error";
    console.error("smart money launches failed:", said);
    return { ...done, error: said };
  }
}

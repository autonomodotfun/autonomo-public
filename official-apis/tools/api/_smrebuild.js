// Smart Money: the index built once more from its first block, beside the live one, and put in its place when it is done
// (files starting with "_" aren't routes; sm-rebuild.js runs it).
//
// Why (Dec 27, 2026): the index read trades on Uniswap v4 and the launchpad's curves only, and trades against Stock Tokens
// only since Dec 23. A position is worked out trade by trade in order, so trades it missed can't be added later: every
// position has to be worked out again. The rebuild also counts what each wallet itself got or gave (walletAmount), and
// prices again the trades whose tokens were once taken for ETH.
//
// It is the same run as the live index's (runSmIndex) on tables of its own, smr_ in place of sm_, so the live one never
// notices. What both can share stays shared: what addresses are, curves, v4 pools, ETH's price, launches. It reads the
// public RPC like the live index, never the paid backup node, and steps aside while the live one is behind.
//
// When it has caught up it takes the live index's lock, reads the last minutes, checks that nothing went missing and
// renames the tables in one transaction. The old ones stay as smo_ until someone drops them: that is the way back.

import { nodeFailed } from "./_backup.js";
import { latestRound, roundsById } from "./_chartindex.js";
import { limited } from "./_lib.js";
import { runSmIndex } from "./_smindex.js";
import { ensureSmSchema, getSmState, setSmState, smLock, smUnlock, writeRounds } from "./_smstore.js";

/** The tables a rebuild has of its own. The state is one too, but only STATE_KEYS of it go over. */
const TABLES = ["sm_trades", "sm_positions", "sm_daily", "sm_token_hourly", "sm_stocks"];
const STATE_KEYS = ["cursor", "start_block", "indexed_since", "indexed_to", "stocks_since", "exchanges_since", "span", "trying", "edition"];
/** What the rebuild works out, as a number: when it differs from the one it was begun with, it begins again,
 * also after it has taken the live index's place. 2: buyers who
 * share a transaction each get their own trade (Dec 27, 2026). 3: also when the pool's hook keeps a part of each buy. */
export const EDITION = "3";
/** The live index's delay (seconds) from which the rebuild waits: both read the same node. */
const LIVE_BEHIND = 300;
/** How far behind (seconds) the rebuild may be to take the live one's place: a minute's reading or so. */
const CLOSE_ENOUGH = 300;
/** The pages read ahead. The public RPC refuses some requests however slowly they come, so more at once is quicker: on Dec
 * 27, 2026 six at a time read three times as many pages as one at a time. */
const AHEAD = 4;
/** After a page the node refused to the end, the run begins again this much later (ms), while the turn has this much left. */
const [AGAIN_AFTER, AGAIN_NEEDS] = [5_000, 45_000];
/** The share of the live index's rows the rebuilt one must have at least. It reads more, so it should have more. */
const ENOUGH_ROWS = 0.9;

/** The same database with the rebuild's own tables. Table and index names both change. */
export function rebuildDb(db) {
  const own = (text) => text.replace(/\bsm_(trades|positions|daily|token_hourly|stocks|state)/g, "smr_$1");
  return { tables: "smr", query: (text, params) => db.query(own(text), params), tx: (list) => db.tx(list.map(([text, params]) => [own(text), params])) };
}

/** Stores the ETH/USD rounds back to `from` (seconds) and an hour more: the index has them only since Dec 23, 2026. Read
 * from the newest one back, `group` at a time, to the first of the feed's phase at most. */
export async function backfillRounds(db, from, { latest = latestRound, byId = roundsById, group = 1_500n } = {}) {
  const newest = await latest();
  const first = ((newest.id >> 64n) << 64n) + 1n;
  let stored = 0;
  for (let to = newest.id - 1n; to >= first; to -= group) {
    const start = to - group + 1n > first ? to - group + 1n : first;
    const rounds = await byId(Array.from({ length: Number(to - start + 1n) }, (_, i) => start + BigInt(i)));
    if (!rounds.length) break;
    await db.tx([writeRounds(rounds)]);
    stored += rounds.length;
    if (rounds[0].t < from - 3_600) break;
  }
  return stored;
}

/** Gives the rebuild the live index's first block to start from. Everything is read from there, so everything counts since
 * then. */
async function begin(db, own, tools) {
  const [start, since] = await Promise.all([getSmState(db, "start_block"), getSmState(db, "indexed_since")]);
  if (start === null || since === null) return false;
  await backfillRounds(db, Number(since), tools);
  await own.tx([
    setSmState("start_block", start), setSmState("indexed_since", since), setSmState("stocks_since", since), setSmState("exchanges_since", since),
    setSmState("cursor", BigInt(start) - 1n), setSmState("edition", EDITION),
  ]);
  return true;
}

/** Empties the rebuild's own tables when it was begun by an earlier edition. The live ones are never named here. False when
 * a turn still running holds it: the next one does it. */
async function beginAgain(db, own, now) {
  if ((await getSmState(own, "cursor")) === null || (await getSmState(own, "edition")) === EDITION) return true;
  if (!(await smLock(own, now + 60_000, now))) return false;
  await db.query(`truncate ${[...TABLES, "sm_state"].map((t) => t.replace("sm_", "smr_")).join(", ")}`);
  return true;
}

/** The index's run for `budgetMs`, begun again from its last page when the node refuses one: some of the first turns ended
 * within half a minute that way (Dec 27, 2026), and the next turn got through. Waiting longer between the tries, for all
 * reads together, was tried the same day and was far slower: a turn wrote 1 page where others wrote 150. */
async function keepOn(run, own, { budgetMs, now, wait }) {
  const until = Date.now() + budgetMs;
  for (let again = 0; ; again++) {
    try {
      const did = await run(own, { budgetMs: again ? until - Date.now() : budgetMs, now: again ? Date.now() : now, ahead: AHEAD });
      return again ? { ...did, again } : did;
    } catch (e) {
      if (!(limited(e) || nodeFailed(e)) || until - Date.now() < AGAIN_NEEDS) throw e;
      await wait(AGAIN_AFTER);
    }
  }
}

const rows = async (db, table) => Number((await db.query(`select count(*) as n from ${table}`))[0].n);

/** Puts the rebuilt tables in the live ones' place. Returns { rebuilt: true }, or { stopped } with the reason when the check
 * fails: then nothing changes, and it isn't tried again until someone has looked. */
export async function takeOver(db, now) {
  for (const table of ["sm_positions", "sm_trades"]) {
    const [live, made] = await Promise.all([rows(db, table), rows(rebuildDb(db), table)]);
    if (made >= live * ENOUGH_ROWS) continue;
    const stopped = `${table}: ${made} rows rebuilt, ${live} live`;
    await db.query(...setSmState("rebuild_stopped", stopped));
    return { stopped };
  }
  const names = [...TABLES, ...TABLES.map((t) => t.replace("sm_", "smr_"))];
  const indexes = await db.query(`select indexname from pg_indexes where schemaname = current_schema() and tablename = any($1::text[])`, [names]);
  const all = indexes.map((r) => r.indexname);
  const move = (kind, list, from, to) => list.filter((n) => n.startsWith(from)).map((n) => [`alter ${kind} ${n} rename to ${n.replace(from, to)}`, []]);
  await db.tx([
    // Rather give up after five seconds, and try again with the next run, than hold up everyone who is asking.
    [`set local lock_timeout = '5s'`, []],
    [`select name from sm_state where name = 'cursor' for update`, []],
    [`create table smo_state as select * from sm_state`, []],
    [`lock table ${names.join(", ")} in access exclusive mode`, []],
    ...move("table", names, "sm_", "smo_"), ...move("index", all, "sm_", "smo_"),
    ...move("table", names, "smr_", "sm_"), ...move("index", all, "smr_", "sm_"),
    [`insert into sm_state (name, value) select name, value from smr_state where name = any($1::text[]) on conflict (name) do update set value = excluded.value`, [STATE_KEYS]],
    setSmState("rebuilt_at", now),
  ]);
  return { rebuilt: true };
}

/**
 * One run of the rebuild: pages for `budgetMs`, and the change of place once it has caught up. Returns what it did, or
 * { skipped } with the reason. `run` is the index's (stood in for by tests), `tools` what backfillRounds reads with.
 */
export async function runRebuild(db, { budgetMs = 265_000, now = Date.now(), run = runSmIndex, tools, wait = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const started = Date.now();
  await ensureSmSchema(db);
  const [rebuilt, edition, stopped, liveTo] = await Promise.all([getSmState(db, "rebuilt_at"), getSmState(db, "edition"), getSmState(db, "rebuild_stopped"), getSmState(db, "indexed_to")]);
  if (rebuilt !== null && edition === EDITION) return { skipped: "Rebuilt already." };
  // Rebuilt, by an earlier edition. The tables kept from that time would stop this one at its last step, hours later.
  if (rebuilt !== null && (await db.query(`select 1 from pg_class where relkind = 'r' and relnamespace = current_schema()::regnamespace and relname like 'smo\\_%'`)).length) return { skipped: "The tables kept from the last rebuild (smo_) are in the way: once they are dropped, it begins again." };
  if (stopped !== null) return { skipped: `Stopped: ${stopped}` };
  if (liveTo === null) return { skipped: "There is no index to rebuild yet." };
  if (now / 1000 - Number(liveTo) > LIVE_BEHIND) return { skipped: "The live index is behind: it goes first." };
  // A new database reads everything from its first block.
  if (rebuilt === null && (await getSmState(db, "exchanges_since")) !== null) return { skipped: "Nothing to rebuild." };

  const own = rebuildDb(db);
  await ensureSmSchema(own);
  if (!(await beginAgain(db, own, now))) return { skipped: "An earlier turn still holds the rebuild." };
  if ((await getSmState(own, "cursor")) === null && !(await begin(db, own, tools))) return { skipped: "There is no index to rebuild yet." };
  const did = await keepOn(run, own, { budgetMs, now, wait });
  if (did.skipped || did.behindSeconds > CLOSE_ENOUGH) return did;
  // Changing places takes up to two minutes of the function's five: a run that used its time leaves it to the next.
  if (Date.now() - started > 150_000) return { ...did, waiting: "Caught up. The next run takes over." };

  // Caught up. The live index waits while the last minutes are read and the tables change places.
  const until = Date.now() + 45_000;
  while (!(await smLock(db, Date.now() + 75_000, Date.now()))) {
    if (Date.now() > until) return { ...did, waiting: "The live index was busy." };
    await wait(2_000);
  }
  try {
    const last = await run(own, { budgetMs: 25_000, now: Date.now(), ahead: AHEAD });
    if (last.skipped || last.behindSeconds > 60) return { ...did, waiting: "It was still behind." };
    return { ...did, ...(await takeOver(db, now)) };
  } finally {
    await smUnlock(db);
  }
}

/** How far the rebuild is, for whoever runs it: blocks done and to do, and what both sets of tables take up. */
export async function rebuildStatus(db) {
  const state = async (of) => Object.fromEntries((await of.query(`select name, value from sm_state`)).map((r) => [r.name, r.value]));
  const live = await state(db);
  const mine = await state(rebuildDb(db)).catch(() => ({})); // not begun
  const sizes = await db.query(
    `select relname as table, pg_total_relation_size(oid)::text as bytes, reltuples::bigint::text as rows from pg_class
     where relkind = 'r' and relnamespace = current_schema()::regnamespace and relname ~ '^sm[ro]?_' order by relname`,
  );
  const n = (v) => (v === undefined ? null : Number(v));
  const [from, at, head] = [n(mine.start_block), n(mine.cursor), n(live.cursor)];
  return {
    rebuilt_at: live.rebuilt_at ? new Date(n(live.rebuilt_at)).toISOString() : null, stopped: live.rebuild_stopped ?? null,
    from_block: from, at_block: at, live_block: head, percent: at === null || !(head > from) ? null : Math.min(100, Math.round(((at - from) / (head - from)) * 1e4) / 100),
    at_time: mine.indexed_to ? new Date(n(mine.indexed_to) * 1000).toISOString() : null, live_time: live.indexed_to ? new Date(n(live.indexed_to) * 1000).toISOString() : null,
    tables: Object.fromEntries(sizes.map((s) => [s.table, { mb: Math.round(Number(s.bytes) / 1e4) / 100, rows: Number(s.rows) }])),
  };
}

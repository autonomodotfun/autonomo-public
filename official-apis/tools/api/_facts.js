// Facts about Robinhood Chain that never change, kept in the Smart Money index's database so that Blockscout is asked for
// them once: who first funded a wallet, and when a token first moved. Holders & Bundles (up to 110 requests a call) and Dev
// Wallet Tracker used to ask again every time, and our requests to Blockscout go out one every 77 ms: that queue was
// nearly the whole wait of a Token Report.
// Files starting with "_" aren't routes.
//
// Only what can't change is stored, and only once it is settled:
//   - a first funder when both of the wallet's lists came back whole and the money came more than a day ago, since
//     transfers made inside contracts can reach the explorer late. "None found" is never stored: money may still come.
//   - a token's first transfer once it is an hour old.
// Balances, holders, whether a funder is a busy service, and everything else is read live on every call.
//
// Robinhood Chain only: Base's Blockscout misses data. The index's database is awake all the time (it runs every minute),
// so reading here costs nothing more. It gets READ_MS to answer; past that, or when it fails, Blockscout is asked as before.
// To forget a fact, delete its row: the next call finds it again.

import { blockscoutRows, CHAINS, inTime, waitUntil } from "./_lib.js";
import { smDb } from "./_smstore.js";

export const READ_MS = 500;
export const FUNDER_AGE_SEC = 86_400;
export const TRANSFER_AGE_SEC = 3_600;

const low = (a) => String(a ?? "").toLowerCase();

let db; // opened at the first question, then kept
const store = () => (db === undefined ? (db = smDb()) : db);
/** For the tests: the database to use, or undefined to open the real one again. */
export const useFactsDb = (other) => (db = other);

/** The rows of a read, or [] when there is no database, it fails or it is late. The answer never waits for it longer. */
async function rows(text, params, ms = READ_MS) {
  const open = store();
  if (!open) return [];
  return (await inTime(open.query(text, params).catch(() => null), ms)) ?? [];
}

/** Writes beside the answer, which doesn't wait for it. A fact that couldn't be stored is found again next time. */
function keep(text, params) {
  const open = store();
  if (!open) return Promise.resolve();
  const done = open.query(text, params).then(() => {}, () => console.error("facts: a write failed"));
  waitUntil(done);
  return done;
}

/** The earliest ETH that reached a wallet, sent directly or from inside a contract. Null when the lists hold none. */
export function firstFunding(wallet, normal, internal, skipFrom = null) {
  return (
    [...normal.filter((t) => t.isError !== "1"), ...internal]
      .filter((t) => low(t.to) === wallet && BigInt(t.value || 0) > 0n && low(t.from) !== skipFrom)
      .sort((a, b) => Number(a.timeStamp) - Number(b.timeStamp))[0] ?? null
  );
}

/** A wallet's first funder from Blockscout: { wallet, funder, wei, at, tx, whole }, `whole` when both lists came back, or
 * null. Throws when Blockscout doesn't answer. The first ETH in is among a wallet's earliest transactions: it can't send before it has gas. */
async function readFunder(wallet, chain) {
  const page = { address: wallet, page: 1, offset: 25 };
  const [normal, internal] = await Promise.all([blockscoutRows("txlist", page, chain), blockscoutRows("txlistinternal", page, chain)]);
  const first = firstFunding(wallet, normal ?? [], internal ?? []);
  if (!first) return null;
  return { wallet, funder: low(first.from), wei: String(first.value), at: Number(first.timeStamp), tx: first.transactionHash ?? first.hash ?? null, whole: normal !== null && internal !== null };
}

const shown = (f) => ({ funder: f.funder, eth: Number(f.wei) / 1e18, time: new Date(f.at * 1000).toISOString(), at: f.at, tx: f.tx });

/** The first funders on file for these wallets: Map(wallet -> { funder, wei, at, tx }). */
async function knownFunders(wallets) {
  if (!wallets.length) return new Map();
  const found = await rows(`select wallet, funder, wei::text as wei, time, tx from sm_funders where wallet = any($1::text[])`, [wallets]);
  return new Map(found.map((r) => [r.wallet, { funder: r.funder, wei: r.wei, at: Number(r.time), tx: r.tx }]));
}

/** What is on file, and Blockscout for the rest, which is then kept. `failed(e)` says what a failed read gives. */
async function funders(wallets, chain, failed) {
  const filed = chain === CHAINS.robinhood;
  const known = filed ? await knownFunders(wallets) : new Map();
  const read = await Promise.all(wallets.filter((w) => !known.has(w)).map((w) => readFunder(w, chain).catch(failed)));
  const found = read.filter(Boolean);
  if (filed) keepFunders(found.filter((f) => f.whole));
  return new Map([...known, ...found.map((f) => [f.wallet, f])].map(([w, f]) => [w, shown(f)]));
}

/** Each wallet's first funder, as Map(wallet -> { funder, eth, time, at, tx }). A wallet nobody funded, or that couldn't
 * be read, isn't in it. */
export const firstFunders = (wallets, chain) => funders(wallets, chain, () => null);

/** One wallet's first funder, or null when nobody funded it. Throws when it couldn't be read. */
export const firstFunder = async (wallet, chain) => (await funders([wallet], chain, (e) => { throw e; })).get(wallet) ?? null;

/** Keeps the settled ones among first funders just read: [{ wallet, funder, wei, at, tx }]. */
export function keepFunders(list, now = Date.now()) {
  const settled = list.filter((f) => f.at > 0 && now / 1000 - f.at > FUNDER_AGE_SEC);
  if (!settled.length) return Promise.resolve();
  const col = (f) => settled.map((r) => r[f] ?? null);
  return keep(
    `insert into sm_funders (wallet, funder, wei, time, tx) select * from unnest($1::text[], $2::text[], $3::numeric[], $4::bigint[], $5::text[]) on conflict (wallet) do nothing`,
    [col("wallet"), col("funder"), col("wei"), col("at"), col("tx")],
  );
}

/**
 * When these tokens first moved, as far as it is on file: Map(token -> { at } in seconds, or { block }). A launchpad
 * token first moves in its launch, which is in sm_exemptions. Only its block is used: the time stored beside it is worked
 * out across a wide range of blocks, and was up to two minutes off on Dec 25, 2026.
 */
export async function knownFirstTransfers(tokens) {
  if (!tokens.length) return new Map();
  const found = await rows(
    `select token, time, null::bigint as block from sm_first_transfers where token = any($1::text[])
     union all
     select token, null::bigint as time, min(block) as block from sm_exemptions where token = any($1::text[]) group by token`,
    [tokens],
  );
  const out = new Map();
  for (const r of found) {
    if (r.block === null) out.set(r.token, { at: Number(r.time) });
    else if (!out.has(r.token)) out.set(r.token, { block: Number(r.block) });
  }
  return out;
}

/** Keeps the settled ones among first transfers just read: [[token, seconds]]. */
export function keepFirstTransfers(list, now = Date.now()) {
  const settled = list.filter(([, at]) => at > 0 && now / 1000 - at > TRANSFER_AGE_SEC);
  if (!settled.length) return Promise.resolve();
  return keep(`insert into sm_first_transfers (token, time) select * from unnest($1::text[], $2::bigint[]) on conflict (token) do nothing`, [settled.map(([t]) => t), settled.map(([, at]) => at)]);
}

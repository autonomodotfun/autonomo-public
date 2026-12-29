// What buying a token and selling it straight back would do, for Token Report and Safe Swap, as two answers that are never mixed:
//
//   the round trip   the buy and the sale, run one after the other from a made-up wallet that is given the money for the run. The buyer's own
//                    money is then in the pool when the sale comes, as it would be, so what is lost is the fees and any token tax.
//   the exit money   what the same tokens would have sold for before the buy, so out of other people's money. The rest of what comes back is
//                    the buyer's own, and whoever sells first takes it.
//
// Until Dec 29, 2026 both APIs read this from two KyberSwap quotes, the sale asked for as if the buy had never happened. That is the second
// answer, and it was given as the first: LEZ "would lose about 99.4%" where the run loses 3.96%, and CrazyFrog had "no route to sell" where
// the run gives back 98%. The quotes are still used, for what they do know: whether other exchanges hold money to sell into, and, when
// nothing could be run, the most a round trip could lose.
//
// The parts are Trade Check's (_tradecheck.js), so the three APIs can't drift apart. On Base, where Trade Check doesn't go, the token's own
// pools are read by _basepools.js. Running KyberSwap's sale after its buy was tried there first and says nothing: its calls carry the amounts
// worked out before the buy (BLU3S, Dec 29, 2026: $34.99 back of $100, what was quoted beforehand). Nothing is signed or sent.

import { amountOf, readToken, units } from "./_depth.js";
import { CHAINS, codeClient, ethUsd, USDG } from "./_lib.js";
import { basePools, baseBuy, baseQuoter, baseSale, lenderOf, paidAmount } from "./_basepools.js";
import { ETH, fetchPairs, UNISWAP } from "./_pools.js";
import { heldTo, marketFor } from "./_sellcheck.js";
import { lentClient, lentRequest, WALLET } from "./_testwallet.js";
import { runCalls, soldBack, tradeOf } from "./_tradecheck.js";
import { KyberError, ROUND_TRIPS, roundTrip, route } from "./swap.js";

/** Under this share of what comes back was other people's money: the rest is the buyer's own. Trade Check's own limit. */
const OWN_MONEY = 0.5;
/** Up to here a loss read from quotes is given as the loss: it can only be a little more than the real one. */
export const QUOTED_UP_TO = 15;
const RUN_MS = 11_000;
const SLIPPAGE_BPS = 500;
const within = (promise, ms, other) => Promise.race([promise, new Promise((resolve) => setTimeout(() => resolve(other), ms).unref?.())]);
const quiet = (what, e) => console.error(`round trip, ${what}:`, e?.shortMessage ?? e?.name ?? "error"); // never the RPC's address
const lossOf = (paid, back) => Math.max(0, (1 - back / paid) * 100);

/** What KyberSwap would give for the tokens right now, in dollars: 0 when it has no route, null when it didn't answer. */
async function quotedBack(chainKey, token, amount) {
  const on = ROUND_TRIPS[chainKey];
  try {
    return Number((await route(token, on.stable, amount, undefined, on.base)).routeSummary.amountOut) / 1e6;
  } catch (e) {
    return e instanceof KyberError ? 0 : null;
  }
}

/** The answer from a buy that was run and what selling it back did: see roundTrips. Pure. */
export function ranAnswer({ usd, paidIn, back, others, poolUsd = null, boughtUsd = null }) {
  const base = { from: "run", paidIn, paidUsd: usd, poolUsd, buyLoss: boughtUsd === null ? null : lossOf(usd, boughtUsd) };
  if (back.status !== "ok") return { ...base, percent: null, backUsd: null, othersUsd: others, othersShare: null, stuck: { sure: !back.open && !back.curveDone, curveDone: Boolean(back.curveDone), reason: back.reason ?? "" } };
  const theirs = others === null ? null : Math.min(others, back.usd);
  return { ...base, percent: lossOf(usd, back.usd), backUsd: back.usd, othersUsd: theirs, othersShare: theirs === null || !(back.usd > 0) ? null : theirs / back.usd, stuck: null, trap: Boolean(back.trap) };
}

/**
 * The answer from two quotes that don't know of each other (swap.js roundTrip). The sale is priced against other people's money only, so the
 * quotes know the exit money, and only the most a round trip can lose (`upTo`). `usd` is null when the trade has no dollar value. Pure.
 */
export function quotedAnswer(q, usd = null) {
  const base = { from: "quotes", paidIn: q.paidIn ?? null, paidUsd: usd, backUsd: null, poolUsd: null, stuck: null };
  if (q.noRoute === "buy") return { ...base, noRoute: "buy", percent: null, othersUsd: null, othersShare: null };
  if (q.noRoute) return { ...base, noRoute: q.noRoute, percent: null, othersUsd: 0, othersShare: 0 };
  const share = 1 - q.percent / 100;
  return { ...base, percent: q.percent < QUOTED_UP_TO ? q.percent : null, upTo: q.percent, othersUsd: usd === null ? null : usd * share, othersShare: share };
}

/** Whether most of what a sale right after the buy brings back is the buyer's own money. Pure. */
export const ownMoneyMostly = (x) => typeof x?.othersShare === "number" && x.othersShare < OWN_MONEY;

const about = (n) => `about $${n < 100 ? n.toFixed(2) : Math.round(n).toLocaleString("en-US")}`;

/** The exit money in words, for `buy` ("this buy", "a $100 buy"). What the pool holds is said when it is small next to the trade. Pure. */
export function ownMoneyText({ paidUsd, othersUsd, othersShare, poolUsd }, buy = "this buy") {
  const small = poolUsd !== null && poolUsd !== undefined && paidUsd !== null && poolUsd < paidUsd * 2;
  const holds = !small ? "" : poolUsd < 0.01 ? "The pool holds no money from anyone else. " : `The pool holds only ${about(poolUsd)} from anyone else. `;
  const none = othersUsd === null ? othersShare < 0.001 : othersUsd < 0.01;
  if (none) return `${holds}Everything you'd get back from ${buy} is your own money, and you get it only if nobody sells before you.`;
  const theirs = othersUsd === null ? "" : `: other people's money would pay only ${about(othersUsd)} for the same tokens`;
  return `${holds}Most of what you'd get back from ${buy} is your own money, and you get it only if nobody sells before you${theirs}.`;
}

/** Why everything bought couldn't be sold right back, for `buy`. Pure. */
export function stuckText({ sure, curveDone, reason }, buy = "this buy") {
  const why = reason ? ` ${reason}` : "";
  if (curveDone) return `The last tokens of the launch curve would go to ${buy}. Selling stops there until its Uniswap pool opens, usually within minutes.`;
  if (!sure) return `Selling ${buy} right back reverts, in a pool that runs code of its own and may take another route.${why}`;
  return `Selling ${buy} right back reverts: you might not be able to get out.${why} A few honest tokens only refuse a sale in the same block as the buy, and this run can't tell them apart.`;
}

export const TRAP_TEXT = "The pool it is bought in refuses to take it back. Another one takes it.";

/** The answer to a buy that went through nowhere: null when that says nothing, and otherwise why. Pure. */
function noBuy(tries, { paidIn, usd }) {
  if (tries.some((w) => w.status === "unread" || w.run?.status === "unread")) return null;
  const failed = tries.find((w) => w.run?.status === "reverts");
  const base = { from: "run", paidIn, paidUsd: usd, percent: null, backUsd: null, othersUsd: null, othersShare: null, stuck: null };
  return failed ? { ...base, buyReverts: failed.run.reason ?? "" } : { ...base, noRoute: "buy" };
}

/** The answer to a buy that did, and to selling it back, with what other exchanges would pay when its own pools hold little. */
async function answered({ chainKey, token, pools, back, received, usd, paidIn, boughtUsd = null }) {
  if (back.status === "unread") return null;
  let others = back.others ?? null;
  if (others !== null && back.status === "ok" && others < back.usd * OWN_MONEY) others = Math.max(others, (await quotedBack(chainKey, token.address, received)) ?? 0);
  return ranAnswer({ usd, paidIn, back, others, poolUsd: Math.max(...pools.map((p) => p.exitLiquidityUsd ?? 0)), boughtUsd });
}

/** Robinhood Chain: Trade Check's own run, in the token's pools and through KyberSwap. */
async function runOnRobinhood(market, { usd, paid: asked, amount: exact, only }) {
  const { token, pools, ethPrice, client, trading } = await market;
  const paid = asked ?? (pools[0].quote === USDG ? USDG : ETH);
  const amount = exact ?? (paid === USDG ? units(usd, 6) : units(usd / ethPrice, 18));
  const worth = (raw) => (paid === USDG ? amountOf(raw, 6) : amountOf(raw, 18) * ethPrice);
  const loan = { token: paid, amount, from: UNISWAP.poolManager };
  const r = await tradeOf({ client: lentClient(client, loan), request: lentRequest(heldTo(client, token.block), loan), token, pools, paid, amount, wallet: WALLET, slippageBps: SLIPPAGE_BPS, only, ...trading });
  const paidIn = paid === USDG ? "USDG" : "ETH";
  if (!r.chosen) return noBuy(r.both, { paidIn, usd: worth(amount) });
  // A curve on its last tokens gives a part of the money back: what the buy cost is what was spent.
  return answered({ chainKey: "robinhood", token, pools, back: r.back, received: r.chosen.run.received, usd: worth(r.chosen.run.spent), paidIn, boughtUsd: r.chosen.usd });
}

/** Base: the token's own pools, each paid in what it trades against, and the one that gives the most tokens. */
async function runOnBase(market, { usd }) {
  const { token, pools, client } = await market;
  const held = heldTo(client, token.block);
  const inUsd = (raw, pool) => amountOf(raw, pool.quoteDecimals) * pool.quoteUsd;
  const tries = await Promise.all(
    pools.map(async (pool) => {
      const amount = paidAmount(pool, usd);
      const request = lentRequest(held, { token: pool.quote, amount, from: lenderOf(pool, amount) });
      const calls = baseBuy(token.address, pool, amount);
      const run = await runCalls({ request, wallet: WALLET, calls, gives: pool.quote, gets: token.address });
      return { pool, request, calls, run: run.status === "ok" && run.received <= 0n ? { status: "reverts", reason: "No tokens arrive." } : run };
    }),
  );
  const [best] = tries.filter((t) => t.run.status === "ok").sort((a, b) => (b.run.received > a.run.received ? 1 : -1));
  if (!best) return noBuy(tries, { paidIn: pools[0].quoteName, usd });
  const { pool, request, calls, run } = best;
  const sell = (into) => soldBack({ request, wallet: WALLET, token, calls, run, paid: pool.quote, pools: into, bought: pool, quoteMany: baseQuoter(token, { client, request: held }), inUsd, saleOf: baseSale });
  // Sold for what was paid, so that no price comes into the loss. A pool paid in something else is only asked when that fails.
  const same = pools.filter((p) => p.quote === pool.quote);
  let back = await sell(same);
  if (back.status === "reverts" && same.length < pools.length) back = await sell(pools);
  return answered({ chainKey: "base", token, pools, back, received: run.received, usd: inUsd(run.spent, pool), paidIn: pool.quoteName });
}

/** A token's pools on Robinhood Chain, read once for every size asked about. The readers are arguments so the tests can stand in for the outside. */
async function readMarket(address, { client = codeClient(CHAINS.robinhood), pairsOf = fetchPairs, ethPriceOf = ethUsd, ...trading }) {
  const [pairs, ethPrice, token] = await Promise.all([pairsOf(address), ethPriceOf().catch(() => null), readToken(address, client)]);
  if (!token || !ethPrice) throw new Error("the token or the ETH price couldn't be read");
  const { refusal, pools } = await marketFor(token, { pairs, ethPrice, client });
  if (refusal) throw new Error(refusal.body.error);
  return { token, pools, ethPrice, client, trading };
}

/** The same on Base. */
async function readBase(address, { client = codeClient(CHAINS.base), pairsOf = (a) => fetchPairs(a, fetch, "base"), ethPriceOf = ethUsd, logsOf }) {
  const [pairs, ethPrice, block] = await Promise.all([pairsOf(address), ethPriceOf().catch(() => null), client.getBlockNumber()]);
  const pools = await basePools(address, { pairs, ethPrice, client, block, logsOf });
  if (!pools.length) throw new Error("none of its pools can be read");
  return { token: { address, block }, pools, client };
}

/**
 * Round trips in one token: a function that takes a size, { usd } or { usd, paid, amount } with `paid` ETH's or USDG's address and `amount` in its
 * smallest units, and answers
 *   { from, percent, paidUsd, backUsd, othersUsd, othersShare, poolUsd, buyLoss, paidIn }
 * `from` is "run" or "quotes". `percent` is what is lost, null when it isn't known, and then `upTo` may say the most it can be. `othersUsd` is
 * what the tokens would have sold for before the buy, `othersShare` that against what comes back, `poolUsd` what the deepest pool held, and
 * `buyLoss` what the buy alone loses at the price from before it: a buy at ten times the price into an empty pool comes back whole. Beside them: `noRoute` ("buy" or "sell"),
 * `buyReverts` (why the buy itself fails), `stuck` (selling back fails: { sure, curveDone, reason }) and `trap` (the pool it was bought in
 * refuses to take it back, and another takes it).
 * Null when nothing could be measured. `quotes: false` leaves the two quotes out, for whoever has them already.
 */
export function roundTrips(chainKey, token, { quotes = true, only = null, runMs = RUN_MS, deps = {} } = {}) {
  const [market, runOn] = chainKey === "base" ? [readBase(token, deps), runOnBase] : [readMarket(token, deps), runOnRobinhood];
  market.catch(() => {}); // told by whoever waits for it
  return async ({ usd, paid = null, amount = null }) => {
    const ran = await within(runOn(market, { usd, paid, amount, only }).catch((e) => (quiet("own pools", e), null)), runMs, null);
    if (!quotes || (ran && !(chainKey === "base" && ran.percent >= QUOTED_UP_TO))) return ran;
    const quoted = roundTrip(chainKey, token, usd).then((q) => quotedAnswer(q, usd));
    if (!ran) return quoted;
    // The pools read on Base aren't all there are. A quoted loss can only be more than the real one, so a small one means there is a cheaper way.
    const cheaper = await quoted.catch(() => null);
    return cheaper?.percent != null ? cheaper : ran;
  };
}

// Token Compare: several Robinhood Chain tokens side by side, at the same block and for the same number of dollars. Served by token-compare.js.
//
// For each token: its price, what buying and selling that amount costs, what a round trip loses, how much money there is to sell
// into, and whether a wallet that buys it can sell it. The quotes are the ones Pool Depth gives (_depth.js), for one size and fewer
// pools, so ten tokens cost far less than ten calls.
//
// The sell test is a run, not a quote: a quote doesn't see a pool that sells and won't buy back. It buys the amount in the pool that quotes
// best and sells half of it in the one that quotes best for that, the two the costs come from, in one simulated block, from a wallet made up for
// this answer and given the money for that block only. A new one each time: a fixed address in public code is one a hostile token could let
// through. A pool that refuses is put aside and the others are tried (tradeOf). A token that fails in all of them is never ranked.
//
// Neither is one whose main pool wasn't read (mainMissed): the figures would be a side pool's. Where that pool is a Uniswap one paid in another normal
// token, the whole way through that token is quoted and run (_middle.js), and the token can be ranked. Whatever couldn't be read is asked for a second
// time when there is time left, and what is still missing then is said in the row.

import { randomBytes } from "node:crypto";
import { decodeFunctionResult, encodeAbiParameters, keccak256, parseAbi, toFunctionSelector, toHex } from "viem";
import { amountOf, ELIGIBILITY, leftOut, quoterFor, rankOf, readToken, units } from "./_depth.js";
import { balanceOf, marketFor, skippedText } from "./_sellcheck.js";
import { CHAINS, codeClient, erc20, ethUsd, USDG } from "./_lib.js";
import { heldUsd, middleFor, middleOf, middleSold, poolsThrough, readMiddle } from "./_middle.js";
import { APPROVALS, buyCalls, saleCalls, takesEth } from "./_orders.js";
import { allPools, dayTotals, ETH, fetchPairs } from "./_pools.js";
import { decodeRevert, GAS_CAP } from "./_preview.js";
import { iso } from "./_smprofile.js";
import { stockTokens } from "./_stocks.js";
import { soldOn, stocksPaid } from "./_stockpaid.js";

export const MAX_TOKENS = 10;
export const DEFAULT_USD = 100;
export const MIN_USD = 1;
export const MAX_USD = 10_000;
const STOCK_POOLS = 4;
const POOLS_EACH = 4; // of each token's Uniswap pools, the largest first; the pool it was launched in is always added
const TOKEN_MS = 17_000; // for one token, all of it, a second try included: the gateway waits 25 s
const AGAIN_MS = 6_000; // a second try needs this much of it
const RUN_MS = 6_000;
const ROUNDS = 3; // pools that refuse and are put aside, before the token is said to refuse
const MORE_MS = 8_000; // no further round is begun after this
const LIST_MS = 3_000;
const KEEPS_WARN_PCT = 0.5;
const OWN_MONEY = 0.5; // under this share of the amount could be got back from the money in the pools now
const MISSED_WARN = 0.5;
const APART_WARN = 0.02;

const round = (n, d = 2) => (n === null || n === undefined || !Number.isFinite(n) ? null : Number(n.toFixed(d)));
const sig = (n, d = 8) => (n === null || n === undefined || !Number.isFinite(n) ? null : Number(n.toPrecision(d)));
const lossPct = (worth, got) => (got === null || got === undefined ? null : round((1 - got / worth) * 100));
const within = (promise, ms, other) => Promise.race([promise, new Promise((resolve) => setTimeout(() => resolve(other), ms).unref?.())]);
const low = (s) => String(s ?? "").toLowerCase();
const quiet = (what, e) => console.error(`token compare, ${what}:`, e?.shortMessage ?? e?.name ?? "error"); // never the RPC's address

// ---------------------------------------------------------------- the sell test

/** Where a token keeps its balances, for the tokens a pool is paid in: USDG's second slot, and the place OpenZeppelin's upgradeable
 * ERC-20 uses for every Stock Token (both read on chain, Dec 25, 2026). Should one move, the wallet shows no money and the test says it doesn't know. */
const OZ_BALANCES = "0x52c63247e1f47db19d5ce0460030c497f067ca4cebf71ba98eeadabe20bace00";
export const balanceSlot = (currency, wallet) =>
  keccak256(encodeAbiParameters([{ type: "address" }, { type: "bytes32" }], [wallet, currency === USDG ? toHex(1n, { size: 32 }) : OZ_BALANCES]));

const CURVE_DONE = toFunctionSelector("CurveGraduated()");
const balanceAbi = parseAbi(["function balanceOf(address) view returns (uint256)"]);
const newWallet = () => `0x${randomBytes(20).toString("hex")}`;

/**
 * Buys `amount` in one pool and sells half of what the pool said it gives in another, or in the same, in one simulated block, from a wallet
 * that exists nowhere else: { status, keeps_pct?, brought?, reason?, down? }. "ok"; "refused", the buy goes through and not the sale;
 * "buy_refused"; or "unknown", with `down` when the simulator is why. `brought` is what the sale paid, over half of what that pool quotes for
 * all of it (`quoted`): a quote doesn't see what a token keeps when it is sold.
 *
 * `way` is for pools paid in another normal token (_middle.js): { address, symbol, buy, sell }. The wallet is then given USDG or ETH, never that token,
 * and buys it first: `buy`, { pool, amountIn, out }, when `pool` is paid in it. When `into` is, what the sale brought is sold on, in a second run of the
 * whole, by `sell(amount)`, which gives { pool, out } or null. A middle token that keeps a part, or can't be sold on, refuses for the pool that needs it.
 */
export async function sellTest({ client, token, pool, into = pool, amount, out, quoted = null, wallet = newWallet(), way = null }) {
  const first = way?.buy ?? null;
  const given = first ? { pool: first.pool, amount: first.amountIn } : { pool, amount };
  const inEth = takesEth(given.pool);
  const money = inEth ? ETH : given.pool.quote;
  const funds = { balance: toHex(10n ** 18n + (inEth ? given.amount : 0n)), ...(inEth ? {} : { stateDiff: { [balanceSlot(money, wallet)]: toHex(given.amount, { size: 32 }) } }) };
  // The balance is set on the wallet itself for ETH, and in the token's own storage for the rest.
  const stateOverrides = inEth ? { [wallet]: { balance: funds.balance } } : { [wallet]: { balance: funds.balance }, [money]: { stateDiff: funds.stateDiff } };
  const read = (what) => ({ ...balanceOf(what, wallet), value: 0n });
  const lead = first ? [...buyCalls(way.address, first.pool, first.amountIn, wallet, { inEth }), read(way.address)] : [];
  let takes = 0; // which of APPROVALS the middle token takes
  const spend = (raw) => buyCalls(token.address, pool, raw, wallet, { inEth: inEth && !first, approval: APPROVALS[takes] });
  let buy = spend(amount);
  let refusal = null;
  try {
    const header = await client.request({ method: "eth_getBlockByNumber", params: [toHex(token.block), false] });
    const blockOverrides = { gasLimit: toHex(GAS_CAP), time: toHex(BigInt(header.timestamp) + 1n), ...(header.baseFeePerGas ? { baseFeePerGas: header.baseFeePerGas } : {}) };
    const run = async (calls) => {
      const [block] = await client.request({
        method: "eth_simulateV1",
        params: [{ blockStateCalls: [{ blockOverrides, stateOverrides, calls: calls.map((c) => ({ from: wallet, to: c.to, data: c.data, value: toHex(c.value ?? 0n) })) }], validation: false }, toHex(token.block)],
      }, { retryCount: 1 });
      const ran = block.calls;
      return { ran, failed: ran.findIndex((c) => c.status !== "0x1"), had: (i) => (ran[i]?.status === "0x1" ? decodeFunctionResult({ abi: balanceAbi, functionName: "balanceOf", data: ran[i].returnData }) : null) };
    };
    for (const approval of APPROVALS) {
      const sale = saleCalls(token.address, into, out / 2n, wallet, approval);
      const all = () => [read(money), ...lead, ...buy, read(token.address), read(into.quote), ...sale, read(into.quote)];
      let calls = all();
      let { ran, failed, had } = await run(calls);
      if (had(0) === null || had(0) < given.amount) return { status: "unknown", down: true, reason: "The test wallet couldn't be given the money to buy with." };
      if (first) {
        const came = had(lead.length);
        if (came === null || (failed >= 0 && failed < lead.length)) return { status: "buy_refused", reason: `${way.symbol}, which this pool is paid in, can't be bought for this much.` };
        if (came * 1_000n < first.out * 995n) return { status: "buy_refused", reason: `${way.symbol}, which this pool is paid in, keeps a part of each trade.` };
        // A quote and a run can differ by a hair: then what came is what is spent. And its approval may be one of the other kinds.
        const paying = came < amount ? came : amount;
        const refusesApproval = () => failed > lead.length && failed < lead.length + buy.length;
        for (let again = paying !== amount; again || (refusesApproval() && takes < APPROVALS.length - 1); again = false) {
          if (refusesApproval()) takes += 1;
          buy = spend(paying);
          calls = all();
          ({ ran, failed, had } = await run(calls));
        }
      }
      const why = failed < 0 ? null : decodeRevert(ran[failed].error?.data).reason;
      const bought = 1 + lead.length + buy.length;
      if (failed >= 0 && failed < bought) return { status: "buy_refused", reason: why };
      const got = had(bought);
      if (got === null) return { status: "unknown", reason: "What the test wallet bought couldn't be read." };
      if (got === 0n) return { status: "buy_refused", reason: "The buy goes through and brings no tokens." };
      const keeps_pct = round(Math.max(0, (1 - Number(got) / Number(out)) * 100));
      if (failed < 0) {
        const [before, after] = [had(bought + 1), had(calls.length - 1)];
        const brought = before === null || after === null || !quoted ? null : Number(after - before) / (Number(quoted) / 2);
        if (into.quote !== way?.address) return { status: "ok", keeps_pct, brought };
        // Paid in the middle token: the test isn't over until that is sold too.
        if (before === null || after === null) return { status: "unknown", reason: "What the sale brought couldn't be read." };
        const on = after > before ? await way.sell(after - before) : null;
        if (!on) return { status: "refused", keeps_pct, reason: `The sale pays in ${way.symbol}, and nobody takes that.` };
        let end = null;
        for (const kind of first ? [APPROVALS[takes]] : APPROVALS) {
          end = await run([...calls, read(on.pool.quote), ...saleCalls(way.address, on.pool, after - before, wallet, kind), read(on.pool.quote)]);
          if (!(end.failed > calls.length && end.failed < end.ran.length - 2)) break; // its approval was refused: the other ways are tried
        }
        if (end.failed >= 0) return end.failed > calls.length ? { status: "refused", keeps_pct, reason: `The sale pays in ${way.symbol}, which can't be sold on. ${decodeRevert(end.ran[end.failed].error?.data).reason}` } : { status: "unknown", keeps_pct, reason: "The sale didn't go through a second time." };
        const [had0, has] = [end.had(calls.length), end.had(end.ran.length - 1)];
        if (had0 === null || has === null) return { status: "unknown", keeps_pct, reason: "What the sale brought in the end couldn't be read." };
        return { status: "ok", keeps_pct, brought: Math.min(1, brought ?? 1) * Math.min(1, Number(has - had0) / Number(on.out)) };
      }
      if (String(ran[failed].error?.data ?? "").startsWith(CURVE_DONE)) return { status: "unknown", keeps_pct, reason: "This buy takes the last tokens of the launch curve, where selling stops until the Uniswap pool opens." };
      if (got < out / 2n) return { status: "refused", keeps_pct, reason: "The token keeps over half of what is bought." };
      const result = { status: "refused", keeps_pct, reason: why };
      if (failed === calls.length - 2) return result;
      refusal ??= result; // an approval was refused: the other ways to approve are tried
    }
    return refusal;
  } catch (e) {
    quiet("sell test", e);
    return { status: "unknown", down: true, reason: "The simulator didn't answer." };
  }
}

// ---------------------------------------------------------------- one token

/** The Stock Token `usd` dollars of USDG or ETH buy, in its best pool: smallest units, or null when nobody sells that much. */
export async function stockFor(stock, usd, { block, client, quoterOf = quoterFor }) {
  const asks = stock.pools.slice(0, STOCK_POOLS).map((pool) => ({ pool, side: "buy", amountIn: units(usd / pool.quoteUsd, pool.quoteDecimals) }));
  const outs = asks.length ? await quoterOf({ address: stock.address, decimals: stock.decimals, block }, client)(asks) : [];
  return outs.reduce((best, x) => (x !== null && (best === null || x > best) ? x : best), null);
}

/**
 * What a buy and a sale of `usd` cost across a token's pools, and what the buy would bring back from the money that is there now:
 * { buy, sell, back, paid }, the first three { pool, amountIn, out, usd } or null: the best pool for the buy, the best for selling what it gives, and
 * a sale of `usd` in that same one, since it is the one the sell test sells in. `paid` holds what each pool that takes either sale pays for
 * what the buy gives, null when only the other one. The same quotes as Pool Depth's, for one size. `through`
 * holds, for each Stock Token a pool is paid in, how much of it the dollars buy (`amount`, null when none) and the share of a dollar
 * left once it is sold on (`keeps`): dollars are what goes in and comes out, whatever a pool takes. Its `usd` for a sale is the pool's own.
 */
export async function quoteAll({ token, pools, usd, quoteMany, through = new Map() }) {
  const price = pools[0].priceUsd;
  const inUsd = (raw, pool) => amountOf(raw, pool.quoteDecimals) * pool.quoteUsd;
  const spend = (pool) => (through.has(pool.quote) ? through.get(pool.quote).amount : units(usd / pool.quoteUsd, pool.quoteDecimals));
  const asks = pools.flatMap((pool) => [...(spend(pool) === null ? [] : [{ pool, side: "buy", amountIn: spend(pool) }]), { pool, side: "sell", amountIn: units(usd / price, token.decimals) }]);
  const outs = await quoteMany(asks);
  const worth = (a, out) => (out === null ? null : a.side === "buy" ? amountOf(out, token.decimals) * price : inUsd(out, a.pool));
  const left = (a) => a.usd * (a.side === "sell" ? (through.get(a.pool.quote)?.keeps ?? 1) : 1);
  const best = (list, results) => list.map((a, i) => ({ ...a, out: results[i], usd: worth(a, results[i]) })).filter((a) => a.usd !== null).sort((a, b) => left(b) - left(a))[0] ?? null;
  const buy = best(asks.filter((a) => a.side === "buy"), outs.filter((_, i) => asks[i].side === "buy"));
  const backs = buy ? pools.map((pool) => ({ pool, side: "sell", amountIn: buy.out })) : [];
  const returns = await quoteMany(backs);
  const back = buy ? best(backs, returns) : null;
  const sales = asks.map((a, i) => ({ ...a, out: outs[i] })).filter((a) => a.side === "sell" && (!back || a.pool === back.pool));
  const paid = new Map(asks.flatMap((a, i) => (a.side === "sell" && outs[i] !== null ? [[a.pool, null]] : [])));
  backs.forEach((a, i) => returns[i] !== null && paid.set(a.pool, returns[i]));
  return { buy, sell: best(sales, sales.map((a) => a.out)), back, paid };
}

/**
 * The quotes and the sell test in the two pools they come from. A pool that refuses is put aside and the others are tried: anyone can open a pool
 * for a token that quotes well and refuses, and an honest small one can sit beside a trap. { pools, buy, sell, back, paid, test, refused }: `pools`
 * without those put aside, `refused` those and why. When none of the others is a way out, what the first round found: a trap with a second pool
 * holding cents is still a trap (seen on Dec 25, 2026).
 */
export async function tradeOf({ pools, usd, quotes, run, now = Date.now, began = now() }) {
  let first = null;
  let left = pools;
  const refused = [];
  for (let round = 0; round < ROUNDS && left.length && (round === 0 || now() - began < MORE_MS); round += 1) {
    const one = async () => {
      const q = await quotes(left);
      const fair = !!q.back && q.back.usd >= usd * OWN_MONEY;
      // No pool would give half of it back: the sale is tried where the buy was, which tells a pool that refuses from one with no money.
      const into = fair ? q.back.pool : q.buy?.pool;
      return { pools: left, ...q, into, fair, test: q.buy ? await run({ ...q, into }) : { status: "buy_refused", reason: "No pool read here can fill it." } };
    };
    const r = round === 0 ? await one() : await within(one().catch(() => null), RUN_MS, null);
    if (r?.test.status === "ok" && (round === 0 || r.fair)) return { ...r, refused };
    first ??= r;
    const bad = r?.test.status === "refused" ? r.into : r?.test.status === "buy_refused" ? r.buy?.pool : null;
    if (!bad) break;
    refused.push({ pool: bad, reason: r.test.reason });
    left = left.filter((x) => x !== bad);
  }
  return { ...first, refused: [] };
}

/**
 * The token's main pool, when it isn't among those read: { id, symbol, dex }, or null. Over half of the day's trading is then in pools that
 * weren't read, and one of them holds more to sell into than all of those read together. Trading alone isn't enough: on Dec 27, 2026 94% of PONS's was
 * in other DEXs' pools, and those read held $890,000. Neither is the size a pool is listed with, which counts the token itself. What an unread pool
 * holds is valued at DexScreener's own prices and only to tell which is larger: no figure in the answer comes from it. The pool a token was launched
 * in counts as larger when it couldn't be read and nobody lists it. Pure.
 */
export function mainMissed({ pairs, address, pools, missed, skipped = [], launchPair = null }) {
  const ids = new Set(pools.map((p) => p.id));
  const own = (pairs ?? []).filter((p) => low(p.baseToken?.address) === address);
  if (launchPair && skipped.some((s) => s.quote === launchPair) && !own.some((p) => low(p.quoteToken?.address) === launchPair)) return { id: null, symbol: null, dex: null };
  if (!(missed?.share > MISSED_WARN)) return null;
  const [top] = own.filter((p) => !ids.has(low(p.pairAddress))).sort((a, b) => heldUsd(b) - heldUsd(a));
  const read = pools.reduce((s, p) => s + (p.exitLiquidityUsd ?? 0), 0);
  return top && heldUsd(top) > read ? { id: low(top.pairAddress), symbol: top.quoteToken?.symbol ?? null, dex: top.dexId ?? null } : null;
}

/** What stands out in one token, for an agent that reads the row and nothing else. `lost` is its main pool when that wasn't read (mainMissed), and
 * `filled` whether any pool read here takes the buy. Pure. */
export function flagsOf({ usd, test, kept, backUsd, disagree, missed, symbol, refused = [], main = null, paid, lost = null, skipped = [], unlisted = false, filled = true, middle = null }) {
  const out = [];
  const add = (code, text) => out.push({ code, text });
  const sayLost = () => add("main_pool_unread", `Its main pool wasn't read here${lost.id ? ` (${[lost.id, lost.symbol && `paid in ${lost.symbol}`, lost.dex && `on ${lost.dex}`].filter(Boolean).join(", ")})` : ""}${missed?.share > MISSED_WARN ? `, and ${Math.round(missed.share * 100)}% of its trading today is in pools that weren't` : ""}. The figures here are from its smaller pools, so it isn't ranked: a trade can cost far less in the main one. Trade Check also asks KyberSwap, which may go through it.`);
  // No pool read here is large enough for the buy: that says nothing about the token when its main pool is another one.
  if (lost && !filled) sayLost();
  if (test.status === "refused") add("cant_sell", `A wallet that buys ${symbol} can't sell it back here. ${test.reason}`);
  if (test.status === "buy_refused") add("cant_buy", `It can't be bought here for this much. ${test.reason}`);
  if (test.status === "unknown") add("sell_untested", `Whether it can be sold wasn't shown. ${test.reason}`);
  const parts = [["bought", kept.buy], ["sold", kept.sell]].filter(([, share]) => share < 1).map(([when, share]) => `about ${round((1 - share) * 100, 1)}% when it is ${when}`);
  if (parts.length) add("token_tax", `The token keeps a part of each trade: ${parts.join(", and ")}. The costs here count it.`);
  for (const { pool, reason } of refused) {
    if (pool === main) add("main_pool_refuses", `Its largest pool refuses the trade: ${reason} The figures here are from its other pools.`);
    else add("pool_left_out", `One of its pools quotes a price and refuses the trade, so it was left out: ${pool.id}.`);
  }
  // Another pool gives the money back, and the largest one doesn't even quote a sale.
  if (main && !paid.has(main) && !refused.some((r) => r.pool === main) && (backUsd ?? 0) >= usd * OWN_MONEY) add("main_pool_refuses", "Its largest pool takes no sale of this size: only its other pools do.");
  // Under half back, and not for lack of money in the pools: the token's own tax.
  if (lost && filled) sayLost();
  if (backUsd !== null && backUsd < usd * OWN_MONEY && backUsd >= usd * OWN_MONEY * kept.buy * kept.sell) add("heavy_tax", "The token's own tax is why over half of the money is lost in a buy and a sale.");
  else if ((backUsd ?? 0) < usd * OWN_MONEY) add("no_exit_money", `There is little or no money to sell into for this size: what $${usd} buys would bring back ${backUsd ? `about $${round(backUsd)}` : "nothing"} from what ${lost ? "the pools read here hold now." : "the pools hold now. That is usual in the first minutes of a launch, and a bad sign later."}`);
  if (middle) add("paid_in_token", `Its main pool is paid in ${middle}, another token and not USDG or ETH. The costs here are for the whole way, from USDG or ETH to ${middle} to ${symbol} and back, so buying and selling it take two trades each, and it depends on ${middle}'s pools too.`);
  if (skipped.length) add("stock_pool_skipped", skippedText(skipped));
  if (unlisted) add("pools_not_listed", "DexScreener didn't answer, so only the pool it was launched in was read.");
  if (missed?.share > MISSED_WARN && !lost) add("other_pools", `${Math.round(missed.share * 100)}% of its trading today is in pools that weren't read here${missed.dexes.length ? ` (${missed.dexes.join(", ")})` : ""}, so it may cost less elsewhere.`);
  if (disagree) add("pools_disagree", "Its largest pools show prices more than 2% apart, so its price is uncertain.");
  return out;
}

/**
 * The shares of a buy and of a sale that reach the wallet, once the token has kept its own part: { buy, sell }, 1 when it keeps nothing. A sale's is
 * what selling half brought, over half of what the pool quotes for all of it before the buy. Without a tax that is never under 1: a smaller sale
 * gets a better price. Pure.
 */
export function keptBy(test) {
  const buy = 1 - (test.keeps_pct ?? 0) / 100;
  const sell = Math.min(1, test.brought ?? 1);
  const real = (share) => (1 - share > KEEPS_WARN_PCT / 100 + 1e-9 ? share : 1); // under that, rounding
  return { buy: real(buy), sell: real(sell) };
}

/** Dollars from a sale once everything is sold: what the pool pays, or what its Stock Token brings after that (sellOn). Pure. */
export const inTheEnd = (sale, then) => (!sale ? null : then === undefined ? sale.usd : then);

/** Whether another pool with money in it shows a price more than 2% away from the first one's. Pure. */
export const apart = (pools) => pools.slice(1).some((x) => x.active && (x.exitLiquidityUsd ?? 0) >= 1_000 && Math.abs(x.priceUsd / pools[0].priceUsd - 1) > APART_WARN);

/**
 * The market with the pools paid in another normal token added, or as it was: when its main pool wasn't read, or none could be. `middles` reads a middle
 * token, once for the whole answer. Nothing is added without Robinhood's list, since that token could then be a Stock Token without a price, nor to a
 * Stock Token's own market. `halfway` says that a second try could find it.
 */
async function withMiddle(token, market, { pairs, ethPrice, client, list, middles, block }) {
  const none = market.refusal?.status === 404;
  if (market.refusal && !none) return market;
  const launchPair = low(token.launch?.pairToken) || null;
  const lost = none ? null : mainMissed({ pairs, address: token.address, pools: market.pools, missed: leftOut(market.listed, market.pools), skipped: market.skipped, launchPair });
  if ((!none && !lost) || !list || list.byAddress.has(token.address)) return market;
  const address = middleOf({ pairs, address: token.address, lost, launchPair, not: list.byAddress });
  if (!address) return market;
  try {
    const middle = await middles(address);
    if (!middle.middle) return middle.failed ? { ...market, halfway: true } : market;
    const { pools = [], stocks = new Map(), skipped = [] } = market;
    const more = await poolsThrough(token, middle, { pairs, ethPrice, client, stocks });
    if (!more.length) return { ...market, halfway: true };
    const known = new Set(more.map((p) => p.id));
    const all = [...more, ...pools.filter((p) => !known.has(p.id))].sort((a, b) => Number(b.active) - Number(a.active) || rankOf(b) - rankOf(a));
    const paid = new Map([...stocks, [address, middle]]);
    return { pools: all, listed: allPools(pairs, token.address, ethPrice, paid), stocks: paid, skipped, middle };
  } catch (e) {
    quiet("the token in the middle", e);
    return { ...market, halfway: true };
  }
}

async function rowFor(address, { usd, block, ethPrice, client, pairsOf, paidOf, middles, stockDeps, wallet }) {
  const began = Date.now();
  const [pairs, token, supply] = await Promise.all([
    pairsOf(address), readToken(address, client, block),
    client.readContract({ address, abi: erc20, functionName: "totalSupply", blockNumber: block }).then(BigInt, () => null),
  ]);
  if (!token) return { token: address, status: "not_found", message: "No token found at this address on Robinhood Chain." };
  const who = { token: address, symbol: token.symbol, name: token.name };
  const [direct, list] = await Promise.all([marketFor(token, { pairs, ethPrice, client, stockDeps, most: POOLS_EACH, paidOf, partial: true }), listOf(stockDeps)]);
  const market = await withMiddle(token, direct, { pairs, ethPrice, client, list, middles, block });
  if (market.refusal) return tellHalfway({ ...who, status: market.refusal.status === 404 ? "no_pool" : "unread", message: market.refusal.body.message }, market);
  const { listed, stocks, skipped, middle = null } = market;
  const at = { block, client };
  // A pool paid in a Stock Token, or in a token in the middle, takes a purchase first and a sale last: both are counted.
  const lead = middle ? await middleFor(middle, usd, at) : null;
  const through = new Map(await Promise.all([...new Set(market.pools.map((p) => p.quote))].filter((q) => stocks.has(q)).map(async (q) => {
    const [amount, [on]] = await Promise.all([q === middle?.address ? lead?.out ?? null : stockFor(stocks.get(q), usd, at), soldOn(stocks.get(q), [usd], at)]);
    return [q, { amount, keeps: on?.available ? 1 - on.cost_pct / 100 : 0 }];
  })));
  const { pools, buy, sell, back, paid, test, refused } = await tradeOf({
    pools: market.pools, usd, began,
    quotes: (list) => quoteAll({ token, pools: list, usd, through, quoteMany: quoterFor(token, client) }),
    run: (q) => within(sellTest({
      client, token, pool: q.buy.pool, into: q.into, amount: q.buy.amountIn, out: q.buy.out, quoted: q.paid.get(q.into) ?? null, ...(wallet ? { wallet } : {}),
      ...(middle ? { way: { address: middle.address, symbol: middle.symbol ?? "a token", buy: q.buy.pool.quote === middle.address ? lead : null, sell: async (raw) => (await middleSold(middle, [raw], at))[0] } } : {}),
    }), RUN_MS, { status: "unknown", down: true, reason: "The simulator took too long." }),
  });
  const price = pools[0].priceUsd;
  const [then, thenBack] = await Promise.all([sellOn(sell, stocks, at), sellOn(back, stocks, at)]);
  const paidIn = buy && stocks.get(buy.pool.quote);
  const share = list?.byAddress.get(address) ?? null;
  const kept = keptBy(test);
  const less = (dollars, part) => (dollars === null ? null : dollars * part);
  const buyUsd = buy ? buy.usd * kept.buy : null;
  const sellUsd = less(inTheEnd(sell, then), kept.sell);
  // Sold, the tokens that arrived: the buy's part is gone before the sale's.
  const backUsd = less(inTheEnd(back, thenBack), kept.buy * kept.sell);
  const day = dayTotals(pairs, address);
  const largest = (pairs ?? []).filter((p) => low(p.baseToken?.address) === address).sort((a, b) => (b.liquidity?.usd ?? 0) - (a.liquidity?.usd ?? 0))[0];
  const missed = leftOut(listed, market.pools);
  // The money of a pool that takes no sale of this size isn't there for a seller.
  const exits = pools.filter((p) => p.active && paid.has(p)).map((p) => p.exitLiquidityUsd);
  const row = {
    ...who, status: "ok",
    price_usd: sig(price),
    // What is on chain of a share says nothing about the company's size. Without the list, only a launchpad's token is known not to be one.
    ...(share ? { stock_token: share.symbol } : {}),
    market_cap_usd: supply === null || share || (!list && !token.launch) ? null : round(amountOf(supply, token.decimals) * price, 0),
    buy: buy ? { cost_pct: lossPct(usd, buyUsd), tokens: sig(amountOf(buy.out, token.decimals) * kept.buy, 10), pool: buy.pool.id, on: buy.pool.version === "curve" ? "launch curve" : `Uniswap ${buy.pool.version}` } : null,
    sell: sell ? { cost_pct: lossPct(usd, sellUsd), receives_usd: round(sellUsd), pool: sell.pool.id } : null,
    round_trip_loss_pct: buy ? lossPct(usd, backUsd ?? 0) : null,
    sell_test: test.status,
    money_to_sell_into_usd: exits.length && exits.every((x) => x === null || x === undefined) ? null : round(exits.reduce((s, x) => s + (x ?? 0), 0), 0),
    ...(paidIn ? { traded_against: paidIn.symbol } : {}),
    flags: flagsOf({
      usd, test, kept, backUsd, symbol: token.symbol ?? "it", missed, skipped, unlisted: pairs === null, filled: !!buy,
      disagree: apart(pools), refused, main: market.pools[0], paid, middle: middle && market.pools[0].quote === middle.address ? middle.symbol ?? "a token" : null,
      lost: mainMissed({ pairs, address, pools: market.pools, missed, skipped, launchPair: low(token.launch?.pairToken) || null }),
    }),
    reported_24h: { volume_usd: round(day.volumeUsd, 0), buys: day.buys, sells: day.sells, price_change_pct: round(Number(largest?.priceChange?.h24 ?? NaN)) },
  };
  if (test.down) untested.add(row);
  if (paidIn && !paidIn.middle) againstStock.add(row);
  return tellHalfway(row, market);
}

const againstStock = new WeakSet(); // the rows whose buy goes through a Stock Token
const untested = new WeakSet(); // the rows whose sell test the simulator didn't run
const halfway = new WeakSet(); // the rows whose main pool is paid in a token that couldn't be read
const tellHalfway = (row, market) => (market.halfway && halfway.add(row), row);

/** How much of a row is missing because something didn't answer: 3 all of it, 2 the sell test, 1 some of its pools, 0 nothing. */
const missingIn = (row) => (row.status === "unread" ? 3 : untested.has(row) ? 2 : halfway.has(row) || (row.flags ?? []).some((f) => f.code === "stock_pool_skipped" || f.code === "pools_not_listed") ? 1 : 0);

const listOf = ({ list = stockTokens }) => within(list().catch(() => null), LIST_MS, null);

/** What a sale paid in a Stock Token is worth once that is sold for USDG or ETH: dollars, null when nobody takes it, and undefined when
 * the sale pays in USDG or ETH already. */
async function sellOn(sale, stocks, { block, client }) {
  const stock = sale && stocks.get(sale.pool.quote);
  if (!stock) return undefined;
  const [row] = await soldOn(stock, [sale.usd], { block, client }).catch(() => [null]);
  return row?.available ? sale.usd * (1 - row.cost_pct / 100) : null;
}

// ---------------------------------------------------------------- all of them

/** Which of the rows can be put in an order, and the two orders: by what a round trip loses, and by the money there is to sell into. Pure. */
export function orderOf(rows) {
  const why = (r) => {
    if (r.status !== "ok") return r.status;
    const bad = r.flags.find((f) => ["cant_sell", "cant_buy", "sell_untested", "main_pool_refuses", "main_pool_unread", "heavy_tax", "no_exit_money"].includes(f.code));
    return bad?.code ?? (r.round_trip_loss_pct === null ? "no_quote" : null);
  };
  const fine = rows.filter((r) => why(r) === null);
  const by = (pick) => [...fine].filter((r) => pick(r) !== null).sort((a, b) => pick(a) - pick(b)).map((r) => ({ token: r.token, symbol: r.symbol }));
  return {
    cheapest_round_trip: by((r) => r.round_trip_loss_pct),
    most_money_to_sell_into: by((r) => (r.money_to_sell_into_usd === null ? null : -r.money_to_sell_into_usd)),
    not_ranked: rows.filter((r) => why(r) !== null).map((r) => ({ token: r.token, symbol: r.symbol ?? null, why: why(r) })),
  };
}

/** Asks once for each key and shares the answer, for as long as it is a `good` one: after one that isn't, or a failure, the next to ask asks again. */
function onceEach(ask, good) {
  const asked = new Map();
  return (key, ...rest) => {
    if (!asked.has(key)) {
      const answer = Promise.resolve(ask(key, ...rest));
      const drop = () => asked.get(key) === answer && asked.delete(key);
      asked.set(key, answer);
      answer.then((r) => good(r) || drop(), drop);
    }
    return asked.get(key);
  };
}

/** Each Stock Token priced once for the whole answer, however many tokens are traded against it. Same shape as stocksPaid's. A price that
 * couldn't be had isn't kept: a token tried a second time asks for it again. */
export function sharedPrices(paidOf = stocksPaid) {
  const priced = onceEach((a, options) => paidOf([a], { ...options, of: null }), (r) => !r.unread.size && ![...r.stocks.values()].some((s) => s.listless));
  return async (addresses, options) => {
    const out = { stocks: new Map(), unread: new Set() };
    if (!addresses.length) return out;
    const known = await (options.list ?? stockTokens)().catch(() => null);
    if (known?.byAddress.has(options.of)) return out; // a Stock Token's own pools against others aren't followed
    const each = [...new Set(addresses)].map((a) => (a === options.of ? null : priced(a, options)));
    for (const r of await Promise.all(each)) {
      if (!r) continue;
      for (const [a, s] of r.stocks) out.stocks.set(a, s);
      for (const a of r.unread) out.unread.add(a);
    }
    return out;
  };
}

/** Compares tokens: { status, body }. The readers are arguments so the tests can stand in for the outside. */
export async function compareTokens(tokens, usd = DEFAULT_USD, deps = {}) {
  const { client = codeClient(CHAINS.robinhood), pairsOf = fetchPairs, ethPriceOf = ethUsd, stockDeps = {}, wallet = null } = deps;
  const [block, ethPrice] = await Promise.all([client.getBlockNumber(), ethPriceOf().catch(() => null)]);
  if (!ethPrice) return { status: 503, body: { error: "source_unavailable", message: "Couldn't read the ETH price right now. Try again in a moment." } };
  const once = onceEach(pairsOf, (r) => r !== null);
  const paidOf = sharedPrices();
  const middles = onceEach((address) => readMiddle(address, { block, ethPrice, client, pairsOf: once }), (m) => !m.failed);
  const unread = (token, message) => ({ token, status: "unread", message });
  const began = Date.now();
  const row = (token) => {
    const left = TOKEN_MS - (Date.now() - began);
    return within(rowFor(token, { usd, block, ethPrice, client, pairsOf: once, paidOf, middles, stockDeps: { ...stockDeps, pairsOf: once }, wallet }).catch((e) => (quiet("one token", e), unread(token, "This token couldn't be read right now."))), left, unread(token, "This token took too long to read."));
  };
  // The block's time is asked for now, not once the work is done.
  const [{ timestamp }, ...first] = await Promise.all([client.getBlock({ blockNumber: block }), ...tokens.map(row)]);
  // Those with something missing, once more: ten tokens at a time are what a node refuses, one or two it doesn't.
  const enough = TOKEN_MS - (Date.now() - began) >= AGAIN_MS;
  const rows = await Promise.all(first.map(async (r) => {
    if (!enough || !missingIn(r)) return r;
    const second = await row(r.token);
    return missingIn(second) < missingIn(r) ? second : r;
  }));
  const ok = rows.filter((r) => r.status === "ok");
  const missed = rows.filter((r) => r.status === "unread");
  // An answer with most of it missing isn't one to pay for.
  if (missed.length && missed.length >= ok.length) return { status: 503, body: { error: "source_unavailable", message: `${missed.length} of the ${tokens.length} tokens couldn't be read right now. Try again in a moment.` } };
  if (!ok.length) return { status: 404, body: { error: "nothing_to_compare", message: "None of these is a token with a pool that can be quoted on Robinhood Chain.", tokens: rows } };
  // Whether they can be sold is the question: those the simulator didn't answer for count as missing too, and most of it missing isn't
  // an answer to pay for. A node that limits its rate refuses many at once (9 of 10 on the public one, Dec 25, 2026).
  const silent = ok.filter((r) => untested.has(r)).length;
  if (silent && missed.length + silent >= ok.length - silent) return { status: 503, body: { error: "source_unavailable", message: `${missed.length + silent} of the ${tokens.length} tokens couldn't be read or sell-tested right now: the simulator that tests the sales didn't answer. Try again in a moment.` } };
  return {
    status: 200,
    body: {
      chain: "robinhood", block: Number(block), as_of: iso(Number(timestamp)), usd, tokens: rows, order: orderOf(rows),
      next: { api: "trade-check", path: `/trade/buy/<token>?wallet=<address>&usd=${usd}`, what: "Checks the one you pick, runs the trade from your own wallet and prepares its transactions." },
      note:
        `Every token at the same block, each quoted alone in its best pool for $${usd}, fees included. Where a pool is paid in a Stock Token or another token (traded_against), buying that first and selling it last are counted too. cost_pct is against the token's price in its largest pool, so it can be below zero where another pool is cheaper. round_trip_loss_pct sells into the money that is there before the buy. ` +
        "The sell test buys and sells back in a simulator from a new wallet: it shows the token can be sold now, not that it will stay so, and a hostile token can tell a simulation from a real trade. " +
        "The orders are about cost and size only: they don't say which token to buy. money_to_sell_into_usd and reported_24h come from DexScreener for most pools and aren't checked: bots can inflate a volume. A pool that takes no sale of this size isn't counted in money_to_sell_into_usd, and one paid in another token counts for what that token's own pools would pay for it now. A token whose main pool wasn't read is in not_ranked as main_pool_unread, with the figures of its smaller pools.",
      ...(rows.some((r) => againstStock.has(r)) ? { eligibility: ELIGIBILITY } : {}),
      disclaimer: "Data, not financial advice.",
    },
  };
}

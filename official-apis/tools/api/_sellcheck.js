// Sell Check: what selling a token from one wallet would really bring right now, and what could stop it. The route is
// sell-check.js; this file keeps the API's working name.
//
// Pool Depth quotes a sale without moving the token, so it can't see a token that refuses to be sold or keeps a part of
// what is sent. Here the sale itself is run, from the wallet that holds the tokens, with Tx Preview's simulator: the
// approvals, then the swap through Uniswap's own router or the launchpad's curve. What arrives is measured on the wallet's
// balances, at the very block the pools were quoted at, so any difference between the two is the token's doing. Nothing is
// signed or sent, and the wallet's owner isn't asked for anything: balances are public.
//
// A token traded against one of Robinhood's Stock Tokens pays in that Stock Token (_stockpaid.js). The run then goes on: what
// arrived is sold for USDG or ETH in the Stock Token's own pool, from the same wallet, right after. The dollars said are the
// ones at the end of that second sale.
//
// So does one whose main pool is paid in another normal token (_middle.js), with one difference: nobody checks what that token is worth, so what it
// pays is only ever counted in the USDG or ETH the second sale brings. When that second sale is refused, the token's other pools are tried, and with
// none the sale is stopped: it would end in something this wallet can't sell.
//
// Each check says ok, warn, stop, unknown (it couldn't be read) or skipped (it doesn't apply). The verdict follows from
// them and from nothing else:
//   blocked      a stop: this sale would fail
//   look_first   a warn, or a check that couldn't be made. What couldn't be read is never taken for fine
//   clear        none of these checks found anything. It says nothing about whether to sell

import { encodeFunctionData, parseAbi, toHex } from "viem";
import { amountOf, ELIGIBILITY, evenSize, leftOut, measure, quoterFor, rankOf, readPools, readToken, units, worthReading } from "./_depth.js";
import { CHAINS, codeClient, erc20, ethUsd, findLaunch, USDG } from "./_lib.js";
import { listOf, middleSold, readMiddle, withMiddle } from "./_middle.js";
import { otherPairs, soldOn, stocksPaid } from "./_stockpaid.js";
import { allPools, ETH, fetchPairs, UNISWAP } from "./_pools.js";
import { APPROVALS, saleCalls } from "./_orders.js";
import { CannotSimulate, decodeRevert, inTime, simulate } from "./_preview.js";
import { indexState, iso, staleAnswer } from "./_smprofile.js";
import { ensureSmSchema, smDb } from "./_smstore.js";

export const PARTS = [25, 50, 100]; // percent of the sale asked for
export const DEFAULT_MAX_COST_PCT = 5;
const MULTICALL3 = "0xca11bde05977b3631167028862be2a173976ca11";
const LIMIT_PCT = 2; // the impact `largest_under_2pct` stays under
const POOLS_READ = 12; // the listed pools read, the largest first: a Stock Token has 30, most of them empty
const POOLS_TRIED = 3; // pools the sale is run in before it is called impossible
const TAKEN_WARN_PCT = 0.5; // less than the pool quoted by more than this: the token keeps something
const CREATOR_WARN_PCT = 5; // of what the creator held a day ago
const PRESSURE_WARN = 0.1; // the last hour's net sales, next to what the pools can pay out
const DRAIN_WARN_PCT = 30;
const MISSED_WARN = 0.5; // of the day's trading in pools this answer couldn't read
const HOUR_BLOCKS = 32_000n; // 0.112 s a block, measured Dec 6, 2026 (_smindex.js)
const DAY_BLOCKS = 771_000n;
const MIN_WORTH_USD = 0.01;
const INDEX_MS = 6_000;
const LAUNCH_MS = 8_000;
const SALE_MS = 12_000; // for every simulation of one answer: the gateway waits 25 s in all
const ALL_SALES_MS = 15_000; // with a second sale, of the Stock Token the first one pays in
const QUICK = { thresholds: [LIMIT_PCT], grid: 24, refine: 14, passes: 1 };

const low = (a) => String(a ?? "").toLowerCase();
const round = (n, d) => (n === null || n === undefined || !Number.isFinite(n) ? null : Number(n.toFixed(d)));
const sig = (n, d = 6) => (n === null || n === undefined || !Number.isFinite(n) ? null : Number(n.toPrecision(d)));
const usdText = (n) => `$${n >= 100 ? Math.round(n).toLocaleString("en-US") : n.toFixed(2)}`;
const refuse = (status, error, message, more = {}) => ({ status, body: { error, message, ...more } });
const unavailable = (message) => refuse(503, "source_unavailable", message);
/** Resolves to `other` when `promise` takes longer than `ms`. */
const within = (promise, ms, other) => Promise.race([promise, new Promise((resolve) => setTimeout(() => resolve(other), ms).unref?.())]);

// ---------------------------------------------------------------- the sale, run

const abi = parseAbi([
  "function transfer(address to, uint256 amount) returns (bool)",
  "function balanceOf(address account) view returns (uint256)",
  "function getEthBalance(address account) view returns (uint256)",
  "function getLiquidity(bytes32 id) view returns (uint128)",
]);
/** The read that says how much of a token, or of ETH, a wallet holds. */
export const balanceOf = (token, wallet) => (token === ETH ? { to: MULTICALL3, data: encodeFunctionData({ abi, functionName: "getEthBalance", args: [wallet] }) } : { to: token, data: encodeFunctionData({ abi, functionName: "balanceOf", args: [wallet] }) });

/** The simulator, held to one block: what it calls the latest is the block everything else was read at. */
export const heldTo = (client, block) => (method, params) =>
  client.request({ method, params: method === "eth_getBlockByNumber" && params[0] === "latest" ? [toHex(block), ...params.slice(1)] : params }, { retryCount: 2 });

/**
 * One sale, run: { ok: true, sold, received } in smallest units, or { ok: false, step, reason, error }. `step` is "approve" or "swap";
 * "approve" only once every way to approve has been refused. Throws CannotSimulate, or what the RPC threw.
 */
export async function runSale(sale) {
  let first = null;
  for (const approval of APPROVALS) {
    const r = await runOnce(sale, approval);
    if (r.ok || r.step !== "approve") return r;
    first ??= r;
  }
  return first;
}

/** `then`: { pool, amount, approval }, a second sale of what the first one pays in, run right after it. `received` is then what that one brought. */
async function runOnce({ request, token, pool, amount, wallet, then = null }, approval) {
  const first = saleCalls(token, pool, amount, wallet, approval);
  const calls = then ? [...first, ...saleCalls(pool.quote, then.pool, then.amount, wallet, then.approval)] : first;
  const paid = then ? then.pool.quote : pool.quote;
  const r = await inTime(() => simulate(request, { from: wallet, calls, reads: () => [balanceOf(token, wallet), balanceOf(paid, wallet)] }));
  const failed = r.calls.findIndex((c) => !c.ok);
  if (failed >= 0) {
    const why = decodeRevert(r.calls[failed].error?.data);
    const step = failed === calls.length - 1 && then ? "then" : failed >= first.length ? "then_approve" : failed === first.length - 1 ? "swap" : "approve";
    return { ok: false, step, reason: why.reason, error: why.error ?? why.selector };
  }
  const [had, has, before, after] = [r.before[0], r.after[0], r.before[1], r.after[1]].map((x) => (x ? BigInt(x) : null));
  if ([had, has, before, after].includes(null)) throw new CannotSimulate("The wallet's balances couldn't be read around the sale.", { retry: true });
  return { ok: true, sold: had - has, received: after - before, approval };
}

/** Whether the token lets the wallet send this much at all. Null when that couldn't be run. */
export async function canSend({ request, token, amount, wallet, to }) {
  const calls = [{ to: token, value: 0n, data: encodeFunctionData({ abi, functionName: "transfer", args: [to, amount] }) }];
  try {
    const r = await inTime(() => simulate(request, { from: wallet, calls, reads: () => [] }));
    return r.calls[0].ok;
  } catch {
    return null;
  }
}

/**
 * The sale in the best pool that takes it, the pools given best first: { status: "ok", pool, sold, received, refused }, { status: "reverts",
 * reason, error, step, sendable, quarter, refused } or { status: "unread", why }. A pool that refuses isn't the token refusing, so the
 * next one is tried (`refused` holds the ids of those that did, or that couldn't be run); when none takes it, a plain transfer and a quarter of the size say where the trouble is.
 */
export async function trySale({ request, token, pools, amount, wallet }) {
  let first = null;
  let unread = null;
  const refused = [];
  for (const pool of pools.slice(0, POOLS_TRIED)) {
    let r;
    try {
      r = await runSale({ request, token, pool, amount, wallet });
    } catch (e) {
      if (!(e instanceof CannotSimulate)) console.error("sell check, simulator:", e?.shortMessage ?? e?.name ?? "error"); // never the RPC's address
      unread ??= e instanceof CannotSimulate ? e.message : "The simulator didn't answer.";
      refused.push(pool.id);
      continue;
    }
    if (r.ok) return { status: "ok", pool, sold: r.sold, received: r.received, approval: r.approval, refused };
    refused.push(pool.id);
    first ??= { ...r, pool };
    if (r.step === "approve") break; // the token itself said no: another pool changes nothing
  }
  // One pool that couldn't be run leaves the answer open, whatever the others said.
  if (!first || unread) return { status: "unread", why: unread ?? "No pool could be tried." };
  const to = first.pool.version === "curve" || first.pool.version === "v3" || first.pool.version === "v2" ? first.pool.id : UNISWAP.poolManager;
  const [sendable, quarter] = await Promise.all([
    canSend({ request, token, amount, wallet, to }),
    runSale({ request, token, pool: first.pool, amount: amount / 4n || 1n, wallet }).then((r) => r.ok, () => null),
  ]);
  return { status: "reverts", pool: first.pool, step: first.step, reason: first.reason, error: first.error, sendable, quarter, refused };
}

/**
 * After a sale that paid in a Stock Token, or in another normal token: that one sold on for USDG or ETH, both run together. { status: "ok", pool,
 * received }, { status: "reverts", reason, error } or { status: "unread", why }. `pools` are its own, best first for this amount.
 */
export async function trySoldOn({ request, token, sale, amount, wallet, pools }) {
  let refused = null;
  let unread = null;
  for (const pool of pools.slice(0, POOLS_TRIED - 1)) {
    try {
      let r;
      for (const approval of APPROVALS) {
        r = await runOnce({ request, token, pool: sale.pool, amount, wallet, then: { pool, amount: sale.received, approval } }, sale.approval);
        if (r.step !== "then_approve") break;
      }
      if (r.ok) return { status: "ok", pool, received: r.received };
      // The first sale worked a moment ago: one that fails now says nothing about the second.
      if (r.step === "then" || r.step === "then_approve") refused ??= r;
      else unread ??= "The first sale didn't go through again.";
    } catch (e) {
      if (!(e instanceof CannotSimulate)) console.error("sell check, second sale:", e?.shortMessage ?? e?.name ?? "error"); // never the RPC's address
      unread ??= e instanceof CannotSimulate ? e.message : "The simulator didn't answer.";
    }
  }
  return refused && !unread ? { status: "reverts", reason: refused.reason, error: refused.error } : { status: "unread", why: unread ?? "No pool was found to sell it on in." };
}

// ---------------------------------------------------------------- who else is leaving

/** What everyone but `wallet` traded over the last hour and day, from the index's trades: { hour, day, top, creator }, dollars.
 * Contracts are left out: they trade both ways all day. */
export async function flowsOf(db, { token, wallet, creator, to }) {
  const since = to - 86_400;
  const [[sums], [top], [dev]] = await Promise.all([
    db.query(
      `select coalesce(sum(usd) filter (where side = 1 and time > $3), 0) as bought_1h, coalesce(sum(usd) filter (where side = -1 and time > $3), 0) as sold_1h,
         coalesce(sum(usd) filter (where side = 1), 0) as bought_24h, coalesce(sum(usd) filter (where side = -1), 0) as sold_24h,
         count(distinct wallet) filter (where side = 1 and time > $3)::int as buyers_1h, count(distinct wallet) filter (where side = -1 and time > $3)::int as sellers_1h
       from sm_trades where token = $1 and time > $2 and time <= $4 and trader_kind <> 'contract' and wallet <> $5`,
      [token, since, to - 3_600, to, wallet],
    ),
    db.query(
      `select wallet, sum(-usd * side) as net from sm_trades where token = $1 and time > $2 and time <= $3 and trader_kind <> 'contract' and wallet <> $4
       group by wallet having sum(-usd * side) > 0 order by net desc limit 1`,
      [token, since, to, wallet],
    ),
    creator
      ? db.query(
          `select coalesce(sum(token_amount) filter (where side = -1), 0)::text as sold, coalesce(sum(token_amount) filter (where side = 1), 0)::text as bought, coalesce(sum(usd) filter (where side = -1), 0) as usd
           from sm_trades where token = $1 and wallet = $2 and time > $3 and time <= $4`,
          [token, creator, since, to],
        )
      : [null],
  ]);
  const n = (v) => Math.round(Number(v) * 100) / 100;
  return {
    hour: { bought_usd: n(sums.bought_1h), sold_usd: n(sums.sold_1h), buyers: Number(sums.buyers_1h), sellers: Number(sums.sellers_1h) },
    day: { bought_usd: n(sums.bought_24h), sold_usd: n(sums.sold_24h) },
    top: top ? { wallet: top.wallet, net_sold_usd: n(top.net) } : null,
    creator: dev ? { sold: BigInt(dev.sold.split(".")[0]), bought: BigInt(dev.bought.split(".")[0]), soldUsd: n(dev.usd) } : null,
  };
}

/** Who launched the token: { known: true, creator } with null for one launched elsewhere, or { known: false }. */
async function creatorOf(token, latest) {
  try {
    const launch = await within(findLaunch(token, latest), LAUNCH_MS, undefined);
    return launch === undefined ? { known: false } : { known: true, creator: launch ? low(launch.creator) || null : null };
  } catch (e) {
    console.error("sell check, creator:", e?.shortMessage ?? e?.name ?? "error");
    return { known: false };
  }
}

/**
 * Whether money is leaving the pool, in percent against an hour and a day ago: { of, hour, day }, each null when the pool wasn't
 * there yet or that block can't be read any more. On the launchpad's own v4 pool, one position over all prices, it is the
 * liquidity; in a v3 or v2 pool, what the pool holds of the asset sellers are paid in, since a v3 pool's liquidity also changes
 * whenever its price crosses into another range. Null for a curve, whose reserves nobody can take out. For any other v4 pool
 * neither can be read, and its money may well be someone's to take: `of` is null, and the check says unknown.
 */
export async function drainOf(pool, block, client) {
  const own = pool.version === "v4" && pool.launchpad;
  if (pool.version === "curve") return null;
  if (!own && pool.version !== "v3" && pool.version !== "v2") return { of: null, hour: null, day: null };
  const what = own ? { address: UNISWAP.stateView, abi, functionName: "getLiquidity", args: [pool.id] } : { address: pool.quote, abi, functionName: "balanceOf", args: [pool.id] };
  const at = (blockNumber) => client.readContract({ ...what, blockNumber }).then(BigInt, () => null);
  const [now, hour, day] = await Promise.all([at(block), at(block - HOUR_BLOCKS), at(block - DAY_BLOCKS)]);
  const change = (then) => (now === null || !then ? null : round(Number((now * 10_000n) / then) / 100 - 100, 2));
  return { of: own ? "liquidity" : pool.quoteName, hour: change(hour), day: change(day) };
}

// ---------------------------------------------------------------- the checks

/** Every check, in the order an agent should read them. Pure. `sale` is trySale's answer, `rows` the parts, the whole one last. */
export function checksOf({ sale, taken, soldAll, whole, largestUsd, maxCostPct, creator, flows, creatorHeld, drain, exitUsd, wallet, disagree, triedPct = 100, stock = null, onward = null, missed = null }) {
  const out = [];
  const add = (code, status, text, more) => out.push({ code, status, text, ...more });

  if (sale.status === "ok") add("sale", "ok", triedPct === 100 ? "The sale was run from this wallet and went through." : `No pool can pay for all of it, so ${triedPct}% of it was run from this wallet, and went through.`);
  else if (sale.status === "unread") add("sale", "unknown", `The sale couldn't be run from this wallet, so whether the token lets it sell isn't known. ${sale.why}`);
  else {
    const where = sale.step === "approve" ? "The token refuses the approval every sale needs" : sale.step === "onward" ? `This sale pays in ${sale.in}, and selling that on for USDG or ETH reverts from this wallet` : "The sale reverts";
    const what =
      sale.quarter ? "A quarter of it goes through, so the size is what is refused: sell in smaller parts."
      : sale.sendable === false ? "The token doesn't let this wallet send it at all."
      : sale.sendable === true && sale.step === "swap" ? "The wallet can still send the token to an address, but the pools quoted here don't take it."
      : "";
    // A pool with a hook can turn away one router and take another: then the token isn't what refused, and it isn't certain.
    const open = sale.step === "swap" && sale.sendable === true && !sale.quarter && Boolean(sale.pool?.hook);
    add("sale", open ? "warn" : "stop", `${where}. ${sale.reason} ${what}${open ? " This pool runs code of its own, which may take another route: Safe Swap can tell." : ""}`.trim(), { error: sale.error, quarter_goes_through: sale.quarter, can_be_sent: sale.sendable });
  }

  if (sale.status !== "ok") add("token_tax", sale.status === "unread" ? "unknown" : "skipped", sale.status === "unread" ? "Whether the token keeps a part of each sale isn't known without running one." : "Nothing to measure: the sale doesn't go through.");
  else if (!soldAll) add("token_tax", "warn", "The pool took only a part of the tokens: it ran out before the rest.");
  else if (taken === null) add("token_tax", "unknown", "What arrived couldn't be compared with the pool's own quote.");
  else if (taken > TAKEN_WARN_PCT) add("token_tax", "warn", `What arrives is ${taken}% less than the pool pays for this size: the token keeps a part when it is sold.`);
  else add("token_tax", "ok", "What arrives is what the pool pays: the token keeps nothing.");

  if (!whole.fillable) add("size", "stop", `No pool quoted here can pay for this much at once.${largestUsd ? ` The largest sale under ${LIMIT_PCT}% impact is about ${usdText(largestUsd)}.` : ""}`);
  else {
    // All the way to USDG or ETH when it was run, and otherwise to where it got. What the token keeps is in it already (partRow).
    const lost = whole.lost_in_all_pct ?? whole.lost_pct;
    const counted = ["fees", ...(whole.token_keeps_pct > TAKEN_WARN_PCT ? [`the ${whole.token_keeps_pct}% the token keeps`] : []), ...(whole.lost_in_all_pct === undefined ? [] : [`selling the ${stock.symbol ?? "token it pays in"} on`])];
    const text = `This sale loses ${lost}% of its value at the current price, ${counted.length > 1 ? `${counted.slice(0, -1).join(", ")} and ${counted.at(-1)}` : counted[0]} included.`;
    if (lost > maxCostPct) add("size", "warn", `${text} Your limit is ${maxCostPct}%.`);
    else add("size", "ok", text);
  }

  if (stock) {
    const code = stock.middle ? "paid_in_token" : "stock_token";
    const what = `${stock.symbol ?? "a token"}, ${stock.middle ? "another token and not USDG or ETH" : "a Robinhood Stock Token"}`;
    if (sale.status !== "ok") add(code, sale.status === "unread" ? "unknown" : "skipped", sale.status === "unread" ? `This sale pays in ${what}. Whether this wallet can sell that on isn't known without running the sale.` : "Nothing to sell on: the sale doesn't go through.");
    else if (onward.status === "ok") add(code, "ok", `This sale pays in ${what}. Selling that on for ${onward.pool.quoteName} was run too, and went through.${stock.middle ? " It takes two sales, and the dollars here are what is left after both." : ""}`);
    else if (onward.status === "reverts") add(code, "warn", `This sale pays in ${what}, and selling that on reverts from this wallet. ${onward.reason}`, { error: onward.error });
    else add(code, "unknown", `This sale pays in ${what}, and selling that on couldn't be run. ${onward.why}`);
  }

  if (drain === null) add("liquidity", "skipped", "The token still trades on its launch curve, whose reserves nobody can take out.");
  else if (drain.of === null) add("liquidity", "unknown", "This is a Uniswap v4 pool that isn't Pons's own. Whether money is being taken out of it can't be followed here.");
  else {
    const worst = [["hour", "an hour ago"], ["day", "a day ago"]].filter(([k]) => drain[k] !== null).sort((a, b) => drain[a[0]] - drain[b[0]])[0];
    if (!worst) add("liquidity", "unknown", "What this pool held an hour or a day ago couldn't be read, or the pool is newer than that.");
    else if (drain[worst[0]] <= -DRAIN_WARN_PCT) add("liquidity", "warn", `The pool holds ${Math.abs(drain[worst[0]])}% less ${drain.of} than ${worst[1]}: ${drain.of === "liquidity" ? "someone took it out" : "sold into, or taken out"}.`);
    else add("liquidity", "ok", `The pool hasn't lost much ${drain.of} since ${drain.day === null ? "an hour" : "a day"} ago.`);
  }
  if (missed?.share > MISSED_WARN) add("other_pools", "unknown", `${Math.round(missed.share * 100)}% of this token's trading today is in pools that couldn't be read here${missed.dexes.length ? ` (${missed.dexes.join(", ")})` : ""}, so a sale could bring much more than this. Ask Safe Swap before selling.`);
  if (disagree) add("pools_disagree", "warn", "This token's deepest pools show prices more than 2% apart, so its current price is uncertain.");

  if (!creator.known) add("creator", "unknown", "Who created this token couldn't be read.");
  else if (!creator.creator) add("creator", "skipped", "Who created this token isn't known: it wasn't launched on Pons.");
  else if (creator.creator === wallet) add("creator", "skipped", "This wallet is the token's creator.");
  else if (!flows || creatorHeld === null) add("creator", "unknown", "Whether the creator has been selling couldn't be read.");
  else {
    const had = creatorHeld + flows.creator.sold; // what they'd hold had they sold nothing
    const share = had > 0n ? Number((flows.creator.sold * 10_000n) / had) / 100 : 0;
    if (share >= CREATOR_WARN_PCT) add("creator", "warn", `The token's creator sold ${round(share, 1)}% of what they held in the last 24 hours.`, { sold_pct: share, sold_usd: flows.creator.soldUsd });
    else add("creator", "ok", flows.creator.sold > 0n ? `The token's creator sold ${round(share, 1)}% of what they held in the last 24 hours.` : "The token's creator hasn't sold in the last 24 hours, from the wallet that launched it.");
  }

  if (!flows) add("selling", "unknown", "Who else is selling couldn't be read.");
  else {
    const net = flows.hour.sold_usd - flows.hour.bought_usd;
    if (exitUsd > 0 && net >= exitUsd * PRESSURE_WARN) add("selling", "warn", `Others sold ${usdText(net)} more than they bought in the last hour, next to about ${usdText(exitUsd)} the pools can pay out.`);
    else add("selling", "ok", "Others aren't selling heavily: the last hour's net sales are small next to the pools.");
  }
  return out;
}

export function verdictOf(checks) {
  if (checks.some((c) => c.status === "stop")) return "blocked";
  return checks.some((c) => c.status === "warn" || c.status === "unknown") ? "look_first" : "clear";
}

// ---------------------------------------------------------------- the answer

/** A decimal amount of tokens in smallest units, or null: "1500", "0.25". Digits past the token's decimals are dropped. */
export function rawOf(text, decimals) {
  const m = /^(\d{1,30})(?:\.(\d{1,36}))?$/.exec(text);
  return m ? BigInt(m[1]) * 10n ** BigInt(decimals) + BigInt((m[2] ?? "").padEnd(decimals, "0").slice(0, decimals) || "0") : null;
}

/** What each pool pays for each part: [{ pct, tokens, worth, asks }], asks best first and only from pools that take it. `pools` as
 * measure() kept them. What a pool pays in the `middle` token counts for what that brings once `soldFor` (middleSold) sells it on, which is kept in
 * the ask's `on`: a pool can say any amount of a token that is worth nothing. */
export async function quoteParts({ pools, price, decimals, amount, quoteMany, middle = null, soldFor = null }) {
  const parts = PARTS.map((pct) => ({ pct, amountIn: pct === 100 ? amount : (amount * BigInt(pct)) / 100n }));
  const asks = parts.flatMap(({ pct, amountIn }) => pools.map((pool) => ({ pct, pool, side: "sell", amountIn })));
  const outs = await quoteMany(asks);
  asks.forEach((a, i) => (a.usd = (a.out = outs[i]) === null ? null : amountOf(outs[i], a.pool.quoteDecimals) * a.pool.quoteUsd));
  const through = middle ? asks.filter((a) => a.pool.quote === middle.address && a.out !== null) : [];
  if (through.length) (await soldFor(through.map((a) => a.out))).forEach((on, i) => Object.assign(through[i], { on, usd: on?.usd ?? null }));
  return parts.map(({ pct, amountIn }) => {
    const tokens = amountOf(amountIn, decimals);
    return { pct, tokens, worth: tokens * price, asks: asks.filter((a) => a.pct === pct && a.usd !== null).sort((a, b) => b.usd - a.usd) };
  });
}

/** One part as the answer shows it, in the best pool that isn't in `refused`. A pool that quotes
 * the best price and then reverts would otherwise promise money nobody can get. `arrives` is the share of the pool's quote that
 * reached the wallet in the run: under 1, the token keeps the rest, and each part is shown without it. Pure. */
export function partRow({ pct, tokens, worth, asks }, small, refused = [], arrives = 1) {
  const base = { pct, tokens: sig(tokens, 10), worth_usd: round(worth, 2) };
  const best = asks.find((a) => !refused.includes(a.pool.id));
  if (!best) return { ...base, fillable: false };
  const keep = best.pool.keeps?.sell ?? small.get(`${best.pool.id}:sell`);
  const usd = best.usd * arrives;
  const inPool = best.on ? amountOf(best.out, best.pool.quoteDecimals) * best.pool.quoteUsd : best.usd; // against the pool's own price
  return {
    ...base, fillable: true, receives_usd: round(usd, 2), receives: sig(amountOf(best.out, best.pool.quoteDecimals) * arrives, 8), in: best.pool.quoteName,
    lost_pct: round(Math.max(0, (1 - usd / worth) * 100), 2), impact_pct: keep ? round(Math.max(0, (1 - inPool / (tokens * best.pool.priceUsd) / keep) * 100), 2) : null,
    ...(arrives < 1 ? { token_keeps_pct: round((1 - arrives) * 100, 2) } : {}), pool: best.pool.id,
  };
}

/** The parts as shown after the run. When every pool refused, they still say what was quoted: the sale check is what says it can't
 * be had. Pure. */
export const rowsOf = (parts, small, sale, arrives = 1) => parts.map((x) => partRow(x, small, sale.status === "ok" ? sale.refused : [], arrives));

/** What the run brought next to what the pool it went through had quoted, at the same block and for the same tokens: { taken, soldAll,
 * arrives }. `taken` is the percent missing, null when there is no quote to compare with; `arrives` the share that came, for the parts:
 * 1 when nothing is missing, or when tokens were left over, since that says nothing about what the token keeps. Pure. */
export function comparedTo(quoted, sale, amount) {
  const soldAll = sale.status !== "ok" || sale.sold * 1_000n >= amount * 999n;
  const share = sale.status === "ok" && quoted ? Math.min(1, Number(sale.received) / Number(quoted)) : null;
  const taken = share === null ? null : round((1 - share) * 100, 2);
  return { taken, soldAll, arrives: taken > 0 && soldAll ? share : 1 };
}

/** What a part brings once the Stock Token, or other token, it pays in is sold on, `sold` being soldOn's row for it: the part with `sold_on` and
 * `lost_in_all_pct`, or as it was when that can't be had. Pure. */
export function withSoldOn(row, sold, tokenWorthUsd) {
  if (!sold?.available) return row;
  return { ...row, sold_on: { receives_usd: sold.receives_usd, in: sold.in, pool: sold.pool }, lost_in_all_pct: round(Math.max(0, (1 - sold.receives_usd / tokenWorthUsd) * 100), 2) };
}

/** The pools left out because what they're paid in couldn't be priced, one for each such token: [{ quote, symbol, share }], `share` being their
 * part of the day's trading, null when no pool lists one, and `symbol` null when no pool names it. Pure. */
export function skippedFor(unread, listed) {
  const day = listed.reduce((s, p) => s + (p.volume24hUsd ?? 0), 0);
  return [...unread].map((quote) => {
    const own = listed.filter((p) => p.quote === quote);
    return { quote, symbol: own.find((p) => p.quoteSymbol)?.quoteSymbol ?? null, share: day > 0 && own.length ? own.reduce((s, p) => s + (p.volume24hUsd ?? 0), 0) / day : null };
  });
}

/** The same in words, or "". Pure. */
export const skippedText = (skipped) => skipped.map(({ symbol, share }) => `Its pools paid in ${symbol ?? "the Stock Token it was launched against"} weren't read: the price of ${symbol ?? "that one"} couldn't be had right now.${share === null ? "" : ` They have ${Math.round(share * 100)}% of its trading today.`}`).join(" ");

/**
 * A token's pools that can be quoted, deepest first, with the Stock Tokens some of them pay in: { pools, listed, stocks, skipped }, or { refusal },
 * the answer to give when there is nothing to quote. `skipped` (skippedFor) are the Stock Tokens whose price couldn't be had, so whose pools aren't in
 * `pools`: always to be told. `pairs` is what DexScreener lists, null when it didn't answer. `most` is how many of the listed Uniswap pools are read,
 * the largest first, and `paidOf` prices the Stock Tokens. `partial` is for Token Compare (_tokencompare.js), where one token is a row among others: the
 * other pools are then quoted when the one it was launched in can't be, and a Stock Token whose own pools weren't listed counts as not priced.
 */
export async function marketFor(token, { pairs, ethPrice, client, stockDeps = {}, most = POOLS_READ, paidOf = stocksPaid, partial = false }) {
  const no = (refusal) => ({ refusal });
  if (pairs === null && !token.launch) return no(unavailable("Couldn't read this token's pools right now. Try again in a moment."));
  const priced = await paidOf(otherPairs(token, pairs), { of: token.address, block: token.block, ethPrice, client, ...stockDeps });
  const lost = partial ? [...priced.stocks].filter(([, s]) => s.listless).map(([a]) => a) : [];
  const unread = new Set([...priced.unread, ...lost]);
  const stocks = lost.length ? new Map([...priced.stocks].filter(([a]) => !unread.has(a))) : priced.stocks;
  const listed = pairs === null ? [] : allPools(pairs, token.address, ethPrice, stocks);
  // Without the ETH price, a pool against ETH can't be valued: a failed read, not a token without pools.
  if (ethPrice === null && (token.launch || allPools(pairs, token.address, 1).some((x) => x.quote !== USDG && x.exitLiquidityUsd !== null))) return no(unavailable("Couldn't read the ETH price right now. Try again in a moment."));
  // Only Uniswap's are read: another DEX's larger pools mustn't take their places.
  const best = worthReading(listed, ethPrice, stocks).filter((x) => x.uniswap && x.version).sort((a, b) => rankOf(b) - rankOf(a)).slice(0, most);
  const pools = await readPools(token, best, ethPrice, client, stocks);
  // The pool it was launched in can't be left out without a word: the others would look like all there is.
  if ((!partial && unread.has(low(token.launch?.pairToken))) || (!pools.length && unread.size)) return no(unavailable("Couldn't price the Stock Token this token is traded against right now. Try again in a moment."));
  if (!pools.length) {
    const other = otherPairs(token, pairs).length > 0;
    return no(refuse(404, "no_pool", `${token.symbol ?? "This token"} ${other ? "is only traded against a token that isn't USDG, WETH, ETH or one of Robinhood's Stock Tokens, so what a trade is worth can't be read here" : "has no Uniswap pool or launch curve against USDG, WETH, ETH or a Robinhood Stock Token that can be quoted"}.`));
  }
  return { pools, listed, stocks, skipped: skippedFor(unread, listed) };
}

/** The largest sale under LIMIT_PCT impact when it goes through a token in the middle, dollars, or null: measure() sees the first pool only, and both move.
 * Sizes from `upTo` down, each against what a very small sale keeps the whole way. */
export async function largestThrough({ pool, upTo, price, decimals, quoteMany, soldFor }) {
  const sizes = [Math.min(1, upTo / 1_000), ...Array.from({ length: 16 }, (_, i) => evenSize(upTo * 0.75 ** i))];
  const outs = await quoteMany(sizes.map((usd) => ({ pool, side: "sell", amountIn: units(usd / price, decimals) })));
  const some = sizes.map((usd, i) => ({ usd, out: outs[i] })).filter((x) => x.out !== null);
  const sold = some.length ? await soldFor(some.map((x) => x.out)) : [];
  const [tiny, ...rest] = some.map((x, i) => ({ usd: x.usd, keeps: sold[i] ? sold[i].usd / x.usd : 0 }));
  return tiny?.usd === sizes[0] && tiny.keeps > 0 ? sig(rest.find((x) => x.keeps >= tiny.keeps * (1 - LIMIT_PCT / 100))?.usd ?? null, 3) : null;
}

/** Reads and answers for one sale: { status, body }. `asked`: { wallet, pct, amount (a decimal text, or null), maxCostPct }. The
 * readers are arguments so the tests can stand in for the outside. For Trade Check (_tradecheck.js), `alongside(sale)` is run while the pools
 * are quoted, and `work` comes back beside the answer, with the sale as it was run, in smallest units. `routes`: whether to go through another normal
 * token (_middle.js) when the main pool is paid in one. */
export async function checkExit(address, { wallet, pct = 100, amount = null, maxCostPct = DEFAULT_MAX_COST_PCT }, deps = {}) {
  const { stockDeps = {}, client = codeClient(CHAINS.robinhood), pairsOf = fetchPairs, ethPriceOf = ethUsd, launcherOf = creatorOf, db = smDb(), now = Date.now, alongside = () => null, routes = true } = deps;
  const [pairs, ethPrice, token] = await Promise.all([pairsOf(address), ethPriceOf().catch(() => null), readToken(address, client)]);
  if (!token) return refuse(404, "not_found", "No token found at this address on Robinhood Chain.");
  const symbol = token.symbol ?? "this token";
  const held = await client.readContract({ address, abi: erc20, functionName: "balanceOf", args: [wallet], blockNumber: token.block }).then(BigInt);
  if (held === 0n) return refuse(400, "nothing_to_sell", `This wallet holds no ${symbol}.`);
  const raw = amount === null ? (held * BigInt(Math.round(pct * 100))) / 10_000n : rawOf(amount, token.decimals);
  if (!raw) return refuse(400, "nothing_to_sell", "That is less than the smallest unit of this token.");
  if (raw > held) return refuse(400, "balance_too_low", `This wallet holds ${sig(amountOf(held, token.decimals), 10)} ${symbol}, less than that.`);
  if (raw >= 2n ** 127n) return refuse(400, "bad_amount", "That amount is larger than Uniswap's pools can take in one sale.");

  const direct = await marketFor(token, { pairs, ethPrice, client, stockDeps });
  const through = () => withMiddle(token, direct, { pairs, ethPrice, client, list: () => listOf(stockDeps), middles: (a) => readMiddle(a, { block: token.block, ethPrice, client, pairsOf }) });
  let market = routes ? await through() : direct;
  if (market.halfway) market = await through();
  if (market.refusal) return market.failed ? refuse(503, "source_unavailable", `${symbol} is traded against another token, whose pools can't be read right now. Try again in a minute.`) : market.refusal;
  const { stocks, listed, pools, skipped, middle = null } = market;
  if (amountOf(raw, token.decimals) * pools[0].priceUsd < MIN_WORTH_USD) return refuse(400, "nothing_to_sell", "At the current price that is worth less than a cent.");

  const beside = Promise.resolve(alongside({ token, amount: raw, pools, ethPrice })).catch(() => null);
  const quoteMany = quoterFor(token, client);
  const m = await measure(token, pools, [], quoteMany, QUICK);
  const soldFor = middle ? (amounts) => middleSold(middle, amounts, { block: token.block, client }) : null;
  const parts = await quoteParts({ pools: m.quoted, price: m.price, decimals: token.decimals, amount: raw, quoteMany, middle, soldFor });
  const whole = parts.at(-1);
  const order = whole.asks.map((a) => a.pool);
  // A size no pool can pay for is refused by the pools, not by the token: a quarter of it says what the token does.
  const tried = order.length ? { pools: order, amount: raw } : { pools: parts[0].asks.map((a) => a.pool), amount: (raw * 25n) / 100n };
  const request = heldTo(client, token.block);

  const indexed = async () => {
    const launcher = await launcherOf(address, token.block);
    const creator = launcher.creator;
    const [flows, creatorHeld] = await Promise.all([
      (async () => {
        if (!db) return null;
        await ensureSmSchema(db);
        const state = await indexState(db);
        if (staleAnswer(state, now())) return null;
        return { ...(await flowsOf(db, { token: address, wallet, creator, to: state.to })), to: state.to };
      })().catch((e) => (console.error("sell check, index:", e?.shortMessage ?? e?.name ?? "error"), null)),
      creator ? client.readContract({ address, abi: erc20, functionName: "balanceOf", args: [creator], blockNumber: token.block }).then(BigInt, () => null) : null,
    ]);
    return { launcher, flows, creatorHeld };
  };
  const slow = { status: "unread", why: "The simulator took too long." };
  const began = Date.now();
  const left = () => Math.max(3_000, ALL_SALES_MS - (Date.now() - began));
  const sellIn = async (candidates, shut = []) => {
    const ran = candidates.length ? await within(trySale({ request, token: address, pools: candidates, amount: tried.amount, wallet }), shut.length ? left() : SALE_MS, slow) : { status: "unread", why: "No pool quoted here takes any of it." };
    const sale = shut.length ? { ...ran, refused: [...shut, ...(ran.refused ?? [])] } : ran;
    const quoted = sale.status === "ok" ? ([...whole.asks, ...parts[0].asks].find((a) => a.pool === sale.pool && a.amountIn === tried.amount)?.out ?? null) : null;
    const { taken, soldAll, arrives } = comparedTo(quoted, sale, tried.amount);
    const rows = rowsOf(parts, m.small, sale, arrives);
    const stockOf = (row) => stocks.get(m.quoted.find((x) => x.id === row.pool)?.quote);
    // Each part that pays in a Stock Token, sold on: quoted for all of them, and run for the one that was run.
    const sold = await Promise.all(rows.map(async (row, i) => {
      const s = row.fillable && stockOf(row);
      if (!s) return null;
      const on = s.middle && parts[i].asks.find((a) => a.pool.id === row.pool)?.on;
      return on ? { available: true, receives_usd: row.receives_usd, in: on.pool.quoteName, pool: on.pool.id } : (await soldOn(s, [row.receives_usd], { block: token.block, client }).catch(() => []))[0];
    }));
    const stock = sale.status === "ok" ? stocks.get(sale.pool.quote) : stockOf(rows.at(-1));
    let onward = null;
    if (stock && sale.status === "ok") {
      const best = sold[tried.amount === raw ? rows.length - 1 : 0]?.pool;
      const pools = [...stock.pools].sort((a, b) => Number(b.id === best) - Number(a.id === best));
      onward = await within(trySoldOn({ request, token: address, sale, amount: tried.amount, wallet, pools }), left(), slow);
    }
    // A second sale that was refused isn't promised in the parts.
    return { sale, taken, soldAll, stock: stock ?? null, onward, rows: rows.map((row, i) => (onward?.status === "reverts" ? row : withSoldOn(row, sold[i], parts[i].worth))) };
  };
  const selling = async () => {
    const r = await sellIn(tried.pools);
    if (!r.stock?.middle || r.onward?.status !== "reverts") return r;
    // It would end in a token this wallet can't sell. Its other pools, then, and none of them: the sale is stopped.
    const shut = tried.pools.filter((p) => p.quote === middle.address).map((p) => p.id);
    const others = tried.pools.filter((p) => p.quote !== middle.address);
    const second = others.length ? await sellIn(others, shut) : null;
    if (second && second.sale.status !== "reverts") return second;
    return { ...r, sale: { status: "reverts", step: "onward", in: middle.symbol ?? "a token", pool: r.sale.pool, reason: r.onward.reason, error: r.onward.error, sendable: null, quarter: null, refused: shut }, onward: null };
  };
  const [{ sale, taken, soldAll, stock, onward, rows }, drain, others] = await Promise.all([
    selling(),
    drainOf(order[0] ?? m.quoted[0], token.block, client),
    within(indexed(), INDEX_MS + LAUNCH_MS, { launcher: { known: false }, flows: null, creatorHeld: null }),
  ]);

  const exitUsd = m.quoted.filter((x) => x.active).reduce((s, x) => s + (x.exitLiquidityUsd ?? 0), 0);
  const largest = m.max_size.sell[`under${LIMIT_PCT}pct`];
  const widest = middle && m.quoted.find((x) => x.id === largest?.pool && x.quote === middle.address);
  const largestUsd = widest ? await largestThrough({ pool: widest, upTo: largest.usd, price: m.price, decimals: token.decimals, quoteMany, soldFor }).catch(() => null) : largest?.usd ?? null;
  const disagree = m.quoted.slice(1).some((x) => x.active && (x.exitLiquidityUsd ?? 0) >= 1_000 && Math.abs(x.priceUsd / m.price - 1) > 0.02);
  const checks = checksOf({ sale, taken, soldAll, whole: rows.at(-1), largestUsd, maxCostPct, creator: others.launcher, flows: others.flows, creatorHeld: others.creatorHeld, drain, exitUsd, wallet, disagree, triedPct: tried.amount === raw ? 100 : 25, stock, onward, missed: leftOut(listed, pools) });
  const verdict = verdictOf(checks);
  const f = others.flows;
  const got = sale.status === "ok" ? amountOf(sale.received, sale.pool.quoteDecimals) : null;
  const endUsd = onward?.status === "ok" ? round(amountOf(onward.received, onward.pool.quoteDecimals) * onward.pool.quoteUsd, 2) : null;
  return {
    status: 200,
    work: { token, amount: raw, tried, pools: m.quoted, skipped, price: m.price, asks: whole.asks, taken, sale, stock, onward, ethPrice, request, beside },
    body: {
      token: { address, symbol: token.symbol, name: token.name, decimals: token.decimals },
      chain: "robinhood", block: Number(token.block), as_of: iso(token.blockTime),
      wallet, holds: sig(amountOf(held, token.decimals), 10), price_usd: sig(m.price, 8),
      verdict,
      why: checks.filter((c) => ["stop", "warn", "unknown"].includes(c.status)).map((c) => c.code),
      parts: rows,
      simulated: sale.status === "ok" ? { sold: sig(amountOf(sale.sold, token.decimals), 10), receives: sig(got, 8), in: sale.pool.quoteName, receives_usd: stock?.middle ? endUsd : round(got * sale.pool.quoteUsd, 2), pool: sale.pool.id, pct: tried.amount === raw ? 100 : 25,
        ...(onward?.status === "ok" ? { then: { sold: sig(got, 8), of: stock.symbol, receives: sig(amountOf(onward.received, onward.pool.quoteDecimals), 8), in: onward.pool.quoteName, receives_usd: endUsd, pool: onward.pool.id } } : {}),
      } : null,
      ...(stock ? { [stock.middle ? "paid_in_token" : "paid_in_stock"]: { symbol: stock.symbol, name: stock.name, address: stock.address, price_usd: sig(stock.usd, 8), price_from: stock.middle ? "its deepest pool, and used for no dollar figure of the sale" : stock.from } } : {}),
      checks,
      in_parts: {
        [`largest_under_${LIMIT_PCT}pct_usd`]: largestUsd, last_hour: f?.hour ?? null, last_day: f?.day ?? null, biggest_seller_24h: f?.top ?? null, trades_to: f ? iso(f.to) : null,
        note: "Selling in parts only helps when others buy in between: with no buyers, the parts together bring about the same as one sale. The last hour is what happened, not what will.",
      },
      next: { api: "safe-swap", path: `/swap/quote?token_in=${address}&token_out=${stock || ((sale.status === "ok" ? sale.pool : order[0])?.quote ?? ETH) === USDG ? USDG : "ETH"}&amount_in=${raw}&taker=${wallet}`, what: "Safe Swap searches more routes, so it can do better than one pool, and prepares the unsigned sale. When it finds no route it says so." },
      note:
        `${{ clear: "None of these checks found anything. That says the sale would work now at about this price, not whether to sell.", look_first: "Read the checks marked warn or unknown first.", blocked: "This sale would fail as asked: read the checks marked stop." }[verdict]} ` +
        "Each part is quoted alone in one pool, at this block, and isn't held: the price can move before a real sale. A token can also change its rules after this, and a hostile one can tell a simulation from a real sale." +
        (skipped.length ? ` ${skippedText(skipped)}` : ""),
      ...(stock && !stock.middle ? { eligibility: ELIGIBILITY } : {}),
      disclaimer: "Data, not financial advice.",
    },
  };
}

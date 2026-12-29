// Trade Check: one call that checks a trade and hands back its unsigned transactions, for a buy or a sale. Served by trade-check.js.
//
// It puts together what already exists. A buy: Safe Swap's three checks on the token (swap.js), the best of KyberSwap's route
// and the token's own pools (_depth.js, _orders.js), then a run of the exact transactions from the buyer's wallet, and a second
// run in which everything bought is sold right back. A sale: Sell Check (_sellcheck.js), then the same choice and the same run.
//
// What holds for every answer:
//   - Transactions are handed out only as they were run: the calls simulated and the calls returned are the same objects.
//   - They pay the wallet asked about, carry a minimum the chain enforces, and approve the exact amount (unless the token refuses
//     anything but an unlimited one, which is said). They also carry a deadline, except on the launch curve, which takes none.
//   - A buy that any check stops has no transactions. A sale is only held back when it would fail: leaving a risky token must
//     always be possible, so a sale that couldn't be run is still handed out, and says so.
// Nothing is signed or sent here, and no key is ever asked for.

import { decodeFunctionData, parseAbi, toFunctionSelector } from "viem";
import { amountOf, ELIGIBILITY, leftOut, quoterFor, readToken, units } from "./_depth.js";
import { balanceOf, checkExit, DEFAULT_MAX_COST_PCT, heldTo, marketFor, skippedText, verdictOf } from "./_sellcheck.js";
import { CHAINS, codeClient, erc20, ethUsd, USDG } from "./_lib.js";
import { APPROVALS, buyCalls, saleCalls, takesEth } from "./_orders.js";
import { ETH, fetchPairs } from "./_pools.js";
import { CannotSimulate, decodeRevert, inTime, PERMIT2, simulate } from "./_preview.js";
import { iso } from "./_smprofile.js";
import { readReferences } from "./_smstocks.js";
import { stockTokens } from "./_stocks.js";
import { assessToken, CHAIN_ID, CHECKS_RETRY_SEC, KyberError, level, makeSwap, NATIVE, route, runChecks, verdictOf as swapVerdict } from "./swap.js";

export const DEADLINE_SEC = 120; // the transactions revert on chain after this
export const MIN_USD = 1;
export const MAX_USD = 50_000;
const POOLS_TRIED = 3;
const TAKEN_WARN_PCT = 0.5;
const REFERENCE_WARN_PCT = 2; // a Stock Token's price against its share's
const MISSED_WARN = 0.5;
const OWN_MONEY = 0.5; // under this share of what comes back was there before the buy
const KYBER_MS = 12_000;
const LIST_MS = 3_000;
const RUN_MS = 12_000; // for one way of trading, every pool it tries included
const ALL_MS = 21_000; // for the whole answer, like Safe Swap's checks: the gateway waits 25 s
const TIE = 1.002; // under 0.2% apart, the way with fewer transactions to sign
const GAS_ROOM = 130n; // percent of the gas used in the run, as each transaction's limit

const CURVE_DONE = toFunctionSelector("CurveGraduated()");
const CURVE_CALLS = new Set(["buy(uint256,uint256,address)", "sell(uint256,uint256,address)"].map((f) => toFunctionSelector(f)));
const abi = parseAbi([
  "function approve(address spender, uint256 amount) returns (bool)",
  "function allowance(address owner, address spender) view returns (uint256)",
]);
const permit2Abi = parseAbi([
  "function approve(address token, address spender, uint160 amount, uint48 expiration)",
  "function allowance(address owner, address token, address spender) view returns (uint160 amount, uint48 expiration, uint48 nonce)",
]);

const round = (n, d) => (n === null || n === undefined || !Number.isFinite(n) ? null : Number(n.toFixed(d)));
const sig = (n, d = 8) => (n === null || n === undefined || !Number.isFinite(n) ? null : Number(n.toPrecision(d)));
const lossPct = (worth, got) => round(Math.max(0, (1 - got / worth) * 100), 2);
const refuse = (status, error, message, more = {}) => ({ status, body: { error, message, ...more } });
const unavailable = (message) => refuse(503, "source_unavailable", message);
const within = (promise, ms, other) => Promise.race([promise, new Promise((resolve) => setTimeout(() => resolve(other), ms).unref?.())]);
const less = (amount, bps) => (amount * BigInt(10_000 - bps)) / 10_000n;
const nameOf = (currency) => (currency === USDG ? "USDG" : "ETH");
const decimalsOf = (currency) => (currency === USDG ? 6 : 18);
/** What is left of `ms` for a step, within the time of the whole answer. */
const clock = (began = Date.now()) => (ms) => Math.max(1_000, Math.min(ms, ALL_MS - (Date.now() - began)));
const slow = { status: "unread", why: "It took too long." };
const UNREAD = { status: "unread", why: "Its own pools couldn't be read." };
const quiet = (what, e) => console.error(`trade check, ${what}:`, e?.shortMessage ?? e?.name ?? "error"); // never the RPC's address

// ---------------------------------------------------------------- running calls

/**
 * The calls, run from the wallet at the block everything else was read at: { status: "ok", spent, received, gas: [units], baseFee }, { status:
 * "reverts", at, reason, error } or { status: "unread", why }. `spent` and `received` are the wallet's own balances before and after.
 */
export async function runCalls({ request, wallet, calls, gives, gets }) {
  try {
    const r = await inTime(() => simulate(request, { from: wallet, calls, reads: () => [balanceOf(gives, wallet), balanceOf(gets, wallet)] }));
    const at = r.calls.findIndex((c) => !c.ok);
    if (at >= 0) {
      const { error } = r.calls[at];
      const why = decodeRevert(error?.data);
      return { status: "reverts", at, reason: why.reason, error: why.error ?? why.selector ?? null, curveDone: String(error?.data ?? "").startsWith(CURVE_DONE) };
    }
    const [had, has, before, after] = [r.before[0], r.after[0], r.before[1], r.after[1]].map((x) => (x ? BigInt(x) : null));
    if ([had, has, before, after].includes(null)) return { status: "unread", why: "The wallet's balances couldn't be read around the trade." };
    return { status: "ok", spent: had - has, received: after - before, gas: r.calls.map((c) => c.gasUsed), baseFee: r.block.baseFee };
  } catch (e) {
    if (!(e instanceof CannotSimulate)) quiet("simulator", e);
    return { status: "unread", why: e instanceof CannotSimulate ? e.message : "The simulator didn't answer." };
  }
}

/** The calls without the approvals already in force for `amount`, so nobody signs one for nothing. The swap is the last call. */
export async function withoutStanding(calls, { client, wallet, block, amount, deadline }) {
  const at = { blockNumber: block };
  const standing = async (c) => {
    try {
      if (c.to === PERMIT2) {
        const [token, spender] = decodeFunctionData({ abi: permit2Abi, data: c.data }).args;
        const [allowed, expiration] = await client.readContract({ address: PERMIT2, abi: permit2Abi, functionName: "allowance", args: [wallet, token, spender], ...at });
        return BigInt(allowed) >= amount && BigInt(expiration) >= deadline;
      }
      // An approval put back to zero goes with the one that follows it: both are needed, or neither.
      const [spender] = decodeFunctionData({ abi, data: c.data }).args;
      return BigInt(await client.readContract({ address: c.to, abi, functionName: "allowance", args: [wallet, spender], ...at })) >= amount;
    } catch {
      return false; // couldn't tell: approving again does no harm
    }
  };
  const done = await Promise.all(calls.slice(0, -1).map(standing));
  return [...calls.slice(0, -1).filter((_, i) => !done[i]), calls.at(-1)];
}

/** KyberSwap's swap as calls, checked against the route it was quoted at: { status: "ok", calls, expected, min }, { status: "none", why } when
 * there is no route, or { status: "unread", why }. */
export async function kyberWay({ from, to, amount, wallet, slippageBps, client }) {
  const [tokenIn, tokenOut] = [from, to].map((a) => (a === ETH ? NATIVE : a));
  try {
    const r = await route(tokenIn, tokenOut, amount, wallet);
    const out = BigInt(r.routeSummary.amountOut);
    if (out <= 0n) return { status: "none", why: "KyberSwap's route returns nothing." };
    const made = await makeSwap({ tokenIn, tokenOut, amountIn: amount.toString(), minOut: less(out, slippageBps).toString(), taker: wallet, verdict: "ok" }, Date.now(), { r, estimate: false, client });
    if (made.status !== 200) return { status: made.body.error === "no_route" || made.body.error === "build_failed" ? "none" : "unread", why: made.body.message };
    const { transactions, expected_out, min_out, deadline } = made.body;
    return { status: "ok", way: "kyberswap", calls: transactions.map((t) => ({ to: t.to, value: BigInt(t.value), data: t.data })), expected: BigInt(expected_out), min: BigInt(min_out), deadline };
  } catch (e) {
    if (e instanceof KyberError) return { status: "none", why: "KyberSwap has no route for this trade." };
    quiet("kyberswap", e);
    return { status: "unread", why: "KyberSwap didn't answer." };
  }
}

/** The better of two ways that were run: what brings more, and under 0.2% apart the one with fewer transactions. Pure. */
export function better(a, b) {
  if (!a || !b) return a ?? b ?? null;
  const [x, y] = [a.usd, b.usd];
  if (x > y * TIE) return a;
  if (y > x * TIE) return b;
  return b.calls.length < a.calls.length ? b : a;
}

/** The transactions for an agent to sign, in order, from the calls that were run. */
export function transactionsOf({ calls, run, wallet }) {
  return calls.map((c, i) => ({
    from: wallet, chainId: CHAIN_ID, to: c.to, data: c.data, value: c.value.toString(),
    gas: run?.gas?.[i] ? ((run.gas[i] * GAS_ROOM) / 100n).toString() : null,
    note: noteOf(c, i === calls.length - 1),
  }));
}

function noteOf(c, last) {
  const what = c.data.slice(0, 10);
  if (what === "0x095ea7b3") {
    const { args } = decodeFunctionData({ abi, data: c.data });
    if (args[1] === 0n) return "Puts an old approval back to zero.";
    return args[1] >= 2n ** 255n
      ? `Approves an unlimited amount for ${args[0]}: this token refuses an exact one. Take it back afterwards if you don't need it.`
      : "Approves the exact amount of this trade.";
  }
  if (c.to === PERMIT2) return "Lets Uniswap's router take the exact amount, until the deadline.";
  if (CURVE_CALLS.has(what)) return `The trade. It reverts on chain if less than the minimum would arrive. The launch curve takes no deadline, so don't send it after expires_at.`;
  return last ? "The trade. It reverts on chain after the deadline, or if less than the minimum would arrive." : "The first of two trades. It reverts on chain after the deadline, or if less than its minimum would arrive.";
}

/** What sending them would cost, and whether the wallet can pay it: { units, eth, usd, enough }. Pure. */
export function gasOf(run, { ethLeft, ethPrice }) {
  if (run?.status !== "ok" || run.baseFee === null || run.baseFee === undefined) return null;
  const used = run.gas.reduce((s, g) => s + g, 0n);
  const wei = used * run.baseFee;
  return { units: Number(used), eth: sig(amountOf(wei, 18), 4), usd: ethPrice ? sig(amountOf(wei, 18) * ethPrice, 3) : null, wallet_can_pay: ethLeft >= (wei * 3n) / 2n };
}

const checklist = () => {
  const out = [];
  return { out, add: (code, status, text, more) => out.push({ code, status, text, ...more }) };
};
const gasCheck = (add, gas) => {
  if (gas && !gas.wallet_can_pay) add("gas", "warn", `This wallet may not have enough ETH left for the network fee, about ${gas.eth} ETH. Leave a little ETH in it.`);
};

// ---------------------------------------------------------------- buying

/** The pool a buy has to be able to go back to: the one it was bought in. Through KyberSwap, the token's own pool that would have sold
 * it the same way, and none when that pool refused the buy too: then it may only deal with a router of its own. Pure. */
export const homePool = (chosen, direct) => chosen.pool ?? (direct?.run?.status === "ok" ? direct.pool : null);

/** The checks on a buy, in the order an agent should read them. Pure. */
export function buyChecks({ assessed, reference, chosen, taken, back, lostPct, roundTripPct, maxCostPct, gas, disagree, missed, snipeBps, symbol }) {
  const { out, add } = checklist();
  if (assessed) {
    const v = swapVerdict(assessed.flags);
    const text = assessed.flags.map((f) => f.message).join(" ");
    if (v === "block") add("token", "stop", text, { flags: assessed.flags });
    else if (v === "caution") add("token", "warn", text, { flags: assessed.flags });
    else add("token", "ok", text || "Its holders, its creator and its launch show no scam pattern. That isn't proof that it is safe.", { flags: assessed.flags });
  }
  if (reference) {
    const beside = reference.pct === null ? "" : reference.pct < 0 ? `${-reference.pct}% under` : `${reference.pct}% above`;
    if (reference.pct === null) add("reference", "unknown", "The share's own price couldn't be read, so whether this Stock Token is fairly priced isn't known.");
    else if (reference.stale) add("reference", "warn", `The share's price is old: ${reference.at ? `it last moved on ${new Date(reference.at * 1000).toISOString().slice(0, 16).replace("T", " at ")} UTC` : "US trading is closed"}. This Stock Token trades ${beside} it, and whether that is a fair price now isn't known.`);
    else if (reference.pct > REFERENCE_WARN_PCT) add("reference", "warn", `This Stock Token trades ${reference.pct}% above the share's reference price.`);
    else add("reference", "ok", reference.pct < 0 ? `This Stock Token trades ${-reference.pct}% under the share's reference price.` : `This Stock Token trades within ${REFERENCE_WARN_PCT}% of the share's reference price.`);
  }
  if (!chosen.run || chosen.run.status !== "ok") {
    add("buy", "stop", `The buy reverts from this wallet. ${chosen.run?.reason ?? ""}`.trim(), { error: chosen.run?.error ?? null });
    return out;
  }
  add("buy", "ok", "The transactions were run from this wallet and went through.");
  const kyber = chosen.way === "kyberswap";
  if (taken > TAKEN_WARN_PCT) add("token_tax", "warn", `${taken}% less arrives than ${kyber ? "KyberSwap quoted: the token keeps a part when it is bought, or the price has moved" : "the pool gives: the token keeps a part when it is bought"}.`);
  else add("token_tax", "ok", `What arrives is what ${kyber ? "KyberSwap quoted" : "the pool gives"}: the token keeps nothing.`);

  if (back.status === "ok" && back.trap) add("way_out", "warn", "The pool it is bought in refuses to take it back. Another one takes it, at the loss round_trip says.");
  else if (back.status === "ok") add("way_out", "ok", `Everything bought was sold right back in the same run, and it went through.`);
  else if (back.status === "unread") add("way_out", "unknown", `Selling it back couldn't be run, so whether this token lets you out isn't known. ${back.why}`);
  else if (back.curveDone) add("way_out", "warn", "This buy takes the last tokens of the launch curve. Selling stops there until its Uniswap pool opens, usually within minutes.");
  else if (back.open) add("way_out", "warn", `Selling it back reverts, in a pool that runs code of its own and may take another route. ${back.reason}`, { error: back.error });
  else add("way_out", "stop", `Selling it back reverts: you might not be able to get out. ${back.reason} A few honest tokens only refuse a sale in the same block as the buy, and this run can't tell them apart.`, { error: back.error });

  if (back.status === "ok" && back.others !== null && back.others < back.usd * OWN_MONEY) {
    add("exit_money", "warn", `Before this buy, selling these tokens would have brought ${back.others < 0.01 ? "nothing" : `about $${round(back.others, 2)}`}: most of what comes back is the buyer's own money. Whoever sells first takes it. That is usual in the first minutes of a launch, and a bad sign later.`);
  }

  if (snipeBps > 0) add("snipe_tax", "warn", `The launchpad takes ${snipeBps / 100}% of a buy right now: its opening tax, which falls to nothing within seconds of the launch.`);
  const cost = `This buy loses ${lostPct}% of its value at the current price, fees included.`;
  // Selling it straight back can look fine here and prove nothing: in a pool with no money in it, what comes back is the buyer's own.
  // On Dec 25, 2026, a $31 buy of 2 tokens out of 40 paid thousands of times the price, "lost" 1.1% on a round trip, and came back as $0
  // once one holder had sold in between.
  if (level(lostPct, "priceImpact") === "block") add("cost", "stop", `${cost} The pool is too small for it: whoever sells next takes the difference. Try a smaller amount.`);
  else if (lostPct > maxCostPct) add("cost", "warn", `${cost} Your limit is ${maxCostPct}%.`);
  else add("cost", "ok", cost);
  if (back.status === "ok") {
    const lvl = level(roundTripPct, "roundTripLoss");
    const text = `Buying ${symbol} then selling it right away would lose ${roundTripPct}%.`;
    add("round_trip", lvl === "block" ? "stop" : lvl === "caution" ? "warn" : "ok", text);
  }
  // A Stock Token's price is held to the share's, so trading elsewhere leaves nothing open once the way in and out were run at a fair price.
  const sound = reference && reference.pct !== null && !reference.stale && Math.abs(reference.pct) <= REFERENCE_WARN_PCT && back.status === "ok" && !back.trap && lostPct <= maxCostPct && level(roundTripPct, "roundTripLoss") === null;
  if (missed?.share > MISSED_WARN && sound) add("other_pools", "ok", `${Math.round(missed.share * 100)}% of its trading today is in pools that aren't read here${missed.dexes.length ? ` (${missed.dexes.join(", ")})` : ""}. The buy and the sale back were run, and the price is close to the share's, so nothing hangs on them.`);
  else if (missed?.share > MISSED_WARN) add("other_pools", "unknown", `${Math.round(missed.share * 100)}% of this token's trading today is in pools that couldn't be read here${missed.dexes.length ? ` (${missed.dexes.join(", ")})` : ""}, so its price here may be off.`);
  if (disagree) add("pools_disagree", "warn", "This token's deepest pools show prices more than 2% apart, so its current price is uncertain.");
  gasCheck(add, gas);
  return out;
}

/** One pool's answer to selling it all back right after the buy: runCalls's, with `pool` and whether its own code may be what refused. */
async function backThrough(pool, { request, wallet, token, calls, received, saleOf }) {
  let first = null;
  for (const approval of APPROVALS) {
    const sale = saleOf(token.address, pool, received, wallet, approval);
    const r = await runCalls({ request, wallet, calls: [...calls, ...sale], gives: token.address, gets: pool.quote });
    if (r.status !== "reverts") return { ...r, pool };
    if (r.at < calls.length) return { status: "unread", why: "The buy didn't go through again.", pool };
    // Another way to approve is tried only when the approval is what was refused.
    const swap = r.at === calls.length + sale.length - 1;
    if (swap) return { ...r, pool, open: Boolean(pool.hook) && !pool.launchpad };
    first ??= { ...r, pool, open: false };
  }
  return first;
}

/**
 * The pools to try a buy in, best quote first: [{ pool, out }]. One whose hook isn't the launchpad's comes after all the others, however well
 * it quotes, unless it is the token's main pool: its code can change what a trade does. On Dec 27, 2026 a pool with no liquidity of its own,
 * behind an unverified and upgradeable hook, quoted CARD exactly as the main pool did and was picked. Equal quotes keep the pools' order, the
 * deepest first. Pure.
 */
export function buyOrder(pools, outs, main) {
  const aside = (p) => Number(Boolean(p.hook) && !p.launchpad && p !== main);
  return pools
    .map((pool, i) => ({ pool, out: outs[i] ?? null }))
    .filter((a) => a.out !== null)
    .sort((a, b) => aside(a.pool) - aside(b.pool) || (b.out > a.out ? 1 : b.out < a.out ? -1 : 0));
}

/**
 * Everything bought, sold back right after the buy, in the pool it was bought in and in those that quote best: the one that brings the
 * most, with `usd`, and `others`, what they would have brought before it. The pool bought in always counts, though it may quote nothing beforehand: the buy is what puts money in it.
 * `saleOf` makes the sale's calls, for a chain with other exchanges (_basepools.js).
 */
export async function soldBack({ request, wallet, token, calls, run, paid, pools, bought, quoteMany, inUsd, saleOf = saleCalls }) {
  const { received, spent } = run;
  const asks = pools.map((pool) => ({ pool, side: "sell", amountIn: received }));
  let quoted = true;
  const outs = await quoteMany(asks).catch((e) => (quiet("quotes", e), (quoted = false), asks.map(() => null)));
  // What the same tokens would have brought before this buy: the money of others that is there to sell into.
  const others = quoted ? Math.max(0, ...asks.map((a, i) => (outs[i] === null ? 0 : inUsd(outs[i], a.pool)))) : null;
  const order = asks.map((a, i) => ({ pool: a.pool, usd: outs[i] === null ? null : inUsd(outs[i], a.pool) })).filter((a) => a.usd !== null && a.pool !== bought).sort((a, b) => b.usd - a.usd).map((a) => a.pool);
  // One that quotes nothing back is tried last, and says why.
  const mute = pools.filter((p) => p !== bought && !order.includes(p));
  const tried = [...(bought ? [bought] : []), ...order, ...mute].slice(0, POOLS_TRIED);
  if (!tried.length) return { status: "unread", why: "None of its pools could be read." };
  const all = await Promise.all(tried.map((pool) => backThrough(pool, { request, wallet, token, calls, received, saleOf })));
  const ran = all.filter((r) => r.status === "ok");
  // Paid back in what the buy was paid with, that balance moved twice: the price paid is added back.
  const usd = (r) => inUsd(r.pool.quote === paid ? r.received + spent : r.received, r.pool);
  // The pool it was bought in, by the same router, refusing to take it back is the trap itself: on Dec 25, 2026, 5 of 40 tokens trading
  // in v4 pools against ETH did that, and still did an hour later on a copy of the chain. Its own code is no excuse there.
  const trap = bought && all[0].status === "reverts" && !all[0].curveDone ? { ...all[0], open: false } : null;
  if (ran.length) return { ...ran.map((r) => ({ ...r, usd: usd(r) })).sort((a, b) => b.usd - a.usd)[0], trap: Boolean(trap), others };
  // Elsewhere, one that couldn't be run leaves it open, and so does a pool whose own code may be what refused.
  return trap ?? all.find((r) => r.status === "unread") ?? all.find((r) => r.curveDone || r.open) ?? all[0];
}

/**
 * A buy, run in every way it can be made, and everything it brings sold right back: { both, chosen, back }. `both` is the token's own pools and KyberSwap,
 * `chosen` the better one that went through, or null, and `back` is soldBack's answer. `pools` are marketFor's. `only` names the way to take
 * whenever it went through, for whoever can only trade that way. Shared with _roundtrip.js, which runs it from a made-up wallet.
 */
export async function tradeOf({ client, token, request = heldTo(client, token.block), pools, paid, amount, wallet, slippageBps, only = null, kyberFor = kyberWay, left = clock(), now = Date.now }) {
  const symbol = token.symbol ?? "this token";
  const quoteMany = quoterFor(token, client);
  const deadline = Math.floor(now() / 1000) + DEADLINE_SEC;
  const inUsd = (raw, pool) => amountOf(raw, pool.quoteDecimals) * pool.quoteUsd;
  const price = pools[0].priceUsd;
  const worth = (raw) => amountOf(raw, token.decimals) * price;
  const runBuy = async (way) => {
    let run = await runCalls({ request, wallet, calls: way.calls, gives: paid, gets: token.address });
    if (run.status === "ok" && run.received <= 0n) run = { status: "reverts", at: null, reason: "It goes through, but no tokens arrive in this wallet.", error: null };
    return { ...way, run, usd: run.status === "ok" ? worth(run.received) : 0 };
  };
  const direct = async () => {
    const asks = pools.filter((p) => (paid === ETH ? takesEth(p) : p.quote === USDG)).map((pool) => ({ pool, side: "buy", amountIn: amount }));
    const outs = await quoteMany(asks);
    const order = buyOrder(asks.map((a) => a.pool), outs, pools[0]).slice(0, POOLS_TRIED);
    if (!order.length) return { status: "none", why: `None of ${symbol}'s own pools takes ${nameOf(paid)} for this much.` };
    let first = null;
    for (const { pool, out } of order) {
      const asking = async (min) => ({ status: "ok", way: "direct", pool, expected: out, min, deadline, calls: await withoutStanding(buyCalls(token.address, pool, amount, wallet, { inEth: paid === ETH, min, deadline: BigInt(deadline) }), { client, wallet, block: token.block, amount, deadline: BigInt(deadline) }) });
      let r = await runBuy(await asking(less(out, slippageBps)));
      // In a v2 pool the router counts what reaches the wallet, so a token that keeps a part never brings what the pool quotes: what a run
      // without a minimum brings is what the minimum is taken from.
      if (r.run.status === "reverts" && pool.version === "v2") {
        const free = await runBuy(await asking(0n));
        if (free.run.status === "ok") r = { ...(await runBuy(await asking(less(free.run.received, slippageBps)))), net: true };
      }
      if (r.run.status === "ok") return r;
      first ??= r;
    }
    return first;
  };
  const kyber = async () => {
    const k = await kyberFor({ from: paid, to: token.address, amount, wallet, slippageBps, client });
    return k.status === "ok" ? runBuy(k) : k;
  };
  const both = await Promise.all([within(direct().catch((e) => (quiet("own pools", e), UNREAD)), left(RUN_MS), slow), within(kyber(), left(KYBER_MS), slow)]);
  const ran = both.filter((w) => w.run?.status === "ok");
  const chosen = ran.find((w) => w.way === only) ?? better(ran[0], ran[1]);
  if (!chosen) return { both };
  // Bought through KyberSwap, the pool to come back to is still the one that would have sold it: a pool that takes its own buyers'
  // money and keeps it does so whoever routed them there.
  const back = await within(soldBack({ request, wallet, token, calls: chosen.calls, run: chosen.run, paid, pools, bought: homePool(chosen, both[0]), quoteMany, inUsd }), left(RUN_MS), slow);
  return { both, chosen, back };
}

/** Checks a buy and prepares it: { status, body, retryAfter? }. `asked`: { token, wallet, usd, pay ("auto", "eth", "usdg"), slippageBps,
 * maxCostPct }. The readers are arguments so the tests can stand in for the outside. */
export async function prepareBuy({ token: address, wallet, usd, pay = "auto", slippageBps = 100, maxCostPct = DEFAULT_MAX_COST_PCT }, deps = {}) {
  const { client = codeClient(CHAINS.robinhood), pairsOf = fetchPairs, ethPriceOf = ethUsd, checksFor = runChecks, kyberFor = kyberWay, stockDeps = {}, now = Date.now } = deps;
  const { list = stockTokens, referencesOf = readReferences } = stockDeps;
  const left = clock();
  const stocks = await within(list().catch(() => null), LIST_MS, null);
  const stock = stocks?.byAddress.get(address) ?? null;
  // The slowest part, and it needs nothing else: started first.
  const checking = stock ? null : Promise.resolve(checksFor(address)).catch((e) => (quiet("token checks", e), { broke: true }));

  const [pairs, ethPrice, token] = await Promise.all([pairsOf(address), ethPriceOf().catch(() => null), readToken(address, client)]);
  if (!token) return refuse(404, "not_found", "No token found at this address on Robinhood Chain.");
  if (!ethPrice) return unavailable("Couldn't read the ETH price right now. Try again in a moment.");
  const at = { blockNumber: token.block };
  const [market, eth, usdg] = await Promise.all([
    marketFor(token, { pairs, ethPrice, client, stockDeps }),
    client.getBalance({ address: wallet, ...at }).then(BigInt),
    client.readContract({ address: USDG, abi: erc20, functionName: "balanceOf", args: [wallet], ...at }).then(BigInt),
  ]);
  if (market.refusal) return market.refusal;
  const { pools, listed, skipped } = market;
  const symbol = token.symbol ?? "this token";

  // Paid in what its deepest pool takes, when the wallet has enough of it, and otherwise in the other.
  const ways = pay === "auto" ? (pools[0].quote === USDG ? [USDG, ETH] : [ETH, USDG]) : [pay === "usdg" ? USDG : ETH];
  const needs = (currency) => (currency === USDG ? units(usd, 6) : units(usd / ethPrice, 18));
  const paid = ways.find((c) => (c === USDG ? usdg : eth) >= needs(c));
  if (!paid) return refuse(400, "balance_too_low", `This wallet holds ${sig(amountOf(eth, 18), 6)} ETH and ${round(amountOf(usdg, 6), 2)} USDG, less than $${usd}${pay === "auto" ? " of either" : ` in ${nameOf(ways[0])}`}.`);
  const amount = needs(paid);

  const price = pools[0].priceUsd;
  const worth = (raw) => amountOf(raw, token.decimals) * price;
  const trading = tradeOf({ client, token, pools, paid, amount, wallet, slippageBps, kyberFor, left, now });
  const [traded, checks, references] = await Promise.all([trading, checking && within(checking, left(ALL_MS), { late: true }), stock ? referencesOf([{ address, symbol: stock.symbol }], { client }).catch(() => new Map()) : null]);

  if (checks?.late) return { ...refuse(503, "checks_slow", "The token checks are taking longer than usual. Try again in a minute: they'll be ready.", { retry_after_seconds: CHECKS_RETRY_SEC }), retryAfter: CHECKS_RETRY_SEC };
  const assessed = stock ? null : checks.broke ? { failed: "token" } : assessToken(checks, now(), stocks);
  if (assessed?.notFound) return refuse(404, "not_found", "No token found at this address on Robinhood Chain.");
  if (assessed?.failed) return refuse(503, "checks_failed", `The ${assessed.failed} check couldn't run right now, and a buy isn't prepared unchecked. Try again shortly.`);

  const { both, back } = traded;
  let { chosen } = traded;
  if (!chosen) {
    const failed = both.find((w) => w.run?.status === "reverts");
    if (both.some((w) => w.status === "unread" || w.run?.status === "unread")) return unavailable("Couldn't run this buy right now, and a buy isn't prepared without a run. Try again in a moment.");
    if (!failed) return refuse(404, "no_route", `No way was found to buy ${symbol} with ${nameOf(paid)}. ${both[0].why} ${both[1].why}${pay !== "auto" ? "" : ` Try pay=${paid === ETH ? "usdg" : "eth"}.`}`.trim());
    chosen = failed;
  }
  const { run } = chosen;
  const ok = run.status === "ok";
  const got = ok ? amountOf(run.received, token.decimals) : null;
  const backUsd = ok && back.status === "ok" ? back.usd : null;
  const gas = ok ? gasOf(run, { ethLeft: paid === ETH ? eth - amount : eth, ethPrice }) : null;
  const share = stock ? references.get(address) : null;
  const reference = stock ? { pct: share?.usd > 0 ? round((price / share.usd - 1) * 100, 2) : null, stale: share?.stale ?? false, at: share?.at ?? null } : null;
  const lostPct = ok ? lossPct(usd, worth(run.received)) : null;
  const roundTripPct = backUsd === null ? null : lossPct(usd, backUsd);
  const list_ = buyChecks({
    assessed, reference, chosen, symbol, back, maxCostPct, gas,
    taken: ok ? lossPct(Number(chosen.expected), Number(run.received)) : null,
    lostPct, roundTripPct,
    disagree: pools.slice(1).some((x) => x.active && (x.exitLiquidityUsd ?? 0) >= 1_000 && Math.abs(x.priceUsd / price - 1) > 0.02),
    missed: leftOut(listed, pools), snipeBps: ok ? (chosen.pool?.curve?.snipeBps ?? 0) : 0,
  });
  const verdict = verdictOf(list_);
  return {
    status: 200,
    body: {
      side: "buy", token: { address, symbol: token.symbol, name: token.name, decimals: token.decimals },
      ...head({ token, wallet, verdict, checks: list_ }),
      price_usd: sig(price),
      pays: { amount: sig(amountOf(amount, decimalsOf(paid)), 10), in: nameOf(paid), usd },
      receives: ok ? { amount: sig(got, 10), usd: round(got * price, 2), at_least: sig(amountOf(leastOf(chosen), token.decimals), 10), lost_pct: lostPct } : null,
      sold_back: backUsd === null ? null : { usd: round(backUsd, 2), lost_pct: roundTripPct, pool: back.pool.id },
      ...tail({ chosen, verdict, run, wallet, gas }),
      checks: list_,
      token_report: assessed?.reports ?? null,
      next: { api: "trade-check", path: `/trade/sell/${address}?wallet=${wallet}`, what: "The same call for the way out, once you hold it." },
      note: `${{ clear: "None of these checks found anything. That says the buy would work now and could be sold back now, not that the token is a good buy.", look_first: "Read the checks marked warn or unknown first.", blocked: "Nothing was prepared: read the checks marked stop." }[verdict]} ${NOTE}${skipped.length ? ` ${skippedText(skipped)}` : ""}`,
      ...(stock ? { eligibility: ELIGIBILITY } : {}),
      disclaimer: "Data, not financial advice.",
    },
  };
}

/** The least that can arrive. The chain holds the pool to the minimum, and a token with a tax then keeps its part of that,
 * unless the minimum is already what reaches the wallet (`net`). Pure. */
export const leastOf = ({ min, expected, run, net = false }) => (!net && run.received < expected ? (min * run.received) / expected : min);

const NOTE = "Nothing is signed or sent: check the addresses, then sign in order and wait for each to confirm. The price isn't held: under the minimum the trade reverts instead, and after expires_at ask again. A token can change its rules at any time, and a hostile one can tell a simulation from a real trade.";

const head = ({ token, wallet, verdict, checks }) => ({
  chain: "robinhood", chain_id: CHAIN_ID, block: Number(token.block), as_of: iso(token.blockTime), wallet, verdict,
  why: checks.filter((c) => ["stop", "warn", "unknown"].includes(c.status)).map((c) => c.code),
});

const tail = ({ chosen, verdict, run, wallet, gas }) => {
  const go = verdict !== "blocked" && chosen;
  return {
    route: chosen ? { through: chosen.way === "kyberswap" ? "KyberSwap" : chosen.pool.version === "curve" ? "the launch curve" : "Uniswap", contract: chosen.calls.at(-1).to, ...(chosen.pool ? { pool: chosen.pool.id } : {}) } : null,
    transactions: go ? transactionsOf({ calls: chosen.calls, run, wallet }) : [],
    send_in_order: true,
    expires_at: go ? chosen.deadline : null,
    gas,
  };
};

// ---------------------------------------------------------------- selling

/** Sell Check's checks, told of the transactions that are handed out: which may go another way than the one it ran. Pure. */
export function saleChecks(checks, { chosen, unrun, lostPct, maxCostPct, gas, kept, whole = true, unasked = false }) {
  const { out, add } = checklist();
  const kyber = chosen?.way === "kyberswap";
  const ran = chosen?.run?.status === "ok";
  for (const c of checks) {
    if (c.code === "sale" && ran) add("sale", "ok", "The transactions were run from this wallet and went through.");
    else if (c.code === "sale" && unrun) add("sale", "unknown", `These transactions couldn't be run first, so whether they go through isn't known. ${unrun}`);
    else if (c.code === "sale" && c.status === "warn") add("sale", "stop", `${c.text.replace(/ This pool runs code of its own.*$/s, "")} ${unasked ? "KyberSwap couldn't be tried: ask again in a moment." : "KyberSwap has no way that works either."}`, { error: c.error ?? null });
    else if (c.code === "size" && c.status === "stop" && unrun && kyber) add("size", "unknown", "No pool quoted here can pay for this much at once. KyberSwap says it can, through several, and that couldn't be run.");
    else if (c.code === "sale" && c.status === "ok" && whole) add("sale", "stop", "The sale doesn't go through with a minimum and a deadline. Try again: the price may have moved.");
    // KyberSwap pays in USDG or ETH, so there is no Stock Token left to sell on.
    else if (c.code === "stock_token" && kyber && ran) continue;
    else if (c.code === "size" && ran) {
      const text = `This sale loses ${lostPct}% of its value at the current price, fees included.`;
      add("size", lostPct > maxCostPct ? "warn" : "ok", lostPct > maxCostPct ? `${text} Your limit is ${maxCostPct}%.` : text);
    } else if (c.code === "token_tax" && c.status === "skipped" && kyber && ran) add("token_tax", "unknown", "The token's own pools refused the sale, so what it keeps couldn't be measured.");
    else out.push(c);
  }
  if (kept) add("leftover", "ok", `About ${kept.pct}% of the ${kept.symbol} stays in the wallet: the second sale is for the least the first one can bring.`);
  gasCheck(add, gas);
  return out;
}

/** What a pool's quote comes to once the token has kept its part, as measured in the pool that was run: null when it wasn't. Pure. */
export const afterTax = (out, takenPct) => (out * BigInt(Math.round((100 - (takenPct ?? 0)) * 100))) / 10_000n;

/** Checks a sale and prepares it: { status, body }. `asked`: { token, wallet, pct, amount, receive ("auto", "eth", "usdg"), slippageBps,
 * maxCostPct }. Same readers as Sell Check's. */
export async function prepareSale({ token: address, wallet, pct = 100, amount = null, receive = "auto", slippageBps = 100, maxCostPct = DEFAULT_MAX_COST_PCT }, deps = {}) {
  const { client = codeClient(CHAINS.robinhood), kyberFor = kyberWay, now = Date.now } = deps;
  const wanted = { eth: ETH, usdg: USDG }[receive] ?? null;
  const left = clock();
  const settled = (pool) => (takesEth(pool) ? ETH : USDG);
  const alongside = async ({ token, amount: raw, pools }) => {
    const to = wanted ?? settled(pools[0]);
    return { to, ...(await within(kyberFor({ from: token.address, to, amount: raw, wallet, slippageBps, client }), left(KYBER_MS), slow)) };
  };
  const exit = await checkExit(address, { wallet, pct, amount, maxCostPct }, { ...deps, client, alongside, routes: false }); // two sales through a token nobody vouches for aren't handed out to sign
  if (exit.status !== 200) return exit;
  const { work, body } = exit;
  const { token, sale, stock, onward, ethPrice, request } = work;
  const deadline = Math.floor(now() / 1000) + DEADLINE_SEC;
  const usdOf = (raw, currency) => (currency === USDG ? amountOf(raw, 6) : amountOf(raw, 18) * ethPrice);
  const run = async (way) => {
    // One that takes too long keeps its transactions: a sale is still handed out, and said not to have been run.
    const r = await within(runCalls({ request, wallet, calls: way.calls, gives: token.address, gets: way.gets }), left(RUN_MS), slow);
    return { ...way, run: r, usd: r.status === "ok" ? (way.gets === stock?.address ? amountOf(r.received, stock.decimals) * stock.usd : usdOf(r.received, way.gets)) : 0 };
  };

  const whole = work.tried.amount === work.amount; // otherwise no pool of its own can pay for all of it, and Sell Check ran a quarter
  /** The way out through the token's own pool, as Sell Check ran it, with a minimum and a deadline. */
  const direct = async () => {
    if (sale.status === "reverts" || (sale.status === "ok" && !whole)) return { status: "none", why: "Its own pools don't take this sale." };
    const fits = (pool) => !wanted || (stock && pool.quote === stock.address) || settled(pool) === wanted;
    const ask = sale.status === "ok" && fits(sale.pool) ? { pool: sale.pool, out: sale.received } : work.asks.filter((a) => fits(a.pool)).map((a) => ({ pool: a.pool, out: afterTax(a.out, work.taken) }))[0];
    if (!ask) return { status: "none", why: `None of its own pools pays in ${nameOf(wanted)} for this much.` };
    const min = less(ask.out, slippageBps);
    const order = { deadline: BigInt(deadline), unwrap: true };
    const trim = (calls, sold) => withoutStanding(calls, { client, wallet, block: token.block, amount: sold, deadline: order.deadline });
    const first = await trim(saleCalls(token.address, ask.pool, work.amount, wallet, sale.approval ?? "exact", { ...order, min }), work.amount);
    const way = { status: "ok", way: "direct", pool: ask.pool, expected: ask.out, deadline };
    if (stock && ask.pool.quote === stock.address) {
      if (onward?.status !== "ok") return { ...way, calls: first, gets: stock.address, min };
      // What the first sale brings isn't known to the unit until it is mined, so the second one sells the least it can be.
      const least = less((onward.received * min) / sale.received, slippageBps);
      const second = await trim(saleCalls(stock.address, onward.pool, min, wallet, "exact", { ...order, min: least }), min);
      return { ...way, calls: [...first, ...second], gets: settled(onward.pool), min: least, kept: { symbol: stock.symbol, pct: slippageBps / 100 } };
    }
    return { ...way, calls: first, gets: takesEth(ask.pool) ? ETH : ask.pool.quote, min };
  };
  const kyber = async () => {
    const k = (await work.beside) ?? slow;
    return k.status === "ok" ? run({ ...k, gets: k.to }) : k;
  };
  const both = await Promise.all([direct().then((d) => (d.status === "ok" && sale.status === "ok" ? run(d) : d)), kyber()]);
  const ran = both.filter((w) => w.run?.status === "ok");
  let chosen = better(ran[0], ran[1]);
  // A way that couldn't be run, and wasn't refused, is handed out all the same, and said.
  const refused = sale.status === "reverts" || !whole || both.some((w) => w.run?.status === "reverts");
  let unrun = null;
  if (!chosen) {
    chosen = both.find((w) => w.status === "ok" && w.run?.status !== "reverts") ?? null;
    if (chosen) unrun = chosen.run?.why ?? sale.why ?? "The simulator didn't answer.";
  }
  if (!chosen && !refused) {
    if (both.some((w) => w.status === "unread")) return unavailable("Couldn't prepare this sale right now. Try again in a moment.");
    else return refuse(404, "no_route", `No way was found to sell it for ${nameOf(wanted ?? ETH)}.${wanted ? " Leave receive out to be paid in what its own pool pays." : ""}`);
  }
  const ok = chosen?.run?.status === "ok";
  const tokens = amountOf(work.amount, token.decimals);
  const worth = tokens * work.price;
  const ethLeft = ok ? await client.getBalance({ address: wallet, blockNumber: token.block }).then(BigInt, () => null) : null;
  const gas = ethLeft === null ? null : gasOf(chosen.run, { ethLeft, ethPrice });
  const paidIn = chosen?.gets === stock?.address ? stock : null;
  const decimals = chosen ? (paidIn ? stock.decimals : decimalsOf(chosen.gets)) : null;
  const lostPct = ok ? lossPct(worth, chosen.usd) : null;
  const checks = saleChecks(body.checks, { chosen, unrun, lostPct, maxCostPct, gas, kept: ok ? chosen.kept : null, whole, unasked: both[1].status === "unread" || both[1].run?.status === "unread" });
  const verdict = verdictOf(checks);
  const { parts, in_parts, holds, price_usd, eligibility } = body;
  return {
    status: 200,
    body: {
      side: "sell", token: body.token,
      ...head({ token, wallet, verdict, checks }),
      holds, price_usd,
      sells: { amount: sig(tokens, 10), usd: round(worth, 2) },
      receives: chosen ? { amount: ok ? sig(amountOf(chosen.run.received, decimals), 10) : null, in: paidIn ? stock.symbol : nameOf(chosen.gets), usd: ok ? round(chosen.usd, 2) : null, at_least: sig(amountOf(chosen.min, decimals), 10), lost_pct: lostPct } : null,
      ...tail({ chosen, verdict, run: chosen?.run, wallet, gas }),
      checks, parts, in_parts,
      note: `${{ clear: "None of these checks found anything. That says the sale would work now at about this price, not whether to sell.", look_first: "Read the checks marked warn or unknown first.", blocked: "This sale would fail as asked, so nothing was prepared: read the checks marked stop." }[verdict]} ${NOTE}${work.skipped.length ? ` ${skippedText(work.skipped)}` : ""}`,
      ...(eligibility ? { eligibility } : {}),
      disclaimer: "Data, not financial advice.",
    },
  };
}

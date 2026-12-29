// Buys and sales as unsigned calls, straight into one of a token's own pools: through Uniswap's Universal Router, or the launch
// curve for a token still on it. Used by Sell Check (_sellcheck.js), which only runs them, and Trade Check (_tradecheck.js), which also
// hands them out. Built here from nothing but the pool that was read on chain, so there is no third party's data to check.
//
// Left as they are, `min` and `deadline` ask for nothing: right for seeing what comes out, never for a transaction to sign. `router` is the same
// router's address on another chain (_basepools.js).

import { encodeAbiParameters, encodeFunctionData, parseAbi } from "viem";
import { WETH } from "./_lib.js";
import { ETH } from "./_pools.js";
import { PERMIT2 } from "./_preview.js";

/** Uniswap's Universal Router 2.1.2 on Robinhood Chain, from Uniswap's own list of deployments. Its verified constructor
 * names the same Permit2, WETH, factories and PoolManager as _pools.js and _lib.js (read Dec 24, 2026). */
export const UNIVERSAL_ROUTER = "0x204faca1764b154221e35c0d20abb3c525710498";
export const FAR = 2n ** 48n - 1n;

const erc20Abi = parseAbi(["function approve(address spender, uint256 amount) returns (bool)"]);
const permit2Abi = parseAbi(["function approve(address token, address spender, uint160 amount, uint48 expiration)"]);
const routerAbi = parseAbi(["function execute(bytes commands, bytes[] inputs, uint256 deadline) payable"]);
const curveAbi = parseAbi([
  "function buy(uint256 quoteIn, uint256 minTokensOut, address recipient) payable returns (uint256 tokensOut)",
  "function sell(uint256 tokensIn, uint256 minQuoteOut, address recipient) returns (uint256 quoteOut)",
]);
// The router's own words for whoever called it, and for itself.
const TO_SENDER = "0x0000000000000000000000000000000000000001";
const TO_ROUTER = "0x0000000000000000000000000000000000000002";
const p = (...types) => types.map((type) => ({ type }));
const KEY = { type: "tuple", components: [{ name: "currency0", type: "address" }, { name: "currency1", type: "address" }, { name: "fee", type: "uint24" }, { name: "tickSpacing", type: "int24" }, { name: "hooks", type: "address" }] };
const EXACT_IN_SINGLE = { type: "tuple", components: [{ name: "poolKey", ...KEY }, { name: "zeroForOne", type: "bool" }, { name: "amountIn", type: "uint128" }, { name: "amountOutMinimum", type: "uint128" }, { name: "minHopPriceX36", type: "uint256" }, { name: "hookData", type: "bytes" }] };
const joined = (parts) => `0x${parts.join("")}`;

/**
 * What the Universal Router is told to swap `amount` of `from` into `to` in one pool: { commands, inputs }. `wrap`: ETH is sent and the
 * pool takes WETH. `unwrap`: the pool pays WETH and ETH is wanted. `refund`: ETH is sent, and what the pool can't take comes back: one that
 * runs out of tokens takes a part of it, and anyone could pick up what is left in the router.
 */
export function swapPlan({ from, to, pool, amount, min = 0n, wrap = false, unwrap = false, refund = false }) {
  const commands = [];
  const inputs = [];
  const add = (command, input) => (commands.push(command), inputs.push(input));
  const payer = !wrap; // whether the sender pays, by Permit2, or the router with what it has just wrapped
  const receiver = unwrap ? TO_ROUTER : TO_SENDER;
  if (wrap) add("0b", encodeAbiParameters(p("address", "uint256"), [TO_ROUTER, amount])); // WRAP_ETH
  if (pool.version === "v4") {
    const swap = encodeAbiParameters([EXACT_IN_SINGLE], [{ poolKey: pool.key, zeroForOne: pool.key.currency0 === from, amountIn: amount, amountOutMinimum: min, minHopPriceX36: 0n, hookData: "0x" }]);
    const settle = payer ? encodeAbiParameters(p("address", "uint256"), [from, amount]) : encodeAbiParameters(p("address", "uint256", "bool"), [from, amount, false]);
    const take = unwrap ? encodeAbiParameters(p("address", "address", "uint256"), [to, TO_ROUTER, 0n]) : encodeAbiParameters(p("address", "uint256"), [to, min]);
    // SWAP_EXACT_IN_SINGLE, then SETTLE_ALL (or SETTLE, paid by the router), then TAKE_ALL (or TAKE, kept by the router)
    add("10", encodeAbiParameters(p("bytes", "bytes[]"), [joined(["06", payer ? "0c" : "0b", unwrap ? "0e" : "0f"]), [swap, settle, take]]));
  } else if (pool.version === "v3") {
    const path = `0x${from.slice(2)}${pool.fee.toString(16).padStart(6, "0")}${to.slice(2)}`;
    add("00", encodeAbiParameters(p("address", "uint256", "uint256", "bytes", "bool", "uint256[]"), [receiver, amount, min, path, payer, []]));
  } else if (pool.version === "v2") {
    add("08", encodeAbiParameters(p("address", "uint256", "uint256", "address[]", "bool", "uint256[]"), [receiver, amount, min, [from, to], payer, []]));
  } else throw new Error(`no plan for a ${pool.version} pool`);
  if (unwrap) add("0c", encodeAbiParameters(p("address", "uint256"), [TO_SENDER, min])); // UNWRAP_WETH
  if (refund && wrap) add("0c", encodeAbiParameters(p("address", "uint256"), [TO_SENDER, 0n]));
  else if (refund) add("04", encodeAbiParameters(p("address", "address", "uint256"), [ETH, TO_SENDER, 0n])); // SWEEP
  return { commands: joined(commands), inputs };
}

/** What the Universal Router is told to sell a token into one of its pools. */
export const routerPlan = (token, pool, amount, more = {}) => swapPlan({ from: token, to: pool.quote, pool, amount, ...more });

/** The ways to approve a sale, in the order they are tried. A few honest tokens refuse the first: some want an old approval put
 * back to zero before a new one, others give Permit2 an unlimited one for good and refuse any other amount. */
export const APPROVALS = ["exact", "unlimited", "from_zero"];

const approveCall = (token, spender, value) => ({ to: token, value: 0n, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [spender, value] }) });
export const approving = (token, spender, amount, approval) =>
  approval === "from_zero" ? [approveCall(token, spender, 0n), approveCall(token, spender, amount)] : [approveCall(token, spender, approval === "unlimited" ? 2n ** 256n - 1n : amount)];
const throughPermit2 = (token, amount, approval, deadline, router) => [
  ...approving(token, PERMIT2, amount, approval),
  // The router may take this much, and only until the deadline.
  { to: PERMIT2, value: 0n, data: encodeFunctionData({ abi: permit2Abi, functionName: "approve", args: [token, router, amount, Number(deadline > FAR ? FAR : deadline)] }) },
];
const execute = ({ commands, inputs }, deadline, router, value = 0n) => ({ to: router, value, data: encodeFunctionData({ abi: routerAbi, functionName: "execute", args: [commands, inputs, deadline] }) });

/** The unsigned calls that sell `amount` of a token into one pool, from `wallet`, the swap last. `unwrap`: a WETH pool pays in ETH. */
export function saleCalls(token, pool, amount, wallet, approval = "exact", { min = 0n, deadline = FAR, unwrap = false, router = UNIVERSAL_ROUTER } = {}) {
  if (pool.version === "curve") return [...approving(token, pool.id, amount, approval), { to: pool.id, value: 0n, data: encodeFunctionData({ abi: curveAbi, functionName: "sell", args: [amount, min, wallet] }) }];
  return [...throughPermit2(token, amount, approval, deadline, router), execute(routerPlan(token, pool, amount, { min, unwrap: unwrap && pool.quote === WETH }), deadline, router)];
}

/** The unsigned calls that spend `amount` of ETH (`inEth`) or of what the pool trades against on a token, for `wallet`, the swap last. `approval` is
 * one of APPROVALS: USDG and the Stock Tokens take the exact one, another token may not. */
export function buyCalls(token, pool, amount, wallet, { inEth = false, min = 0n, deadline = FAR, approval = "exact", router = UNIVERSAL_ROUTER } = {}) {
  const value = inEth ? amount : 0n;
  if (pool.version === "curve") {
    return [...(inEth ? [] : approving(pool.quote, pool.id, amount, approval)), { to: pool.id, value, data: encodeFunctionData({ abi: curveAbi, functionName: "buy", args: [amount, min, wallet] }) }];
  }
  const plan = swapPlan({ from: pool.quote, to: token, pool, amount, min, wrap: inEth && pool.quote === WETH, refund: inEth });
  return [...(inEth ? [] : throughPermit2(pool.quote, amount, approval, deadline, router)), execute(plan, deadline, router, value)];
}

/** Whether a pool can be paid in ETH, whatever it calls it. */
export const takesEth = (pool) => pool.quote === ETH || pool.quote === WETH;

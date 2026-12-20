// What unsigned calls would do if they were sent now: used by Tx Preview (api/preview.js).
//
// The calls run on our RPC with eth_simulateV1, in order, on the state of one block. They run twice: the first run
// says which tokens, approvals and contracts are involved; the second reads the sender's balances and allowances before
// and after, so a balance change is measured, not taken from what a token's events say. Nothing is signed or sent.
//
// The caller can't change the state (no overrides are taken), the calls share a gas cap, and the simulator has 5 seconds.

import { decodeAbiParameters, decodeErrorResult, encodeFunctionData, formatEther, formatUnits, parseAbi, toEventSelector, toFunctionSelector, toHex } from "viem";
import { addr, addressKinds, blocksIn, chainOf, codeClient, ethUsd, short, tokenMeta, TRANSFER, USDG, WETH } from "./_lib.js";
import { isBurnAddress, methodOf, UNLIMITED } from "./_txfacts.js";
import { impostorOf, knownName, shortProfile, UNKNOWN, unknownProfile } from "./_profile.js";
import { stockTokens } from "./_stocks.js";

export const MAX_CALLS = 3;
export const GAS_CAP = 10_000_000n;
export const MAX_DATA_BYTES = 65_536;
export const SIMULATOR_MS = 5_000;
const LOOKUP_MS = 4_000; // for names, verification, ages and prices; past it they're "unknown"
const PRICE_MS = 3_000;
const DAY_S = 86_400;
const MAX_TOKENS = 20; // tokens whose balance is measured
const MAX_APPROVALS = 20; // approvals read and listed
const MAX_CHANGES = 40;
const MAX_TOUCHED = 8;
const MAX_RECIPIENTS = 20;
const MAX_FURTHER = 2; // contracts a further check is named for

// Kestrel, Enclaus's exploit check, as it is listed on Autonomo. It reads verified source on Robinhood Chain.
const KESTREL_CHAIN = "robinhood";
const KESTREL_ABOUT = "Kestrel, by Enclaus, tries exploits against this contract's verified source on a fresh chain. Paid per scan through Autonomo, and a scan that can't run isn't charged. Finding nothing is not proof the contract is safe.";
/** Where Kestrel is listed: KESTREL_CHECK_URL, such as https://autonomo.fun/x/kestrel. Null until it's set, and then
 * no answer names it. */
export function kestrelBase(env = process.env) {
  const url = String(env.KESTREL_CHECK_URL ?? "").trim().replace(/\/+$/, "");
  return /^https:\/\/[\w.-]+(\/[\w./-]*)?$/.test(url) ? url : null;
}
const READ_GAS = "0xf4240"; // 1M for each balance or allowance read, so one token can't use up the others' gas
const MIN_LIQUIDITY_USD = 1_000; // a price only counts from a pool with at least this much USDG, USDC or ETH in it

export const ETH_LOG = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"; // where the simulator reports ETH that moves
export const PERMIT2 = "0x000000000022d473030f116ddee9f6b43ac78ba3";
const MULTICALL3 = "0xca11bde05977b3631167028862be2a173976ca11";
const GAS_ORACLE = "0x420000000000000000000000000000000000000f"; // Base's GasPriceOracle
const USDC_BASE = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const WETH_BASE = "0x4200000000000000000000000000000000000006";
const DOLLARS = { robinhood: USDG, base: USDC_BASE };
const WRAPPED = { robinhood: WETH, base: WETH_BASE };
const MONEY = new Set([USDG, USDC_BASE, WETH, WETH_BASE]);

// ---------------------------------------------------------------- what may be asked

const SECRET = /^(?:v|r|s|yparity|.*(?:sign|private|secret|mnemonic|seed|raw_?tx|raw_?transaction|key).*)$/i;
// Fields a transaction object usually carries. They don't change a preview, so a build from Safe Swap can be passed as it is.
const IGNORED = new Set(["gas", "gasLimit", "gasPrice", "maxFeePerGas", "maxPriorityFeePerGas", "nonce", "type", "note", "from", "chainId"]);
const ADDRESS = /^0x[0-9a-f]{40}$/;
const bad = (message, error = "bad_request") => ({ error, message });
const said = (key) => String(key).replace(/[^\w.-]/g, "?").slice(0, 40);
const UNSIGNED = "Send unsigned calls only: never a key, a signature or a signed transaction.";

function weiOf(value) {
  if (value === undefined || value === null || value === "") return 0n;
  const text = typeof value === "number" && Number.isSafeInteger(value) ? String(value) : value;
  if (typeof text !== "string" || !/^(?:\d{1,39}|0x[0-9a-fA-F]{1,32})$/.test(text)) return null;
  return BigInt(text);
}

/** The request, checked before any work: { chain, from, calls: [{ to, data, value }] }, or { error, message }. */
export function parseRequest(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return bad('Pass { "chain", "from", "calls" } as JSON.');
  for (const key of Object.keys(input)) {
    if (SECRET.test(key)) return bad(UNSIGNED, "unsigned_only");
    if (!["chain", "from", "calls"].includes(key)) return bad(`Unknown field "${said(key)}". A request has chain, from and calls.`);
  }
  if (input.chain !== undefined && typeof input.chain !== "string" && typeof input.chain !== "number") return bad("chain can be robinhood (the default) or base.", "bad_chain");
  const chain = chainOf({ chain: input.chain });
  if (!chain) return bad("chain can be robinhood (the default) or base.", "bad_chain");
  const from = String(input.from ?? "").trim().toLowerCase();
  if (!ADDRESS.test(from)) return bad("from is the address that would send the calls: 0x… (40 hex characters).", "bad_from");
  if (!Array.isArray(input.calls) || input.calls.length < 1 || input.calls.length > MAX_CALLS) return bad(`calls is a list of 1 to ${MAX_CALLS} unsigned calls: [{ "to", "data", "value" }].`, "bad_calls");

  const calls = [];
  for (const [i, call] of input.calls.entries()) {
    const n = `calls[${i}]`;
    if (!call || typeof call !== "object" || Array.isArray(call)) return bad(`${n} must be an unsigned call: { "to", "data", "value" }. ${UNSIGNED}`, "bad_calls");
    for (const key of Object.keys(call)) {
      if (SECRET.test(key)) return bad(UNSIGNED, "unsigned_only");
      if (!["to", "data", "value"].includes(key) && !IGNORED.has(key)) return bad(`Unknown field "${said(key)}" in ${n}. A call has to, data and value.`, "bad_calls");
    }
    const to = String(call.to ?? "").trim().toLowerCase();
    if (!ADDRESS.test(to)) return bad(`${n}.to must be an address. Creating a contract can't be previewed.`, "bad_calls");
    const data = call.data === undefined || call.data === null || call.data === "" ? "0x" : String(call.data).toLowerCase();
    if (!/^0x(?:[0-9a-f]{2})*$/.test(data)) return bad(`${n}.data must be hex: 0x…`, "bad_calls");
    if ((data.length - 2) / 2 > MAX_DATA_BYTES) return bad(`${n}.data is longer than ${MAX_DATA_BYTES} bytes.`, "bad_calls");
    const value = weiOf(call.value);
    if (value === null) return bad(`${n}.value is the ETH to send, in wei: "0" or "1000000000000000".`, "bad_calls");
    if (call.from !== undefined && String(call.from).toLowerCase() !== from) return bad(`${n}.from isn't the request's from. Every call is sent by the same address.`, "bad_calls");
    if (call.chainId !== undefined && Number(call.chainId) !== chain.id) return bad(`${n}.chainId isn't ${chain.name}'s (${chain.id}).`, "bad_chain");
    calls.push({ to, data, value });
  }
  return { chain, from, calls };
}

// ---------------------------------------------------------------- why a call reverts

// Errors whose name says what went wrong. Anyone can declare an error with any of these names.
const errorsAbi = parseAbi([
  "error ERC20InsufficientBalance(address sender, uint256 balance, uint256 needed)",
  "error ERC20InsufficientAllowance(address spender, uint256 allowance, uint256 needed)",
  "error ERC20InvalidReceiver(address receiver)", "error ERC20InvalidSender(address sender)", "error ERC20InvalidSpender(address spender)",
  "error ERC721NonexistentToken(uint256 tokenId)", "error ERC721InsufficientApproval(address operator, uint256 tokenId)",
  "error ERC721IncorrectOwner(address sender, uint256 tokenId, address owner)",
  "error ERC1155InsufficientBalance(address sender, uint256 balance, uint256 needed, uint256 tokenId)", "error ERC1155MissingApprovalForAll(address operator, address owner)",
  "error SafeERC20FailedOperation(address token)", "error OwnableUnauthorizedAccount(address account)",
  "error AccessControlUnauthorizedAccount(address account, bytes32 neededRole)", "error EnforcedPause()", "error ReentrancyGuardReentrantCall()",
  "error AddressEmptyCode(address target)", "error FailedCall()", "error FailedInnerCall()", "error ERC2612ExpiredSignature(uint256 deadline)",
  "error ERC4626ExceededMaxDeposit(address receiver, uint256 assets, uint256 max)", "error ERC4626ExceededMaxWithdraw(address owner, uint256 assets, uint256 max)", "error ERC4626ExceededMaxRedeem(address owner, uint256 shares, uint256 max)",
  "error InsufficientFunds()", "error InsufficientAllowance()", "error InsufficientBalance()", "error InsufficientBalance(uint256 balance, uint256 needed)", "error AddressFrozen()", "error ContractPaused()", "error ZeroAddress()", "error ZeroValue()", "error ZeroAmount()", "error Unauthorized()", "error NotOwner()", "error InvalidPermission()", "error Paused()",
  "error TransferFailed()", "error TransferFromFailed()", "error ApproveFailed()", "error ETHTransferFailed()", "error InvalidSignature()", "error Expired()", "error DeadlineExpired()",
  "error AllowanceExpired(uint256 deadline)", "error InsufficientAllowance(uint256 amount)", "error SignatureExpired(uint256 signatureDeadline)", "error InvalidNonce()", "error InvalidSigner()",
  "error V4TooLittleReceived(uint256 minAmountOutReceived, uint256 amountReceived)", "error V4TooMuchRequested(uint256 maxAmountInRequested, uint256 amountRequested)",
  "error V3TooLittleReceived()", "error V3TooMuchRequested()", "error V2TooLittleReceived()", "error V2TooMuchRequested()", "error TransactionDeadlinePassed()", "error DeadlinePassed(uint256 deadline)",
  "error InsufficientETH()", "error InsufficientToken()", "error PoolNotInitialized()", "error CurrencyNotSettled()", "error NotEnoughLiquidity(bytes32 poolId)",
  "error ReturnAmountIsNotEnough(uint256 result, uint256 minReturn)", "error SlippageExceeded()", "error TooLittleReceived()",
  "error ExecutionFailed(uint256 commandIndex, bytes message)", "error WrappedError(address target, bytes4 selector, bytes reason, bytes details)", "error UnexpectedRevertBytes(bytes revertData)",
]);
const PLAIN = {
  ERC20InsufficientBalance: "the sender doesn't hold enough of the token", InsufficientFunds: "not enough funds", InsufficientBalance: "not enough balance",
  ERC20InsufficientAllowance: "the approval is too small for what it would spend", InsufficientAllowance: "the approval is too small for what it would spend", AllowanceExpired: "the Permit2 approval has expired",
  SafeERC20FailedOperation: "a token transfer failed", TransferFailed: "a token transfer failed", TransferFromFailed: "a token transfer failed",
  OwnableUnauthorizedAccount: "only the contract's owner may call it", AccessControlUnauthorizedAccount: "the sender doesn't have the role it needs",
  EnforcedPause: "the contract is paused", ContractPaused: "the contract is paused", Paused: "the contract is paused", AddressFrozen: "one of the addresses is frozen by the token's issuer",
  V4TooLittleReceived: "the swap would give less than its minimum", V3TooLittleReceived: "the swap would give less than its minimum", V2TooLittleReceived: "the swap would give less than its minimum", TooLittleReceived: "the swap would give less than its minimum", ReturnAmountIsNotEnough: "the swap would give less than its minimum",
  V4TooMuchRequested: "the swap would cost more than its maximum", V3TooMuchRequested: "the swap would cost more than its maximum", V2TooMuchRequested: "the swap would cost more than its maximum",
  TransactionDeadlinePassed: "its deadline has passed", DeadlinePassed: "its deadline has passed", DeadlineExpired: "its deadline has passed", SignatureExpired: "its signature has expired", ERC2612ExpiredSignature: "its signature has expired",
  PoolNotInitialized: "the pool doesn't exist", ReentrancyGuardReentrantCall: "it called back into itself",
};
const PANICS = { 1: "an assertion failed", 17: "a number overflowed", 18: "a division by zero", 33: "an invalid value for an enum", 49: "popping an empty list", 50: "an index past the end of a list", 65: "too much memory asked for", 81: "a call to a function that isn't set" };

/** Text a contract or an explorer gave, safe to put in a sentence: one line, no control characters, cut short. */
export function tidy(text, max = 200) {
  const clean = String(text ?? "").replace(/[\p{C}\p{Z}\s]+/gu, " ").trim();
  return clean.length > max ? `${[...clean].slice(0, max - 1).join("")}…` : clean;
}

/** The reason in revert data: { reason, error, selector }. `error` is the name a contract gave it, with its values. */
export function decodeRevert(data, depth = 0) {
  const hex = typeof data === "string" ? data.toLowerCase() : "0x";
  if (hex.length < 10) return { reason: "It reverted without giving a reason.", error: null, selector: null };
  const selector = hex.slice(0, 10);
  const unknown = { reason: `It reverted with an error we don't know the name of (${selector}).`, error: null, selector };
  if (selector === "0x08c379a0" || selector === "0x4e487b71") {
    try {
      if (selector === "0x4e487b71") {
        const [code] = decodeAbiParameters([{ type: "uint256" }], `0x${hex.slice(10)}`);
        return { reason: `It failed: ${PANICS[Number(code)] ?? `panic code ${code}`}.`, error: `Panic(${code})`, selector };
      }
      const text = tidy(decodeAbiParameters([{ type: "string" }], `0x${hex.slice(10)}`)[0]);
      return { reason: text ? `It says: "${text.replace(/"/g, "'")}".` : "It reverted without giving a reason.", error: "Error", selector };
    } catch {
      return unknown;
    }
  }
  let found;
  try {
    found = decodeErrorResult({ abi: errorsAbi, data: hex });
  } catch {
    return unknown;
  }
  const args = found.args ?? [];
  // A router passes on what stopped it: that's the reason that matters.
  if (["ExecutionFailed", "WrappedError", "UnexpectedRevertBytes"].includes(found.errorName) && depth < 3) {
    const inner = found.errorName === "ExecutionFailed" ? args[1] : found.errorName === "WrappedError" ? args[2] : args[0];
    if (inner && inner.length >= 10) return decodeRevert(inner, depth + 1);
  }
  const error = tidy(`${found.errorName}(${args.map(String).join(", ")})`, 240);
  const plain = PLAIN[found.errorName];
  return { reason: plain ? `It says ${found.errorName}: ${plain}.` : `It says ${error}.`, error, selector };
}

// ---------------------------------------------------------------- running the calls

/** A request the simulator can't run. `retry`: whether asking again later could work. */
export class CannotSimulate extends Error {
  constructor(message, { retry = false } = {}) {
    super(message);
    this.retry = retry;
  }
}

const rpcCode = (e) => {
  for (let x = e; x; x = x.cause) if (typeof x.code === "number") return x.code;
  return null;
};
const rpcText = (e) => `${e?.details ?? e?.message ?? ""}`;
const NO_FUNDS = -38014;
const OUT_OF_BLOCK = new Set([-38013, -38015]); // the call before left no gas under the cap
const NO_BLOCK = /block not found|header not found|unknown block|unsupported block|missing trie|not available/i;

/** One request. A busy RPC is asked again, within the simulator's time. */
const ask = (chain) => (method, params) => chain.client.request({ method, params }, { retryCount: 2 });

/** Runs `run`, and gives up when the simulator's time is over. */
export async function inTime(run, ms = SIMULATOR_MS) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new CannotSimulate("The simulator took too long.", { retry: true })), ms);
  });
  try {
    return await Promise.race([run(), late]);
  } finally {
    clearTimeout(timer);
  }
}

const rpcCall = (from) => (c) => ({ from, to: c.to, data: c.data, value: toHex(c.value) });

/** Whether a failed call stopped because the request's gas cap ran out, rather than by itself. */
function hitCap(call, usedSoFar) {
  if (/out of gas/i.test(call.error?.message ?? "")) return usedSoFar >= GAS_CAP - 1_000n;
  // A contract whose inner call ran out reverts with the 1/64 it was left with, and no reason.
  return (call.error?.data ?? "0x") === "0x" && /revert/i.test(call.error?.message ?? "") && usedSoFar >= (GAS_CAP * 97n) / 100n;
}

/**
 * The calls as they'd run on the latest block: { block, calls: [{ status, gasUsed, logs, error }], before, after }, up to the first
 * one that fails. `reads(logs)` says what to read of the sender before and after: [{ to, data }]. Throws CannotSimulate.
 */
export async function simulate(request, { from, calls, reads }) {
  const header = await request("eth_getBlockByNumber", ["latest", false]);
  const at = header.number;
  const time = toHex(BigInt(header.timestamp) + 1n);
  // The block's own base fee and fee recipient, though the calls pay nothing: with the base fee, Robinhood Chain's gas
  // counts what posting to Ethereum costs. Beside 14 mined transactions on Dec 3, 2026: at most 3% over what they used,
  // and 5 to 25% under without it.
  const here = { gasLimit: toHex(GAS_CAP), time, ...(header.baseFeePerGas ? { baseFeePerGas: header.baseFeePerGas } : {}), ...(header.miner ? { feeRecipient: header.miner } : {}) };
  const send = async (blockStateCalls) => {
    for (let attempt = 0; ; attempt++) {
      try {
        return await request("eth_simulateV1", [{ blockStateCalls, traceTransfers: true, validation: false }, at]);
      } catch (e) {
        // A load-balanced RPC can be asked about a block its next node hasn't got yet.
        if (attempt >= 2 || rpcCode(e) === NO_FUNDS || !NO_BLOCK.test(rpcText(e))) throw e;
        await new Promise((r) => setTimeout(r, 250));
      }
    }
  };
  const asCall = rpcCall(from);

  // One call that can't even start fails the whole request, so the ones before it are run without it.
  let n = calls.length;
  let blocked = null;
  let ran = [];
  while (n > 0) {
    try {
      const [block] = await send([{ blockOverrides: here, calls: calls.slice(0, n).map(asCall) }]);
      ran = block.calls;
      break;
    } catch (e) {
      const code = rpcCode(e);
      if (code !== NO_FUNDS && !OUT_OF_BLOCK.has(code)) throw e;
      blocked = code;
      n -= 1;
    }
  }
  const out = [];
  let used = 0n;
  for (const c of ran) {
    used += BigInt(c.gasUsed);
    const ok = c.status === "0x1";
    if (!ok && hitCap(c, used)) throw new CannotSimulate(`The calls need more than ${Number(GAS_CAP).toLocaleString("en-US")} gas together, which is more than a preview runs.`);
    out.push({ ok, gasUsed: BigInt(c.gasUsed), logs: ok ? (c.logs ?? []) : [], error: ok ? null : (c.error ?? {}) });
    if (!ok) break;
  }
  if (blocked !== null && out.every((c) => c.ok)) {
    if (OUT_OF_BLOCK.has(blocked)) throw new CannotSimulate(`The calls need more than ${Number(GAS_CAP).toLocaleString("en-US")} gas together, which is more than a preview runs.`);
    out.push({ ok: false, gasUsed: null, logs: [], error: { code: NO_FUNDS } });
  }

  // What the sender holds before, and after the calls that work.
  const worked = out.filter((c) => c.ok).length;
  const list = reads(out.filter((c) => c.ok).map((c) => c.logs));
  const readCalls = list.map((r) => ({ from, to: r.to, data: r.data, gas: READ_GAS }));
  const values = (block) => block.calls.map((c) => (c.status === "0x1" && c.returnData !== "0x" ? c.returnData : null));
  const later = { time, ...(header.baseFeePerGas ? { baseFeePerGas: header.baseFeePerGas } : {}) };
  const [pre, post] = await Promise.all([
    send([{ blockOverrides: { time }, calls: readCalls }]),
    worked ? send([{ blockOverrides: here, calls: calls.slice(0, worked).map(asCall) }, { blockOverrides: later, calls: readCalls }]) : null,
  ]);
  if (post && post[0].calls.some((c) => c.status !== "0x1")) throw new CannotSimulate("The calls gave different results when run twice.", { retry: true });
  return {
    block: { number: BigInt(at), timestamp: BigInt(header.timestamp), baseFee: header.baseFeePerGas ? BigInt(header.baseFeePerGas) : null },
    calls: out,
    before: values(pre[0]),
    after: post ? values(post[1]) : values(pre[0]),
  };
}

// ---------------------------------------------------------------- what moved, from the events

const APPROVAL = toEventSelector("Approval(address,address,uint256)");
const APPROVAL_ALL = toEventSelector("ApprovalForAll(address,address,bool)");
const SINGLE = toEventSelector("TransferSingle(address,address,address,uint256,uint256)");
const BATCH = toEventSelector("TransferBatch(address,address,address,uint256[],uint256[])");
const P2_APPROVAL = toEventSelector("Approval(address,address,address,uint160,uint48)");
const P2_PERMIT = toEventSelector("Permit(address,address,address,uint160,uint48,uint48)");
const P2_LOCKDOWN = toEventSelector("Lockdown(address,address,address)");
const MAX_UINT160 = 2n ** 160n - 1n;
const low = (a) => String(a ?? "").toLowerCase();
/** The 32-byte words of some data. A contract can emit any length, so what's left over is dropped. */
const words = (data) => (String(data ?? "0x").slice(2).match(/[0-9a-f]{64}/gi) ?? []).map((w) => BigInt(`0x${w}`));

const asAddress = (n) => `0x${(n & MAX_UINT160).toString(16).padStart(40, "0")}`;

/** ETH, tokens and NFTs that move, in order: [{ asset, standard, id, from, to, value }]. `asset` is "eth" or an address. */
export function movesOf(logs) {
  const out = [];
  for (const l of logs) {
    const asset = low(l.address);
    const t = l.topics ?? [];
    const w = words(l.data);
    if (t[0] === TRANSFER && t.length === 3 && asset === ETH_LOG) out.push({ asset: "eth", standard: "ETH", id: null, from: addr(t[1]), to: addr(t[2]), value: w[0] ?? 0n });
    else if (t[0] === TRANSFER && t.length === 3) out.push({ asset, standard: "ERC-20", id: null, from: addr(t[1]), to: addr(t[2]), value: w[0] ?? 0n });
    else if (t[0] === TRANSFER && t.length === 4) out.push({ asset, standard: "ERC-721", id: BigInt(t[3]).toString(), from: addr(t[1]), to: addr(t[2]), value: 1n });
    else if (t[0] === SINGLE && t.length === 4 && w.length >= 2) out.push({ asset, standard: "ERC-1155", id: w[0].toString(), from: addr(t[2]), to: addr(t[3]), value: w[1] });
    else if (t[0] === BATCH && t.length === 4) {
      try {
        const [ids, values] = decodeAbiParameters([{ type: "uint256[]" }, { type: "uint256[]" }], l.data);
        ids.forEach((id, i) => out.push({ asset, standard: "ERC-1155", id: id.toString(), from: addr(t[2]), to: addr(t[3]), value: values[i] ?? 0n }));
      } catch {
        // not the standard event
      }
    }
  }
  return out.filter((m) => m.value > 0n);
}

/** Approvals `owner` gives in one call's events: [{ kind, token, spender, amount, id, expires }], amount null for "all". */
export function approvalEvents(logs, owner) {
  const out = [];
  for (const l of logs) {
    const token = low(l.address);
    const t = l.topics ?? [];
    if (!t[1] || addr(t[1]) !== owner) continue;
    const w = words(l.data);
    if (token === PERMIT2 && t.length === 4) {
      if (t[0] === P2_APPROVAL || t[0] === P2_PERMIT) out.push({ kind: "Permit2", token: addr(t[2]), spender: addr(t[3]), amount: w[0] ?? 0n, expires: Number(w[1] ?? 0n) });
    } else if (token === PERMIT2 && t[0] === P2_LOCKDOWN) {
      if (w.length >= 2) out.push({ kind: "Permit2", token: asAddress(w[0]), spender: asAddress(w[1]), amount: 0n, expires: null });
    } else if (t[0] === APPROVAL && t.length === 3) out.push({ kind: "ERC-20", token, spender: addr(t[2]), amount: w[0] ?? 0n });
    else if (t[0] === APPROVAL && t.length === 4) out.push({ kind: "ERC-721", token, spender: addr(t[2]), amount: 1n, id: BigInt(t[3]).toString() });
    else if (t[0] === APPROVAL_ALL && t.length === 3) out.push({ kind: "ERC-721 or ERC-1155", token, spender: addr(t[2]), amount: (w[0] ?? 0n) > 0n ? null : 0n });
  }
  return out;
}

// Approvals a call asks for by its own input: a token that gives one without an event still shows.
const APPROVE = toFunctionSelector("approve(address,uint256)");
const MORE = toFunctionSelector("increaseAllowance(address,uint256)");
const P2_APPROVE = toFunctionSelector("approve(address,address,uint160,uint48)");
const FOR_ALL = toFunctionSelector("setApprovalForAll(address,bool)");

/** The approval a direct call's input asks for, or null: { kind, token, spender, amount }. */
export function approvalAsked(call) {
  const selector = call.data.slice(0, 10);
  const w = words(`0x${call.data.slice(10, 10 + 256)}`);
  if (call.to === PERMIT2 && selector === P2_APPROVE && w.length >= 4) return { kind: "Permit2", token: asAddress(w[0]), spender: asAddress(w[1]), amount: w[2], expires: Number(w[3]) };
  if ((selector === APPROVE || selector === MORE) && w.length >= 2) return { kind: "ERC-20", token: call.to, spender: asAddress(w[0]), amount: w[1], relative: selector === MORE };
  if (selector === FOR_ALL && w.length >= 2) return { kind: "ERC-721 or ERC-1155", token: call.to, spender: asAddress(w[0]), amount: w[1] > 0n ? null : 0n };
  return null;
}

const keyOf = (a) => `${a.kind}:${a.token}:${a.spender}:${a.id ?? ""}`;

// ---------------------------------------------------------------- what is read of the sender

const readAbi = parseAbi([
  "function getEthBalance(address) view returns (uint256)", "function balanceOf(address) view returns (uint256)", "function totalSupply() view returns (uint256)", "function decimals() view returns (uint8)",
  "function allowance(address,address) view returns (uint256)", "function allowance(address,address,address) view returns (uint160,uint48,uint48)",
  "function isApprovedForAll(address,address) view returns (bool)",
]);
const encode = (functionName, args = []) => encodeFunctionData({ abi: readAbi, functionName, args });

/** What to read of the sender before and after: [{ name, to, data }]. */
export function readsFor(from, calls, logsByCall) {
  const worked = logsByCall.length;
  const logs = logsByCall.flat();
  const list = [{ name: "eth", to: MULTICALL3, data: encode("getEthBalance", [from]) }];
  const moves = movesOf(logs);
  const nfts = new Set(moves.filter((m) => m.standard === "ERC-721" || m.standard === "ERC-1155").map((m) => m.asset));
  // Tokens the sender is named in, whatever the event (WETH's Deposit and Withdrawal aren't transfers), and the contracts called.
  // Those and the money everyone uses come first, so a contract that emits many events can't crowd them out.
  const targets = new Set(calls.slice(0, worked).map((c) => c.to));
  const mine = new Set(targets);
  const paid = moves.filter((m) => m.standard === "ERC-20" && (m.from === from || m.to === from)).map((m) => m.asset);
  for (const t of paid) if (MONEY.has(t)) mine.add(t);
  for (const t of paid) mine.add(t);
  for (const l of logs) if (low(l.address) !== ETH_LOG && (l.topics ?? []).slice(1).some((t) => addr(t) === from && /^0x0{24}/.test(t))) mine.add(low(l.address));
  const tokens = [...mine].filter((t) => !nfts.has(t) && t !== PERMIT2 && t !== from).slice(0, MAX_TOKENS);
  for (const t of tokens) list.push({ name: `balance:${t}`, to: t, data: encode("balanceOf", [from]) });

  const approvals = new Map();
  for (const c of calls.slice(0, worked)) {
    const asked = approvalAsked(c);
    if (asked) approvals.set(keyOf(asked), asked);
  }
  const events = logsByCall.flatMap((callLogs) => approvalEvents(callLogs, from));
  for (const direct of [true, false]) for (const a of events) if (direct === (targets.has(a.token) || a.kind === "Permit2" || MONEY.has(a.token)) && !approvals.has(keyOf(a))) approvals.set(keyOf(a), a);
  const read = [...approvals.values()].slice(0, MAX_APPROVALS);
  // Amounts need each token's decimals: read here, on the same state, rather than guessed when a read fails.
  const inUnits = new Set([...tokens, ...read.map((a) => a.token), ...moves.filter((m) => m.standard === "ERC-20").map((m) => m.asset)]);
  for (const t of [...inUnits].filter((t) => !nfts.has(t)).slice(0, 2 * MAX_TOKENS)) list.push({ name: `decimals:${t}`, to: t, data: encode("decimals") });
  const supplies = new Set();
  for (const a of read) {
    if (a.kind === "ERC-20") list.push({ name: `allowed:${keyOf(a)}`, to: a.token, data: encode("allowance", [from, a.spender]) });
    if (a.kind === "Permit2") list.push({ name: `allowed:${keyOf(a)}`, to: PERMIT2, data: encode("allowance", [from, a.token, a.spender]) });
    if (a.kind === "ERC-721 or ERC-1155") list.push({ name: `allowed:${keyOf(a)}`, to: a.token, data: encode("isApprovedForAll", [from, a.spender]) });
    if (a.kind === "ERC-20" || a.kind === "Permit2") supplies.add(a.token);
  }
  for (const t of supplies) list.push({ name: `supply:${t}`, to: t, data: encode("totalSupply") });
  return list;
}

const num = (hex) => (hex && hex.length >= 66 ? BigInt(hex.slice(0, 66)) : null);

/** Every approval the calls give, in order, with what's left of it after them all. A token that reports its spent
 * allowance as a new Approval isn't giving one, so those events are left out. */
export function approvalsGiven(from, calls, logsByCall, before, after) {
  const out = [];
  const now = new Map(); // key -> what the allowance is at that point
  const at = (key) => (now.has(key) ? now.get(key) : before(`allowed:${key}`));
  logsByCall.forEach((logs, i) => {
    const moves = movesOf(logs).filter((m) => m.from === from && m.standard === "ERC-20");
    const inCall = new Map();
    const add = (a, set) => {
      inCall.set(keyOf(a), { ...a, call: i + 1, set });
    };
    for (const a of approvalEvents(logs, from)) {
      const key = keyOf(a);
      const was = at(key);
      const spent = a.kind === "ERC-20" && was !== null && was !== undefined && a.amount < was && moves.some((m) => m.asset === a.token && m.value === was - a.amount);
      now.set(key, a.amount);
      if (spent && inCall.get(key)?.set !== true && approvalAsked(calls[i])?.token !== a.token) continue;
      add(a, true);
    }
    const asked = approvalAsked(calls[i]);
    if (asked && !inCall.has(keyOf(asked))) {
      // No event: what the token says now settles whether there is one.
      const left = after(`allowed:${keyOf(asked)}`);
      const was = before(`allowed:${keyOf(asked)}`);
      if (left !== null && left !== was) add({ ...asked, amount: asked.kind.startsWith("ERC-721") ? (left > 0n ? null : 0n) : left }, true);
    }
    out.push(...inCall.values());
  });
  return out.map((a) => {
    const left = a.id ? null : after(`allowed:${keyOf(a)}`);
    const supply = after(`supply:${a.token}`);
    const whole = supply !== null && supply !== undefined && supply > 0n && a.amount !== null && a.amount >= supply;
    const all = a.amount === null || (a.kind === "ERC-20" && a.amount >= UNLIMITED) || (a.kind === "Permit2" && a.amount >= MAX_UINT160);
    return { ...a, left, unlimited: !a.id && (all || (whole && a.kind !== "ERC-721 or ERC-1155")) };
  });
}

/** What each address gained by the events, other than the sender: [{ address, asset, standard, id, value }]. */
export function receivers(moves, from) {
  const net = new Map();
  for (const m of moves) {
    for (const [who, sign] of [[m.from, -1n], [m.to, 1n]]) {
      const key = `${who}:${m.asset}:${m.id ?? ""}`;
      const row = net.get(key) ?? { address: who, asset: m.asset, standard: m.standard, id: m.id, value: 0n };
      row.value += sign * m.value;
      net.set(key, row);
    }
  }
  return [...net.values()].filter((r) => r.address !== from && r.value > 0n);
}

// ---------------------------------------------------------------- prices, ages

const within = (ms, promise, otherwise) => Promise.race([promise, new Promise((r) => setTimeout(() => r(otherwise), ms))]);

/** Dollar prices: USDG and USDC are a dollar, ETH and WETH Chainlink's, the rest their deepest pool on DexScreener that
 * holds enough USDG, USDC or ETH to sell into. Anything else has none. */
export async function pricesFor(tokens, chain, ethPrice, fetcher = fetch) {
  const prices = new Map([[DOLLARS[chain.key], 1]]);
  if (ethPrice) prices.set("eth", ethPrice).set(WRAPPED[chain.key], ethPrice);
  const rest = tokens.filter((t) => t !== "eth" && !prices.has(t)).slice(0, 30);
  if (!rest.length) return prices;
  try {
    const res = await fetcher(`https://api.dexscreener.com/tokens/v1/${chain.key}/${rest.join(",")}`, { signal: AbortSignal.timeout(PRICE_MS), headers: { accept: "application/json" } });
    const pairs = res.ok ? await res.json() : [];
    const best = new Map();
    for (const p of Array.isArray(pairs) ? pairs : []) {
      const token = low(p.baseToken?.address);
      const quote = low(p.quoteToken?.address);
      const quotePrice = /^0x0{40}$/.test(quote) ? ethPrice : prices.get(quote);
      const price = Number(p.priceUsd);
      const depth = quotePrice ? Number(p.liquidity?.quote ?? 0) * quotePrice : 0;
      if (!rest.includes(token) || !(price > 0) || depth < MIN_LIQUIDITY_USD || (best.get(token)?.depth ?? 0) >= depth) continue;
      best.set(token, { price, depth });
    }
    for (const [t, b] of best) prices.set(t, b.price);
  } catch {
    // no price is better than a wrong one
  }
  return prices;
}

const perDay = new Map(); // chain -> { at, blocks }
/** The block about 24 hours before this one, from how fast the chain is making them. Null when it can't be read. */
async function dayAgoBlock(chain, number, timestamp) {
  try {
    const hit = perDay.get(chain.key);
    let blocks = hit && Date.now() - hit.at < 10 * 60_000 ? hit.blocks : null;
    if (!blocks) {
      blocks = await blocksIn(DAY_S, chain);
      // That's the pace of the last half hour or so: corrected by what it was over the day.
      const then = await codeClient(chain).getBlock({ blockNumber: number - blocks });
      const seconds = timestamp - then.timestamp;
      if (seconds > 0n) blocks = (blocks * BigInt(DAY_S)) / seconds;
      perDay.set(chain.key, { at: Date.now(), blocks });
    }
    return number > blocks ? number - blocks : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- the answer

/** The network side of an answer, apart from the simulator: replaced in tests. */
export const network = {
  request: ask,
  profile: (address, chain, options) => shortProfile(address, chain, options),
  dayAgo: dayAgoBlock,
  kinds: (addresses, chain) => addressKinds(addresses, chain),
  meta: (token, chain) => tokenMeta(token, chain),
  ethPrice: () => ethUsd(),
  stocks: (chain) => (chain.key === "robinhood" ? stockTokens() : null),
  prices: (tokens, chain, ethPrice) => pricesFor(tokens, chain, ethPrice),
  gasPrice: (chain) => chain.client.getGasPrice(),
  l1Fee: (chain, bytes) => chain.client.readContract({ address: GAS_ORACLE, abi: parseAbi(["function getL1FeeUpperBound(uint256) view returns (uint256)"]), functionName: "getL1FeeUpperBound", args: [BigInt(bytes)] }),
};

/** The preview of a checked request. Throws CannotSimulate, or what the RPC threw when it can't be read. */
export async function preview({ chain, from, calls }, net = network) {
  const request = net.request(chain);
  let names = [];
  const sim = await inTime(
    () =>
      simulate(request, {
        from,
        calls,
        reads: (logsByCall) => {
          const list = readsFor(from, calls, logsByCall);
          names = list.map((r) => r.name);
          return list;
        },
      }),
  );
  const reader = (values) => (name) => {
    const i = names.indexOf(name);
    return i < 0 ? null : num(values[i]);
  };
  const before = reader(sim.before);
  const after = reader(sim.after);
  const logsByCall = sim.calls.filter((c) => c.ok).map((c) => c.logs);
  const logs = logsByCall.flat();
  const moves = movesOf(logs);

  // What changed for the sender: balances as read, NFTs by their events.
  const changes = [];
  const ethMoved = moves.filter((m) => m.asset === "eth").reduce((sum, m) => sum + (m.to === from ? m.value : 0n) - (m.from === from ? m.value : 0n), 0n);
  const [ethBefore, ethAfter] = [before("eth"), after("eth")];
  const ethChange = ethBefore !== null && ethAfter !== null ? ethAfter - ethBefore : ethMoved;
  if (ethChange !== 0n) changes.push({ asset: "eth", standard: "ETH", id: null, value: ethChange, measured: ethBefore !== null && ethAfter !== null });
  const measured = new Set();
  for (const name of names.filter((n) => n.startsWith("balance:"))) {
    const token = name.slice(8);
    const [b, a] = [before(name), after(name)];
    if (b === null || a === null) continue;
    const isToken = moves.some((m) => m.asset === token && m.standard === "ERC-20") || (after(`decimals:${token}`) ?? before(`decimals:${token}`)) !== null;
    if (!isToken) continue;
    measured.add(token);
    if (a !== b) changes.push({ asset: token, standard: "ERC-20", id: null, value: a - b, measured: true });
  }
  const net20 = new Map();
  for (const m of moves) {
    if (m.asset === "eth" || (m.standard === "ERC-20" && measured.has(m.asset))) continue;
    const delta = (m.to === from ? m.value : 0n) - (m.from === from ? m.value : 0n);
    const key = `${m.asset}:${m.id ?? ""}`;
    if (delta !== 0n) net20.set(key, { asset: m.asset, standard: m.standard, id: m.id, value: (net20.get(key)?.value ?? 0n) + delta, measured: false });
  }
  for (const c of net20.values()) if (c.value !== 0n) changes.push(c);

  const approvals = approvalsGiven(from, calls, logsByCall, before, after);
  const gained = receivers(moves, from);

  // Who's looked up: the contracts called, those given an approval, then those that did something on the way.
  const roles = new Map();
  const role = (address, r) => {
    if (address === from) return;
    roles.set(address, new Set([...(roles.get(address) ?? []), r]));
  };
  calls.slice(0, sim.calls.length).forEach((c) => role(c.to, "called"));
  approvals.forEach((a) => !isBurnAddress(a.spender) && role(a.spender, "approved"));
  logs.forEach((l) => low(l.address) !== ETH_LOG && role(low(l.address), "involved"));
  moves.forEach((m) => m.asset === "eth" && !isBurnAddress(m.to) && role(m.to, "involved"));

  const assets = [...new Set([...changes, ...gained].map((c) => c.asset).concat(approvals.map((a) => a.token)))];
  const tokenList = assets.filter((a) => a !== "eth").slice(0, 2 * MAX_TOKENS);
  const ethPrice = within(LOOKUP_MS, net.ethPrice().catch(() => null), null);
  const dayAgo = within(LOOKUP_MS / 2, net.dayAgo(chain, sim.block.number, sim.block.timestamp), null);
  const listed = [...roles.keys()].slice(0, MAX_TOUCHED);
  const bytes = calls.slice(0, sim.calls.length).map((c) => 110 + (c.data.length - 2) / 2); // about the size of each signed transaction
  const [profiles, kinds, metas, ethUsdNow, stocks, gasPrice, l1Fees, prices] = await Promise.all([
    Promise.all(listed.map((a) => within(LOOKUP_MS + 1_000, net.profile(a, chain, { dayAgo, ms: LOOKUP_MS }).catch(() => unknownProfile(a)), unknownProfile(a)))),
    within(LOOKUP_MS, net.kinds([from, ...gained.slice(0, 2 * MAX_RECIPIENTS).map((g) => g.address)], chain).catch(() => new Map()), new Map()),
    Promise.all(tokenList.map((t) => within(LOOKUP_MS, net.meta(t, chain).catch(() => null), null))),
    ethPrice,
    within(LOOKUP_MS, Promise.resolve(net.stocks(chain)).catch(() => null), null),
    within(LOOKUP_MS, net.gasPrice(chain).catch(() => null), null),
    chain.key === "base" ? within(LOOKUP_MS, Promise.all(bytes.map((n) => net.l1Fee(chain, n))).catch(() => null), null) : null,
    ethPrice.then((p) => net.prices(tokenList, chain, p)),
  ]);

  return compose({
    chain, from, calls, sim, changes, approvals, gained, roles,
    profiles: new Map(profiles.map((p) => [p.address, p])),
    more: Math.max(0, roles.size - listed.length),
    kinds, stocks, ethPrice: ethUsdNow, prices, gasPrice, l1Fees, ethBefore,
    kestrel: net.kestrel === undefined ? kestrelBase() : net.kestrel,
    metas: new Map(tokenList.map((t, i) => [t, metas[i]])),
    decimals: new Map(names.filter((n) => n.startsWith("decimals:")).map((n) => [n.slice(9), after(n) ?? before(n)])),
    approvalsRead: names.filter((n) => n.startsWith("allowed:")).map((n) => n.slice(8)),
    tokensCut: new Set(movesOf(logs).filter((m) => m.standard === "ERC-20" && (m.from === from || m.to === from)).map((m) => m.asset)).size > MAX_TOKENS,
  });
}

const round = (n, places = 2) => (n === null || n === undefined || !Number.isFinite(n) ? null : Math.round(n * 10 ** places) / 10 ** places);
const cents = (n) => (n === null ? null : Math.abs(n) >= 0.01 ? round(n) : Math.abs(n) < 1e-6 ? 0 : Number(n.toPrecision(2)));
/** An amount as people read it, never rounded to nothing. */
export function plainAmount(text) {
  const n = Number(text);
  if (n === 0) return "0";
  if (Math.abs(n) >= 1e15) return n.toExponential(3);
  if (Math.abs(n) >= 1) return n.toLocaleString("en-US", { maximumFractionDigits: 4 });
  const p = Number(n.toPrecision(4));
  return p < 1e-6 ? p.toFixed(18).replace(/0+$/, "") : String(p);
}
const dollars = (n) => (n === null || n === undefined ? "" : Math.abs(n) >= 0.01 ? ` ($${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })})` : ` (under $0.01)`);

/** The answer, from everything read. No network. */
export function compose(d) {
  const { chain, from, calls, sim, approvals, profiles, stocks, prices } = d;
  const warnings = [];
  // A few of each kind, so one kind can't crowd out another.
  const warn = (code, text) => warnings.some((w) => w.code === code && w.text === text) || warnings.filter((w) => w.code === code).length >= 5 || warnings.push({ code, text });

  const nameOf = (a) => {
    const known = knownName(chain.key, a, stocks);
    if (known) return known;
    const p = profiles.get(a);
    const n = p?.proxy && p.proxy !== UNKNOWN && p.proxy.type !== "safe" && p.proxy.implementationName && p.proxy.implementationName !== UNKNOWN ? p.proxy.implementationName : p?.name;
    return n && n !== UNKNOWN ? tidy(n, 60) : null;
  };
  // A contract's name is whatever its author chose, so its address always goes with it.
  const label = (a) => (a === from ? "the sender" : nameOf(a) ? `${nameOf(a)} (${short(a)})` : short(a));
  const symbolOf = (asset) => {
    if (asset === "eth") return "ETH";
    const s = tidy(d.metas.get(asset)?.symbol ?? "", 24);
    return s || null;
  };
  // Null when the token doesn't say: then only the raw amount is given.
  const decimalsOf = (asset) => {
    if (asset === "eth") return 18;
    const n = d.decimals.get(asset);
    return n === null || n === undefined || n > 77n ? null : Number(n);
  };
  const inUnits = (value, asset) => (decimalsOf(asset) === null ? null : formatUnits(value, decimalsOf(asset)));
  const isNft = (c) => c.standard === "ERC-721" || c.standard === "ERC-1155";
  const units = (c) => (isNft(c) ? c.value.toString() : inUnits(c.value, c.asset));
  const usdOf = (c) => {
    const p = isNft(c) ? undefined : prices.get(c.asset);
    return p === undefined || units(c) === null ? null : cents(Number(units(c)) * p);
  };
  const assetName = (asset) => symbolOf(asset) ?? short(asset);
  const shortId = (id) => (id.length > 12 ? `${id.slice(0, 6)}…` : id);
  const amountText = (c) => {
    const size = units(c)?.replace("-", "");
    if (isNft(c)) return `${c.standard === "ERC-1155" ? `${plainAmount(size)} × ` : ""}${assetName(c.asset)} #${shortId(c.id)}`;
    return size === undefined ? `${String(c.value).replace("-", "")} of the smallest units of ${assetName(c.asset)}` : `${plainAmount(size)} ${assetName(c.asset)}`;
  };

  // ---- outcome
  const done = sim.calls.length;
  const failed = sim.calls.findIndex((c) => !c.ok);
  const outcome = {
    result: failed >= 0 ? "revert" : "success",
    calls: calls.map((c, i) => {
      const s = sim.calls[i];
      const method = methodOf(c.data);
      const row = { call: i + 1, to: c.to, to_name: nameOf(c.to), function: method ? (method.signature ?? method.selector) : null, value_eth: formatEther(c.value), status: !s ? "not_run" : s.ok ? "success" : "revert", gas_used: s?.gasUsed === null || !s ? null : Number(s.gasUsed), reason: null, error: null };
      if (s && !s.ok) {
        const e = s.error ?? {};
        const why =
          e.code === NO_FUNDS
            ? { reason: `The sender doesn't hold the ${formatEther(c.value)} ETH this call sends.`, error: null }
            : e.code === 3 || e.data
              ? decodeRevert(e.data)
              : /out of gas/i.test(e.message ?? "")
                ? { reason: "It ran out of gas.", error: null }
                : { reason: `It stopped with an error of the chain's own: ${tidy(e.message || "unknown", 80).replace(/^EVM error: /, "")}.`, error: null };
        row.reason = why.reason;
        row.error = why.error;
      }
      return row;
    }),
  };
  if (failed >= 0) warn("would_revert", "This transaction would revert.");

  // ---- gas
  const used = sim.calls.reduce((sum, c) => sum + (c.gasUsed ?? 0n), 0n);
  const l1 = d.l1Fees ? d.l1Fees.reduce((a, b) => a + b, 0n) : 0n;
  const feeWei = d.gasPrice === null || (chain.key === "base" && !d.l1Fees) ? null : used * d.gasPrice + l1;
  const fee = feeWei === null ? null : Number(formatEther(feeWei));
  const ethOut = d.changes.find((c) => c.asset === "eth" && c.value < 0n)?.value ?? 0n;
  const isWallet = d.kinds.get(from)?.kind !== "contract";
  const gas = {
    used: Number(used),
    price_gwei: d.gasPrice === null ? null : Number(d.gasPrice) / 1e9,
    fee_eth: fee,
    fee_usd: fee === null || !d.ethPrice ? null : cents(fee * d.ethPrice),
    ...(chain.key === "base" ? { l1_fee_eth: d.l1Fees ? Number(formatEther(l1)) : null } : {}),
    // Whether the sender's ETH pays for it: a simulation doesn't need any, the real transaction does.
    enough_eth: !isWallet || feeWei === null || d.ethBefore === null ? null : d.ethBefore >= feeWei - ethOut,
  };

  // ---- balance changes
  const changes = d.changes.slice(0, MAX_CHANGES).map((c) => ({
    token: c.asset, symbol: symbolOf(c.asset), standard: c.standard, ...(c.id !== null ? { token_id: c.id } : {}),
    change: units(c) === null ? null : (c.value > 0n ? "+" : "") + units(c), raw: c.value.toString(), usd: usdOf(c), source: c.measured ? "balance" : "events",
  }));
  const out = d.changes.filter((c) => c.value < 0n);
  const into = d.changes.filter((c) => c.value > 0n);
  // A contract can claim a transfer of itself in an event; only a balance that rose, or an NFT, is something back.
  if (out.length && !into.some((c) => c.measured || isNft(c) || c.asset === "eth")) warn("nothing_back", `You send ${list(out.slice(0, 5).map(amountText))}${out.length > 5 ? ` and ${out.length - 5} more` : ""} and receive nothing back.`);

  // ---- approvals, those that were read first (see readsFor) when there are too many to list
  const rank = (a) => {
    const i = d.approvalsRead.indexOf(keyOf(a));
    return i < 0 ? Infinity : i;
  };
  const standing = new Set(); // spenders left with an approval once the calls are done
  const ranked = approvals.map((a) => [rank(a), a]).sort(([x], [y]) => (x === y ? 0 : x - y)).map(([, a]) => a);
  const shown = ranked.slice(0, MAX_APPROVALS).map((a) => {
    const revoked = a.amount === 0n || isBurnAddress(a.spender);
    const p = profiles.get(a.spender);
    const worth = (v) => (v === null || v === undefined ? null : v >= UNLIMITED || (a.kind === "Permit2" && v >= MAX_UINT160) ? "unlimited" : inUnits(v, a.token));
    const nft = a.kind.startsWith("ERC-721");
    const row = {
      call: a.call, kind: a.kind, token: a.token, symbol: symbolOf(a.token), spender: a.spender, spender_name: nameOf(a.spender), spender_kind: p?.kind ?? UNKNOWN, spender_verified: p ? p.verified : UNKNOWN,
      amount: revoked ? "0" : a.id ? `#${a.id}` : a.amount === null ? "all" : worth(a.amount), raw: a.amount === null || a.id ? null : a.amount.toString(), unlimited: !revoked && a.unlimited, revokes: revoked,
      left_after: nft ? (a.id ? null : a.left === null ? null : a.left > 0n ? "all" : "0") : worth(a.left),
      ...(a.kind === "Permit2" ? { expires: a.expires ? new Date(Math.min(a.expires, 8.64e12) * 1000).toISOString() : null } : {}),
    };
    if (revoked || (a.left === 0n && !a.id)) return row; // taken back, or used up by the calls after it
    standing.add(a.spender);
    const spender = label(a.spender);
    if (a.unlimited) warn("unlimited_approval", `It gives unlimited approval of ${assetName(a.token)} to ${spender}.`);
    const proxy = p?.proxy && p.proxy !== UNKNOWN ? p.proxy : null;
    // A minimal proxy or a Safe is all in what it runs: its own few bytes are known, verified or not.
    const own = proxy && (proxy.type === "eip1167_minimal" || proxy.type === "safe") ? null : p?.verified;
    if (p?.kind === "contract" && (own === false || proxy?.implementationVerified === false)) warn("unverified_spender", "It gives approval to a contract that is not verified.");
    if (p && (p.kind === "wallet" || p.kind === "smart_wallet")) warn("wallet_spender", `It gives approval to a wallet, not a contract: ${short(a.spender)}.`);
    return row;
  });

  const unlisted = approvals.length - shown.length;

  // ---- others who receive
  const others = d.gained
    .map((g) => ({
      address: g.address, name: isBurnAddress(g.address) ? "burn address" : nameOf(g.address), kind: isBurnAddress(g.address) ? null : (d.kinds.get(g.address)?.kind ?? UNKNOWN), token: g.asset, symbol: symbolOf(g.asset), standard: g.standard,
      ...(g.id !== null ? { token_id: g.id } : {}), amount: units(g), raw: g.value.toString(), usd: usdOf(g),
    }))
    .sort((a, b) => (b.usd ?? -1) - (a.usd ?? -1));

  // ---- contracts
  const blockMs = Number(sim.block.timestamp) * 1000;
  const touched = [...profiles.values()].map((p) => {
    const made = p.created && p.created !== UNKNOWN ? Date.parse(p.created) : null;
    const age = made === null ? null : round((blockMs - made) / 3_600_000, 1);
    const roles = [...(d.roles.get(p.address) ?? [])];
    // It acted in the preview but has no code on the chain yet: the calls themselves would create it.
    const emitted = p.kind !== "contract" && p.kind !== UNKNOWN && sim.calls.some((c) => c.logs.some((l) => low(l.address) === p.address && p.address !== from));
    const recent = emitted ? true : age !== null ? age < 24 : p.createdRecently;
    const madeNow = emitted && p.kind === "wallet";
    const row = {
      address: p.address, name: nameOf(p.address), role: roles, kind: madeNow ? "contract" : p.kind, verified: madeNow ? false : p.verified,
      created: madeNow ? "by these calls" : p.created, age_hours: age, created_recently: p.kind === "wallet" && !emitted ? null : recent,
      proxy: p.proxy && p.proxy !== UNKNOWN ? { type: p.proxy.type, upgradeable: p.proxy.upgradeable, implementation: p.proxy.implementation, implementation_verified: p.proxy.implementationVerified } : p.proxy,
    };
    if (row.kind === "contract" && row.created_recently === true && (roles.includes("called") || roles.includes("involved"))) warn("new_contract", "It calls a contract created less than 24 hours ago.");
    return row;
  }).filter((t) => t.kind === "contract" || t.kind === UNKNOWN || t.role.some((r) => r !== "involved"));

  // ---- a further check, once one is listed. Kestrel works from a contract's verified source, so it's named only for
  // a contract that has one, that is called or left with an approval, and that isn't a proxy (its code can't be set up
  // alone), a token (a launchpad's tokens all share one contract) or a contract we know. Only when the calls go through.
  const further = [];
  if (d.kestrel && chain.key === KESTREL_CHAIN && failed < 0) {
    for (const t of touched) {
      const role = standing.has(t.address) ? "approved" : t.role.includes("called") && !d.metas.has(t.address) ? "called" : null;
      if (!role || t.kind !== "contract" || t.verified !== true || t.proxy !== null || knownName(chain.key, t.address, stocks)) continue;
      further.push({ address: t.address, name: t.name, role, api: "Kestrel", url: `${d.kestrel}/${t.address}`, about: KESTREL_ABOUT });
      if (further.length === MAX_FURTHER) break;
    }
  }

  // ---- look-alike tokens
  for (const asset of new Set([...d.changes.map((c) => c.asset), ...approvals.map((a) => a.token)])) {
    if (asset === "eth") continue;
    const symbol = symbolOf(asset);
    if (symbol && impostorOf(symbol, asset, chain.key, stocks)) warn("impostor_token", `${symbol} is not the real ${symbol}: the address doesn't match.`);
  }

  // ---- in plain English
  const parts = [];
  const many = calls.length > 1;
  parts.push(`A preview of ${many ? `${calls.length} calls` : "one call"} from ${short(from)} on ${chain.name} at block ${Number(sim.block.number).toLocaleString("en-US")}.`);
  outcome.calls.forEach((c, i) => {
    const who = label(c.to);
    const p = profiles.get(c.to);
    const empty = p?.kind === "wallet" && !touched.some((t) => t.address === c.to && t.kind === "contract");
    const moved = c.function === "transfer(address,uint256)" && calls[i].data.length === 138 && d.metas.get(c.to) ? { asset: c.to, standard: "ERC-20", value: BigInt(`0x${calls[i].data.slice(74)}`) } : null;
    const what = moved
      ? `sends ${amountText(moved)} to ${label(`0x${calls[i].data.slice(34, 74)}`)}`
      : c.function === null ? `sends ${plainAmount(c.value_eth)} ETH to ${who}` : `${/^0x/.test(c.function) ? `calls function ${c.function}` : `calls ${c.function.split("(")[0]}`} on ${who}${calls[i].value > 0n ? `, sending ${plainAmount(c.value_eth)} ETH` : ""}`;
    const head = many ? `Call ${c.call}` : "It";
    if (c.status === "not_run") parts.push(`${head} wasn't run, since the one before it reverts.`);
    else if (c.status === "revert") parts.push(`${head} ${what} and would revert. ${c.reason}`);
    else parts.push(`${head} ${what}.${empty && c.function !== null ? ` There is no contract at that address on ${chain.name}, so its data does nothing.` : ""}`);
  });
  if (failed >= 0) parts.push(`A call that reverts changes nothing, and its gas is still paid.${failed > 0 ? " The rest is what the calls before it would do." : ""}`);
  if (failed !== 0) {
    if (!d.changes.length) parts.push("No balance of the sender's changes.");
    else if (out.length) parts.push(`${done > 1 && failed < 0 ? "Over all of them the" : "The"} sender gives ${list(out.slice(0, 6).map((c) => amountText(c) + dollars(usdOf(c))))} and receives ${into.length ? list(into.slice(0, 6).map((c) => amountText(c) + dollars(usdOf(c)))) : "nothing"}.`);
    else parts.push(`The sender receives ${list(into.slice(0, 6).map((c) => amountText(c) + dollars(usdOf(c))))}.`);
  }
  for (const a of shown.slice(0, 5).sort((x, y) => x.call - y.call)) {
    const spender = label(a.spender);
    const what = a.symbol ?? short(a.token);
    if (a.revokes) parts.push(`It takes back the approval of ${what} ${isBurnAddress(a.spender) ? "" : `from ${spender}`}`.trim() + ".");
    else if (a.amount === "all") parts.push(`It lets ${spender} move every ${what} NFT the sender has.`);
    else if (a.amount === null) parts.push(`It lets ${spender} spend ${a.raw} of the smallest units of ${what}.`);
    else if (a.amount.startsWith("#")) parts.push(`It lets ${spender} move ${what} ${a.amount}.`);
    else parts.push(`It lets ${spender} spend ${a.amount === "unlimited" ? `any amount of ${what}` : `${plainAmount(a.amount)} ${what}`}${a.kind === "Permit2" ? " through Permit2" : ""}${a.left_after === "0" ? `, and ${shown.some((b) => b.revokes && b.call > a.call && b.token === a.token && b.spender === a.spender) ? "a later call takes it back" : "the calls use all of it"}` : ""}.`);
  }
  if (approvals.length > 5) parts.push(`${approvals.length - 5} more approvals are given or taken back.`);
  if (fee !== null) parts.push(`The fee would be about ${plainAmount(fee)} ETH${dollars(gas.fee_usd)}${gas.enough_eth === false ? ", which the sender doesn't hold on top of what the calls send" : ""}.`);
  // The sentences above already say the rest.
  const risks = warnings.filter((w) => !["would_revert", "nothing_back", "unlimited_approval"].includes(w.code)).map((w) => w.text);
  if (risks.length) parts.push(risks.join(" "));

  const limits = [
    `True for block ${sim.block.number}: the chain can change before the real transaction lands.`,
    "Not a security audit: it shows what these calls do, not what a contract could do later. A contract can also tell a simulation from a real transaction.",
    "touched lists the contracts called, approved, paid in ETH or that emitted an event; one that did none of these isn't seen.",
    "Names, symbols and revert reasons come from the contracts themselves.",
  ];
  if (d.kinds.get(from)?.kind === "contract") limits.push("from is a contract, so the fee is for the calls alone: what the wallet's owner or bundler sends around them costs more.");
  if (d.tokensCut) limits.push(`More than ${MAX_TOKENS} tokens moved: the rest are taken from events.`);

  return {
    chain: chain.key,
    block: Number(sim.block.number),
    as_of: new Date(blockMs).toISOString(),
    from,
    outcome,
    gas,
    balance_changes: changes,
    ...(d.changes.length > changes.length ? { balance_changes_more: d.changes.length - changes.length } : {}),
    approvals: [...shown].sort((a, b) => a.call - b.call),
    ...(unlisted ? { approvals_more: unlisted } : {}),
    other_recipients: others.slice(0, MAX_RECIPIENTS),
    ...(others.length > MAX_RECIPIENTS ? { other_recipients_more: others.length - MAX_RECIPIENTS } : {}),
    touched,
    ...(d.more ? { touched_more: d.more } : {}),
    ...(further.length ? { further_checks: further } : {}),
    warnings,
    explanation: parts.join(" "),
    limits,
    note: "Data, not financial advice.",
  };
}

function list(items) {
  return items.length < 2 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/** The request in a GET: JSON as one value, base64url or as it is. Null when it's neither. */
export function requestFromQuery(value) {
  const text = String(value ?? "").trim();
  if (!text || text.length > 32_768) return null;
  try {
    const json = text.startsWith("{") ? text : Buffer.from(text, "base64url").toString("utf8");
    return JSON.parse(json);
  } catch {
    return null;
  }
}

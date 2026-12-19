// The spending permissions a wallet has given and that are still live. Used by Wallet Check (api/wallet-check.js).
//
// How: every Approval, ApprovalForAll and Permit2 event that names the wallet as owner is read from the chain (one log
// search, filtered by the owner's topic, split in halves only when the RPC says the range is too big). That gives the
// pairs (token, spender) the wallet ever approved. What is still live is then read from the contracts themselves, in one
// Multicall3 request: the ERC-20 allowance, isApprovedForAll, and Permit2's allowance with its expiry. The events only say
// who to ask; the live reads decide, so a token that changes allowances without an event, or a permit signed off chain
// and used later, still shows its real value.
//
// Every live approval gets an unsigned transaction that revokes it (`revoke`: approve(spender, 0), setApprovalForAll
// false, or Permit2's lockdown), for the wallet to sign. Nothing here ever signs or sends.

import { encodeFunctionData, decodeFunctionResult, formatUnits, pad, parseAbi, toEventSelector } from "viem";
import { logsBetween } from "./_lib.js";
import { approvalEvents, PERMIT2 } from "./_preview.js";
import { UNLIMITED } from "./_txfacts.js";

const MULTICALL3 = "0xca11bde05977b3631167028862be2a173976ca11";
const MAX_UINT160 = 2n ** 160n - 1n;
export const MAX_PAIRS = 500; // pairs read live, the newest first; a wallet with more is told so (complete: false, and the summary)
export const MAX_NAMED = 60; // spenders whose name is looked up, what could take the most first: each is an explorer request
export const MAX_LISTED = 25; // live approvals listed, riskiest first

const TOPICS = [
  toEventSelector("Approval(address,address,uint256)"), // ERC-20 (3 topics) and ERC-721 single tokens (4 topics)
  toEventSelector("ApprovalForAll(address,address,bool)"),
  toEventSelector("Approval(address,address,address,uint160,uint48)"), // Permit2
  toEventSelector("Permit(address,address,address,uint160,uint48,uint48)"), // Permit2
  toEventSelector("Lockdown(address,address,address)"), // Permit2
];

const mc = parseAbi(["struct Call3 { address target; bool allowFailure; bytes callData; }", "struct Result { bool success; bytes returnData; }", "function aggregate3(Call3[] calls) payable returns (Result[] returnData)"]);
const erc20 = parseAbi(["function allowance(address owner, address spender) view returns (uint256)", "function balanceOf(address) view returns (uint256)", "function decimals() view returns (uint8)", "function symbol() view returns (string)", "function approve(address spender, uint256 amount) returns (bool)"]);
const nft = parseAbi(["function isApprovedForAll(address owner, address operator) view returns (bool)", "function setApprovalForAll(address operator, bool approved)", "function name() view returns (string)"]);
const p2 = parseAbi(["function allowance(address owner, address token, address spender) view returns (uint160 amount, uint48 expiration, uint48 nonce)", "struct TokenSpenderPair { address token; address spender; }", "function lockdown(TokenSpenderPair[] approvals)"]);

/** The approval events naming `owner`, oldest first. Throws when the chain can't be read. One search per event, side by
 * side: Robinhood Chain's RPC allows 10M blocks for one event but only 100,000 for "this event or that one", so asking for
 * all five at once would cost hundreds of requests. Permit2's events are searched on Permit2 only. */
export async function approvalLogs(owner, chain, latest, from = 0n) {
  const found = await Promise.all(
    TOPICS.map((topic, i) => logsBetween({ ...(i >= 2 ? { address: PERMIT2 } : {}), topics: [topic, pad(owner)] }, from, latest, chain)),
  );
  const order = (l) => BigInt(l.blockNumber) * 1_000_000n + BigInt(l.logIndex ?? 0);
  return found.flat().sort((a, b) => (order(a) < order(b) ? -1 : order(a) > order(b) ? 1 : 0));
}

/** The last word on each (kind, token, spender) from the events, oldest first in, latest wins. ERC-721 approvals of a
 * single token are left out: they go when the token moves, and a wallet can have thousands. */
export function lastApprovals(logs, owner) {
  const out = new Map();
  for (const l of logs) {
    for (const a of approvalEvents([l], owner)) {
      if (a.kind === "ERC-721") continue;
      const kind = a.kind === "Permit2" ? "permit2" : a.kind === "ERC-20" ? "erc20" : "nft_all";
      const key = `${kind}:${a.token}:${a.spender}`;
      out.delete(key); // re-insert so the order follows the latest event
      out.set(key, { kind, token: a.token, spender: a.spender, block: l.blockNumber ? Number(BigInt(l.blockNumber)) : null, time: l.blockTimestamp ? Number(BigInt(l.blockTimestamp)) : null, tx: l.transactionHash ?? null });
    }
  }
  return [...out.values()];
}

/** The reads that say what is live, for Multicall3: one list of { target, abi, fn, args, key }. */
export function liveReadsFor(owner, pairs) {
  const calls = [];
  const tokens = new Set();
  for (const p of pairs) {
    if (p.kind === "erc20") calls.push({ key: `allow:${p.token}:${p.spender}`, target: p.token, abi: erc20, fn: "allowance", args: [owner, p.spender] });
    if (p.kind === "nft_all") calls.push({ key: `all:${p.token}:${p.spender}`, target: p.token, abi: nft, fn: "isApprovedForAll", args: [owner, p.spender] });
    if (p.kind === "permit2") calls.push({ key: `p2:${p.token}:${p.spender}`, target: PERMIT2, abi: p2, fn: "allowance", args: [owner, p.token, p.spender] });
    if (p.kind !== "nft_all") tokens.add(p.token);
    else if (!tokens.has(`n:${p.token}`)) {
      tokens.add(`n:${p.token}`);
      calls.push({ key: `name:${p.token}`, target: p.token, abi: nft, fn: "name", args: [] });
    }
  }
  for (const t of tokens) {
    if (t.startsWith("n:")) continue;
    calls.push({ key: `bal:${t}`, target: t, abi: erc20, fn: "balanceOf", args: [owner] });
    calls.push({ key: `dec:${t}`, target: t, abi: erc20, fn: "decimals", args: [] });
    calls.push({ key: `sym:${t}`, target: t, abi: erc20, fn: "symbol", args: [] });
    calls.push({ key: `allow:${t}:${PERMIT2}`, target: t, abi: erc20, fn: "allowance", args: [owner, PERMIT2] });
  }
  return calls;
}

/** Runs the reads in one eth_call per 150, side by side, at the latest block. Map(key -> value), null for a read that
 * failed. */
export async function runReads(calls, client) {
  const out = new Map();
  const run = async (group) => {
    const data = encodeFunctionData({ abi: mc, functionName: "aggregate3", args: [group.map((c) => ({ target: c.target, allowFailure: true, callData: encodeFunctionData({ abi: c.abi, functionName: c.fn, args: c.args }) }))] });
    const r = await client.call({ to: MULTICALL3, data });
    const results = decodeFunctionResult({ abi: mc, functionName: "aggregate3", data: r.data });
    results.forEach((res, j) => {
      let v = null;
      try {
        if (res.success && res.returnData !== "0x") v = decodeFunctionResult({ abi: group[j].abi, functionName: group[j].fn, data: res.returnData });
      } catch {
        v = null;
      }
      out.set(group[j].key, v);
    });
  };
  const groups = [];
  for (let i = 0; i < calls.length; i += 150) groups.push(calls.slice(i, i + 150));
  await Promise.all(groups.map(run));
  return out;
}

const units = (v, decimals) => (v === null || v === undefined ? null : Number(formatUnits(v, decimals ?? 18)));

/** The unsigned transaction that revokes one approval, for the owner to sign. */
export function revokeFor(a) {
  if (a.kind === "erc20") return { to: a.token, value: "0", data: encodeFunctionData({ abi: erc20, functionName: "approve", args: [a.spender, 0n] }) };
  if (a.kind === "nft_all") return { to: a.token, value: "0", data: encodeFunctionData({ abi: nft, functionName: "setApprovalForAll", args: [a.spender, false] }) };
  return { to: PERMIT2, value: "0", data: encodeFunctionData({ abi: p2, functionName: "lockdown", args: [[{ token: a.token, spender: a.spender }]] }) };
}

/**
 * Which approvals are live, with amounts in token units and what each could take now. `reads` is runReads' Map,
 * `nowSec` the chain's time. Pure. A read that failed leaves the approval out (it can't be shown live or revoked).
 */
export function liveApprovals(pairs, reads, nowSec) {
  const out = [];
  for (const p of pairs) {
    const dec = reads.get(`dec:${p.token}`);
    const decimals = dec === null || dec === undefined ? null : Number(dec);
    const symbol = reads.get(`sym:${p.token}`) ?? null;
    const balance = reads.get(`bal:${p.token}`) ?? null;
    if (p.kind === "erc20") {
      const amount = reads.get(`allow:${p.token}:${p.spender}`);
      if (typeof amount !== "bigint" || amount === 0n) continue;
      const unlimited = amount >= UNLIMITED;
      const take = balance === null ? null : amount < balance ? amount : balance;
      out.push({ ...p, symbol, decimals, unlimited, amount: unlimited ? "unlimited" : units(amount, decimals), balance: units(balance, decimals), at_risk: units(take, decimals) });
    } else if (p.kind === "permit2") {
      const r = reads.get(`p2:${p.token}:${p.spender}`);
      if (!r) continue;
      const [amount, expiration] = r;
      if (amount === 0n || Number(expiration) <= nowSec) continue;
      // A Permit2 allowance can only move tokens the wallet also approved to Permit2 itself.
      const base = reads.get(`allow:${p.token}:${PERMIT2}`);
      const usable = typeof base === "bigint" ? (base < amount ? base : amount) : null;
      const take = usable === null || balance === null ? null : usable < balance ? usable : balance;
      const unlimited = amount >= MAX_UINT160;
      out.push({ ...p, symbol, decimals, unlimited, amount: unlimited ? "unlimited" : units(amount, decimals), expires: new Date(Number(expiration) * 1000).toISOString(), balance: units(balance, decimals), at_risk: units(take, decimals) });
    } else {
      if (reads.get(`all:${p.token}:${p.spender}`) !== true) continue;
      out.push({ ...p, symbol: reads.get(`name:${p.token}`) ?? null, decimals: null, unlimited: true, amount: "all", balance: null, at_risk: "every item of this collection" });
    }
  }
  return out;
}

const SEVERITY = { high: 0, medium: 1, low: 2 };

/** The live approvals' spenders, those that could take something now first, then the newest approvals. */
export function spendersByRisk(live) {
  const takes = (a) => (a.at_risk === 0 ? 0 : 1);
  return [...new Set([...live].sort((a, b) => takes(b) - takes(a) || Number(b.unlimited) - Number(a.unlimited) || (b.block ?? 0) - (a.block ?? 0)).map((a) => a.spender))];
}

/**
 * Flags on each live approval, from what the spender is: `spenders` is Map(address -> { kind, name, known, sanctioned,
 * unasked }). `unasked` means its name wasn't looked up (past MAX_NAMED), so it isn't called unnamed.
 * Adds `spender`, `flags`, `revoke` and sorts the riskiest first. Pure.
 */
export function judgeApprovals(live, spenders) {
  const out = live.map((a) => {
    const s = spenders.get(a.spender) ?? { kind: null, name: null, known: false, sanctioned: [] };
    const flags = [];
    const flag = (severity, code, text) => flags.push({ code, severity, text });
    if (s.sanctioned?.length) flag("high", "spender_sanctioned", "The spender is on OFAC's sanctions list.");
    if (s.kind === "wallet" || s.kind === "smart_wallet")
      flag("high", "spender_is_wallet", "The spender is a wallet, not a contract: a person can move these tokens whenever they want. Drainers ask for exactly this.");
    if (s.kind === "contract" && !s.name && !s.known && !s.unasked) flag("medium", "unnamed_spender", "The spender is a contract with no verified name and isn't on Autonomo's list.");
    if (a.unlimited) flag(s.known ? "low" : "medium", "unlimited", a.kind === "nft_all" ? "The spender can move every item of this collection." : "The approval has no limit.");
    const { block, time, tx, ...rest } = a;
    return {
      ...rest,
      spender: { address: a.spender, kind: s.kind, name: s.name },
      approved: { block, time: time ? new Date(time * 1000).toISOString() : null, tx },
      flags,
      revoke: revokeFor(a),
    };
  });
  // Riskiest first: the worst flag, then how many flags, then whether it can take anything now (a balance of 0 leaves
  // nothing to take until tokens come back; unknown counts as something), then no limit. Amounts aren't compared: they
  // are in different tokens, and 50 USDG is not more than 2 WETH.
  const worst = (x) => Math.min(...x.flags.map((f) => SEVERITY[f.severity]), 3);
  const serious = (x) => x.flags.filter((f) => f.severity !== "low").length;
  const takes = (x) => (x.at_risk === 0 ? 0 : 1);
  return out.sort((x, y) => worst(x) - worst(y) || serious(y) - serious(x) || takes(y) - takes(x) || Number(y.unlimited) - Number(x.unlimited));
}


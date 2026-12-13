import { createHmac } from "node:crypto";
import { encodeAbiParameters, keccak256, parseAbi, toHex, type Hex } from "viem";

// Allowance mode for the hosted MCP server: the rules, kept free of the chain and the database so they can be tested.
//
// An agent whose calls come from an AI provider's servers (the Grok API, OpenAI, Claude's connector) can't sign per
// call. Its developer opens an allowance on the AgentAllowance contract instead: capped, with an end date, revocable,
// the money staying in the developer's wallet. The agent then sends an agent key with each request, in the
// Authorization header, and each call it makes is charged from the allowance to the API's payee.
//
// The agent key is "<owner address>.<64 hex characters>". The second part is a random secret made in the developer's
// browser. Only its hash is on chain, in the allowance's id: keccak256(abi.encode(owner, keccak256(secret))). The key
// signs nothing; whoever holds it can have calls charged to the allowance, within its caps. This server keeps nothing
// of it.
//
// One wallet can open several allowances, but its balance and its approval are shared by all of them. So the rules
// below go by wallet, not by key: one call at a time per wallet, and a charge that failed after its call was served is
// owed by the wallet and retried before any of its keys is served again.
//
// OFF unless HOSTED_MCP_ALLOWANCE=on and both AGENT_ALLOWANCE_ADDRESS and AGENT_ALLOWANCE_OPERATOR_KEY are set. The
// contract isn't audited yet (contracts/robinhood/AGENT_ALLOWANCE.md).

export const ALLOWANCE_NETWORK = "eip155:4663";

/**
 * How long a wallet's lock lasts: one call at a time per wallet, so two can't pass its caps, balance or approval
 * together. Longer than /mcp's maxDuration, so a lock never ends while its call still runs.
 */
export const LOCK_MS = 180_000;
/** A charge still owed after this long is dropped (the team was told when it failed). */
export const OWED_MAX_MS = 30 * 86_400_000;
/** An allowance ending sooner than this serves no more calls: the charge after the call could come too late. */
export const EXPIRY_MARGIN_S = 120n;
/**
 * The cheapest call an allowance pays for, in USDG's 6 decimals: $0.01. Each charge is one transaction, paid by the
 * operator, of about $0.01 of gas at Dec 2026 prices; a cheaper call costs more to charge than it brings.
 */
export const MIN_CHARGE_USDG = 10_000n;
export const USDG_ADDRESS = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";

export const ALLOWANCE_ABI = parseAbi([
  "function allowanceOf(bytes32 id) view returns ((address owner, uint64 expiry, bool closed, address token, uint64 day, uint128 totalCap, uint128 spent, uint128 perCallCap, uint128 dailyCap, uint128 daySpent))",
  "function chargeable(bytes32 id) view returns (uint256)",
  "function isPayee(address recipient) view returns (bool)",
  "function operator() view returns (address)",
  "function paused() view returns (bool)",
  "function charge(bytes32 id, address recipient, uint128 amount, bytes32 callId) returns (address)",
  "function charged(bytes32 id, bytes32 callId) view returns (bool)",
  "function factory() view returns (address)",
  "error UnknownAllowance()",
  "error AllowanceClosed()",
  "error AllowanceExpired()",
  "error NotOperator()",
  "error ZeroAmount()",
  "error OverPerCallCap()",
  "error OverTotalCap()",
  "error OverDailyCap()",
  "error PayeeNotListed()",
  "error AlreadyCharged()",
  "error EnforcedPause()",
  "error TransferFailed()",
  "event Charged(bytes32 indexed id, address indexed owner, address indexed recipient, address token, uint128 amount, bytes32 callId, address splitter)",
  "event OperatorSet(address operator, uint64 activeFrom)",
  "event PayeeSet(address indexed recipient, uint64 payableFrom)",
  "event GuardianSet(address guardian)",
  "event MaxTotalCapSet(address indexed token, uint128 cap)",
  "event Paused(address account)",
  "event Unpaused(address account)",
  "event OwnershipTransferStarted(address indexed previousOwner, address indexed newOwner)",
  "event OwnershipTransferred(address indexed previousOwner, address indexed newOwner)",
]);

export type AllowanceEnv = { on: boolean; contract: Hex | null; operatorKey: boolean };

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

/** Whether allowance mode is on: the switch, a contract address and an operator key. */
export function allowanceEnv(env: Record<string, string | undefined> = process.env): AllowanceEnv {
  const contract = env.AGENT_ALLOWANCE_ADDRESS?.trim() ?? "";
  const valid = ADDRESS.test(contract) ? (contract as Hex) : null;
  const operatorKey = Boolean(env.AGENT_ALLOWANCE_OPERATOR_KEY?.trim());
  return { on: env.HOSTED_MCP_ALLOWANCE?.trim() === "on" && valid !== null && operatorKey, contract: valid, operatorKey };
}

export type AgentKey = { owner: Hex; keyHash: Hex; id: Hex };

/** The allowance id an owner opens with a key hash, as the contract computes it. */
export const allowanceId = (owner: Hex, keyHash: Hex): Hex =>
  keccak256(encodeAbiParameters([{ type: "address" }, { type: "bytes32" }], [owner, keyHash]));

/**
 * Reads "<owner>.<secret>" from an Authorization header, with or without "Bearer " (providers differ in whether they
 * add it). Null when there is none or it isn't one.
 */
export function parseAgentKey(header: string | null | undefined): AgentKey | null {
  const m = /^\s*(?:Bearer\s+)?(0x[0-9a-fA-F]{40})\.(?:0x)?([0-9a-fA-F]{64})\s*$/i.exec(header ?? "");
  if (!m) return null;
  const owner = m[1].toLowerCase() as Hex;
  const keyHash = keccak256(`0x${m[2].toLowerCase()}`);
  return { owner, keyHash, id: allowanceId(owner, keyHash) };
}

export type Allowance = {
  owner: string;
  expiry: bigint;
  closed: boolean;
  token: string;
  day: bigint;
  totalCap: bigint;
  spent: bigint;
  perCallCap: bigint;
  dailyCap: bigint;
  daySpent: bigint;
};

type Accept = { scheme?: string; network: string; asset: string; amount: string; payTo: string };

/** The price of a call in the allowance's token, from the gateway's own 402. Null when the API doesn't take it. */
export function priceIn(accepts: Accept[], token: string): bigint | null {
  const a = accepts.find((x) => (x.scheme ?? "exact") === "exact" && x.network === ALLOWANCE_NETWORK && x.asset.toLowerCase() === token.toLowerCase());
  if (!a || !/^\d+$/.test(a.amount)) return null;
  const amount = BigInt(a.amount);
  return amount > 0n ? amount : null;
}

/** Why an allowance can't pay this call, or null when it can. `chargeable` is the contract's own answer. */
export function refusal(a: Allowance | null, chargeable: bigint, price: bigint, now: Date, isPayee: boolean): string | null {
  if (!a || a.owner === "0x0000000000000000000000000000000000000000") return "No open allowance for this agent key.";
  if (a.closed) return "This allowance was closed by its owner.";
  if (BigInt(Math.floor(now.getTime() / 1000)) > a.expiry) return "This allowance has ended.";
  if (BigInt(Math.floor(now.getTime() / 1000)) + EXPIRY_MARGIN_S > a.expiry) return "This allowance ends in less than two minutes, so it serves no more calls.";
  if (!isPayee) return "This API can't be paid from an allowance yet.";
  if (price > a.perCallCap) return "This call costs more than the allowance's cap per call.";
  if (price > a.totalCap - a.spent) return "What is left of the allowance doesn't cover this call.";
  const today = BigInt(Math.floor(now.getTime() / 86_400_000));
  if (price > a.dailyCap - (a.day === today ? a.daySpent : 0n)) return "Today's cap of the allowance is reached. It resets at 00:00 UTC.";
  if (chargeable < price) return "The wallet behind the allowance can't cover this call: its balance or its approval is too low, or allowances are paused.";
  return null;
}

/** The names of a wallet's lock and owed charge in desk_state (src/db/schema.ts), the database's small named values. */
export const lockName = (owner: string) => `mcp_allowance_lock:${owner.toLowerCase()}`;
export const OWED_PREFIX = "mcp_allowance_owed:";
export const owedName = (owner: string) => `${OWED_PREFIX}${owner.toLowerCase()}`;

/**
 * A charge not seen to land after its call was served: owed by the wallet. A charge can land after the server stopped
 * waiting for it (Dec 13, 2026: a slow RPC took ~35 s), so the contract is asked whether the call id was charged
 * before an owed charge is retried or shown, and the watch settles the ones that landed every 10 minutes. A retry is
 * the same charge, same allowance and same call id, so it can't be charged twice: the contract refuses a call id it
 * has charged (AlreadyCharged).
 *
 * `row` is the call's row in gateway_calls, marked paid once the charge is seen; `tx` the last charge sent for it, if
 * one was. Charges owed before these were kept have neither.
 */
export type Owed = { id: Hex; recipient: string; amount: string; callId: Hex; token: string; slug: string; at: string; row?: number; tx?: string };

/** 32 bytes in hex: allowance ids, call ids, transaction hashes. */
export const BYTES32 = /^0x[0-9a-f]{64}$/i;

export function parseOwed(value: string | null): Owed | null {
  if (!value) return null;
  try {
    const { row, tx, ...o } = JSON.parse(value) as Owed;
    if (!BYTES32.test(o.id) || !BYTES32.test(o.callId) || !/^\d+$/.test(o.amount)) return null;
    return { ...o, ...(Number.isSafeInteger(row) && row! > 0 ? { row } : {}), ...(typeof tx === "string" && BYTES32.test(tx) ? { tx } : {}) };
  } catch {
    return null;
  }
}

// Call ids: 16 random bytes, then 16 bytes of an HMAC of them with a server secret. Every charge this server makes
// carries one, so the watch (allowance-watch.ts) can tell a charge made with a stolen operator key: it can't sign its
// call ids without the secret too.
const tag = (secret: string, random: string) => createHmac("sha256", secret).update(`autonomo-allowance-call:${random}`).digest("hex").slice(0, 32);

export function makeCallId(secret: string, random: Uint8Array): Hex {
  const r = toHex(random).slice(2, 34).padEnd(32, "0");
  return `0x${r}${tag(secret, r)}`;
}

export function isOurCallId(secret: string, callId: string): boolean {
  const m = /^0x([0-9a-f]{32})([0-9a-f]{32})$/i.exec(callId);
  return m !== null && tag(secret, m[1].toLowerCase()) === m[2].toLowerCase();
}

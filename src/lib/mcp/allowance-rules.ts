import { encodeAbiParameters, keccak256, parseAbi, type Hex } from "viem";

// Allowance mode for the hosted MCP server: the rules, kept free of the chain and the database so they can be tested.
//
// An agent whose calls come from an AI provider's servers (the Grok API, OpenAI, Claude's connector) can't sign per
// call. Its developer opens an allowance on the AgentAllowance contract instead: capped, with an end date, revocable,
// the money staying in the developer's wallet. The agent then sends an agent key with each request, in the
// Authorization header, and each call it makes is charged from the allowance to the API's payee.
//
// The agent key is "<owner address>.<64 hex characters>". The second part is a random secret made in the developer's
// browser. Only its hash is on chain, in the allowance's id: keccak256(abi.encode(owner, keccak256(secret))). The key
// signs nothing and moves nothing; this server keeps nothing of it.
//
// OFF unless HOSTED_MCP_ALLOWANCE=on and both AGENT_ALLOWANCE_ADDRESS and AGENT_ALLOWANCE_OPERATOR_KEY are set. The
// contract is not deployed: it waits for an outside review (contracts/robinhood/AGENT_ALLOWANCE.md on its branch).

export const ALLOWANCE_NETWORK = "eip155:4663";

/** How long a key's calls wait for each other: one call at a time per key, so two can't pass the caps together. */
export const LOCK_MS = 90_000;
/** After a charge fails, the key serves nothing for this long, and then only once the allowance covers a call again. */
export const BLOCK_MS = 10 * 60_000;

export const ALLOWANCE_ABI = parseAbi([
  "function allowanceOf(bytes32 id) view returns ((address owner, uint64 expiry, bool closed, address token, uint64 day, uint128 totalCap, uint128 spent, uint128 perCallCap, uint128 dailyCap, uint128 daySpent))",
  "function chargeable(bytes32 id) view returns (uint256)",
  "function isPayee(address recipient) view returns (bool)",
  "function operator() view returns (address)",
  "function paused() view returns (bool)",
  "function charge(bytes32 id, address recipient, uint128 amount, bytes32 callId) returns (address)",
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
  if (!isPayee) return "This API can't be paid from an allowance yet.";
  if (price > a.perCallCap) return "This call costs more than the allowance's cap per call.";
  if (price > a.totalCap - a.spent) return "What is left of the allowance doesn't cover this call.";
  const today = BigInt(Math.floor(now.getTime() / 86_400_000));
  if (price > a.dailyCap - (a.day === today ? a.daySpent : 0n)) return "Today's cap of the allowance is reached. It resets at 00:00 UTC.";
  if (chargeable < price) return "The wallet behind the allowance can't cover this call: its balance or its approval is too low, or allowances are paused.";
  return null;
}

/** The names of the key's lock and block in desk_state (src/db/schema.ts), the database's small named values. */
export const lockName = (id: Hex) => `mcp_allowance_lock:${id}`;
export const blockName = (id: Hex) => `mcp_allowance_block:${id}`;

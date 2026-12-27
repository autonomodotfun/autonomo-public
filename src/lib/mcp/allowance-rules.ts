import { createHmac } from "node:crypto";
import { encodeAbiParameters, keccak256, parseAbi, toHex, type Hex } from "viem";

// Allowance mode for the hosted MCP server: the rules, kept free of the chain and the database so they can be tested.
//
// An agent whose calls come from an AI provider's servers (the Grok API, OpenAI, Claude's connector) can't sign per
// call. Its developer opens an allowance on the allowance contract instead: capped, with an end date, revocable,
// the money staying in the developer's wallet. The agent then sends an agent key with each request, in the
// Authorization header, and each call it makes is charged from the allowance to the API's payee.
//
// The contract is AgentKeys, or the first version before it, AgentAllowance: AGENT_ALLOWANCE_ADDRESS names the one in
// use, and this server works with either. They differ in one rule (hasPayeeRule below): on AgentKeys an allowance pays
// only the payees that were payable at the moment its owner named when opening it, or when last accepting the payees.
//
// The agent key is "<owner address>.<64 hex characters>". The second part is a random secret made in the developer's
// browser. Only its hash is on chain, in the allowance's id: keccak256(abi.encode(owner, keccak256(secret))). The key
// signs nothing; whoever holds it can have calls charged to the allowance, within its caps. This server keeps nothing
// of it.
//
// One wallet can open several allowances, but its balance and its approval are shared by all of them. So the rules
// below go by wallet, not by key: one call at a time per wallet. An answer is only given once its charge has landed;
// a charge sent and not yet seen to land holds the answer, and the wallet's next call waits until that charge has
// landed or can no longer land (allowance-mode.ts).
//
// OFF unless HOSTED_MCP_ALLOWANCE=on and AGENT_ALLOWANCE_ADDRESS, AGENT_ALLOWANCE_OPERATOR_KEY and
// AGENT_ALLOWANCE_CALL_SECRET are all set. The contracts' notes: contracts/robinhood/AGENT_KEYS.md and, for the first
// version, AGENT_ALLOWANCE.md.

export const ALLOWANCE_NETWORK = "eip155:4663";

/**
 * How long a wallet's lock lasts: one call at a time per wallet, so two can't pass its caps, balance or approval
 * together. Longer than /mcp's maxDuration, so a lock never ends while its call still runs.
 */
export const LOCK_MS = 180_000;
/** How long an answer held for a charge that landed late can still be fetched with the allowance tool. */
export const HELD_MS = 3_600_000;
/** How long a charge owed under the old rules (before Dec 17, 2026) was kept: the reach of the lookup for its transaction. */
export const OWED_MAX_MS = 30 * 86_400_000;
/**
 * How long a key's last paid call is kept, so the same call again gets its answer without a second charge. A client
 * can deliver a call late: on Dec 17, 2026 Claude Code gave up on a call after 60 s and asked again; the first request
 * reached us only 77 s after it was sent, after the second had been answered and charged, and was charged too.
 */
export const REPEAT_MS = 120_000;
/** A sent charge not seen to land is looked at this many times at most, this far apart, before its answer is held. */
export const PENDING_LOOKS = 8;
export const PENDING_STEP_MS = 3_000;
/**
 * How long a call has, from its start, to see its charge land. After that no new look is started and the call answers
 * that its answer is held: well inside /mcp's maxDuration (150 s), so a call always gets to say so itself. The charge
 * and its answer are stored before the charge is sent, so nothing depends on the call living that long.
 */
export const CALL_BUDGET_MS = 100_000;
/** A charge isn't sent with less than this left of the call's time: it couldn't be seen to land. Nothing is charged then. */
export const SEND_MARGIN_MS = 10_000;
/** One look at a sent charge answers within this, "unknown" if the chain didn't say in time. */
export const LOOK_MS = 10_000;
/** The call-id secret must be at least this long. */
export const MIN_CALL_SECRET = 32;
/** An allowance ending sooner than this serves no more calls: the charge after the call could come too late. */
export const EXPIRY_MARGIN_S = 120n;
/**
 * The cheapest call an allowance pays for, in USDG's 6 decimals: $0.01. Each charge is one transaction, paid by the
 * operator, of about $0.01 of gas at Dec 2026 prices; a cheaper call costs more to charge than it brings.
 */
export const MIN_CHARGE_USDG = 10_000n;
export const USDG_ADDRESS = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";

/**
 * The first version of the contract, AgentAllowance (deployed Dec 13, 2026). An allowance there pays any payee that is
 * payable when the charge is made, and it has no payeesAsOf and no canPay. Every other address is read as AgentKeys.
 */
export const FIRST_VERSION = "0xa0840302E0aAC4d5b357e882c1625D9dE67cbf28";
/**
 * Whether the contract has AgentKeys' payee rule: an allowance pays only the payees that were payable at the moment its
 * owner named when opening it or last accepting the payees (acceptPayees), so a payee listed later isn't paid from it
 * until then.
 */
export const hasPayeeRule = (contract: string) => contract.toLowerCase() !== FIRST_VERSION.toLowerCase();

/** AgentKeys. The first version has all of it but canPay, PayeeListedLater and the allowance's last field (FIRST_VERSION_ABI). */
export const ALLOWANCE_ABI = parseAbi([
  "function allowanceOf(bytes32 id) view returns ((address owner, uint64 expiry, bool closed, address token, uint64 day, uint128 totalCap, uint128 spent, uint128 perCallCap, uint128 dailyCap, uint128 daySpent, uint64 payeesAsOf))",
  "function chargeable(bytes32 id) view returns (uint256)",
  "function isPayee(address recipient) view returns (bool)",
  "function canPay(bytes32 id, address recipient) view returns (bool)",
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
  "error PayeeListedLater()",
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

/** An allowance as the first version returns it: without payeesAsOf. */
export const FIRST_VERSION_ABI = parseAbi([
  "function allowanceOf(bytes32 id) view returns ((address owner, uint64 expiry, bool closed, address token, uint64 day, uint128 totalCap, uint128 spent, uint128 perCallCap, uint128 dailyCap, uint128 daySpent))",
]);

export type AllowanceEnv = { on: boolean; contract: Hex | null; operatorKey: boolean; callSecret: string | null };

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

/**
 * Whether allowance mode is on: the switch, a contract address, an operator key and the call-id secret
 * (AGENT_ALLOWANCE_CALL_SECRET, its own, at least 32 characters). Without the secret no charge is made, and the watch
 * reports it (allowance-watch.ts).
 */
export function allowanceEnv(env: Record<string, string | undefined> = process.env): AllowanceEnv {
  const contract = env.AGENT_ALLOWANCE_ADDRESS?.trim() ?? "";
  const valid = ADDRESS.test(contract) ? (contract as Hex) : null;
  const operatorKey = Boolean(env.AGENT_ALLOWANCE_OPERATOR_KEY?.trim());
  const secret = env.AGENT_ALLOWANCE_CALL_SECRET?.trim() ?? "";
  const callSecret = secret.length >= MIN_CALL_SECRET ? secret : null;
  return { on: env.HOSTED_MCP_ALLOWANCE?.trim() === "on" && valid !== null && operatorKey && callSecret !== null, contract: valid, operatorKey, callSecret };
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
  /**
   * AgentKeys only: the moment (unix time) whose payees the allowance pays. Its owner names it when opening the
   * allowance (the moment they read the list of payees, never later than the block), and moves it forward with
   * acceptPayees. Absent on the first version, which pays any payable payee.
   */
  payeesAsOf?: bigint;
};

/**
 * Whether an allowance can pay an API's payee. "payable": it can. "later": the payee is payable, but became so after
 * the allowance's owner opened it or last accepted the payees, so this allowance doesn't pay it until its owner accepts
 * the payees again (AgentKeys only). "unlisted": it isn't a payee, or is still in the day after its listing.
 */
export type PayeeState = "payable" | "later" | "unlisted";

/** What a key is told about an API listed after it was made. `page` is the Agent keys page's address. */
export const listedLater = (page: string) =>
  `This agent key doesn't pay this API yet: the API was added after the key was made. The key's owner can include newer APIs at ${page}, with one transaction from the wallet that made the key. The key stays the same.`;

type Accept = { scheme?: string; network: string; asset: string; amount: string; payTo: string };

/** The price of a call in the allowance's token, from the gateway's own 402. Null when the API doesn't take it. */
export function priceIn(accepts: Accept[], token: string): bigint | null {
  const a = accepts.find((x) => (x.scheme ?? "exact") === "exact" && x.network === ALLOWANCE_NETWORK && x.asset.toLowerCase() === token.toLowerCase());
  if (!a || !/^\d+$/.test(a.amount)) return null;
  const amount = BigInt(a.amount);
  return amount > 0n ? amount : null;
}

/**
 * Why an allowance serves nothing any more, or null while it is open: closed by its owner, or past its end. Neither
 * can change back (a close can't be undone, the end is set when the allowance is opened), so a key can be refused on
 * this before anything of its wallet is locked or read (allowance-mode.ts).
 */
export function over(a: Allowance, now: Date): string | null {
  if (a.closed) return "This allowance was closed by its owner.";
  if (BigInt(Math.floor(now.getTime() / 1000)) > a.expiry) return "This allowance has ended.";
  return null;
}

/** The day's cap is reached. What to do about it follows: here for a key's owner, in connect/app-payer.ts for a person in an app. */
export const DAILY_REACHED = "Today's cap of the allowance is reached. It resets at 00:00 UTC.";

/**
 * Why an allowance can't pay this call, or null when it can. `chargeable` is the contract's own answer, `payee` what
 * the contract says of the API's payee for this allowance, and `page` the Agent keys page, named to a key that has to
 * accept a newer payee there.
 */
export function refusal(a: Allowance | null, chargeable: bigint, price: bigint, now: Date, payee: PayeeState, page: string): string | null {
  if (!a || a.owner === "0x0000000000000000000000000000000000000000") return "No open allowance for this agent key.";
  const ended = over(a, now);
  if (ended) return ended;
  if (BigInt(Math.floor(now.getTime() / 1000)) + EXPIRY_MARGIN_S > a.expiry) return "This allowance ends in less than two minutes, so it serves no more calls.";
  if (payee === "later") return listedLater(page);
  if (payee !== "payable") return "This API can't be paid from an allowance yet.";
  if (price > a.perCallCap) return "This call costs more than the allowance's cap per call.";
  if (price > a.totalCap - a.spent) return "What is left of the allowance doesn't cover this call.";
  const today = BigInt(Math.floor(now.getTime() / 86_400_000));
  if (price > a.dailyCap - (a.day === today ? a.daySpent : 0n)) return `${DAILY_REACHED} An allowance's caps can't be changed: for a higher one or none, the key's owner makes a new key at ${page}.`;
  if (chargeable < price) return "The wallet behind the allowance can't cover this call: its balance or its approval is too low, or allowances are paused.";
  return null;
}

/** The names of a wallet's lock, pending charge and held answer in desk_state (src/db/schema.ts), the database's small named values. */
export const lockName = (owner: string) => `mcp_allowance_lock:${owner.toLowerCase()}`;
export const PENDING_PREFIX = "mcp_allowance_pending:";
export const pendingName = (owner: string) => `${PENDING_PREFIX}${owner.toLowerCase()}`;
export const HELD_PREFIX = "mcp_allowance_held:";
export const heldPrefixOf = (owner: string) => `${HELD_PREFIX}${owner.toLowerCase()}:`;
export const heldName = (owner: string, callId: string) => `${heldPrefixOf(owner)}${callId.toLowerCase()}`;
/** A key's last paid call, by the allowance id (see LastCall). */
export const LAST_PREFIX = "mcp_allowance_last:";
export const lastName = (id: string) => `${LAST_PREFIX}${id.toLowerCase()}`;
/** Charges owed under the old rules, before Dec 17, 2026: the watch settles or drops any left (allowance-mode.ts). */
export const OWED_PREFIX = "mcp_allowance_owed:";
/**
 * Where the watch keeps the last block it read on a contract (allowance-watch.ts): one name per contract, so a switch
 * to another contract starts at that one's own start block and reads everything since its deployment. The first
 * version keeps the name it had when it was the only one.
 */
export const watchBlockName = (contract: string) => (hasPayeeRule(contract) ? `mcp_allowance_watch_block:${contract.toLowerCase()}` : "mcp_allowance_watch_block");

/** 32 bytes in hex: allowance ids, call ids, transaction hashes. */
export const BYTES32 = /^0x[0-9a-f]{64}$/i;
const HEX = /^0x[0-9a-f]+$/i;

/**
 * A charge's signed transaction: its hash, its nonce and its bytes, so it can be looked for, and sent again as it is.
 * `contract` is the contract it charges on, so it is looked for there even after AGENT_ALLOWANCE_ADDRESS names another.
 * A charge on record without one was signed before Dec 21, 2026, when the first version was the only contract.
 */
export type Sent = { tx: Hex; nonce: number; raw: Hex; contract?: Hex };

/** The contract a stored charge, or a stored answer, belongs to: the one it names, else the first version (see Sent). */
export const contractOf = (record: { contract?: string }): Hex => (record.contract ?? FIRST_VERSION) as Hex;

/** Where a sent charge stands: its call id charged; it can never land; or not known yet. */
export type ChargeState = "charged" | "failed" | "unknown";

/** What chargeStateOf asks the chain. Any of them may throw: the state is then "unknown". */
export type ChargeReads = {
  /** Whether the contract has charged the call id, now or as of `block`. */
  charged(block?: bigint): Promise<boolean>;
  /** The charge's own receipt, null while it isn't mined (or the node couldn't say). */
  receipt(): Promise<{ status: string; blockNumber: bigint } | null>;
  blockNumber(): Promise<bigint>;
  /** How many of the operator's transactions were mined as of `block`. */
  minedCount(block: bigint): Promise<number>;
  /** Whether the node still has the charge's transaction. */
  has(): Promise<boolean>;
  /** Sends the same signed transaction again. */
  resend(): Promise<void>;
};

/**
 * Where a sent charge stands. "charged" when its call id is charged; "failed" when it can never land (it reverted, or
 * its nonce went to another transaction); else "unknown", and if the node has lost it the same signed transaction is
 * sent again, never a new charge.
 *
 * An RPC address can be answered by several nodes, not all at the same block. So "its nonce went to another
 * transaction" is read at ONE block: the block number once, then the operator's mined count and the call id as of that
 * block. A node that doesn't have that block yet fails the read, which ends in "unknown". Read apart, a count from a
 * node ahead and a call id from a node behind would call a charge that landed "failed". The call id beside a receipt is
 * read as of the receipt's block for the same reason.
 */
export async function chargeStateOf(nonce: number, r: ChargeReads): Promise<ChargeState> {
  try {
    if (await r.charged()) return "charged";
    const receipt = await r.receipt().catch(() => null);
    // Mined and reverted: its nonce is spent, so it can never land.
    if (receipt) return receipt.status === "success" ? ((await r.charged(receipt.blockNumber)) ? "charged" : "unknown") : "failed";
    const block = await r.blockNumber();
    // Its nonce went to another transaction: it can never land, unless that transaction was this one.
    if ((await r.minedCount(block)) > nonce) return (await r.charged(block)) ? "charged" : "failed";
    // Its nonce is still free. If the node has lost it, the same signed transaction goes again: never a new charge.
    if (!(await r.has().catch(() => false))) await r.resend().catch((e) => console.error("allowance charge resend failed", (e as Error)?.name));
    return "unknown";
  } catch (e) {
    console.error("allowance charge state lookup failed", (e as Error)?.name);
    return "unknown";
  }
}

/**
 * A charge on its way: stored, with its answer (Held), once it is signed and before it is sent, and removed when the
 * call sees it land or sees that it can't. If the call ends first, or is stopped, the record stays: the wallet's next
 * call waits until the charge has landed or can no longer land, and the watch settles it too. If the node loses it, it
 * is sent again as it is; another transaction is signed for the call, and takes its place here, only once this one can
 * never land. So the call can't be charged twice; the contract also refuses a call id it has charged (AlreadyCharged).
 *
 * `row` is the call's row in gateway_calls, marked paid once the charge is seen.
 */
export type Pending = Sent & { id: Hex; recipient: string; amount: string; callId: Hex; token: string; slug: string; at: string; row?: number };

export function parsePending(value: string | null): Pending | null {
  if (!value) return null;
  try {
    const { row, ...p } = JSON.parse(value) as Pending;
    if (!BYTES32.test(p.id) || !BYTES32.test(p.callId) || !BYTES32.test(p.tx) || !/^\d+$/.test(p.amount)) return null;
    if (!Number.isSafeInteger(p.nonce) || p.nonce < 0 || typeof p.raw !== "string" || !HEX.test(p.raw)) return null;
    if (p.contract !== undefined && (typeof p.contract !== "string" || !ADDRESS.test(p.contract))) return null;
    return { ...p, ...(Number.isSafeInteger(row) && row! > 0 ? { row } : {}) };
  } catch {
    return null;
  }
}

/**
 * The answer of a call, stored before its charge is sent. Removed when the call gives it itself; if the call ended or
 * was stopped before its charge was seen to land, the allowance tool gives it once the charge has landed, for HELD_MS.
 */
export type Held = { id: Hex; callId: Hex; slug: string; at: string; answer: string; contract?: Hex };

export function parseHeld(value: string | null): Held | null {
  if (!value) return null;
  try {
    const h = JSON.parse(value) as Held;
    if (!BYTES32.test(h.id) || !BYTES32.test(h.callId) || typeof h.answer !== "string" || Number.isNaN(Date.parse(h.at))) return null;
    if (h.contract !== undefined && (typeof h.contract !== "string" || !ADDRESS.test(h.contract))) return null;
    return h;
  } catch {
    return null;
  }
}

/**
 * A key's last paid call: the same API and path from the same key within REPEAT_MS gets this answer again, not a
 * second charge. `charged` is the amount as the agent was told it, `tx` the charge's transaction.
 */
export type LastCall = { id: Hex; slug: string; path: string; at: string; tx: string; charged: string; answer: string };

export function parseLast(value: string | null): LastCall | null {
  if (!value) return null;
  try {
    const l = JSON.parse(value) as LastCall;
    if (!BYTES32.test(l.id) || typeof l.slug !== "string" || typeof l.path !== "string" || typeof l.tx !== "string") return null;
    if (typeof l.charged !== "string" || typeof l.answer !== "string" || Number.isNaN(Date.parse(l.at))) return null;
    return l;
  } catch {
    return null;
  }
}

/** A charge owed under the old rules (before Dec 17, 2026), when an answer was given before its charge landed. */
export type Owed = { id: Hex; recipient: string; amount: string; callId: Hex; token: string; slug: string; at: string; row?: number; tx?: string };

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

// Call ids: 16 random bytes, then 16 bytes of an HMAC with the call-id secret over the chain, the contract, the
// allowance, the payee, the amount and those random bytes. Every charge this server makes carries one, so the watch
// (allowance-watch.ts) can tell a charge made with a stolen operator key: it can't sign a call id for a charge without
// the secret too, and a call id copied from another charge doesn't fit this one's allowance, payee or amount.
export type CallFields = { contract: string; id: string; recipient: string; amount: bigint | string };

const CHAIN_ID = ALLOWANCE_NETWORK.split(":")[1];
const tag = (secret: string, f: CallFields, random: string) =>
  createHmac("sha256", secret)
    .update(`autonomo-allowance-call:v2:${CHAIN_ID}:${f.contract.toLowerCase()}:${f.id.toLowerCase()}:${f.recipient.toLowerCase()}:${String(f.amount)}:${random}`)
    .digest("hex")
    .slice(0, 32);

export function makeCallId(secret: string, f: CallFields, random: Uint8Array): Hex {
  if (secret.length < MIN_CALL_SECRET) throw new Error("AGENT_ALLOWANCE_CALL_SECRET isn't set");
  const r = toHex(random).slice(2, 34).padEnd(32, "0");
  return `0x${r}${tag(secret, f, r)}`;
}

/** Whether a charge's call id was signed by this server for exactly this charge. */
export function isOurCallId(secret: string, f: CallFields & { callId: string }): boolean {
  if (secret.length < MIN_CALL_SECRET) return false;
  const m = /^0x([0-9a-f]{32})([0-9a-f]{32})$/i.exec(f.callId);
  return m !== null && tag(secret, f, m[1].toLowerCase()) === m[2].toLowerCase();
}

import { encodeFunctionData, parseAbi } from "viem";

// The provider bond's rules that don't need the chain: who shows as Bonded, what state a slash is in, and the calls a
// creator sends. Shared by server and client code, and tested offline (bond-rules.test.ts).
//
// Contract: contracts/robinhood/src/ProviderBondV2.sol. One bond per wallet, the wallet that gets paid.

/** How long the site hides the Bonded badge after a slash runs. The contract's SLASH_INTERVAL, in seconds. */
export const SLASH_INTERVAL_S = 30 * 24 * 3600;
/** How long a slash can still run after its dispute window. The contract's EXECUTION_GRACE, in seconds. */
export const EXECUTION_GRACE_S = 7 * 24 * 3600;

export const bondAbi = parseAbi([
  "function deposit(uint256 amount)",
  "function requestWithdraw(uint256 amount)",
  "function cancelWithdraw()",
  "function withdraw()",
  "function bonds(address) view returns (uint128 amount, uint128 pendingWithdraw, uint64 withdrawReadyAt)",
  "function nextSlashAt(address) view returns (uint64)",
  "function activeSlashOf(address) view returns (uint256)",
  "function nextSlashId() view returns (uint256)",
  "function slashes(uint256) view returns (address provider, uint64 proposedAt, uint16 refundBps, address payer, uint128 amount, uint64 executableAt, bytes32 reason)",
  "function minBond() view returns (uint128)",
  "function cooldown() view returns (uint64)",
  "function disputeWindow() view returns (uint64)",
  "function maxSlashBps() view returns (uint16)",
  "function refundBps() view returns (uint16)",
  "function slasher() view returns (address)",
  "function owner() view returns (address)",
  "function totalBonded() view returns (uint256)",
  "function token() view returns (address)",
  "event SlashProposed(uint256 indexed id, address indexed provider, address indexed payer, uint256 amount, bytes32 reason, uint256 executableAt)",
  "event SlashCancelled(uint256 indexed id, address indexed provider)",
  "event SlashExecuted(uint256 indexed id, address indexed provider, uint256 refunded, uint256 burned)",
  "event SlashesVoided(uint64 newEpoch)",
]);
export const approveAbi = parseAbi(["function approve(address spender, uint256 amount) returns (bool)"]);

/** A wallet's bond as the contract stores it. Amounts are in the token's smallest unit, times in unix seconds. */
export type BondState = {
  amount: bigint;
  pendingWithdraw: bigint;
  withdrawReadyAt: number;
  /** Set when a slash runs: that time plus 30 days. 0 when the wallet was never slashed. */
  nextSlashAt: number;
  /**
   * The slash that can still run against this wallet, 0 when there is none: the contract's activeSlashOf. A slash that
   * expired without running, or that was voided when the slasher was replaced, is not in it, and holds nothing back.
   */
  openSlashId: bigint;
};

/**
 * Where a wallet stands against the amount it is held to (`required`, in the token's smallest unit: see lockStanding).
 * `active` is what counts: locked tokens minus any amount the creator asked to take out. The badge needs more than
 * `meets`: after a slash runs it stays hidden for 30 days, even when what is left is still above the amount.
 */
export function bondStanding(s: BondState, required: bigint, now: number) {
  const active = s.amount - s.pendingWithdraw;
  const meets = required > 0n && active >= required;
  const hiddenUntil = s.nextSlashAt > now ? s.nextSlashAt : null;
  return { active, meets, bonded: meets && hiddenUntil === null, hiddenUntil };
}

/** Bonded is about $100 of $AUTONOMO, rounded to this many whole tokens. */
export const BOND_ROUND_TOKENS = 10_000;
const WEI = 10n ** 18n;

/**
 * Whole tokens worth `usd` at a price, rounded to the nearest 10,000, and never below the contract's own minimum
 * (`floorTokens`), which isBonded() on-chain still applies.
 */
export function bondTokensFor(usd: number, priceUsd: number, floorTokens: number) {
  if (!(usd > 0) || !(priceUsd > 0)) throw new Error("bad price for the bond amount");
  const tokens = Math.round(usd / priceUsd / BOND_ROUND_TOKENS) * BOND_ROUND_TOKENS;
  return Math.max(tokens, floorTokens, BOND_ROUND_TOKENS);
}

export type LockChange = "none" | "insert" | "lower" | "drop";

/**
 * The amount a wallet is held to, with the same lock as Verified. A wallet that qualifies keeps its amount: it never
 * has to lock more, and the amount moves down when the weekly one falls below it. A wallet found below its amount loses
 * the lock and qualifies again at the weekly amount. `lock` and `weekly` are whole tokens; `active` is in the token's
 * smallest unit.
 */
export function lockStanding(lock: number | null, weekly: number, active: bigint) {
  const tokens = lock === null ? weekly : Math.min(lock, weekly);
  const meets = active >= BigInt(tokens) * WEI;
  let change: LockChange = "none";
  if (lock !== null && !meets) change = "drop";
  else if (lock !== null && tokens < lock) change = "lower";
  else if (lock === null && meets) change = "insert";
  return { tokens: meets ? tokens : weekly, locked: meets, change, saveTokens: tokens };
}

export type SlashStatus = "waiting" | "ready" | "expired" | "voided" | "executed" | "cancelled";

/**
 * The state of a slash that is still open on-chain, from its dispute window. A voided slash can't run whatever its
 * window says: the owner replaced the slasher that opened it, or voided the open slashes.
 */
export function openSlashStatus(executableAt: number, now: number, voided = false): SlashStatus {
  if (voided) return "voided";
  if (now < executableAt) return "waiting";
  return now > executableAt + EXECUTION_GRACE_S ? "expired" : "ready";
}

/** Whether an open slash can still run: it is waiting or ready. An expired or voided one can only be cleared. */
export const slashIsLive = (status: SlashStatus) => status === "waiting" || status === "ready";

/** One of the contract's slash events, as read from the chain. */
export type SlashLog = { transactionHash: string; blockNumber: bigint } & (
  | { eventName: "SlashProposed"; args: { id: bigint; provider: string; payer: string; amount: bigint; reason: `0x${string}`; executableAt: bigint } }
  | { eventName: "SlashCancelled"; args: { id: bigint; provider: string } }
  | { eventName: "SlashExecuted"; args: { id: bigint; provider: string; refunded: bigint; burned: bigint } }
  | { eventName: "SlashesVoided"; args: { newEpoch: bigint } }
);

export type FoldedSlash = {
  id: number;
  provider: string;
  /** Who gets the refund share. Null when the whole slash is burned. */
  payer: string | null;
  amount: string;
  /** The hash of the evidence, as stored on-chain. */
  reason: `0x${string}`;
  /** When the dispute window ends, in unix seconds. */
  executableAt: number;
  proposedTx: string;
  proposedBlock: bigint;
  /** "open" slashes are waiting, ready to run, expired or voided: see openSlashStatus(). */
  state: "open" | "executed" | "cancelled";
  /** Voided while open: the slasher was replaced, or the owner voided the open slashes. It can't run. */
  voided: boolean;
  refunded: string | null;
  burned: string | null;
  closedTx: string | null;
  closedBlock: bigint | null;
};

/**
 * The slash list from the contract's events, given in chain order: newest slash first. SlashesVoided names no slash,
 * so it voids every slash open at that point; one opened afterwards is not touched by it.
 */
export function foldSlashLogs(logs: SlashLog[]): FoldedSlash[] {
  const byId = new Map<number, FoldedSlash>();
  for (const log of logs) {
    if (log.eventName === "SlashesVoided") {
      for (const s of byId.values()) if (s.state === "open") s.voided = true;
      continue;
    }
    const id = Number(log.args.id);
    if (log.eventName === "SlashProposed") {
      const payer = log.args.payer.toLowerCase();
      byId.set(id, {
        id,
        provider: log.args.provider.toLowerCase(),
        payer: /^0x0{40}$/.test(payer) ? null : payer,
        amount: log.args.amount.toString(),
        reason: log.args.reason,
        executableAt: Number(log.args.executableAt),
        proposedTx: log.transactionHash,
        proposedBlock: log.blockNumber,
        state: "open",
        voided: false,
        refunded: null,
        burned: null,
        closedTx: null,
        closedBlock: null,
      });
      continue;
    }
    const slash = byId.get(id);
    if (!slash) continue;
    slash.closedTx = log.transactionHash;
    slash.closedBlock = log.blockNumber;
    if (log.eventName === "SlashExecuted") {
      slash.state = "executed";
      slash.refunded = log.args.refunded.toString();
      slash.burned = log.args.burned.toString();
    } else {
      slash.state = "cancelled";
    }
  }
  return [...byId.values()].sort((a, b) => b.id - a.id);
}

// ---------- a slash follows the API ----------
//
// The bond is on a wallet, and an API can move to another wallet. Without the rules below, an API whose wallet was
// slashed could move to a second bonded wallet and show Bonded again with an empty slash history.

/** One change of where an API is paid: the wallet the row names as left, the wallet moved to, and when (unix seconds). */
export type PayeeSwitch = { from: string; to: string; at: number };
/** A wallet an API was paid at before its current one, and when it left it (unix seconds). */
export type EarlierPayee = { wallet: string; until: number };

/**
 * The wallets an API was paid at before `current`, from its payout changes, oldest first. The first change's `from` is
 * where the API started. After that, each change's `to` is where it was paid until the next one: a payout change names
 * the sign-in wallet as `from` every time, which is only the paid wallet before the first one. A wallet the API has
 * come back to is not an earlier one.
 */
export function earlierPayees(switches: PayeeSwitch[], current: string): EarlierPayee[] {
  const left = new Map<string, number>();
  let payee = switches[0]?.from.toLowerCase();
  for (const s of switches) {
    if (payee) left.set(payee, Math.max(left.get(payee) ?? 0, s.at));
    payee = s.to.toLowerCase();
  }
  left.delete(current.toLowerCase());
  return [...left].map(([wallet, until]) => ({ wallet, until }));
}

/**
 * Whether a slash on an earlier wallet counts against the API: it was opened while the API was paid there, or in the
 * 30 days after it left. That covers a creator who moves once a slash is open, or once the calls that will be slashed
 * have failed. A slash opened later than that is about what the wallet did without this API.
 */
export function carriesSlash(earlier: EarlierPayee[], slash: { provider: string; proposedAt: number }) {
  return earlier.some((e) => e.wallet === slash.provider && slash.proposedAt <= e.until + SLASH_INTERVAL_S);
}

/** The day the badge comes back after the slashes an API carries: 30 days after the last one ran. Null when none hides it. */
export function carriedHiddenUntil(carried: { state: string; closedAt: number | null }[], now: number) {
  let until = 0;
  for (const s of carried) if (s.state === "executed" && s.closedAt !== null) until = Math.max(until, s.closedAt + SLASH_INTERVAL_S);
  return until > now ? until : null;
}

/**
 * When a withdrawal asked for at `now` can be taken out: after the cooldown, and never later than `nextSlashAt`, the
 * day a second slash becomes possible. So a creator who was slashed can always leave first. This is the time the
 * contract's requestWithdraw sets. `nextSlashAt` is 0 for a wallet that was never slashed.
 */
export function withdrawReadyIfAsked(now: number, cooldownS: number, nextSlashAt: number) {
  const readyAt = now + cooldownS;
  return nextSlashAt > now && readyAt > nextSlashAt ? nextSlashAt : readyAt;
}

/** How many more tokens a wallet needs to lock to reach the amount it is held to. 0 when it already does. */
export function shortOfMinimum(s: BondState, required: bigint) {
  const active = s.amount - s.pendingWithdraw;
  return active >= required ? 0n : required - active;
}

export type BondCall = { to: string; data: `0x${string}`; label: string };

/** The two calls that lock `amount`: an approval for exactly that amount, then the deposit. */
export function depositCalls(token: string, bond: string, amount: bigint): BondCall[] {
  return [
    { to: token, data: encodeFunctionData({ abi: approveAbi, functionName: "approve", args: [bond as `0x${string}`, amount] }), label: "Approve" },
    { to: bond, data: encodeFunctionData({ abi: bondAbi, functionName: "deposit", args: [amount] }), label: "Deposit" },
  ];
}

export function requestWithdrawCall(bond: string, amount: bigint): BondCall {
  return { to: bond, data: encodeFunctionData({ abi: bondAbi, functionName: "requestWithdraw", args: [amount] }), label: "Ask to withdraw" };
}

export function cancelWithdrawCall(bond: string): BondCall {
  return { to: bond, data: encodeFunctionData({ abi: bondAbi, functionName: "cancelWithdraw" }), label: "Stay bonded" };
}

export function withdrawCall(bond: string): BondCall {
  return { to: bond, data: encodeFunctionData({ abi: bondAbi, functionName: "withdraw" }), label: "Withdraw" };
}

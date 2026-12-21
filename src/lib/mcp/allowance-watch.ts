import "server-only";
import { eq, sql } from "drizzle-orm";
import { createPublicClient, defineChain, formatEther, getAddress, http, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { getDb, schema } from "@/db";
import { TOKEN } from "@/lib/constants";
import { ALLOWANCE_ABI, FIRST_VERSION, allowanceEnv, hasPayeeRule, isOurCallId, watchBlockName } from "./allowance-rules";

// The watch on the allowance contract in use (AgentKeys, or the first version, AgentAllowance), run by
// /api/cron/allowance-watch. Every change of who can charge or be paid is a public event; this reads them and tells
// the team, so a change nobody planned is seen within minutes. The payee and operator changes only take effect a day
// later, which leaves time to pause (the guardian can) and to warn developers. It also says when the operator is low
// on gas, since then calls can't be charged, and when a charge carries a call id this server didn't sign for exactly
// that charge (allowance, payee and amount): the operator key is then being used by someone else, and the guardian
// should pause. Without the call-id secret it says so on every run.
//
// It reads one contract, the one AGENT_ALLOWANCE_ADDRESS names, and keeps its place per contract: after a switch to
// another contract it starts at AGENT_ALLOWANCE_START_BLOCK, so that contract's events since its deployment are all
// read. The contract left behind is no longer read. The operator's key still works there, so while the first version
// isn't paused the watch says so on every run: once AgentKeys is in use, the guardian pauses the first version.
//
// Runs whenever AGENT_ALLOWANCE_ADDRESS is set, with allowance mode on or off.

/** Past PayeeSet events are read in pieces this size, under the RPC's 10M-block limit. */
const HISTORY_RANGE = 5_000_000n;

const WATCHED = ["OperatorSet", "PayeeSet", "GuardianSet", "MaxTotalCapSet", "Paused", "Unpaused", "OwnershipTransferStarted", "OwnershipTransferred"] as const;
/** At most this many blocks per run (about 6 hours of Robinhood Chain, ~8.7 blocks a second), so a long gap catches up over a few runs. */
const MAX_RANGE = 200_000n;
/** Below this, the operator is about to run out of gas for charges. */
const LOW_GAS_WEI = 1_000_000_000_000_000n; // 0.001 ETH

const robinhood = defineChain({
  id: TOKEN.chainId,
  name: TOKEN.chainName,
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [TOKEN.rpcUrl] } },
});

/**
 * One line for the team per event. `listedBefore` says, for a PayeeSet that removes, whether the address was listed
 * just before: the contract also emits it for an address that never was, which changes nothing.
 */
export function describe(event: { eventName: string; args: Record<string, unknown>; transactionHash: string | null }, listedBefore = true): string {
  const a = event.args;
  const tx = event.transactionHash ? ` (tx ${event.transactionHash})` : "";
  switch (event.eventName) {
    case "OperatorSet":
      return `New operator ${a.operator}, able to charge from ${new Date(Number(a.activeFrom) * 1000).toISOString()}${tx}`;
    case "PayeeSet":
      if (Number(a.payableFrom) !== 0) return `Payee listed: ${a.recipient}, payable from ${new Date(Number(a.payableFrom) * 1000).toISOString()}${tx}`;
      return listedBefore ? `Payee removed: ${a.recipient}${tx}` : `Removal of an address that wasn't listed, which changes nothing: ${a.recipient}${tx}`;
    case "GuardianSet":
      return `Guardian set to ${a.guardian}${tx}`;
    case "MaxTotalCapSet":
      return `Highest total cap for ${a.token} set to ${a.cap}${tx}`;
    case "Paused":
      return `Paused by ${a.account}${tx}`;
    case "Unpaused":
      return `Unpaused by ${a.account}${tx}`;
    case "OwnershipTransferStarted":
      return `Ownership transfer started to ${a.newOwner}${tx}`;
    case "OwnershipTransferred":
      return `Ownership transferred to ${a.newOwner}${tx}`;
    case "Charged":
      return `A charge this server didn't sign for: ${a.amount} of ${a.token} from ${a.owner} to ${a.recipient}. The operator key may be in other hands: pause the contract (guardian), then replace the operator${tx}`;
    default:
      return `${event.eventName}${tx}`;
  }
}

type Client = ReturnType<typeof createPublicClient>;

/** Whether `recipient` was listed just before the PayeeSet at (block, logIndex): its last PayeeSet before that one listed it. */
async function listedBefore(client: Client, address: Hex, recipient: Hex, block: bigint, logIndex: number, start: bigint): Promise<boolean> {
  let last: { block: bigint; index: number; payableFrom: bigint } | null = null;
  for (let from = start; from <= block; from += HISTORY_RANGE) {
    const to = from + HISTORY_RANGE - 1n < block ? from + HISTORY_RANGE - 1n : block;
    const logs = await client.getContractEvents({ address, abi: ALLOWANCE_ABI, eventName: "PayeeSet", args: { recipient }, fromBlock: from, toBlock: to });
    for (const l of logs) {
      const at = { block: l.blockNumber, index: l.logIndex };
      if (at.block > block || (at.block === block && at.index >= logIndex)) continue;
      if (!last || at.block > last.block || (at.block === last.block && at.index > last.index)) last = { ...at, payableFrom: BigInt(l.args.payableFrom ?? 0) };
    }
  }
  return last !== null && last.payableFrom !== 0n;
}

/** Reads the events since the last run and returns the lines to alert, or null when there is no contract to watch. */
export async function watchAllowance(): Promise<{ from: string; to: string; lines: string[] } | null> {
  const env = allowanceEnv();
  const address = env.contract;
  if (!address) return null;
  const client = createPublicClient({ chain: robinhood, transport: http(process.env.ROBINHOOD_RPC_URL?.trim() || TOKEN.rpcUrl, { timeout: 15_000 }) });
  const db = await getDb();
  const { deskState } = schema;
  // The last block read on this contract (watchBlockName): another contract's place says nothing about this one.
  const lastBlock = watchBlockName(address);
  const [row] = await db.select({ value: deskState.value }).from(deskState).where(eq(deskState.name, lastBlock)).limit(1);
  const latest = await client.getBlockNumber();
  const start = BigInt(process.env.AGENT_ALLOWANCE_START_BLOCK?.trim() || "0");
  const from = row ? BigInt(row.value) + 1n : start > 0n ? start : latest - MAX_RANGE;
  const to = from + MAX_RANGE < latest ? from + MAX_RANGE : latest;
  const lines: string[] = [];
  const secret = env.callSecret;
  if (!secret && process.env.HOSTED_MCP_ALLOWANCE?.trim() === "on") {
    lines.push("AGENT_ALLOWANCE_CALL_SECRET isn't set (or is shorter than 32 characters): allowance mode is off, and charges can't be checked.");
  }
  if (from <= to) {
    const logs = await client.getContractEvents({ address, abi: ALLOWANCE_ABI, fromBlock: from, toBlock: to });
    for (const l of logs) {
      const event = l as unknown as Parameters<typeof describe>[0];
      if (l.eventName === "Charged") {
        const c = l.args as { id: Hex; recipient: Hex; amount: bigint; callId: Hex };
        if (!secret) lines.push(`A charge couldn't be checked, with no call-id secret: ${c.amount} to ${c.recipient} (tx ${l.transactionHash})`);
        else if (!isOurCallId(secret, { contract: address, id: c.id, recipient: c.recipient, amount: c.amount, callId: c.callId })) lines.push(describe(event));
      } else if (l.eventName === "PayeeSet" && BigInt((l.args as { payableFrom?: bigint }).payableFrom ?? 0) === 0n) {
        const recipient = (l.args as { recipient: Hex }).recipient;
        lines.push(describe(event, await listedBefore(client, address, recipient, l.blockNumber, l.logIndex, start)));
      } else if ((WATCHED as readonly string[]).includes(l.eventName)) lines.push(describe(event));
    }
  }
  if (latest - to > MAX_RANGE) {
    lines.push(`The watch is ${latest - to} blocks behind (from block ${from}). Check AGENT_ALLOWANCE_START_BLOCK: it is Robinhood Chain's own block number.`);
  }
  // The first version, once it is no longer the contract in use: nothing reads it any more, and the operator's key
  // can still charge its open allowances until it is paused.
  if (hasPayeeRule(address)) {
    const stillOpen = await client.readContract({ address: FIRST_VERSION as Hex, abi: ALLOWANCE_ABI, functionName: "paused" }).then((paused) => !paused, () => false);
    if (stillOpen) lines.push(`The first version (${FIRST_VERSION}) isn't paused. Nothing watches it now, and the operator's key can still charge its open allowances: pause it (guardian).`);
  }
  const key = process.env.AGENT_ALLOWANCE_OPERATOR_KEY?.trim();
  if (key) {
    const op = privateKeyToAccount((key.startsWith("0x") ? key : `0x${key}`) as Hex).address;
    const [gas, onChain, factory] = await Promise.all([
      client.getBalance({ address: op }),
      client.readContract({ address, abi: ALLOWANCE_ABI, functionName: "operator" }),
      client.readContract({ address, abi: ALLOWANCE_ABI, functionName: "factory" }),
    ]);
    if (gas < LOW_GAS_WEI) lines.push(`The operator ${op} has ${formatEther(gas)} ETH left for gas.`);
    if (getAddress(onChain) !== getAddress(op)) lines.push(`The contract's operator is ${onChain}, not this server's key ${op}: charges will fail.`);
    // Charges go to the contract's splitters; the burn flush after a charge looks them up in BURN_SPLITTER_FACTORY.
    const burnFactory = process.env.BURN_SPLITTER_FACTORY?.trim();
    if (burnFactory && getAddress(burnFactory) !== getAddress(factory)) {
      lines.push(`The contract pays splitters of ${factory}, but BURN_SPLITTER_FACTORY is ${burnFactory}: charges aren't flushed after calls.`);
    }
  }
  const value = String(to);
  await db.insert(deskState).values({ name: lastBlock, value }).onConflictDoUpdate({ target: deskState.name, set: { value, updatedAt: sql`now()` } });
  return { from: String(from), to: value, lines };
}

import "server-only";
import { eq, sql } from "drizzle-orm";
import { createPublicClient, defineChain, formatEther, getAddress, http, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { getDb, schema } from "@/db";
import { TOKEN } from "@/lib/constants";
import { ALLOWANCE_ABI, allowanceEnv, isOurCallId } from "./allowance-rules";

// The watch on the AgentAllowance contract, run by /api/cron/allowance-watch. Every change of who can charge or be
// paid is a public event; this reads them and tells the team, so a change nobody planned is seen within minutes. The
// payee and operator changes only take effect a day later, which leaves time to pause (the guardian can) and to warn
// developers. It also says when the operator is low on gas, since then calls are served and can't be charged, and
// when a charge carries a call id this server didn't sign: the operator key is then being used by someone else, and
// the guardian should pause.
//
// Runs whenever AGENT_ALLOWANCE_ADDRESS is set, with allowance mode on or off.

const WATCHED = ["OperatorSet", "PayeeSet", "GuardianSet", "MaxTotalCapSet", "Paused", "Unpaused", "OwnershipTransferStarted", "OwnershipTransferred"] as const;
const LAST_BLOCK = "mcp_allowance_watch_block";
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

/** One line for the team per event. */
export function describe(event: { eventName: string; args: Record<string, unknown>; transactionHash: string | null }): string {
  const a = event.args;
  const tx = event.transactionHash ? ` (tx ${event.transactionHash})` : "";
  switch (event.eventName) {
    case "OperatorSet":
      return `New operator ${a.operator}, able to charge from ${new Date(Number(a.activeFrom) * 1000).toISOString()}${tx}`;
    case "PayeeSet":
      return Number(a.payableFrom) === 0
        ? `Payee removed: ${a.recipient}${tx}`
        : `Payee listed: ${a.recipient}, payable from ${new Date(Number(a.payableFrom) * 1000).toISOString()}${tx}`;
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
      return `A charge this server didn't make: ${a.amount} of ${a.token} from ${a.owner} to ${a.recipient}. The operator key may be in other hands: pause the contract (guardian), then replace the operator${tx}`;
    default:
      return `${event.eventName}${tx}`;
  }
}

/** Reads the events since the last run and returns the lines to alert, or null when there is no contract to watch. */
export async function watchAllowance(): Promise<{ from: string; to: string; lines: string[] } | null> {
  const address = allowanceEnv().contract;
  if (!address) return null;
  const client = createPublicClient({ chain: robinhood, transport: http(process.env.ROBINHOOD_RPC_URL?.trim() || TOKEN.rpcUrl, { timeout: 15_000 }) });
  const db = await getDb();
  const { deskState } = schema;
  const [row] = await db.select({ value: deskState.value }).from(deskState).where(eq(deskState.name, LAST_BLOCK)).limit(1);
  const latest = await client.getBlockNumber();
  const start = BigInt(process.env.AGENT_ALLOWANCE_START_BLOCK?.trim() || "0");
  const from = row ? BigInt(row.value) + 1n : start > 0n ? start : latest - MAX_RANGE;
  const to = from + MAX_RANGE < latest ? from + MAX_RANGE : latest;
  const lines: string[] = [];
  if (from <= to) {
    const logs = await client.getContractEvents({ address, abi: ALLOWANCE_ABI, fromBlock: from, toBlock: to });
    const secret = process.env.CRON_SECRET ?? "";
    for (const l of logs) {
      const foreign = l.eventName === "Charged" && secret !== "" && !isOurCallId(secret, String((l.args as { callId?: string }).callId));
      if (foreign || (WATCHED as readonly string[]).includes(l.eventName)) lines.push(describe(l as unknown as Parameters<typeof describe>[0]));
    }
  }
  if (latest - to > MAX_RANGE) {
    lines.push(`The watch is ${latest - to} blocks behind (from block ${from}). Check AGENT_ALLOWANCE_START_BLOCK: it is Robinhood Chain's own block number.`);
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
  await db.insert(deskState).values({ name: LAST_BLOCK, value }).onConflictDoUpdate({ target: deskState.name, set: { value, updatedAt: sql`now()` } });
  return { from: String(from), to: value, lines };
}

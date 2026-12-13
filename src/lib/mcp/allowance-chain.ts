import "server-only";
import { after } from "next/server";
import { and, eq, lt, sql } from "drizzle-orm";
import { createPublicClient, createWalletClient, defineChain, getAddress, http, keccak256, toHex, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { getDb, schema } from "@/db";
import { alertTeam } from "@/lib/alerts";
import { TOKEN } from "@/lib/constants";
import { forward, getGateway, recordCall } from "@/lib/gateway/gateway";
import { BURN_BPS, noteBurnCall } from "@/lib/payments/burn";
import { railForAsset } from "@/lib/payments/payments";
import { ALLOWANCE_ABI, allowanceEnv, type Allowance } from "./allowance-rules";
import type { AllowanceDeps } from "./allowance-mode";
import { decodeHeader, isPaymentRequired, PAYER_HEADER } from "./x402-pass";

// The real chain, database and gateway parts of allowance mode (allowance-mode.ts).
//
// Env (allowance mode stays off without all three, see allowanceEnv):
//   HOSTED_MCP_ALLOWANCE=on            the switch
//   AGENT_ALLOWANCE_ADDRESS            the AgentAllowance contract, once reviewed and deployed
//   AGENT_ALLOWANCE_OPERATOR_KEY       the operator's key: a wallet with a little ETH for gas and nothing else
//   AGENT_ALLOWANCE_START_BLOCK        the deployment block, where event lookups start: set it with the address, or
//                                      the allowance page asks the public RPC for events from block 0

const robinhood = defineChain({
  id: TOKEN.chainId,
  name: TOKEN.chainName,
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [TOKEN.rpcUrl] } },
});
const transport = () => http(process.env.ROBINHOOD_RPC_URL?.trim() || TOKEN.rpcUrl, { timeout: 15_000 });
let reader: ReturnType<typeof createPublicClient> | null = null;
const publicClient = () => (reader ??= createPublicClient({ chain: robinhood, transport: transport() }));

function contract(): Hex {
  const c = allowanceEnv().contract;
  if (!c) throw new Error("AGENT_ALLOWANCE_ADDRESS isn't set");
  return c;
}

function operator() {
  const key = process.env.AGENT_ALLOWANCE_OPERATOR_KEY?.trim();
  if (!key) throw new Error("AGENT_ALLOWANCE_OPERATOR_KEY isn't set");
  return privateKeyToAccount((key.startsWith("0x") ? key : `0x${key}`) as Hex);
}

/** How far back charges are looked up when no start block is set: about a day of Robinhood Chain blocks. */
const LOOKBACK_BLOCKS = 350_000n;

const chain: AllowanceDeps["chain"] = {
  async allowanceOf(id) {
    return (await publicClient().readContract({ address: contract(), abi: ALLOWANCE_ABI, functionName: "allowanceOf", args: [id] })) as Allowance;
  },
  chargeable: (id) => publicClient().readContract({ address: contract(), abi: ALLOWANCE_ABI, functionName: "chargeable", args: [id] }),
  isPayee: (recipient) => publicClient().readContract({ address: contract(), abi: ALLOWANCE_ABI, functionName: "isPayee", args: [getAddress(recipient)] }),
  async charge(id, recipient, amount, callId) {
    const account = operator();
    // Simulated first, so a charge the contract would refuse costs no gas.
    const { request } = await publicClient().simulateContract({
      account,
      address: contract(),
      abi: ALLOWANCE_ABI,
      functionName: "charge",
      args: [id, getAddress(recipient), amount, callId],
    });
    const wallet = createWalletClient({ account, chain: robinhood, transport: transport() });
    const hash = await wallet.writeContract(request);
    const receipt = await publicClient().waitForTransactionReceipt({ hash, timeout: 30_000 });
    if (receipt.status !== "success") throw new Error("charge reverted");
    return { tx: hash };
  },
  async lastCharges(id) {
    try {
      const latest = await publicClient().getBlockNumber();
      const start = BigInt(process.env.AGENT_ALLOWANCE_START_BLOCK?.trim() || "0");
      const fromBlock = latest - LOOKBACK_BLOCKS > start ? latest - LOOKBACK_BLOCKS : start;
      const logs = await publicClient().getContractEvents({ address: contract(), abi: ALLOWANCE_ABI, eventName: "Charged", args: { id }, fromBlock, toBlock: latest });
      return logs
        .reverse()
        .map((l) => ({ tx: l.transactionHash, amount: l.args.amount ?? 0n, recipient: l.args.recipient ?? "" }));
    } catch (e) {
      console.error("allowance charges lookup failed", (e as Error)?.name);
      return null;
    }
  },
};

const { deskState } = schema;

// The lock and the block live in desk_state, the database's small named values. A lock row holds the time it ends;
// an ended lock can be taken over, so a call that died never holds a key for long.
const state: AllowanceDeps["state"] = {
  async acquire(name, until, now) {
    const db = await getDb();
    const rows = await db
      .insert(deskState)
      .values({ name, value: until.toISOString() })
      .onConflictDoUpdate({ target: deskState.name, set: { value: until.toISOString(), updatedAt: sql`now()` }, setWhere: lt(deskState.value, now.toISOString()) })
      .returning({ name: deskState.name });
    return rows.length === 1;
  },
  async release(name, until) {
    const db = await getDb();
    await db.delete(deskState).where(and(eq(deskState.name, name), eq(deskState.value, until.toISOString())));
  },
  async get(name) {
    const db = await getDb();
    const [row] = await db.select({ value: deskState.value }).from(deskState).where(eq(deskState.name, name)).limit(1);
    return row?.value ?? null;
  },
  async set(name, value) {
    const db = await getDb();
    await db.insert(deskState).values({ name, value }).onConflictDoUpdate({ target: deskState.name, set: { value, updatedAt: sql`now()` } });
  },
  async remove(name) {
    const db = await getDb();
    await db.delete(deskState).where(eq(deskState.name, name));
  },
};

/** The real parts of allowance mode. `doFetch` reads the gateway's price list. */
export function allowanceDeps(doFetch: typeof fetch = fetch): AllowanceDeps {
  return {
    chain,
    state,
    gateway: {
      get: getGateway,
      forward: (g, request, path) => forward(g as Parameters<typeof forward>[0], request, path),
      record: (row) =>
        recordCall({
          ...row,
          method: "GET",
          rail: railForAsset(row.asset),
          // The charge goes to the payee's burn splitter, so its usual share is burned.
          burnBps: BURN_BPS,
        }),
      flush: (payee) => after(() => noteBurnCall(payee).catch((e) => console.error("burn flush failed", (e as Error)?.name))),
    },
    async quote(url, payer) {
      const res = await doFetch(url, { headers: { [PAYER_HEADER]: payer }, signal: AbortSignal.timeout(20_000) });
      const required = decodeHeader(res.headers.get("payment-required"));
      await res.body?.cancel();
      return res.status === 402 && isPaymentRequired(required) ? required : null;
    },
    alert: alertTeam,
    now: () => new Date(),
    callId: () => keccak256(toHex(crypto.getRandomValues(new Uint8Array(32)))),
  };
}

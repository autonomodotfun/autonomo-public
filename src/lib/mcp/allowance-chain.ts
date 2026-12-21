import "server-only";
import { after } from "next/server";
import { and, asc, eq, gte, isNull, lt, lte, sql } from "drizzle-orm";
import { BaseError, ContractFunctionRevertedError, createPublicClient, createWalletClient, defineChain, encodeFunctionData, getAddress, http, keccak256, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { getDb, schema } from "@/db";
import { alertTeam } from "@/lib/alerts";
import { TOKEN } from "@/lib/constants";
import { forward, getGateway, recordCall } from "@/lib/gateway/gateway";
import { BURN_BPS, noteBurnCall } from "@/lib/payments/burn";
import { railForAsset } from "@/lib/payments/payments";
import { ALLOWANCE_ABI, FIRST_VERSION_ABI, LOCK_MS, LOOK_MS, OWED_MAX_MS, allowanceEnv, chargeStateOf, contractOf, hasPayeeRule, makeCallId, type Allowance, type ChargeState, type Sent } from "./allowance-rules";
import { noteKnownKey } from "./limit";
import type { AllowanceDeps } from "./allowance-mode";
import { decodeHeader, isPaymentRequired, PAYER_HEADER } from "./x402-pass";

// The real chain, database and gateway parts of allowance mode (allowance-mode.ts).
//
// Env (allowance mode stays off without the first four, see allowanceEnv):
//   HOSTED_MCP_ALLOWANCE=on            the switch
//   AGENT_ALLOWANCE_ADDRESS            the allowance contract in use: AgentKeys, or the first version before it,
//                                      AgentAllowance (deployed Dec 13, 2026). A charge already sent is still looked
//                                      for on the contract it was sent to (Sent.contract).
//   AGENT_ALLOWANCE_OPERATOR_KEY       the operator's key: a wallet with a little ETH for gas and nothing else
//   AGENT_ALLOWANCE_CALL_SECRET        signs this server's call ids (allowance-rules.ts makeCallId): its own random
//                                      value, at least 32 characters, used for nothing else
//   AGENT_ALLOWANCE_START_BLOCK        the deployment block, where event lookups start: Robinhood Chain's own block
//                                      number, as the deploy script prints it (not block.number in a contract, which is
//                                      the parent chain's here)

const robinhood = defineChain({
  id: TOKEN.chainId,
  name: TOKEN.chainName,
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [TOKEN.rpcUrl] } },
});
const transport = () => http(process.env.ROBINHOOD_RPC_URL?.trim() || TOKEN.rpcUrl, { timeout: 15_000 });
let reader: ReturnType<typeof createPublicClient> | null = null;
const publicClient = () => (reader ??= createPublicClient({ chain: robinhood, transport: transport() }));
// For asking whether a call id was charged, often right after a charge timed out: short, so the answer isn't held long.
let asker: ReturnType<typeof createPublicClient> | null = null;
const quickClient = () =>
  (asker ??= createPublicClient({ chain: robinhood, transport: http(process.env.ROBINHOOD_RPC_URL?.trim() || TOKEN.rpcUrl, { timeout: 5_000, retryCount: 1 }) }));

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

/** How far back the allowance tool looks for charges: about 11 hours of Robinhood Chain blocks (~8.7 a second). */
const LOOKBACK_BLOCKS = 350_000n;
/** How far back the transaction of a charge owed under the old rules is looked for: as long as one stayed owed, at up to 10 blocks a second. */
const OWED_LOOKBACK_BLOCKS = BigInt((OWED_MAX_MS / 1000) * 10);

/** The contract's own refusal, by name ("AlreadyCharged"...), or null when the error isn't one. */
function revertName(e: unknown): string | null {
  if (!(e instanceof BaseError)) return null;
  const r = e.walk((x) => x instanceof ContractFunctionRevertedError);
  return r instanceof ContractFunctionRevertedError ? (r.data?.errorName ?? null) : null;
}

// The operator sends from one key, from any number of server instances at once. Each send takes the operator's lock
// and the next nonce, kept in desk_state beside the RPC's own pending count, so two charges never share a nonce.
const OPERATOR_LOCK = "mcp_allowance_operator_lock";
const NONCE = "mcp_allowance_operator_nonce";
/** A stored nonce counts for this long; after that the RPC's pending count alone is trusted again. */
const NONCE_TRUST_MS = 60_000;

async function withOperatorLock<T>(run: () => Promise<T>): Promise<T> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const now = new Date();
    const until = new Date(now.getTime() + 20_000);
    if (await state.acquire(OPERATOR_LOCK, until, now)) {
      try {
        return await run();
      } finally {
        await state.release(OPERATOR_LOCK, until).catch((e) => console.error("operator lock release failed", (e as Error)?.name));
      }
    }
    if (Date.now() > deadline) throw new Error("operator busy");
    await new Promise((r) => setTimeout(r, 100 + Math.random() * 150));
  }
}

const chain: AllowanceDeps["chain"] = {
  async allowanceOf(id) {
    const address = contract();
    // The first version's allowance is one field shorter (no payeesAsOf), so it is read in its own shape.
    const abi = hasPayeeRule(address) ? ALLOWANCE_ABI : FIRST_VERSION_ABI;
    return (await publicClient().readContract({ address, abi, functionName: "allowanceOf", args: [id] })) as Allowance;
  },
  chargeable: (id) => publicClient().readContract({ address: contract(), abi: ALLOWANCE_ABI, functionName: "chargeable", args: [id] }),
  async payee(id, recipient) {
    const address = contract();
    const to = getAddress(recipient);
    const listed = () => publicClient().readContract({ address, abi: ALLOWANCE_ABI, functionName: "isPayee", args: [to] });
    // The first version pays any payee that is payable now.
    if (!hasPayeeRule(address)) return (await listed()) ? "payable" : "unlisted";
    // AgentKeys: canPay is charge's own two payee conditions for this allowance. When it says no, isPayee tells a payee
    // listed after the allowance's owner last accepted the payees from one that isn't payable at all.
    if (await publicClient().readContract({ address, abi: ALLOWANCE_ABI, functionName: "canPay", args: [id, to] })) return "payable";
    return (await listed()) ? "later" : "unlisted";
  },
  async charge(id, recipient, amount, callId, { onSigned, waitBy }) {
    const account = operator();
    // Read once: the whole charge goes to one contract, also if the setting changes while it runs.
    const address = contract();
    const args = [id, getAddress(recipient), amount, callId] as const;
    // Simulated first, so a charge the contract would refuse costs no gas. A refusal is thrown under its own name.
    try {
      await publicClient().simulateContract({ account, address, abi: ALLOWANCE_ABI, functionName: "charge", args });
    } catch (e) {
      const name = revertName(e);
      if (name) throw Object.assign(new Error(name), { name });
      throw e;
    }
    const data = encodeFunctionData({ abi: ALLOWANCE_ABI, functionName: "charge", args });
    const wallet = createWalletClient({ account, chain: robinhood, transport: transport() });
    // Signed here, the way viem's own send does it, so the transaction is known even when sending it fails: an RPC
    // that times out may have taken it all the same (Dec 13, 2026: a charge whose send timed out landed ~20 s later).
    // Once signed it is handed to onSigned, which stores it with the call's answer BEFORE it is sent (allowance-mode.ts):
    // a charge that is out is always on record, even if this function is stopped right after the send. If onSigned
    // throws, nothing is sent. Once the charge is stored, an error here doesn't say where it stands: allowance-mode.ts
    // asks chargeState, and keeps the answer held until that says whether it landed.
    const sent = await withOperatorLock(async () => {
      let signed = null as Sent | null;
      const send = async (): Promise<Sent> => {
        const pending = await publicClient().getTransactionCount({ address: account.address, blockTag: "pending" });
        const [n, at] = ((await state.get(NONCE)) ?? "0:0").split(":").map(Number);
        const nonce = Date.now() - at < NONCE_TRUST_MS ? Math.max(pending, n) : pending;
        const prepared = await wallet.prepareTransactionRequest({ account, chain: robinhood, to: address, data, nonce });
        const raw = (await account.signTransaction(prepared as never)) as Hex;
        const next: Sent = { tx: keccak256(raw), nonce, raw, contract: address };
        await onSigned(next);
        signed = next;
        try {
          await wallet.sendRawTransaction({ serializedTransaction: raw });
        } catch (e) {
          // "already known": this very transaction is with the node already.
          if (!/already known/i.test(String((e as Error)?.message))) throw e;
        }
        // The transaction is out: a nonce that can't be kept must not turn into "nothing was sent". The RPC's own
        // pending count stands in for it.
        await state.set(NONCE, `${nonce + 1}:${Date.now()}`).catch((e) => console.error("operator nonce not kept", (e as Error)?.name));
        return next;
      };
      try {
        return await send();
      } catch (e) {
        if (!/nonce too low/i.test(String((e as Error)?.message))) throw e;
        // The nonce is used, but the error doesn't say by what: another of the operator's transactions, or this very
        // charge, which the RPC may have taken on an earlier try. So the chain is asked. Only a charge that can never
        // land is signed again, once, with the count read again; any other is left to the call's looks.
        if (signed && (await chain.chargeState({ ...signed, id, callId }, LOOK_MS)) !== "failed") throw e;
        await state.remove(NONCE);
        return send();
      }
    });
    // Until the call's time is up, 20 s at most, 1 s at least.
    const timeout = Math.max(1_000, Math.min(20_000, waitBy.getTime() - Date.now()));
    const receipt = await publicClient().waitForTransactionReceipt({ hash: sent.tx, timeout });
    // viem answers with another transaction's receipt when that one took the nonce: then this charge can't land.
    if (receipt.transactionHash.toLowerCase() !== sent.tx.toLowerCase()) throw Object.assign(new Error("charge replaced"), { name: "ChargeReplaced" });
    if (receipt.status !== "success") throw Object.assign(new Error("charge reverted"), { name: "ChargeReverted" });
    return { tx: sent.tx };
  },
  async chargeState(p, within) {
    const client = quickClient();
    // Asked of the contract the charge was sent to, which may no longer be the one in use.
    const address = contractOf(p);
    // The rules, and why "its nonce went to another transaction" is read at one block: chargeStateOf.
    const state = chargeStateOf(p.nonce, {
      charged: (blockNumber) => client.readContract({ address, abi: ALLOWANCE_ABI, functionName: "charged", args: [p.id, p.callId], ...(blockNumber === undefined ? {} : { blockNumber }) }),
      receipt: () => client.getTransactionReceipt({ hash: p.tx }),
      blockNumber: () => client.getBlockNumber({ cacheTime: 0 }),
      minedCount: (blockNumber) => client.getTransactionCount({ address: operator().address, blockNumber }),
      has: () => client.getTransaction({ hash: p.tx }).then(() => true),
      resend: async () => void (await createWalletClient({ chain: robinhood, transport: transport() }).sendRawTransaction({ serializedTransaction: p.raw })),
    });
    if (within === undefined) return state;
    // A look left behind only reads, or sends the same signed transaction again.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<ChargeState>((resolve) => (timer = setTimeout(() => resolve("unknown"), within)));
    return Promise.race([state, late]).finally(() => clearTimeout(timer));
  },
  async wasCharged(id, callId, on) {
    try {
      return await quickClient().readContract({ address: on, abi: ALLOWANCE_ABI, functionName: "charged", args: [id, callId] });
    } catch (e) {
      console.error("allowance charged lookup failed", (e as Error)?.name);
      return null;
    }
  },
  async lastCharges(id) {
    try {
      // Read fresh: viem keeps the block number for 4 s, which would leave out a charge that just landed.
      const latest = await publicClient().getBlockNumber({ cacheTime: 0 });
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
  async chargeTx(id, callId) {
    try {
      const latest = await publicClient().getBlockNumber({ cacheTime: 0 });
      const start = BigInt(process.env.AGENT_ALLOWANCE_START_BLOCK?.trim() || "0");
      const oldest = latest - OWED_LOOKBACK_BLOCKS > start ? latest - OWED_LOOKBACK_BLOCKS : start;
      // Newest first, in pieces the size of the allowance tool's lookup, which the RPC answers.
      for (let to = latest; to >= oldest; to -= LOOKBACK_BLOCKS) {
        const from = to - LOOKBACK_BLOCKS + 1n > oldest ? to - LOOKBACK_BLOCKS + 1n : oldest;
        const logs = await publicClient().getContractEvents({ address: contract(), abi: ALLOWANCE_ABI, eventName: "Charged", args: { id }, fromBlock: from, toBlock: to });
        const hit = logs.find((l) => l.args.callId?.toLowerCase() === callId.toLowerCase());
        if (hit) return hit.transactionHash;
      }
      return null;
    } catch (e) {
      console.error("allowance charge lookup failed", (e as Error)?.name);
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
  async list(prefix) {
    const db = await getDb();
    return db.select({ name: deskState.name, value: deskState.value }).from(deskState).where(sql`starts_with(${deskState.name}, ${prefix})`);
  },
};

const { gatewayCalls } = schema;

/** Marks a call paid by its charge (allowance-mode.ts): by its row, or for a charge owed under the old rules by a match. */
const settle: AllowanceDeps["gateway"]["settle"] = async (wallet, owed, tx) => {
  const db = await getDb();
  let row = owed.row ?? null;
  if (row === null) {
    // Owed before rows were kept with it (Dec 13, 2026): the wallet's unpaid row of that call. A wallet's calls run one at a time,
    // so its first such row between the call's start and the end of its lock is that call's.
    const g = await getGateway(owed.slug);
    if (!g) return false;
    const [found] = await db
      .select({ id: gatewayCalls.id })
      .from(gatewayCalls)
      .where(
        and(
          eq(gatewayCalls.gatewayId, g.id),
          eq(gatewayCalls.payer, wallet.toLowerCase()),
          eq(gatewayCalls.settled, false),
          isNull(gatewayCalls.tx),
          eq(gatewayCalls.amount, owed.amount),
          lt(gatewayCalls.status, 400),
          gte(gatewayCalls.createdAt, new Date(owed.at)),
          lte(gatewayCalls.createdAt, new Date(Date.parse(owed.at) + LOCK_MS)),
        ),
      )
      .orderBy(asc(gatewayCalls.createdAt))
      .limit(1);
    row = found?.id ?? null;
  }
  if (row === null) return false;
  const updated = await db
    .update(gatewayCalls)
    .set({ settled: true, tx })
    .where(and(eq(gatewayCalls.id, row), eq(gatewayCalls.settled, false)))
    .returning({ id: gatewayCalls.id });
  if (updated.length === 1) return true;
  // Already marked paid by this very charge: its call marked it, then couldn't clear the charge's record.
  const [paid] = await db.select({ id: gatewayCalls.id }).from(gatewayCalls).where(and(eq(gatewayCalls.id, row), eq(gatewayCalls.settled, true), eq(gatewayCalls.tx, tx))).limit(1);
  return Boolean(paid);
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
      settle,
      flush: (payee) => after(() => noteBurnCall(payee).catch((e) => console.error("burn flush failed", (e as Error)?.name))),
    },
    async quote(url, payer) {
      const res = await doFetch(url, { headers: { [PAYER_HEADER]: payer }, signal: AbortSignal.timeout(10_000) });
      const required = decodeHeader(res.headers.get("payment-required"));
      await res.body?.cancel();
      return res.status === 402 && isPaymentRequired(required) ? required : null;
    },
    alert: alertTeam,
    known: noteKnownKey,
    now: () => new Date(),
    callId: (f) => makeCallId(allowanceEnv().callSecret ?? "", { contract: contract(), ...f }, crypto.getRandomValues(new Uint8Array(16))),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  };
}

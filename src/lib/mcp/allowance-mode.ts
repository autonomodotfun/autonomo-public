import { formatUnits, type Hex } from "viem";
import { isArenaGateway } from "@/lib/arena/arena";
import { officialPathAllowed } from "@/lib/gateway/official-paths";
import type { AllowancePayer } from "./hosted";
import { LOCK_MS, MIN_CHARGE_USDG, OWED_MAX_MS, USDG_ADDRESS, lockName, owedName, parseOwed, priceIn, refusal, type AgentKey, type Allowance, type Owed } from "./allowance-rules";
import { text, type ToolResult } from "./x402-pass";

// Allowance mode: a call paid from an agent key's on-chain allowance instead of by x402 (allowance-rules.ts says why).
// The order matches the gateway's: price the call, check the allowance covers it, call the API, and charge only when
// the API answered below 400. The charge is the operator's transaction on AgentAllowance; the money goes from the
// developer's wallet to the API payee's burn splitter. The answer carries the transaction.
//
// Everything is per wallet (the key's owner), since a wallet's allowances share its balance and approval: its calls run
// one at a time, and a charge that failed after the call was served is owed and retried before the wallet's next call.
//
// Everything that touches the chain, the database or the API comes in `deps`, so the order of things is tested
// without them (allowance-mode.test.ts). allowance-chain.ts gives the real ones.

export type GatewayLike = { id: number; slug: string; name: string; status: string; owner: string; payTo: string | null; upstreamUrl: string };

export type AllowanceDeps = {
  chain: {
    allowanceOf(id: Hex): Promise<Allowance>;
    chargeable(id: Hex): Promise<bigint>;
    isPayee(recipient: string): Promise<boolean>;
    /**
     * Sends the charge and waits for it. Throws if it reverts or doesn't land; a contract refusal throws an error
     * named after it, so "AlreadyCharged" means this call id was charged before.
     */
    charge(id: Hex, recipient: string, amount: bigint, callId: Hex): Promise<{ tx: string }>;
    /** The allowance's latest charges, newest first, or null when the chain couldn't say. */
    lastCharges(id: Hex): Promise<{ tx: string; amount: bigint; recipient: string }[] | null>;
  };
  state: {
    /** Takes the named lock until `until`, unless someone else holds it. */
    acquire(name: string, until: Date, now: Date): Promise<boolean>;
    release(name: string, until: Date): Promise<void>;
    get(name: string): Promise<string | null>;
    set(name: string, value: string): Promise<void>;
    remove(name: string): Promise<void>;
  };
  gateway: {
    get(slug: string): Promise<GatewayLike | null>;
    forward(g: GatewayLike, request: Request, path: string): Promise<Response>;
    record(row: { gatewayId: number; path: string; status: number; latencyMs: number; asset: string; amount: string; payer: string; settled: boolean; tx: string | null }): Promise<void>;
    /** After a charge: flushes the payee's burn splitter, as the gateway does after a paid call. Runs after the answer. */
    flush(payee: string): void;
  };
  /** The gateway's unpaid 402 for this address, as the given wallet: its price list. */
  quote(url: string, payer: string): Promise<{ accepts: { scheme?: string; network: string; asset: string; amount: string; payTo: string }[] } | null>;
  /** Tells the team about a failed charge. */
  alert(title: string, lines: string[]): Promise<unknown>;
  /** Notes a key whose allowance exists, so the rate limit can tell it from made-up ones (limit.ts). */
  known(id: Hex): void;
  now(): Date;
  callId(): Hex;
};

export const CHARGE_META = "autonomo/allowance-charge";

const TOKENS: Record<string, { symbol: string; decimals: number }> = {
  "0x5fc5360d0400a0fd4f2af552add042d716f1d168": { symbol: "USDG", decimals: 6 },
  "0xe83c85e1ead16fcfe85401e2b337fb4fb5b5cc96": { symbol: "AUTONOMO", decimals: 18 },
};
const tokenOf = (address: string) => TOKENS[address.toLowerCase()] ?? { symbol: address, decimals: 18 };
const amountText = (amount: bigint, token: string) => `${formatUnits(amount, tokenOf(token).decimals)} ${tokenOf(token).symbol}`;

export function allowancePayer({ key, origin, deps }: { key: AgentKey; origin: string; deps: AllowanceDeps }): AllowancePayer {
  const base = origin.replace(/\/+$/, "");

  async function call(slug: string, pathAndQuery: string): Promise<ToolResult> {
    const g = await deps.gateway.get(slug);
    if (!g) return text("No such API.", true);
    if (g.status !== "active") return text("This API is paused.", true);
    const path = pathAndQuery.split("?")[0] || "/";
    if (isArenaGateway(g.slug)) return text("The Agent Arena's calls can't be paid from an allowance.", true);
    if (!officialPathAllowed(g, path)) return text("No such path for this API.", true);

    const now = deps.now();
    const wallet = key.owner;
    const until = new Date(now.getTime() + LOCK_MS);
    if (!(await deps.state.acquire(lockName(wallet), until, now))) {
      return text("Another call paid from this wallet is still running. Calls from one wallet run one at a time.", true);
    }
    try {
      const owedNote = await settleOwed(now);
      if (owedNote) return text(owedNote, true);

      const a = await deps.chain.allowanceOf(key.id);
      if (a.owner.toLowerCase() !== wallet) return text("No open allowance for this agent key.", true);
      deps.known(key.id);
      const url = `${base}/x/${slug}${pathAndQuery}`;
      // Priced as the owner's wallet, so a holder gets the holder price, like any payer.
      const required = await deps.quote(url, a.owner);
      const price = required ? priceIn(required.accepts, a.token) : null;
      if (price === null) return text(`This API can't be paid in ${tokenOf(a.token).symbol} from an allowance.`, true);
      const dollars = required ? priceIn(required.accepts, USDG_ADDRESS) : null;
      if (dollars !== null && dollars < MIN_CHARGE_USDG) {
        return text("This call costs less than the gas of a charge, so it can't be paid from an allowance. Pay it with x402 instead.", true);
      }
      // The recipient is the API's payee as the gateway knows it, never anything from the request.
      const recipient = g.payTo ?? g.owner;
      const [chargeable, isPayee] = await Promise.all([deps.chain.chargeable(key.id), deps.chain.isPayee(recipient)]);
      const no = refusal(a, chargeable, price, now, isPayee);
      if (no) return text(no, true);

      const started = Date.now();
      const res = await deps.gateway.forward(g, new Request(url), path);
      const body = await res.text();
      const row = { gatewayId: g.id, path: path.slice(0, 300), status: res.status, latencyMs: Date.now() - started, asset: a.token, amount: price.toString(), payer: wallet };
      if (res.status >= 400) {
        await deps.gateway.record({ ...row, settled: false, tx: null }).catch((e) => console.error("allowance call log failed", e?.name));
        let message = "";
        try {
          const parsed = JSON.parse(body);
          message = typeof parsed?.message === "string" ? parsed.message : "";
        } catch {}
        return text(`The API answered ${res.status}${message ? `: ${message.slice(0, 300)}` : "."} Nothing was charged.`, true);
      }

      const callId = deps.callId();
      let tx: string | null = null;
      try {
        tx = (await deps.chain.charge(key.id, recipient, price, callId)).tx;
      } catch (e) {
        // Served and not paid (or not seen to be paid): owed by the wallet, retried as it is before its next call.
        const owed: Owed = { id: key.id, recipient, amount: price.toString(), callId, token: a.token, slug, at: now.toISOString() };
        await deps.state.set(owedName(wallet), JSON.stringify(owed));
        await deps.alert("Allowance charge failed", [`API ${slug}`, `wallet ${wallet}`, `allowance ${key.id}`, `amount ${amountText(price, a.token)}`, String((e as Error)?.name ?? e), "Owed: retried before this wallet's next call."]);
      }
      await deps.gateway.record({ ...row, settled: tx !== null, tx }).catch((e) => console.error("allowance call log failed", e?.name));
      if (tx) deps.gateway.flush(recipient);

      let out = body;
      try {
        out = JSON.stringify(JSON.parse(body), null, 1);
      } catch {}
      return {
        content: [{ type: "text", text: out }],
        _meta: {
          [CHARGE_META]: tx
            ? { charged: amountText(price, a.token), network: "eip155:4663", transaction: tx }
            : { charged: null, owed: `${amountText(price, a.token)}, charged before this wallet's next call` },
        },
      };
    } finally {
      await deps.state.release(lockName(wallet), until).catch((e) => console.error("allowance lock release failed", e?.name));
    }
  }

  /** Retries the wallet's owed charge, if any. Null when nothing is owed any more; else why its calls wait. */
  async function settleOwed(now: Date): Promise<string | null> {
    const owed = parseOwed(await deps.state.get(owedName(key.owner)));
    if (!owed) return null;
    if (now.getTime() - Date.parse(owed.at) > OWED_MAX_MS) {
      await deps.state.remove(owedName(key.owner));
      return null;
    }
    let tx: string | null = null;
    try {
      tx = (await deps.chain.charge(owed.id, owed.recipient, BigInt(owed.amount), owed.callId)).tx;
    } catch (e) {
      // Charged before, by the attempt that seemed to fail: nothing is owed.
      if ((e as Error)?.name !== "AlreadyCharged") {
        return `An earlier call paid from this wallet (${owed.slug}, ${amountText(BigInt(owed.amount), owed.token)}) hasn't been charged yet, so its calls wait. It is retried before each call: it goes through once that allowance is open and the wallet's balance and approval cover it.`;
      }
    }
    await deps.state.remove(owedName(key.owner));
    if (tx) {
      deps.gateway.flush(owed.recipient);
      await deps.alert("Allowance charge recovered", [`API ${owed.slug}`, `wallet ${key.owner}`, `amount ${amountText(BigInt(owed.amount), owed.token)}`, `tx ${tx}`]);
    }
    return null;
  }

  async function status() {
    // One read for a key that opens nothing, so made-up keys cost little.
    const a = await deps.chain.allowanceOf(key.id);
    if (a.owner.toLowerCase() !== key.owner.toLowerCase()) return { open: false, note: "No open allowance for this agent key." };
    deps.known(key.id);
    const [chargeable, last, owed] = await Promise.all([deps.chain.chargeable(key.id), deps.chain.lastCharges(key.id), deps.state.get(owedName(key.owner)).then(parseOwed)]);
    const now = deps.now();
    const today = BigInt(Math.floor(now.getTime() / 86_400_000));
    const spentToday = a.day === today ? a.daySpent : 0n;
    return {
      open: !a.closed && BigInt(Math.floor(now.getTime() / 1000)) <= a.expiry,
      owner: a.owner,
      token: tokenOf(a.token).symbol,
      left: formatUnits(a.totalCap - a.spent, tokenOf(a.token).decimals),
      totalCap: formatUnits(a.totalCap, tokenOf(a.token).decimals),
      perCallCap: formatUnits(a.perCallCap, tokenOf(a.token).decimals),
      leftToday: formatUnits(a.dailyCap - spentToday, tokenOf(a.token).decimals),
      dailyCap: formatUnits(a.dailyCap, tokenOf(a.token).decimals),
      nextCallUpTo: formatUnits(chargeable, tokenOf(a.token).decimals),
      ends: new Date(Number(a.expiry) * 1000).toISOString(),
      closed: a.closed,
      lastCharges: last?.slice(0, 10).map((c) => ({ amount: formatUnits(c.amount, tokenOf(a.token).decimals), to: c.recipient, transaction: c.tx })) ?? null,
      ...(owed ? { owed: `${amountText(BigInt(owed.amount), owed.token)} for an earlier call (${owed.slug}), charged before this wallet's next call` } : {}),
    };
  }

  return { call, status };
}

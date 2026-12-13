import { formatUnits, type Hex } from "viem";
import { isArenaGateway } from "@/lib/arena/arena";
import { officialPathAllowed } from "@/lib/gateway/official-paths";
import type { AllowancePayer } from "./hosted";
import { BLOCK_MS, LOCK_MS, blockName, lockName, priceIn, refusal, type AgentKey, type Allowance } from "./allowance-rules";
import { text, type ToolResult } from "./x402-pass";

// Allowance mode: a call paid from an agent key's on-chain allowance instead of by x402 (allowance-rules.ts says why).
// The order matches the gateway's: price the call, check the allowance covers it, call the API, and charge only when
// the API answered below 400. The charge is the operator's transaction on AgentAllowance; the money goes from the
// developer's wallet to the API payee's burn splitter. The answer carries the transaction.
//
// Everything that touches the chain, the database or the API comes in `deps`, so the order of things is tested
// without them (allowance-mode.test.ts). allowance-chain.ts gives the real ones.

export type GatewayLike = { id: number; slug: string; name: string; status: string; owner: string; payTo: string | null; upstreamUrl: string };

export type AllowanceDeps = {
  chain: {
    allowanceOf(id: Hex): Promise<Allowance>;
    chargeable(id: Hex): Promise<bigint>;
    isPayee(recipient: string): Promise<boolean>;
    /** Sends the charge and waits for it. Throws if it reverts or doesn't land. */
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
    const blocked = await deps.state.get(blockName(key.id));
    if (blocked && now.getTime() < Date.parse(blocked) + BLOCK_MS) {
      return text("A charge on this agent key failed a few minutes ago, so it is paused. Try again after 10 minutes.", true);
    }

    const until = new Date(now.getTime() + LOCK_MS);
    if (!(await deps.state.acquire(lockName(key.id), until, now))) {
      return text("Another call on this agent key is still running. Calls on one key run one at a time.", true);
    }
    try {
      const a = await deps.chain.allowanceOf(key.id);
      if (a.owner.toLowerCase() !== key.owner.toLowerCase()) return text("No open allowance for this agent key.", true);
      const url = `${base}/x/${slug}${pathAndQuery}`;
      // Priced as the owner's wallet, so a holder gets the holder price, like any payer.
      const required = await deps.quote(url, a.owner);
      const price = required ? priceIn(required.accepts, a.token) : null;
      if (price === null) return text(`This API can't be paid in ${tokenOf(a.token).symbol} from an allowance.`, true);
      // The recipient is the API's payee as the gateway knows it, never anything from the request.
      const recipient = g.payTo ?? g.owner;
      const [chargeable, isPayee] = await Promise.all([deps.chain.chargeable(key.id), deps.chain.isPayee(recipient)]);
      const no = refusal(a, chargeable, price, now, isPayee);
      if (no) return text(no, true);
      if (blocked) await deps.state.remove(blockName(key.id));

      const started = Date.now();
      const res = await deps.gateway.forward(g, new Request(url), path);
      const body = await res.text();
      const row = { gatewayId: g.id, path: path.slice(0, 300), status: res.status, latencyMs: Date.now() - started, asset: a.token, amount: price.toString(), payer: a.owner.toLowerCase() };
      if (res.status >= 400) {
        await deps.gateway.record({ ...row, settled: false, tx: null }).catch((e) => console.error("allowance call log failed", e?.name));
        let message = "";
        try {
          const parsed = JSON.parse(body);
          message = typeof parsed?.message === "string" ? parsed.message : "";
        } catch {}
        return text(`The API answered ${res.status}${message ? `: ${message.slice(0, 300)}` : "."} Nothing was charged.`, true);
      }

      let tx: string | null = null;
      try {
        tx = (await deps.chain.charge(key.id, recipient, price, deps.callId())).tx;
      } catch (e) {
        // The call was served and not paid: the key stops until the allowance covers a call again.
        await deps.state.set(blockName(key.id), now.toISOString());
        await deps.alert("Allowance charge failed", [`API ${slug}`, `allowance ${key.id}`, `amount ${amountText(price, a.token)}`, String((e as Error)?.name ?? e)]);
      }
      await deps.gateway.record({ ...row, settled: tx !== null, tx }).catch((e) => console.error("allowance call log failed", e?.name));
      if (tx) deps.gateway.flush(recipient);

      let out = body;
      try {
        out = JSON.stringify(JSON.parse(body), null, 1);
      } catch {}
      return {
        content: [{ type: "text", text: out }],
        _meta: { [CHARGE_META]: tx ? { charged: amountText(price, a.token), network: "eip155:4663", transaction: tx } : { charged: null } },
      };
    } finally {
      await deps.state.release(lockName(key.id), until).catch((e) => console.error("allowance lock release failed", e?.name));
    }
  }

  async function status() {
    const [a, chargeable, last] = await Promise.all([deps.chain.allowanceOf(key.id), deps.chain.chargeable(key.id), deps.chain.lastCharges(key.id)]);
    if (a.owner.toLowerCase() !== key.owner.toLowerCase()) return { open: false, note: "No open allowance for this agent key." };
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
    };
  }

  return { call, status };
}

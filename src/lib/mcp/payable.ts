import type { Hex } from "viem";
import { getGatewayPayees } from "@/lib/directory/queries";
import { allowanceDeps } from "./allowance-chain";
import type { PayeeState } from "./allowance-rules";

// Which listed APIs a budget can't pay, so find_apis doesn't offer them to an app or an agent that pays from one. The
// contract pays listed payees only: a call to any other API is refused after the app has already chosen it.

/** An API a budget can't pay: "later" when its owner can let it (see PayeeState), "unlisted" when nobody can yet. */
export type CantPay = Map<string, Exclude<PayeeState, "payable">>;

/** The id of no allowance: the contract then only says whether a payee is listed at all. */
const NOBODY: Hex = `0x${"0".repeat(64)}`;
const KEEP_MS = 5 * 60_000;
const kept = new Map<string, { until: number; value: CantPay }>();

type Deps = { payees: () => Promise<{ slug: string; holder: string }[]>; payee: (id: Hex, recipient: string) => Promise<PayeeState>; now?: () => number };
const live = (): Deps => ({ payees: getGatewayPayees, payee: allowanceDeps().chain.payee });

/**
 * What the budget `id` can't pay, or, without one, what no budget can. Kept for five minutes. When the chain or the
 * list can't be read nothing is left out: the call itself still says why it can't be paid. Never throws.
 */
export async function cantPay(id: Hex | null, deps: Deps = live()): Promise<CantPay> {
  const now = deps.now?.() ?? Date.now();
  const key = id ?? "";
  const hit = kept.get(key);
  if (hit && hit.until > now) return hit.value;
  try {
    const rows = await deps.payees();
    const holders = [...new Set(rows.map((r) => r.holder.toLowerCase()))];
    const states = new Map(await Promise.all(holders.map(async (h) => [h, await deps.payee(id ?? NOBODY, h)] as const)));
    const value: CantPay = new Map();
    for (const { slug, holder } of rows) {
      const state = states.get(holder.toLowerCase());
      // Asked for nobody's budget, "later" is a listed payee: the next budget made pays it.
      if (state === "unlisted" || (state === "later" && id)) value.set(slug, state);
    }
    if (kept.size > 1_000) kept.clear();
    kept.set(key, { until: now + KEEP_MS, value });
    return value;
  } catch (e) {
    console.error("payees for find_apis couldn't be read", (e as Error)?.name ?? e);
    return new Map();
  }
}

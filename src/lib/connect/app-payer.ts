import { allowancePayer, amountText, CHARGE_META, NO_ALLOWANCE, type AllowanceDeps } from "@/lib/mcp/allowance-mode";
import { DAILY_REACHED, over, type AgentKey, type Allowance } from "@/lib/mcp/allowance-rules";
import type { AllowancePayer } from "@/lib/mcp/hosted";
import type { FreeCalls } from "@/lib/connect/free-calls";
import { text } from "@/lib/mcp/x402-pass";

// An agent key's payer for someone connected from an app: the same calls and charges, and each paid answer ends with
// what it cost and what is left, since a person reads it.

/**
 * In place of "No open allowance": a connected key was read on chain when its owner approved it, so when a node doesn't
 * know it, the node is a little behind, which is likeliest in the seconds after connecting.
 */
const BEHIND = "Your budget is connected, but the chain doesn't show it yet. Nothing was charged. Try again in a few seconds.";

/** `finished` says this when nothing is left of a budget that is still open: only more money would help. */
export const USED_UP = "Your budget is used up.";

export function appPayer(p: { key: AgentKey; origin: string; deps: AllowanceDeps }): AllowancePayer & { finished(): Promise<string | null> } {
  const inner = allowancePayer(p);
  const read = () => p.deps.chain.allowanceOf(p.key.id).catch(() => null);
  return {
    ...inner,
    /**
     * Why the key can't pay any call from now on, or null. A chain that can't be read isn't a reason, and neither is an
     * empty answer: right after connecting, a node that is a little behind doesn't know the key yet.
     */
    async finished() {
      const a = await read();
      if (!a || a.owner.toLowerCase() !== p.key.owner.toLowerCase()) return null;
      if (over(a, p.deps.now())) return "Your budget was closed or has ended.";
      return a.spent >= a.totalCap ? USED_UP : null;
    },
    async status() {
      const s = await inner.status();
      return (s as { note?: unknown } | null)?.note === NO_ALLOWANCE ? { note: BEHIND } : s;
    },
    async call(slug, path) {
      const result = await inner.call(slug, path);
      if (result.isError && result.content[0]?.text === NO_ALLOWANCE) return text(BEHIND, true);
      if (result.isError && result.content[0]?.text.startsWith(DAILY_REACHED)) return text(DAY_USED, true);
      const charged = (result._meta?.[CHARGE_META] as { charged?: string | null } | undefined)?.charged;
      if (!charged) {
        // Refused while little is left: the way to a new budget from an app is to connect again.
        const a = result.isError ? await read() : null;
        return a && a.totalCap - a.spent < a.perCallCap ? { ...result, content: [...result.content, { type: "text", text: lowLine(a) }] } : result;
      }
      return { ...result, content: [...result.content, { type: "text", text: costLine(charged, await read()) }] };
    },
  };
}

/** In place of the agent key's own words: here the way to other limits is to connect again, and the page offers the old budget first. */
const DAY_USED =
  "Your budget's daily limit is reached. It starts again at 00:00 UTC. A budget's limits can't be changed: for one without a daily limit, disconnect Autonomo in your app's settings, connect it again and make a new budget. Nothing was charged.";

const lowLine = (a: Allowance) =>
  `Only ${amountText(a.totalCap - a.spent, a.token)} is left in this budget. For a new one, disconnect Autonomo in your app's settings and connect it again.`;

export function costLine(charged: string, a: Allowance | null) {
  if (!a) return `Cost: ${charged}.`;
  return `Cost: ${charged}. Left in your budget: ${amountText(a.totalCap - a.spent, a.token)}, until ${new Date(Number(a.expiry) * 1000).toISOString().slice(0, 10)}.`;
}

/** How someone who only has free calls goes on past them. */
const PICK_BUDGET = "To pay for it instead, disconnect Autonomo in the app's settings, connect it again and pick a budget. Holder calls still come first.";

/**
 * The payer of a holder connected from an app: the free calls first, then the budget when there is one. A budget is only
 * charged for a call the free calls can't give; a free call that failed at the API isn't tried again for money.
 */
export function holderPayer({ free, budget }: { free: FreeCalls; budget: AllowancePayer | null }): AllowancePayer {
  return {
    async call(slug, path) {
      const a = await free.call(slug, path);
      if (a.kind === "answered") return a.result;
      if (!budget) return text(`${a.why} ${PICK_BUDGET}`, true);
      const paid = await budget.call(slug, path);
      // The budget couldn't pay either: say why it wasn't free, which tells a holder when it will be.
      return paid.isError ? { ...paid, content: [...paid.content, { type: "text", text: a.why }] } : paid;
    },
    async status() {
      const [t, money] = await Promise.all([free.today(), budget ? budget.status() : null]);
      // Someone with a budget and no holding: nothing to add to what the budget says.
      if (budget && t?.calls === 0) return money;
      const freeCalls = t ? { a_day: t.calls, left_today: t.left, new_ones: "at midnight UTC", held_on_average: t.averageTokens, held_on: t.measuredDay } : { note: "What this wallet held yesterday can't be read right now." };
      return { holder_calls: freeCalls, budget: budget ? money : "None. Holder calls only." };
    },
  };
}

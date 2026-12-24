import { allowancePayer, amountText, CHARGE_META, NO_ALLOWANCE, type AllowanceDeps } from "@/lib/mcp/allowance-mode";
import { over, type AgentKey, type Allowance } from "@/lib/mcp/allowance-rules";
import type { AllowancePayer } from "@/lib/mcp/hosted";
import { text } from "@/lib/mcp/x402-pass";

// An agent key's payer for someone connected from an app: the same calls and charges, and each paid answer ends with
// what it cost and what is left, since a person reads it.

/**
 * In place of "No open allowance": a connected key was read on chain when its owner approved it, so when a node doesn't
 * know it, the node is a little behind, which is likeliest in the seconds after connecting.
 */
const BEHIND = "Your budget is connected, but the chain doesn't show it yet. Nothing was charged. Try again in a few seconds.";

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
      return a.spent >= a.totalCap ? "Your budget is used up." : null;
    },
    async status() {
      const s = await inner.status();
      return (s as { note?: unknown } | null)?.note === NO_ALLOWANCE ? { note: BEHIND } : s;
    },
    async call(slug, path) {
      const result = await inner.call(slug, path);
      if (result.isError && result.content[0]?.text === NO_ALLOWANCE) return text(BEHIND, true);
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

const lowLine = (a: Allowance) =>
  `Only ${amountText(a.totalCap - a.spent, a.token)} is left in this budget. For a new one, disconnect Autonomo in your app's settings and connect it again.`;

export function costLine(charged: string, a: Allowance | null) {
  if (!a) return `Cost: ${charged}.`;
  return `Cost: ${charged}. Left in your budget: ${amountText(a.totalCap - a.spent, a.token)}, until ${new Date(Number(a.expiry) * 1000).toISOString().slice(0, 10)}.`;
}

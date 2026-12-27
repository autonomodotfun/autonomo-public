import { getDb } from "@/db";
import { cleanWhy, feedbackEnabled, RATE_TEXT, readCode } from "@/lib/feedback/feedback-rules";
import { openFeedback, rateCode, rateLast } from "@/lib/feedback/feedback-store";
import { getGateway } from "@/lib/gateway/gateway";
import { CHARGE_META } from "@/lib/mcp/allowance-mode";
import type { AllowancePayer, Rater } from "@/lib/mcp/hosted";

// Feedback for calls made through the hosted MCP servers. The payment code (src/lib/mcp/allowance-mode.ts) knows nothing
// of it: this looks at the answer it gave, and a failure here never changes that answer.

/** An agent key's payer whose paid answers can be rated. The same payer while feedback is off. */
export function withFeedback<P extends AllowancePayer>(payer: P, key: { id: string; owner: string }): P {
  if (!feedbackEnabled()) return payer;
  return {
    ...payer,
    async call(slug: string, path: string) {
      const result = await payer.call(slug, path);
      const charge = result._meta?.[CHARGE_META] as { charged?: string | null; transaction?: string } | undefined;
      // Only an answer that was paid for now: not a repeat of the last one, and not one that is still held.
      if (charge?.charged && charge.transaction) {
        try {
          const g = await getGateway(slug);
          if (g) await openFeedback(await getDb(), { gatewayId: g.id, payer: key.owner, tx: charge.transaction, keyId: key.id });
        } catch (e) {
          console.error("feedback not opened", (e as Error)?.name);
        }
      }
      return result;
    },
  };
}

/** Behind the rate_answer tool: with a key, its last answer; without one, the answer a code belongs to. Null while off. */
export function rater(key: { id: string } | null): Rater | null {
  if (!feedbackEnabled()) return null;
  return async ({ good, why, api, code }) => {
    const vote = { ok: good, why: cleanWhy(why) };
    if (key) {
      const { result, api: rated } = await rateLast(await getDb(), key.id, vote, api);
      if (result === "unknown") return { saved: false, message: "There is no paid answer to rate from this agent key yet." };
      return { saved: result === "saved", message: `${rated}: ${RATE_TEXT[result]}` };
    }
    const read = readCode(code);
    const result = read ? await rateCode(await getDb(), read, vote) : "unknown";
    return { saved: result === "saved", message: RATE_TEXT[result] };
  };
}

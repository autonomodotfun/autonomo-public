import "server-only";
import { getDb } from "@/db";
import { freeCallsSwitch, type FreeDeps } from "@/lib/connect/free-calls";
import { connectOn } from "@/lib/connect/http";
import { issuePass } from "@/lib/quota/quota-rules";
import { standing } from "@/lib/quota/quota-standing";
import { quotaUsed } from "@/lib/quota/quota-store";

// What free-calls.ts needs from the chain, the database and the gateway.

/** Whether people can connect an app with their free holder calls. */
export const freeCallsOn = () => connectOn() !== null && freeCallsSwitch();

export const freeDeps = (): FreeDeps => ({
  standing,
  used: async (wallet, day, calls) => quotaUsed(await getDb(), wallet, day, calls),
  pass: (p) => issuePass(p),
  fetch: (...args) => fetch(...args),
  now: () => new Date(),
});

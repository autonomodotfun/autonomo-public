import type { Hex } from "viem";

// What /api/agent-keys answers, shared by the server that makes it (agent-keys.ts) and the page that reads it
// (src/app/mcp/allowance/keys.ts). Whole numbers travel as text: JSON's own lose digits.

export type KeyRow = {
  id: Hex;
  keyHash: Hex;
  token: Hex;
  expiry: string;
  totalCap: string;
  spent: string;
  perCallCap: string;
  dailyCap: string;
  day: string;
  daySpent: string;
  /** Null on the first version, which has no such rule. */
  payeesAsOf: string | null;
};

export type KeysAnswer = {
  contract: Hex;
  /** The block this is true for, and that block's time (unix seconds). */
  block: string;
  time: string;
  payees: { address: Hex; from: string }[];
  /** Null when no wallet was asked for. */
  keys: KeyRow[] | null;
};

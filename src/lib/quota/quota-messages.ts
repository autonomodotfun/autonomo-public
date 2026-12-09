// The messages a wallet signs for the holder quota (quota-rules.ts). Kept apart so the holder page can build them in the
// browser too. Signing any of them is free and sends no transaction.

/** The message a wallet signs once a day for its pass. `day` is the UTC day's name, "2026-12-08". */
export function quotaMessage(wallet: string, day: string) {
  return `Autonomo quota · ${wallet.toLowerCase()} · ${day}`;
}

/** What a holder signs to link an agent wallet. `issued` is the time it was signed, as an ISO time. */
export function linkMessage(holder: string, agent: string, issued: string) {
  return `Autonomo quota link · ${holder.toLowerCase()} · ${agent.toLowerCase()} · ${issued}`;
}

/** What a holder signs to unlink an agent wallet. */
export function unlinkMessage(holder: string, agent: string, issued: string) {
  return `Autonomo quota unlink · ${holder.toLowerCase()} · ${agent.toLowerCase()} · ${issued}`;
}

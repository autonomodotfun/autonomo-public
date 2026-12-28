import { json, options, tooBusy, withUpdating } from "@/lib/api";
import { minuteBudget } from "@/lib/flood/flood-limits";
import { rewardsEnabled, walletRewards } from "@/lib/rewards/rewards";

export { options as OPTIONS };

/** Each lookup reads the chain and the database, for any address anyone sends. */
const lookups = minuteBudget(120);

// One wallet's standing for the monthly rewards: what it holds against the two minimums, its ref code, and its
// counted calls this month. Everything in it is public already (balances and payments are on chain), so it needs no
// sign-in. It gives counts, never amounts: what a month pays is worked out at the end of that month.
export const GET = withUpdating(async (request: Request) => {
  if (!rewardsEnabled()) return json({ error: "not_found" }, { status: 404 });
  const address = new URL(request.url).searchParams.get("address")?.trim() ?? "";
  if (!lookups.take()) return tooBusy("Too many wallets are being looked up right now. Try again in a minute.");
  const found = await walletRewards(address);
  if (!found) return json({ error: "bad_request", message: "Pass a wallet address: ?address=0x…" }, { status: 400 });
  return json(found);
});

import { NextResponse } from "next/server";
import { GATEWAY_USAGE } from "@/lib/agent/playground";
import { cachedRoute } from "@/lib/api";
import { TOKEN } from "@/lib/constants";
import { apiInfo, exampleOf } from "@/lib/directory/api-jobs";
import { getNewestPaidCalls, listAutonomoGateways } from "@/lib/directory/queries";
import { OFFICIAL_OWNER } from "@/lib/directory/track-record";
import { closedGiftSlugs, giftNow, giftsAt, openGiftSlugs, type GiftApi, type LatestCall } from "@/lib/gifts";
import { formatUsd } from "@/lib/payments/networks";

// What is in the homepage's gifts right now (the rules are in src/lib/gifts.ts). A gift whose day hasn't come is only
// "locked" here, so nobody can read ahead. It also says which listed API was called last, when that was only just, for the
// robot to tell (components/holiday/robot.tsx).
//
// Cached whole for a minute (see cachedRoute): one stored answer for every caller, so a made-up query in the address can't
// make the server work. The stored answer can be older when nobody has asked for a while, so it says when it was made, and
// the tree asks once more when that is long ago.
export const dynamic = "force-static";
export const revalidate = 60;

const JUST_NOW_MS = 10 * 60_000;
/** So a long name can't fill the robot's bubble. */
const LONGEST_NAME = 40;

/**
 * The robot says this to everyone on the site, so it only names Autonomo's own APIs and the gifts. Anyone can list an API,
 * call it once and have its name read out to every visitor otherwise. The time is only to the minute: the exact one would
 * help to find the wallet that paid.
 */
async function latestCall(now: number, unwrapped: Set<string>): Promise<LatestCall | null> {
  try {
    const closed = closedGiftSlugs(now);
    const call = (await getNewestPaidCalls()).find((c) => !closed.has(c.slug));
    if (!call || Date.now() - Date.parse(call.at) > JUST_NOW_MS) return null;
    const at = Math.floor(Date.parse(call.at) / 60_000) * 60_000;
    const isNew = unwrapped.has(call.slug);
    if (!isNew && call.owner.toLowerCase() !== OFFICIAL_OWNER) return { name: null, at, isNew: false };
    const name = call.name.replace(/ \([^)]*\)$/, "");
    return { name: name.length > LONGEST_NAME ? `${name.slice(0, LONGEST_NAME - 1).trimEnd()}…` : name, at, isNew };
  } catch (e) {
    console.error("latest call", e instanceof Error ? e.message : e);
    return null; // The gifts matter more.
  }
}

export const GET = cachedRoute(async () => {
  const now = giftNow();
  const wanted = openGiftSlugs(now);
  const listed = wanted.size ? await listAutonomoGateways() : [];
  const find = (slug: string): GiftApi | null => {
    const g = listed.find((x) => x.slug === slug);
    if (!g) return null;
    const usd = g.acceptUsdg && g.priceUsd ? formatUsd(g.priceUsd) : null;
    const tokens = g.autonomoAmount ? `${Number(g.autonomoAmount).toLocaleString("en")} ${TOKEN.symbol}` : null;
    const example = exampleOf(slug);
    return {
      slug,
      name: g.name.replace(/ \([^)]*\)$/, ""),
      line: apiInfo(slug)?.line ?? g.description ?? "",
      price: usd ?? tokens ?? "—",
      tokens: usd ? tokens : null,
      usage: (GATEWAY_USAGE[slug] ?? "").split(" (")[0].split(" or /")[0],
      page: `/projects/${g.projectSlug}`,
      example: example ? JSON.stringify(example, null, 2) : null,
      official: g.owner.toLowerCase() === OFFICIAL_OWNER,
    };
  };
  const gifts = giftsAt(now, find);
  return NextResponse.json({ ...gifts, call: await latestCall(now, wanted), made: Date.now() });
});

import { gatewayUrl } from "@/lib/mcp/hosted";
import { answerText, text, type ToolResult } from "@/lib/mcp/x402-pass";
import type { Standing } from "@/lib/quota/quota-standing";
import { QUOTA_HEADER, QUOTA_LEFT_HEADER, QUOTA_REASON_HEADER, quotaEnabled, quotaExpiry, quotaMaxCallAtomic, quotaWeight, type QuotaRefusal } from "@/lib/quota/quota-rules";

// A holder's free calls, for people connected from an app (Claude, ChatGPT, Grok, Cursor): the holder quota
// (src/lib/quota) without a signature every day. The wallet signs once, on /connect, and the connection stands for it
// until it ends. At each call the server reads what that wallet held on average the day before, as for a day pass, and
// sends the call to the gateway with a pass of its own. So a call here goes by every rule of the quota, in one place: the
// same tiers, official APIs only, the day's pool, the quota wallet's float, and a call given back when the API fails.
//
// The connection holds no money and no key: at worst, someone who stole its token uses up the day's free calls. A wallet
// that sells its tokens has no more calls from the next day, connected or not.
//
// An AI app often sends several calls at once. They run side by side, and the quota counts them one after the other
// (takeQuotaCall), so they can't go past the day's calls.
//
// OFF unless CONNECT_FREE_CALLS=on, connecting is on, and the holder quota is on.

export const freeCallsSwitch = () => process.env.CONNECT_FREE_CALLS?.trim() === "on" && quotaEnabled();

/** How long one signature connects a wallet's free calls. */
export const FREE_GRANT_MS = 180 * 86_400_000;

// A connection to free calls only has no agent key, and is kept in connect_grants with this name in its place.
const FREE = "holder:";
export const freeGrantId = (wallet: string) => `${FREE}${wallet.toLowerCase()}`;
export const isFreeGrant = (grant: { allowanceId: string }) => grant.allowanceId.startsWith(FREE);

export const FREE_META = "autonomo/free-call";
/**
 * How long a call waits to learn what the wallet held. The chain can be slow, and someone paying from a budget shouldn't
 * wait for it: past this the call goes on as if the wallet had no free calls. The read goes on, so the next call finds it.
 */
export const HOLDING_WAIT_MS = 5_000;
/** The gateway's own limit is 90 s; a call that takes longer than this is given up here. */
export const FREE_CALL_MS = 75_000;

export type FreeDeps = {
  standing(wallet: string): Promise<Standing>;
  used(wallet: string, day: string, calls: number): Promise<number>;
  pass(p: { wallet: string; day: string; calls: number }): string | null;
  fetch: typeof fetch;
  now(): Date;
};

export type FreeToday = { calls: number; used: number; left: number; day: string; averageTokens: number; measuredDay: string };
/** `answered`: the call was made, or was refused for a reason a budget wouldn't change. `not`: it can only be paid. */
export type FreeAnswer = { kind: "answered"; result: ToolResult } | { kind: "not"; why: string };

const whole = (n: number) => Math.floor(n).toLocaleString("en-US");
const s = (n: number) => (n === 1 ? "" : "s");
/** "5 h 12 min": until the day's calls start again. */
function untilTomorrow(day: string, now: Date) {
  const minutes = Math.max(1, Math.ceil((Date.parse(quotaExpiry(day)) - now.getTime()) / 60_000));
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

export function whyNot(reason: QuotaRefusal | null, t: FreeToday, now: Date) {
  const again = `New ones at midnight UTC, in ${untilTomorrow(t.day, now)}.`;
  if (reason === "used") return `Today's ${t.calls} holder call${s(t.calls)} for this wallet ${t.calls === 1 ? "is" : "are"} used. ${again}`;
  if (reason === "too-few-left") return `This answer counts for more holder calls than this wallet has left today (${t.left}). ${again}`;
  if (reason === "weekly-used") return "This answer counts for more than a day's holder calls. This wallet gets one of those in 7 days, and has had it.";
  if (reason === "daily-limit") return `The holder calls of all wallets together are used for today. ${again}`;
  if (reason === "not-covered") return "Holder calls don't cover this API.";
  return "The holder calls can't be used right now.";
}

export function freeCalls({ owner, origin, deps }: { owner: string; origin: string; deps: FreeDeps }) {
  const wallet = owner.toLowerCase();
  const base = origin.replace(/\/+$/, "");

  /** The wallet's free calls today: `calls` is 0 when it has none. Null when its holding can't be read right now. */
  async function today(): Promise<FreeToday | null> {
    const day = deps.now().toISOString().slice(0, 10);
    const st = await soon(deps.standing(wallet));
    if (!st) return null;
    if (!st.ok) return st.status === 503 ? null : { calls: 0, used: 0, left: 0, day, averageTokens: 0, measuredDay: "" };
    const used = st.calls > 0 ? await deps.used(wallet, day, st.calls) : 0;
    return { calls: st.calls, used, left: Math.max(0, st.calls - used), day, averageTokens: st.averageTokens, measuredDay: st.measuredDay };
  }

  /** Makes one call from the free calls. */
  async function call(slug: string, pathAndQuery: string): Promise<FreeAnswer> {
    const url = gatewayUrl(base, slug, pathAndQuery);
    const t = await today();
    if (!t) return { kind: "not", why: "What this wallet held yesterday can't be read right now, so its holder calls can't be used. Try again in a minute." };
    if (t.calls === 0) return { kind: "not", why: `This wallet has no holder calls today: they come from what it held of $AUTONOMO on average the day before${t.measuredDay ? ` (${whole(t.averageTokens)})` : ""}.` };
    // All used, and no answer counts for more than a whole day's calls: nothing to ask the gateway.
    if (t.left === 0 && quotaWeight(quotaMaxCallAtomic()) <= t.calls) return { kind: "not", why: whyNot("used", t, deps.now()) };

    const pass = deps.pass({ wallet, day: t.day, calls: t.calls });
    if (!pass) return { kind: "not", why: whyNot(null, t, deps.now()) };
    let res: Response;
    let body: string;
    try {
      res = await deps.fetch(url, { headers: { [QUOTA_HEADER]: pass }, redirect: "manual", signal: AbortSignal.timeout(FREE_CALL_MS) });
      body = await res.text();
    } catch {
      return { kind: "answered", result: text("The API didn't answer in time. No money was charged, but a holder call may have been used.", true) };
    }
    if (res.status === 402) return { kind: "not", why: whyNot(res.headers.get(QUOTA_REASON_HEADER) as QuotaRefusal | null, t, deps.now()) };
    if (res.status === 503) {
      // A call past the free ones goes on to be paid, and the gateway answers 503 while payments are down. The day's calls
      // say which it was: used up since this one began, for calls sent together.
      const now = await today();
      if (now?.left === 0) return { kind: "not", why: whyNot("used", now, deps.now()) };
    }
    if (!res.ok) return { kind: "answered", result: text(`${failure(res.status, body)} It didn't use a holder call.`, true) };
    const left = res.headers.get(QUOTA_LEFT_HEADER)?.split("/")[0] ?? null;
    return {
      kind: "answered",
      result: {
        content: [
          { type: "text", text: answerText(body) },
          { type: "text", text: `From the holder calls of this wallet. Nothing was charged.${left === null ? "" : ` Left today: ${left} of ${t.calls}.`}` },
        ],
        _meta: { [FREE_META]: { left: left === null ? null : Number(left), calls: t.calls } },
      },
    };
  }

  return { today, call };
}
export type FreeCalls = ReturnType<typeof freeCalls>;

/** The answer, or null when it fails or takes longer than HOLDING_WAIT_MS. */
async function soon<T>(work: Promise<T>): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((r) => (timer = setTimeout(() => r(null), HOLDING_WAIT_MS)));
  return Promise.race([work.catch(() => null), late]).finally(() => clearTimeout(timer));
}

function failure(status: number, body: string) {
  if (status === 404) return "No such API or path. find_apis gives each API's slug and path.";
  let message = "";
  try {
    const parsed = JSON.parse(body) as { message?: unknown };
    if (typeof parsed?.message === "string") message = parsed.message;
  } catch {
    // No JSON message.
  }
  return `The API answered ${status}${message ? `: ${message.slice(0, 300).replace(/[.\s]+$/, "")}.` : "."}`;
}

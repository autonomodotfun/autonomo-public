import { NextResponse, type NextRequest } from "next/server";
import { isHex } from "viem";
import { getDb } from "@/db";
import { TOKEN } from "@/lib/constants";
import { signedBy } from "@/lib/arena/arena-chain";
import { dayName, dayOf, payerHint } from "@/lib/payments/holder-rules";
import {
  issuePass,
  QUOTA_HEADER,
  QUOTA_MAX_AGENTS,
  QUOTA_TIERS,
  quotaAgentsEnabled,
  quotaEnabled,
  quotaExpiry,
  quotaMessage,
  starterCalls,
} from "@/lib/quota/quota-rules";
import { standing } from "@/lib/quota/quota-standing";
import { agentsOf, holdersOf, quotaUsed } from "@/lib/quota/quota-store";

// A wallet's holder quota (src/lib/quota/quota-rules.ts), and its day pass.
//   GET  /api/v1/quota/<wallet>                       the calls it has today, how many are used, the agents it linked
//                                                     or the holders that linked it, and the message to sign
//   POST /api/v1/quota/<wallet>  { "signature": "0x…" }  the day pass, for the message of today signed by the wallet
// A wallet with a quota of its own gets a pass on it. A wallet without one that a holder linked as an agent gets a pass
// on that holder's quota; when several holders linked it, it says which with "holder" (in the body, or ?holder= on GET).
// The signature can be an ordinary wallet's or a smart wallet's (ERC-1271). Free, no transaction. While the quota is off,
// both answer 404. Linking is at /api/v1/quota/<holder>/agents; while it is off (HOLDER_QUOTA_AGENTS), a wallet only ever
// gets a pass on its own quota and the answers say nothing about agents.

const HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Cache-Control": "private, no-store",
};

const answer = (data: unknown, status = 200, extra: Record<string, string> = {}) =>
  NextResponse.json(data, { status, headers: { ...HEADERS, ...extra } });

const off = () => answer({ error: "not_found" }, 404);
const today = () => dayName(dayOf(Date.now() / 1000));
const fmt = (n: number) => Math.floor(n).toLocaleString("en-US");
/** The average the quota starts at today: the holder price's minimum while there are starter calls, else the first tier. */
const lowestOf = (s: { minTokens: number }) => {
  const first = QUOTA_TIERS[QUOTA_TIERS.length - 1].minTokens;
  return starterCalls() > 0 ? Math.min(s.minTokens, first) : first;
};

type Refusal = { ok: false; status: number; error: string; message: string };
const refuse = (status: number, error: string, message: string): Refusal => ({ ok: false, status, error, message });

/**
 * Whose quota a wallet uses: its own when it has one and names no holder; otherwise that of the holder that linked it
 * (the one it names, or the only one). `own` is the wallet's own standing, for the answer.
 */
async function quotaOf(wallet: string, named: string | null) {
  const own = await standing(wallet);
  if (!own.ok) return { own, use: own };
  // Linking is off: a wallet only has its own quota, whatever holder it names.
  if (!quotaAgentsEnabled()) return { own, linkedBy: [], use: { ...own, holder: wallet } };
  const linkedBy = await holdersOf(await getDb(), wallet);
  if (!named && own.calls > 0) return { own, linkedBy, use: { ...own, holder: wallet } };
  if (named && named !== wallet && !linkedBy.includes(named)) {
    return { own, linkedBy, use: refuse(403, "not_linked", "That holder hasn't linked this wallet as an agent.") };
  }
  const holder = named && named !== wallet ? named : linkedBy.length === 1 ? linkedBy[0] : null;
  if (!holder) {
    if (linkedBy.length > 1) {
      return { own, linkedBy, use: refuse(409, "choose_holder", `Several holders linked this wallet. Say which with "holder": ${linkedBy.join(", ")}.`) };
    }
    return { own, linkedBy, use: { ...own, holder: wallet } };
  }
  const theirs = await standing(holder);
  if (!theirs.ok) return { own, linkedBy, use: theirs };
  return { own, linkedBy, use: { ...theirs, holder } };
}

async function handle(request: NextRequest, ctx: RouteContext<"/api/v1/quota/[address]">) {
  if (!quotaEnabled()) return off();
  const wallet = payerHint((await ctx.params).address);
  if (!wallet) return answer({ error: "bad_address", message: "Give a wallet address: 0x and 40 hex characters." }, 400);
  const day = today();
  const message = quotaMessage(wallet, day);
  const body =
    request.method === "POST" ? ((await request.json().catch(() => null)) as { signature?: unknown; holder?: unknown } | null) : null;
  const holderGiven = request.method === "POST" ? body?.holder : request.nextUrl.searchParams.get("holder");
  const named = holderGiven == null || holderGiven === "" ? null : typeof holderGiven === "string" ? payerHint(holderGiven) : null;
  if (holderGiven != null && holderGiven !== "" && !named) {
    return answer({ error: "bad_address", message: "\"holder\" must be a wallet address: 0x and 40 hex characters." }, 400);
  }

  if (request.method === "POST") {
    const signature = body?.signature;
    if (!isHex(signature) || signature.length > 20_000) {
      return answer({ error: "bad_request", message: "Send { \"signature\": \"0x…\" }: the wallet's signature of the message.", messageToSign: message }, 400);
    }
    const valid = await signedBy(wallet as `0x${string}`, message, signature);
    if (!valid) return answer({ error: "invalid_signature", message: "The signature isn't this wallet's, for today's message.", messageToSign: message }, 401);
  }

  const { own, linkedBy = [], use: s } = await quotaOf(wallet, named);
  if (!s.ok) {
    const extra: Record<string, string> = s.status === 503 ? { "Retry-After": "60" } : {};
    return answer({ error: s.error, message: s.message, ...(linkedBy.length ? { linkedBy } : {}) }, s.status, extra);
  }
  const db = await getDb();
  const lowest = lowestOf(s);
  const used = s.calls > 0 ? await quotaUsed(db, s.holder, day, s.calls) : 0;
  const linking = quotaAgentsEnabled();
  const agents = linking && s.holder === wallet ? await agentsOf(db, wallet) : [];
  const data = {
    wallet,
    // The wallet whose quota this is: the wallet itself, or the holder that linked it as an agent.
    holder: s.holder,
    day,
    calls: s.calls,
    used,
    left: Math.max(0, s.calls - used),
    measuredDay: s.measuredDay,
    averageTokens: own.ok ? own.averageTokens : s.averageTokens,
    holderAverageTokens: s.averageTokens,
    tiers: QUOTA_TIERS.map((t) => ({ minTokens: t.minTokens, calls: t.calls })),
    ...(starterCalls() > 0 ? { starter: { minTokens: s.minTokens, calls: starterCalls() } } : {}),
    expires: quotaExpiry(day),
    ...(linking ? { agents, maxAgents: QUOTA_MAX_AGENTS, linkedBy } : {}),
  };

  if (request.method === "GET") {
    return answer({
      data: {
        ...data,
        messageToSign: message,
        howToUse:
          s.calls > 0
            ? `Sign the message with this wallet and POST { "signature": "0x…" } here. Send the pass you get back in the ${QUOTA_HEADER} header of each call to an official API, until midnight UTC. Most calls count as one; a dearer API counts as one per two full cents of its holder price (a Token Report counts as 5).`
            : s.holder !== wallet
              ? `The holder that linked this wallet held ${fmt(s.averageTokens)} ${TOKEN.symbol} on average on ${s.measuredDay}: below the ${fmt(lowest)} the quota starts at.`
              : `This wallet held ${fmt(s.averageTokens)} ${TOKEN.symbol} on average on ${s.measuredDay}. The quota starts at ${fmt(lowest)} on average over a whole UTC day.`,
      },
    });
  }

  if (s.calls === 0) {
    const whose = s.holder === wallet ? "This wallet" : "The holder that linked this wallet";
    return answer(
      { error: "no_quota", message: `${whose} held ${fmt(s.averageTokens)} ${TOKEN.symbol} on average on ${s.measuredDay}. The quota starts at ${fmt(lowest)}.`, data },
      403,
    );
  }
  const pass = issuePass({ wallet: s.holder, day, calls: s.calls, ...(s.holder !== wallet ? { agent: wallet } : {}) });
  if (!pass) return off();
  return answer({ data: { ...data, pass, header: QUOTA_HEADER } });
}

export const GET = (request: NextRequest, ctx: RouteContext<"/api/v1/quota/[address]">) => guarded(request, ctx);
export const POST = (request: NextRequest, ctx: RouteContext<"/api/v1/quota/[address]">) => guarded(request, ctx);

async function guarded(request: NextRequest, ctx: RouteContext<"/api/v1/quota/[address]">) {
  try {
    return await handle(request, ctx);
  } catch (e) {
    console.error("quota route failed", e instanceof Error ? e.message : e);
    return answer({ error: "temporarily_unavailable", message: "Try again in a minute." }, 503, { "Retry-After": "60" });
  }
}

export function OPTIONS() {
  return quotaEnabled() ? new NextResponse(null, { status: 204, headers: HEADERS }) : off();
}

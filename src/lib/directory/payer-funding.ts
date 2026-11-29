import "server-only";
import { sql } from "drizzle-orm";
import { createPublicClient, http, parseAbiItem, type Address, type PublicClient } from "viem";
import { base } from "viem/chains";
import { getDb, schema } from "@/db";
import { TOKEN } from "@/lib/constants";
import { GLOAM_VAULT } from "@/lib/payments/gloam-check";
import { USDC_BASE, USDG } from "@/lib/payments/payments";
import { client as robinhoodClient } from "@/lib/payments/pool-price";
import type { PayChain } from "@/lib/directory/track-record";

// Who first funded each wallet that pays through the gateways (table payer_funding). The track record uses it to tell
// an outside customer from a wallet the creator funded itself: see track-record.ts. Looked up once per wallet and
// chain, by a job that runs every few minutes, so a new payer's funder is on file shortly after its first payment.
//
// With BLOCKSCOUT_KEY set, the explorer (Blockscout PRO, which the official tools already use) gives a wallet's first
// transfer of each payment token and its first gas, one request each. Without it, the tokens are searched in the
// chain's own logs and gas is left out: payers don't need gas to pay (the facilitator sends the transaction), so the
// token is the link that matters. See findFunders() for why Robinhood Chain needs the key in practice.

const TRANSFER = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");

type TokenStart = { token: Address; from: bigint };

// The payment tokens of each chain, with the block to search from: the token's first block where that saves requests.
const TOKENS: Record<PayChain, TokenStart[]> = {
  robinhood: [
    { token: USDG.address as Address, from: 0n },
    { token: TOKEN.address as Address, from: 99_925_817n },
  ],
  base: [{ token: USDC_BASE.address as Address, from: 0n }],
};

// Robinhood Chain's public RPC answers a search for one event and one receiver over 10 million blocks at most.
const WINDOW: Record<PayChain, bigint | null> = { robinhood: 10_000_000n, base: null };
const EXPLORER_ID: Record<PayChain, number> = { robinhood: TOKEN.chainId, base: base.id };

const baseClient = createPublicClient({ chain: base, transport: http(process.env.BASE_RPC_URL || undefined, { timeout: 15_000 }) });
const clientFor = (chain: PayChain) => (chain === "base" ? baseClient : robinhoodClient) as PublicClient;

/** The chain a payment was made on, from its rail in gateway_calls. */
export const chainOfRail = (rail: string | null): PayChain => (rail === "usdc_base" ? "base" : "robinhood");

/** A transfer into a wallet: who sent it, and where in the chain it sits. */
export type TransferIn = { from: string; block: bigint; index: number };

/**
 * The earliest transfer in, from a search over block ranges. Windows of `step` blocks are searched oldest first, and
 * the search stops at the first window that has any; with no step, the whole range is one search. Null when no window
 * has one.
 */
export async function firstTransferOver(
  search: (from: bigint, to: bigint) => Promise<TransferIn[]>,
  from: bigint,
  latest: bigint,
  step: bigint | null,
): Promise<TransferIn | null> {
  const size = step ?? latest - from + 1n;
  for (let start = from; start <= latest; start += size) {
    const end = start + size - 1n < latest ? start + size - 1n : latest;
    const found = await search(start, end);
    if (found.length > 0) return found.reduce((a, b) => (b.block < a.block || (b.block === a.block && b.index < a.index) ? b : a));
  }
  return null;
}

/** The first transfer of `token` to `wallet`. Null when there is none. */
function firstTransferIn(chain: PayChain, { token, from }: TokenStart, wallet: Address, latest: bigint) {
  const client = clientFor(chain);
  // A range the RPC refuses as too wide, or times out on, is split in two, older half first. A rate limit is not a
  // range problem: it is passed on, and the lookup is tried again on a later run.
  const search = async (start: bigint, end: bigint): Promise<TransferIn[]> => {
    try {
      const logs = await client.getLogs({ address: token, event: TRANSFER, args: { to: wallet }, fromBlock: start, toBlock: end, strict: true });
      return logs.map((l) => ({ from: l.args.from.toLowerCase(), block: l.blockNumber, index: l.logIndex }));
    } catch (e) {
      const said = `${(e as { details?: string }).details ?? (e as Error).message}`;
      if ((e as { status?: number }).status === 429 || /too many requests|rate.?limit/i.test(said)) throw e;
      if (end - start < 1000n || !/exceed|limit|spans|allowed|range|invalid param|timed out|timeout/i.test(said)) throw e;
      const mid = start + (end - start) / 2n;
      const older = await search(start, mid);
      return older.length > 0 ? older : search(mid + 1n, end);
    }
  };
  return firstTransferOver(search, from, latest, WINDOW[chain]);
}

type ExplorerRow = { from?: string; to?: string; value?: string; isError?: string; timeStamp?: string };

/**
 * One list from the explorer (Blockscout PRO, the API the official tools use), oldest first: a wallet's transfers of
 * one token, or its transactions, plain or internal. Tried again on a rate limit or a server error; throws when it
 * still can't be read. The key rides in the query, so errors never carry the URL.
 */
async function explorerList(chain: PayChain, action: "tokentx" | "txlist" | "txlistinternal", params: Record<string, string>, key: string): Promise<ExplorerRow[]> {
  const url = new URL(`https://api.blockscout.com/${EXPLORER_ID[chain]}/api`);
  for (const [k, v] of Object.entries({ module: "account", action, sort: "asc", page: "1", ...params, apikey: key })) url.searchParams.set(k, v);
  for (let attempt = 0; attempt < 3; attempt++) {
    let res: Response;
    try {
      // Blockscout turns away some default client names, so this sends the one its docs are tested with.
      res = await fetch(url, { headers: { "user-agent": "curl/8.5.0", accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
    } catch {
      continue;
    }
    if (res.status === 429 || res.status >= 500) {
      await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
      continue;
    }
    if (!res.ok) throw new Error(`the explorer answered ${res.status} for ${action}`);
    const body = (await res.json()) as { result?: unknown };
    // An empty list comes back as a message, not a list.
    return Array.isArray(body.result) ? (body.result as ExplorerRow[]) : [];
  }
  throw new Error(`the explorer didn't answer for ${action}`);
}

/** The sender of the first row that came in to `wallet`, from rows given oldest first. Null when none did. */
export function firstSenderTo(wallet: string, rows: ExplorerRow[], needsValue = false): string | null {
  const who = wallet.toLowerCase();
  const first = rows.find((t) => t.to?.toLowerCase() === who && t.from && t.isError !== "1" && (!needsValue || /^[1-9]\d*$/.test(t.value ?? "")));
  return first?.from?.toLowerCase() ?? null;
}

/**
 * Who first funded `wallet` on `chain`: the sender of its first transfer of each payment token there, and of its first
 * gas when the explorer can be asked.
 *
 * With BLOCKSCOUT_KEY the explorer answers each in one request, gas included. Without it, the payment tokens are
 * searched in the chain's own logs. That is one request on Base, but on Robinhood Chain it is a search in windows over
 * the whole chain, which the public RPC often times out on, so there the key is what makes this dependable.
 */
export async function findFunders(chain: PayChain, wallet: string): Promise<{ funders: string[]; gasChecked: boolean }> {
  const who = wallet.toLowerCase();
  const funders = new Set<string>();
  const key = process.env.BLOCKSCOUT_KEY?.trim();
  if (key) {
    // Each payment token's first transfer in counts: a creator can fund a wallet with either.
    for (const { token } of TOKENS[chain]) {
      const from = firstSenderTo(who, await explorerList(chain, "tokentx", { address: who, contractaddress: token, offset: "25" }, key));
      if (from) funders.add(from);
    }
    const [plain, internal] = [await explorerList(chain, "txlist", { address: who, offset: "50" }, key), await explorerList(chain, "txlistinternal", { address: who, offset: "50" }, key)];
    const gas = [...plain, ...internal].sort((x, y) => Number(x.timeStamp ?? 0) - Number(y.timeStamp ?? 0));
    const from = firstSenderTo(who, gas, true);
    if (from) funders.add(from);
    return { funders: [...funders], gasChecked: true };
  }
  const latest = await clientFor(chain).getBlockNumber({ cacheTime: 0 });
  for (const token of TOKENS[chain]) {
    const first = await firstTransferIn(chain, token, who as Address, latest);
    if (first) funders.add(first.from);
  }
  return { funders: [...funders], gasChecked: false };
}

export type FundingSync = { looked: { payer: string; chain: PayChain; funders: number }[]; left: number; errors: string[] };

/**
 * Looks up the funders of payers that have none on file, newest payer first, until `budgetMs` is used up. A lookup
 * that fails is left for the next run, and nothing is stored for it, so a wallet is never filed as "nobody funded it"
 * because the chain couldn't be read. Gloam's vault is skipped: it pays for everyone who pays privately.
 */
export async function syncPayerFunding(budgetMs = 40_000): Promise<FundingSync> {
  const started = Date.now();
  const db = await getDb();
  const result = await db.execute<{ payer: string; chain: PayChain }>(sql`
    with paid as (
      select c.payer, case when c.rail = 'usdc_base' then 'base' else 'robinhood' end as chain, max(c.created_at) as last
      from gateway_calls c
      where c.settled and c.payer is not null and c.payer <> ${GLOAM_VAULT.toLowerCase()}
      group by 1, 2
    )
    select p.payer, p.chain from paid p
    left join payer_funding f on f.payer = p.payer and f.chain = p.chain
    where f.payer is null
    order by p.last desc`);
  const pending = "rows" in result ? result.rows : (result as unknown as { payer: string; chain: PayChain }[]);
  const out: FundingSync = { looked: [], left: pending.length, errors: [] };
  for (const { payer, chain } of pending) {
    if (Date.now() - started > budgetMs) break;
    try {
      const found = await findFunders(chain, payer);
      await db.insert(schema.payerFunding).values({ payer: payer.toLowerCase(), chain, funders: found.funders, gasChecked: found.gasChecked }).onConflictDoNothing();
      out.looked.push({ payer, chain, funders: found.funders.length });
      out.left--;
    } catch (e) {
      out.errors.push(`${payer} on ${chain}: ${e instanceof Error ? e.message.split("\n")[0].slice(0, 160) : String(e)}`);
      // The chain is refusing or slow: the rest would fail the same way.
      if (out.errors.length >= 2) break;
    }
  }
  return out;
}

/** Every payer's funders on file, by lowercased payer and chain. */
export async function fundersOnFile(): Promise<Map<string, Partial<Record<PayChain, string[]>>>> {
  const db = await getDb();
  const rows = await db.select({ payer: schema.payerFunding.payer, chain: schema.payerFunding.chain, funders: schema.payerFunding.funders }).from(schema.payerFunding);
  const out = new Map<string, Partial<Record<PayChain, string[]>>>();
  for (const r of rows) {
    const known = out.get(r.payer) ?? {};
    known[r.chain as PayChain] = r.funders;
    out.set(r.payer, known);
  }
  return out;
}

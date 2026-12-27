// Buyers & Sellers: who is buying and who is selling one token on Robinhood Chain over the last hour, 24 hours or 7
// days, read from the Smart Money index (_smindex.js, _smstore.js).
//
// A wallet is buying when its trades in the window left it with more of the token, selling when they left it with less,
// and in and out when the two sides are within 1% of each other. The lists are ranked by that net amount of tokens,
// never by gains, so NOT_EXEMPTED has no place here: a wallet the token's launch let in before everyone
// (_smlaunch.js) is marked instead, since its selling is what a buyer wants to see. Contracts (bots, vaults) are added
// up apart and never listed as buyers or sellers.
//
// The index reads trades against ETH, WETH, USDG and Robinhood's Stock Tokens. A launchpad token paired with anything
// else has trades it never sees, so such a token gets a refusal that names its pair, never "no trades". Trades against
// Stock Tokens are read since a later day than the others (stocks_since): for a token paired with one, that day is where
// the answer starts, so nothing claims to know who bought it first when that wasn't read.
//
// Trades are not the whole story: on Dec 19, 2026, 17 of the 18 wallets "buying" one new token had sent everything to
// one wallet, which sold it 17 minutes after the launch. So the answer also reads, in the same eth_call as the token's
// name, what the listed wallets, the biggest buyers and the first-hour buyers hold at the last block the index read,
// and says how much of what their trades left them with is gone (moved_away). It never says where it went: transfers
// aren't followed. A seller's sold_unbought_tokens is the other side of it, straight from the index.
//
// The index doesn't read every exchange. Checked Dec 27, 2026 on 22 busy tokens: 179 of the 199 biggest sellers looked as if
// they had sold tokens they never bought, and most had simply bought them in a pool it doesn't read, or before it started.
// So what depends on having seen everything (sold_unbought_tokens above 0, new_buyer true) is given only for a token read
// since its launch in every pool it has, and is null otherwise. coverage says how much of its trading is read (poolsRead).
//
// The only label is launch_insider. Nothing here says smart money, whale or bot: those come once they are checked.

import { parseAbi } from "viem";
import { multicall } from "./_chartindex.js";
import { FACTORY, FACTORY_V3, USDG, WETH } from "./_lib.js";
import { ETH, fetchPairs } from "./_pools.js";
import { smClient } from "./_smindex.js";
import { READ_EXCHANGES } from "./_smpools.js";
import { amount, eth, indexState, iso, readsNote, staleAnswer, stocksAmong, unpricedNote, usd } from "./_smprofile.js";
import { INSIDER_LAUNCHES } from "./_smstore.js";

export const WINDOWS = { "1h": 3_600, "24h": 86_400, "7d": 7 * 86_400 };
export const DEFAULT_WINDOW = "24h";
export const MAX_LISTED = 10;
/** A token's first hour: who bought in it is an early buyer. */
export const EARLY_SECONDS = 3_600;
/** How many of the biggest buyers, and of the biggest first-hour buyers, have their balance read. */
export const MAX_CHECKED = 200;
const MULTICALL3 = "0xca11bde05977b3631167028862be2a173976ca11";
const TOKEN_ABI = parseAbi([
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
  "function totalSupply() view returns (uint256)",
  "function balanceOf(address) view returns (uint256)",
]);

const low = (a) => String(a ?? "").toLowerCase();
const wholeOf = (v) => BigInt(String(v ?? 0).split(".")[0]);
const parsed = (v) => (typeof v === "string" ? JSON.parse(v) : v);
const share = (part, all) => (all > 0 ? Math.round((1000 * part) / all) / 10 : null);

/**
 * Which of a token's pools the index reads, from DexScreener's list (`pairs`, up to 30 pools): those against ETH, WETH, USDG
 * or a Stock Token (`stocks`, addresses) on Uniswap v4, and on the exchanges of _smpools.js when it reads them (`exchanges`). Returns { volume_percent, not_read }: the share of the listed pools'
 * last 24 hours of volume that is read (null when they had none), and the others by exchange, busiest first. Null when
 * DexScreener didn't answer: unknown, never "all read".
 */
export function poolsRead(pairs, token, stocks = new Set(), exchanges = false) {
  if (!Array.isArray(pairs)) return null;
  const others = new Map();
  let [all, read] = [0, 0];
  for (const p of pairs) {
    const sides = [p.baseToken?.address, p.quoteToken?.address].map(low);
    if (!sides.includes(token)) continue;
    const paid = sides[0] === token ? sides[1] : sides[0];
    const volume = Number(p.volume?.h24) || 0;
    all += volume;
    const version = (p.labels ?? []).find((l) => /^v\d+$/.test(l)) ?? null;
    // An exchange DexScreener has no name for comes with its factory's address.
    const exchange = [p.dexId, version].filter(Boolean).join(" ") || "unknown";
    if ((exchange === "uniswap v4" || (exchanges && READ_EXCHANGES.has(low(exchange)))) && (paid === ETH || paid === WETH || paid === USDG || stocks.has(paid))) {
      read += volume;
      continue;
    }
    const o = others.get(exchange) ?? { exchange, pools: 0, volume_24h_usd: 0 };
    others.set(exchange, { ...o, pools: o.pools + 1, volume_24h_usd: o.volume_24h_usd + volume });
  }
  return {
    volume_percent: share(read, all),
    not_read: [...others.values()].map((o) => ({ ...o, volume_24h_usd: usd(o.volume_24h_usd) })).sort((a, b) => b.volume_24h_usd - a.volume_24h_usd || b.pools - a.pools),
  };
}

/**
 * A token's symbol, decimals and total supply (a bigint), and what each of `wallets` holds of it (`held`, a Map of
 * address to bigint), in one eth_call through the index's own connection. Read at `block` when given, so balances match
 * the trades the index has read; at the newest block when that one can't be read (the public node keeps about 2 to 20
 * minutes of state, measured Dec 20, 2026), and `latest` says so. What can't be read is null, a wallet whose balance
 * can't be read is left out of `held`, and `held` is null when nothing could be. Never throws.
 */
export async function tokenFacts(token, wallets = [], block = null) {
  const contracts = [
    ...["symbol", "decimals", "totalSupply"].map((functionName) => ({ address: token, abi: TOKEN_ABI, functionName })),
    ...wallets.map((w) => ({ address: token, abi: TOKEN_ABI, functionName: "balanceOf", args: [w] })),
  ];
  // viem doesn't throw when the eth_call itself fails: it marks every read as failed. That is what "can't be read" is here.
  const read = async (blockNumber) => {
    const got = await smClient().multicall({ multicallAddress: MULTICALL3, batchSize: 1_000_000, allowFailure: true, contracts, ...(blockNumber === null ? {} : { blockNumber }) });
    if (got.every((r) => r.status !== "success")) throw new Error("unreadable");
    return got;
  };
  const began = Date.now();
  let got;
  let latest = block === null;
  try {
    got = await read(block === null ? null : BigInt(block));
  } catch {
    // A block the node no longer answers for: the newest one, unless the node itself is what is slow.
    try {
      if (block === null || Date.now() - began > 5_000) throw new Error("unreadable");
      got = await read(null);
      latest = true;
    } catch {
      return { symbol: null, decimals: null, supply: null, held: null, latest: false };
    }
  }
  const [symbol, decimals, supply, ...balances] = got.map((r) => (r.status === "success" ? r.result : null));
  const held = new Map();
  balances.forEach((b, i) => typeof b === "bigint" && held.set(low(wallets[i]), b));
  return {
    symbol: typeof symbol === "string" ? symbol : null,
    decimals: decimals === null ? null : Number(decimals),
    supply: typeof supply === "bigint" ? supply : null,
    held: wallets.length && !held.size ? null : held,
    latest,
  };
}

/** What a launchpad token trades against when it isn't ETH, WETH or USDG: { address, symbol }. Null when it is, when the
 * launchpad doesn't know the token, or when it can't be read. Never throws. */
export async function otherPair(token) {
  try {
    const listed = await multicall([FACTORY, FACTORY_V3].map((target) => ({ target, fn: "getLaunchedToken", args: [token] })), smClient());
    const launch = listed.find((l) => l?.exists);
    const pair = low(launch?.pairToken);
    if (!launch?.exists || /^0x0{40}$/.test(pair) || pair === WETH || pair === USDG) return null;
    const { symbol } = await tokenFacts(pair);
    return { address: pair, symbol };
  } catch {
    return null;
  }
}

/** The Stock Tokens a token trades against, { paired, also }. `paired`, { symbol }, is the one it is paired with: its
 * launchpad curve says so, or, for a token whose curve the index never saw trading, having traded against Stock Tokens and
 * nothing else. `also`, { symbol }, is one it trades against besides ETH or USDG. Null when there is none. */
async function stockPaired(db, state, token) {
  if (!state.stocks) return { paired: null, also: null };
  const quotes = (await db.query(`select quote from sm_venues where token = $1 and venue = 'curve'`, [token])).map((r) => r.quote);
  if (!quotes.length) quotes.push(...(await db.query(`select distinct quote from sm_trades where token = $1`, [token])).map((r) => r.quote));
  const stocks = await stocksAmong(db, state, quotes);
  const paired = quotes.length && quotes.every((q) => stocks.has(q)) ? stocks.get(quotes[0]) : null;
  return { paired, also: paired ? null : (stocks.values().next().value ?? null) };
}

const SUMS = (where) => `count(*) filter (where ${where})::int as trading,
  count(*) filter (where ${where} and direction = 1)::int as buying,
  count(*) filter (where ${where} and direction = -1)::int as selling,
  count(*) filter (where ${where} and direction = 0)::int as in_and_out,
  coalesce(sum(buys) filter (where ${where}), 0)::int as buys, coalesce(sum(sells) filter (where ${where}), 0)::int as sells,
  coalesce(sum(bought_usd) filter (where ${where}), 0) as bought_usd, coalesce(sum(sold_usd) filter (where ${where}), 0) as sold_usd,
  coalesce(sum(bought_eth) filter (where ${where}), 0) as bought_eth, coalesce(sum(sold_eth) filter (where ${where}), 0) as sold_eth,
  coalesce(sum(net_tokens) filter (where ${where}), 0)::text as net_tokens`;

const LISTED = `wallet, kind, buys, sells, bought_usd, sold_usd, bought_eth, sold_eth, net_tokens::text as net_tokens, first_trade, last_trade, new_buyer, exempted, insider,
  open_tokens::text as open, sold_unbought::text as sold_unbought`;

/** Everything the window says, in one pass over the token's trades. $1 the token, $2 the window's start, $3 how many to
 * list, $4 the launches that make a launch_insider, $5 how many buyers to have their balance read. `open` is what all
 * the trades the index saw left the wallet with, `sold_unbought` what it sold beyond them. */
const WINDOW_SQL = `
  with g as (
    select wallet, bool_and(trader_kind = 'contract') as is_contract,
      case when bool_or(trader_kind = 'smart_wallet') then 'smart_wallet' else max(trader_kind) end as kind,
      count(*) filter (where side = 1)::int as buys, count(*) filter (where side = -1)::int as sells,
      coalesce(sum(coalesce(wallet_amount, token_amount)) filter (where side = 1), 0) as bought_tokens,
      coalesce(sum(coalesce(wallet_amount, token_amount)) filter (where side = -1), 0) as sold_tokens,
      coalesce(sum(usd) filter (where side = 1), 0) as bought_usd, coalesce(sum(usd) filter (where side = -1), 0) as sold_usd,
      coalesce(sum(eth) filter (where side = 1), 0) as bought_eth, coalesce(sum(eth) filter (where side = -1), 0) as sold_eth,
      min(time) as first_trade, max(time) as last_trade
    from sm_trades where token = $1 and time >= $2 group by wallet
  ),
  insiders as (
    select account from sm_exemptions where chosen and account in (select wallet from g) group by account having count(*) >= $4
  ),
  w as materialized (
    select g.*, g.bought_tokens - g.sold_tokens as net_tokens,
      case when abs(g.bought_tokens - g.sold_tokens) * 100 <= greatest(g.bought_tokens, g.sold_tokens) then 0
        when g.bought_tokens > g.sold_tokens then 1 else -1 end as direction,
      coalesce(p.first_buy_time >= $2, false) as new_buyer,
      coalesce(p.open_tokens, 0) as open_tokens, coalesce(p.sold_unbought_tokens, 0) as sold_unbought,
      x.account is not null as exempted, i.account is not null as insider
    from g
      left join sm_positions p on p.wallet = g.wallet and p.token = $1
      left join sm_exemptions x on x.token = $1 and x.account = g.wallet
      left join insiders i on i.account = g.wallet
  )
  select
    (select row_to_json(a) from (select ${SUMS("not is_contract")}, count(*) filter (where not is_contract and new_buyer)::int as new_buyers from w) a) as wallets,
    (select row_to_json(a) from (select ${SUMS("is_contract")} from w) a) as contracts,
    (select row_to_json(a) from (select ${SUMS("exempted and not is_contract")} from w) a) as exempted,
    (select row_to_json(a) from (select ${SUMS("insider and not is_contract")} from w) a) as insiders,
    (select coalesce(json_agg(b), '[]'::json) from (select ${LISTED} from w where not is_contract and direction = 1 order by w.net_tokens desc, wallet limit $3) b) as buyers,
    (select coalesce(json_agg(s), '[]'::json) from (select ${LISTED} from w where not is_contract and direction = -1 order by w.net_tokens, wallet limit $3) s) as sellers,
    (select coalesce(json_agg(c), '[]'::json) from (select wallet, open_tokens::text as open from w where not is_contract and direction = 1 order by w.net_tokens desc, wallet limit $5) c) as buying`;

/**
 * Who bought and sold `token` (its address) in `window` (a key of WINDOWS) at `now` (ms). Returns { status, body }: 200
 * with the answer, 404 when the index has never seen the token trade (saying so when its pair is one the index doesn't
 * read, or reads only since a later day), 503 when the index hasn't run yet or is too far behind. `facts` and `pairOf` read
 * the chain, `pairsOf` DexScreener's list of the token's pools (stood in for by tests).
 */
export async function buyersAndSellers(db, token, { window = DEFAULT_WINDOW, now = Date.now(), facts = tokenFacts, pairOf = otherPair, pairsOf = fetchPairs } = {}) {
  const t = low(token);
  const state = await indexState(db);
  const stale = staleAnswer(state, now);
  if (stale) return stale;
  const listing = Promise.resolve(pairsOf(t)).catch(() => null); // asked alongside, never waited for on its own
  // Only while such trades are read since a later day than the others: a rebuilt index reads both since its first block.
  const { paired, also } = state.stocks > state.since ? await stockPaired(db, state, t) : { paired: null, also: null };
  const since = paired ? Math.max(state.since, state.stocks) : state.since;
  // The window ends at the last block the index has read, not now, so an hour is always a full hour.
  const from = Math.max(since, state.to - WINDOWS[window]);
  const fromHour = from - (from % 3600);

  const [[seen], [got], [hours], [launch], [{ n: unpriced, paid_out, received }]] = await Promise.all([
    db.query(`select exists (select 1 from sm_token_hourly where token = $1) or exists (select 1 from sm_positions where token = $1) as yes`, [t]),
    db.query(WINDOW_SQL, [t, from, MAX_LISTED, INSIDER_LAUNCHES, MAX_CHECKED]),
    db.query(
      `select coalesce(sum(volume_usd), 0) as volume, coalesce(sum(wallet_usd), 0) as wallets, coalesce(sum(contract_usd), 0) as contracts,
         coalesce(sum(unattributed_usd), 0) as nobody, coalesce(sum(trades), 0)::int as trades
       from sm_token_hourly where token = $1 and hour >= $2`,
      [t, fromHour],
    ),
    db.query(`select min(time) as time, min(tx) as tx, count(*) filter (where chosen)::int as chosen, count(*) filter (where not chosen)::int as own from sm_exemptions where token = $1`, [t]),
    db.query(
      `select count(*) filter (where usd is null)::int as n, coalesce(sum(token_amount) filter (where side = 1), 0) as paid_out,
         coalesce(sum(coalesce(wallet_amount, token_amount)) filter (where side = 1), 0) as received
       from sm_trades where token = $1 and time >= $2`,
      [t, from],
    ),
  ]);
  if (!seen.yes) {
    const pair = await pairOf(t);
    const stock = pair && (await stocksAmong(db, state, [pair.address])).get(pair.address);
    if (stock) {
      return {
        status: 404,
        body: {
          error: "no_trades",
          message: `This token trades against ${stock.symbol}, a Stock Token. The Smart Money index reads such trades since ${iso(state.stocks)} and hasn't seen this token trade since then.`,
          indexed_since: iso(state.stocks),
        },
      };
    }
    if (pair) {
      return {
        status: 404,
        body: {
          error: "pair_not_read",
          message: `This token trades against ${pair.symbol ?? pair.address}. The Smart Money index reads trades against ETH, WETH, USDG${state.stocks ? " and Robinhood's Stock Tokens" : ""} only, so it can't say who buys or sells it.`,
          pair: pair.address,
        },
      };
    }
    return { status: 404, body: { error: "no_trades", message: "The Smart Money index hasn't seen this token trade on Robinhood Chain. Check the address: it must be the token's contract.", indexed_since: iso(state.since) } };
  }

  // Who bought in the first hour, and what they did since. Only when the index was already running at the launch.
  const launchedAt = launch.time === null ? null : Number(launch.time);
  const early =
    launchedAt !== null && launchedAt >= since
      ? (
          await db.query(
            `select count(*)::int as wallets, count(*) filter (where open_tokens > 0)::int as still_open, count(*) filter (where open_tokens = 0)::int as sold_all,
               coalesce(sum(bought_tokens), 0)::text as bought, coalesce(sum(open_tokens), 0)::text as open,
               (select coalesce(json_agg(e), '[]'::json) from (
                  select wallet, open_tokens::text as open from sm_positions
                  where token = $1 and first_buy_time is not null and first_buy_time < $2 and open_tokens > 0 order by open_tokens desc, wallet limit $3) e) as open_wallets
             from sm_positions where token = $1 and first_buy_time is not null and first_buy_time < $2`,
            [t, launchedAt + EARLY_SECONDS, MAX_CHECKED],
          )
        )[0]
      : null;

  const keptOnBuys = Number(paid_out) > 0 ? Math.round((1 - Number(received) / Number(paid_out)) * 1_000) / 10 : 0;
  // Has everything this token traded been read? Only when its launch was, and every pool it has is one the index reads.
  const pairs = await listing;
  const quoted = await stocksAmong(db, state, [...new Set((pairs ?? []).flatMap((p) => [p.baseToken?.address, p.quoteToken?.address]).map(low))].filter((a) => a !== t));
  const pools = poolsRead(pairs, t, new Set(quoted.keys()), state.exchanges !== null);
  // Against a Stock Token trades are read since a later day, whatever else the token trades against.
  const allSince = also || quoted.size ? Math.max(since, state.stocks) : since;
  const unread = [
    ...(launchedAt === null ? ["its launch isn't among those the index has read"] : launchedAt < allSince ? [`it launched before ${iso(allSince)}, when the index began to read its trades`] : []),
    ...(pools === null ? ["the list of its pools couldn't be read"] : pools.not_read.length ? [`it also trades where the index doesn't read (${pools.not_read.slice(0, 3).map((o) => o.exchange).join(", ")})`] : []),
  ];
  const whole = !unread.length;

  // One read of the chain: the token, and the balance of every wallet named or counted below.
  const [buyers, sellers, buying] = [got.buyers, got.sellers, got.buying].map(parsed);
  const earlyOpen = early ? parsed(early.open_wallets) : [];
  const asked = [...new Set([...buyers, ...sellers, ...buying, ...earlyOpen].map((r) => r.wallet))];
  const { symbol, decimals, supply, held, latest } = await facts(t, asked, state.block);
  const ofSupply = (raw) => (supply ? Math.round((Number(wholeOf(raw)) / Number(supply)) * 1e5) / 1e3 : null);
  /** How much of what a wallet's trades left it with (`open`) it no longer holds: 0n when it holds it all, within 1%. */
  const gone = (open, has) => (has * 100n < wholeOf(open) * 99n ? wholeOf(open) - has : 0n);
  /** Of `rows` ({ wallet, open }), how many still hold what their trades left them with. Null when no balance was read. */
  const holding = (rows) => {
    if (!held) return null;
    const moved = rows.filter((r) => held.has(r.wallet)).map((r) => gone(r.open, held.get(r.wallet)));
    const tokens = moved.reduce((a, b) => a + b, 0n);
    return { checked: moved.length, holding: moved.filter((m) => m === 0n).length, moved_away: moved.filter((m) => m > 0n).length, tokens };
  };
  const sums = (r) => ({
    trading: r.trading,
    buying: r.buying,
    selling: r.selling,
    in_and_out: r.in_and_out,
    bought_usd: usd(r.bought_usd),
    sold_usd: usd(r.sold_usd),
    net_usd: usd(r.bought_usd - r.sold_usd),
    net_eth: eth(r.bought_eth - r.sold_eth),
    net_tokens: amount(r.net_tokens, decimals),
    net_percent_of_supply: ofSupply(r.net_tokens),
  });
  const heldBy = (r) => {
    const has = held?.get(r.wallet);
    if (has === undefined) return { holds_now: null, holds_percent_of_supply: null, moved_away_tokens: null };
    return { holds_now: amount(has, decimals), holds_percent_of_supply: ofSupply(has), moved_away_tokens: amount(gone(r.open, has), decimals) };
  };
  const listed = (r) => ({
    wallet: r.wallet,
    kind: r.kind,
    buys: r.buys,
    sells: r.sells,
    bought_usd: usd(r.bought_usd),
    sold_usd: usd(r.sold_usd),
    net_usd: usd(r.bought_usd - r.sold_usd),
    net_eth: eth(r.bought_eth - r.sold_eth),
    net_tokens: amount(r.net_tokens, decimals),
    net_percent_of_supply: ofSupply(r.net_tokens),
    first_trade: iso(r.first_trade),
    last_trade: iso(r.last_trade),
    // Null where the index can't know: an earlier buy may be one it never read. A false one is certain: it saw that buy.
    new_buyer: r.new_buyer && !whole ? null : r.new_buyer,
    exempted_at_launch: r.exempted,
    ...heldBy(r),
    // The same: "0" is certain (it saw every token bought), more than that only when it has read everything.
    sold_unbought_tokens: !whole && wholeOf(r.sold_unbought) > 0n ? null : amount(r.sold_unbought, decimals),
    // Null until the index has read its first launches: an empty list would be a guess.
    labels: state.launches && (r.insider ? ["launch_insider"] : []),
  });
  const [wallets, contracts, exempted, insiders] = [got.wallets, got.contracts, got.exempted, got.insiders].map(parsed);
  const volume = Number(hours.volume);
  const [buyersNow, earlyNow] = [holding(buying), early && holding(earlyOpen)];
  const short = state.to - from < WINDOWS[window];

  // Said first, not only in coverage: these lists can leave out most of who traded.
  const readPercent = pools ? pools.volume_percent : null;
  const partial = readPercent !== null && readPercent !== undefined && readPercent < 50;
  const body = {
    token: t,
    symbol,
    chain: "robinhood",
    ...(partial ? { warning: `Only ${readPercent}% of this token's trading in its pools' last 24 hours is read here, so most buyers and sellers may be missing from these lists. coverage.not_read says where the rest is.` } : {}),
    window: { asked: window, from: iso(from), to: iso(state.to) },
    indexed_since: iso(since),
    wallets: { ...sums(wallets), buys: wallets.buys, sells: wallets.sells, new_buyers: whole ? wallets.new_buyers : null },
    // Which block the balances below are from: the window's last one, or the chain's newest when that one couldn't be read.
    balances_at: held ? (latest ? "latest" : "window_to") : null,
    buyers_now: buyersNow && {
      checked: buyersNow.checked,
      holding: buyersNow.holding,
      moved_away: buyersNow.moved_away,
      moved_away_tokens: amount(buyersNow.tokens, decimals),
      moved_away_percent_of_supply: ofSupply(buyersNow.tokens),
    },
    top_buyers: buyers.map(listed),
    top_sellers: sellers.map(listed),
    by_label: state.launches && { launch_insider: sums(insiders) },
    launch:
      launchedAt === null
        ? null
        : {
            launched_at: iso(launchedAt),
            launch_tx: launch.tx,
            exempted_wallets: launch.chosen,
            own_wallets: launch.own,
            exempted_trading: sums(exempted),
            early_buyers: early && {
              wallets: early.wallets,
              still_open: early.still_open,
              sold_all: early.sold_all,
              bought_percent_of_supply: ofSupply(early.bought),
              still_open_percent_of_supply: ofSupply(early.open),
              checked: earlyNow ? earlyNow.checked : null,
              holding_now: earlyNow ? earlyNow.holding : null,
              moved_away: earlyNow ? earlyNow.moved_away : null,
              moved_away_percent_of_supply: earlyNow ? ofSupply(earlyNow.tokens) : null,
            },
          },
    contracts: sums(contracts),
    coverage: {
      from: iso(fromHour),
      volume_usd: usd(volume),
      trades: hours.trades,
      wallets_percent: share(Number(hours.wallets), volume),
      contracts_percent: share(Number(hours.contracts), volume),
      no_trader_percent: share(Number(hours.nobody), volume),
      // How much of the token's trading is read at all, and whether that goes back to its launch.
      volume_read_percent: pools && pools.volume_percent,
      not_read: pools && pools.not_read,
      whole_history: whole,
    },
    notes: [
      "A wallet is buying when its trades in the window left it with more of the token, selling when they left it with less, and in_and_out when both sides are within 1%. Lists are ranked by net tokens.",
      readsNote(state),
      ...(paired ? [`This token is paired with ${paired.symbol}, a Stock Token, so indexed_since here is the day such trades began to be read.`] : []),
      ...(also ? [`It also trades against ${also.symbol}, a Stock Token: those trades are read only since ${iso(state.stocks)}.`] : []),
      ...(unpriced ? [unpricedNote(unpriced, "in this window")] : []),
      ...(keptOnBuys >= 0.1 ? [`About ${keptOnBuys}% of what the pools paid out on buys didn't reach the buyers: the token's pool, or a router, keeps a part of each buy. Token amounts here are what the wallets got and gave.`] : []),
      "Trades are read, transfers aren't followed. new_buyer means the first buy the index saw by that wallet, since indexed_since.",
      ...(whole ? [] : [`new_buyer, new_buyers and sold_unbought_tokens are null where they can't be known: ${unread.join("; ")}. A wallet may have bought earlier, or there.`]),
      held
        ? `holds_now is a wallet's balance ${latest ? "at the chain's newest block (balances_at is latest: the one at window.to couldn't be read, so a trade made since then shows as a difference)" : "at window.to"}. moved_away is what its trades left it with and it no longer holds, beyond 1%: sent to another wallet, put in a contract, or sold in a pool that isn't read (coverage.not_read). Where it went isn't followed. buyers_now counts this for the ${buying.length < wallets.buying ? `${buying.length} biggest of the ${wallets.buying} wallets buying` : "wallets buying"}.`
        : "buyers_now and holds_now are null: the wallets' balances couldn't be read from the chain, so nothing here says whether buyers still hold what they bought.",
      "sold_unbought_tokens is what a wallet sold, since indexed_since, beyond what the index saw it buy: tokens that reached it another way, or were bought before indexed_since.",
      "coverage says who made the token's volume, counted by whole hours from coverage.from. no_trader_percent is volume the index couldn't tie to anyone. volume_read_percent is the share of its pools' last 24 hours of volume that the index reads, by DexScreener's figures for up to 30 pools; not_read lists the others.",
      ...(short ? ["The index is younger than the window asked for, so it covers the time since indexed_since."] : []),
      ...(wallets.trading + contracts.trading ? [] : ["No trades in this window. The token has traded before."]),
      ...(launchedAt === null
        ? ["launch is null: this token's launch isn't among those the index has read (the Robinhood Chain launchpad's, about the 30 days before indexed_since and all since)."]
        : [
            "exempted_wallets: the accounts this launch let buy before everyone, without the anti-snipe tax, beyond the launch's own people (own_wallets). exempted_trading is what both did in the window.",
            early
              ? `early_buyers bought in the first hour. still_open and sold_all go by their trades; holding_now and moved_away by the balance of the ${earlyOpen.length < early.still_open ? `${earlyOpen.length} biggest of them` : "still_open ones"}.`
              : "early_buyers is null: the token launched before the index started.",
          ]),
      "launch_insider (two launches or more chose to exempt the wallet) is the only label so far. Smart money, whale and others come later, once they have been checked.",
    ],
  };
  return { status: 200, body };
}

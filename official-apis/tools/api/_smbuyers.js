// Buyers & Sellers: who is buying and who is selling one token on Robinhood Chain over the last hour, 24 hours or 7
// days, read from the Smart Money index (_smindex.js, _smstore.js).
//
// A wallet is buying when its trades in the window left it with more of the token, selling when they left it with less,
// and in and out when the two sides are within 1% of each other. The lists are ranked by that net amount of tokens,
// never by gains, so NOT_EXEMPTED has no place here: a wallet the token's launch let in before everyone
// (_smlaunch.js) is marked instead, since its selling is what a buyer wants to see. Contracts (bots, vaults) are added
// up apart and never listed as buyers or sellers.
//
// The index reads trades against ETH, WETH and USDG only. A launchpad token paired with anything else (a Stock Token:
// 11 of 35 launches checked on Dec 19, 2026) has trades it never sees, so such a token gets a refusal that names its
// pair, never "no trades".
//
// The only label is launch_insider. Nothing here says smart money, whale or bot: those come once they are checked.

import { multicall } from "./_chartindex.js";
import { FACTORY, USDG, WETH } from "./_lib.js";
import { smClient } from "./_smindex.js";
import { amount, eth, indexState, iso, staleAnswer, usd } from "./_smprofile.js";
import { INSIDER_LAUNCHES } from "./_smstore.js";

export const WINDOWS = { "1h": 3_600, "24h": 86_400, "7d": 7 * 86_400 };
export const DEFAULT_WINDOW = "24h";
export const MAX_LISTED = 10;
/** A token's first hour: who bought in it is an early buyer. */
export const EARLY_SECONDS = 3_600;

const low = (a) => String(a ?? "").toLowerCase();
const whole = (v) => BigInt(String(v ?? 0).split(".")[0]);
const parsed = (v) => (typeof v === "string" ? JSON.parse(v) : v);
const share = (part, all) => (all > 0 ? Math.round((1000 * part) / all) / 10 : null);

/** A token's symbol, decimals and total supply (a bigint), in one call through the index's own connection. What can't
 * be read is null. Never throws. */
export async function tokenBasics(token) {
  try {
    const [symbol, decimals, supply] = await multicall(["symbol", "decimals", "totalSupply"].map((fn) => ({ target: token, fn })), smClient());
    return { symbol: typeof symbol === "string" ? symbol : null, decimals: decimals === null || decimals === undefined ? null : Number(decimals), supply: typeof supply === "bigint" ? supply : null };
  } catch {
    return { symbol: null, decimals: null, supply: null };
  }
}

/** What a launchpad token trades against when the index doesn't read it: { address, symbol }. Null when it does, when the
 * launchpad doesn't know the token, or when it can't be read. Never throws. */
export async function unreadPair(token) {
  try {
    const [launch] = await multicall([{ target: FACTORY, fn: "getLaunchedToken", args: [token] }], smClient());
    const pair = low(launch?.pairToken);
    if (!launch?.exists || /^0x0{40}$/.test(pair) || pair === WETH || pair === USDG) return null;
    const { symbol } = await tokenBasics(pair);
    return { address: pair, symbol };
  } catch {
    return null;
  }
}

const SUMS = (where) => `count(*) filter (where ${where})::int as trading,
  count(*) filter (where ${where} and direction = 1)::int as buying,
  count(*) filter (where ${where} and direction = -1)::int as selling,
  count(*) filter (where ${where} and direction = 0)::int as in_and_out,
  coalesce(sum(buys) filter (where ${where}), 0)::int as buys, coalesce(sum(sells) filter (where ${where}), 0)::int as sells,
  coalesce(sum(bought_usd) filter (where ${where}), 0) as bought_usd, coalesce(sum(sold_usd) filter (where ${where}), 0) as sold_usd,
  coalesce(sum(bought_eth) filter (where ${where}), 0) as bought_eth, coalesce(sum(sold_eth) filter (where ${where}), 0) as sold_eth,
  coalesce(sum(net_tokens) filter (where ${where}), 0)::text as net_tokens`;

const LISTED = `wallet, kind, buys, sells, bought_usd, sold_usd, bought_eth, sold_eth, net_tokens::text as net_tokens, first_trade, last_trade, new_buyer, exempted, insider`;

/** Everything the window says, in one pass over the token's trades. $1 the token, $2 the window's start, $3 how many to
 * list, $4 the launches that make a launch_insider. */
const WINDOW_SQL = `
  with g as (
    select wallet, bool_and(trader_kind = 'contract') as is_contract,
      case when bool_or(trader_kind = 'smart_wallet') then 'smart_wallet' else max(trader_kind) end as kind,
      count(*) filter (where side = 1)::int as buys, count(*) filter (where side = -1)::int as sells,
      coalesce(sum(token_amount) filter (where side = 1), 0) as bought_tokens, coalesce(sum(token_amount) filter (where side = -1), 0) as sold_tokens,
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
    (select coalesce(json_agg(s), '[]'::json) from (select ${LISTED} from w where not is_contract and direction = -1 order by w.net_tokens, wallet limit $3) s) as sellers`;

/**
 * Who bought and sold `token` (its address) in `window` (a key of WINDOWS) at `now` (ms). Returns { status, body }: 200
 * with the answer, 404 when the index has never seen the token trade (saying so when its pair is one the index doesn't
 * read), 503 when the index hasn't run yet or is too far behind. `basics` and `pairOf` read the chain (stood in for by
 * tests).
 */
export async function buyersAndSellers(db, token, { window = DEFAULT_WINDOW, now = Date.now(), basics = tokenBasics, pairOf = unreadPair } = {}) {
  const t = low(token);
  const state = await indexState(db);
  const stale = staleAnswer(state, now);
  if (stale) return stale;
  // The window ends at the last block the index has read, not now, so an hour is always a full hour.
  const from = Math.max(state.since, state.to - WINDOWS[window]);
  const fromHour = from - (from % 3600);

  const [[seen], [got], [hours], [launch]] = await Promise.all([
    db.query(`select exists (select 1 from sm_token_hourly where token = $1) or exists (select 1 from sm_positions where token = $1) as yes`, [t]),
    db.query(WINDOW_SQL, [t, from, MAX_LISTED, INSIDER_LAUNCHES]),
    db.query(
      `select coalesce(sum(volume_usd), 0) as volume, coalesce(sum(wallet_usd), 0) as wallets, coalesce(sum(contract_usd), 0) as contracts,
         coalesce(sum(unattributed_usd), 0) as nobody, coalesce(sum(trades), 0)::int as trades
       from sm_token_hourly where token = $1 and hour >= $2`,
      [t, fromHour],
    ),
    db.query(`select min(time) as time, min(tx) as tx, count(*) filter (where chosen)::int as chosen, count(*) filter (where not chosen)::int as own from sm_exemptions where token = $1`, [t]),
  ]);
  if (!seen.yes) {
    const pair = await pairOf(t);
    if (pair) {
      return {
        status: 404,
        body: {
          error: "pair_not_read",
          message: `This token trades against ${pair.symbol ?? pair.address}. The Smart Money index reads trades against ETH, WETH and USDG only, so it can't say who buys or sells it.`,
          pair: pair.address,
        },
      };
    }
    return { status: 404, body: { error: "no_trades", message: "The Smart Money index hasn't seen this token trade on Robinhood Chain. Check the address: it must be the token's contract.", indexed_since: iso(state.since) } };
  }

  // Who bought in the first hour, and what they did since. Only when the index was already running at the launch.
  const launchedAt = launch.time === null ? null : Number(launch.time);
  const early =
    launchedAt !== null && launchedAt >= state.since
      ? (
          await db.query(
            `select count(*)::int as wallets, count(*) filter (where open_tokens > 0)::int as still_open, count(*) filter (where open_tokens = 0)::int as sold_all,
               coalesce(sum(bought_tokens), 0)::text as bought, coalesce(sum(open_tokens), 0)::text as open
             from sm_positions where token = $1 and first_buy_time is not null and first_buy_time < $2`,
            [t, launchedAt + EARLY_SECONDS],
          )
        )[0]
      : null;

  const { symbol, decimals, supply } = await basics(t);
  const ofSupply = (raw) => (supply ? Math.round((Number(whole(raw)) / Number(supply)) * 1e5) / 1e3 : null);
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
    new_buyer: r.new_buyer,
    exempted_at_launch: r.exempted,
    // Null until the index has read its first launches: an empty list would be a guess.
    labels: state.launches && (r.insider ? ["launch_insider"] : []),
  });
  const [wallets, contracts, exempted, insiders] = [got.wallets, got.contracts, got.exempted, got.insiders].map(parsed);
  const volume = Number(hours.volume);
  const short = state.to - from < WINDOWS[window];

  const body = {
    token: t,
    symbol,
    chain: "robinhood",
    window: { asked: window, from: iso(from), to: iso(state.to) },
    indexed_since: iso(state.since),
    wallets: { ...sums(wallets), buys: wallets.buys, sells: wallets.sells, new_buyers: wallets.new_buyers },
    top_buyers: parsed(got.buyers).map(listed),
    top_sellers: parsed(got.sellers).map(listed),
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
    },
    notes: [
      "A wallet is buying when its trades in the window left it with more of the token, selling when they left it with less, and in_and_out when both sides are within 1%. Lists are ranked by net tokens.",
      "Only trades against ETH, WETH or USDG are read: a pool or curve against another token, such as a Stock Token, isn't in here.",
      "Trades only: tokens that arrived or left by plain transfer aren't seen. new_buyer means the first buy the index saw by that wallet, since indexed_since.",
      "coverage says who made the token's volume, counted by whole hours from coverage.from. no_trader_percent is volume the index couldn't tie to anyone.",
      ...(short ? ["The index is younger than the window asked for, so it covers the time since indexed_since."] : []),
      ...(wallets.trading + contracts.trading ? [] : ["No trades in this window. The token has traded before."]),
      ...(launchedAt === null
        ? ["launch is null: this token's launch isn't among those the index has read (the Robinhood Chain launchpad's, about the 30 days before indexed_since and all since)."]
        : [
            "exempted_wallets: the accounts this launch let buy before everyone, without the anti-snipe tax, beyond the launch's own people (own_wallets). exempted_trading is what both did in the window.",
            early ? "early_buyers bought in the first hour. still_open may include tokens moved to another wallet." : "early_buyers is null: the token launched before the index started.",
          ]),
      "launch_insider (two launches or more chose to exempt the wallet) is the only label so far. Smart money, whale and others come later, once they have been checked.",
    ],
  };
  return { status: 200, body };
}

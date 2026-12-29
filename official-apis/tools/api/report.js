// Official Autonomo API: Token Report, everything a buyer or a watcher needs on one token, in one call.
//
// GET /v1/report/<token address>?chain=robinhood|base&since=<unix seconds>   (header: x-api-key: <TOOLS_API_KEY>)
//
// Runs four official checks side by side, in this process (the same handlers their own routes answer with):
//   risk     Risk Checker: the score and the reasons behind it
//   holders  Holders & Bundles: concentration, wallets with a shared first funder (bundles) and what each group
//            holds, snipers and what they still hold
//   dev      Dev Wallet Tracker: what the creator holds, bought, sold and sent, and how their earlier launches ended.
//            With `since`, the creator's token moves after that time, so a watcher can compare two reports without
//            another call
//   site     Website Check, on the website the token lists on DexScreener, when it lists one, and Page Reader on the
//            same page with expect=<token>: anyone can fill in a DexScreener listing, so a copy of a token can list a
//            real project's site. A site that doesn't show the token's address raises a caution
// plus price, liquidity, 1 h and 24 h change and volume from the token's deepest DexScreener pool (for a Robinhood
// Chain token still on its bonding curve, the ETH in the curve), the trading cost (what buying $100 of the token and
// selling it straight back would lose, both run in a simulation, and how much of what comes back is other people's money) and a verdict: green, orange or red, with the
// three facts that matter most in one line. Beside them, HEY Research Lab's builder card: whether anyone is building the
// project behind the token, in HEY's own words and with its link (heyCard, builderOf). It never moves the light.
//
// The verdict starts from Safe Swap's thresholds (swap.js assessToken), so a token Safe Swap would block is red here.
// It is stricter than Safe Swap on what already happened: a price down 30% in a day, or a listed website that warns
// or doesn't show the token, turns the light orange on its own (lightOf). So does a launch that exempted wallets from
// its own anti-snipe tax when they used it (Holders reads the launch transaction); while they still hold 5% of the
// supply or more, the light is red. When Holders finds such wallets, or wallets bought together, the report points to
// Insider Check (insiderCheck), the paid API that asks who controls them and what else they launched.
// Like Safe Swap, it fails closed: when the risk, holders or dev check can't run, it answers 503 (the caller isn't
// charged) rather than a report with holes in it. The site, price, cost and builder blocks are best effort: null, with
// the reason.
//
// A report states facts and a light. It never says buy or sell.

import { isAddress } from "viem";
import { authorized, badChain, CHAINS, chainNotReady, chainReady, chainRequest, ethUsd, sendJson, USDG, waitUntil, WETH } from "./_lib.js";
import devHandler from "./dev.js";
import holdersHandler from "./holders.js";
import { dayOf, fetchPairs } from "./_pools.js";
import pageHandler from "./page.js";
import riskHandler from "./risk.js";
import { ownMoneyMostly, ownMoneyText, roundTrips, stuckText, TRAP_TEXT } from "./_roundtrip.js";
import siteHandler from "./site.js";
import { stockState } from "./_stockrules.js";
import { stockTokens } from "./_stocks.js";
import { assessToken, level } from "./swap.js";

// The gateway waits 25 s; past this the report answers 503 instead of timing out. The checks then carry on (waitUntil,
// up to the function's 60 s) and keep their results in their own caches (risk 5 minutes, holders and dev 10), so the
// same token asked again a minute later comes back quickly. Every report that isn't answered leaves one "report" line
// in the logs: which check was slow or failed, and how long each took.
export const REPORT_DEADLINE_MS = 21_000;
export const RETRY_SEC = 60;
const DEX_TIMEOUT_MS = 6_000;
// Page Reader gets this long to say whether the listed site shows the token; past it the answer is null, no caution.
// A page built by JavaScript can take longer than this to render, and is then null too.
export const PAGE_TIMEOUT_MS = 6_000;

// Report-only flags, on top of Safe Swap's. Each is a caution.
export const THIN_EXIT_USD = 1_000; // what a seller could get out of the pool, in dollars
export const CRASH_24H_PERCENT = -30;
// The trading cost: what buying this many dollars of the token and selling it straight back would lose, and how much of what comes back is
// other people's money (_roundtrip.js). Measured beside the checks and best effort: past this wait the report goes out without it. Measured
// for a small trade too, since a pool can have money enough for $10 and not for $100.
export const COST_USD = 100;
export const SMALL_COST_USD = 10;
export const COST_TIMEOUT_MS = 15_000; // the run gets 11 s of it, then the quotes that stand in for it
const COST_CACHE_MS = 60_000;
const SHOWN_HOLDERS = 10;

export const DISCLAIMER = "Data, not financial advice. Do your own research.";

// These cautions turn the light orange on their own: each is something that already happened to the token, or to the
// website it lists, or says that a buy would get its own money back and little else, that a sale fails, or that a heavy loss
// can't be ruled out. The softer ones
// (thin liquidity, the holders, the age, the round trip) say what could happen, and one of them alone keeps the light green,
// as in Safe Swap.
export const HARD_CAUTIONS = new Set(["price_crash", "site_warning", "site_does_not_show_token", "launch_exempted_wallets", "exit_money", "exit_money_at_size", "sale_reverts", "sale_reverts_at_size", "main_pool_refuses", "round_trip_at_size", "round_trip_unsure"]);

// Wallets the launch exempted from its own anti-snipe tax bought before everyone, without paying it. Holding this
// share of the supply or more, they can still sell it into the buyers who paid: the light is red.
export const EXEMPT_HOLD_BLOCK_PERCENT = 5;
// Where an agent asks the deeper question: who is behind those wallets, and what else they launched.
export const INSIDER_CHECK_URL = "https://autonomo.fun/x/insider-check/insider/";

/** The light for a list of flags: any block is red; one hard caution, or two cautions of any kind, is orange. */
export function lightOf(flags) {
  if (flags.some((f) => f.level === "block")) return "red";
  const cautions = flags.filter((f) => f.level === "caution");
  return cautions.length >= 2 || cautions.some((f) => HARD_CAUTIONS.has(f.code)) ? "orange" : "green";
}

const OUTGOING = new Set(["sold", "sent", "pooled", "burned", "locked"]);
const STABLE_QUOTES = new Set([USDG, "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913"]); // USDG, USDC on Base
const ETH_QUOTES = new Set(["0x0000000000000000000000000000000000000000", WETH, "0x4200000000000000000000000000000000000006"]);

const low = (v) => String(v ?? "").toLowerCase();
const num = (v) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

/** Calls one of the other handlers in this process and resolves with what it answered: { status, body }. */
export function run(handler, query) {
  return new Promise((resolve, reject) => {
    let status = 200;
    const res = {
      setHeader() {},
      status(code) {
        status = code;
        return res;
      },
      json(body) {
        resolve({ status, body });
        return res;
      },
    };
    const req = { method: "GET", query, headers: { "x-api-key": process.env.TOOLS_API_KEY ?? "" } };
    Promise.resolve(handler(req, res)).catch(reject);
  });
}

// ---------------------------------------------------------------- DexScreener

/** The token's pools on DexScreener, deepest first, with the website and socials its team listed. Null when
 * DexScreener doesn't answer; an empty list when it has no pool for the token. */
export async function dexPairs(chainKey, token, fetcher = fetch) {
  try {
    const res = await fetcher(`https://api.dexscreener.com/tokens/v1/${chainKey}/${token}`, {
      signal: AbortSignal.timeout(DEX_TIMEOUT_MS),
      headers: { accept: "application/json" },
    });
    if (!res.ok) return null;
    const pairs = await res.json();
    return Array.isArray(pairs) ? pairs.filter((p) => low(p.baseToken?.address) === token) : null;
  } catch {
    return null;
  }
}

/** The first website a token's DexScreener listing gives, when it's a web address. */
export function websiteOf(pairs) {
  for (const p of pairs ?? []) {
    for (const w of p.info?.websites ?? []) {
      try {
        const url = new URL(String(w.url ?? ""));
        if (url.protocol === "https:" || url.protocol === "http:") return url.href;
      } catch {}
    }
  }
  return null;
}

/**
 * Whether the listed website shows the token's address, from Page Reader's answer with expect=<token>: true, false, or
 * null when the page couldn't be read, or needed JavaScript that couldn't run in time (it may show the address then).
 */
export function showsTokenOf(page) {
  if (page?.status !== 200 || !page.body?.expected) return null;
  if (page.body.expected.found) return true;
  const r = page.body.rendering;
  if (r?.needsJavaScript && !r?.rendered) return null;
  return false;
}

/** Price, liquidity and change from the deepest pool, and the day's volume and trades from all of them (`every`); for a token still on its curve, the ETH the curve holds. */
export function priceBlock({ pairs, every = null, risk, ethPrice }) {
  const market = risk?.status === 200 ? risk.body.market ?? {} : {};
  const sorted = [...(pairs ?? [])].sort((a, b) => (num(b.liquidity?.usd) ?? 0) - (num(a.liquidity?.usd) ?? 0));
  const main = sorted[0];
  if (main) {
    const day = dayOf(every, pairs, low(main.baseToken?.address));
    const quote = low(main.quoteToken?.address);
    const quoteAmount = num(main.liquidity?.quote);
    const exit =
      quoteAmount === null ? null : STABLE_QUOTES.has(quote) ? quoteAmount : ETH_QUOTES.has(quote) && ethPrice ? quoteAmount * ethPrice : null;
    return {
      usd: num(main.priceUsd) ?? num(market.priceUsd),
      marketCapUsd: num(main.marketCap) ?? num(main.fdv) ?? num(market.marketCapUsd),
      liquidityUsd: num(main.liquidity?.usd),
      exitLiquidityUsd: exit,
      change1hPercent: num(main.priceChange?.h1),
      change24hPercent: num(main.priceChange?.h24),
      // Every listed pool's, added up; the price, the change and the liquidity are the deepest pool's.
      volume24hUsd: day.volumeUsd,
      trades24h: day.buys === null && day.sells === null ? null : { buys: day.buys, sells: day.sells },
      volumeFrom: day.from,
      venue: `${main.dexId ?? "dex"}${main.labels?.length ? ` ${main.labels.join(" ")}` : ""}`,
      pool: low(main.pairAddress) || null,
      pools: Math.max(day.pools, sorted.length),
      from: "DexScreener",
      url: main.url ?? null,
    };
  }
  // Still on the bonding curve (no pool yet): the curve's own ETH is what a seller can get out.
  const curveEth = num(market.curveProgress?.netEth);
  if (market.graduated === false && curveEth !== null && ethPrice) {
    return {
      usd: num(market.priceUsd),
      marketCapUsd: num(market.marketCapUsd),
      liquidityUsd: curveEth * ethPrice,
      exitLiquidityUsd: curveEth * ethPrice,
      change1hPercent: null,
      change24hPercent: null,
      volume24hUsd: null,
      trades24h: null,
      venue: "bonding curve",
      pool: null,
      pools: 0,
      from: "the launchpad's bonding curve",
      curvePercent: num(market.curveProgress?.percent),
      url: null,
    };
  }
  if (num(market.priceUsd) === null) return null;
  return {
    usd: num(market.priceUsd),
    marketCapUsd: num(market.marketCapUsd),
    liquidityUsd: null,
    exitLiquidityUsd: null,
    change1hPercent: null,
    change24hPercent: null,
    volume24hUsd: null,
    trades24h: null,
    venue: market.priceSource ?? null,
    pool: null,
    pools: 0,
    from: "Risk Checker (no DexScreener pool)",
    url: null,
  };
}

// ---------------------------------------------------------------- HEY Research Lab's builder card

// HEY Research Lab says whether anyone is building the project behind a token: its status, its latest meaningful ship and
// how many in 30 days, each with a link to the evidence. Their rules, kept here (heyresearch.xyz/developers/partners):
// always link `project_link`, print their status words and never a word of our own, a null count is "not measured"
// and never 0, a project that names another contract is the project's activity and not this token's, keep an answer
// 60 s at most, and print nothing on a failure. It is never a verdict: the block sits beside the checks and moves
// neither the light nor any flag, and HEY's name goes on this block only: HEY doesn't label wallets or judge risk.
export const HEY_NAME = "HEY Research Lab";
export const HEY_URL = "https://heyresearch.xyz/api/v1/builder";
export const HEY_INTEGRATION = "autonomo-token-report/1.0";
export const HEY_TIMEOUT_MS = 4_000;
const HEY_CACHE_MS = 60_000;
const HEY_HOST = "heyresearch.xyz";
const HEY_TEXT_MAX = 300;
const heyCards = new Map(); // chain:token -> { at, value }

/** One line of HEY's text: no control or direction characters, at most 300 characters (a longer one ends in "…"). Null
 * when it's empty. */
const heyText = (v) => {
  if (typeof v !== "string") return null;
  const s = v.replace(/[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]+/g, " ").replace(/\s+/g, " ").trim();
  if (!s) return null;
  return s.length > HEY_TEXT_MAX ? `${s.slice(0, HEY_TEXT_MAX - 1).trimEnd()}…` : s;
};

/** A link HEY gives, kept only when it is an https address on heyresearch.xyz. */
const heyLink = (v) => {
  try {
    const url = new URL(String(v ?? ""));
    return url.protocol === "https:" && (url.hostname === HEY_HOST || url.hostname.endsWith(`.${HEY_HOST}`)) ? url.href : null;
  } catch {
    return null;
  }
};

/**
 * The page for a piece of HEY's evidence (heyresearch.xyz/evidence/ship:…), never the JSON under /api/evidence: from
 * its evidence_id, else from the /api/evidence link. It carries the project link's utm tags, as HEY's own evidence
 * links do. Null when neither gives an id.
 */
const heyEvidencePage = (item, projectLink) => {
  let id = typeof item?.evidence_id === "string" ? item.evidence_id : null;
  if (!id) {
    const api = heyLink(item?.url);
    const m = api && new URL(api).pathname.match(/^\/api\/evidence\/([^/]+)$/);
    try {
      id = m ? decodeURIComponent(m[1]) : null;
    } catch {
      id = null;
    }
  }
  if (!id || !/^[a-z_]+:[A-Za-z0-9-]+$/.test(id)) return null;
  const page = new URL(`/evidence/${id}`, `https://${HEY_HOST}`);
  page.search = new URL(projectLink).search;
  return page.href;
};

/** A HEY link meant for people: on heyresearch.xyz and not under /api (that answers JSON). */
const heyPage = (v) => {
  const link = heyLink(v);
  return link && !new URL(link).pathname.startsWith("/api/") ? link : null;
};

const heyTime = (v) => (typeof v === "string" && Number.isFinite(Date.parse(v)) ? new Date(Date.parse(v)).toISOString() : null);

/**
 * HEY's card for a token: { card } on a 200, { notFound: true } when HEY has published no project for it, null when it
 * didn't answer in time or answered with an error. Kept a minute per token; a failure isn't kept.
 */
export async function heyCard(chainKey, token, fetcher = fetch, now = Date.now()) {
  const chainId = CHAINS[chainKey]?.id;
  if (!chainId) return null;
  const key = `${chainKey}:${token}`;
  const hit = heyCards.get(key);
  if (hit && now - hit.at < HEY_CACHE_MS) return hit.value;
  const headers = { accept: "application/json", "x-hey-integration": HEY_INTEGRATION };
  const partnerKey = process.env.HEY_PARTNER_KEY?.trim();
  if (partnerKey) headers.authorization = `Bearer ${partnerKey}`;
  let value = null;
  try {
    const res = await fetcher(`${HEY_URL}?chain=${chainId}&token=${token}`, { headers, signal: AbortSignal.timeout(HEY_TIMEOUT_MS) });
    if (res.status === 404) value = { notFound: true };
    else if (res.ok) {
      const card = await res.json();
      if (card && typeof card === "object" && heyLink(card.project_link)) value = { card };
    } else console.error("hey", res.status);
  } catch (e) {
    console.error("hey", e?.message);
  }
  if (value) {
    if (heyCards.size > 2000) heyCards.clear();
    heyCards.set(key, { at: now, value });
  }
  return value;
}

/** The report's builder block from HEY's answer, or null and the reason. HEY's words, never ours. */
export function builderOf(hey) {
  if (hey?.notFound) return { builder: null, builderNote: `${HEY_NAME} has no project page for this token.` };
  const c = hey?.card;
  const link = heyLink(c?.project_link);
  if (!c || !link) return { builder: null, builderNote: `${HEY_NAME} couldn't be read this time.` };
  // The project's own site names another contract: its building is the project's, never this token's.
  const own = c.activity_applies_to_token !== false;
  const ship = c.latest_meaningful_ship;
  const change = c.latest_change;
  const changeAt = heyTime(change?.occurred_at) ?? heyTime(change?.detected_at);
  return {
    builder: {
      source: HEY_NAME,
      project: heyText(c.hey_project_name),
      status: heyText(c.hey_status_label),
      statusHelp: heyText(c.hey_status_help),
      // False: HEY didn't measure the building, so the status is unknown, not a finding.
      measured: c.activity_measured === true && !c.hey_status_withheld,
      verifiedBuilder: c.shows_verified_builder === true,
      appliesToToken: own,
      tokenCheck: heyText(c.token_verification_label),
      ...(own
        ? {
            latestShip: ship && heyText(ship.title) ? { title: heyText(ship.title), at: heyTime(ship.timestamp), evidence: heyPage(ship.evidence_link) ?? heyEvidencePage(ship, link) } : null,
            // Null: not measured. Never 0.
            ships30d: typeof c.meaningful_ships_30d === "number" ? c.meaningful_ships_30d : null,
            latestChange:
              change && heyText(change.summary) && changeAt
                ? { summary: heyText(change.summary), at: changeAt, observed: !heyTime(change.occurred_at), evidence: heyEvidencePage(change, link) }
                : null,
          }
        : { note: "The project names another contract, so this research is about the project, not this token." }),
      scoredAt: heyTime(c.as_of),
      link,
      disclaimer: heyText(c.disclaimer) ?? "HEY reports what a team shipped. It is not a rating and says nothing about what a token will do.",
    },
    builderNote: null,
  };
}

// ---------------------------------------------------------------- the report

const usd = (v) =>
  v >= 1e6 ? `$${(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `$${(v / 1e3).toFixed(1)}k` : `$${v >= 1 ? Math.round(v) : v.toFixed(2)}`;
const pct = (v) => `${Number(v).toFixed(1)}%`;

function ageText(hours) {
  if (hours < 1) return "less than an hour";
  if (hours < 48) return `${Math.floor(hours)} hour${Math.floor(hours) === 1 ? "" : "s"}`;
  return `${Math.floor(hours / 24)} days`;
}

const exitFrom = (price) => (price.venue === "bonding curve" ? "its bonding curve" : "the pool");

/** Plain facts that fill the verdict line when fewer than three flags were raised. A fact a flag already states
 * (`said`: the flags' codes) is left out, so the line never gives the same number twice. */
function plainFacts({ price, holders, dev, ageHours, said = new Set() }) {
  const facts = [];
  if (price?.exitLiquidityUsd !== null && price?.exitLiquidityUsd !== undefined && !said.has("thin_liquidity")) facts.push(`A seller can get about ${usd(price.exitLiquidityUsd)} out of ${exitFrom(price)}.`);
  if (holders && !said.has("whale") && !said.has("concentrated")) facts.push(`The largest wallet holds ${pct(holders.largestWalletPercent)} and the top 10 hold ${pct(holders.top10WalletsPercent)}.`);
  if (dev && !said.has("dev_moved_tokens")) facts.push(`The creator holds ${pct(dev.holdsPercent)} and has sold ${pct(dev.soldPercent)}.`);
  if (holders?.count !== null && holders?.count !== undefined && !said.has("few_holders")) facts.push(`${holders.count.toLocaleString("en-US")} holders.`);
  if (ageHours !== null && !said.has("very_new")) facts.push(`Launched ${ageText(ageHours)} ago.`);
  return facts;
}

/** The creator's token moves after `since` (unix seconds), from the moves Dev Wallet Tracker lists (its newest 50). */
export function movesSince(devBody, since) {
  const list = devBody?.tokenMoves?.list ?? [];
  const from = since * 1000;
  const after = list.filter((m) => Date.parse(m.time) >= from);
  const out = after.filter((m) => OUTGOING.has(m.type));
  const sum = (type) => after.filter((m) => m.type === type).reduce((s, m) => s + (m.percent ?? 0), 0);
  // The list keeps the newest moves only: when it's full and its oldest is still after `since`, some may be missing.
  const oldest = Math.min(...list.map((m) => Date.parse(m.time)).filter(Number.isFinite));
  const complete = list.length < (devBody?.tokenMoves?.count ?? 0) ? oldest < from : true;
  return {
    since: new Date(from).toISOString(),
    outPercent: out.reduce((s, m) => s + (m.percent ?? 0), 0),
    soldPercent: sum("sold"),
    sentPercent: sum("sent"),
    boughtPercent: sum("bought"),
    moves: after,
    complete,
  };
}

const cents = (n) => (typeof n === "number" ? Number(n.toFixed(2)) : null);

/** One size's round trip as the answer shows it, or null when it wasn't measured. */
function sizeRow(usdIn, c) {
  if (!c || c.from === undefined) return null;
  const percent = cents(c.percent);
  return {
    usd: usdIn,
    roundTripLossPercent: percent,
    roundTripLossUsd: percent === null ? null : cents((usdIn * percent) / 100),
    ...(percent === null && c.upTo !== undefined ? { roundTripLossAtMostPercent: cents(c.upTo) } : {}),
    exitMoneyUsd: cents(c.othersUsd),
    ...(c.noRoute ? { noRoute: c.noRoute } : {}),
    ...(c.buyReverts !== undefined ? { reverts: "buy" } : c.stuck ? { reverts: "sell" } : {}),
  };
}

/** Why a size has no loss of its own, in a few words. */
function whyNot(c) {
  if (!c || c.from === undefined) return "it couldn't be measured this time";
  if (c.noRoute) return `KyberSwap has no route to ${c.noRoute === "sell" ? "sell it back" : "buy it"}`;
  if (c.buyReverts !== undefined) return `the buy reverts when it is run${c.buyReverts ? ` (${c.buyReverts.replace(/\.$/, "")})` : ""}`;
  if (c.stuck?.curveDone) return "it would take the last tokens of the launch curve, where selling stops until its Uniswap pool opens";
  if (c.stuck) return "selling it right back reverts when it is run";
  return `the most it can lose is ${pct(c.upTo)}. That comes from quotes, which don't count the buyer's own money in the pool`;
}

/**
 * The cost block from the measured round trips (measureCost: the one for COST_USD, with the one for SMALL_COST_USD as `small` and the time as
 * `at`), or null and the reason. What a round trip loses depends on its size: `forUsd` says which one the block's own figures are for,
 * COST_USD unless only the small one could be measured, and `sizes` has both. `exitMoneyUsd` is another question: what the same tokens would
 * have sold for before the buy, so out of other people's money.
 */
export function costOf(cost, price = null) {
  const small = cost?.small ?? null;
  const sizes = [sizeRow(SMALL_COST_USD, small), sizeRow(COST_USD, cost)].filter(Boolean);
  const shown = sizes.findLast((r) => r.roundTripLossPercent !== null) ?? sizes.findLast((r) => r.roundTripLossAtMostPercent !== undefined);
  if (shown) {
    const from = shown.usd === COST_USD ? cost : small;
    const block = {
      forUsd: shown.usd,
      roundTripLossPercent: shown.roundTripLossPercent,
      roundTripLossUsd: shown.roundTripLossUsd,
      ...(shown.roundTripLossAtMostPercent !== undefined ? { roundTripLossAtMostPercent: shown.roundTripLossAtMostPercent } : {}),
      exitMoneyUsd: shown.exitMoneyUsd,
      poolMoneyUsd: cents(from.poolUsd),
      sizes,
      paidIn: from.paidIn ?? null,
      source: from.from === "run" ? "simulation" : "KyberSwap",
      measuredAt: new Date(cost.at ?? Date.now()).toISOString(),
    };
    if (shown.usd !== COST_USD) return { cost: block, costNote: `The figures are for ${usd(SMALL_COST_USD)}. For ${usd(COST_USD)}, ${whyNot(cost)}.` };
    return { cost: block, costNote: shown.roundTripLossPercent === null ? `For ${usd(COST_USD)}, ${whyNot(cost)}.` : null };
  }
  if (!sizes.length) return { cost: null, costNote: "The trading cost couldn't be measured this time." };
  const from = sizeRow(COST_USD, cost) ? cost : small;
  const curve = from.noRoute === "buy" && price?.venue === "bonding curve" ? " The token is still on its bonding curve." : "";
  return { cost: null, costNote: `What a round trip loses isn't known: for ${usd(from === small ? SMALL_COST_USD : COST_USD)}, ${whyNot(from)}.${curve}` };
}

/**
 * The flags of the round trips: whether the sale works, what it loses, and with whose money. When only the size stands in the way, that is
 * said instead: a small trade that gets out shows the token can be sold. Pure.
 */
export function costFlags(cost) {
  const large = cost?.from === undefined ? null : cost;
  const small = cost?.small ?? null;
  const flags = [];
  const flag = (level, code, message) => flags.push({ level, code, message });
  const buy = (dollars) => `a ${usd(dollars)} buy`;
  const lossText = (percent, dollars) => `Buying ${usd(dollars)} of it and selling right away would lose about ${pct(percent)}`;
  const smallOut = typeof small?.percent === "number" && level(small.percent, "roundTripLoss") !== "block";

  // A sale that was run and failed. The launch curve's last tokens are no sign against the token: the note says it.
  const [stuck, at] = small?.stuck && !small.stuck.curveDone ? [small.stuck, SMALL_COST_USD] : large?.stuck && !large.stuck.curveDone ? [large.stuck, COST_USD] : [null, null];
  if (stuck?.sure && at === COST_USD && smallOut) flag("caution", "sale_reverts_at_size", `Selling ${buy(COST_USD)} right back reverts, and ${buy(SMALL_COST_USD)} gets out: the token or its pool may limit how much is sold at once.${stuck.reason ? ` ${stuck.reason}` : ""}`);
  else if (stuck) flag(stuck.sure ? "block" : "caution", "sale_reverts", stuckText(stuck, buy(at)));
  if (!stuck && (small?.trap || large?.trap)) flag("caution", "main_pool_refuses", TRAP_TEXT);

  // Only quotes, and none of them finds a way out: that may be the token, and nothing here says otherwise.
  const noWay = large?.noRoute === "sell" && (small === null || small.noRoute === "sell");
  if (noWay) flag("block", "no_sell_route", `No route to sell this token back, for ${usd(COST_USD)}${small ? ` or for ${usd(SMALL_COST_USD)}` : ", and a smaller sale couldn't be tried"}, and a sale couldn't be run: you might not be able to get out.`);

  // What it loses, the buyer's own money counted: fees and a tax, whatever the size.
  const [percent, dollars] = typeof large?.percent === "number" ? [large.percent, COST_USD] : typeof small?.percent === "number" ? [small.percent, SMALL_COST_USD] : [null, null];
  const lvl = level(percent, "roundTripLoss");
  if (lvl) {
    const sized = lvl === "block" && dollars === COST_USD && smallOut;
    flag(sized ? "caution" : lvl, sized ? "round_trip_at_size" : "round_trip", `${lossText(percent, dollars)} (tax and fees)${sized ? `, and with ${usd(SMALL_COST_USD)} about ${pct(small.percent)}` : ""}.`);
  }

  // Whose money comes back. For the small trade already, or for the larger one only.
  if (!noWay && ownMoneyMostly(small)) flag("caution", "exit_money", ownMoneyText(small, `even ${buy(SMALL_COST_USD)}`));
  else if (!noWay && ownMoneyMostly(large)) flag("caution", small ? "exit_money_at_size" : "exit_money", ownMoneyText(large, buy(COST_USD)));
  else if (percent === null) {
    // Only the most it can be is known. Where a loss that size would block, not knowing turns the light on its own.
    const [most, of] = large?.upTo ? [large.upTo, COST_USD] : [small?.upTo, SMALL_COST_USD];
    const heavy = level(most, "roundTripLoss") === "block";
    if (most) flag("caution", heavy ? "round_trip_unsure" : "round_trip", `Buying ${usd(of)} of it and selling right away could lose up to about ${pct(most)}. The sale couldn't be run, so this comes from quotes, which don't count the buyer's own money in the pool.`);
  }
  return flags;
}

/**
 * The report from the four checks' answers ({ status, body } each, site may be null), the DexScreener pools, the
 * ETH price, the measured round trip (null when it couldn't be measured) and HEY Research Lab's card (heyCard's answer). Returns { status, body }, or
 * { status: 503, retry } when a check couldn't run.
 */
export function buildReport({ token, risk, holders, dev, site, siteUrl, page = null, pairs, every = null, ethPrice, cost = null, hey = null, since = null, stocks = null, stockNow = null, now = Date.now() }) {
  const assessed = assessToken({ holders, dev, risk }, now, stocks);
  if (assessed.notFound) return { status: 404, body: { error: "not_found", message: holders.body?.message ?? "No token found at this address." } };
  if (assessed.failed) {
    return {
      status: 503,
      retry: true,
      failed: assessed.failed,
      body: { error: "checks_failed", message: `The ${assessed.failed} check couldn't run right now, and a report isn't sent with holes in it. Try again in a minute.`, retry_after_seconds: RETRY_SEC },
    };
  }

  const chainKey = holders.body.chain ?? "robinhood";
  const r = risk.status === 200 ? risk.body : null;
  const h = holders.body;
  const d = dev.status === 200 ? dev.body : null;
  const launchedAt = r?.launch?.launchedAt ?? d?.creator?.launchedAt ?? null;
  const launched = Date.parse(launchedAt ?? "");
  const ageHours = Number.isFinite(launched) ? Math.max(0, (now - launched) / 3_600_000) : null;

  const price = priceBlock({ pairs, every, risk, ethPrice });
  const exempted = h.launchExemptions ?? null;
  const holdersBlock = {
    count: num(h.token?.holders),
    ...h.summary,
    top: (h.topHolders ?? [])
      .slice(0, SHOWN_HOLDERS)
      .map(({ address, name, percent, kind, isCreator, exemptedAtLaunch }) => ({ address, name, percent, kind, ...(isCreator ? { isCreator } : {}), ...(exemptedAtLaunch ? { exemptedAtLaunch } : {}) })),
    bundles: (h.linkedGroups ?? []).map((g) => ({
      funder: g.funder,
      funderIsCreator: g.funderIsCreator,
      percent: g.percent,
      wallets: g.wallets.map((w) => ({ address: w.address, percent: w.percent })),
    })),
    snipers: h.snipers ? { count: h.snipers.count, boughtPercent: h.snipers.boughtPercent, stillHoldPercent: h.snipers.stillHoldPercent } : null,
    sameBlockBuys: (h.sameBlockBuyers ?? []).length,
    // The wallets the launch exempted from its anti-snipe tax beyond its own plumbing, and the ones that used it. Null
    // when there was no launch to read (Base, a token not launched on the launchpad) or its transaction couldn't be read.
    exemptedAtLaunch: exempted ? { wallets: exempted.wallets.length, used: exempted.used, boughtPercent: exempted.boughtPercent, ...(exempted.boughtInLaunchTxPercent ? { boughtInLaunchTxPercent: exempted.boughtInLaunchTxPercent } : {}), holdPercent: exempted.holdPercent } : null,
    flags: h.flags ?? [],
  };
  const devBlock = d && {
    creator: d.creator?.address ?? null,
    ...d.supply,
    // The creator's time locks as the lockers report them: what is still locked and until when. Null when none.
    locks: d.locks ?? null,
    otherLaunches: d.otherLaunches?.count ?? null,
    earlierLaunches: d.otherLaunches?.outcomes ?? null,
    flags: d.flags ?? [],
    ...(since !== null ? { movesSince: movesSince(d, since) } : {}),
  };
  const siteOk = site?.status === 200 ? site.body : null;
  const showsToken = siteUrl ? showsTokenOf(page) : null;
  const siteBlock = siteOk
    ? { url: siteUrl, domain: siteOk.domain, caution: siteOk.caution, summary: siteOk.summary, ageDays: siteOk.registration?.ageDays ?? null, answers: siteOk.site?.answers ?? null, showsToken, flags: siteOk.flags }
    : null;
  const siteNote = siteOk ? null : siteUrl ? "The website the token lists couldn't be checked." : "No website found: the token's DexScreener pools list none.";

  // The verdict: Safe Swap's flags, then the report's own.
  const flags = [...assessed.flags, ...(stockNow?.flags ?? [])];
  if (!flags.some((f) => f.code === "thin_liquidity") && price?.exitLiquidityUsd !== null && price?.exitLiquidityUsd !== undefined && price.exitLiquidityUsd < THIN_EXIT_USD) {
    flags.push({ level: "caution", code: "thin_liquidity", message: `A seller can get only about ${usd(price.exitLiquidityUsd)} out of ${exitFrom(price)}.` });
  }
  if (price?.change24hPercent !== null && price?.change24hPercent !== undefined && price.change24hPercent <= CRASH_24H_PERCENT) {
    flags.push({ level: "caution", code: "price_crash", message: `The price is down ${pct(-price.change24hPercent)} in 24 hours.` });
  }
  if (siteBlock?.caution === "high") flags.push({ level: "caution", code: "site_warning", message: siteBlock.summary });
  // Some honest projects don't print their address on the page, so this is a caution, never a block.
  if (showsToken === false) flags.push({ level: "caution", code: "site_does_not_show_token", message: "The listed website doesn't show this token's address." });
  if (exempted?.used) {
    const wallets = exempted.used === 1 ? "1 wallet" : `${exempted.used} wallets`;
    const held = exempted.holdPercent >= EXEMPT_HOLD_BLOCK_PERCENT;
    flags.push({
      level: held ? "block" : "caution",
      code: "launch_exempted_wallets",
      message: `The launch exempted ${wallets} from its own anti-snipe tax: ${exempted.used === 1 ? "it" : "they"} bought ${pct(exempted.boughtPercent + (exempted.boughtInLaunchTxPercent ?? 0))} of the supply and still ${exempted.used === 1 ? "holds" : "hold"} ${pct(exempted.holdPercent)}${held ? ", which can still be sold into buyers who paid the tax" : ""}.`,
    });
  }
  // The trading cost, judged as Safe Swap judges a quote's: a sale that fails blocks, a heavy loss or other people's money missing cautions.
  const { cost: costBlock, costNote } = costOf(cost, price);
  flags.push(...costFlags(cost));
  // HEY's builder card goes beside the checks: it adds no flag and never moves the light.
  const { builder, builderNote } = builderOf(hey);
  const light = lightOf(flags);
  // The line leads with what weighs most: blocks, then the cautions that turn the light on their own, then the rest.
  const cautions = flags.filter((f) => f.level === "caution");
  const ranked = [...flags.filter((f) => f.level === "block"), ...cautions.filter((f) => HARD_CAUTIONS.has(f.code)), ...cautions.filter((f) => !HARD_CAUTIONS.has(f.code))].map((f) => f.message);
  const said = new Set(flags.map((f) => f.code));
  // The Risk Checker's own sentence, quoted in its flag, can already say what the pool holds to sell into.
  if (flags.some((f) => /to sell into/.test(f.message ?? ""))) said.add("thin_liquidity");
  const facts = [...ranked, ...plainFacts({ price, holders: holdersBlock, dev: devBlock, ageHours, said })].slice(0, 3);
  // Insider Check reads launchpad launches only, so the pointer needs a launch Holders could read.
  const insiderSigns = exempted && (exempted.used > 0 || holdersBlock.bundles.length > 0 || holdersBlock.sameBlockBuys > 0);

  return {
    status: 200,
    body: {
      token: {
        address: token,
        name: h.token?.name ?? r?.name ?? null,
        symbol: h.token?.symbol ?? r?.symbol ?? null,
        chain: chainKey,
        launchedAt,
        ageHours: ageHours === null ? null : Number(ageHours.toFixed(1)),
        creator: d?.creator?.address ?? r?.launch?.creator ?? null,
      },
      ...(h.chainNote ? { chainNote: h.chainNote } : {}),
      verdict: { light, line: facts.join(" "), facts, flags },
      price,
      cost: costBlock,
      ...(costNote ? { costNote } : {}),
      risk: r
        ? {
            level: r.risk?.level ?? null,
            score: r.risk?.score ?? null,
            meaning: r.risk?.meaning ?? null,
            flags: r.risk?.flags ?? [],
            // A token the launchpad didn't launch was scored from its contract: what that says, and the launch checks
            // that couldn't run.
            ...(r.history?.launchpad === false ? { launchpad: false, contract: r.contract ?? null, notRun: r.risk?.checks?.notRun ?? [] } : {}),
          }
        : null,
      holders: holdersBlock,
      dev: devBlock,
      site: siteBlock,
      ...(siteNote ? { siteNote } : {}),
      builder,
      ...(builderNote ? { builderNote } : {}),
      ...(insiderSigns
        ? {
            insiderCheck: {
              url: `${INSIDER_CHECK_URL}${token}`,
              why: "Wallets were set apart or bought together at this launch. Insider Check, a separate paid API, asks who controls them and what else they launched.",
            },
          }
        : {}),
      links: { explorer: h.explorer ?? null, chart: price?.url ?? null },
      disclaimer: DISCLAIMER,
      updatedAt: new Date(now).toISOString(),
    },
  };
}

/** `since` as unix seconds: absent, or a whole number of seconds that isn't in the future. */
export function readSince(raw, now = Date.now()) {
  const v = String(raw ?? "").trim();
  if (!v) return { ok: true, since: null };
  if (!/^\d{1,12}$/.test(v)) return { ok: false };
  const since = Number(v);
  return since > now / 1000 + 300 ? { ok: false } : { ok: true, since };
}

const late = (ms) => new Promise((resolve) => setTimeout(() => resolve(null), ms).unref?.());

const costs = new Map(); // chain:token -> { at, value }

/** The round trip for COST_USD, with the one for SMALL_COST_USD as `small` (null when that one failed), kept a minute per token. Null
 * when neither could be measured in time: never an error. `trips` is _roundtrip.js's, which reads the token's pools once for both. */
export async function measureCost(chainKey, token, trips = roundTrips, now = Date.now()) {
  const key = `${chainKey}:${token}`;
  const hit = costs.get(key);
  if (hit && now - hit.at < COST_CACHE_MS) return hit.value;
  const trip = trips(chainKey, token);
  const one = (dollars) =>
    Promise.race([trip({ usd: dollars }), late(COST_TIMEOUT_MS)]).catch((e) => {
      console.error("cost", e?.shortMessage ?? e?.message);
      return null;
    });
  const [large, small] = await Promise.all([one(COST_USD), one(SMALL_COST_USD)]);
  if (!large && !small) return null;
  const value = { ...(large ?? { paidIn: small.paidIn }), small, at: Date.now() };
  // Kept only when both answered: the next report then asks again for the one that is missing.
  if (large && small) {
    if (costs.size > 2000) costs.clear();
    costs.set(key, { at: now, value });
  }
  return value;
}

/** One line in the logs for each report that wasn't answered, and when the checks behind a slow one finished: which
 * check, its answer, and how long each took. */
function logFailure(line) {
  console.error("report", JSON.stringify(line));
}

export default async function handler(req, res) {
  if (!authorized(req)) return sendJson(res, 401, { error: "unauthorized" });
  const token = String(req.query.token ?? "").trim().toLowerCase();
  if (!isAddress(token)) return sendJson(res, 400, { error: "bad_token", message: "Pass a token contract address: /v1/report/0x…" });
  const asked = chainRequest(req.query);
  if (!asked) return sendJson(res, 400, badChain);
  if (!chainReady(asked.chain)) return sendJson(res, 503, chainNotReady);
  const since = readSince(req.query.since);
  if (!since.ok) return sendJson(res, 400, { error: "bad_since", message: "since is a time in unix seconds, like 1795000000, and can't be in the future." });

  const chain = String(req.query.chain ?? "").trim().toLowerCase();
  const query = chain ? { token, chain } : { token };
  // The site check needs the website DexScreener lists, so pools and site run as one step, beside the three checks.
  const market = async (chainKey) => {
    const all = fetchPairs(token, fetch, chainKey); // every pool, for the day's volume; never throws
    const pairs = await dexPairs(chainKey, token);
    const siteUrl = websiteOf(pairs);
    const [site, page] = siteUrl
      ? await Promise.all([
          run(siteHandler, { url: siteUrl }).catch(() => null),
          Promise.race([run(pageHandler, { url: siteUrl, expect: token }).catch(() => null), late(PAGE_TIMEOUT_MS)]),
        ])
      : [null, null];
    return { pairs, every: await all, siteUrl, site, page };
  };
  const started = Date.now();
  // How long each check took, in ms, filled in as they answer: a check missing from it was still running.
  const took = {};
  const timed = (name, handler) =>
    run(handler, query).then(
      (r) => ((took[name] = Date.now() - started), r),
      (e) => ((took[name] = Date.now() - started), Promise.reject(e)),
    );
  try {
    const checks = Promise.all([timed("risk", riskHandler), timed("holders", holdersHandler), timed("dev", devHandler), ethUsd().catch(() => null)]);
    const first = market(asked.chain.key);
    const firstCost = measureCost(asked.chain.key, token);
    const firstHey = heyCard(asked.chain.key, token);
    // One of Robinhood's Stock Tokens is also held against the share's price. Neither read throws.
    const listing = stockTokens();
    const stocking = listing.then((l) => (l?.byAddress.has(token) ? stockState(l.byAddress.get(token)) : null));
    // Past the deadline nobody awaits these any more; a late failure mustn't become an unhandled rejection.
    checks.catch(() => {});
    first.catch(() => {});
    const done = await Promise.race([checks, late(REPORT_DEADLINE_MS)]);
    if (!done) {
      logFailure({ outcome: "slow", token, chain: asked.chain.key, took, still: ["risk", "holders", "dev"].filter((c) => !(c in took)) });
      // The checks carry on after the answer, so their caches hold the result when the caller asks again in a minute.
      waitUntil(
        checks.then(
          () => logFailure({ outcome: "late", token, chain: asked.chain.key, took }),
          () => {},
        ),
      );
      res.setHeader("Retry-After", String(RETRY_SEC));
      return sendJson(res, 503, { error: "checks_slow", message: "The checks are taking longer than usual. Try again in a minute: they'll be ready.", retry_after_seconds: RETRY_SEC });
    }
    const [risk, holders, dev, ethPrice] = done;
    // Left out, the chain can turn out to be Base (the checks fall back there); the pools are then read on Base.
    const chainKey = holders.status === 200 ? holders.body.chain ?? "robinhood" : asked.chain.key;
    const left = Math.max(0, REPORT_DEADLINE_MS - (Date.now() - started));
    const same = chainKey === asked.chain.key;
    const [found, cost, hey, stocks, stockNow] = await Promise.all([
      Promise.race([same ? first : market(chainKey), late(left)]),
      Promise.race([same ? firstCost : measureCost(chainKey, token), late(left)]),
      Promise.race([same ? firstHey : heyCard(chainKey, token), late(left)]),
      chainKey === "robinhood" ? Promise.race([listing, late(left)]) : null,
      chainKey === "robinhood" ? Promise.race([stocking, late(left)]) : null,
    ]);
    const m = found ?? { pairs: null, siteUrl: null, site: null, page: null };
    const result = buildReport({ token, risk, holders, dev, site: m.site, siteUrl: m.siteUrl, page: m.page, pairs: m.pairs, every: m.every, ethPrice, cost, hey, since: since.since, stocks: stocks || null, stockNow: stockNow || null });
    if (result.retry) {
      const failed = { risk, holders, dev }[result.failed];
      logFailure({ outcome: "failed", token, chain: chainKey, check: result.failed, status: failed?.status ?? null, error: failed?.body?.error ?? null, took });
      res.setHeader("Retry-After", String(RETRY_SEC));
    }
    return sendJson(res, result.status, result.body);
  } catch (e) {
    // A viem error's message carries the RPC address, key and all, so only its short message is logged.
    logFailure({ outcome: "error", token, chain: asked.chain.key, error: e?.shortMessage ?? e?.name ?? "unknown", took });
    return sendJson(res, 502, { error: "upstream_error", message: "Couldn't read the chain data right now. Try again." });
  }
}

// The work behind Insider Check (insider.js): who really controls a launch, and what else they launched.
// Files starting with "_" aren't routes.
//
// Four reads, each one a step of the audit method the Holders and Dev checks come from:
//   1. Exemptions. The launch transaction can exempt wallets from the anti-snipe tax (SnipeTaxExempted on the bonding
//      curve). Every launch exempts its own plumbing: the creator, the launcher contract, the curve. A wallet exempted
//      beyond those was picked by whoever launched. That is the one direct proof of common control.
//   2. Bundles. Three wallets or more buying in one block right after the launch, with consecutive positions in the
//      block and one gas price, is a bundle. With an exemption it is proven; without, very likely.
//   3. Cash-out. A wallet that receives ETH from several of the watched wallets (creator, exempted, bundled), once
//      exchanges and other busy addresses are set aside, is where one operator collects. A contract they all pay is
//      something else: most often the bonding curve of another token they all bought, which leads to step 4.
//   4. Other launches. Tokens whose launch exempted the same wallets (proof), found through the curves the watched
//      wallets bought together, and tokens launched by wallets that pay the same collecting wallet (probable), with
//      the creator's first buy compared to the wei.
// ?depth=full adds a fifth, for operators who fund every wallet through an exchange and leave through a bridge:
//   5. Twins. Other wallets that claim creator fees within minutes of this creator, several times, sweep to the same
//      bridge at the same moments, or leave the same balance behind.
//
// Everything here states what was read and the transactions behind it. "Proven" is kept for an exempted wallet that
// bought, and for launches that exempted the same wallets. A shared collecting wallet and a twin are "probable".
// Wallets buying in one block with no exemption, wallets that all send the token to one wallet, and an exempted wallet that never
// bought, are only "possible":
// sniping bots land in one block too.

import { blockscout, BOOK_LAUNCHER, CHAINS, contractName, FACTORY, FACTORY_V3, FEE_ESCROWS, hooksOf, inTime, isWalletKind, launchedFor, loadPonsSenders, PLUMBING_V3, PONS_SENDERS, poolMoves, registeredCreator, relayedFor } from "./_lib.js";

export const BUNDLE_BLOCKS = 300; // blocks after the first transfer looked at for bundles
const OWN_LISTED = 20; // of the creator's own launches, how many are named
const OWN_MS = 25_000; // for finding them, beside the rest: the longest searches cover the launchpad's whole history
export const BUNDLE_MIN = 3; // wallets buying in one block before it is called a bundle
export const SERVICE_TXS = 5000; // an address busier than this is an exchange, a bridge or a bot
export const SYNC_SECONDS = 180; // fee claims this close together count as made together
export const SWEEP_SECONDS = 600; // bridge deposits this close together count as made together
export const RESIDUAL_WEI = 10n ** 12n; // balances this close (0.000001 ETH) are "the same"
const SMALL_WEI = 10n ** 16n; // 0.01 ETH: a creator's transfer under this isn't a cash-out on its own

const TX_READ = 24; // early buys whose transaction is read (position, gas price)
const BALANCES_READ = 24; // wallets whose current balance is read
const WATCHED = 12; // wallets whose ETH out is read
const NAMED = 10; // destinations whose name and activity are looked up
const CURVES_READ = 6; // contracts the watched wallets all paid, read as another token's launch
const SINKS_FOLLOWED = 2; // collecting addresses whose other senders are read
const SENDERS_READ = 12; // of those senders, how many are checked for launches
const LAUNCHES_READ = 10; // other launches whose own exemptions are read
const CLAIMS_READ = 6; // the creator's latest fee claims compared with others'
const SWEEPS_READ = 4; // the creator's latest bridge deposits compared with others'
const TWINS_READ = 6; // candidates whose balance and activity are read

const ZERO = "0x0000000000000000000000000000000000000000";
const DEAD = new Set([ZERO, "0x000000000000000000000000000000000000dead"]);
const EXEMPTION = /exempt|whitelist|allowlist|excludefrom/i; // events that set an account apart at launch
const LAUNCH_EVENT = /^(TokenLaunched|TokenLaunchedInstant|Launched|AgentLaunched)$/;
const PEOPLE = new Set(["deployer", "launcher", "recipient", "owner", "receiver", "creator"]); // who a launch event names
const VENUE = /curve|pool|router|pair|launch|escrow|locker|splitter|permit|wrapped|weth/i; // not a place to cash out
export const BRIDGE = /depository|spokepool|bridge|inbox|gateway/i; // a contract by these names takes ETH off the chain
const BLOCKS_PER_SECOND = 8; // ~0.125 s blocks

const low = (a) => String(a ?? "").toLowerCase();
const isAddress = (v) => /^0x[0-9a-f]{40}$/.test(v);
const big = (v) => {
  try {
    return BigInt(v ?? 0);
  } catch {
    return 0n;
  }
};
const eth = (wei) => Number(wei) / 1e18;
const nameOfCall = (log) => String(log?.decoded?.method_call ?? "").split("(")[0];
const params = (log) => Object.fromEntries((log?.decoded?.parameters ?? []).map((p) => [p.name, low(p.value)]));

// ------------------------------------------------------------------ pure steps (tested offline)

/**
 * What a launch transaction says: who launched, through what, and which accounts it exempted.
 * `tx` and `logs` are as Blockscout returns them. Null when the transaction launched nothing on the launchpad.
 */
export function launchFacts(tx, logs, factory = FACTORY) {
  const launched =
    logs.find((l) => low(l.address?.hash) === low(factory) && nameOfCall(l) === "TokenLaunched") ??
    logs.find((l) => low(l.address?.hash) === FACTORY_V3 && nameOfCall(l) === "TokenLaunchedInstant");
  if (!launched) return null;
  const main = params(launched);
  const v3 = nameOfCall(launched) === "TokenLaunchedInstant"; // no curve, and no way to exempt anyone from its opening tax
  const people = new Set([low(tx.from?.hash)]);
  for (const l of logs) {
    if (!LAUNCH_EVENT.test(nameOfCall(l))) continue;
    for (const [k, v] of Object.entries(params(l))) if (PEOPLE.has(k) && isAddress(v) && !DEAD.has(v)) people.add(v);
  }
  // Who the launch was made for, when the deployer isn't a person: Pons's own wallet, which launches for everyone through its
  // Launch API, or a throwaway contract of the launch relay's. Read from the raw logs, so it doesn't rest on the explorer
  // decoding them. `creator` stays null when the logs can't say who it was for: Pons's API on the first launchpad, and the
  // shared launcher, whose transactions anyone can send. withCreator() asks the chain then.
  const raw = logs.map((l) => ({ address: low(l.address?.hash), topics: (l.topics ?? []).filter(Boolean), data: l.data ?? "0x" }));
  const hooks = v3 ? hooksOf(raw) : new Set();
  const byPons = PONS_SENDERS.has(main.deployer);
  const byBook = main.deployer === BOOK_LAUNCHER;
  const viaApi = v3 && byPons ? (raw.filter((l) => hooks.has(l.address)).map((l) => registeredCreator(l, main.token)).find(Boolean) ?? null) : null;
  const relayed = v3 && !byPons ? relayedFor(raw, main.deployer) : null;
  if (byPons) for (const x of PONS_SENDERS) people.delete(x);
  if (relayed || byBook) people.delete(main.deployer);
  if (byBook) people.delete(low(tx.from?.hash));
  if (viaApi ?? relayed) people.add(viaApi ?? relayed);
  // What the creator paid for the first buy. On V3 its own event says it; the transaction's value also holds the launch fee,
  // the same for everyone.
  const bought = v3 ? logs.find((l) => nameOfCall(l) === "DevBuyExecuted" && hooks.has(low(l.address?.hash))) : null;
  const exempted = [];
  let undecoded = 0;
  for (const l of logs) {
    if (!l.decoded) {
      undecoded++;
      continue;
    }
    const event = nameOfCall(l);
    if (!EXEMPTION.test(event)) continue;
    for (const v of Object.values(params(l))) if (isAddress(v) && !DEAD.has(v) && !exempted.some((e) => e.address === v)) exempted.push({ address: v, event });
  }
  const launcher = low(tx.to?.hash);
  // The launch's own plumbing: exempting these says nothing about who buys.
  const standard = new Set([...people, main.deployer, launcher, main.curve, main.token, low(factory), ...(v3 ? PLUMBING_V3 : [])].filter(Boolean));
  return {
    tx: tx.hash,
    block: Number(tx.block_number),
    at: tx.timestamp ?? null,
    sender: low(tx.from?.hash),
    creator: byPons || byBook ? viaApi : relayed ? relayed : (main.deployer && main.deployer !== launcher ? main.deployer : low(tx.from?.hash)),
    people: [...people],
    launcher,
    launcherName: tx.to?.name ?? null,
    deployer: main.deployer ?? null,
    token: main.token,
    version: v3 ? 3 : 2,
    curve: main.curve ?? null,
    devBuyWei: v3 ? big(params(bought).quoteIn).toString() : big(tx.value).toString(),
    exempted,
    standard: [...standard],
    beyond: exempted.filter((e) => !standard.has(e.address)),
    undecodedLogs: undecoded,
  };
}

/** The same facts with their creator read from the chain where the logs don't name one; `creator` stays null when that fails. */
export async function withCreator(facts, creatorOf) {
  if (!facts || facts.creator || !creatorOf) return facts;
  const creator = await creatorOf({ version: facts.version, token: facts.token, creator: facts.deployer, block: BigInt(facts.block) }).catch(() => null);
  if (!creator) return facts;
  return { ...facts, creator, people: [...new Set([...facts.people, creator])], standard: [...new Set([...facts.standard, creator])], beyond: facts.beyond.filter((e) => e.address !== creator) };
}

/**
 * Buys right after the launch, from the token's transfers oldest first (Blockscout's tokentx rows).
 * A buy is a transfer out of the curve or the pool to someone who isn't the launch's plumbing.
 */
export function earlyBuys(transfers, { curve, poolManager, launchTx, standard = [], blocks = BUNDLE_BLOCKS }) {
  if (!transfers.length) return { firstBlock: null, buys: [] };
  const from = new Set([low(curve), low(poolManager)].filter(Boolean));
  const skip = new Set([...standard.map(low), ...from, ...DEAD]);
  const firstBlock = Number(transfers[0].blockNumber);
  const buys = [];
  for (const t of transfers) {
    const block = Number(t.blockNumber);
    if (block > firstBlock + blocks) break;
    const to = low(t.to);
    if (!from.has(low(t.from)) || skip.has(to) || low(t.hash) === low(launchTx)) continue;
    buys.push({ block, wallet: to, raw: big(t.value), tx: low(t.hash), at: Number(t.timeStamp) });
  }
  return { firstBlock, buys };
}

/** A Pons V3 token's transfers as trades with the pool: one row from the pool to each wallet left with tokens at the end of
 * a transaction. The first transfer stays in front, since it gives the launch's block. */
export function settled(transfers, poolManager) {
  const moves = poolMoves(transfers.map((t) => ({ hash: t.hash, block: t.blockNumber, time: t.timeStamp, from: low(t.from), to: low(t.to), value: t.value })), poolManager, PLUMBING_V3);
  return [...transfers.slice(0, 1), ...moves.filter((m) => m.raw > 0n).map((m) => ({ hash: m.hash, blockNumber: m.block, timeStamp: m.time, from: poolManager, to: m.wallet, value: String(m.raw) }))];
}

/**
 * Blocks where several wallets bought together. `details` maps a transaction hash to { position, gasPrice, wei, sender }
 * when it was read; a bundle whose transactions weren't all read says so in `read`.
 */
export function bundlesOf(buys, details = new Map(), { firstBlock = null, exempted = new Set(), min = BUNDLE_MIN } = {}) {
  const byBlock = new Map();
  for (const b of buys) byBlock.set(b.block, [...(byBlock.get(b.block) ?? []), b]);
  const bundles = [];
  for (const [block, rows] of [...byBlock].sort((a, b) => a[0] - b[0])) {
    const wallets = new Map();
    for (const r of rows) {
      const w = wallets.get(r.wallet) ?? { address: r.wallet, raw: 0n, txs: [] };
      w.raw += r.raw;
      if (!w.txs.includes(r.tx)) w.txs.push(r.tx);
      wallets.set(r.wallet, w);
    }
    const exemptedHere = [...wallets.keys()].filter((w) => exempted.has(w));
    if (wallets.size < min && !exemptedHere.length) continue;
    const txs = [...new Set(rows.map((r) => r.tx))];
    const known = txs.map((h) => details.get(h)).filter(Boolean);
    const read = known.length === txs.length;
    const positions = known.map((d) => d.position).filter((p) => Number.isInteger(p)).sort((a, b) => a - b);
    const consecutive = read && positions.length > 1 && positions.at(-1) - positions[0] === positions.length - 1;
    // Weak on Robinhood Chain: most transactions pay the block's base fee and no tip, so strangers share a gas price.
    const sameGasPrice = read && known.length > 1 && new Set(known.map((d) => String(d.gasPrice))).size === 1;
    bundles.push({
      block,
      blocksAfterLaunch: firstBlock === null ? null : block - firstBlock,
      wallets: [...wallets.values()].map((w) => ({
        address: w.address,
        raw: w.raw,
        txs: w.txs,
        exempted: exempted.has(w.address),
        ...(details.get(w.txs[0]) ? { position: details.get(w.txs[0]).position, gasPrice: String(details.get(w.txs[0]).gasPrice), ethPaid: eth(big(details.get(w.txs[0]).wei)) } : {}),
      })),
      walletCount: wallets.size,
      exemptedCount: exemptedHere.length,
      read,
      consecutivePositions: consecutive,
      sameGasPrice,
      // A block with fewer wallets than `min` is only listed because an exempted wallet bought in it.
      isBundle: wallets.size >= min,
    });
  }
  return bundles;
}

/**
 * Addresses several watched wallets send ETH to. `outflows` maps a wallet to its ETH transfers out
 * [{ to, wei, at }]. An address counts when two watched wallets or more pay it, or when a creator pays it more
 * than a token amount. `ignore` holds addresses that are never a cash-out (the curve, the launcher, the pool).
 */
export function sinksOf(outflows, { creators = [], ignore = [] } = {}) {
  const skip = new Set([...ignore.map(low), ...DEAD]);
  const watched = new Set([...outflows.keys()].map(low));
  const dest = new Map();
  for (const [wallet, rows] of outflows) {
    for (const r of rows) {
      const to = low(r.to);
      if (!to || skip.has(to) || watched.has(to) || big(r.wei) <= 0n) continue;
      const d = dest.get(to) ?? { address: to, senders: new Map(), wei: 0n, times: [] };
      d.senders.set(low(wallet), (d.senders.get(low(wallet)) ?? 0n) + big(r.wei));
      d.wei += big(r.wei);
      d.times.push(Number(r.at));
      dest.set(to, d);
    }
  }
  const creatorSet = new Set(creators.map(low));
  return [...dest.values()]
    .filter((d) => d.senders.size >= 2 || [...d.senders].some(([w, wei]) => creatorSet.has(w) && wei > SMALL_WEI))
    .map((d) => {
      const times = d.times.sort((a, b) => a - b);
      return {
        address: d.address,
        senders: [...d.senders].map(([wallet, wei]) => ({ wallet, eth: eth(wei), creator: creatorSet.has(wallet) })),
        senderCount: d.senders.size,
        // Wallets the launch doesn't name. The launch's own people paying one address says nothing hidden.
        outsiders: [...d.senders.keys()].filter((w) => !creatorSet.has(w)).length,
        insiders: [...d.senders.keys()].filter((w) => creatorSet.has(w)).length,
        eth: eth(d.wei),
        first: times[0],
        last: times.at(-1),
        spanSeconds: times.at(-1) - times[0],
      };
    })
    .sort((a, b) => b.senderCount - a.senderCount || b.eth - a.eth);
}

/** How another launch compares with this one: wallets both exempted, and the same first buy to the wei. */
export function compareLaunch(target, other) {
  const mine = new Set(target.beyond.map((e) => e.address));
  const sharedExempted = other.beyond.map((e) => e.address).filter((a) => mine.has(a));
  const sameDevBuy = big(target.devBuyWei) > 0n && big(target.devBuyWei) === big(other.devBuyWei);
  return { sharedExempted, sameDevBuy, sameCreator: other.people.some((p) => target.people.includes(p)) };
}

/**
 * Wallets paid by `payer` close to the creator's own payments. `mine` holds the creator's payment times,
 * `others` the payer's payments around them [{ to, at }]. Returns wallet -> how many of the creator's payments it matched.
 */
export function syncedWith(mine, others, seconds, self) {
  const hits = new Map();
  for (const at of mine) {
    const seen = new Set();
    for (const o of others) {
      const w = low(o.to);
      if (w === low(self) || seen.has(w) || Math.abs(Number(o.at) - at) > seconds) continue;
      seen.add(w);
      hits.set(w, (hits.get(w) ?? 0) + 1);
    }
  }
  return hits;
}

/** A twin's weight, as the audit method counts it. `veryProbable` needs two kinds of evidence, never one coincidence. */
export function twinScore({ claimSync = 0, sweepSync = 0, sameResidual = false }) {
  const points = 2 * claimSync + 2 * sweepSync + (sameResidual ? 3 : 0);
  return { points, veryProbable: points >= 8 && claimSync > 0 && (sweepSync > 0 || sameResidual) };
}

/** How many wallets must send the token to one wallet before it is told. */
export const GATHERED_MIN = 5;

/** Addresses that at least GATHERED_MIN others sent the token to: [{ address, senders, raw, firstAt, lastAt }], most senders first. */
export function gatheredBy(transfers, skip = new Set()) {
  const to = new Map();
  for (const t of transfers) {
    const [from, at] = [low(t.from), low(t.to)];
    if (skip.has(from) || skip.has(at) || /^0x0{40}$/.test(from) || /^0x0{36}(0000|dead)$/.test(at) || !(big(t.value) > 0n)) continue;
    const g = to.get(at) ?? { from: new Set(), raw: 0n, times: [] };
    g.from.add(from);
    g.raw += big(t.value);
    g.times.push(Number(t.timeStamp));
    to.set(at, g);
  }
  const iso = (s) => (Number.isFinite(s) ? new Date(s * 1000).toISOString() : null);
  return [...to]
    .filter(([, g]) => g.from.size >= GATHERED_MIN)
    .map(([address, g]) => ({ address, senders: g.from.size, raw: g.raw, firstAt: iso(Math.min(...g.times)), lastAt: iso(Math.max(...g.times)) }))
    .sort((a, b) => b.senders - a.senders)
    .slice(0, 5);
}

/** What the reads add up to, in two answers: does the launcher control other wallets, and has it launched before. */
export function verdictOf({ exemptedWallets = [], bundles = [], sinks = [], others = [], twins = [], ownLaunches = [], gathered = [] }) {
  const reasons = [];
  const say = (code, strength, text, evidence = []) => reasons.push({ code, strength, text, evidence });
  const active = exemptedWallets.filter((w) => w.boughtPercent > 0 || w.boughtInLaunchTxPercent > 0 || w.holdsPercent > 0);
  const idle = exemptedWallets.filter((w) => !active.includes(w));
  if (active.length) {
    say(
      "exempted_wallets",
      "proven",
      `The launch exempted ${active.length} wallet${active.length === 1 ? "" : "s"} from the anti-snipe tax beyond its own plumbing, and ${active.length === 1 ? "it" : "they"} bought ${active.reduce((t, w) => t + w.boughtPercent + (w.boughtInLaunchTxPercent ?? 0), 0).toFixed(2)}% of the supply. Whoever launched chose ${active.length === 1 ? "it" : "them"}.`,
      active.map((w) => w.address),
    );
  }
  if (idle.length) say("exempted_wallets_idle", "possible", `The launch exempted ${idle.length} wallet${idle.length === 1 ? "" : "s"} that ${idle.length === 1 ? "hasn't" : "haven't"} bought in what was read: chosen by the launcher, not used yet.`, idle.map((w) => w.address));
  const real = bundles.filter((b) => b.isBundle);
  for (const b of real.filter((x) => x.exemptedCount)) say("bundle_exempted", "proven", `${b.walletCount} wallets bought in block ${b.block}, ${b.exemptedCount} of them exempted by the launch.`, [String(b.block)]);
  // Without an exemption, buying in one block is what sniping bots do too: a lead, not a link.
  for (const b of real.filter((x) => !x.exemptedCount)) say("same_block_buys", "possible", `${b.walletCount} wallets bought ${b.boughtPercent?.toFixed?.(2) ?? "?"}% in block ${b.block}${b.consecutivePositions ? ", one after the other" : ""}${b.holdsPercent === 0 ? ", and hold none of it now" : ""}.`, [String(b.block)]);
  // The creator and an early buyer paying one wallet ties the buyer to the launch. Early buyers paying one wallet
  // among themselves only ties them to each other: one owner with several wallets, not shown to be the launcher.
  for (const x of sinks.filter((k) => k.insiders >= 1 && k.outsiders >= 1)) say("shared_cash_out", "probable", `The creator and ${x.outsiders} of the exempted or bundled wallets sent ETH to the same wallet (${x.eth.toFixed(4)} ETH in all).`, [x.address]);
  for (const x of sinks.filter((k) => !k.insiders && k.outsiders >= 2)) say("buyers_share_a_wallet", "possible", `${x.outsiders} of the early buyers sent ${x.eth.toFixed(4)} ETH to the same wallet: possibly one owner, not shown to be the launcher.`, [x.address]);
  for (const g of gathered) say("tokens_gathered", "possible", `${g.senders} wallets sent ${g.percent.toFixed(2)}% of the supply to one same wallet instead of selling it themselves: possibly one owner, not shown to be the launcher.`, [g.address]);
  const rank = (list) => (list.some((r) => r.strength === "proven") ? "proven" : list.some((r) => r.strength === "probable") ? "probable" : list.length ? "possible" : "none_found");
  const control = rank(reasons);

  const before = reasons.length;
  const sameExempt = others.filter((o) => o.sharedExempted?.length);
  const sameSink = others.filter((o) => !o.sharedExempted?.length && !o.sameCreator && o.via === "cash_out");
  const sameCreator = others.filter((o) => o.sameCreator);
  // The launchpads' own events name every token a creator launched: those found by following money are only some of them.
  const same = [...new Set([...sameCreator.map((o) => o.token), ...ownLaunches])];
  if (same.length) say("launches_same_creator", "proven", `The creator launched ${same.length} other token${same.length === 1 ? "" : "s"} (the Dev Wallet Tracker says how they ended).`, same.slice(0, OWN_LISTED));
  if (sameExempt.length) say("launches_same_exempted_wallets", "proven", `${sameExempt.length} other launch${sameExempt.length === 1 ? "" : "es"} exempted the same wallets.`, sameExempt.map((o) => o.token));
  if (sameSink.length) say("launches_same_cash_out", "probable", `${sameSink.length} other launch${sameSink.length === 1 ? "" : "es"} came from wallets that pay the same address.`, sameSink.map((o) => o.token));
  const wei = others.filter((o) => o.sameDevBuy && !o.sameCreator);
  if (wei.length) say("same_first_buy", "probable", `${wei.length} other launch${wei.length === 1 ? "" : "es"} began with the same first buy, to the wei.`, wei.map((o) => o.token));
  const likely = twins.filter((t) => t.veryProbable);
  if (likely.length) say("twin_wallets", "probable", `${likely.length} other wallet${likely.length === 1 ? "" : "s"} claim fees and sweep at the same moments as the creator.`, likely.map((t) => t.wallet));
  const after = reasons.slice(before);
  const serial = rank(after);
  return { control, serial, reasons };
}

// ------------------------------------------------------------------ reads

const list = (r) => (Array.isArray(r?.result) ? r.result : []);

/** The reads this check needs, on Blockscout. Tests pass their own. */
export function blockscoutReads(chain = CHAINS.robinhood) {
  const bs = (path, p) => blockscout(path, p, chain);
  return {
    about: (address) => bs(`/api/v2/addresses/${address}`),
    tx: (hash) => bs(`/api/v2/transactions/${hash}`),
    async logs(hash) {
      const items = [];
      let page = {};
      for (let i = 0; i < 6; i++) {
        const d = await bs(`/api/v2/transactions/${hash}/logs`, page);
        items.push(...(d?.items ?? []));
        if (!d?.next_page_params) break;
        page = d.next_page_params;
      }
      return items;
    },
    token: (address) => bs(`/api/v2/tokens/${address}`),
    counters: (address) => bs(`/api/v2/addresses/${address}/counters`),
    name: (address) => contractName(address, chain),
    creatorOf: async (launch) => (await launchedFor(launch)).creator,
    transfers: async (token, offset = 1000) => list(await bs("/api", { module: "account", action: "tokentx", contractaddress: token, sort: "asc", page: 1, offset })),
    walletTokens: async (wallet, offset = 100) => list(await bs("/api", { module: "account", action: "tokentx", address: wallet, sort: "asc", page: 1, offset })),
    balance: async (token, wallet) => big((await bs("/api", { module: "account", action: "tokenbalance", contractaddress: token, address: wallet }))?.result),
    sent: async (wallet, extra = {}, offset = 200) => list(await bs("/api", { module: "account", action: "txlist", address: wallet, sort: "asc", page: 1, offset, ...extra })),
    internal: async (wallet, extra = {}, offset = 200) => list(await bs("/api", { module: "account", action: "txlistinternal", address: wallet, sort: "asc", page: 1, offset, ...extra })),
  };
}

/** Whether an address is too busy for a shared payment to it to mean anything. */
async function isBusy(io, address) {
  const c = await io.counters(address).catch(() => null);
  return Math.max(Number(c?.transactions_count ?? 0), Number(c?.token_transfers_count ?? 0)) > SERVICE_TXS;
}

/** A wallet's ETH out: plain transfers and transfers made from inside a contract call. */
async function ethOut(io, wallet) {
  const [normal, internal] = await Promise.all([io.sent(wallet), io.internal(wallet)]);
  const rows = [];
  for (const t of normal) if (low(t.from) === wallet && t.isError !== "1" && big(t.value) > 0n && t.to) rows.push({ to: low(t.to), wei: big(t.value), at: Number(t.timeStamp), tx: t.hash });
  for (const t of internal) if (low(t.from) === wallet && big(t.value) > 0n && t.to) rows.push({ to: low(t.to), wei: big(t.value), at: Number(t.timeStamp), tx: t.transactionHash ?? t.hash });
  return { rows, normal, internal };
}

/**
 * The whole check. `kindsOf` tells wallets from contracts (the chain's code, as the Holders check reads it).
 * `deadline` is a time in ms: a step that would start after it is left out and named in `incomplete`.
 */
export async function insiderCheck(token_, { io, kindsOf, chain = CHAINS.robinhood, full = false, deadline = Infinity } = {}) {
  const token = low(token_);
  const incomplete = [];
  const late = (step) => {
    if (Date.now() <= deadline) return false;
    incomplete.push(step);
    return true;
  };

  // ---- 0. the launch
  const about = await io.about(token);
  const hash = about?.creation_transaction_hash ?? about?.creation_tx_hash;
  if (!hash) return { status: 404, body: { error: "no_launch", message: "No launch found for this token on the Robinhood Chain launchpad." } };
  const [tx, logs, info] = await Promise.all([io.tx(hash), io.logs(hash), io.token(token)]);
  await loadPonsSenders();
  const launch = tx && (await withCreator(launchFacts(tx, logs), io.creatorOf));
  if (launch && !launch.creator) throw new Error("the launch's creator couldn't be read");
  if (!launch) return { status: 404, body: { error: "no_launch", message: "This token wasn't launched on the Robinhood Chain launchpad, so there is no launch to read." } };
  const supply = big(info?.total_supply);
  const pct = (raw) => (supply > 0n ? Number((big(raw) * 1_000_000n) / supply) / 10_000 : 0);

  const reading = Promise.resolve(io.launchesBy?.(launch.creator) ?? []).then((l) => l && l.map((x) => low(x.token)).filter((t) => t !== token)).catch(() => null);
  const owned = inTime(reading, Math.min(OWN_MS, deadline - Date.now()));

  // ---- 1. exemptions: wallets or contracts?
  const beyond = launch.beyond.map((e) => e.address);
  const kinds = beyond.length ? await kindsOf(beyond, chain) : new Map();
  const exemptWallets = beyond.filter((a) => isWalletKind(kinds.get(a)?.kind));
  const exemptContracts = beyond.filter((a) => !isWalletKind(kinds.get(a)?.kind));
  const exemptedSet = new Set(exemptWallets);

  // ---- 2. bundles in the first blocks
  const read = await io.transfers(token);
  // On Pons V3 every buy leaves the pool, often through routers: what counts is who was left with the tokens.
  const transfers = launch.version === 3 ? settled(read, low(chain.poolManager)) : read;
  const { firstBlock, buys } = earlyBuys(transfers, { curve: launch.curve, poolManager: chain.poolManager, launchTx: launch.tx, standard: launch.standard });
  const boughtBy = new Map();
  for (const b of buys) boughtBy.set(b.wallet, (boughtBy.get(b.wallet) ?? 0n) + b.raw);
  // An exempted wallet's buys count wherever they fall in what was read, not only in the first blocks.
  const venues = new Set([launch.curve, low(chain.poolManager)]);
  const exemptBought = new Map();
  const boughtInLaunch = new Map(); // bought for them inside the launch transaction itself, told apart
  for (const t of transfers) {
    if (!venues.has(low(t.from)) || !exemptedSet.has(low(t.to))) continue;
    const at = low(t.hash) === low(launch.tx) ? boughtInLaunch : exemptBought;
    at.set(low(t.to), (at.get(low(t.to)) ?? 0n) + big(t.value));
  }
  // Wallets that sent the token to one same wallet, without a sale: on Dec 27, 2026 67 of RushWorld's buyers did within a minute, and that
  // wallet sold it all. Contracts are left out: they are the routers everybody sells through. So are busy wallets: an exchange's is where
  // strangers send a token too.
  const toOne = gatheredBy(read, new Set([...venues, launch.creator, ...launch.people, ...PLUMBING_V3]));
  const gathered = [];
  if (toOne.length && !late("gathered")) {
    const toKinds = await kindsOf(toOne.map((g) => g.address), chain).catch(() => null);
    if (!toKinds) incomplete.push("gathered");
    const wallets = toOne.filter((g) => isWalletKind(toKinds?.get(g.address)?.kind));
    const busy = await Promise.all(wallets.map((g) => isBusy(io, g.address)));
    wallets.forEach(({ raw, ...g }, i) => !busy[i] && gathered.push({ ...g, percent: pct(raw) }));
  }
  let grouped = bundlesOf(buys, new Map(), { firstBlock, exempted: exemptedSet });
  const hashes = [...new Set(grouped.flatMap((g) => g.wallets.flatMap((w) => w.txs)))].slice(0, TX_READ);
  const details = new Map();
  if (hashes.length && !late("bundles.positions")) {
    await Promise.all(
      hashes.map(async (h) => {
        const t = await io.tx(h).catch(() => null);
        if (t) details.set(h, { position: Number.isInteger(t.position) ? t.position : null, gasPrice: t.gas_price ?? null, wei: t.value ?? "0", sender: low(t.from?.hash) });
      }),
    );
    grouped = bundlesOf(buys, details, { firstBlock, exempted: exemptedSet });
  }
  const bundled = [...new Set(grouped.filter((g) => g.isBundle).flatMap((g) => g.wallets.map((w) => w.address)))];

  // What the exempted and bundled wallets hold now.
  const balanceOf = new Map();
  const toRead = [...new Set([...exemptWallets, ...bundled])].slice(0, BALANCES_READ);
  if (toRead.length && !late("balances")) {
    await Promise.all(toRead.map(async (w) => balanceOf.set(w, await io.balance(token, w).catch(() => null))));
  }
  const holds = (w) => (balanceOf.get(w) === null || balanceOf.get(w) === undefined ? null : pct(balanceOf.get(w)));

  // ---- 3. cash-out: where the creator, the exempted and the bundled wallets send ETH
  const creators = launch.people.filter((p) => p !== launch.launcher);
  const watch = [...new Set([...creators, ...exemptWallets, ...bundled])].slice(0, WATCHED);
  const outflows = new Map();
  const histories = new Map();
  if (!late("cashOut")) {
    await Promise.all(
      watch.map(async (w) => {
        const h = await ethOut(io, w).catch(() => null);
        if (!h) return incomplete.push(`cashOut.${w}`);
        outflows.set(w, h.rows);
        histories.set(w, h);
      }),
    );
  }
  const candidates = sinksOf(outflows, { creators, ignore: [launch.curve, launch.launcher, chain.poolManager, token, FACTORY, ...FEE_ESCROWS, ...PLUMBING_V3].filter(Boolean) });
  // A wallet they pay is a collecting address; a contract they pay is a bridge, or a venue: another token's curve.
  const sinks = [];
  const bridges = [];
  const paidContracts = [];
  const named = candidates.slice(0, NAMED);
  if (named.length && !late("cashOut.names")) {
    const sinkKinds = await kindsOf(named.map((c) => c.address), chain);
    await Promise.all(
      named.map(async (c) => {
        if (isWalletKind(sinkKinds.get(c.address)?.kind)) {
          if (!(await isBusy(io, c.address))) sinks.push({ ...c, name: null });
          return;
        }
        const name = await io.name(c.address).catch(() => null);
        if (name && BRIDGE.test(name)) bridges.push({ ...c, name });
        else if (c.senderCount >= 2 && !(name && VENUE.test(name) && !/curve/i.test(name))) paidContracts.push({ ...c, name: name ?? null });
      }),
    );
    for (const l of [sinks, bridges, paidContracts]) l.sort((a, b) => b.senderCount - a.senderCount || b.eth - a.eth);
  }

  // ---- 4. other launches: the same exempted wallets, or wallets paying the same address
  const others = new Map(); // token -> row
  const readLaunch = async (launchTx, via, extra = {}) => {
    const [t, l] = await Promise.all([io.tx(launchTx).catch(() => null), io.logs(launchTx).catch(() => [])]);
    const o = t && (await withCreator(launchFacts(t, l), io.creatorOf));
    if (!o || o.token === token || others.has(o.token)) return;
    others.set(o.token, { token: o.token, launchTx: o.tx, at: o.at, creator: o.creator, devBuyEth: eth(big(o.devBuyWei)), via, ...compareLaunch(launch, o), ...extra });
  };
  // 4a. Contracts the watched wallets paid together: when one is another token's curve, read that launch. It is only
  // kept when it shares an exempted wallet, a creator or the first buy: buying the same token proves nothing.
  const boughtTogether = [];
  for (const c of paidContracts.slice(0, CURVES_READ)) {
    if (others.size >= LAUNCHES_READ || late("otherLaunches.curves")) break;
    const a = await io.about(c.address).catch(() => null);
    const h = a?.creation_transaction_hash ?? a?.creation_tx_hash;
    if (!h) continue;
    const size = others.size;
    await readLaunch(h, "bought_together", { foundThrough: c.address, walletsThatBought: c.senderCount });
    if (others.size === size) continue;
    const o = [...others.values()].at(-1);
    if (!o.sharedExempted.length && !o.sameCreator && !o.sameDevBuy) {
      others.delete(o.token);
      boughtTogether.push({ token: o.token, curve: c.address, walletsThatBought: c.senderCount });
    }
  }
  // 4b. Wallets that pay the same collecting address and launched through the same launcher.
  for (const s of sinks.slice(0, SINKS_FOLLOWED)) {
    if (others.size >= LAUNCHES_READ || late("otherLaunches.cashOut")) break;
    const [normal, internal] = await Promise.all([io.sent(s.address, {}, 500).catch(() => []), io.internal(s.address, {}, 500).catch(() => [])]);
    const paid = new Map();
    for (const t of [...normal, ...internal]) if (low(t.to) === s.address && big(t.value) > 0n) paid.set(low(t.from), (paid.get(low(t.from)) ?? 0n) + big(t.value));
    s.receivedEth = eth([...paid.values()].reduce((a, b) => a + b, 0n));
    s.payerCount = paid.size;
    const senders = [...paid].sort((a, b) => (a[1] > b[1] ? -1 : 1)).map(([a]) => a).slice(0, SENDERS_READ);
    for (const sender of senders) {
      if (others.size >= LAUNCHES_READ || Date.now() > deadline) break;
      const txs = histories.get(sender)?.normal ?? (await io.sent(sender).catch(() => []));
      for (const t of txs) {
        if (others.size >= LAUNCHES_READ) break;
        if (low(t.from) === sender && low(t.to) === launch.launcher && t.isError !== "1" && low(t.hash) !== low(launch.tx)) await readLaunch(t.hash, "cash_out", { foundThrough: s.address, payer: sender });
      }
    }
  }

  // ---- 5. twins (depth=full): fee claims and bridge deposits made at the same moments
  let twins = null;
  if (full && !late("twins")) {
    const dev = launch.creator;
    const mine = histories.get(dev) ?? (await ethOut(io, dev).catch(() => null));
    twins = { creator: dev, claims: 0, sweeps: 0, bridge: null, candidates: [] };
    if (mine) {
      const escrow = FEE_ESCROWS[launch.version === 3 ? 1 : 0];
      const claims = mine.internal.filter((t) => low(t.from) === escrow && low(t.to) === dev && big(t.value) > 0n).slice(-CLAIMS_READ);
      twins.claims = claims.length;
      const span = SYNC_SECONDS * BLOCKS_PER_SECOND;
      const paidAround = [];
      for (const c of claims) {
        const b = Number(c.blockNumber);
        const rows = await io.internal(escrow, { startblock: b - span, endblock: b + span }, 1000).catch(() => []);
        paidAround.push(...rows.filter((t) => low(t.from) === escrow && big(t.value) > 0n).map((t) => ({ to: low(t.to), at: Number(t.timeStamp) })));
      }
      const claimHits = syncedWith(claims.map((c) => Number(c.timeStamp)), paidAround, SYNC_SECONDS, dev);

      const bridge = bridges.sort((a, b) => b.eth - a.eth)[0]?.address ?? null;
      twins.bridge = bridge;
      const sweepHits = new Map();
      if (bridge) {
        const sweeps = mine.rows.filter((r) => r.to === bridge).slice(-SWEEPS_READ);
        twins.sweeps = sweeps.length;
        const wide = SWEEP_SECONDS * BLOCKS_PER_SECOND;
        const around = [];
        const blockOf = new Map(mine.normal.map((t) => [t.hash, Number(t.blockNumber)]));
        for (const s of sweeps) {
          const b = blockOf.get(s.tx);
          if (!b) continue;
          const rows = await io.sent(bridge, { startblock: b - wide, endblock: b + wide }, 1000).catch(() => []);
          around.push(...rows.filter((t) => low(t.to) === bridge && big(t.value) > 0n).map((t) => ({ to: low(t.from), at: Number(t.timeStamp) })));
        }
        for (const [w, n] of syncedWith(sweeps.map((s) => s.at), around, SWEEP_SECONDS, dev)) sweepHits.set(w, n);
      }
      // Seen at least twice in all, and in both lists when the creator has both: one coincidence is nothing.
      const names = [...new Set([...claimHits.keys(), ...sweepHits.keys()])]
        .map((w) => ({ wallet: w, claimSync: claimHits.get(w) ?? 0, sweepSync: sweepHits.get(w) ?? 0 }))
        .filter((c) => c.claimSync + c.sweepSync >= 2 && (!twins.claims || !twins.sweeps || (c.claimSync && c.sweepSync)))
        .sort((a, b) => b.claimSync + b.sweepSync - (a.claimSync + a.sweepSync))
        .slice(0, TWINS_READ);
      const mineLeft = big((await io.about(dev).catch(() => null))?.coin_balance);
      for (const c of names) {
        if (Date.now() > deadline) {
          incomplete.push("twins.candidates");
          break;
        }
        if (await isBusy(io, c.wallet)) continue;
        const left = big((await io.about(c.wallet).catch(() => null))?.coin_balance);
        const gap = left > mineLeft ? left - mineLeft : mineLeft - left;
        const sameResidual = twins.sweeps > 0 && mineLeft < SMALL_WEI && gap < RESIDUAL_WEI;
        twins.candidates.push({ ...c, residualEth: eth(left), sameResidual, ...twinScore({ ...c, sameResidual }) });
      }
      twins.creatorResidualEth = eth(mineLeft);
      twins.candidates.sort((a, b) => b.points - a.points);
    } else incomplete.push("twins.history");
  }

  // ---- the answer
  const exemptedWallets = exemptWallets.map((a) => ({
    address: a,
    kind: kinds.get(a)?.kind ?? "wallet",
    boughtPercent: pct(exemptBought.get(a) ?? boughtBy.get(a) ?? 0n),
    ...(boughtInLaunch.has(a) ? { boughtInLaunchTxPercent: pct(boughtInLaunch.get(a)) } : {}),
    holdsPercent: holds(a),
  }));
  const bundles = grouped.map((g) => ({
    ...g,
    wallets: g.wallets.map(({ raw, ...w }) => ({ ...w, boughtPercent: pct(raw), holdsPercent: holds(w.address) })),
    boughtPercent: pct(g.wallets.reduce((s, w) => s + w.raw, 0n)),
    holdsPercent: g.wallets.every((w) => holds(w.address) === null) ? null : g.wallets.reduce((s, w) => s + (holds(w.address) ?? 0), 0),
  }));
  const otherLaunches = [...others.values()];
  // Every other token this creator launched, from the launchpads' events. Said to be missing when it couldn't be read, never none.
  const own = await owned;
  if (own === null) incomplete.push("otherLaunches.creator");
  const verdict = verdictOf({ exemptedWallets, bundles, sinks, others: otherLaunches, twins: twins?.candidates ?? [], ownLaunches: own ?? [], gathered });

  return {
    status: 200,
    body: {
      token,
      chain: chain.key,
      symbol: info?.symbol ?? null,
      launch: {
        tx: launch.tx,
        at: launch.at,
        launcher: { address: launch.launcher, name: launch.launcherName },
        creator: launch.creator,
        people: launch.people,
        curve: launch.curve,
        launchpad: launch.version === 3 ? "Pons V3" : "Pons V2",
        firstBuyEth: eth(big(launch.devBuyWei)),
      },
      exemptions: {
        standard: launch.exempted.filter((e) => launch.standard.includes(e.address)).map((e) => e.address),
        wallets: exemptedWallets,
        contracts: exemptContracts,
        undecodedLogs: launch.undecodedLogs,
      },
      bundles: { blocksRead: BUNDLE_BLOCKS, transfersRead: read.length, list: bundles },
      cashOut: { watched: watch, sinks, bridges, alsoBoughtTogether: boughtTogether },
      gathered,
      otherLaunches,
      twins,
      verdict,
      checks: { depth: full ? "full" : "basic", incomplete },
      note:
        "Read from the launch transaction and public history. 'proven' is kept for wallets the launch itself exempted and launches that exempted the same wallets; a shared address and a twin are 'probable'; a same-block bundle without exemption, and wallets that all send the token to one wallet, are only 'possible'. An exempted contract (a vault, a locker) is listed apart and proves nothing. Nothing found doesn't make a launch clean: an operator who funds every wallet through an exchange and exempts none leaves little to read without depth=full.",
    },
  };
}

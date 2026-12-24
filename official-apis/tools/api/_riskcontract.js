// The Risk Checker for a Robinhood Chain token that wasn't launched on the launchpad (risk.js asks for it when the
// launchpad has no launch of the token): bridged tokens, partners' tokens, tokens from other launchers.
//
// Such a token has no bonding curve, launch block or curve trades to read, so the checks built on them don't run
// (risk.checks.notRun) and `history` says so. What's read instead:
// - The contract, from Blockscout's page on the address: whether its source is verified, whether it's a proxy and
//   whether that proxy can be upgraded (a minimal clone can't), its implementation, whether Blockscout marks it as a
//   scam, and the transaction that created it: when, and who sent it (the creator, as Dev Wallet Tracker finds it).
//   From the chain: its owner when it has an owner() function, whether that owner is the zero or dead address
//   (renounced), whether it says it's paused, and for an EIP-1967 proxy the admin that can upgrade it.
// - Holders: the top holders Blockscout lists, with pools (the Uniswap v4 PoolManager, the pools DexScreener lists,
//   contracts that answer token0/token1 with the token or are named as pools), lockers, vesting and launch contracts
//   (by name), and burns set apart, as on Base (_riskbase.js). What's left is the circulating supply shares are taken
//   of. Concentration counts wallets only (smart wallets, Safe multisigs and contracts named as a treasury, reserve or
//   escrow included): a token that has been around is held mostly by lending markets, vaults and bridges, which
//   aren't one owner. Other contracts are counted apart, as Holders & Bundles counts them, and unnamed ones holding a
//   lot raise a flag of their own.
// - Market, from DexScreener: price and what a seller could get out of the deepest pool against USDG, WETH or ETH, and
//   the last 24 hours' trades and volume over every pool it lists.
// The flags use the launchpad check's thresholds for concentration, the creator's holding, the holder count, 24-hour
// sells and liquidity, plus unnamed contracts (2 points from 40% of circulating supply, 1 from 20%) and the contract's
// own (contractFlags): paused or marked as a scam weigh 3 points, source code that isn't verified 2, an upgradeable
// proxy or an owner that hasn't renounced 1 each, since many sound tokens are both.
//
// About 4 Blockscout requests, a DexScreener request and a few chain reads, plus a pool check for unnamed contracts
// among the top holders.

import { parseAbi } from "viem";
import { addressKinds, blockscout, CHAINS, erc20, ethUsd, tokenMeta } from "./_lib.js";
import { allPools, dayTotals, fetchPairs, poolsFrom } from "./_pools.js";
import { kindOf, sortListed } from "./_riskbase.js";
import { liquidityFlag, meaningOf, NOTHING_FOUND } from "./_riskscore.js";

const ZERO = "0x0000000000000000000000000000000000000000";
const DEAD = "0x000000000000000000000000000000000000dead";
const LOCKER = "0x267444d099b10fb5ed7c3cc7b7c767adca574952"; // PonsV2LaunchLocker: no way to send tokens out
// Every token the launchpad makes is this contract. One with no launch found means the launch couldn't be read.
export const LAUNCHPAD_TOKEN = "PonsV2LauncherToken";
/** The same for Pons V3, by the name its tokens' contract is verified under (checked on 12 launches, Dec 22, 2026). */
export const LAUNCHPAD_V3_TOKEN = "InkTideLauncherToken";
const LAUNCHPAD_TOKENS = new Set([LAUNCHPAD_TOKEN, LAUNCHPAD_V3_TOKEN]);
// The EIP-1967 admin slot: who can upgrade a transparent proxy (empty for UUPS, where the implementation decides).
const ADMIN_SLOT = "0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103";
// Proxies whose implementation is fixed when they're made: a minimal clone can't be upgraded.
const FIXED_PROXIES = new Set(["eip1167", "clone_with_immutable_arguments"]);
const CLASSIFIED = 40; // biggest balances checked for being a pool or a launch contract
// Contracts set apart by name. Unlike on Base, a vault isn't one: here vaults are lending and yield vaults holding
// their depositors' tokens, counted with the other contracts.
const SET_APART = /lock|vesting|bonding|curve|launch|airdrop/i;
// Safe multisigs are proxies of this kind: a wallet with several keys, so they count as wallets. So do contracts
// named as someone's reserve: a treasury or an escrow holds supply for whoever controls it.
const MULTISIG = "master_copy";
const OWNED = /treasury|reserve|escrow|multisig|team/i;
const BS = { waitMs: 8_000, tries: 2 }; // Token Report waits for this check: two tries, not four
const control = parseAbi(["function owner() view returns (address)", "function paused() view returns (bool)"]);

const pct = (part, whole) => (whole > 0n ? Number((part * 1_000_000n) / whole) / 10_000 : 0);
const low = (a) => String(a ?? "").toLowerCase();
const isAddr = (a) => /^0x[0-9a-f]{40}$/.test(a);
const desc = (x, y) => (y[1] > x[1] ? 1 : y[1] < x[1] ? -1 : 0);

export const NOT_LAUNCHPAD_NOTE =
  "Not launched on the Robinhood Chain launchpad: there's no bonding curve or launch block to read, so the checks that need them didn't run (risk.checks.notRun). The token's contract was read instead.";

/** The contract block from Blockscout's address page and what the chain answered (null where it didn't). */
export function contractFacts(about, { owner = null, paused = null, admin = null } = {}) {
  const type = about?.proxy_type ?? null;
  const impl = about?.implementations?.[0];
  const proxy =
    type && type !== "eip7702"
      ? {
          type,
          upgradeable: !FIXED_PROXIES.has(type),
          implementation: isAddr(low(impl?.address_hash ?? impl?.address)) ? low(impl.address_hash ?? impl.address) : null,
          admin: isAddr(low(admin)) && low(admin) !== ZERO ? low(admin) : null,
        }
      : null;
  const o = isAddr(low(owner)) ? low(owner) : null;
  return {
    name: about?.name ?? null,
    verified: typeof about?.is_verified === "boolean" ? about.is_verified : null,
    scam: about?.is_scam === true,
    proxy,
    owner: o,
    ownerRenounced: o === null ? null : o === ZERO || o === DEAD,
    paused: typeof paused === "boolean" ? paused : null,
  };
}

/** The contract's warning signs as [points, text]. */
export function contractFlags(c) {
  const out = [];
  if (c.paused) out.push([3, "The token contract says it is paused: transfers may be blocked"]);
  if (c.scam) out.push([3, "Blockscout marks this token as a scam"]);
  if (c.verified === false) out.push([2, "The contract's source code isn't verified, so what it can do can't be read"]);
  if (c.proxy?.upgradeable) out.push([1, "The token is an upgradeable proxy: whoever controls it can change how it works"]);
  if (c.ownerRenounced === false) out.push([1, "The contract still has an owner, who may be able to change its settings"]);
  return out;
}

/** The admin an EIP-1967 storage word names, or null. */
export const adminOf = (word) => (typeof word === "string" && word.length >= 42 ? `0x${word.slice(-40)}`.toLowerCase() : null);

/**
 * Risk Checker's answer for a Robinhood Chain token with no launch on the launchpad: { status, body }, or null when
 * the address isn't a token on Robinhood Chain (risk.js then answers its own 404, so a Base token is still found).
 */
export async function checkContractRisk(token) {
  const chain = CHAINS.robinhood;
  const client = chain.client;
  const [meta, supply] = await Promise.all([
    tokenMeta(token),
    client.readContract({ address: token, abi: erc20, functionName: "totalSupply" }).catch(() => null),
  ]);
  if (supply === null || meta.symbol === null) return null;

  const read = (functionName) => client.readContract({ address: token, abi: control, functionName }).catch(() => null);
  const failed = Symbol("failed");
  const [about, page, pairs, ethPrice, owner, paused] = await Promise.all([
    blockscout(`/api/v2/addresses/${token}`, {}, chain, BS).catch(() => failed),
    blockscout(`/api/v2/tokens/${token}/holders`, {}, chain, BS).catch(() => failed),
    fetchPairs(token),
    ethUsd().catch(() => null),
    read("owner"),
    read("paused"),
  ]);
  const unread = { status: 503, body: { error: "explorer_unavailable", message: "This token wasn't launched on the launchpad, so its contract and holders are read from Blockscout, which didn't answer. Try again in a minute." } };
  if (about === failed || page === failed) return unread;
  if (LAUNCHPAD_TOKENS.has(about?.name) || about?.implementations?.some((i) => LAUNCHPAD_TOKENS.has(i?.name))) {
    return { status: 503, body: { error: "launch_unread", message: "This is a launchpad token, but its launch couldn't be read right now. Try again in a minute." } };
  }
  if (!page?.items?.length) {
    return { status: 503, body: { error: "holders_unlisted", message: "This token wasn't launched on the launchpad, and Blockscout doesn't list its holders yet. Try again later." } };
  }

  const creationTx = about?.creation_transaction_hash ?? about?.creation_tx_hash ?? null;
  const [created, adminWord] = await Promise.all([
    creationTx ? blockscout(`/api/v2/transactions/${creationTx}`, {}, chain, BS).catch(() => null) : null,
    about?.proxy_type === "eip1967" ? client.getStorageAt({ address: token, slot: ADMIN_SLOT }).catch(() => null) : null,
  ]);
  const contract = contractFacts(about, { owner, paused, admin: adminOf(adminWord) });
  // Who sent the creating transaction, as Dev Wallet Tracker finds a creator; the creating contract when it's unknown.
  const creator = [low(created?.from?.hash), low(about?.creator_address_hash)].find(isAddr) ?? null;

  // ---- Holders: Blockscout's top holders, with pools, launch contracts and burns set apart.
  const pools = allPools(pairs, token, ethPrice);
  const known = {
    pools: new Set([chain.poolManager, ...pools.map((p) => p.id).filter(isAddr)]),
    launch: new Set([LOCKER]),
    people: new Set(),
    unnamed: new Set(),
    launchRecipients: new Set(),
  };
  sortListed(page.items, known, SET_APART);
  const balances = new Map(page.items.map((h) => [low(h.address?.hash), BigInt(h.value ?? 0)]));
  const biggest = [...balances].filter(([a, b]) => b > 0n && a !== ZERO && a !== DEAD).sort(desc);
  const kinds = await Promise.all(biggest.slice(0, CLASSIFIED).map(async ([a]) => [a, await kindOf(a, token, known, client, { chain, launchName: SET_APART })]));
  for (const [a, k] of kinds) if (k === "pool") known.pools.add(a); else if (k === "launch") known.launch.add(a);
  const infra = (a) => a === ZERO || a === DEAD || known.pools.has(a) || known.launch.has(a);

  const sum = (pred) => [...balances].reduce((s, [a, b]) => (b > 0n && pred(a) ? s + b : s), 0n);
  const inPool = sum((a) => known.pools.has(a));
  const locked = sum((a) => known.launch.has(a));
  const deadHeld = balances.get(DEAD) ?? 0n;
  const circulating = supply - inPool - locked - deadHeld;
  const listedAs = new Map(page.items.map((h) => [low(h.address?.hash), h.address ?? {}]));
  const isWallet = (a) => {
    const x = listedAs.get(a);
    return !x?.is_contract || x.proxy_type === "eip7702" || x.proxy_type === MULTISIG || OWNED.test(x.name ?? "");
  };
  const others = biggest.filter(([a]) => !infra(a));
  const holders = others.filter(([a]) => isWallet(a));
  const named = sum((a) => !infra(a) && !isWallet(a) && Boolean(listedAs.get(a)?.name));
  const unnamed = sum((a) => !infra(a) && !isWallet(a) && !listedAs.get(a)?.name);
  // Blockscout counts every address with a balance, pools, launch contracts and burns among them.
  const listedCount = Number(about?.token?.holders_count);
  const infraListed = [...balances].filter(([a, b]) => b > 0n && infra(a)).length;
  const holderCount = Number.isFinite(listedCount) ? Math.max(0, listedCount - infraListed) : null;
  const top10 = holders.slice(0, 10).reduce((s, [, b]) => s + b, 0n);
  const creatorHolds = creator
    ? balances.get(creator) ?? (await client.readContract({ address: token, abi: erc20, functionName: "balanceOf", args: [creator] }).catch(() => 0n))
    : 0n;

  // ---- Market: the deepest pool against USDG, WETH or ETH that DexScreener lists.
  const main = poolsFrom(pairs, token, ethPrice)[0] ?? null;
  const raw = main ? (pairs ?? []).find((p) => low(p.pairAddress) === main.id) ?? null : null;
  const num = (v) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v));
  // A day's trades and volume are every pool's, added up: the deepest pool often isn't the busiest.
  const day = dayTotals(pairs, token);
  const { buys: buys24h, sells: sells24h } = day;

  // ---- Flags and score: the launchpad check's thresholds, shares of circulating supply, then the contract's own.
  const flags = [];
  let score = 0;
  const flag = (points, text) => { score += points; flags.push({ severity: points >= 3 ? "high" : points >= 2 ? "medium" : "low", text }); };
  const largest = holders[0] ? pct(holders[0][1], circulating) : 0;
  const top10Share = pct(top10, circulating);
  const creatorShare = pct(creatorHolds, supply);
  const unnamedShare = pct(unnamed, circulating);

  // A reserve contract is named for what it is; a wallet is a wallet.
  const reserve = holders[0] && listedAs.get(holders[0][0])?.is_contract && OWNED.test(listedAs.get(holders[0][0])?.name ?? "") ? listedAs.get(holders[0][0]).name : null;
  const one = reserve ? `One contract, ${reserve},` : "One wallet";
  if (largest >= 30) flag(3, `${one} holds ${largest.toFixed(1)}% of circulating supply`);
  else if (largest >= 15) flag(2, `${reserve ? one : "The largest wallet"} holds ${largest.toFixed(1)}% of circulating supply`);
  if (top10Share >= 70) flag(3, `Top 10 holders hold ${top10Share.toFixed(1)}% of circulating supply`);
  else if (top10Share >= 45) flag(2, `Top 10 holders hold ${top10Share.toFixed(1)}% of circulating supply`);
  if (creatorShare >= 10) flag(3, `The creator still holds ${creatorShare.toFixed(1)}% of total supply`);
  else if (creatorShare >= 3) flag(1, `The creator holds ${creatorShare.toFixed(1)}% of total supply`);
  if (holderCount === 0) flag(2, "No wallet holds this token outside its pools and launch contracts");
  else if (holderCount !== null && holderCount < 20) flag(2, `Only ${holderCount} holders so far`);
  if (unnamedShare >= 40) flag(2, `Unnamed contracts hold ${unnamedShare.toFixed(1)}% of circulating supply: what they are can't be told`);
  else if (unnamedShare >= 20) flag(1, `Unnamed contracts hold ${unnamedShare.toFixed(1)}% of circulating supply`);
  if (sells24h !== null && buys24h !== null && sells24h > buys24h * 1.5 && sells24h >= 10) flag(1, "More sells than buys in the last 24 hours");
  for (const [points, text] of contractFlags(contract)) flag(points, text);
  // What a seller could get out: the same rule as for a graduated launchpad token (_riskscore.js). With no pool
  // listed and none of the token in the PoolManager, there's nowhere to sell; a pool against another token is unjudged.
  const thin = main ? liquidityFlag({ exitUsd: main.exitLiquidityUsd, quoteSymbol: main.quoteSymbol }) : null;
  if (thin) flag(thin.points, thin.text);
  const noPool = Array.isArray(pairs) && !pools.length && inPool === 0n;
  if (noPool) flag(2, "No trading pool found for this token");
  if (!flags.length) flags.push({ severity: "info", text: NOTHING_FOUND });
  const level = score >= 6 ? "high" : score >= 3 ? "medium" : "low";
  const liquidityRan = Boolean(main) || noPool;
  const sellsRan = sells24h !== null && buys24h !== null;
  const checks = {
    ran: ["holderConcentration", "creatorHoldings", ...(holderCount !== null ? ["holderCount"] : []), ...(sellsRan ? ["sells24h"] : []), "contract", ...(liquidityRan ? ["liquidity"] : [])],
    notRun: ["creatorSales", "launchBlockBuyers", "botVolume", ...(holderCount !== null ? [] : ["holderCount"]), ...(sellsRan ? [] : ["sells24h"]), ...(liquidityRan ? [] : ["liquidity"])],
  };

  const unit = 10 ** meta.decimals;
  const priceUsd = main?.listedUsd ?? pools[0]?.listedUsd ?? null;
  const topKinds = await addressKinds(holders.slice(0, 5).map(([a]) => a), chain);
  return {
    status: 200,
    body: {
      token,
      name: meta.name,
      symbol: meta.symbol,
      chain: "Robinhood Chain",
      risk: { level, score, meaning: meaningOf(score, level), flags, checks },
      launch: {
        launchedAt: created?.timestamp ? new Date(created.timestamp).toISOString() : null,
        creator,
        launchpad: null,
        curve: null,
        launchTx: creationTx,
        from: "the transaction that created the contract",
      },
      contract,
      holders: {
        count: holderCount,
        from: "the top holders Blockscout lists",
        // Shares of circulating supply. The largest and the top 10 are wallets (Safes and reserve contracts too); other
        // contracts are counted apart.
        largestPercent: largest,
        top10Percent: top10Share,
        contractsPercent: { named: pct(named, circulating), unnamed: unnamedShare },
        top: holders.slice(0, 5).map(([address, b]) => ({ address, percent: pct(b, circulating), tokens: Number(b) / unit, kind: topKinds.get(address)?.kind ?? null })),
      },
      supply: {
        total: Number(supply) / unit,
        inCurvePercent: null,
        inPoolPercent: pct(inPool, supply),
        burnedPercent: pct(deadHeld, supply),
        lockedPercent: pct(locked, supply),
        lockedNote: locked > 0n ? "Held by contracts named as lockers, vesting or launch contracts. Some of it may be released later." : null,
        creatorPercent: creatorShare,
        launchBlockBuyers: null,
        launchBlockBuyersPercent: null,
      },
      trading: {
        buys: null,
        sells: null,
        buys24h,
        sells24h,
        uniqueBuyers: null,
        stillHolding: null,
        volume24hUsd: day.volumeUsd,
        volumeFrom: day.from,
        volumeEth: null,
        curve: null,
        // The deepest pool, with its own share of the day's volume.
        pool: main && { dex: main.dex, version: main.version, pair: main.id, quote: main.quoteSymbol, liquidityUsd: main.liquidityUsd, exitUsd: main.exitLiquidityUsd, volume24hUsd: main.volume24hUsd, url: raw?.url ?? null },
      },
      history: { transfers: null, launchpad: false, note: NOT_LAUNCHPAD_NOTE },
      market: {
        priceEth: priceUsd !== null && ethPrice ? priceUsd / ethPrice : null,
        priceUsd,
        priceSource: priceUsd !== null ? "dexscreener" : null,
        graduated: null,
        marketCapUsd: num(raw?.marketCap) ?? (priceUsd !== null ? (priceUsd * Number(supply)) / unit : null),
        exitLiquidityUsd: main ? Math.round(main.exitLiquidityUsd) : null,
        exitLiquidityFrom: main ? "deepest pool on DexScreener" : null,
        curveProgress: null,
      },
      explorer: `${chain.explorer}/token/${token}`,
      note: "Heuristic from public on-chain data, not financial advice. A low score does not make a token safe. Not a launchpad token: prices and pools come from DexScreener, holders from Blockscout.",
      updatedAt: new Date().toISOString(),
    },
  };
}

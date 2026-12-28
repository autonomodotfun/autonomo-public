import "server-only";
import { eq, inArray } from "drizzle-orm";
import { unstable_cache } from "next/cache";
import { getAddress, isAddress, type Address, type Hex } from "viem";
import { getDb, schema } from "@/db";
import { limitedAtBuild } from "@/lib/prerender";
import { SLASH_EVIDENCE, type SlashEvidence } from "@/data/bond-evidence";
import { bondAbi, bondStanding, bondTokensFor, foldSlashLogs, lockStanding, type BondState, type FoldedSlash } from "@/lib/trust/bond-rules";
import { badgeClient } from "@/lib/trust/badge-client";
import { shortWait } from "@/lib/trust/badge-wait";
import { weeklyPriceUsd } from "@/lib/trust/verified";

// The provider bond, read from the chain (contracts/robinhood/src/ProviderBondV2.sol). A creator locks $AUTONOMO from the
// wallet that gets paid. If a bonded API takes payments and doesn't deliver, part of the bond is slashed: a share
// refunds the payer and the rest is burned. The rules that don't need the chain are in bond-rules.ts.
// Everything here is read through the public RPC, with reads made together sent as one call (badge-client.ts).
//
// Bonded means about $100 of $AUTONOMO (PROVIDER_BOND_USD), turned into tokens once a week at the previous week's
// average price, the same price Verified uses. A wallet that qualifies is locked at that amount, like Verified: it never
// has to lock more, so a price drop doesn't take the badge away, and the amount moves down if the weekly one falls
// below it (table bonded_wallets). The contract's own minBond is only a floor under that amount.
//
// The site only reads. Creators send their own transactions, and Autonomo's slasher and owner wallets are never on
// the server.
//
// Env:
//   PROVIDER_BOND               The deployed ProviderBondV2. Without it there is no bond on the site. Version 1 can't
//                               be read: it has no activeSlashOf.
//   PROVIDER_BOND_START_BLOCK   The block it was deployed in, where the search for slashes starts.
//   PROVIDER_BOND_REFUND_WALLET Optional. Autonomo's refund wallet: a slash names it as the payer when several agents
//                               lost money, and it passes the refund on to each of them.
//   PROVIDER_BOND_USD           Optional. Dollar value of the Bonded amount (default 100).

function envAddress(name: string) {
  const v = process.env[name]?.trim();
  return v && isAddress(v) ? getAddress(v) : null;
}

export const bondContract = () => envAddress("PROVIDER_BOND");
export const bondEnabled = () => bondContract() !== null;
export const bondRefundWallet = () => envAddress("PROVIDER_BOND_REFUND_WALLET");

const BOND_TAG = "bond";

export type BondSettings = {
  minBond: string;
  cooldownS: number;
  disputeWindowS: number;
  maxSlashBps: number;
  refundBps: number;
  slasher: string;
  owner: string;
  totalBonded: string;
};

async function readSettings(bond: Address): Promise<BondSettings> {
  const at = { address: bond, abi: bondAbi } as const;
  const [minBond, cooldown, disputeWindow, maxSlashBps, refundBps, slasher, owner, totalBonded] = await Promise.all([
    badgeClient.readContract({ ...at, functionName: "minBond" }),
    badgeClient.readContract({ ...at, functionName: "cooldown" }),
    badgeClient.readContract({ ...at, functionName: "disputeWindow" }),
    badgeClient.readContract({ ...at, functionName: "maxSlashBps" }),
    badgeClient.readContract({ ...at, functionName: "refundBps" }),
    badgeClient.readContract({ ...at, functionName: "slasher" }),
    badgeClient.readContract({ ...at, functionName: "owner" }),
    badgeClient.readContract({ ...at, functionName: "totalBonded" }),
  ]);
  return {
    minBond: minBond.toString(),
    cooldownS: Number(cooldown),
    disputeWindowS: Number(disputeWindow),
    maxSlashBps,
    refundBps,
    slasher,
    owner,
    totalBonded: totalBonded.toString(),
  };
}

const cachedSettings = unstable_cache(readSettings, ["bond-settings"], { revalidate: 300, tags: [BOND_TAG] });

/** The contract's settings, kept for 5 minutes. Null while the bond is off; throws if the chain can't be read. */
export async function getBondSettings() {
  const bond = bondContract();
  return bond ? cachedSettings(bond) : null;
}

/** Dollar value of the Bonded amount. */
export function bondUsd() {
  const raw = process.env.PROVIDER_BOND_USD?.trim();
  return raw && /^\d+(\.\d+)?$/.test(raw) && Number(raw) > 0 ? Number(raw) : 100;
}

const WEI = 10n ** 18n;

/** This week's Bonded amount in whole tokens, never below the contract's minBond. Throws if no weekly price can be read. */
async function weeklyBondTokens(settings: BondSettings) {
  return bondTokensFor(bondUsd(), await weeklyPriceUsd(), Number(BigInt(settings.minBond) / WEI));
}

/** This week's Bonded amount for pages: whole tokens and its dollar value. Null while the bond is off or unreadable. */
export async function getBondRequirement() {
  const bond = bondContract();
  if (!bond) return null;
  try {
    return { tokens: await limitedAtBuild(async () => weeklyBondTokens(await cachedSettings(bond))), usd: bondUsd() };
  } catch (e) {
    console.error("bond amount failed", e);
    return null;
  }
}

/**
 * One wallet's bond, read now. The open slash is the contract's activeSlashOf, the one withdraw() itself checks: a
 * slash that expired or was voided stays in openSlashOf until someone clears it, but it holds nothing back.
 */
export async function readBondState(bond: Address, wallet: string): Promise<BondState> {
  const at = { address: bond, abi: bondAbi } as const;
  const who = getAddress(wallet);
  const [[amount, pendingWithdraw, withdrawReadyAt], nextSlashAt, openSlashId] = await Promise.all([
    badgeClient.readContract({ ...at, functionName: "bonds", args: [who] }),
    badgeClient.readContract({ ...at, functionName: "nextSlashAt", args: [who] }),
    badgeClient.readContract({ ...at, functionName: "activeSlashOf", args: [who] }),
  ]);
  return { amount, pendingWithdraw, withdrawReadyAt: Number(withdrawReadyAt), nextSlashAt: Number(nextSlashAt), openSlashId };
}

export type WalletBond = {
  wallet: string;
  /** Tokens that count, in the token's smallest unit. */
  active: string;
  amount: string;
  pendingWithdraw: string;
  withdrawReadyAt: number;
  /** Shows the Bonded badge: at or above its amount, and not slashed in the last 30 days. */
  bonded: boolean;
  /** At or above its amount, whatever its slash history. */
  meets: boolean;
  /** The amount this wallet is held to, in whole tokens: its locked amount, or this week's. */
  required: number;
  /** Whether that amount is locked for this wallet: it qualified, and the amount won't go up. */
  locked: boolean;
  /** When the badge comes back after a slash, in unix seconds; null when it isn't hidden. */
  hiddenUntil: number | null;
  /** The slash that can still run against this wallet, 0 when there is none. */
  openSlashId: number;
  /** Whether the wallet has any history with the bond: tokens locked, a slash that can still run, or one that ran. */
  known: boolean;
};

function describe(wallet: string, s: BondState, required: number, locked: boolean, now: number): WalletBond {
  const { active, meets, bonded, hiddenUntil } = bondStanding(s, BigInt(required) * WEI, now);
  return {
    wallet: wallet.toLowerCase(),
    active: active.toString(),
    amount: s.amount.toString(),
    pendingWithdraw: s.pendingWithdraw.toString(),
    withdrawReadyAt: s.withdrawReadyAt,
    bonded,
    meets,
    hiddenUntil,
    required,
    locked,
    openSlashId: Number(s.openSlashId),
    known: s.amount > 0n || s.nextSlashAt > 0 || s.openSlashId > 0n,
  };
}

/**
 * Applies the lock rules (lockStanding in bond-rules.ts) to each wallet and saves any change. If the database can't be
 * reached, every wallet is judged on the weekly amount, and locks are saved on a later read.
 */
async function applyLocks(wallets: string[], states: BondState[], weekly: number) {
  const out = new Map<string, { tokens: number; locked: boolean }>();
  const { bondedWallets } = schema;
  try {
    const db = await getDb();
    const rows = await db.select().from(bondedWallets).where(inArray(bondedWallets.wallet, wallets));
    const locks = new Map(rows.map((r) => [r.wallet, r.tokens]));
    for (const [i, wallet] of wallets.entries()) {
      const r = lockStanding(locks.get(wallet) ?? null, weekly, states[i].amount - states[i].pendingWithdraw);
      if (r.change === "drop") {
        await db.delete(bondedWallets).where(eq(bondedWallets.wallet, wallet));
      } else if (r.change === "lower") {
        await db.update(bondedWallets).set({ tokens: r.saveTokens, updatedAt: new Date() }).where(eq(bondedWallets.wallet, wallet));
      } else if (r.change === "insert") {
        await db.insert(bondedWallets).values({ wallet, tokens: r.saveTokens }).onConflictDoNothing();
      }
      out.set(wallet, { tokens: r.tokens, locked: r.locked });
    }
  } catch (e) {
    console.error("bond lock failed", e);
    for (const wallet of wallets) out.set(wallet, { tokens: weekly, locked: false });
  }
  return out;
}

/**
 * Where each wallet stands, read now, keyed by lowercased wallet. Empty while the bond is off. Throws if the chain or
 * the weekly price can't be read, so callers never cache a wrong "not bonded".
 */
export async function readWalletBonds(wallets: string[]): Promise<Record<string, WalletBond>> {
  const bond = bondContract();
  if (!bond || wallets.length === 0) return {};
  const settings = await cachedSettings(bond);
  const now = Math.floor(Date.now() / 1000);
  const unique = [...new Set(wallets.filter((w) => isAddress(w)).map((w) => w.toLowerCase()))];
  if (unique.length === 0) return {};
  const [states, weekly] = await Promise.all([Promise.all(unique.map((w) => readBondState(bond, w))), weeklyBondTokens(settings)]);
  const held = await applyLocks(unique, states, weekly);
  return Object.fromEntries(unique.map((w, i) => [w, describe(w, states[i], held.get(w)!.tokens, held.get(w)!.locked, now)]));
}

/**
 * One wallet's standing for its dashboard, read now. `heldBySlash` says whether a slash is holding back the withdrawal
 * the creator asked for: the contract blocks it only when a slash that can still run was opened before the wait ended.
 * Null while the bond is off or the chain can't be read.
 */
export async function walletBondOrNull(wallet: string) {
  const bond = bondContract();
  if (!bond) return null;
  try {
    const [settings, bonds] = await Promise.all([cachedSettings(bond), readWalletBonds([wallet])]);
    const mine = bonds[wallet.toLowerCase()];
    let heldBySlash = false;
    if (mine.openSlashId > 0 && BigInt(mine.pendingWithdraw) > 0n) {
      const [, proposedAt] = await badgeClient.readContract({ address: bond, abi: bondAbi, functionName: "slashes", args: [BigInt(mine.openSlashId)] });
      heldBySlash = Number(proposedAt) < mine.withdrawReadyAt;
    }
    return { contract: bond, settings, bond: mine, heldBySlash };
  } catch (e) {
    console.error("bond read failed", e);
    return null;
  }
}

// ---------- slashes ----------

/** A slash as the events tell it (foldSlashLogs in bond-rules.ts), with when it was opened and closed and its published evidence. */
export type SlashRecord = Omit<FoldedSlash, "closedBlock" | "proposedBlock"> & {
  /** When it was opened, in unix seconds. */
  proposedAt: number;
  closedAt: number | null;
  evidence: SlashEvidence | null;
};

// The chain's public RPC answers a search this wide for one contract and one event; a refusal for the range is split
// in two. Asked for several events at once it allows 100,000 blocks, so each event is searched on its own, one after
// the other to stay under its rate limit.
const LOG_RANGE = 5_000_000n;
const SLASH_EVENTS = bondAbi.filter((x) => x.type === "event");

type BondLog = Awaited<ReturnType<typeof eventLogs>>[number];

const eventLogs = (bond: Address, event: (typeof SLASH_EVENTS)[number], fromBlock: bigint, toBlock: bigint) =>
  badgeClient.getLogs({ address: bond, event, fromBlock, toBlock, strict: true });

async function slashLogs(bond: Address, fromBlock: bigint, toBlock: bigint) {
  const logs: BondLog[] = [];
  for (const event of SLASH_EVENTS) logs.push(...(await eventLogs(bond, event, fromBlock, toBlock)));
  return logs;
}

async function logsIn(bond: Address, from: bigint, to: bigint): Promise<BondLog[]> {
  try {
    return await slashLogs(bond, from, to);
  } catch (e) {
    const said = `${(e as { details?: string }).details ?? (e as Error).message}`;
    if ((e as { status?: number }).status === 429 || /too many requests|rate.?limit/i.test(said)) throw e;
    if (to - from < 500n || !/exceed|limit|too many|spans|allowed|range/i.test(said)) throw e;
    const mid = from + (to - from) / 2n;
    return [...(await logsIn(bond, from, mid)), ...(await logsIn(bond, mid + 1n, to))];
  }
}

// What this server has searched so far. The whole search is 4 requests for every week since the bond was deployed, and
// the badges' refresh runs it every 5 minutes (a cached read inside another one isn't served from the cache), so it
// goes on from here instead. One that was refused halfway goes on too. The newest blocks are searched again.
let searched: { of: string; next: bigint; logs: BondLog[] } | null = null;
const SEARCH_AGAIN = 1_000n;

export async function readSlashes(bond: Address, startBlock: string): Promise<SlashRecord[]> {
  // Slashes are numbered from 1, so the contract itself says when there has never been one: then nothing is searched.
  if ((await badgeClient.readContract({ address: bond, abi: bondAbi, functionName: "nextSlashId" })) === 1n) return [];
  const latest = await badgeClient.getBlockNumber({ cacheTime: 0 });
  const of = `${bond}-${startBlock}`;
  const before = searched?.of === of ? searched : { next: BigInt(startBlock), logs: [] };
  const logs = [...before.logs];
  for (let from = before.next; from <= latest; from += LOG_RANGE) {
    const to = from + LOG_RANGE - 1n < latest ? from + LOG_RANGE - 1n : latest;
    logs.push(...(await logsIn(bond, from, to)));
    const settled = to + 1n - SEARCH_AGAIN;
    const next = settled > from ? settled : from;
    searched = { of, next, logs: logs.filter((l) => l.blockNumber < next) };
  }
  logs.sort((x, y) => (x.blockNumber === y.blockNumber ? x.logIndex - y.logIndex : x.blockNumber < y.blockNumber ? -1 : 1));

  const times = new Map<bigint, number>();
  const timeOf = async (block: bigint) => {
    let t = times.get(block);
    if (t === undefined) {
      t = Number((await badgeClient.getBlock({ blockNumber: block })).timestamp);
      times.set(block, t);
    }
    return t;
  };

  const out: SlashRecord[] = [];
  for (const { closedBlock, proposedBlock, ...slash } of foldSlashLogs(logs)) {
    out.push({
      ...slash,
      proposedAt: await timeOf(proposedBlock),
      closedAt: closedBlock === null ? null : await timeOf(closedBlock),
      evidence: SLASH_EVIDENCE[slash.id] ?? null,
    });
  }
  return out;
}

// Slashes are rare, so the list is read once an hour. A slash that runs still takes the slashed wallet's badge down
// within 5 minutes (nextSlashAt, read with its bond); only an API that carries one from a wallet it was paid at before
// waits for the list (bond-carry.ts).
const cachedSlashes = unstable_cache(shortWait(readSlashes), ["bond-slashes-2"], { revalidate: 3_600, tags: [BOND_TAG] });

/**
 * Every slash ever opened, newest first, kept for an hour. Empty while the bond is off. Throws if the chain can't
 * be read or the start block isn't set, so a page can say the list is unavailable instead of showing none.
 */
export async function getSlashes(): Promise<SlashRecord[]> {
  const bond = bondContract();
  if (!bond) return [];
  const startBlock = process.env.PROVIDER_BOND_START_BLOCK?.trim();
  if (!startBlock || !/^\d+$/.test(startBlock)) throw new Error("PROVIDER_BOND_START_BLOCK is not set");
  return cachedSlashes(bond, startBlock);
}

/** getSlashes, or null when the list can't be read, for pages that still render without it. */
export async function slashesOrNull() {
  try {
    return await limitedAtBuild(getSlashes);
  } catch (e) {
    console.error("bond slashes failed", e);
    return null;
  }
}

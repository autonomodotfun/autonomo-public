import { formatUnits } from "viem";

// Guards on the daily burn run. They exist because two addresses and one key sit under every burn:
// - the keeper key states the Base total that caps what the MirrorBurnPot may send, and that total can never go down
//   on-chain. So the app states the total from its own records only, and stops if the contract's is ever higher.
// - the pot's float is all a stolen keeper key could send into a buyback, so it's kept small.
// - every splitter sends its 5% to one shared address per chain (the BuybackBurner, the reserve Safe on Base) before
//   the creator's share. If the token's issuer froze that address, every creator's flush would fail.
// Each returns a sentence for a person to act on, or null when there is nothing to do.

/** The most USDG the mirror burn pot should hold. A float this size leaves a stolen keeper key nothing to gain. */
export const MIRROR_FLOAT_CAP_USDG = 100_000_000n; // 100 USDG

const usd = (atomic: bigint) => formatUnits(atomic, 6);

/**
 * The pot's on-chain total must never be above what our records count. It is only written by the keeper, with the
 * total the app gave it, so a higher one means the keeper key wrote it without the app, or call records were removed.
 * Sending anyway would release money on a total we can't account for.
 */
export function mirrorTotalProblem(counted: bigint, onChain: bigint): string | null {
  if (onChain <= counted) return null;
  return (
    `Mirror burn stopped: the pot's on-chain total of Base payments (${usd(onChain)}) is above our records (${usd(counted)}). ` +
    "Nothing was sent. Check the keeper key and the call records. If the key was used without the app: replace the keeper, " +
    "withdraw the float to the owner and deploy a new pot, since the on-chain total can't be lowered."
  );
}

/** The float is above its cap: the excess should go back to the owner. */
export function floatProblem(held: bigint, cap: bigint = MIRROR_FLOAT_CAP_USDG): string | null {
  if (held <= cap) return null;
  return `The mirror burn pot holds ${usd(held)} USDG, above its ${usd(cap)} USDG cap. Withdraw ${usd(held - cap)} USDG to the owner.`;
}

/** The shared address every Robinhood Chain splitter pays its 5% to is frozen by USDG's issuer. */
export function frozenProblem(frozen: boolean, buybackBurner: string): string | null {
  if (!frozen) return null;
  return (
    `USDG has frozen the BuybackBurner (${buybackBurner}). Every creator's USDG flush on Robinhood Chain fails until ` +
    "the freeze is lifted. Raise it with the issuer."
  );
}

/** The shared address every Base splitter pays its 5% to is blacklisted by USDC's issuer. */
export function blacklistedProblem(blacklisted: boolean, reserve: string): string | null {
  if (!blacklisted) return null;
  return (
    `USDC has blacklisted the Base reserve Safe (${reserve}). Every creator's flush on Base fails until it is lifted. ` +
    "Raise it with the issuer."
  );
}

// ---------- who the daily run flushes, and how much it may spend doing it ----------
// A splitter's address exists before the splitter does: the first flush deploys it, and the keeper pays for that,
// about a million gas. Anyone can launch an API and send its splitter a few cents, so "it holds money" can't be the
// reason to flush. The run only looks at payees whose APIs had paid calls lately (burn-targets.ts), deploys a few new
// splitters per run, biggest first, and tells a person when more are waiting.

/** New splitters the keeper will deploy in one daily run. The rest wait for the next run. */
export const MAX_DEPLOYS_PER_RUN = 5;

export type FlushCandidate = { deployed: boolean; usdg: bigint; autonomo: bigint };

/**
 * Which splitters to flush now. One that is already deployed costs a plain flush and always goes. One that isn't is
 * a deployment, and only `maxDeploys` of those go per run: the ones holding the most, so a row of new API creators
 * with a few cents each can't hold up one with real earnings.
 */
export function planFlushes<T extends FlushCandidate>(candidates: T[], maxDeploys: number = MAX_DEPLOYS_PER_RUN): { now: T[]; waiting: T[] } {
  const bySize = (a: T, b: T) => (a.usdg !== b.usdg ? (a.usdg > b.usdg ? -1 : 1) : a.autonomo === b.autonomo ? 0 : a.autonomo > b.autonomo ? -1 : 1);
  const fresh = candidates.filter((c) => !c.deployed).sort(bySize);
  return { now: [...candidates.filter((c) => c.deployed), ...fresh.slice(0, maxDeploys)], waiting: fresh.slice(maxDeploys) };
}

/** More new splitters than one run deploys: someone should look at whether they are real creators. */
export function waitingProblem(waiting: number, chain: string, maxDeploys: number = MAX_DEPLOYS_PER_RUN): string | null {
  if (waiting <= 0) return null;
  return (
    `${waiting} new splitter${waiting === 1 ? " is" : "s are"} waiting to be deployed on ${chain}: the daily run deploys ${maxDeploys} at a time, ` +
    "the ones holding the most first. Many at once can be someone making the keeper pay for deployments. Check the newest APIs in /admin."
  );
}

/** The run stopped flushing to leave time for its other steps. What it didn't reach goes in the next run. */
export function unreachedProblem(unreached: number): string | null {
  if (unreached <= 0) return null;
  return `The daily burn run ran out of time with ${unreached} payee${unreached === 1 ? "" : "s"} not checked. They are checked in the next run. If this repeats, the run needs splitting.`;
}

// Gas for a week of daily runs, on the generous side: every run deploying its full allowance of splitters, plus
// its flushes, the mirror and the buybacks.
const DEPLOY_GAS = 1_100_000n;
const REST_OF_RUN_GAS = 1_500_000n;
export const WEEK_OF_RUNS_GAS = 7n * (BigInt(MAX_DEPLOYS_PER_RUN) * DEPLOY_GAS + REST_OF_RUN_GAS);

/**
 * The keeper pays the gas for every flush, buyback and mirror. With none left, all three stop, and nothing says so:
 * the transactions just fail. This speaks up while there is still a week's worth, at today's gas price.
 */
export function keeperGasProblem(balance: bigint, gasPrice: bigint, keeper: string, chain: string): string | null {
  const week = WEEK_OF_RUNS_GAS * gasPrice;
  if (balance >= week) return null;
  return (
    `The burn keeper (${keeper}) holds ${formatUnits(balance, 18)} ETH on ${chain}, less than a week of daily runs costs at today's gas price ` +
    `(${formatUnits(week, 18)} ETH). Send it ETH: when it runs out, flushes, buybacks and the mirror burn stop.`
  );
}

// ---------- reading burn receipts from the chain ----------
//
// Anyone can launch an API, and a wallet is "ever paid" after one paid call. Reading each splitter's events on its own
// made the receipts step one search per splitter, so a few hundred throwaway APIs could push the run past its time
// limit. One search now names every splitter, and the run's checks no longer wait behind this step at all.

/** The most blocks one log search may span when it names several addresses. Robinhood Chain's public RPC allows 100,000. */
export const MANY_ADDRESS_RANGE = 100_000n;
/** The most addresses in one log search. The public RPC allows 1,000 addresses and topics together. */
export const MAX_ADDRESSES_PER_SEARCH = 900;

export function chunks<T>(list: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/**
 * Reads events of many addresses from block `from` to `latest`, window by window, oldest first. Each window is one
 * search per group of MAX_ADDRESSES_PER_SEARCH addresses, so the number of searches follows the blocks to read, not
 * the number of addresses. It stops before a window it has no time left for.
 *
 * `scannedTo` is the last block it finished, or null when it finished none: the next run reads on from there, so
 * nothing is read twice and nothing is skipped. A search that fails throws, and the caller then saves nothing.
 */
export async function readInWindows<T>(opts: {
  from: bigint;
  latest: bigint;
  addresses: string[];
  read: (addresses: string[], from: bigint, to: bigint) => Promise<T[]>;
  outOfTime: () => boolean;
  range?: bigint;
  perSearch?: number;
}): Promise<{ rows: T[]; scannedTo: bigint | null }> {
  const { from, latest, addresses, read, outOfTime } = opts;
  if (from > latest) return { rows: [], scannedTo: null };
  // With nobody to read, the whole stretch counts as read.
  if (addresses.length === 0) return { rows: [], scannedTo: latest };
  const range = opts.range ?? MANY_ADDRESS_RANGE;
  const groups = chunks(addresses, opts.perSearch ?? MAX_ADDRESSES_PER_SEARCH);
  const rows: T[] = [];
  let scannedTo: bigint | null = null;
  for (let start = from; start <= latest; start += range) {
    if (outOfTime()) break;
    const end = start + range - 1n < latest ? start + range - 1n : latest;
    for (const group of groups) rows.push(...(await read(group, start, end)));
    scannedTo = end;
  }
  return { rows, scannedTo };
}

/** The receipts step stopped early: how much of the chain is left for the next run. Null when it caught up. */
export function receiptsBehindProblem(blocksLeft: bigint): string | null {
  if (blocksLeft <= 0n) return null;
  return `The burn receipts are ${blocksLeft.toLocaleString("en-US")} blocks behind: the run stopped reading to stay inside its time. The next run reads on from there, and /burn catches up then.`;
}

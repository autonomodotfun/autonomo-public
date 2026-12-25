import "server-only";
import { and, desc, eq, sql } from "drizzle-orm";
import { limitedAtBuild, untilLocalDbIsFree } from "@/lib/prerender";
import { revalidateTag, unstable_cache } from "next/cache";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  getAddress,
  http,
  isAddress,
  parseAbi,
  parseAbiItem,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { base } from "viem/chains";
import { getDb, schema } from "@/db";
import { TOKEN } from "@/lib/constants";
import {
  blacklistedProblem, chunks, floatProblem, frozenProblem, keeperGasProblem, mirrorTotalProblem, planFlushes, readInWindows, receiptsBehindProblem,
  unreachedProblem, waitingProblem,
} from "@/lib/payments/burn-guard";
import { burnStateOf, paidOnBase, setBurnState } from "@/lib/payments/burn-state";
import { everPaid, flushTargets } from "@/lib/payments/burn-targets";
import { USDC_BASE, USDG } from "@/lib/payments/payments";

// Burn on paid calls. Each payee gets its own BurnSplitter contract (contracts/robinhood/src/BurnSplitter.sol), and gateways are
// paid there instead of to the payee. Flushing a splitter sends 5% of $AUTONOMO to the dead address and 5% of USDG
// to the BuybackBurner, which buys $AUTONOMO with it and burns that; the payee gets the rest. Verified still checks
// the payee, since the splitter holds nothing for long.
//
// A payment flushes its payee's splitter once that holds 1,000 $AUTONOMO or 0.10 USDG, and a daily run catches anyone below
// that. The keeper is its own wallet: flushing from the facilitator could clash with a payment it's settling at the same moment.
//
// The keeper pays the gas, and a splitter's first flush deploys it, which costs far more than a flush. So the keeper
// never spends because an address holds money, which anyone can arrange for a few cents: the daily run only looks at
// payees whose APIs had settled paid calls lately (burn-targets.ts), and only it deploys splitters, a few per run
// (burn-guard.ts). A payment flushes a splitter that already exists and leaves a new one for the daily run.
//
// Env:
//   BURN_SPLITTER_FACTORY   The deployed BurnSplitterFactory. Without it, payments go straight to payees as before.
//   BURN_SPLITTER_FACTORY_PREVIOUS
//                           The factory used before the current one, after a switch (v1 to BurnSplitterFactoryV2). New
//                           payments go to the current factory's splitters; the daily run still flushes the previous
//                           ones, which can hold payments from before the switch, and their burns still count on /burn.
//   BUYBACK_BURNER          The deployed BuybackBurner.
//   BURN_KEEPER_PRIVATE_KEY The BuybackBurner's keeper: a gas-only wallet that flushes and runs buybacks.
//   BURN_START_BLOCK        The block the contracts were deployed in, where the search for burn receipts starts.
//   MIRROR_BURN_POT         The deployed MirrorBurnPot, for the mirror burn of payments on Base (see below).
//   ALERT_TELEGRAM_CHAT_ID  Where the daily run's alerts go (src/lib/alerts.ts). Without it they only reach the log.
//   BASE_SPLITTER_FACTORY   The BurnSplitterFactory deployed on Base, for creator APIs paid in USDC there (see below).
//                           Without it, only official APIs take Base.

export const BURN_BPS = 500;
export const BURN_DEAD = "0x000000000000000000000000000000000000dEaD";

const factoryAbi = parseAbi([
  "function splitterOf(address recipient) view returns (address)",
  "function flush(address recipient, address[] tokens) returns (address)",
]);
const buybackAbi = parseAbi([
  "function buyAndBurn(uint256 usdgIn, uint256 minOut) returns (uint256)",
  "function keeper() view returns (address)",
]);
const balanceAbi = parseAbi(["function balanceOf(address) view returns (uint256)"]);
const flushedEvent = parseAbiItem("event Flushed(address indexed token, uint256 toRecipient, uint256 toBurn)");
const boughtEvent = parseAbiItem("event BoughtAndBurned(uint256 usdgIn, uint256 ethIn, uint256 autonomoBurned)");
const burnedEvent = parseAbiItem("event Burned(uint256 autonomoBurned)");

const robinhood = defineChain({
  id: TOKEN.chainId,
  name: TOKEN.chainName,
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [TOKEN.rpcUrl] } },
});
const transport = () => http(process.env.ROBINHOOD_RPC_URL?.trim() || TOKEN.rpcUrl, { timeout: 15_000 });
const publicClient = createPublicClient({ chain: robinhood, transport: transport() });

function envAddress(name: string) {
  const v = process.env[name]?.trim();
  return v && isAddress(v) ? getAddress(v) : null;
}

export const burnFactory = () => envAddress("BURN_SPLITTER_FACTORY");
/** The factory before the current one, while its splitters may still hold payments. Null when unset or the same. */
export const previousBurnFactory = () => {
  const previous = envAddress("BURN_SPLITTER_FACTORY_PREVIOUS");
  return previous && previous !== burnFactory() ? previous : null;
};
export const buybackBurner = () => envAddress("BUYBACK_BURNER");
export const burnEnabled = () => burnFactory() !== null;
/** The share of each payment that's burned, for pages to show; undefined while burning is off. */
export const burnPercent = () => (burnEnabled() ? BURN_BPS / 100 : undefined);

// A splitter's address only depends on the factory and the payee, so a lookup never goes stale.
const splitters = new Map<string, Address>();

async function splitterFrom(factory: Address, payee: string): Promise<Address> {
  const key = `${factory}:${payee.toLowerCase()}`;
  const hit = splitters.get(key);
  if (hit) return hit;
  const splitter = await publicClient.readContract({ address: factory, abi: factoryAbi, functionName: "splitterOf", args: [getAddress(payee)] });
  splitters.set(key, splitter);
  return splitter;
}

/** The address a payee's gateways are paid at: its splitter when burning is on, otherwise the payee itself. */
export async function payToFor(payee: string): Promise<string> {
  const factory = burnFactory();
  return factory ? splitterFrom(factory, payee) : payee;
}

// A payment flushes a splitter at these.
const FLUSH_AT_AUTONOMO = 1_000n * 10n ** 18n;
const FLUSH_AT_USDG = 100_000n; // 0.10 USDG
// Below these, gas would take too much of what a flush or a buyback moves, so even the daily run leaves them.
const MIN_FLUSH_AUTONOMO = 100n * 10n ** 18n;
const MIN_FLUSH_USDG = 100_000n; // 0.10 USDG
const MIN_BUYBACK_USDG = 100_000n; // 0.1 USDG
// The token's pool is thin: 100 USDG moves the price by about 1%, 1,000 by about 8%. Anything above this waits for later runs.
const MAX_BUYBACK_USDG = 100_000_000n; // 100 USDG
// The keeper quotes a buyback by simulating it, then accepts up to this much less when it lands.
const BUYBACK_SLIPPAGE_BPS = 200n;

export type BurnRun = {
  flushed: { payee: string; splitter: string; tx: string }[];
  baseFlushed: { payee: string; splitter: string; tx: string }[];
  mirror: { usdgSent: string; paidOnBase: string; stillOwed: string; tx: string } | null;
  buyback: { usdgIn: string; quotedBurn: string; tx: string } | null;
  /** A second buyback, with what this run's flushes sent to the BuybackBurner. */
  buybackAfterFlush: { usdgIn: string; quotedBurn: string; tx: string } | null;
  receipts: number;
  /** New splitters over this run's deployment allowance, on both chains. They wait for the next run. */
  waiting: number;
  /** Payees the run didn't get to before it stopped flushing to leave time for the rest. */
  unreached: number;
  errors: string[];
  /** What a person has to act on: a stopped mirror, a float above its cap, a frozen or blacklisted shared address. */
  alerts: string[];
};

function keeper() {
  const factory = burnFactory();
  const key = process.env.BURN_KEEPER_PRIVATE_KEY?.trim();
  if (!factory || !key) throw new Error("BURN_SPLITTER_FACTORY and BURN_KEEPER_PRIVATE_KEY must be set");
  const account = privateKeyToAccount(key as Hex);
  return { factory, account, wallet: createWalletClient({ account, chain: robinhood, transport: transport() }) };
}

type Keeper = ReturnType<typeof keeper>;

type Candidate = { payee: Address; factory: Address; splitter: Address; tokens: Address[]; deployed: boolean; usdg: bigint; autonomo: bigint };

/**
 * A payee's splitter, if it holds enough to be worth flushing, or with `atThreshold`, only once it reaches a threshold:
 * what it holds, and whether it exists yet (flushing one that doesn't deploys it first, at the keeper's cost). Null
 * when there is nothing to flush. Reads only.
 */
async function flushCandidate(payee: Address, factory: Address, atThreshold = false): Promise<Candidate | null> {
  const splitter = await splitterFrom(factory, payee);
  const [autonomo, usdg] = await Promise.all(
    [TOKEN.address, USDG.address].map((token) =>
      publicClient.readContract({ address: token as Address, abi: balanceAbi, functionName: "balanceOf", args: [splitter as Address] }),
    ),
  );
  if (atThreshold && autonomo < FLUSH_AT_AUTONOMO && usdg < FLUSH_AT_USDG) return null;
  const tokens: Address[] = [];
  if (autonomo >= MIN_FLUSH_AUTONOMO) tokens.push(TOKEN.address as Address);
  if (usdg >= MIN_FLUSH_USDG) tokens.push(USDG.address);
  if (!tokens.length) return null;
  const code = await publicClient.getCode({ address: splitter });
  return { payee, factory, splitter, tokens, deployed: Boolean(code && code !== "0x"), usdg, autonomo };
}

async function flush(k: Keeper, c: Candidate) {
  const hash = await k.wallet.writeContract({ address: c.factory, abi: factoryAbi, functionName: "flush", args: [c.payee, c.tokens] });
  await publicClient.waitForTransactionReceipt({ hash });
  return { payee: c.payee, splitter: c.splitter, tx: hash };
}

/** Buys back and burns with the USDG collected, once there's enough to be worth it. */
async function runBuyback(k: Keeper) {
  const buyback = buybackBurner();
  if (!buyback) return null;
  const held = await publicClient.readContract({ address: USDG.address, abi: balanceAbi, functionName: "balanceOf", args: [buyback] });
  if (held < MIN_BUYBACK_USDG) return null;
  const usdgIn = held < MAX_BUYBACK_USDG ? held : MAX_BUYBACK_USDG;
  const { result: quoted } = await publicClient.simulateContract({
    account: k.account,
    address: buyback,
    abi: buybackAbi,
    functionName: "buyAndBurn",
    args: [usdgIn, 1n],
  });
  const minOut = (quoted * (10_000n - BUYBACK_SLIPPAGE_BPS)) / 10_000n;
  const hash = await k.wallet.writeContract({ address: buyback, abi: buybackAbi, functionName: "buyAndBurn", args: [usdgIn, minOut] });
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`buyback reverted in ${hash}`);
  return { usdgIn: usdgIn.toString(), quotedBurn: quoted.toString(), tx: hash };
}

// The cron has 300 seconds (maxDuration in the route). Flushing stops here, so the steps after it always have time.
const FLUSH_UNTIL_MS = 170_000;
// Reading receipts stops here and goes on in the next run, so the run always ends by itself and saves what it read.
const RECEIPTS_UNTIL_MS = 260_000;

/**
 * The daily backup. In this order, so the steps the burn depends on never wait behind a long list of payees:
 * the mirror burn for Base, a buyback, then the flushes (payees with settled paid calls lately, a few new splitters
 * per run, and only until FLUSH_UNTIL_MS), a second buyback with what the flushes sent, the checks, and last the
 * receipts, which stop at RECEIPTS_UNTIL_MS and go on in the next run.
 */
export async function runBurnKeeper(): Promise<BurnRun> {
  const started = Date.now();
  const inTime = () => Date.now() - started < FLUSH_UNTIL_MS;
  const said = (e: unknown) => (e instanceof Error ? e.message : String(e));
  const k = keeper();
  const run: BurnRun = {
    flushed: [], baseFlushed: [], mirror: null, buyback: null, buybackAfterFlush: null, receipts: 0, waiting: 0, unreached: 0, errors: [], alerts: [],
  };

  // Before the buyback, so the mirrored USDG is bought and burned in the same run.
  try {
    run.mirror = await runMirror(k);
  } catch (e) {
    if (e instanceof MirrorStopped) run.alerts.push(e.message);
    run.errors.push(`mirror: ${said(e)}`);
  }

  try {
    run.buyback = await runBuyback(k);
  } catch (e) {
    run.errors.push(`buyback: ${said(e)}`);
  }

  let targets: Address[] = [];
  try {
    targets = await flushTargets(await getDb());
  } catch (e) {
    run.errors.push(`payees: ${said(e)}`);
  }
  const unreached = new Set<string>();

  // Robinhood Chain. Look first, then flush: which new splitters get deployed is decided over all of them.
  // The previous factory's splitters are looked at too, for payments that reached them before the switch.
  const previous = previousBurnFactory();
  const candidates: Candidate[] = [];
  for (const [i, payee] of targets.entries()) {
    if (!inTime()) {
      for (const left of targets.slice(i)) unreached.add(left);
      break;
    }
    for (const factory of previous ? [k.factory, previous] : [k.factory]) {
      try {
        const c = await flushCandidate(payee, factory);
        if (c) candidates.push(c);
      } catch (e) {
        run.errors.push(`flush ${payee}${factory === previous ? " (previous factory)" : ""}: ${said(e)}`);
      }
    }
  }
  const plan = planFlushes(candidates);
  for (const [i, c] of plan.now.entries()) {
    if (!inTime()) {
      for (const left of plan.now.slice(i)) unreached.add(left.payee);
      break;
    }
    try {
      run.flushed.push(await flush(k, c));
    } catch (e) {
      run.errors.push(`flush ${c.payee}${c.factory === previous ? " (previous factory)" : ""}: ${said(e)}`);
    }
  }
  const waitingHere = waitingProblem(plan.waiting.length, TOKEN.chainName);
  if (waitingHere) run.alerts.push(waitingHere);

  let waitingOnBase = 0;
  if (baseSplitterFactory()) {
    const onBase: BaseCandidate[] = [];
    for (const [i, payee] of targets.entries()) {
      if (!inTime()) {
        for (const left of targets.slice(i)) unreached.add(left);
        break;
      }
      try {
        const c = await baseFlushCandidate(payee);
        if (c) onBase.push(c);
      } catch (e) {
        run.errors.push(`base flush ${payee}: ${said(e)}`);
      }
    }
    const basePlan = planFlushes(onBase);
    waitingOnBase = basePlan.waiting.length;
    for (const [i, c] of basePlan.now.entries()) {
      if (!inTime()) {
        for (const left of basePlan.now.slice(i)) unreached.add(left.payee);
        break;
      }
      try {
        const flushed = await flushBase(c);
        if (flushed) run.baseFlushed.push(flushed);
      } catch (e) {
        run.errors.push(`base flush ${c.payee}: ${said(e)}`);
      }
    }
    const waitingThere = waitingProblem(waitingOnBase, "Base");
    if (waitingThere) run.alerts.push(waitingThere);
  }
  run.waiting = plan.waiting.length + waitingOnBase;
  run.unreached = unreached.size;
  const late = unreachedProblem(run.unreached);
  if (late) run.alerts.push(late);

  // What the flushes just sent to the BuybackBurner is bought and burned in this run too, when there is enough.
  if (run.flushed.length) {
    try {
      run.buybackAfterFlush = await runBuyback(k);
    } catch (e) {
      run.errors.push(`buyback after the flushes: ${said(e)}`);
    }
  }

  // The checks come before the receipts. Reading receipts is the one step whose length follows how much of the chain
  // there is to read, and a freeze or a low keeper must be reported whatever that step does.
  const watch = await watchBurn();
  run.alerts.push(...watch.alerts);
  run.errors.push(...watch.errors);

  try {
    const read = await syncBurnReceipts(() => Date.now() - started > RECEIPTS_UNTIL_MS);
    run.receipts = read.saved;
    const behind = receiptsBehindProblem(read.blocksLeft);
    if (behind) run.errors.push(`receipts: ${behind}`);
    revalidateTag(BURNS_TAG, "max");
  } catch (e) {
    run.errors.push(`receipts: ${said(e)}`);
  }
  return run;
}

/**
 * Called after each settled payment: flushes the payee's splitter once it reaches a threshold, then tries a buyback.
 * Simultaneous calls can both see the threshold, which only wastes a little gas: a flush can't send money anywhere else.
 * A failed flush isn't retried here, since the next payment or the daily run picks the money up.
 * A splitter that doesn't exist yet is left alone: deploying it is the daily run's job, which only deploys a few per
 * run. So a new creator's first payout arrives with the next daily run, and every one after that as it's earned.
 */
export async function noteBurnCall(payee: string) {
  if (!burnEnabled() || !process.env.BURN_KEEPER_PRIVATE_KEY?.trim()) return;
  const k = keeper();
  const c = await flushCandidate(getAddress(payee), k.factory, true);
  if (!c || !c.deployed) return;
  await flush(k, c);
  await runBuyback(k);
  await syncBurnReceipts();
  revalidateTag(BURNS_TAG, "max");
}

// ---------- splitters on Base ----------
// Creator APIs paid in USDC on Base are paid to the creator's splitter there, from the BaseSplitterFactory
// (contracts/base/src/BaseSplitter.sol: BurnSplitter's logic, named for Base). A flush sends 95% to the creator and 5% to
// its reserve, Autonomo's Base Safe, which refills the mirror burn pot below, so the burn on creators' Base payments
// pays for itself. Official APIs on Base are paid to the Safe itself. The factory's splitterOf and flush match
// BurnSplitterFactory's, so factoryAbi serves both.
// The keeper flushes with the same key on Base, so it needs a little ETH there.

export const baseSplitterFactory = () => envAddress("BASE_SPLITTER_FACTORY");
const baseTransport = () => http(process.env.BASE_RPC_URL?.trim() || "https://mainnet.base.org", { timeout: 15_000 });
const baseClient = createPublicClient({ chain: base, transport: baseTransport() });
const baseSplitters = new Map<string, Address>();
// A Base payment flushes its creator's splitter once it holds this much, and the daily run anything from it.
const FLUSH_AT_USDC = 100_000n; // 0.10 USDC

/** The creator's splitter on Base, where their API's USDC on Base is paid. Null while Base splitters are off. */
export async function baseSplitterFor(payee: string): Promise<Address | null> {
  const factory = baseSplitterFactory();
  if (!factory) return null;
  const key = `${factory}:${payee.toLowerCase()}`;
  const hit = baseSplitters.get(key);
  if (hit) return hit;
  const splitter = await baseClient.readContract({ address: factory, abi: factoryAbi, functionName: "splitterOf", args: [getAddress(payee)] });
  baseSplitters.set(key, splitter);
  return splitter;
}

type BaseCandidate = { payee: Address; splitter: Address; deployed: boolean; usdg: bigint; autonomo: bigint };

/** A creator's splitter on Base, once it holds enough to flush, and whether it exists yet. Reads only. */
async function baseFlushCandidate(payee: Address): Promise<BaseCandidate | null> {
  const splitter = await baseSplitterFor(payee);
  if (!splitter) return null;
  const held = await baseClient.readContract({ address: USDC_BASE.address as Address, abi: balanceAbi, functionName: "balanceOf", args: [splitter] });
  if (held < FLUSH_AT_USDC) return null;
  const code = await baseClient.getCode({ address: splitter });
  // USDC stands in for USDG when the daily run orders candidates by what they hold: both have 6 decimals.
  return { payee, splitter, deployed: Boolean(code && code !== "0x"), usdg: held, autonomo: 0n };
}

async function flushBase(c: BaseCandidate) {
  const factory = baseSplitterFactory();
  const key = process.env.BURN_KEEPER_PRIVATE_KEY?.trim();
  if (!factory || !key) return null;
  const wallet = createWalletClient({ account: privateKeyToAccount(key as Hex), chain: base, transport: baseTransport() });
  const hash = await wallet.writeContract({ address: factory, abi: factoryAbi, functionName: "flush", args: [c.payee, [USDC_BASE.address as Address]] });
  const receipt = await baseClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`base flush reverted in ${hash}`);
  return { payee: c.payee, splitter: c.splitter, tx: hash };
}

/**
 * Called after each settled Base payment to a creator's splitter: flushes it once it holds 0.10 USDC. Like
 * noteBurnCall, it leaves a splitter that doesn't exist yet for the daily run to deploy.
 */
export async function noteBaseBurnCall(payee: string) {
  if (!baseSplitterFactory() || !process.env.BURN_KEEPER_PRIVATE_KEY?.trim()) return;
  const c = await baseFlushCandidate(getAddress(payee));
  if (c?.deployed) await flushBase(c);
}

// ---------- mirror burn for Base ----------
// USDC paid on Base can't be burned there: there's no $AUTONOMO pool on Base. So the MirrorBurnPot (contracts/robinhood/src/MirrorBurnPot.sol) holds a float of USDG on Robinhood Chain, and the
// daily run sends 5% of all Base payments so far from it to the BuybackBurner, which buys and burns with it like any
// other USDG. The pot keeps the running totals on-chain and refuses to send more than 5% of the total it's given, so
// what the pot couldn't cover stays owed and goes out after the next refill.

export const mirrorPot = () => envAddress("MIRROR_BURN_POT");
const potAbi = parseAbi([
  "function mirror(uint256 amount, uint256 paidElsewhere)",
  "function mirrored() view returns (uint256)",
  "function paidElsewhere() view returns (uint256)",
  "function owedFor(uint256 paidElsewhere) view returns (uint256)",
]);
// Robinhood Chain gas is a fraction of a cent, so even small amounts are worth sending. The buyback waits for 0.10 USDG.
const MIN_MIRROR_USDG = 10_000n; // 0.01 USDG

/** The mirror refused to send: the pot's on-chain total is above our records. */
class MirrorStopped extends Error {}

/** Sends what's owed for Base payments from the pot to the BuybackBurner, as far as the pot holds it. */
async function runMirror(k: Keeper) {
  const pot = mirrorPot();
  if (!pot) return null;
  const [counted, onChain, held] = await Promise.all([
    paidOnBase(),
    publicClient.readContract({ address: pot, abi: potAbi, functionName: "paidElsewhere" }),
    publicClient.readContract({ address: USDG.address, abi: balanceAbi, functionName: "balanceOf", args: [pot] }),
  ]);
  // The total comes from our records alone. The pot's own total is only ever written by the keeper, so one above our
  // records was written without the app (or call rows were deleted): stop, and let a person look, before sending
  // anything on a number we can't account for. The pot itself refuses a total lower than its last one.
  const problem = mirrorTotalProblem(counted, onChain);
  if (problem) throw new MirrorStopped(problem);
  const total = counted;
  const owed = await publicClient.readContract({ address: pot, abi: potAbi, functionName: "owedFor", args: [total] });
  const send = owed < held ? owed : held;
  if (send < MIN_MIRROR_USDG) return null;
  const hash = await k.wallet.writeContract({ address: pot, abi: potAbi, functionName: "mirror", args: [send, total] });
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`mirror reverted in ${hash}`);
  return { usdgSent: send.toString(), paidOnBase: total.toString(), stillOwed: (owed - send).toString(), tx: hash };
}

// ---------- daily watch ----------
// Reads only. Each check stands alone, so one failed read doesn't hide the others; a check that can't be read is an
// error, because a watch that can't see is not watching.

const frozenAbi = parseAbi(["function isFrozen(address) view returns (bool)"]);
const blacklistAbi = parseAbi(["function isBlacklisted(address) view returns (bool)"]);
const reserveAbi = parseAbi(["function reserve() view returns (address)"]);

/** The daily checks on their own: what a person has to act on, and which checks could not be read. Signs nothing. */
export async function watchBurn() {
  const alerts: string[] = [];
  const errors: string[] = [];
  const check = async (name: string, read: () => Promise<string | null>) => {
    try {
      const problem = await read();
      if (problem) alerts.push(problem);
    } catch (e) {
      errors.push(`watch ${name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const buyback = buybackBurner();
  const baseFactory = baseSplitterFactory();
  if (buyback) {
    await check("USDG freeze", async () =>
      frozenProblem(await publicClient.readContract({ address: USDG.address, abi: frozenAbi, functionName: "isFrozen", args: [buyback] }), buyback),
    );
    // The keeper's address is read from the BuybackBurner, so this needs no key. The same key flushes on Base.
    const gasLeft = async (client: typeof publicClient | typeof baseClient, chain: string) => {
      const who = await publicClient.readContract({ address: buyback, abi: buybackAbi, functionName: "keeper" });
      const [balance, gasPrice] = await Promise.all([client.getBalance({ address: who }), client.getGasPrice()]);
      return keeperGasProblem(balance, gasPrice, who, chain);
    };
    await check("keeper gas", () => gasLeft(publicClient, TOKEN.chainName));
    if (baseFactory) await check("keeper gas on Base", () => gasLeft(baseClient, "Base"));
  }

  if (baseFactory) {
    await check("USDC blacklist", async () => {
      const reserve = await baseClient.readContract({ address: baseFactory, abi: reserveAbi, functionName: "reserve" });
      const listed = await baseClient.readContract({ address: USDC_BASE.address as Address, abi: blacklistAbi, functionName: "isBlacklisted", args: [reserve] });
      return blacklistedProblem(listed, reserve);
    });
  }

  const pot = mirrorPot();
  if (pot) {
    await check("mirror float", async () =>
      floatProblem(await publicClient.readContract({ address: USDG.address, abi: balanceAbi, functionName: "balanceOf", args: [pot] })),
    );
  }
  return { alerts, errors };
}

export type MirrorState = { pot: string; held: string; mirrored: string; paidOnBase: string; owed: string };

const readMirror = unstable_cache(
  async (): Promise<MirrorState | null> => {
    const pot = mirrorPot();
    if (!pot) return null;
    const [counted, mirrored, held] = await Promise.all([
      paidOnBase(),
      publicClient.readContract({ address: pot, abi: potAbi, functionName: "mirrored" }),
      publicClient.readContract({ address: USDG.address, abi: balanceAbi, functionName: "balanceOf", args: [pot] }),
    ]);
    const due = (counted * BigInt(BURN_BPS)) / 10_000n;
    return {
      pot,
      held: held.toString(),
      mirrored: mirrored.toString(),
      paidOnBase: counted.toString(),
      owed: (due > mirrored ? due - mirrored : 0n).toString(),
    };
  },
  ["burn-mirror"],
  { revalidate: 300, tags: ["burns"] },
);

/** The mirror burn's pot, what it has sent and what's still owed, for the /burn page. Null until the pot is set. */
export async function getMirror() {
  await untilLocalDbIsFree();
  return limitedAtBuild(readMirror).catch((e) => {
    console.error("mirror read failed", e);
    return null;
  });
}

// ---------- receipts ----------

// Cleared with "max" after a burn: the next visitor gets the stored page at once, and the new numbers are read meanwhile.
const BURNS_TAG = "burns";
// The public RPC allows 10M blocks for one address and one event, but only 100,000 for a search with several of either.
// The buyback is one address, so each of its events gets its own wide search; the splitters are read all at once, in
// windows of 100,000 blocks (readInWindows in burn-guard.ts). A paid RPC can allow less (Alchemy: 10,000 blocks, or any range
// returning 10,000 logs or fewer), so a search it refuses as too big is split in half until it fits.
const LOG_RANGE = 5_000_000n;

async function logsIn<T>(from: bigint, to: bigint, get: (from: bigint, to: bigint) => Promise<T[]>): Promise<T[]> {
  try {
    return await get(from, to);
  } catch (e) {
    const said = `${(e as { details?: string }).details ?? (e as Error).message}`;
    // Being rate limited isn't a range problem: splitting would only send more requests.
    if ((e as { status?: number }).status === 429 || /too many requests|rate.?limit/i.test(said)) throw e;
    if (to - from < 500n || !/exceed|limit|too many|spans|allowed|range/i.test(said)) throw e;
    const mid = from + (to - from) / 2n;
    return [...(await logsIn(from, mid, get)), ...(await logsIn(mid + 1n, to, get))];
  }
}

// Multicall3, at the address it has on every chain. One request then answers many reads.
const MULTICALL3: Address = "0xcA11bde05977b3631167028862bE2a173976CA11";
const SPLITTERS_PER_MULTICALL = 300;

/** The splitter of every payee at every factory, read in batches so the count of payees doesn't set the count of requests. */
async function splittersOf(factories: Address[], payees: string[]): Promise<Address[]> {
  const wanted = factories.flatMap((factory) => payees.map((payee) => ({ factory, payee, key: `${factory}:${payee.toLowerCase()}` })));
  for (const group of chunks(wanted.filter((w) => !splitters.has(w.key)), SPLITTERS_PER_MULTICALL)) {
    const found = await publicClient.multicall({
      multicallAddress: MULTICALL3,
      allowFailure: false,
      contracts: group.map((w) => ({ address: w.factory, abi: factoryAbi, functionName: "splitterOf" as const, args: [getAddress(w.payee)] as const })),
    });
    group.forEach((w, i) => splitters.set(w.key, found[i]));
  }
  return [...new Set(wanted.map((w) => splitters.get(w.key)!))];
}

type ReceiptRow = { tx: Hex; logIndex: number; kind: string; burned: bigint; usdgIn: string | null; block: bigint };

/**
 * Copies burns from the chain into burn_receipts. Only logs from this deployment's splitters and buyback count, so
 * another contract emitting the same events can't add a burn. It reads the chain instead of the keeper's own
 * transactions because anyone can flush a splitter.
 *
 * It reads on from the last block it finished (burn_state), in searches that name every splitter at once, and stops
 * when `outOfTime` says so: what it read is saved, and the next run goes on from there. `blocksLeft` is how far behind
 * it stopped, 0 when it caught up.
 */
async function syncBurnReceipts(outOfTime: () => boolean = () => false): Promise<{ saved: number; blocksLeft: bigint }> {
  const buyback = buybackBurner();
  const db = await getDb();
  const { burnReceipts } = schema;

  // Where to start: after the last block read. Before that was kept (or if it can't be read), at the newest saved
  // receipt, as this always did; a block read twice only finds receipts that are already saved.
  const scanned = await burnStateOf("receipts_scanned_to");
  const [{ last }] = await db.select({ last: sql<string | null>`max(${burnReceipts.blockNumber})` }).from(burnReceipts);
  const startBlock = process.env.BURN_START_BLOCK?.trim();
  if (scanned === null && last === null && !startBlock) throw new Error("BURN_START_BLOCK is not set");
  const from = scanned !== null ? scanned + 1n : BigInt(last ?? startBlock!);

  const factories = [burnFactory(), previousBurnFactory()].filter((f): f is Address => f !== null);
  // Every wallet ever paid through a gateway, not every wallet an API names: see burn-targets.ts.
  const splitterAddresses = await splittersOf(factories, await everPaid(db));

  // Not cached: viem otherwise reuses the block number for a few seconds and would miss a flush that just landed.
  const latest = await publicClient.getBlockNumber({ cacheTime: 0 });
  const at = (log: { transactionHash: Hex; logIndex: number; blockNumber: bigint }) => ({ tx: log.transactionHash, logIndex: log.logIndex, block: log.blockNumber });

  // The splitters, all in one search per window.
  const flushed = await readInWindows({
    from,
    latest,
    addresses: splitterAddresses,
    outOfTime,
    read: (addresses, a, b) => logsIn(a, b, (x, y) => publicClient.getLogs({ address: addresses as Address[], event: flushedEvent, fromBlock: x, toBlock: y })),
  });
  // Nothing finished: leave the place where it was. (No splitters at all counts as finished, up to the latest block.)
  if (flushed.scannedTo === null) return { saved: 0, blocksLeft: from <= latest ? latest - from + 1n : 0n };
  const upTo = flushed.scannedTo;

  const rows: ReceiptRow[] = [];
  for (const log of flushed.rows) {
    if (log.args.token?.toLowerCase() === TOKEN.address && log.args.toBurn) rows.push({ ...at(log), kind: "payment", burned: log.args.toBurn, usdgIn: null });
  }
  // The buyback is one address, so its two events each take a wide search. Only as far as the splitters were read,
  // so the saved place means the same for both.
  if (buyback) {
    for (let start = from; start <= upTo; start += LOG_RANGE) {
      const to = start + LOG_RANGE - 1n < upTo ? start + LOG_RANGE - 1n : upTo;
      for (const log of await logsIn(start, to, (a, b) => publicClient.getLogs({ address: buyback, event: boughtEvent, fromBlock: a, toBlock: b }))) {
        rows.push({ ...at(log), kind: "buyback", burned: log.args.autonomoBurned!, usdgIn: log.args.usdgIn!.toString() });
      }
      for (const log of await logsIn(start, to, (a, b) => publicClient.getLogs({ address: buyback, event: burnedEvent, fromBlock: a, toBlock: b }))) {
        rows.push({ ...at(log), kind: "other", burned: log.args.autonomoBurned!, usdgIn: null });
      }
    }
  }

  // Everything is read before anything is saved, oldest first, and the place is moved last. A failure anywhere above
  // saves nothing and leaves the place where it was, so the next run reads the same stretch again.
  rows.sort((x, y) => (x.block === y.block ? x.logIndex - y.logIndex : x.block < y.block ? -1 : 1));
  const times = new Map<bigint, Date>();
  for (const r of rows) {
    let burnedAt = times.get(r.block);
    if (!burnedAt) {
      burnedAt = new Date(Number((await publicClient.getBlock({ blockNumber: r.block })).timestamp) * 1000);
      times.set(r.block, burnedAt);
    }
    await db
      .insert(burnReceipts)
      .values({ tx: r.tx, logIndex: r.logIndex, kind: r.kind, burned: r.burned.toString(), usdgIn: r.usdgIn, blockNumber: Number(r.block), burnedAt })
      .onConflictDoNothing();
  }
  try {
    await setBurnState("receipts_scanned_to", upTo);
  } catch (e) {
    // Without the table the next run starts at the newest saved receipt, as before.
    console.error("burn receipts: the place read up to couldn't be saved", e);
  }
  return { saved: rows.length, blocksLeft: latest - upTo };
}

export type BurnReceipt = { tx: string; logIndex: number; kind: string; burned: string; usdgIn: string | null; burnedAt: string };
export type BurnTotal = { kind: string; count: number; burned: string; usdgIn: string };

const RECEIPTS_SHOWN = 200;

const readBurns = unstable_cache(
  async () => {
    const db = await getDb();
    const { burnReceipts: t } = schema;
    const [totals, rows] = await Promise.all([
      db
        .select({
          kind: t.kind,
          count: sql<number>`count(*)::int`,
          burned: sql<string>`sum(${t.burned}::numeric)::text`,
          usdgIn: sql<string>`coalesce(sum(${t.usdgIn}::numeric), 0)::text`,
        })
        .from(t)
        .groupBy(t.kind),
      db.select().from(t).orderBy(desc(t.blockNumber), desc(t.logIndex)).limit(RECEIPTS_SHOWN),
    ]);
    return {
      totals: totals as BurnTotal[],
      receipts: rows.map((r): BurnReceipt => ({ tx: r.tx, logIndex: r.logIndex, kind: r.kind, burned: r.burned, usdgIn: r.usdgIn, burnedAt: r.burnedAt.toISOString() })),
    };
  },
  ["burn-receipts"],
  { revalidate: 300, tags: [BURNS_TAG] },
);

/** Totals per kind of burn and the latest receipts, for the /burn page. */
export async function getBurns() {
  await untilLocalDbIsFree();
  return readBurns();
}

const readBuybacks = unstable_cache(
  async () => {
    const db = await getDb();
    const { burnReceipts: t } = schema;
    const rows = await db.select().from(t).where(eq(t.kind, "buyback")).orderBy(desc(t.blockNumber), desc(t.logIndex));
    return rows.map((r): BurnReceipt => ({ tx: r.tx, logIndex: r.logIndex, kind: r.kind, burned: r.burned, usdgIn: r.usdgIn, burnedAt: r.burnedAt.toISOString() }));
  },
  ["burn-buybacks"],
  { revalidate: 300, tags: [BURNS_TAG] },
);

/** Every USDG buyback the BuybackBurner has run, newest first, for the /token page. */
export async function getBuybacks() {
  await untilLocalDbIsFree();
  return readBuybacks();
}

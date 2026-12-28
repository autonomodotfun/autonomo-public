// Shared helpers for the Autonomo tools API (files starting with "_" are not deployed as routes on Vercel).

import { timingSafeEqual } from "node:crypto";
import { createPublicClient, defineChain, encodeAbiParameters, http, keccak256, pad, parseAbi, toEventSelector, toHex } from "viem";
import { base } from "viem/chains";

export const FACTORY = "0x7ed598bcef8bd9edd8c97a195c6d13f40801ec7e";
export const LAUNCHED = "0x8d4aad4953d0ca700d468f3753aa14432d1b35b43ec6409f051fb6aa43a89607"; // topics: token, curve, creator
// Pons V3, live since Nov 25, 2026 beside the first launchpad, which still launches: another factory and another event. A
// V3 token has no bonding curve. It opens in its own Uniswap v4 pool, with the whole supply in it, inside the launch
// transaction. Both factories belong to the same Safe, 0x263ed295dafae1d9aadd6e56c4b6f9f38ee019dd. This one is a proxy its
// owner can upgrade after 8 hours' notice (pendingUpgrade() on it), so a change of its event would show there first.
export const FACTORY_V3 = "0x134216de473810945cd63d6c874e7a5c42e64ced";
export const LAUNCHED_V3 = "0x842c5bda411a0e2bd89d5c6ff6127908991b5ace838b8ffea29341800846f331"; // TokenLaunchedInstant: topics token, deployer, pairToken; data launchConfigId, positionId, startTick
export const LAUNCHPAD_V3_START = 123_300_000n; // its first launch is at block 123,312,336
export const HOOK_V3 = "0xb496109611aafb4f4b3792fff19f7bc80e5d65cc"; // PonsV2MemeHook, V3's own: passes the creator's first buy on
export const LOCKER_V3 = "0xa147624fd91da5586ed01506ddf598888e7a4631"; // holds the pool's position, and rounding dust
export const EXECUTOR_V3 = "0xf4448c66031f84937c3393a046e003fc96fac03e"; // PonsV2GraduationExecutor: puts the supply in the pool
/** V3's own contracts: tokens pass through them at the launch, so none of them is a holder or a buyer. */
export const PLUMBING_V3 = new Set([FACTORY_V3, HOOK_V3, LOCKER_V3, EXECUTOR_V3]);
/** Where each launchpad keeps creator fees until they're claimed (PonsV2FeeEscrow, one per launchpad). */
export const FEE_ESCROWS = ["0xd3afeb2a57f70ef218aa82451c51b2fb0416ac9e", "0xbb7cfc31ce0f041d8c63c6a21d8c1076e29ee95c"];
export const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
export const BUY = "0xec36bf571f136799e8dc0b0b8bea4b04d8bd3d43de838aab0d5fc21d4cbfc455"; // data: ethIn, tokensOut, fee, fee
export const SELL = "0x8113d738abdcb6b38357e9d53a54a7157861a09031b453651f0fe7fe151f59df"; // data: tokensIn, ethOut, fee, fee
export const EXPLORER = "https://robinhoodchain.blockscout.com";
export const USDG = "0x5fc5360d0400a0fd4f2af552add042d716f1d168";
export const WETH = "0x0bd7d308f8e1639fab988df18a8011f41eacad73";
export const AUTONOMO = "0xe83c85e1ead16fcfe85401e2b337fb4fb5b5cc96";
const CHAINLINK_ETH_USD_BASE = "0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70";
export const BLOCKS_PER_DAY = 690_000n; // ~0.125 s blocks
const LOOKBACK = 9_000_000n; // ~13 days: how far back curve prices look when no launch block is known
// The launchpad's first launch is at block 27,027,321, so a launch search never needs to look earlier.
export const LAUNCHPAD_START = 27_000_000n;
// How far back launch searches look on the public RPC (~13 days), under its 10M-block cap for one contract's logs.
const SEARCH_SPAN = 9_000_000n;

const robinhood = defineChain({
  id: 4663,
  name: "Robinhood Chain",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [process.env.ROBINHOOD_RPC_URL || "https://rpc.mainnet.chain.robinhood.com"] } },
});
export const rh = createPublicClient({ chain: robinhood, transport: http() });
// Base: the ETH/USD feed, and the APIs that take chain=base. Reads are batched into multicalls, since a report reads
// dozens of balances and Base's public RPC limits how often it's asked.
const bs = createPublicClient({ chain: base, transport: http(process.env.BASE_RPC_URL || undefined), batch: { multicall: true } });

// The chains an API can read, picked with ?chain=. Left out, it's Robinhood Chain, exactly as before.
export const CHAINS = {
  robinhood: {
    key: "robinhood",
    id: 4663,
    name: "Robinhood Chain",
    client: rh,
    blockscout: "https://api.blockscout.com/4663",
    explorer: EXPLORER,
    poolManager: "0x8366a39cc670b4001a1121b8f6a443a643e40951", // Uniswap v4: where graduated tokens trade
    positionManager: "0x58daec3116aae6d93017baaea7749052e8a04fa7", // Uniswap v4: knows a pool's two currencies by its id
  },
  base: {
    key: "base",
    id: 8453,
    name: "Base",
    client: bs,
    blockscout: "https://api.blockscout.com/8453",
    explorer: "https://base.blockscout.com",
    poolManager: "0x498581ff718922c3f8e6a244956af099b2652b2b", // Uniswap v4 PoolManager on Base (verified on Blockscout)
    positionManager: "0x7c5f5a4bbd8fd63184577525326123b519429bdc", // its PositionManager there: poolManager() gives the one above (Dec 28, 2026)
  },
};

/** The chain a request asks for: robinhood (the default) or base. Null for anything else. */
export function chainOf(query) {
  const v = String(query?.chain ?? "").trim().toLowerCase();
  if (!v || v === "robinhood" || v === "robinhood-chain" || v === "4663") return CHAINS.robinhood;
  if (v === "base" || v === "8453") return CHAINS.base;
  return null;
}

export const badChain = { error: "bad_chain", message: "chain can be robinhood (the default) or base." };

/** Base reads a token's whole history in one request, which needs an RPC of our own (BASE_RPC_URL): the public one
 * refuses those. Without it, chain=base answers "not set up" instead of failing halfway through a report. */
export const chainReady = (chain) => chain !== CHAINS.base || Boolean(process.env.BASE_RPC_URL?.trim());
export const chainNotReady = { error: "not_configured", message: "Base isn't set up for this API yet." };

// ---- What an address is, from its code on the chain: a wallet, a smart wallet or a contract.
// EIP-7702 lets a wallet delegate to a contract (Kernel, Calibur, the Robinhood wallet): its code is then 0xef0100
// followed by that contract's address. It is still someone's wallet, so it counts as a wallet everywhere, never as a
// contract. Explorers mark these is_contract (Blockscout adds proxy_type "eip7702"), so is_contract is never used
// alone: the chain's code decides. Smart wallets are the usual wallet on Robinhood Chain: on Dec 1, 2026 they were 17 of
// $AUTONOMO's top 30 holders, which Holders & Bundles counted as unnamed contracts until then.
const DELEGATION_PREFIX = "0xef0100";
const KIND_MS = 24 * 3_600_000; // a wallet can add or remove its delegation, so a class is kept a day, not for good
const kinds = new Map(); // `${chain}:${address}` -> { at, value }
const codeClients = new Map();

/** A client whose reads sent in the same moment go out as one JSON-RPC batch: classifying 30 holders is 1 request. */
export function codeClient(chain) {
  if (!codeClients.has(chain.key)) {
    const url = chain === CHAINS.base ? process.env.BASE_RPC_URL || undefined : undefined;
    const def = chain === CHAINS.base ? base : robinhood;
    codeClients.set(chain.key, createPublicClient({ chain: def, transport: http(url, { batch: { batchSize: 30 } }) }));
  }
  return codeClients.get(chain.key);
}

/** wallet (no code), smart_wallet (an EIP-7702 delegation, with the contract it delegates to) or contract. */
export function kindOfCode(code) {
  const c = String(code ?? "0x").toLowerCase();
  if (c === "0x" || c === "") return { kind: "wallet", delegate: null };
  if (c.startsWith(DELEGATION_PREFIX) && c.length === 48) return { kind: "smart_wallet", delegate: `0x${c.slice(8)}` };
  return { kind: "contract", delegate: null };
}

/** Wallets and smart wallets are both wallets: they count in concentration, linked groups and snipers alike. */
export const isWalletKind = (kind) => kind === "wallet" || kind === "smart_wallet";

/**
 * What each address is: Map(address -> { kind, delegate }). Read from the chain in one batch and kept a day. When the
 * chain can't be read for an address, the explorer's hint is used (`hints`: Map(address -> { isContract, proxyType })),
 * and with no hint the address maps to null. Never throws.
 */
export async function addressKinds(addresses, chain = CHAINS.robinhood, hints = new Map()) {
  const now = Date.now();
  const out = new Map();
  const todo = [];
  for (const a of new Set(addresses.map((x) => String(x).toLowerCase()))) {
    const hit = kinds.get(`${chain.key}:${a}`);
    if (hit && now - hit.at < KIND_MS) out.set(a, hit.value);
    else todo.push(a);
  }
  const client = codeClient(chain);
  const codes = await Promise.all(todo.map((a) => client.getCode({ address: a }).then((c) => c ?? "0x", () => null)));
  if (kinds.size > 50_000) kinds.clear();
  todo.forEach((a, i) => {
    if (codes[i] !== null) {
      const value = kindOfCode(codes[i]);
      kinds.set(`${chain.key}:${a}`, { at: now, value });
      out.set(a, value);
      return;
    }
    const h = hints.get(a);
    out.set(a, h ? { kind: h.proxyType === "eip7702" ? "smart_wallet" : h.isContract ? "contract" : "wallet", delegate: null } : null);
  });
  return out;
}

// ---- Autonomo's splitters. A wallet has one possible splitter address per factory (contracts/README.md), known before
// it's deployed. When a new factory is deployed it must be added here, or its splitters aren't recognised. A splitter
// is only ever the address a factory derives (splitterOf), never an address that says it is one: anyone can deploy a
// contract that names a seller as its recipient and keep what it is paid.
export const SPLITTER_FACTORIES = {
  robinhood: [
    "0x8691b73ebe4064fbaaef05ea893cd2e5584b2c37", // BurnSplitterFactoryV2
    "0x70a76f1e4bb8e8ffa2a8451beb93c1900c45bbd8", // BurnSplitterFactory, which older APIs are still paid through
  ],
  base: ["0xd15fe8df1074de6b65fbdb888ced73531c2100d6"], // BaseSplitterFactory
};
const splitterFactoryAbi = parseAbi(["function splitterOf(address recipient) view returns (address)"]);
const derivedSplitters = new Map(); // chain:wallet -> its splitter addresses, which never change

/** The addresses Autonomo's factories derive for a wallet's splitter on this chain, deployed or not. Throws when a
 * factory can't be read, so a chain hiccup is never taken for "not a splitter". */
export async function splittersFor(wallet, chain) {
  const key = `${chain.key}:${wallet}`;
  if (derivedSplitters.has(key)) return derivedSplitters.get(key);
  const read = (address) => chain.client.readContract({ address, abi: splitterFactoryAbi, functionName: "splitterOf", args: [wallet] });
  const found = (await Promise.all(SPLITTER_FACTORIES[chain.key].map(read))).map((a) => a.toLowerCase());
  if (derivedSplitters.size > 5000) derivedSplitters.clear();
  derivedSplitters.set(key, found);
  return found;
}

/** For a token Robinhood Chain doesn't know: whether it's a token on Base. One read of its supply. Never throws, and
 * says no when Base isn't set up, since nothing could be read there. */
export async function isBaseToken(token) {
  if (!chainReady(CHAINS.base)) return false;
  try {
    return (await bs.readContract({ address: token, abi: erc20, functionName: "totalSupply" })) > 0n;
  } catch {
    return false;
  }
}

/** Which chain a request reads. `chain` given: that chain only. Left out: Robinhood Chain, and Base when Robinhood
 * Chain has no token at the address but Base does (`fallback`). Null for an unknown chain. */
export function chainRequest(query) {
  const chain = chainOf(query);
  if (!chain) return null;
  const given = String(query?.chain ?? "").trim() !== "";
  return { chain, fallback: !given, key: (token) => (given ? `${chain.key}:${token}` : token) };
}

const picked = (noun) =>
  noun === "transaction"
    ? "No such transaction on Robinhood Chain, so this is the one on Base. Pass chain=robinhood to look on Robinhood Chain only."
    : `No ${noun} at this address on Robinhood Chain, so this is the ${noun} at it on Base. Pass chain=robinhood to look on Robinhood Chain only.`;

/** Runs a check on the asked chain; with the chain left out, falls back to Base when Robinhood Chain has no such
 * token. A fallback answer says which chain it read (chain: "base") and why (chainNote). When Base has no answer
 * either, the Robinhood Chain 404 goes out as it was. Asked for chain=robinhood, a Base token's 404 says so. */
export async function checkOnChain(req, token, checks, { exists = isBaseToken, noun = "token" } = {}) {
  const { chain, fallback } = req;
  if (chain === CHAINS.base) return checks.base(token);
  const result = await checks.robinhood(token);
  if (result.status !== 404 || result.body?.error !== "not_found" || !chainReady(CHAINS.base) || !(await exists(token))) return result;
  if (!fallback) {
    const This = noun === "transaction" ? "This transaction" : `This ${noun}`;
    return { ...result, body: { ...result.body, message: `${result.body.message} ${This} is on Base: pass chain=base.`, hint: { chain: "base" } } };
  }
  const onBase = await checks.base(token);
  if (onBase.status === 404 && onBase.body?.error === "not_found") return result;
  const { chain: label, ...rest } = onBase.body ?? {};
  return { ...onBase, body: { chain: label ?? "base", chainNote: picked(noun), ...rest } };
}

// Launchpads on Base whose launch event names the creator, checked on Base's Blockscout (Nov 2026). The creator is
// read from the event in the token's creation transaction; tokens from anywhere else fall back to whoever sent it.
// `creator` is the event field that names them, always the second indexed topic, so launches by a wallet can be searched too.
export const BASE_LAUNCHPADS = [
  {
    name: "Clanker", factory: "0xe85a59c628f7d27878aceb4bf3b35733630083a9", token: "tokenAddress", creator: "tokenAdmin", // v4
    event: "TokenCreated(address,address,address,string,string,string,string,string,int24,address,bytes32,address,address,address,uint256,address[])",
  },
  {
    name: "Clanker", factory: "0x2a787b2362021cc3eea3c24c4748a6cd5b687382", token: "tokenAddress", creator: "creatorAdmin", // v3.1
    event: "TokenCreated(address,address,address,address,address,uint256,string,string,int24,string,uint256,uint256,uint8,address)",
  },
  {
    name: "Zora", factory: "0x777777751622c0d3258f214f9df38e35bf45baf3", token: "coin", creator: "payoutRecipient",
    event: "CoinCreatedV4(address,address,address,address,string,string,string,address,(address,address,uint24,int24,address),bytes32,string)",
  },
  {
    name: "Zora", factory: "0x777777751622c0d3258f214f9df38e35bf45baf3", token: "coin", creator: "payoutRecipient",
    event: "CreatorCoinCreated(address,address,address,address,string,string,string,address,(address,address,uint24,int24,address),bytes32,string)",
  },
].map((p) => ({ ...p, topic0: toEventSelector(p.event) }));

const word = (data, i) => (data ?? "0x").slice(2 + i * 64, 2 + (i + 1) * 64);

/** The token a launch log names: Clanker in its first indexed topic, Zora in the fifth word of its data. */
export function launchedToken(p, log) {
  const raw = p.token === "tokenAddress" ? log.topics?.[1]?.slice(26) : word(log.data, 4).slice(24);
  return raw && raw.length === 40 ? `0x${raw}`.toLowerCase() : null;
}

/** Which Base launchpad made a token and who its creator is, from the raw logs of the transaction that minted it. */
export function baseLaunchFromLogs(token, logs) {
  for (const l of logs ?? []) {
    const p = BASE_LAUNCHPADS.find((x) => x.factory === String(l.address).toLowerCase() && x.topic0 === l.topics?.[0]);
    if (!p || launchedToken(p, l) !== token.toLowerCase()) continue;
    const creator = `0x${l.topics[2]?.slice(26) ?? ""}`.toLowerCase();
    if (/^0x[0-9a-f]{40}$/.test(creator)) return { launchpad: p.name, factory: p.factory, creator, tx: l.transactionHash ?? null };
  }
  return null;
}

/** Tokens a wallet launched on the Base launchpads above, read from the chain. Null when the search failed. */
export async function baseLaunchesBy(wallet) {
  const latest = await bs.getBlockNumber();
  try {
    const found = await Promise.all(
      BASE_LAUNCHPADS.map(async (p) => {
        const logs = await logsBetween({ address: p.factory, topics: [p.topic0, null, pad(wallet.toLowerCase())] }, 0n, latest, CHAINS.base);
        return logs.map((log) => ({ token: launchedToken(p, log), launchpad: p.name, tx: log.transactionHash }));
      }),
    );
    return found.flat().filter((l) => l.token);
  } catch {
    return null;
  }
}

export const erc20 = parseAbi([
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
  "function totalSupply() view returns (uint256)",
  "function balanceOf(address) view returns (uint256)",
]);
const feedAbi = parseAbi(["function latestRoundData() view returns (uint80,int256,uint256,uint256,uint80)", "function decimals() view returns (uint8)"]);

/** Callers send the gateway's key as x-api-key; without TOOLS_API_KEY set (local use) the API is open. */
export function authorized(req) {
  const expected = process.env.TOOLS_API_KEY;
  if (!expected) return true;
  const given = Buffer.from(String(req.headers["x-api-key"] ?? ""));
  const want = Buffer.from(expected);
  return given.length === want.length && timingSafeEqual(given, want);
}

export const getLogs = (filter, client = rh) => client.request({ method: "eth_getLogs", params: [filter] });
export const words = (data) => (data.length > 2 ? data.slice(2).match(/.{64}/g).map((w) => BigInt(`0x${w}`)) : []);
export const addr = (topic) => `0x${topic.slice(26)}`.toLowerCase();
export const short = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;

/** All logs for a filtered query over [from, to]. When the RPC or viem says the answer is too big (too many logs, too
 * wide a range, or over viem's 10 MB answer cap), the range is read again in halves, down to `minSpan` blocks. */
export async function logsBetween(filter, from, to, chain = CHAINS.robinhood, { minSpan = 500n } = {}) {
  try {
    return await getLogs({ ...filter, fromBlock: toHex(from), toBlock: toHex(to) }, chain.client);
  } catch (e) {
    const said = `${e.details ?? e.message}`;
    // Being rate limited isn't a range problem: splitting would only send more requests.
    if (e.status === 429 || /too many requests|rate.?limit/i.test(said)) throw e;
    if (to - from < minSpan || !/exceed|limit|too many|more than|spans|allowed/i.test(said)) throw e;
    const mid = from + (to - from) / 2n;
    const [a, b] = await Promise.all([logsBetween(filter, from, mid, chain, { minSpan }), logsBetween(filter, mid + 1n, to, chain, { minSpan })]);
    return [...a, ...b];
  }
}

/** Whether an RPC said too many requests: an HTTP 429, or an answer with code 429 or saying so. */
export const limited = (e) => e?.status === 429 || e?.cause?.code === 429 || /too many requests|rate.?limit/i.test(String(e?.details ?? e?.message ?? ""));

/** Tries a read again after a pause when the RPC says too many requests, up to three times: for the jobs that read the
 * public RPC (the Smart Money index, Token Chart's indexer), which refuses now and then. */
export async function patient(fn) {
  for (let tries = 0; ; tries++) {
    try {
      return await fn();
    } catch (e) {
      if (!limited(e) || tries >= 3) throw e;
      await new Promise((r) => setTimeout(r, 1_500 * (tries + 1)));
    }
  }
}

// ---- how fast a chain makes blocks. Windows are given in seconds and turned into blocks by a measured pace, since it
// changes: Base made a block every 2 seconds, and every 0.2 seconds since November 2026.
const PACE_BLOCKS = 10_000n; // measured over this many of the newest blocks
const PACE_MS = 10 * 60_000;
const USUAL_PACE = { robinhood: 0.1, base: 0.2 }; // seconds a block, for when it can't be measured
const paces = new Map(); // chain -> { at, seconds }

async function pace(chain) {
  const hit = paces.get(chain.key);
  if (hit && Date.now() - hit.at < PACE_MS) return hit.seconds;
  try {
    const newest = await chain.client.getBlock();
    const older = await chain.client.getBlock({ blockNumber: newest.number - PACE_BLOCKS });
    const seconds = Number(newest.timestamp - older.timestamp) / Number(PACE_BLOCKS);
    if (!(seconds > 0)) throw new Error("block times don't add up");
    paces.set(chain.key, { at: Date.now(), seconds });
    return seconds;
  } catch {
    return hit?.seconds ?? USUAL_PACE[chain.key];
  }
}

/** About how many blocks a chain makes in some seconds, at its pace now. */
export async function blocksIn(seconds, chain) {
  return BigInt(Math.ceil(seconds / (await pace(chain))));
}

/** A block made more than `seconds` after `block`, which was made at `time`: all the blocks of those seconds come before
 * it, whatever the pace was then. The newest block when those seconds aren't over yet. */
export async function blockPast(block, time, seconds, latest, chain) {
  for (let step = await blocksIn(seconds + 1, chain); ; step *= 2n) {
    if (block + step >= latest) return latest;
    const { timestamp } = await chain.client.getBlock({ blockNumber: block + step });
    if (Number(timestamp) > time + seconds) return block + step;
  }
}

// Launches are searched for over the newest hour, then 6 hours, then a day.
export const LAUNCH_WINDOWS = [3_600, 21_600, 86_400];

/** `search(from)` over one window after another, each in seconds back from `latest`, until `enough(found)`. */
export async function searchBack(search, enough, latest, chain, windows = LAUNCH_WINDOWS) {
  let found = [];
  for (const seconds of windows) {
    const blocks = await blocksIn(seconds, chain);
    found = await search(latest > blocks ? latest - blocks : 0n);
    if (enough(found)) break;
  }
  return found;
}

let ethCache = null;
export async function ethUsd() {
  if (ethCache && Date.now() - ethCache.at < 60_000) return ethCache.price;
  const [round, decimals] = await Promise.all([
    bs.readContract({ address: CHAINLINK_ETH_USD_BASE, abi: feedAbi, functionName: "latestRoundData" }),
    bs.readContract({ address: CHAINLINK_ETH_USD_BASE, abi: feedAbi, functionName: "decimals" }),
  ]);
  ethCache = { at: Date.now(), price: Number(round[1]) / 10 ** decimals };
  return ethCache.price;
}

const metaCache = new Map();
/** name, symbol, decimals of a token (null fields when the contract doesn't answer). */
export async function tokenMeta(token, chain = CHAINS.robinhood) {
  const address = token.toLowerCase();
  const key = chain === CHAINS.robinhood ? address : `${chain.id}:${address}`;
  if (metaCache.has(key)) return metaCache.get(key);
  const read = (fn) => chain.client.readContract({ address, abi: erc20, functionName: fn }).catch(() => null);
  const [name, symbol, decimals] = await Promise.all([read("name"), read("symbol"), read("decimals")]);
  const meta = { name, symbol, decimals: decimals === null ? 18 : Number(decimals) };
  if (symbol !== null) metaCache.set(key, meta);
  return meta;
}

const launchLogs = new Map();
const misses = new Map();
const MISS_MS = 60_000;

/** Whether launch searches cover the launchpad's whole history. Only with an RPC of our own (ROBINHOOD_RPC_URL, a
 * paid plan): checking an old token reads every transfer and trade since its launch, and the public RPC caps each
 * search at 10M blocks, so months of history become dozens of requests at once and get rate limited. */
export const fullHistory = () => Boolean(process.env.ROBINHOOD_RPC_URL?.trim());

/** Whether a launch of any age can be found: with an RPC of our own, or by asking Blockscout for the block. */
export const findsOldLaunches = () => fullHistory() || hasBlockscout();

const LAUNCHPADS = [
  { version: 2, factory: FACTORY, topic: LAUNCHED, start: LAUNCHPAD_START },
  { version: 3, factory: FACTORY_V3, topic: LAUNCHED_V3, start: LAUNCHPAD_V3_START },
];

/** The launch log of a token on either launchpad, or null if it wasn't launched there (within ~13 days on the
 * public RPC when there's no Blockscout key either). With `recentOnly`, always just ~13 days, for callers that look up many tokens in one answer. */
export async function launchLog(token, latest, { recentOnly = false } = {}) {
  const key = token.toLowerCase();
  if (launchLogs.has(key)) return launchLogs.get(key);
  const whole = fullHistory() && !recentOnly;
  const missKey = `${key}:${whole}`;
  if (Date.now() - (misses.get(missKey) ?? 0) < MISS_MS) return null;

  const recent = latest > SEARCH_SPAN ? latest - SEARCH_SPAN : 0n;
  // Filtered by token, a search returns at most one log, so one request a launchpad covers any range on a paid RPC. Two
  // searches, not one for "either event": the public RPC only allows that over 100,000 blocks.
  const search = async (from, to) => {
    const found = await Promise.all(
      LAUNCHPADS.map((p) => {
        const start = from > p.start ? from : p.start;
        return start > to ? [] : logsBetween({ address: p.factory, topics: [p.topic, pad(key)] }, start, to);
      }),
    );
    return found.flat()[0];
  };
  const from = whole ? 0n : recent;
  let hit = await search(from, latest);
  // Older than the public RPC can search: Blockscout knows the block the token was created in, and the launch
  // event sits in that same block, so the search shrinks to one block.
  if (!hit && !whole && !recentOnly && hasBlockscout()) {
    const block = await creationBlock(key).catch(() => null);
    if (block !== null && block < from) hit = await search(block, block);
  }

  if (hit) launchLogs.set(key, hit);
  else {
    if (misses.size > 5000) misses.clear();
    misses.set(missKey, Date.now());
  }
  return hit ?? null;
}

/** What a launch event says, from either launchpad; null for any other log, and for a copy of the event from any other
 * contract. `curve` is null on V3, which has none. `quote` is what the token trades against: the zero address for ETH.
 * `graduation` is the raw amount of it a curve fills to. */
export function readLaunch(log) {
  const pad_ = LAUNCHPADS.find((p) => p.factory === String(log?.address ?? "").toLowerCase() && p.topic === log.topics?.[0]);
  if (!pad_) return null;
  const v3 = pad_.version === 3;
  const w = words(log.data);
  return {
    version: pad_.version,
    token: addr(log.topics[1]),
    curve: v3 ? null : addr(log.topics[2]),
    creator: addr(log.topics[v3 ? 2 : 3]),
    quote: v3 ? addr(log.topics[3]) : `0x${(w[0] ?? 0n).toString(16).padStart(40, "0")}`,
    graduation: v3 ? null : (w[2] ?? 0n),
    startTick: v3 ? Number(signed(w[2])) : null,
    block: BigInt(log.blockNumber),
    tx: log.transactionHash,
  };
}

const factoryAbi = parseAbi([
  "struct Launch { address token; address curve; address deployer; address creatorFeeRecipient; address pairToken; uint256 graduationThreshold; uint24 poolFee; int24 tickSpacing; uint16 creatorTaxBps; bool buybackEnabled; uint8 phase; uint256 sweptQuote; uint256 sweptTokens; uint64 sweptAt; bool exists; }",
  "function getLaunchedToken(address token) view returns (Launch)",
  "function hookOf(address token) view returns (address)",
]);

/** A Uniswap v4 pool's id, from its key. */
export const v4PoolId = (k) =>
  keccak256(encodeAbiParameters([{ type: "address" }, { type: "address" }, { type: "uint24" }, { type: "int24" }, { type: "address" }], [k.currency0, k.currency1, k.fee, k.tickSpacing, k.hooks]));

/** The key of a launchpad token's v4 pool: against its quote, with the launchpad's hook. */
export function launchKey(token, quote, { poolFee, tickSpacing }, hooks) {
  const [currency0, currency1] = BigInt(quote) < BigInt(token) ? [quote, token] : [token, quote];
  return { currency0, currency1, fee: Number(poolFee), tickSpacing: Number(tickSpacing), hooks: hooks.toLowerCase() };
}

const curveQuotes = new Map();
/** What a token of the first launchpad launched against, as its factory keeps it: an address, or null for a token it doesn't
 * know. Throws when the chain can't be read: taking USDG for ETH would be out by a factor of billions. */
export async function curveQuote(token) {
  const key = token.toLowerCase();
  if (curveQuotes.has(key)) return curveQuotes.get(key);
  const l = await rh.readContract({ address: FACTORY, abi: factoryAbi, functionName: "getLaunchedToken", args: [key] });
  if (!l.exists) return null;
  if (curveQuotes.size > 20_000) curveQuotes.clear();
  curveQuotes.set(key, l.pairToken.toLowerCase());
  return l.pairToken.toLowerCase();
}

const v3Records = new Map();
/** What the V3 factory keeps of a token: its record and its pool's hook. Null when it isn't one of its tokens. The pool
 * is worked out from these, never from a pool's own events: anyone can open another pool for the same token. */
export async function v3Record(token, { client = rh, blockNumber, fresh = false } = {}) {
  const key = token.toLowerCase();
  if (!fresh && v3Records.has(key)) return v3Records.get(key);
  const at = blockNumber === undefined ? {} : { blockNumber };
  const [l, hook] = await Promise.all([
    client.readContract({ address: FACTORY_V3, abi: factoryAbi, functionName: "getLaunchedToken", args: [token], ...at }),
    // The factory refuses (reverts) this one for a token it didn't launch, which getLaunchedToken answers with `exists`
    // false: every token from elsewhere, from CASHCAT to the Stock Tokens. That isn't a failed read.
    client.readContract({ address: FACTORY_V3, abi: factoryAbi, functionName: "hookOf", args: [token], ...at }).catch((e) => ({ failed: e })),
  ]);
  if (!l.exists) return null;
  if (hook?.failed) throw hook.failed;
  const quote = l.pairToken.toLowerCase();
  const poolKey = launchKey(key, quote, l, hook);
  const record = { ...l, version: 3, hook: hook.toLowerCase(), key: poolKey, pool: v4PoolId(poolKey) };
  if (v3Records.size > 20_000) v3Records.clear();
  v3Records.set(key, record);
  return record;
}

// Launches made through Pons's own Launch API are signed by Pons's wallets, so their event names one of those as the deployer.
// The creator is the wallet that owns the API key: it gets the fees and holds the controls, and the launch registers it with
// the pool's hook. These are the wallets GET /v1/status listed on Dec 23, 2026; the list is read again every hour.
export const PONS_SENDERS = new Set(["0xc5ccee2078835f6d1a41147b1f6f589ca90f750a", "0x0d1387b16a8ffba304a7a4d63af3107c7a65ae6c"]);
export const POOL_REGISTERED = "0x01bf263a1db1652580721573296e1a1fa70b3d4c87f61d02a69c4e1109d2d573"; // topic: poolId; data: memecoin, quoteToken, creator
let sendersAt = 0;
/** Adds the wallets Pons's Launch API sends from today to PONS_SENDERS. Never throws: without an answer the list stays. */
export async function loadPonsSenders() {
  if (Date.now() - sendersAt < 3_600_000) return PONS_SENDERS;
  sendersAt = Date.now();
  try {
    const res = await fetch("https://launchapi.ponsfamily.com/v1/status", { signal: AbortSignal.timeout(2_000), headers: { accept: "application/json", "user-agent": "autonomo-tools" } });
    const { deployers } = await res.json();
    for (const d of Array.isArray(deployers) ? deployers : []) if (/^0x[0-9a-fA-F]{40}$/.test(d)) PONS_SENDERS.add(d.toLowerCase());
  } catch {
    sendersAt = Date.now() - 3_000_000; // asked again in ten minutes
  }
  return PONS_SENDERS;
}

const HOOK_SET = "0x85233385d7c2d337976a76494ae7c60c53442ad0843d53bbbcbe028bdc35c851"; // LaunchHook(token, hook), from the V3 factory
/** The hooks a launch transaction's logs name for V3 pools, V3's usual one always among them: Pons can approve others. */
export const hooksOf = (logs) => new Set([HOOK_V3, ...logs.filter((l) => String(l.address).toLowerCase() === FACTORY_V3 && l.topics?.[0] === HOOK_SET).map((l) => addr(l.topics[2]))]);

/** The creator a PoolRegistered log names for this token, or null for any other log. */
export function registeredCreator(log, token) {
  if (log?.topics?.[0] !== POOL_REGISTERED) return null;
  const at = words(log.data).map((w) => `0x${w.toString(16).padStart(40, "0")}`);
  return at[0] === token ? at[2] : null;
}

// About one V3 launch in five (27 of 150 on Dec 23, 2026) goes through this unverified contract, which makes a new contract for
// each launch to be the deployer. That one is empty and never used again: following it says nothing, and hides somebody's
// other launches. The relay's own event names the wallet it launched for, the one that sent the transaction and was left with
// the first buy in every launch looked at: 235 launches by 57 wallets, 39 of them by one.
export const LAUNCH_RELAY = "0xa9378eda13df6602d6c637f59f3c0797cd7f01eb";
export const RELAYED = "0x01937e4cd42e9b7187e05b387d1e47c08cd90a82522fdaa889731e4bf52c462d"; // topic: wallet; data: the deployer it made
export const RELAY_START = 139_000_000n; // the relay was made on Dec 17, 2026

/** The wallet the relay made this deployer for, from its logs, or null. */
export function relayedFor(logs, deployer) {
  const l = logs.find((x) => String(x.address).toLowerCase() === LAUNCH_RELAY && x.topics?.[0] === RELAYED && addr(`0x${x.data.slice(2, 66)}`) === deployer);
  return l ? addr(l.topics[1]) : null;
}
export const relayLogs = (from, to, chain = CHAINS.robinhood) => (to < RELAY_START ? [] : logsBetween({ address: LAUNCH_RELAY, topics: [RELAYED] }, from > RELAY_START ? from : RELAY_START, to, chain));

// Another launcher, unverified and not Pons's either: BOOK_LAUNCHER is the deployer of every token it launches. Someone sets up a
// launcher contract of their own first (LAUNCHER_FACTORY makes them), and later anyone can set the launch off: the
// transaction's sender is a passer-by, often a bot, and the fees go to a contract made for the token. A launcher's
// beneficiary is the wallet behind it, or a "book" (BOOK_FACTORY makes them), where many wallets put money in: its creator is
// the wallet that opened it. All nine launches up to Dec 23, 2026 lead to a wallet this way, three without a book and six with.
export const BOOK_LAUNCHER = "0x7c4db37c89e51e69960328734900e883e0404b2f";
export const LAUNCHER_FACTORY = "0xfa100c7e2c8fba935f4e67ea5edc96dde7a390dd";
export const BOOK_FACTORY = "0x31b03eb62df2eb6029c5923abaf9390614eef6e0";
export const LAUNCHER_MADE = "0xdd6b97ca3f5e91b91d8e7c44606e4b6cdc92fa14e085a0be857c3f0269b19c53"; // topics: launcher, beneficiary
export const BOOK_MADE = "0xf27cd2e48e337c5d2b4f0143e58ccaab653317126573d5d6b5d32917ee23ab90"; // topics: book, creator, launcher factory
export const BOOK_LAUNCHED = "0xdeb10c20c312be4ef535f8c7d997457b1e8e27eebe85fb37e0f7ff31800e7585"; // from the launcher; topics: the fees' contract, token
export const BOOK_LAUNCHER_START = 130_000_000n; // it was made on Dec 5, 2026, at block 130,286,011
const bookAbi = parseAbi([
  "function isLauncher(address) view returns (bool)",
  "function beneficiary() view returns (address)",
  "function isBook(address) view returns (bool)",
  "function creator() view returns (address)",
]);

/** The wallet behind a launch by BOOK_LAUNCHER. Throws when it can't be read. Anyone can make a contract that claims to be a
 * launcher or a book, so each factory is asked whether it is one of its own. */
async function bookCreator(launch, client = rh) {
  const read = (address, functionName, args = []) => client.readContract({ address, abi: bookAbi, functionName, args });
  const at = toHex(launch.block);
  const logs = await getLogs({ topics: [BOOK_LAUNCHED, null, pad(launch.token)], fromBlock: at, toBlock: at }, client);
  for (const l of logs) {
    const launcher = String(l.address).toLowerCase();
    if (!(await read(LAUNCHER_FACTORY, "isLauncher", [launcher]))) continue;
    const owner = (await read(launcher, "beneficiary")).toLowerCase();
    const creator = (await read(BOOK_FACTORY, "isBook", [owner])) ? (await read(owner, "creator")).toLowerCase() : owner;
    if (BigInt(creator) !== 0n) return creator;
  }
  throw new Error("the launch's creator couldn't be read");
}

/** Whether a launch event's deployer launches for others, so that the event alone doesn't say who the creator is. */
export const launchesForOthers = (deployer) => PONS_SENDERS.has(deployer) || deployer === BOOK_LAUNCHER;

/** Who created a V3 launch: its deployer, or the wallet it was made for when that is one of Pons's own (its Launch API), a
 * contract the launch relay made or BOOK_LAUNCHER. { creator, sender, through }: sender is Pons's wallet, through the relay's
 * contract or BOOK_LAUNCHER, else null. `relays` are the relay's logs when the caller has them, for many launches at once. */
export async function v3Creator(launch, record, { client = rh, relays = null } = {}) {
  if (launch.creator === BOOK_LAUNCHER) return { creator: await bookCreator(launch, client), sender: null, through: BOOK_LAUNCHER };
  if (!(await loadPonsSenders()).has(launch.creator)) {
    const wallet = relayedFor(relays ?? (await relayLogs(launch.block, launch.block, { ...CHAINS.robinhood, client })), launch.creator);
    return { creator: wallet ?? launch.creator, sender: null, through: wallet ? launch.creator : null };
  }
  const logs = await getLogs({ address: record.hook, topics: [POOL_REGISTERED, record.pool], fromBlock: toHex(launch.block), toBlock: toHex(launch.block) }, client);
  const creator = logs.map((l) => registeredCreator(l, launch.token)).find(Boolean);
  if (!creator) throw new Error("the launch's creator couldn't be read");
  return { creator, sender: launch.creator, through: null };
}

/** Who a launch on either launchpad was made for, when its deployer launches for others: { creator, sender, through }. Throws
 * when it can't be read. */
export async function launchedFor(launch) {
  if (launch.version === 3) return v3Creator(launch, launch.creator === BOOK_LAUNCHER ? null : await v3Record(launch.token));
  // Pons's Launch API made its first tokens on the first launchpad: there the factory's record says who gets the fees.
  const l = await rh.readContract({ address: FACTORY, abi: factoryAbi, functionName: "getLaunchedToken", args: [launch.token] });
  if (!l.exists) throw new Error("the launch factory's record couldn't be read");
  return { creator: l.creatorFeeRecipient.toLowerCase(), sender: launch.creator, through: null };
}

/** The launch of a token on either launchpad (readLaunch), or null if it wasn't launched there. A V3 launch comes with
 * its `pool`, as findPool gives it. */
export async function findLaunch(token, latest, options) {
  const log = await launchLog(token, latest, options);
  const launch = log && readLaunch(log);
  if (!launch) return launch;
  if (launch.version !== 3) {
    return PONS_SENDERS.has(launch.creator) ? { ...launch, ...(await launchedFor(launch)) } : launch;
  }
  const record = await v3Record(token);
  // The event is there and the record isn't: a node behind the others. Better no answer than half of one.
  if (!record) throw new Error("the launch factory's record couldn't be read");
  return { ...launch, ...(await v3Creator(launch, record)), hook: record.hook, pool: { id: record.pool, block: launch.block, quote: launch.quote, tokenIs0: record.key.currency0 === launch.token } };
}

const NO_ADDRESS = `0x${"0".repeat(40)}`;
/** What launches trade against that has a dollar price here. About one launch in six is against something else: USDG, or
 * another token, which has none. */
export const QUOTES = {
  [NO_ADDRESS]: { symbol: "ETH", decimals: 18, dollars: false },
  [WETH]: { symbol: "WETH", decimals: 18, dollars: false },
  [USDG]: { symbol: "USDG", decimals: 6, dollars: true },
};

/** Turns a raw amount of a quote (wei, millionths of a USDG) into ETH: a function, or null for a quote with no price here. */
export function toEth(quote, ethPrice, stocks = null) {
  const stock = stocks?.get(quote); // { decimals, usd } of one of Robinhood's Stock Tokens (_stockquote.js)
  if (stock && ethPrice > 0) return (raw) => ((Number(raw) / 10 ** stock.decimals) * stock.usd) / ethPrice;
  const q = QUOTES[quote];
  if (!q || (q.dollars && !(ethPrice > 0))) return null;
  return (raw) => Number(raw) / 10 ** q.decimals / (q.dollars ? ethPrice : 1);
}

/** A trade's price in ETH: raw quote per raw token, as if both had 18 decimals (callers correct for the token's own). */
const inEth = (ratio, quote, ethPrice) => {
  const eth = toEth(quote, ethPrice);
  return eth === null || ratio === null ? null : eth(ratio) * 1e18;
};
/** ETH's price, only when the quote needs it. */
const ethPriceFor = (quote) => (QUOTES[quote]?.dollars ? ethUsd() : null);

/** Raw quote per raw token at a v4 pool's sqrtPriceX96. */
export function quotePerToken(sqrtPriceX96, tokenIs0) {
  const price = (Number(sqrtPriceX96) / 2 ** 96) ** 2;
  return tokenIs0 ? price : 1 / price;
}

/** What a V3 pool holds of its quote, raw: the launch's one position starts at `startTick` with tokens only, so its quote
 * is what buyers have put in since. That is what sellers can take out. Liquidity anyone else added at the current price
 * counts too, so it reads a little high then. */
export function quoteInV3Pool({ sqrtPriceX96, liquidity, startTick, tokenIs0 }) {
  const now = Number(sqrtPriceX96) / 2 ** 96;
  const start = 1.0001 ** (startTick / 2);
  const held = tokenIs0 ? now - start : 1 / now - 1 / start;
  return Math.max(0, Number(liquidity) * held);
}

/**
 * Who bought and sold in the PoolManager, from a token's transfers. Many trades go through a router or two, so the
 * PoolManager's own transfers name contracts: what counts is what each address is left with at the end of the
 * transaction. `rows` are { hash, block, time, from, to, value } in order, `skip` addresses that are never a trader. Gives
 * { hash, block, time, wallet, raw }, raw above zero for a buy and below it for a sale (or for liquidity added).
 */
export function poolMoves(rows, poolManager, skip = new Set()) {
  const txs = new Map();
  for (const r of rows) {
    const t = txs.get(r.hash) ?? { row: r, net: new Map(), out: false, in: false };
    const value = BigInt(r.value || 0);
    t.net.set(r.from, (t.net.get(r.from) ?? 0n) - value);
    t.net.set(r.to, (t.net.get(r.to) ?? 0n) + value);
    if (r.from === poolManager) t.out = true;
    if (r.to === poolManager) t.in = true;
    txs.set(r.hash, t);
  }
  const moves = [];
  for (const { row, net, out, in: into } of txs.values()) {
    for (const [wallet, raw] of net) {
      if (wallet === poolManager || wallet === NO_ADDRESS || wallet === DEAD_ADDRESS || skip.has(wallet)) continue;
      if ((raw > 0n && out) || (raw < 0n && into)) moves.push({ hash: row.hash, block: row.block, time: row.time, wallet, raw });
    }
  }
  return moves;
}
const DEAD_ADDRESS = "0x000000000000000000000000000000000000dead";

/** Price in ETH from the latest buy or sell on a curve since `fromBlock`.
 * Buys and sells are queried separately: the RPC caps "buy or sell" queries at 100,000 blocks, but allows far
 * larger ranges for a single event type on one contract. */
export async function curvePrice(curve, latest, fromBlock = 0n, quote = NO_ADDRESS) {
  const from = fromBlock > 0n ? fromBlock : latest > LOOKBACK ? latest - LOOKBACK : 0n;
  const [buys, sells] = await Promise.all([
    logsBetween({ address: curve, topics: [BUY] }, from, latest),
    logsBetween({ address: curve, topics: [SELL] }, from, latest),
  ]);
  const order = (l) => BigInt(l.blockNumber) * 100_000n + BigInt(l.logIndex);
  const last = [buys.at(-1), sells.at(-1)].filter(Boolean).sort((a, b) => (order(a) > order(b) ? -1 : 1))[0];
  if (!last) return null;
  const w = words(last.data);
  const [eth, tokens] = last.topics[0] === BUY ? [w[0], w[1]] : [w[1], w[0]];
  const [block, ethPrice] = await Promise.all([rh.getBlock({ blockNumber: BigInt(last.blockNumber) }), ethPriceFor(quote)]);
  return {
    priceEth: tokens > 0n ? inEth(Number(eth) / Number(tokens), quote, ethPrice) : null,
    ratio: tokens > 0n ? Number(eth) / Number(tokens) : null, // raw quote per raw token, for a quote priced elsewhere
    side: last.topics[0] === BUY ? "buy" : "sell",
    time: new Date(Number(block.timestamp) * 1000).toISOString(),
    tx: last.transactionHash,
  };
}

// Graduated tokens leave their curve for a Uniswap v4 pool, against what they launched against, whose hook was made by
// the launchpad factory.
const POOL_MANAGER = "0x8366a39cc670b4001a1121b8f6a443a643e40951";
const V4_INITIALIZE = "0xdd466e674ea557f56295e2d0218a125ea4b4f0f6f3307b95f85e6110838d6438"; // topics: id, currency0, currency1
export const V4_SWAP = "0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f"; // topics: id, sender; data: amount0, amount1, sqrtPriceX96, …
// The hook the factory graduates tokens into (it's baked into the factory's bytecode). Anyone can deploy a hook
// whose factory() returns the launchpad, so only this exact address counts.
const LAUNCHPAD_HOOK = 0xe5e702641ea86f4ae6cc3cdaed2b886f976be044n;
export const signed = (w) => (w >= 2n ** 255n ? w - 2n ** 256n : w);

const poolCache = new Map();
/** The launchpad's v4 pool for a graduated token of the first launchpad, or null while it's still on its curve: { id,
 * block, quote, tokenIs0 }.
 * Look-alike pools for the same token (other hooks, no hook) are ignored, so they can't set the price. */
export async function findPool(token, latest, fromBlock, quote = NO_ADDRESS) {
  const key = token.toLowerCase();
  const tokenIs0 = BigInt(key) < BigInt(quote);
  const hit = poolCache.get(key);
  if (hit && (hit.pool || Date.now() - hit.at < 60_000)) return hit.pool;
  const inits = await logsBetween({ address: POOL_MANAGER, topics: [V4_INITIALIZE, null, ...(tokenIs0 ? [pad(key), pad(quote)] : [pad(quote), pad(key)])] }, fromBlock, latest);
  const init = inits.find((l) => words(l.data)[2] === LAUNCHPAD_HOOK); // data: fee, tickSpacing, hooks, …
  const pool = init ? { id: init.topics[1], block: BigInt(init.blockNumber), quote, tokenIs0 } : null;
  poolCache.set(key, { at: Date.now(), pool });
  return pool;
}

/** Price in ETH from the latest swap in a launchpad token's v4 pool, searching back from the newest blocks. `priceEth` is
 * null when the pool's quote has no price here. */
export async function poolPrice(pool, latest) {
  for (let span = 100_000n; ; span *= 4n) {
    const from = latest - span > pool.block ? latest - span : pool.block;
    const swaps = await logsBetween({ address: POOL_MANAGER, topics: [V4_SWAP, pool.id] }, from, latest);
    const last = swaps.at(-1);
    if (last) {
      const [amount0, amount1, sqrtPriceX96] = words(last.data);
      const [block, ethPrice] = await Promise.all([rh.getBlock({ blockNumber: BigInt(last.blockNumber) }), ethPriceFor(pool.quote)]);
      return {
        priceEth: inEth(quotePerToken(sqrtPriceX96, pool.tokenIs0), pool.quote, ethPrice),
        ratio: quotePerToken(sqrtPriceX96, pool.tokenIs0),
        side: signed(pool.tokenIs0 ? amount1 : amount0) < 0n ? "buy" : "sell", // the swapper paid the quote in
        time: new Date(Number(block.timestamp) * 1000).toISOString(),
        tx: last.transactionHash,
        venue: "uniswap-v4",
      };
    }
    if (from === pool.block) return null;
  }
}

/** Price in ETH of a launchpad token: its v4 pool on V3 or once it has graduated, otherwise its curve. */
export async function launchPrice(token, launch, latest) {
  const pool = launch.pool ?? (await findPool(token, latest, launch.block, launch.quote));
  if (pool) {
    const last = await poolPrice(pool, latest);
    if (last) return last;
  }
  if (!launch.curve) return null; // V3: no swap yet
  const last = await curvePrice(launch.curve, latest, launch.block, launch.quote);
  return last && { ...last, venue: "curve" };
}

// ---- Blockscout PRO API: a wallet's whole history, which the RPC can't give. Used by Dev Wallet Tracker and
// Holders & Bundles. BLOCKSCOUT_KEY is its own key; BLOCKSCOUT_RPS is how many requests a second the plan allows
// (the Builder plan takes 15, so the default leaves a little room).
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** What a promise gives, or null when it takes longer than `ms`. */
export async function inTime(promise, ms) {
  let timer;
  const late = new Promise((done) => { timer = setTimeout(done, Math.max(0, ms), null); });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/** Vercel's waitUntil, as @vercel/functions exports it, without the package: keeps the function running until the promise
 * settles, up to its time limit. Outside Vercel (tests, local runs) there's no request context: it does nothing. */
export const waitUntil = (promise) => globalThis[Symbol.for("@vercel/request-context")]?.get?.()?.waitUntil?.(promise);

const GAP_MS = 1000 / Math.max(1, Number(process.env.BLOCKSCOUT_RPS) || 13);
let queue = Promise.resolve();
let lastSent = 0;
/** Requests start one gap apart and then run side by side, so a burst never passes the plan's limit. */
function turn() {
  queue = queue.then(async () => {
    const wait = lastSent + GAP_MS - Date.now();
    if (wait > 0) await sleep(wait);
    lastSent = Date.now();
  });
  return queue;
}

export const hasBlockscout = () => Boolean(process.env.BLOCKSCOUT_KEY?.trim());

/** One Blockscout request on a chain (Robinhood Chain unless given); null for a 404. The key rides in the query,
 * so errors never carry the URL. Both chains share one key and one rate limit. Each try gets `waitMs`, up to
 * `tries` times. With `body`, it is POSTed as JSON (the explorer's /json-rpc). */
export async function blockscout(path, params = {}, chain = CHAINS.robinhood, { waitMs = 10_000, tries = 4, body } = {}) {
  const url = new URL(chain.blockscout + path);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
  url.searchParams.set("apikey", process.env.BLOCKSCOUT_KEY.trim());
  for (let attempt = 0; attempt < tries; attempt++) {
    await turn();
    let res;
    try {
      // Blockscout turns away some default client names, so this sends the one its docs are tested with.
      res = await fetch(url, {
        headers: { "user-agent": "curl/8.5.0", accept: "application/json", ...(body && { "content-type": "application/json" }) },
        ...(body && { method: "POST", body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(waitMs),
      });
    } catch {
      continue;
    }
    if (res.status === 404) return null;
    if (res.status === 429 || res.status >= 500) {
      await sleep(300 * (attempt + 1));
      continue;
    }
    if (!res.ok) throw new Error(`Blockscout answered ${res.status} for ${path}`);
    return res.json();
  }
  throw new Error(`Blockscout didn't answer for ${path}`);
}

/** The block a contract was created in, or null when Blockscout doesn't know. */
async function creationBlock(address) {
  const about = await blockscout(`/api/v2/addresses/${address}`);
  const hash = about?.creation_transaction_hash ?? about?.creation_tx_hash;
  if (!hash) return null;
  const tx = await blockscout(`/api/v2/transactions/${hash}`);
  return tx?.block_number ? BigInt(tx.block_number) : null;
}

const names = new Map();
/** The verified name of a contract ("PoolManager"), or null for a wallet or an unnamed contract. Never throws. */
export async function contractName(address, chain = CHAINS.robinhood) {
  const address_ = address.toLowerCase();
  const key = chain === CHAINS.robinhood ? address_ : `${chain.id}:${address_}`;
  if (names.has(key)) return names.get(key);
  if (!hasBlockscout()) return null;
  try {
    const about = await blockscout(`/api/v2/addresses/${address_}`, {}, chain);
    const name = about?.is_contract && about.name ? String(about.name).slice(0, 60) : null;
    if (names.size > 20_000) names.clear();
    names.set(key, name);
    return name;
  } catch {
    return null;
  }
}

// One list request gives at most 10,000 rows, and Blockscout took 5 to 11 s to send that many, more than 40 s in a slow
// spell (Dec 11, 2026): past the 10 s a request gets, so a busy wallet's whole list was cut off and asked again, up to
// four times, and the check failed. A whole list is read in pages of 1,000 instead, the first alone and the other nine
// side by side when it comes back full: 5.6 s for 10,000 rows, 14 to 22 s in the slow spell. A page gets two tries of
// 20 s each, since cutting a slow page off at 10 s only starts it again from nothing.
export const LIST_PAGE = 1_000;
export const LIST_MAX = 10_000;
const PAGE_WAIT = { waitMs: 20_000, tries: 2 };

/** The rows of an Etherscan-style answer, [] when it says there are none, or null when it says neither: an error comes
 * back with status 200 and no list too. */
export function rowsOf(answer) {
  if (Array.isArray(answer?.result)) return answer.result.length || saysNone(answer) ? answer.result : null;
  return saysNone(answer) ? [] : null;
}
const saysNone = (answer) => /^no .*found$/i.test(String(answer?.message ?? "").trim());

const listPage = (action, params, chain, options) => blockscout("/api", { module: "account", action, sort: "asc", ...params }, chain, options);

/** One page of a list, or null when Blockscout's answer isn't a list and doesn't say there is nothing: for a caller that
 * keeps what it finds, and must not take a failure for "nothing there". */
export const blockscoutRows = async (action, params, chain = CHAINS.robinhood) => rowsOf(await listPage(action, params, chain));

/** An Etherscan-style list (tokentx, txlist, txlistinternal), oldest first. Empty comes back as a message, not a list.
 * A caller that names a page or a page size gets that page; otherwise the whole list, up to LIST_MAX rows. */
export async function blockscoutList(action, params, chain = CHAINS.robinhood) {
  const read = async (page) => {
    const r = await listPage(action, { ...params, ...page }, chain, page ? PAGE_WAIT : undefined);
    return Array.isArray(r?.result) ? r.result : [];
  };
  if ("page" in params || "offset" in params) return read();
  const first = await read({ page: 1, offset: LIST_PAGE });
  if (first.length < LIST_PAGE) return first;
  const rest = await Promise.all(Array.from({ length: LIST_MAX / LIST_PAGE - 1 }, (_, i) => read({ page: i + 2, offset: LIST_PAGE })));
  return [first, ...rest].flat();
}

/** The earliest log matching a filter in [from, to], or null. Halves the range when the RPC says it holds too many
 * logs and looks at the later half only when the earlier one is empty, so a busy contract costs a few dozen requests at most. */
export async function firstLog(filter, from, to, chain, budget = { left: 60 }) {
  if (budget.left-- <= 0) throw new Error("first log search ran out of requests");
  try {
    const logs = await getLogs({ ...filter, fromBlock: toHex(from), toBlock: toHex(to) }, chain.client);
    return logs[0] ?? null;
  } catch (e) {
    const said = `${e.details ?? e.message}`;
    if (e.status === 429 || /too many requests|rate.?limit/i.test(said)) throw e;
    if (to - from < 500n || !/exceed|limit|too many|spans|allowed/i.test(said)) throw e;
    const mid = from + (to - from) / 2n;
    return (await firstLog(filter, from, mid, chain, budget)) ?? firstLog(filter, mid + 1n, to, chain, budget);
  }
}

const origins = new Map();
/** Where a Base token came from: its first mint (block, time, transaction, who sent it, who got the supply) and,
 * when one of the known launchpads made it, which one and its creator. Null when the token was never minted. */
export async function baseOrigin(token) {
  const key = token.toLowerCase();
  const latest = await bs.getBlockNumber();
  if (origins.has(key)) return { ...origins.get(key), latest };
  const mint = await firstLog({ address: key, topics: [TRANSFER, pad("0x0")] }, 0n, latest, CHAINS.base);
  if (!mint) return null;
  const hash = mint.transactionHash;
  const [receipt, tx] = await Promise.all([bs.getTransactionReceipt({ hash }), bs.getTransaction({ hash })]);
  const origin = {
    block: BigInt(mint.blockNumber),
    time: mint.blockTimestamp ? Number(mint.blockTimestamp) : null,
    tx: hash,
    sender: tx.from.toLowerCase(),
    mintedTo: addr(mint.topics[2]),
    launch: baseLaunchFromLogs(key, receipt.logs),
  };
  if (origins.size > 5000) origins.clear();
  origins.set(key, origin);
  return { ...origin, latest };
}

/** All logs like logsBetween, but gives up once there are more than `max`, or after `seen.deadline`: throws an
 * error with `tooMany` set, so a busy token's history is never read halfway. */
export async function logsCapped(filter, from, to, chain, max, seen = { logs: 0 }) {
  if (seen.deadline && Date.now() > seen.deadline) throw Object.assign(new Error("log reading ran out of time"), { tooMany: true });
  let logs;
  try {
    logs = await getLogs({ ...filter, fromBlock: toHex(from), toBlock: toHex(to) }, chain.client);
  } catch (e) {
    const said = `${e.details ?? e.message}`;
    if (e.status === 429 || /too many requests|rate.?limit/i.test(said)) throw e;
    if (to - from < 500n || !/exceed|limit|too many|spans|allowed/i.test(said)) throw e;
    const mid = from + (to - from) / 2n;
    const a = await logsCapped(filter, from, mid, chain, max, seen);
    return [...a, ...(await logsCapped(filter, mid + 1n, to, chain, max, seen))];
  }
  seen.logs += logs.length;
  if (seen.logs > max) throw Object.assign(new Error(`more than ${max} logs`), { tooMany: true });
  return logs;
}

const pairAbi = parseAbi(["function token0() view returns (address)", "function token1() view returns (address)"]);

/** Whether a contract is a Uniswap-style pool of the token: it answers token0() and token1() and one of them is it. */
export async function isPoolOf(address, token, client) {
  const [t0, t1] = await Promise.all(
    ["token0", "token1"].map((fn) => client.readContract({ address, abi: pairAbi, functionName: fn }).catch(() => null)),
  );
  return [t0, t1].some((t) => t && t.toLowerCase() === token.toLowerCase());
}

/** A Transfer log as an Etherscan-style row, the shape the Blockscout lists use. */
export const transferRow = (l) => ({
  from: addr(l.topics[1]),
  to: addr(l.topics[2]),
  value: BigInt(l.data === "0x" ? 0 : l.data).toString(),
  timeStamp: String(Number(l.blockTimestamp ?? 0)),
  blockNumber: String(Number(l.blockNumber)),
  hash: l.transactionHash,
  logIndex: Number(l.logIndex),
});

export function sendJson(res, status, body) {
  res.setHeader("Cache-Control", "no-store");
  return res.status(status).json(body);
}

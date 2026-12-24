// What an address is: a wallet, a smart wallet or a contract, and for a contract whether it's verified, a proxy, a
// Safe or a token, with its age, activity, the roles we know it by and plain warnings. Used by Address Profile
// (api/address.js). Tx Preview uses the short version at the end for the contracts a call touches.
//
// What the chain says comes first: the kind of address (its code), proxies (their storage slots), Safes (their
// singleton and proxy code) and tokens (their own reads). The explorer (Blockscout) adds what the chain can't give
// cheaply: whether the source is verified, who created a contract and when, holder counts and the first and last
// transaction. When the explorer doesn't answer, those fields say "unknown" and the answer still goes out.
//
// Labels are never taken from what an address says about itself. A splitter is labelled only when one of Autonomo's
// factories derives exactly that address for the recipient it names; everything else comes from our own list.
//
// On Robinhood Chain, an address that is the owner or a key of an Upoch agent also gets an `upoch` block: its role from
// Upoch's contract, and the agent's Upoch Verified status and Upoch Score from Upoch's public API (_upoch.js).

import { formatEther, formatUnits, keccak256, parseAbi } from "viem";
import {
  AUTONOMO, BASE_LAUNCHPADS, blockscout, BOOK_FACTORY, BOOK_LAUNCHER, CHAINS, codeClient, ethUsd, EXECUTOR_V3, FACTORY, FACTORY_V3, FEE_ESCROWS, findLaunch, HOOK_V3, LAUNCH_RELAY, LAUNCHER_FACTORY, LOCKER_V3, PONS_SENDERS, hasBlockscout, kindOfCode, SPLITTER_FACTORIES,
  splittersFor, USDG, WETH,
} from "./_lib.js";
import { stockTokens } from "./_stocks.js";
import { EPOCH, upochFor } from "./_upoch.js";

const PROFILE_MS = 5 * 60_000;
const EXPLORER_MS = 7_000; // the explorer's share of the answer time; past it, its fields are "unknown"
const DAY_MS = 24 * 3_600_000;
export const UNKNOWN = "unknown";

const USDC_BASE = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const WETH_BASE = "0x4200000000000000000000000000000000000006";
const PAYMENT_SAFE = "0x92a99fbd386f87277b6009bff4c56728ec5f7354"; // Autonomo's 2-of-2, on both chains

// Storage slots that say a contract is a proxy, and where Safes keep their guard and fallback handler.
export const SLOTS = {
  implementation: "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc", // EIP-1967
  beacon: "0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50", // EIP-1967
  admin: "0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103", // EIP-1967
  proxiable: "0xc5f16f0fcc639fa48a6947836d9850f504798523bf8c9a3a87d5876cf622bcf7", // EIP-1822 (UUPS before EIP-1967)
  zeppelinos: "0x7050c9e0f4ca769c69bd3a8ef740bc37934f8e2c036e5a723fd8ee048ed3f8c3", // before EIP-1967: USDC on Base
  first: "0x0", // a Safe proxy keeps its singleton here
  safeGuard: "0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8",
  safeFallback: "0x6c9a6c4a39284e37ed1cf53d337577d14212a4870fb976a4366c693b939918d5",
};

// Safe's official singletons, at the same address on every chain (all eight checked on Robinhood Chain, Dec 2, 2026).
const SAFE_SINGLETONS = {
  "0xd9db270c1b5e3bd161e8c8503c55ceabee709552": "1.3.0",
  "0x3e5c63644e683549055b9be8653de26e0b4cd36e": "1.3.0", // L2
  "0x69f4d1788e39c87893c980c06edf4b7f686e2938": "1.3.0", // eip155
  "0xfb1bffc9d739b8d520daf37df666da4c687191ea": "1.3.0", // eip155, L2
  "0x41675c099f32341bf84bfc5382af534df5c7461a": "1.4.1",
  "0x29fcb43b46531bca003ddc8fcb67ffe91900c762": "1.4.1", // L2
  "0xff51a5898e281db6dfc7855790607438df2ca44b": "1.5.0",
  "0xedd160febbd92e350d4d398fb636302fccd67c7e": "1.5.0", // L2
};
// The code of a proxy made by Safe's official factories (keccak256 of the runtime code): 1.3.0, 1.4.1 and 1.5.0.
const SAFE_PROXY_CODE = new Set([
  "0xb89c1b3bdf2cf8827818646bce9a8f6e372885f8c55e5c07acbd307cb133b000",
  "0xd7d408ebcd99b2b70be43e20253d6d92a8ea8fab29bd3be7f55b10032331fb4c",
  "0x4e381985ca68b3e5d27b4425fa581c19cf33146d3f887a3cfca96f55528ea46f",
]);

// A minimal proxy: tiny code whose one call is a DELEGATECALL to an address written into it (PUSH20 <address> GAS
// DELEGATECALL). Covers EIP-1167 (45 bytes), the 44-byte variant thirdweb's clones use and Solady's PUSH0 version.
const MINIMAL_PROXY = /^0x(?:[0-9a-f]{2}){0,24}73([0-9a-f]{40})5af4(?:[0-9a-f]{2}){0,24}$/;

const probeAbi = parseAbi([
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
  "function totalSupply() view returns (uint256)",
  "function supportsInterface(bytes4 id) view returns (bool)",
  "function implementation() view returns (address)",
  "function recipient() view returns (address)",
  "function VERSION() view returns (string)",
  "function getThreshold() view returns (uint256)",
  "function getOwners() view returns (address[])",
  "function getModulesPaginated(address start, uint256 pageSize) view returns (address[] array, address next)",
]);
const ERC721 = "0x80ac58cd";
const ERC1155 = "0xd9b67a26";
const SENTINEL = "0x0000000000000000000000000000000000000001";

// The roles we know addresses by, from our own list. Checked Dec 2, 2026: Robinhood Chain entries against their names on
// its explorer; Base entries only for having code (its explorer was down).
const LAUNCHPAD = "Pons";
const KNOWN = {
  robinhood: {
    "0x8366a39cc670b4001a1121b8f6a443a643e40951": ["Uniswap v4 PoolManager", "dex"],
    "0x000000000022d473030f116ddee9f6b43ac78ba3": ["Permit2", "dex"],
    "0x6131b5fae19ea4f9d964eac0408e4408b66337b5": ["KyberSwap router", "dex"],
    [FACTORY]: [`${LAUNCHPAD} launchpad factory`, "launchpad"],
    "0x267444d099b10fb5ed7c3cc7b7c767adca574952": [`${LAUNCHPAD} launch locker`, "launchpad"],
    "0xe5e702641ea86f4ae6cc3cdaed2b886f976be044": [`${LAUNCHPAD} launchpad's Uniswap v4 hook`, "launchpad"],
    [FEE_ESCROWS[0]]: [`${LAUNCHPAD} fee escrow`, "launchpad"],
    [FACTORY_V3]: [`${LAUNCHPAD} V3 launch factory`, "launchpad"],
    [LOCKER_V3]: [`${LAUNCHPAD} V3 liquidity locker`, "launchpad"],
    [HOOK_V3]: [`${LAUNCHPAD} V3 Uniswap v4 hook`, "launchpad"],
    [EXECUTOR_V3]: [`${LAUNCHPAD} V3 pool opener`, "launchpad"],
    [LAUNCH_RELAY]: ["Launch relay for Pons V3 (not Pons's own)", "launchpad"],
    [BOOK_LAUNCHER]: ["Shared launcher for Pons V3 (not Pons's own)", "launchpad"],
    [LAUNCHER_FACTORY]: ["Shared launcher's factory, for Pons V3 (not Pons's own)", "launchpad"],
    [BOOK_FACTORY]: ["Shared launcher's group factory, for Pons V3 (not Pons's own)", "launchpad"],
    ...Object.fromEntries([...PONS_SENDERS].map((x) => [x, [`${LAUNCHPAD} Launch API wallet`, "launchpad"]])),
    [FEE_ESCROWS[1]]: [`${LAUNCHPAD} V3 fee escrow`, "launchpad"],
    [USDG]: ["USDG", "token"],
    [WETH]: ["WETH", "token"],
    [AUTONOMO]: ["Autonomo-token", "autonomo"],
    "0x402085c248eea27d92e8b30b2c58ed07f9e20001": ["x402 Permit2 proxy", "payments"],
    "0x8004a169fb4a3325136eb29fa0ceb6d2e539a432": ["ERC-8004 identity registry", "registry"],
    [EPOCH]: ["Upoch checkpoint registry", "registry"],
    "0x8691b73ebe4064fbaaef05ea893cd2e5584b2c37": ["Autonomo BurnSplitterFactoryV2", "autonomo"],
    "0x70a76f1e4bb8e8ffa2a8451beb93c1900c45bbd8": ["Autonomo BurnSplitterFactory", "autonomo"],
    "0x4d0d18a0ecba457a4a8db093553eadec37d08464": ["Autonomo BuybackBurner", "autonomo"],
    "0xa93d4029fd4d6bfe2a1e739f50b4d38e1d8e777a": ["Autonomo MirrorBurnPot", "autonomo"],
    "0xd76cbd6f38649aa13ac1817c8451a655f2e90e51": ["Autonomo ProviderBondV2", "autonomo"],
    "0x27f0271e3dd8f15eb2aa34032c05343e3edf72fa": ["Autonomo ProviderBond (version 1, retired)", "autonomo"],
    "0xf8795f9f5f92fec042d94a8d879770c0bde9d277": ["Autonomo rewards vesting", "autonomo"],
    [PAYMENT_SAFE]: ["Autonomo payment Safe", "autonomo"],
    "0x68aa21699247a5f0b90661c50004e426507fe9f8": ["Autonomo x402 facilitator", "autonomo"],
  },
  base: {
    "0x498581ff718922c3f8e6a244956af099b2652b2b": ["Uniswap v4 PoolManager", "dex"],
    "0x000000000022d473030f116ddee9f6b43ac78ba3": ["Permit2", "dex"],
    "0x402085c248eea27d92e8b30b2c58ed07f9e20001": ["x402 Permit2 proxy", "payments"],
    [USDC_BASE]: ["USDC", "token"],
    [WETH_BASE]: ["WETH", "token"],
    "0xd15fe8df1074de6b65fbdb888ced73531c2100d6": ["Autonomo BaseSplitterFactory", "autonomo"],
    [PAYMENT_SAFE]: ["Autonomo payment Safe", "autonomo"],
    ...Object.fromEntries(BASE_LAUNCHPADS.map((p) => [p.factory, [`${p.name} launch factory`, "launchpad"]])),
  },
};

// Tokens whose symbol is copied: the real address for each symbol on each chain. A token elsewhere with the same
// symbol is an impostor. Autonomo-token exists on Robinhood Chain only, so on Base any token named for it is one too.
// Robinhood's Stock Tokens are added from Robinhood's own list (_stocks.js).
const REAL_TOKENS = {
  robinhood: { USDG: [USDG, "USDG"], WETH: [WETH, "WETH"], AUTONOMO: [AUTONOMO, "Autonomo-token"] },
  base: { USDC: [USDC_BASE, "USDC"], WETH: [WETH_BASE, "WETH"], AUTONOMO: [null, "Autonomo-token, which exists on Robinhood Chain only"] },
};

// Letters from other alphabets that look like Latin capitals, so "NVDА" with a Cyrillic А still matches NVDA.
const LOOKALIKES = { А: "A", В: "B", Е: "E", К: "K", М: "M", Н: "H", О: "O", Р: "P", С: "C", Т: "T", Х: "X", У: "Y", Ѕ: "S", І: "I", Ј: "J", Α: "A", Β: "B", Ε: "E", Ζ: "Z", Η: "H", Ι: "I", Κ: "K", Μ: "M", Ν: "N", Ο: "O", Ρ: "P", Τ: "T", Υ: "Y", Χ: "X" };

/** A symbol as people read it: no $, no spaces, capitals, look-alike letters folded to Latin. */
export function symbolKey(symbol) {
  const s = String(symbol ?? "").normalize("NFKC").trim().replace(/^\$/, "").replace(/\s+/g, "").toUpperCase();
  return [...s].map((ch) => LOOKALIKES[ch] ?? ch).join("");
}

/** The real token a symbol belongs to when this address isn't it: { name, address } or null. */
export function impostorOf(symbol, address, chainKey, stocks) {
  const key = symbolKey(symbol);
  if (!key) return null;
  const own = REAL_TOKENS[chainKey]?.[key];
  if (own) return own[0] === address ? null : { name: own[1], address: own[0] };
  if (chainKey !== "robinhood") return null;
  const stock = stocks?.bySymbol?.get(key);
  return stock && stock.address !== address ? { name: `Robinhood's Stock Token ${stock.symbol}`, address: stock.address } : null;
}

const nonZero = (word) => {
  if (!word) return null;
  const a = `0x${String(word).slice(-40)}`.toLowerCase();
  return /^0x0{40}$/.test(a) ? null : a;
};
const within = (ms, promise) => Promise.race([promise, new Promise((r) => setTimeout(() => r(UNKNOWN), ms))]);
const safely = (promise) => promise.catch(() => UNKNOWN);

/** What the chain says about an address at one block. Throws when the chain can't be read. */
export async function readChain(address, chain) {
  const c = codeClient(chain);
  const blockNumber = await c.getBlockNumber();
  const at = { blockNumber };
  const [code, balance, nonce, block] = await Promise.all([
    c.getCode({ address, ...at }).then((x) => x ?? "0x"),
    c.getBalance({ address, ...at }),
    c.getTransactionCount({ address, ...at }),
    c.getBlock({ blockNumber }),
  ]);
  const raw = { address, chain: chain.key, block: Number(blockNumber), blockTime: Number(block.timestamp), code: code.toLowerCase(), balance, nonce };
  if (kindOfCode(code).kind !== "contract") return raw;

  const read = (fn, args = [], to = address) => c.readContract({ address: to, abi: probeAbi, functionName: fn, args, ...at }).catch(() => null);
  const slot = (s) => c.getStorageAt({ address, slot: s, ...at }).catch(() => null);
  const [implSlot, beaconSlot, adminSlot, proxiableSlot, firstSlot, name, symbol, decimals, totalSupply, is721, is1155, recipient] = await Promise.all([
    slot(SLOTS.implementation), slot(SLOTS.beacon), slot(SLOTS.admin), slot(SLOTS.proxiable), slot(SLOTS.first),
    read("name"), read("symbol"), read("decimals"), read("totalSupply"), read("supportsInterface", [ERC721]), read("supportsInterface", [ERC1155]),
    read("recipient"),
  ]);
  raw.codeHash = keccak256(code);
  raw.slots = { implementation: nonZero(implSlot), beacon: nonZero(beaconSlot), admin: nonZero(adminSlot), proxiable: nonZero(proxiableSlot), first: nonZero(firstSlot) };
  raw.tokenReads = { name, symbol, decimals: decimals === null ? null : Number(decimals), totalSupply, is721: is721 === true, is1155: is1155 === true };

  const later = [];
  if (raw.slots.beacon) later.push(read("implementation", [], raw.slots.beacon).then((a) => (raw.beaconImplementation = a ? a.toLowerCase() : null)));
  // A Safe: its proxy code is one of Safe's, or its first slot holds one of Safe's singletons. Either way, ask it.
  if (SAFE_PROXY_CODE.has(raw.codeHash) || SAFE_SINGLETONS[raw.slots.first ?? ""]) {
    later.push(
      Promise.all([
        read("VERSION"), read("getThreshold"), read("getOwners"), read("getModulesPaginated", [SENTINEL, 20n]),
        c.getStorageAt({ address, slot: SLOTS.safeGuard, ...at }).catch(() => null),
        c.getStorageAt({ address, slot: SLOTS.safeFallback, ...at }).catch(() => null),
      ]).then(([version, threshold, owners, modules, guard, fallback]) => {
        if (threshold === null || !owners) return;
        raw.safe = { version, threshold: Number(threshold), owners: owners.map((o) => o.toLowerCase()), modules: modules ? modules[0].map((m) => m.toLowerCase()) : null, moreModules: modules ? nonZero(modules[1]) !== SENTINEL && nonZero(modules[1]) !== null : null, guard: nonZero(guard), fallbackHandler: nonZero(fallback) };
      }),
    );
  }
  // A splitter names its recipient; it is one of ours only if a factory derives this very address for that recipient.
  const named = recipient ? recipient.toLowerCase() : null;
  if (named && !/^0x0{40}$/.test(named) && SPLITTER_FACTORIES[chain.key]) {
    later.push(splittersFor(named, chain).then((list) => (raw.splitterFor = list.includes(address) ? named : null), () => (raw.splitterFor = UNKNOWN)));
  }
  await Promise.all(later);
  return raw;
}

/** One address on the explorer: its verified name and whether its source is verified. */
async function explorerName(address, chain) {
  const about = await blockscout(`/api/v2/addresses/${address}`, {}, chain);
  return { address, name: about?.name ? String(about.name).slice(0, 80) : null, verified: about ? about.is_verified === true : false };
}

/** What the explorer says: verification, creation, holders, first and last transaction. Null without a key. Each part
 * that fails or runs past the time is "unknown"; an address the explorer has never seen is `about: null`. */
export async function readExplorer(address, chain, raw) {
  if (!hasBlockscout()) return null;
  const bs = (path, params) => safely(blockscout(path, params, chain));
  const list = (r) => (r === UNKNOWN ? UNKNOWN : Array.isArray(r?.result) ? r.result[0] ?? null : UNKNOWN);
  const [about, counters, first, last] = await Promise.all([
    bs(`/api/v2/addresses/${address}`),
    bs(`/api/v2/addresses/${address}/counters`),
    bs("/api", { module: "account", action: "txlist", address, sort: "asc", page: 1, offset: 1 }).then(list),
    bs("/api", { module: "account", action: "txlist", address, sort: "desc", page: 1, offset: 1 }).then(list),
  ]);
  const out = { about, counters, first, last, creation: null, delegate: null, implementation: null };
  const kind = kindOfCode(raw.code);
  const impl = implementationOf(raw, about);
  const creationTx = about && about !== UNKNOWN ? about.creation_transaction_hash ?? about.creation_tx_hash ?? null : null;
  await Promise.all([
    creationTx && bs(`/api/v2/transactions/${creationTx}`).then((t) => (out.creation = t === UNKNOWN || !t ? UNKNOWN : { tx: creationTx, time: t.timestamp ?? null })),
    kind.kind === "smart_wallet" && safely(explorerName(kind.delegate, chain)).then((d) => (out.delegate = d)),
    impl?.address && safely(explorerName(impl.address, chain)).then((d) => (out.implementation = d)),
  ]);
  return out;
}

/** Where a proxy's code lives, from the chain first: EIP-1967 slots, a beacon, EIP-1822, a minimal proxy, a Safe. Then
 * what the explorer says, for proxy kinds the chain reads above don't cover. Null when it isn't a proxy. */
export function implementationOf(raw, about) {
  if (kindOfCode(raw.code).kind !== "contract") return null;
  const s = raw.slots ?? {};
  const minimal = raw.code.match(MINIMAL_PROXY);
  if (minimal) return { type: "eip1167_minimal", address: `0x${minimal[1]}`, upgradeable: false, source: "chain" };
  if (s.beacon) return { type: "eip1967_beacon", address: raw.beaconImplementation ?? null, beacon: s.beacon, upgradeable: true, source: "chain" };
  if (s.implementation) return { type: "eip1967", address: s.implementation, upgradeable: true, source: "chain" };
  if (s.proxiable) return { type: "eip1822", address: s.proxiable, upgradeable: true, source: "chain" };
  if (s.zeppelinos) return { type: "zeppelinos", address: s.zeppelinos, upgradeable: true, source: "chain" };
  if (raw.safe && s.first) return { type: "safe", address: s.first, upgradeable: true, source: "chain" };
  const hint = about && about !== UNKNOWN ? about : null;
  const listed = hint?.implementations?.[0]?.address_hash ?? hint?.implementations?.[0]?.address ?? null;
  if (hint?.proxy_type && hint.proxy_type !== "eip7702" && listed) {
    return { type: String(hint.proxy_type), address: listed.toLowerCase(), upgradeable: null, source: "explorer" };
  }
  return null;
}

const ago = (ms) => {
  const h = ms / 3_600_000;
  return h < 1 ? `${Math.max(1, Math.round(ms / 60_000))} minutes` : h < 48 ? `${Math.round(h)} hours` : `${Math.round(h / 24)} days`;
};
const shortA = (a) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "");
const txOf = (row) => (row === UNKNOWN ? UNKNOWN : row ? { time: new Date(Number(row.timeStamp) * 1000).toISOString(), hash: row.hash } : null);

/** The answer, from the chain's and the explorer's reads. No network: everything it needs is passed in. */
export function describe(raw, ex, { stocks = null, ethPrice = null, launch = null, upoch = null } = {}) {
  const chain = CHAINS[raw.chain];
  const address = raw.address;
  const { kind, delegate } = kindOfCode(raw.code);
  const about = ex ? ex.about : UNKNOWN; // null: the explorer has never seen the address
  const known = about && about !== UNKNOWN;
  const flags = [];
  const flag = (severity, code, text) => flags.push({ code, severity, text });

  // A smart wallet runs its delegate's code, so whether that code can be read matters as much as for a contract.
  const delegateInfo = delegate
    ? { address: delegate, name: ex?.delegate && ex.delegate !== UNKNOWN ? ex.delegate.name : UNKNOWN, verified: ex?.delegate && ex.delegate !== UNKNOWN ? ex.delegate.verified : UNKNOWN }
    : null;
  if (delegateInfo?.verified === false) flag("caution", "delegate_not_verified", `It delegates to ${delegate}, a contract whose source isn't verified: the code this wallet runs can't be read.`);

  let contract = null;
  let created = null;
  if (kind === "contract") {
    const creation = ex?.creation;
    created = creation && creation !== UNKNOWN && creation.time ? Date.parse(creation.time) : null;
    contract = {
      verified: known ? about.is_verified === true : about === null ? false : UNKNOWN,
      name: known ? about.name ?? null : about === null ? null : UNKNOWN,
      creator: known ? about.creator_address_hash?.toLowerCase() ?? null : about === null ? null : UNKNOWN,
      created: created ? new Date(created).toISOString() : creation === UNKNOWN || about === UNKNOWN ? UNKNOWN : null,
      creationTx: creation && creation !== UNKNOWN ? creation.tx : known ? about.creation_transaction_hash ?? null : about === null ? null : UNKNOWN,
      ageHours: created ? Math.round(((raw.blockTime * 1000 - created) / 3_600_000) * 10) / 10 : null,
    };
    if (contract.verified === false) flag("caution", "contract_not_verified", "The contract's source isn't verified on the explorer, so what it does can't be read.");
    if (created && raw.blockTime * 1000 - created < DAY_MS) flag("caution", "created_recently", `Created ${ago(raw.blockTime * 1000 - created)} ago.`);
  }

  const impl = implementationOf(raw, about);
  let proxy = null;
  if (impl) {
    const info = ex?.implementation && ex.implementation !== UNKNOWN && ex.implementation.address === impl.address ? ex.implementation : null;
    proxy = {
      type: impl.type,
      implementation: impl.address ? { address: impl.address, name: info ? info.name : UNKNOWN, verified: info ? info.verified : UNKNOWN } : null,
      beacon: impl.beacon ?? null,
      admin: raw.slots?.admin ?? null,
      upgradeable: impl.upgradeable,
      source: impl.source,
    };
    if (info && info.verified === false) flag("caution", "proxy_unverified_implementation", `It's a proxy whose implementation (${impl.address}) isn't verified: the code that runs can't be read.`);
  }

  let safe = null;
  if (raw.safe) {
    const singleton = raw.slots?.first ?? null;
    const official = Boolean(SAFE_SINGLETONS[singleton ?? ""]) && SAFE_PROXY_CODE.has(raw.codeHash);
    safe = { ...raw.safe, singleton, official };
    if (!official) flag("caution", "safe_not_official", "It answers like a Safe, but its code or singleton isn't one of Safe's official releases, so its owners and threshold are only what it reports.");
  }

  let token = null;
  const t = raw.tokenReads;
  if (t) {
    const erc20 = t.totalSupply !== null && t.decimals !== null && (t.symbol !== null || t.name !== null);
    const standard = t.is1155 ? "ERC-1155" : t.is721 ? "ERC-721" : erc20 ? "ERC-20" : null;
    if (standard) {
      const listed = known ? about.token : null;
      token = {
        standard,
        name: t.name === null ? null : t.name.trim(),
        symbol: t.symbol === null ? null : t.symbol.trim(),
        decimals: standard === "ERC-20" ? t.decimals : null,
        supply: t.totalSupply === null ? null : standard === "ERC-20" ? formatUnits(t.totalSupply, t.decimals) : t.totalSupply.toString(),
        holders: listed?.holders_count != null ? Number(listed.holders_count) : known || about === null ? null : UNKNOWN,
        explorerType: listed?.type ?? null,
      };
      const real = t.symbol ? impostorOf(t.symbol, address, chain.key, stocks) : null;
      if (real) {
        const where = real.address ? ` (${real.address})` : "";
        flag("high", "impostor_symbol", `Its symbol ${t.symbol} is the symbol of ${real.name}${where}, but this is a different contract.`);
      }
    }
  }

  const labels = [];
  const label = (name, group, source) => labels.push({ name, group, source });
  const listedRole = KNOWN[chain.key]?.[address];
  if (listedRole) label(listedRole[0], listedRole[1], "list");
  if (raw.splitterFor && raw.splitterFor !== UNKNOWN) label(`Autonomo splitter for ${raw.splitterFor}`, "autonomo", "derived");
  const stock = chain.key === "robinhood" ? stocks?.byAddress?.get(address) : null;
  if (stock) label(`Robinhood Stock Token ${stock.symbol}`, "stock_token", "list");
  if (launch) label(`Token launched on the ${LAUNCHPAD} launchpad`, "launchpad", "derived");
  // Upoch roles, from Upoch's contract. The agent's name is its owner's own text, so it stays out of the labels.
  if (upoch && upoch !== UNKNOWN) {
    const few = upoch.more === 0 && upoch.agents.length <= 3;
    for (const [role, said, n] of [["owner", "Owner", upoch.owner_of], ["agent_key", "Agent key", upoch.key_of]]) {
      if (!n) continue;
      if (few) for (const a of upoch.agents.filter((x) => x.roles.includes(role))) label(`${said} of Upoch agent #${a.id}`, "upoch", "derived");
      else label(`${said} of ${n} Upoch agent${n === 1 ? "" : "s"}`, "upoch", "derived");
    }
  }

  const firstTx = ex ? txOf(ex.first) : UNKNOWN;
  const lastTx = ex ? txOf(ex.last) : UNKNOWN;
  const counted = (field) => (ex?.counters && ex.counters !== UNKNOWN ? Number(ex.counters[field] ?? 0) : ex?.counters === null ? 0 : UNKNOWN);
  const eth = Number(formatEther(raw.balance));
  const activity = {
    firstTx,
    lastTx,
    transactions: counted("transactions_count"),
    tokenTransfers: counted("token_transfers_count"),
    // A wallet's nonce is how many transactions it sent. A contract's counts the contracts it created, so it's left out.
    sent: kind === "contract" ? null : raw.nonce,
    balance: { eth, wei: raw.balance.toString(), usd: ethPrice ? Math.round(eth * ethPrice * 100) / 100 : null },
  };

  const body = {
    address,
    chain: chain.key,
    block: raw.block,
    as_of: new Date(raw.blockTime * 1000).toISOString(),
    kind,
    delegate: delegateInfo,
    contract,
    proxy,
    safe,
    token,
    activity,
    labels,
    flags,
    upoch,
    explorer: `${chain.explorer}/address/${address}`,
  };
  if (!ex) body.note = "The explorer isn't set up here, so verification, creation, holders and transaction history are unknown.";
  else if ([about, ex.counters, ex.first, ex.last].includes(UNKNOWN)) body.note = "The explorer didn't answer in time, so some fields are unknown.";
  body.summary = sentence(body);
  return body;
}

const when = (iso) => (iso && iso !== UNKNOWN ? iso.slice(0, 10) : null);

/** One paragraph in plain English. */
export function sentence(b) {
  const parts = [];
  if (b.kind === "wallet") parts.push("A wallet (no code).");
  else if (b.kind === "smart_wallet") {
    const d = b.delegate;
    const who = d.name && d.name !== UNKNOWN ? d.name : shortA(d.address);
    const v = d.verified === true ? ", a verified contract" : d.verified === false ? ", a contract whose source isn't verified" : "";
    parts.push(`A smart wallet (EIP-7702) that runs the code of ${who}${v}.`);
  } else {
    const c = b.contract;
    const v = c.verified === true ? "A verified contract" : c.verified === false ? "An unverified contract" : "A contract";
    const n = c.name && c.name !== UNKNOWN ? `, ${c.name},` : "";
    const made = when(c.created) ? ` created ${when(c.created)}` : "";
    const by = c.creator && c.creator !== UNKNOWN ? ` by ${shortA(c.creator)}` : "";
    parts.push(`${v}${n}${made}${by}.`.replace(",.", "."));
    if (b.proxy) {
      const i = b.proxy.implementation;
      const iname = i?.name && i.name !== UNKNOWN ? i.name : i ? shortA(i.address) : "an unknown contract";
      const iv = i?.verified === true ? " (verified)" : i?.verified === false ? " (not verified)" : "";
      const up = b.proxy.upgradeable ? "an upgradeable proxy" : "a proxy";
      parts.push(b.proxy.type === "safe" ? "" : `It is ${up} (${b.proxy.type}) whose code is ${iname}${iv}.`);
    }
    if (b.safe) {
      const mods = b.safe.modules?.length ? `${b.safe.modules.length} module${b.safe.modules.length > 1 ? "s" : ""}` : "no modules";
      parts.push(`It is a Safe${b.safe.version ? ` ${b.safe.version}` : ""}: ${b.safe.threshold} of ${b.safe.owners.length} owners must sign, ${mods}${b.safe.official ? "" : ", not an official Safe release"}.`);
    }
    if (b.token) {
      const n = b.token.holders;
      const h = typeof n === "number" ? `, ${n.toLocaleString("en-US")} holder${n === 1 ? "" : "s"}` : "";
      parts.push(`It is the ${b.token.standard} token ${b.token.symbol ?? "(no symbol)"}${b.token.name ? ` (${b.token.name})` : ""}${h}.`);
    }
  }
  if (b.labels.length) parts.push(`Known as: ${b.labels.map((l) => l.name).join("; ")}.`);
  // Upoch's own words for its checks, with its name on them: "Upoch Verified" is not a verdict of ours.
  if (b.upoch && b.upoch !== UNKNOWN && b.upoch.agents.length === 1 && b.upoch.more === 0) {
    const a = b.upoch.agents[0];
    // Verified needs a checkpoint in the last 7 days, so it is said with the time it was read.
    const at = a.as_of && a.as_of !== UNKNOWN ? ` (as of ${a.as_of.slice(0, 16).replace("T", " ")} UTC)` : "";
    const v = a.verified === true ? `is Upoch Verified${at}` : a.verified === false ? `is not Upoch Verified${at}` : null;
    const sc = a.score && a.score !== UNKNOWN ? `has an Upoch Score of ${a.score.total} out of ${a.score.max}` : null;
    if (v || sc) parts.push(`Agent #${a.id} ${[v, sc].filter(Boolean).join(" and ")}.`);
  }
  const a = b.activity;
  const first = a.firstTx && a.firstTx !== UNKNOWN ? when(a.firstTx.time) : null;
  if (a.firstTx === null) parts.push("No transactions yet.");
  // The explorer's count can lag a transaction it already lists, so a count of 0 with a first transaction says only that.
  else if (typeof a.transactions === "number" && a.transactions > 0) {
    parts.push(`${a.transactions.toLocaleString("en-US")} transaction${a.transactions === 1 ? "" : "s"}${first ? `, the first on ${first}` : ""}.`);
  } else if (first) parts.push(`First transaction on ${first}.`);
  parts.push(`Holds ${a.balance.eth.toLocaleString("en-US", { maximumSignificantDigits: 4 })} ETH.`);
  const high = b.flags.filter((f) => f.severity === "high");
  if (high.length) parts.push(high.map((f) => f.text).join(" "));
  return parts.filter(Boolean).join(" ");
}

const profiles = new Map(); // chain:address -> { at, body }

/** The profile of an address on a chain, kept 5 minutes. Throws when the chain can't be read. */
export async function profileOf(address, chain = CHAINS.robinhood) {
  const key = `${chain.key}:${address}`;
  const hit = profiles.get(key);
  if (hit && Date.now() - hit.at < PROFILE_MS) return hit.body;

  const raw = await readChain(address, chain);
  const isToken = raw.tokenReads && raw.tokenReads.totalSupply !== null;
  const [ex, stocks, ethPrice, launch, upoch] = await Promise.all([
    within(EXPLORER_MS, readExplorer(address, chain, raw).catch(() => UNKNOWN)),
    chain.key === "robinhood" ? stockTokens() : null,
    ethUsd().catch(() => null),
    chain.key === "robinhood" && isToken ? within(EXPLORER_MS, findLaunch(address, BigInt(raw.block)).catch(() => null)).then((l) => (l === UNKNOWN ? null : l)) : null,
    // Upoch runs on Robinhood Chain only. It has the explorer's time: past it, the block is "unknown".
    chain.key === "robinhood" ? within(EXPLORER_MS, upochFor(address).catch(() => UNKNOWN)) : null,
  ]);
  const explorer = ex === UNKNOWN ? { about: UNKNOWN, counters: UNKNOWN, first: UNKNOWN, last: UNKNOWN, creation: UNKNOWN, delegate: UNKNOWN, implementation: UNKNOWN } : ex;
  const body = describe(raw, explorer, { stocks, ethPrice, launch, upoch });
  if (profiles.size > 5000) profiles.clear();
  profiles.set(key, { at: Date.now(), body });
  return body;
}

// ---------------------------------------------------------------- the short profile, for Tx Preview

/** The name we know an address by, from our own list or Robinhood's list of Stock Tokens. Null when it's on neither. */
export function knownName(chainKey, address, stocks = null) {
  const listed = KNOWN[chainKey]?.[address];
  if (listed) return listed[0];
  const stock = chainKey === "robinhood" ? stocks?.byAddress?.get(address) : null;
  return stock ? `Robinhood Stock Token ${stock.symbol}` : null;
}

const FACTS_MS = 5 * 60_000;
const SETTLED_MS = 24 * 3_600_000; // a verified contract with a known creation doesn't change, so it's kept a day
const facts = new Map(); // chain:address -> { until, value }

/** What the explorer says of a contract in a short profile: its name, whether it's verified, when it was made. Null
 * without a key; "unknown" fields when it doesn't answer. */
async function explorerFacts(address, chain) {
  if (!hasBlockscout()) return null;
  const key = `${chain.key}:${address}`;
  const hit = facts.get(key);
  if (hit && Date.now() < hit.until) return hit.value;
  const about = await safely(blockscout(`/api/v2/addresses/${address}`, {}, chain));
  if (about === UNKNOWN) return { verified: UNKNOWN, name: UNKNOWN, created: UNKNOWN };
  const hash = about?.creation_transaction_hash ?? about?.creation_tx_hash ?? null;
  const tx = hash ? await safely(blockscout(`/api/v2/transactions/${hash}`, {}, chain)) : null;
  const created = tx && tx !== UNKNOWN && tx.timestamp ? new Date(tx.timestamp).toISOString() : UNKNOWN;
  const value = { verified: about ? about.is_verified === true : false, name: about?.name ? String(about.name).slice(0, 80) : null, created };
  if (facts.size > 20_000) facts.clear();
  facts.set(key, { until: Date.now() + (value.verified && created !== UNKNOWN ? SETTLED_MS : FACTS_MS), value });
  return value;
}

export const unknownProfile = (address) => ({ address, kind: UNKNOWN, delegate: null, verified: UNKNOWN, name: UNKNOWN, created: UNKNOWN, createdRecently: UNKNOWN, proxy: UNKNOWN });

/**
 * What an address is, in a few reads: its kind, and for a contract whether it's a proxy and whether it had code a day
 * ago (`dayAgo`, a block), both from the chain, then its verified name and creation from the explorer within `ms`. What
 * can't be read is "unknown". Never throws.
 */
export async function shortProfile(address, chain, { dayAgo = null, ms = EXPLORER_MS } = {}) {
  const c = codeClient(chain);
  const code = await c.getCode({ address }).then((x) => (x ?? "0x").toLowerCase(), () => null);
  if (code === null) return unknownProfile(address);
  const { kind, delegate } = kindOfCode(code);
  if (kind !== "contract") return { address, kind, delegate, verified: null, name: null, created: null, createdRecently: null, proxy: null };

  const slot = (s) => c.getStorageAt({ address, slot: s }).then((w) => nonZero(w), () => null);
  const started = Date.now();
  const explorer = within(ms, explorerFacts(address, chain).catch(() => UNKNOWN));
  // `dayAgo` can still be on its way (a promise).
  const before = Promise.resolve(dayAgo).then((block) => (block === null ? UNKNOWN : within(ms, c.getCode({ address, blockNumber: block }).then((x) => kindOfCode(x).kind !== "contract", () => UNKNOWN))));
  const [implementation, beacon, proxiable, zeppelinos, first, newSince] = await Promise.all([slot(SLOTS.implementation), slot(SLOTS.beacon), slot(SLOTS.proxiable), slot(SLOTS.zeppelinos), slot(SLOTS.first), before]);
  const raw = { code, slots: { implementation, beacon, proxiable, zeppelinos, first } };
  if (beacon) raw.beaconImplementation = await c.readContract({ address: beacon, abi: probeAbi, functionName: "implementation" }).then((a) => a.toLowerCase(), () => null);
  if (SAFE_PROXY_CODE.has(keccak256(code)) && SAFE_SINGLETONS[first ?? ""]) raw.safe = true;
  const impl = implementationOf(raw, null);
  const ex = await explorer;
  // What the proxy runs is what matters, so that contract is looked up too, in the time that's left.
  const left = Math.max(0, ms - (Date.now() - started));
  const inner = impl?.address && ex !== UNKNOWN && ex ? await within(left, explorerFacts(impl.address, chain).catch(() => UNKNOWN)) : null;
  const known = ex && ex !== UNKNOWN ? ex : { verified: UNKNOWN, name: UNKNOWN, created: UNKNOWN };
  return {
    address,
    kind,
    verified: known.verified,
    name: known.name,
    created: known.created,
    createdRecently: newSince,
    proxy: impl
      ? { type: impl.type, upgradeable: impl.upgradeable, implementation: impl.address, implementationVerified: inner && inner !== UNKNOWN ? inner.verified : UNKNOWN, implementationName: inner && inner !== UNKNOWN ? inner.name : UNKNOWN }
      : null,
  };
}

import { createPublicClient, defineChain, erc20Abi, formatUnits, http, parseAbi, type Hex } from "viem";
import { TOKEN } from "@/lib/constants";
import type { KeysAnswer } from "@/lib/mcp/agent-keys-answer";

// What the agent keys page and the /connect pages share: the allowance contract as a browser sees it. A wallet's open
// keys and the payees come from this site's own server (/api/agent-keys), which keeps them and only reads the newest
// blocks. If it can't answer, the browser searches the chain itself: the same result, but it takes the public node
// many seconds. Transactions go through the user's wallet, never through the server.

export type Eip1193 = {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>;
  on?(event: string, listener: (...args: unknown[]) => void): void;
  removeListener?(event: string, listener: (...args: unknown[]) => void): void;
};

const robinhood = defineChain({
  id: TOKEN.chainId,
  name: TOKEN.chainName,
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [TOKEN.rpcUrl] } },
});
export const reader = createPublicClient({ chain: robinhood, transport: http(TOKEN.rpcUrl) });

export const ABI = parseAbi([
  "function open(bytes32 keyHash, address token, uint128 totalCap, uint128 perCallCap, uint128 dailyCap, uint64 expiry, uint64 asOf) returns (bytes32)",
  "function close(bytes32 id)",
  "function acceptPayees(bytes32 id, uint64 asOf)",
  "function allowanceOf(bytes32 id) view returns ((address owner, uint64 expiry, bool closed, address token, uint64 day, uint128 totalCap, uint128 spent, uint128 perCallCap, uint128 dailyCap, uint128 daySpent, uint64 payeesAsOf))",
  "function maxTotalCap(address token) view returns (uint128)",
  "event Opened(bytes32 indexed id, address indexed owner, bytes32 keyHash, address token, uint128 totalCap, uint128 perCallCap, uint128 dailyCap, uint64 expiry)",
  "event PayeeSet(address indexed recipient, uint64 payableFrom)",
]);
/** The first version's own: open takes no moment, and an allowance is one field shorter, with no payeesAsOf. */
export const FIRST_ABI = parseAbi([
  "function open(bytes32 keyHash, address token, uint128 totalCap, uint128 perCallCap, uint128 dailyCap, uint64 expiry) returns (bytes32)",
  "function allowanceOf(bytes32 id) view returns ((address owner, uint64 expiry, bool closed, address token, uint64 day, uint128 totalCap, uint128 spent, uint128 perCallCap, uint128 dailyCap, uint128 daySpent))",
]);

export const TOKENS = {
  usdg: { symbol: "USDG", address: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168" as Hex, decimals: 6 },
  autonomo: { symbol: TOKEN.symbol, address: TOKEN.address as Hex, decimals: TOKEN.decimals },
} as const;
export type TokenKey = keyof typeof TOKENS;

/** A size to pick, in the token's whole units. None has a daily limit: the user types one when they want it. */
export type Pick = { name: string; about: string; total: string; perCall: string; days: string };

/** The sizes in USDG. The middle one is what the dialog starts with. */
export const USDG_PICKS: Pick[] = [
  { name: "Try it", about: "A first test", total: "5", perCall: "0.5", days: "7" },
  { name: "Small", about: "Light use", total: "25", perCall: "0.5", days: "30" },
  { name: "Busy agent", about: "Steady use", total: "100", perCall: "1", days: "30" },
];
export type Open = {
  id: Hex;
  /** The hash of the key's secret; its last four characters name the key in the list. */
  keyHash: Hex;
  token: Hex;
  left: bigint;
  ends: Date;
  totalCap: bigint;
  perCallCap: bigint;
  dailyCap: bigint;
  /** The UTC day (unix time / 1 day) that daySpent counts. */
  day: bigint;
  daySpent: bigint;
  /** AgentKeys: the moment (unix time) whose payees the key pays. Null on the first version, which pays any payable payee. */
  payeesAsOf: bigint | null;
};

/** Whether a key has a daily limit. The contract always holds a cap per day; one as high as the total limits nothing. */
export const dailyLimited = (o: { dailyCap: bigint; totalCap: bigint }) => o.dailyCap < o.totalCap;

/** A payee listed on the contract, and when it can first be paid (unix time). */
export type Payee = { address: Hex; from: bigint };
/**
 * The contract's listed payees as of one block, with the moment a new key, or an include, is signed for: that block's
 * time less MOMENT_MARGIN. The payees payable by that moment are the ones the page names as paid.
 */
export type Payees = { list: Payee[]; now: bigint };
/**
 * How far before the block it read the page sets the moment it signs for, in seconds. The contract refuses a moment
 * later than the block a transaction runs in, and a wallet first tries a transaction on its own node, which can be a
 * few seconds behind the one this page reads from.
 */
const MOMENT_MARGIN = 5n;

/** The public RPC answers at most this many blocks of events at once (10M); the chain makes about 8.7 blocks a second. */
const EVENT_RANGE = 9_000_000n;

/**
 * Events from `fromBlock` to `latest`, read in pieces the RPC accepts, four at a time. Without `latest`, up to the
 * chain's newest block, asked for each time: the block number viem keeps for some seconds can be older than a change
 * made a moment ago outside the page.
 */
async function inPieces<T>(fromBlock: bigint, read: (from: bigint, to: bigint) => Promise<T[]>, upTo?: bigint): Promise<T[]> {
  const latest = upTo ?? (await reader.getBlockNumber({ cacheTime: 0 }));
  const ranges: [bigint, bigint][] = [];
  for (let from = fromBlock; from <= latest; from += EVENT_RANGE) ranges.push([from, from + EVENT_RANGE - 1n < latest ? from + EVENT_RANGE - 1n : latest]);
  const out: T[] = [];
  for (let i = 0; i < ranges.length; i += 4) out.push(...(await Promise.all(ranges.slice(i, i + 4).map(([from, to]) => read(from, to)))).flat());
  return out;
}

/** The wallet's allowances that are still open, from its Opened events. */
async function scanKeys(contract: Hex, owner: Hex, fromBlock: bigint, payeeRule: boolean): Promise<Open[]> {
  const logs = await inPieces(fromBlock, (from, to) => reader.getContractEvents({ address: contract, abi: ABI, eventName: "Opened", args: { owner }, fromBlock: from, toBlock: to }));
  const now = Date.now() / 1000;
  const rows = await Promise.all(
    logs.map(async (l) => {
      const id = l.args.id as Hex;
      const keyHash = l.args.keyHash as Hex;
      if (!payeeRule) return { id, keyHash, a: await reader.readContract({ address: contract, abi: FIRST_ABI, functionName: "allowanceOf", args: [id] }), payeesAsOf: null };
      const a = await reader.readContract({ address: contract, abi: ABI, functionName: "allowanceOf", args: [id] });
      return { id, keyHash, a, payeesAsOf: a.payeesAsOf };
    }),
  );
  return rows
    .filter(({ a }) => !a.closed && Number(a.expiry) > now)
    .map(({ id, keyHash, a, payeesAsOf }) => ({
      id,
      keyHash,
      token: a.token,
      left: a.totalCap - a.spent,
      ends: new Date(Number(a.expiry) * 1000),
      totalCap: a.totalCap,
      perCallCap: a.perCallCap,
      dailyCap: a.dailyCap,
      day: a.day,
      daySpent: a.daySpent,
      payeesAsOf,
    }));
}

/**
 * The payees listed on the contract as of the chain's latest block, from its PayeeSet events up to that block in the
 * order they happened: a payee's latest event counts, and one that is payable from 0 took it off the list. With the
 * moment the page signs for (that block's time less MOMENT_MARGIN), which the contract compares a payee's start with.
 */
async function scanPayees(contract: Hex, fromBlock: bigint): Promise<Payees> {
  const block = await reader.getBlock({ blockTag: "latest" });
  const logs = await inPieces(fromBlock, (from, to) => reader.getContractEvents({ address: contract, abi: ABI, eventName: "PayeeSet", fromBlock: from, toBlock: to }), block.number);
  const listed = new Map<string, Payee>();
  for (const l of logs.sort((a, b) => (a.blockNumber === b.blockNumber ? a.logIndex - b.logIndex : a.blockNumber < b.blockNumber ? -1 : 1))) {
    const address = l.args.recipient as Hex;
    const from = BigInt(l.args.payableFrom ?? 0);
    if (from === 0n) listed.delete(address.toLowerCase());
    else listed.set(address.toLowerCase(), { address, from });
  }
  return { list: [...listed.values()].sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0)), now: block.timestamp - MOMENT_MARGIN };
}

/** The block of the last transaction this page saw land: what is read after it must include it. */
let landed = 0n;

/** The server's answer about this contract, or null when it has none (then the chain is searched from here). */
async function ask(contract: Hex, owner: Hex | null): Promise<KeysAnswer | null> {
  try {
    const query = new URLSearchParams({ ...(owner && { owner }), ...(landed > 0n && { after: String(landed) }) });
    const res = await fetch(`/api/agent-keys?${query}`, { cache: "no-store", signal: AbortSignal.timeout(12_000) });
    if (!res.ok) return null;
    const answer = (await res.json()) as KeysAnswer;
    // Another contract: this page was opened before a switch. An older block: a key just made would be missing.
    return answer.contract.toLowerCase() === contract.toLowerCase() && BigInt(answer.block) >= landed ? answer : null;
  } catch {
    return null;
  }
}

const payeesOf = (a: KeysAnswer): Payees => ({
  list: a.payees.map((p) => ({ address: p.address, from: BigInt(p.from) })).sort((x, y) => (x.from < y.from ? -1 : x.from > y.from ? 1 : 0)),
  now: BigInt(a.time) - MOMENT_MARGIN,
});

const openOf = (a: KeysAnswer): Open[] | null =>
  a.keys &&
  a.keys.map((k) => ({
    id: k.id,
    keyHash: k.keyHash,
    token: k.token,
    left: BigInt(k.totalCap) - BigInt(k.spent),
    ends: new Date(Number(k.expiry) * 1000),
    totalCap: BigInt(k.totalCap),
    perCallCap: BigInt(k.perCallCap),
    dailyCap: BigInt(k.dailyCap),
    day: BigInt(k.day),
    daySpent: BigInt(k.daySpent),
    payeesAsOf: k.payeesAsOf === null ? null : BigInt(k.payeesAsOf),
  }));

/** The wallet's open keys and the listed payees, in one request. The payees are null when they couldn't be read. */
export async function keysAndPayees(contract: Hex, owner: Hex, fromBlock: bigint, payeeRule: boolean): Promise<{ list: Open[]; payees: Payees | null }> {
  const answer = await ask(contract, owner);
  const list = answer && openOf(answer);
  if (answer && list) return { list, payees: payeeRule ? payeesOf(answer) : null };
  const [scanned, payees] = await Promise.all([scanKeys(contract, owner, fromBlock, payeeRule), payeeRule ? scanPayees(contract, fromBlock).catch(() => null) : null]);
  return { list: scanned, payees };
}

/** The wallet's keys that are still open. */
export async function openAllowances(contract: Hex, owner: Hex, fromBlock: bigint, payeeRule: boolean): Promise<Open[]> {
  const answer = await ask(contract, owner);
  return (answer && openOf(answer)) ?? scanKeys(contract, owner, fromBlock, payeeRule);
}

/** The listed payees, and the moment a key made now is signed for. */
export async function listedPayees(contract: Hex, fromBlock: bigint): Promise<Payees> {
  const answer = await ask(contract, null);
  return answer ? payeesOf(answer) : scanPayees(contract, fromBlock);
}

/**
 * What this wallet holds of the key's token, checked before anything is signed. Throws when a key would be no use (none
 * of the token) or can't be made (no ETH for the two transactions). A wallet with code can have its gas paid by
 * someone else, so its ETH isn't judged. Only a zero the chain gave stops anything: a read that failed (null) doesn't.
 */
export async function fundsOf(account: Hex, t: (typeof TOKENS)[TokenKey]): Promise<bigint | null> {
  const [held, eth, code] = await Promise.all([
    reader.readContract({ address: t.address, abi: erc20Abi, functionName: "balanceOf", args: [account] }).catch(() => null),
    reader.getBalance({ address: account }).catch(() => null),
    reader.getCode({ address: account }).then((c) => c ?? "0x", () => null),
  ]);
  if (held === 0n) throw new Error(`This wallet (${short(account)}) has no ${t.symbol} on ${TOKEN.chainName}. A key pays from it, so add some first. Nothing was signed.`);
  if (eth === 0n && code === "0x") throw new Error(`This wallet (${short(account)}) has no ETH on ${TOKEN.chainName} for the network fee of the two transactions. Add a little first. Nothing was signed.`);
  return held;
}

export async function send(provider: Eip1193, from: Hex, to: Hex, data: Hex, onSent?: () => void) {
  const hash = (await provider.request({ method: "eth_sendTransaction", params: [{ from, to, data, value: "0x0" }] })) as Hex;
  // Confirmed in the wallet, not yet on the chain.
  onSent?.();
  const receipt = await reader.waitForTransactionReceipt({ hash, timeout: 120_000 });
  if (receipt.blockNumber > landed) landed = receipt.blockNumber;
  if (receipt.status !== "success") throw new Error("The transaction failed on-chain.");
  return hash;
}

/** A whole-token figure with thousands separators and at most `places` decimals. */
export function show(v: bigint, decimals: number, places = 4) {
  const [whole, frac = ""] = formatUnits(v, decimals).split(".");
  const f = frac.slice(0, places).replace(/0+$/, "");
  return BigInt(whole).toLocaleString("en-US") + (f ? `.${f}` : "");
}

export function utcDate(d: Date) {
  return d.toLocaleDateString("en-US", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

export const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

/** How the list names a key: the end of its hash, which is on chain, so it's the same wherever it's read. */
export const keyName = (keyHash: string) => `…${keyHash.slice(-4)}`;

export function walletError(e: unknown) {
  // 5000: the same refusal, from a wallet connected through WalletConnect. Its errors aren't always an Error.
  const { code, message } = (e ?? {}) as { code?: number; message?: unknown };
  // The site isn't connected to that address in the wallet. The wallets' own text doesn't say what to do about it.
  if (code === 4100 || (typeof message === "string" && /has not been authorized by the user/i.test(message))) {
    return "Your wallet hasn't let this page use that address. Disconnect this site in your wallet, then try again and choose the address.";
  }
  return code === 4001 || code === 5000 ? "Rejected in your wallet." : typeof message === "string" && message ? message : "That didn't work.";
}


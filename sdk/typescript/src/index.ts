// Autonomo SDK: one call that finds the right paid API on Autonomo, pays for it on Robinhood Chain or Base and returns
// the answer with a receipt.
//
//   const autonomo = new Autonomo({ privateKey });
//   const { data, receipt } = await autonomo.call("is this token safe", { input: "0x…" });
//
// How a call is paid, in order:
//   private: true    Only through Gloam, from a private balance, so the payment doesn't link to the wallet. Never
//                    falls back to a public payment, and never uses the holder quota (it names the wallet).
//   holder quota     A wallet that held 1,000,000 Autonomo-token on average over the previous UTC day, or an agent
//                    wallet a holder linked at autonomo.fun/quota, has calls to Autonomo's official APIs each day that
//                    the project pays for. The SDK signs one message a day for a day pass (no transaction) and sends
//                    the pass with each call. A call the quota covers costs the wallet nothing; one it can't cover is
//                    paid as below. On unless quota: false.
//   otherwise        USDG, then $AUTONOMO on Robinhood Chain, then USDC on Base (or just the one set in payWith), from
//                    the wallet, whichever it can afford. The same key is the same wallet on both chains. If it can't
//                    afford any and a Borro credit line is set, it borrows the USDG it's short and pays.
// Every route checks the per-call cap and the daily budget before anything is signed or sent. USDG and USDC are both
// dollars, so they share the dollar limits (limits.perCall.usdg and limits.daily.usdg). Calls the quota covers don't
// count against them.

import { accessSync, constants, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  erc20Abi,
  formatEther,
  formatUnits,
  getAddress,
  http,
  maxUint256,
  parseUnits,
  toHex,
  type Hex,
} from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";

export const VERSION = "0.3.0";

const NETWORK = "eip155:4663";
const CHAIN_ID = 4663;
const EXPLORER = "https://robinhoodchain.blockscout.com";
const BASE_CHAIN_ID = 8453;
const BASE_RPC = "https://mainnet.base.org";
const PERMIT2 = "0x000000000022D473030F116dDEE9F6B43aC78BA3";
const PERMIT2_PROXY = "0x402085c248EeA27D92E8b30b2C58ed07f9E20001"; // x402's exact-scheme Permit2 proxy
const BORRO_MCP = "https://borro.markets/mcp";

export type TokenName = "usdg" | "autonomo" | "usdc";
/** The tokens with limits of their own. USDC on Base is held to the USDG (dollar) limits. */
type LimitName = "usdg" | "autonomo";
export type ChainName = "Robinhood Chain" | "Base";
type Token = { name: TokenName; symbol: string; address: Hex; decimals: number; network: string; chainId: number; chain: ChainName; explorer: string };
export const TOKENS: Record<TokenName, Token> = {
  usdg: { name: "usdg", symbol: "USDG", address: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168", decimals: 6, network: NETWORK, chainId: CHAIN_ID, chain: "Robinhood Chain", explorer: EXPLORER },
  autonomo: { name: "autonomo", symbol: "AUTONOMO", address: "0xe83c85e1ead16fcfe85401e2b337fb4fb5b5cc96", decimals: 18, network: NETWORK, chainId: CHAIN_ID, chain: "Robinhood Chain", explorer: EXPLORER },
  usdc: { name: "usdc", symbol: "USDC", address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", decimals: 6, network: "eip155:8453", chainId: BASE_CHAIN_ID, chain: "Base", explorer: "https://basescan.org" },
};
const limitOf = (t: TokenName): LimitName => (t === "autonomo" ? "autonomo" : "usdg");
export const DEFAULT_LIMITS = {
  perCall: { usdg: "0.5", autonomo: "5000" },
  daily: { usdg: "5", autonomo: "10000" },
};

// ---------- Public types ----------

export type Limits = {
  /** Most to pay for one call, in whole tokens, e.g. { usdg: "0.5" }. The usdg limit covers USDC on Base too. */
  perCall?: Partial<Record<LimitName, string>>;
  /** Most to spend per UTC day, in whole tokens. USDC on Base, Gloam and Borro payments count against the usdg limit. */
  daily?: Partial<Record<LimitName, string>>;
};

/**
 * Runs Gloam's `gloam_fetch_paid` tool (from `npx -y @gloamtrade/mcp`) with these arguments and returns its result:
 * Gloam cashes out exactly the quoted USDG from your private balance through its relay, retries the request with the
 * payment, and answers `{ status: "ok", hash, body, httpStatus, … }`. The SDK holds no Gloam keys.
 */
export type GloamFetchPaid = (args: { url: string; maxAmount: number; prefer: "gloam-cashout" }) => Promise<GloamResult>;
export type GloamResult = { status: string; hash?: string; body?: string; httpStatus?: number; message?: string; error?: string; code?: string; paymentHeader?: string };

/** Where today's spending is kept. The default is a JSON file in ~/.autonomo. */
export type SpendStore = {
  get(day: string): Promise<Partial<Record<TokenName, bigint>>> | Partial<Record<TokenName, bigint>>;
  add(day: string, token: TokenName, amount: bigint): Promise<void> | void;
  /** Throws when a payment couldn't be recorded here. Asked before anything is paid. */
  ready?(): Promise<void> | void;
};

/**
 * What the SDK remembers about a wallet's holder quota: today's day pass, or why there is none and when to ask again.
 * A pass lets calls use the holder's quota until `until`, so keep the store as private as the spending file.
 */
export type QuotaEntry = {
  /** The day pass, sent in X-Autonomo-Quota. */
  pass?: string;
  /** The wallet whose quota the pass uses: the wallet itself, or the holder that linked it. */
  holder?: string;
  /** The day's calls. */
  calls?: number;
  /** Why there is no pass, as the server said: no_quota, not_linked, choose_holder, team_wallet, off, unavailable. */
  none?: string;
  /** Until when this holds, in milliseconds since 1970: the pass's expiry, or when to ask for one again. */
  until: number;
};
export type QuotaStore = {
  get(key: string): Promise<QuotaEntry | null | undefined> | QuotaEntry | null | undefined;
  set(key: string, entry: QuotaEntry | null): Promise<void> | void;
};

/** A wallet's holder quota today, as Autonomo counts it. */
export type QuotaStatus = {
  wallet: string;
  /** The wallet whose quota it uses: this one, or the holder that linked it as an agent. */
  holder: string;
  /** The UTC day. */
  day: string;
  calls: number;
  used: number;
  left: number;
  /** The wallet's average Autonomo-token holding on the day the calls are measured from. */
  averageTokens: number;
  measuredDay: string;
  /** When today's calls end: midnight UTC. */
  expires: string;
  /** The agent wallets this holder linked, and when; and the holders that linked this wallet. When linking is on. */
  agents?: Array<{ agent: string; linkedAt: string }>;
  linkedBy?: string[];
};

/** What the holder quota did for a call. On a receipt when a day pass went with the call. */
export type QuotaUse = {
  /** True when the quota covered the call: the wallet paid nothing. */
  covered: boolean;
  /** The wallet whose quota it is: this wallet, or the holder that linked it as an agent. */
  holder: string;
  /** Calls left today out of the day's calls, e.g. "7/10", when the gateway said. */
  left: string | null;
  /**
   * Why it didn't cover the call: used (none left today), too-few-left (this API counts for more calls than are left),
   * daily-limit (the day's limit for everyone is reached), not-covered (not an official API, or too dear), or
   * not-accepted (the pass wasn't valid; a new one is asked for next time).
   */
  reason?: string;
};

export type AutonomoOptions = {
  /** The agent wallet's private key. Use a wallet just for the agent, holding only what it may spend. */
  privateKey?: Hex | string;
  /** Which token to pay with. "auto" (default) tries USDG, then $AUTONOMO, then USDC on Base. */
  payWith?: TokenName | "auto";
  limits?: Limits;
  /** Pay privately through Gloam when a call asks for `private: true`. */
  gloam?: { fetchPaid: GloamFetchPaid };
  /** Borrow from a Borro credit line when the wallet is short of USDG. `account` is the line's address. */
  borro?: { account: Hex | string; mcpUrl?: string };
  spendStore?: SpendStore;
  /**
   * The ref code of whoever brought this call: 3 to 20 letters or digits, registered at autonomo.fun/dashboard. Sent
   * with a paid call as X-Autonomo-Ref, never with a private one. See autonomo.fun/rewards.
   */
  ref?: string;
  /**
   * Use the holder quota when the wallet has one: calls to Autonomo's official APIs that the project pays for, for a
   * wallet that held 1,000,000 Autonomo-token on average over the previous UTC day, or an agent wallet a holder linked.
   * Default true. Calls it can't cover are paid as usual.
   */
  quota?: boolean;
  /**
   * For an agent wallet that several holders linked: whose quota to use. Not needed for a wallet with its own quota or
   * one that a single holder linked.
   */
  quotaHolder?: Hex | string;
  /** Where the day's pass is kept. The default is a JSON file in ~/.autonomo. */
  quotaStore?: QuotaStore;
  baseUrl?: string;
  /** Robinhood Chain RPC. */
  rpcUrl?: string;
  /** Base RPC, for USDC balances. Defaults to https://mainnet.base.org. */
  baseRpcUrl?: string;
  fetch?: typeof fetch;
};

export type Api = {
  slug: string;
  name: string;
  description: string;
  path: string;
  price: { usdg?: number; autonomo?: number; usdcBase?: number };
  verified: boolean;
  /** One of Autonomo's official APIs: the holder price and the holder quota apply to it. */
  official: boolean;
  successRate: number | null;
  paidCalls30d: number;
};

export type CallOptions = {
  /** The value the API needs: a token or wallet address, a transaction hash or a link. Fills the API's path. */
  input?: string;
  /** Call this API, skipping the search. */
  slug?: string;
  /** The exact path to call on that API, e.g. "/risk/0x…". */
  path?: string;
  /** Pay only through Gloam, so the payment doesn't link to this wallet. */
  private?: boolean;
  /** Override payWith for this call. */
  payWith?: TokenName | "auto";
  /**
   * The wallet to show prices for, when quoting without a key. With a key it is that wallet. A wallet that held $20 of
   * Autonomo-token on average the day before is shown, and pays, the holder price on Autonomo's official APIs: half.
   */
  payer?: string;
};

/** How a call was paid. "quota": the holder quota covered it, so the wallet paid nothing (amount "0"). */
export type Route = "usdg" | "autonomo" | "usdc" | "gloam" | "borro" | "quota";

export type Receipt = {
  api: { slug: string; name: string };
  url: string;
  route: Route;
  amount: string;
  token: string;
  /** The chain the payment was made on. */
  chain: ChainName;
  payer: string;
  payTo: string;
  tx: string | null;
  explorer: string | null;
  borrowTxs: string[];
  approveTx: string | null;
  at: string;
  spentToday: string;
  /** Paid at the holder price: half, because the wallet held $20 of Autonomo-token on average the day before. */
  holderPrice: boolean;
  /** Only there, and false, when the payment settled but couldn't be written to the spend record. */
  spendRecorded?: false;
  /** What the holder quota did, when a day pass went with the call. */
  quota?: QuotaUse;
  /**
   * Where to say whether the answer was right: open it with /good or /bad?why=… at the end, once, within 24 hours. Free
   * and optional. Missing when the call can't be rated (private calls and calls the holder quota covered).
   */
  rateUrl?: string;
};

export type CallResult<T = unknown> = { data: T; receipt: Receipt };

/** What the wallet holds, in whole tokens. A chain that couldn't be read is null. */
export type Balances = {
  address: string;
  robinhood: { usdg: string; autonomo: string; eth: string } | null;
  base: { usdc: string } | null;
};

export class AutonomoError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
    this.name = "AutonomoError";
  }
}
const fail = (code: string, message: string): never => {
  throw new AutonomoError(message, code);
};

// ---------- x402 shapes ----------

type Accept = {
  scheme: string;
  network: string;
  asset: string;
  amount: string;
  payTo: string;
  maxTimeoutSeconds?: number;
  extra?: Record<string, unknown>;
};
type PaymentRequired = { x402Version: number; accepts: Accept[]; resource?: unknown; extensions?: unknown; error?: string };

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");
const unb64 = <T>(h: string | null): T | null => {
  if (!h) return null;
  try {
    return JSON.parse(Buffer.from(h, "base64").toString("utf8")) as T;
  } catch {
    return null;
  }
};
const randomHex = (bytes: number) => toHex(crypto.getRandomValues(new Uint8Array(bytes)));
const today = () => new Date().toISOString().slice(0, 10);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------- Finding the right API ----------

type Kind = "tx" | "address" | "url" | "text";
function kindOf(input: string | undefined): Kind | null {
  if (input === undefined) return null;
  if (/^0x[0-9a-fA-F]{64}$/.test(input)) return "tx";
  if (/^0x[0-9a-fA-F]{40}$/.test(input)) return "address";
  if (/^https?:\/\//i.test(input)) return "url";
  return "text";
}
const placeholders = (path: string) => [...path.matchAll(/<([^>]+)>/g)].map((m) => m[1].toLowerCase());
function fits(path: string, kind: Kind | null): boolean {
  const ph = placeholders(path);
  if (kind === null) return ph.length === 0;
  if (ph.length !== 1) return false;
  const p = ph[0];
  if (kind === "tx") return /transaction|hash/.test(p);
  if (kind === "address") return /address/.test(p);
  if (kind === "url") return /url|link/.test(p);
  return !/address|hash|url|link/.test(p);
}
function fill(path: string, input: string | undefined): string {
  if (input === undefined) return path;
  return path.replace(/<([^>]+)>/, (_, p: string) => (/url-encoded|url|link/i.test(p) ? encodeURIComponent(input) : input));
}

/** Ranks APIs for a query and input: word matches first, then a fitting path, then verified and the track record. */
export function rankApis(apis: Api[], query: string, input?: string): Api[] {
  const words = query.toLowerCase().split(/[^a-z0-9$]+/).filter((w) => w.length > 2);
  const kind = kindOf(input);
  const scored = apis
    .filter((a) => fits(a.path, kind))
    .map((a) => {
      const hay = `${a.slug} ${a.name} ${a.description}`.toLowerCase();
      const hits = words.filter((w) => hay.includes(w)).length;
      const trust = (a.verified ? 1 : 0) + (a.successRate ?? 0.5) + Math.min(a.paidCalls30d, 100) / 1000;
      return { a, hits, trust };
    })
    .filter((s) => s.hits > 0 || words.length === 0);
  return scored.sort((x, y) => y.hits - x.hits || y.trust - x.trust).map((s) => s.a);
}

// ---------- Spending ----------

export function fileStore(file = join(homedir(), ".autonomo", "spend.json")): SpendStore {
  const read = (): { date?: string; [k: string]: string | undefined } => {
    try {
      return JSON.parse(readFileSync(file, "utf8"));
    } catch {
      return {};
    }
  };
  return {
    get(day) {
      const s = read();
      if (s.date !== day) return {};
      return { usdg: BigInt(s.usdg ?? 0), autonomo: BigInt(s.autonomo ?? 0), usdc: BigInt(s.usdc ?? 0) };
    },
    add(day, token, amount) {
      const s = read();
      const cur = s.date === day ? s : { date: day };
      cur[token] = (BigInt(cur[token] ?? 0) + amount).toString();
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify(cur));
    },
    ready() {
      try {
        mkdirSync(dirname(file), { recursive: true });
        accessSync(existsSync(file) ? file : dirname(file), constants.W_OK);
      } catch {
        throw new Error(`the spend record at ${file} can't be written, so the daily limit couldn't hold`);
      }
    },
  };
}

/** Keeps spending in memory only, for tests or short-lived agents. */
export function memoryStore(): SpendStore {
  const days = new Map<string, Partial<Record<TokenName, bigint>>>();
  return {
    get: (day) => ({ ...(days.get(day) ?? {}) }),
    add: (day, token, amount) => {
      const d = days.get(day) ?? {};
      d[token] = (d[token] ?? 0n) + amount;
      days.set(day, d);
    },
  };
}

// ---------- Holder quota ----------

/** The message a wallet signs for its day pass, as Autonomo checks it. */
export const quotaMessage = (wallet: string, day: string) => `Autonomo quota · ${wallet.toLowerCase()} · ${day}`;

/** Keeps day passes in a JSON file, so separate runs (the CLI, short-lived agents) ask for one once a day. */
export function fileQuotaStore(file = join(homedir(), ".autonomo", "quota.json")): QuotaStore {
  const read = (): Record<string, QuotaEntry> => {
    try {
      const all = JSON.parse(readFileSync(file, "utf8"));
      return all && typeof all === "object" ? all : {};
    } catch {
      return {};
    }
  };
  return {
    get: (key) => read()[key] ?? null,
    set(key, entry) {
      const now = Date.now();
      const all = Object.fromEntries(Object.entries(read()).filter(([k, e]) => k !== key && e?.until > now));
      if (entry) all[key] = entry;
      mkdirSync(dirname(file), { recursive: true });
      // The file holds passes, so only this user may read it.
      writeFileSync(file, JSON.stringify(all), { mode: 0o600 });
    },
  };
}

/** Keeps day passes in memory only, for tests or long-running agents. */
export function memoryQuotaStore(): QuotaStore {
  const entries = new Map<string, QuotaEntry>();
  return {
    get: (key) => entries.get(key) ?? null,
    set: (key, entry) => void (entry ? entries.set(key, entry) : entries.delete(key)),
  };
}

const QUOTA_RETRY_SOON = 5 * 60_000; // the server couldn't answer
const QUOTA_RETRY_LATER = 60 * 60_000; // no quota for this wallet: a holder may link it later in the day
const nextUtcMidnight = (now = Date.now()) => (Math.floor(now / 86_400_000) + 1) * 86_400_000;

// ---------- The client ----------

export class Autonomo {
  private readonly base: string;
  private readonly rpc: string;
  private readonly baseRpc: string;
  private readonly fetch: typeof fetch;
  private readonly account: PrivateKeyAccount | null;
  private readonly payWith: TokenName | "auto";
  private readonly perCall: Record<LimitName, bigint>;
  private readonly daily: Record<LimitName, bigint>;
  private readonly store: SpendStore;
  private readonly ref: string | null;
  private readonly gloam?: { fetchPaid: GloamFetchPaid };
  private readonly borro?: { account: Hex; mcpUrl: string };
  private readonly useQuota: boolean;
  private readonly quotaHolder?: Hex;
  private readonly quotaStore: QuotaStore;
  /** Day passes being asked for, so calls made at the same time ask once. */
  private readonly quotaAsking = new Map<string, Promise<QuotaEntry | null>>();
  private readonly chain = defineChain({
    id: CHAIN_ID,
    name: "Robinhood Chain",
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: ["https://rpc.mainnet.chain.robinhood.com"] } },
  });
  private readonly baseChain = defineChain({
    id: BASE_CHAIN_ID,
    name: "Base",
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [BASE_RPC] } },
  });

  constructor(opts: AutonomoOptions = {}) {
    this.base = (opts.baseUrl ?? "https://autonomo.fun").replace(/\/+$/, "");
    this.rpc = opts.rpcUrl ?? "https://rpc.mainnet.chain.robinhood.com";
    this.baseRpc = opts.baseRpcUrl ?? BASE_RPC;
    this.fetch = opts.fetch ?? globalThis.fetch;
    const key = opts.privateKey?.trim();
    if (key !== undefined && !/^0x[0-9a-fA-F]{64}$/.test(key)) fail("bad_key", "privateKey should be 0x followed by 64 hex characters.");
    this.account = key ? privateKeyToAccount(key as Hex) : null;
    this.payWith = opts.payWith ?? "auto";
    const units = (t: LimitName, v: string | undefined, d: string) => parseUnits(v ?? d, TOKENS[t].decimals);
    this.perCall = {
      usdg: units("usdg", opts.limits?.perCall?.usdg, DEFAULT_LIMITS.perCall.usdg),
      autonomo: units("autonomo", opts.limits?.perCall?.autonomo, DEFAULT_LIMITS.perCall.autonomo),
    };
    this.daily = {
      usdg: units("usdg", opts.limits?.daily?.usdg, DEFAULT_LIMITS.daily.usdg),
      autonomo: units("autonomo", opts.limits?.daily?.autonomo, DEFAULT_LIMITS.daily.autonomo),
    };
    this.store = opts.spendStore ?? fileStore();
    this.ref = opts.ref?.trim().toUpperCase() || null;
    if (this.ref && !/^[A-Z0-9]{3,20}$/.test(this.ref)) fail("bad_ref", "ref should be a ref code: 3 to 20 letters or digits.");
    this.gloam = opts.gloam;
    if (opts.borro) this.borro = { account: getAddress(opts.borro.account), mcpUrl: opts.borro.mcpUrl ?? BORRO_MCP };
    this.useQuota = opts.quota !== false;
    const holder = opts.quotaHolder?.trim();
    if (holder !== undefined && holder !== "" && !/^0x[0-9a-fA-F]{40}$/.test(holder)) fail("bad_holder", "quotaHolder should be a wallet address: 0x and 40 hex characters.");
    if (holder) this.quotaHolder = getAddress(holder);
    this.quotaStore = opts.quotaStore ?? fileQuotaStore();
  }

  /** The wallet that pays, or null when no key is set. */
  get address(): Hex | null {
    return this.account?.address ?? null;
  }

  /**
   * What the wallet holds on both chains: USDG, $AUTONOMO and ETH on Robinhood Chain, and USDC on Base. Free, and it
   * signs nothing. A chain that can't be read right now comes back as null instead of failing the whole answer.
   */
  async balances(): Promise<Balances> {
    const account = this.account ?? fail("no_wallet", "No wallet set. Pass privateKey (a wallet just for this agent).");
    const { pub, basePub } = this.clients();
    const held = (client: ReturnType<typeof createPublicClient>, token: Token) =>
      client.readContract({ address: token.address, abi: erc20Abi, functionName: "balanceOf", args: [account.address] });
    const [robinhood, base] = await Promise.all([
      Promise.all([held(pub, TOKENS.usdg), held(pub, TOKENS.autonomo), pub.getBalance({ address: account.address })])
        .then(([usdg, autonomo, eth]) => ({ usdg: formatUnits(usdg, 6), autonomo: formatUnits(autonomo, 18), eth: formatEther(eth) }))
        .catch(() => null),
      held(basePub, TOKENS.usdc)
        .then((usdc) => ({ usdc: formatUnits(usdc, 6) }))
        .catch(() => null),
    ]);
    return { address: account.address, robinhood, base };
  }

  /** Every Autonomo API, or the best matches for a query and input. Free. */
  async find(query = "", input?: string): Promise<Api[]> {
    const res = await this.get(`${this.base}/api/v1/gateways`);
    const body = (await res.json()) as { data: Array<Record<string, any>> };
    const apis: Api[] = body.data.map((g) => ({
      slug: g.slug,
      name: g.name,
      description: g.description ?? "",
      path: g.usage ?? "/",
      price: g.price ?? {},
      verified: Boolean(g.verified),
      // Autonomo lists the holder price only on its official APIs.
      official: g.holderPrice != null,
      successRate: g.trackRecord?.successRate ?? null,
      paidCalls30d: g.trackRecord?.paidCalls ?? 0,
    }));
    return query || input !== undefined ? rankApis(apis, query, input) : apis;
  }

  /** What a call would cost, without paying. */
  async quote(query: string, opts: CallOptions = {}) {
    const { api, url } = await this.resolve(query, opts);
    const required = await this.priceList(url, opts.payer);
    return {
      api,
      url,
      /** The prices are the holder price: half (see CallOptions.payer). */
      holderPrice: this.holder.get(required) === true,
      offers: required.accepts.map((a) => {
        const t = tokenByAsset(a.asset, a.network);
        const label = t ? (t.name === "usdc" ? "USDC on Base" : t.symbol) : a.asset;
        return { scheme: a.scheme, token: label, amount: formatUnits(BigInt(a.amount), t?.decimals ?? 18), private: a.scheme === "gloam-cashout" };
      }),
    };
  }

  /**
   * The wallet's holder quota today: its calls, how many are used, and whose quota it is. Free, and it signs nothing.
   * null when the holder quota is switched off. `wallet` defaults to this client's wallet.
   */
  async quota(wallet?: string): Promise<QuotaStatus | null> {
    const who = wallet ?? this.account?.address ?? fail("no_wallet", "No wallet set. Pass privateKey, or the wallet to look up.");
    if (!/^0x[0-9a-fA-F]{40}$/.test(who)) fail("bad_address", "The wallet should be 0x and 40 hex characters.");
    const url = new URL(`${this.base}/api/v1/quota/${who}`);
    if (this.quotaHolder) url.searchParams.set("holder", this.quotaHolder);
    const res = await this.fetch(url.toString(), { signal: AbortSignal.timeout(15_000) });
    if (res.status === 404) return (await res.body?.cancel(), null);
    const body = (await res.json().catch(() => null)) as { data?: Record<string, any>; error?: string; message?: string } | null;
    if (!res.ok || !body?.data) {
      fail(typeof body?.error === "string" ? body.error : "http_error", typeof body?.message === "string" ? body.message : `The quota answered ${res.status}.`);
    }
    const d = body!.data!;
    return {
      wallet: d.wallet,
      holder: d.holder,
      day: d.day,
      calls: d.calls,
      used: d.used,
      left: d.left,
      averageTokens: d.averageTokens,
      measuredDay: d.measuredDay,
      expires: d.expires,
      ...(Array.isArray(d.agents) ? { agents: d.agents } : {}),
      ...(Array.isArray(d.linkedBy) ? { linkedBy: d.linkedBy } : {}),
    };
  }

  /** Finds the right API, pays for one call (or uses the holder quota) and returns its answer with a receipt. */
  async call<T = unknown>(query: string, opts: CallOptions = {}): Promise<CallResult<T>> {
    if (!opts.private && !this.account) fail("no_wallet", "No wallet set. Pass privateKey (a wallet just for this agent).");
    const account = this.account as PrivateKeyAccount;
    const { api, url } = await this.resolve(query, opts);
    const day = today();

    // The holder quota first. The request that would ask for the price carries the day pass instead: a call the quota
    // covers comes back answered, and one it can't comes back with the price list, as without a pass.
    let quota: QuotaUse | undefined;
    let listed: PaymentRequired | undefined;
    if (!opts.private && this.useQuota) {
      // A quota problem never stops a call that a payment would make: without an answer here, it's paid as usual.
      const tried = await this.tryQuota(url, account).catch(() => null);
      if (tried && "served" in tried) return this.covered<T>(tried.served, tried.use, api, url, account, day);
      if (tried) ({ required: listed, use: quota } = tried);
    }
    const required = listed ?? (await this.priceList(url));
    const holderPrice = this.holder.get(required) === true;
    const spent = await this.store.get(day);

    // Once money has moved, a spend record that can't be written must not cost the caller the answer.
    const record = async (token: TokenName, amount: bigint) => {
      try {
        await this.store.add(day, token, amount);
        return true;
      } catch {
        return false;
      }
    };

    const pay = async (route: Route, token: Token, amount: bigint, send: () => Promise<{ res: Response; tx: string | null; extra?: Partial<Receipt> }>) => {
      try {
        await this.store.ready?.();
      } catch (e) {
        fail("spend_record", `Not paid: ${e instanceof Error ? e.message : String(e)}.`);
      }
      const { res, tx, extra } = await send();
      if (res.status !== 200) {
        const reason = unb64<PaymentRequired>(res.headers.get("payment-required"))?.error;
        let detail = "";
        try {
          const j = (await res.clone().json()) as { message?: string; error?: string };
          detail = j.message ?? j.error ?? "";
        } catch {
          // Not JSON.
        }
        fail("payment_refused", reason ? `Payment refused: ${reason}` : `The API answered ${res.status}${detail ? `: ${detail}` : ""}. You aren't charged unless it settled.`);
      }
      const recorded = await record(token.name, amount);
      const now = recorded ? await this.store.get(day) : { ...spent, [token.name]: (spent[token.name] ?? 0n) + amount };
      const limit = limitOf(token.name);
      const after = limit === "usdg" ? (now.usdg ?? 0n) + (now.usdc ?? 0n) : (now.autonomo ?? 0n);
      const unit = limit === "usdg" ? "USDG and USDC" : token.symbol;
      const text = await res.text();
      let data: unknown;
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }
      const receipt: Receipt = {
        api: { slug: api.slug, name: api.name },
        url,
        route,
        amount: formatUnits(amount, token.decimals),
        token: token.symbol,
        chain: token.chain,
        payer: route === "gloam" ? "private (Gloam)" : account.address,
        payTo: "",
        tx,
        explorer: tx ? `${token.explorer}/tx/${tx}` : null,
        borrowTxs: [],
        approveTx: null,
        at: new Date().toISOString(),
        spentToday: `${formatUnits(after, token.decimals)} of ${formatUnits(this.daily[limit], token.decimals)} ${unit}`,
        holderPrice: holderPrice && route !== "gloam",
        ...(recorded ? {} : { spendRecorded: false as const }),
        ...(quota ? { quota } : {}),
        ...extra,
        ...this.rateUrlOf(res),
      };
      return { data: data as T, receipt };
    };

    // USDG and USDC on Base are both dollars with 6 decimals, so they share one cap and one daily budget.
    const within = (token: Token, amount: bigint) => {
      const limit = limitOf(token.name);
      const unit = limit === "usdg" ? "dollar" : token.symbol;
      const price = `${formatUnits(amount, token.decimals)} ${token.symbol}`;
      if (amount > this.perCall[limit]) return `${price} is above the per-call cap of ${formatUnits(this.perCall[limit], token.decimals)} ${limit === "usdg" ? "USDG/USDC" : token.symbol}`;
      const sofar = limit === "usdg" ? (spent.usdg ?? 0n) + (spent.usdc ?? 0n) : (spent.autonomo ?? 0n);
      if (sofar + amount > this.daily[limit]) return `${price} would pass today's ${unit} budget (${formatUnits(sofar, token.decimals)} of ${formatUnits(this.daily[limit], token.decimals)} spent)`;
      return null;
    };

    // Private: Gloam only.
    if (opts.private) {
      const gloam = this.gloam ?? fail("no_gloam", "private: true needs Gloam set up (options.gloam.fetchPaid).");
      const offer = required.accepts.find((a) => a.scheme === "gloam-cashout") ?? fail("no_private_option", `${api.name} doesn't offer private payment.`);
      const amount = BigInt(offer.amount);
      const why = within(TOKENS.usdg, amount);
      if (why) fail("over_limit", `Not paid: ${why}.`);
      // Gloam asks for its own quote, whose tag can differ by under 0.001 USDG; never more than the per-call cap.
      const most = amount + 1000n < this.perCall.usdg ? amount + 1000n : this.perCall.usdg;
      return pay("gloam", TOKENS.usdg, amount, async () => {
        const r = await gloam.fetchPaid({ url, maxAmount: Number(formatUnits(most, 6)), prefer: "gloam-cashout" });
        if (r.status === "paid_not_served") {
          await record("usdg", amount);
          fail("paid_not_served", `Paid through Gloam, but the API didn't answer yet: ${r.message ?? ""} Retry gloam_fetch_paid with this paymentHeader, don't pay again: ${r.paymentHeader ?? "(none)"}`);
        }
        if (r.status !== "ok") fail("payment_refused", `Gloam didn't pay: ${r.message ?? r.error ?? r.code ?? r.status}`);
        const res = new Response(r.body ?? "", { status: r.httpStatus ?? 200 });
        return { res, tx: r.hash ?? null, extra: { payTo: getAddress(offer.payTo) } };
      });
    }

    // Public: the wallet's tokens, then Borro.
    const want = opts.payWith ?? this.payWith;
    const order: TokenName[] = want === "auto" ? ["usdg", "autonomo", "usdc"] : [want];
    const reasons: string[] = [];
    const quotaWhy = quota && quotaRefusalText(quota);
    if (quotaWhy) reasons.push(quotaWhy);
    const { pub, basePub } = this.clients();
    const clientFor = (t: Token) => (t.chainId === BASE_CHAIN_ID ? basePub : pub);
    let usdgShort: { offer: Accept; amount: bigint } | null = null;

    for (const name of order) {
      const token = TOKENS[name];
      const offer = required.accepts.find((a) => a.scheme === "exact" && a.network === token.network && sameAddr(a.asset, token.address));
      if (!offer) {
        reasons.push(`${api.name} doesn't take ${token.name === "usdc" ? "USDC on Base" : token.symbol}`);
        continue;
      }
      const amount = BigInt(offer.amount);
      const why = within(token, amount);
      if (why) {
        reasons.push(why);
        continue;
      }
      const balance = await clientFor(token).readContract({ address: token.address, abi: erc20Abi, functionName: "balanceOf", args: [account.address] });
      if (balance < amount) {
        reasons.push(`the wallet holds ${formatUnits(balance, token.decimals)} ${token.symbol}${token.name === "usdc" ? " on Base" : ""}, the call costs ${formatUnits(amount, token.decimals)}`);
        if (name === "usdg") usdgShort = { offer, amount };
        continue;
      }
      return pay(name, token, amount, () => this.payExact(url, required, offer, account, pub, token.chainId));
    }

    if (this.borro && usdgShort) {
      const { offer, amount } = usdgShort;
      const borrowTxs = await this.borrow(url, offer, account, pub);
      return pay("borro", TOKENS.usdg, amount, async () => {
        const r = await this.payExact(url, required, offer, account, pub, CHAIN_ID);
        return { ...r, extra: { ...r.extra, borrowTxs: borrowTxs.map((h) => `${EXPLORER}/tx/${h}`) } };
      });
    }
    return fail("cannot_pay", `Not paid: ${reasons.join("; ")}.`);
  }

  // ---------- Internals ----------

  /** Read-only clients for both chains. */
  private clients() {
    return {
      pub: createPublicClient({ chain: this.chain, transport: http(this.rpc) }),
      basePub: createPublicClient({ chain: this.baseChain, transport: http(this.baseRpc) }),
    };
  }

  private async get(url: string, timeout = 15_000) {
    const res = await this.fetch(url, { signal: AbortSignal.timeout(timeout) });
    if (res.status === 503) fail("updating", "Autonomo is being updated right now. Try again in a few minutes.");
    if (!res.ok) fail("http_error", `${new URL(url).pathname} answered ${res.status}.`);
    return res;
  }

  private gatewayUrl(slug: string, path: string) {
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(slug)) fail("bad_slug", "slug should look like token-risk.");
    const p = path.startsWith("/") ? path : `/${path}`;
    if (p.includes("..") || p.startsWith("//") || /[\s\\<>]/.test(p)) fail("bad_path", `The path ${p} isn't a plain, filled-in path.`);
    const url = new URL(`${this.base}/x/${slug}${p}`);
    if (url.origin !== new URL(this.base).origin || !(url.pathname === `/x/${slug}` || url.pathname.startsWith(`/x/${slug}/`))) {
      fail("bad_path", "That path leaves the API.");
    }
    return url.toString();
  }

  private async resolve(query: string, opts: CallOptions): Promise<{ api: Api; url: string }> {
    if (opts.slug) {
      const apis = await this.find();
      const api = apis.find((a) => a.slug === opts.slug) ?? fail("not_found", `No Autonomo API called ${opts.slug}.`);
      return { api, url: this.gatewayUrl(api.slug, opts.path ?? fill(api.path, opts.input)) };
    }
    const [api] = await this.find(query, opts.input);
    if (!api) {
      const kind = kindOf(opts.input);
      fail("not_found", `No Autonomo API matches "${query}"${kind && kind !== "text" ? ` for a ${kind}` : ""}. Use find() to see them all.`);
    }
    return { api, url: this.gatewayUrl(api.slug, opts.path ?? fill(api.path, opts.input)) };
  }

  // Which price lists came at the holder price, as the gateway said in X-Autonomo-Holder-Price.
  private readonly holder = new WeakMap<PaymentRequired, boolean>();

  /**
   * The 402 price list for a call. The paying wallet is named in X-Autonomo-Payer, so a wallet that has the holder
   * price is shown it. The gateway checks the wallet that signs the payment, so naming one proves nothing on its own.
   */
  private async priceList(url: string, payer?: string): Promise<PaymentRequired> {
    const who = payer ?? this.account?.address;
    const headers: Record<string, string> = who && /^0x[0-9a-fA-F]{40}$/.test(who) ? { "X-Autonomo-Payer": who } : {};
    const res = await this.fetch(url, { headers, signal: AbortSignal.timeout(20_000) });
    return this.readPriceList(res, url);
  }

  /** The 402 price list in an answer, or a clear error when the answer isn't one. */
  private async readPriceList(res: Response, url: string): Promise<PaymentRequired> {
    let required = unb64<PaymentRequired>(res.headers.get("payment-required"));
    if (!required && res.status === 402) {
      try {
        required = (await res.json()) as PaymentRequired;
      } catch {
        required = null;
      }
    } else {
      await res.body?.cancel();
    }
    if (res.status === 503) fail("updating", "This API is paused or being updated. Try again later.");
    if (res.status !== 402 || !Array.isArray(required?.accepts)) fail("no_price", `Expected a 402 price list from ${url}, got ${res.status}.`);
    this.holder.set(required!, res.headers.get("x-autonomo-holder-price") === "half");
    return required!;
  }

  // ---------- Holder quota ----------

  private quotaKey(account: PrivateKeyAccount) {
    return `${account.address.toLowerCase()}|${this.quotaHolder?.toLowerCase() ?? ""}`;
  }

  /**
   * Sends the call with today's day pass, when the wallet has one. null without a pass. Otherwise either the answer,
   * when the quota covered the call, or the price list that came back instead and why the quota didn't cover it.
   */
  private async tryQuota(
    url: string,
    account: PrivateKeyAccount,
  ): Promise<null | { served: Response; use: QuotaUse } | { required: PaymentRequired; use: QuotaUse }> {
    const key = this.quotaKey(account);
    const entry = await this.dayPass(account, key);
    if (!entry?.pass) return null;
    const res = await this.fetch(url, {
      headers: { "X-Autonomo-Payer": account.address, "X-Autonomo-Quota": entry.pass },
      signal: AbortSignal.timeout(60_000),
    });
    const left = res.headers.get("x-autonomo-quota-left");
    const holder = entry.holder ?? account.address;
    if (res.status !== 402) {
      // Autonomo sends the calls left only with a call it served from the quota.
      if (left !== null) return { served: res, use: { covered: true, holder, left } };
      // Neither served nor a price list (the API is paused, say): ask for the price the usual way, which says why.
      await res.body?.cancel();
      return null;
    }
    const reason = res.headers.get("x-autonomo-quota-reason");
    // A 402 with no reason: the pass itself wasn't accepted (a new day on Autonomo's clock, an agent since unlinked).
    // Forget it, so the next call asks for a new one.
    if (!reason) await this.keepPass(key, null);
    return { required: await this.readPriceList(res, url), use: { covered: false, holder, left, reason: reason ?? "not-accepted" } };
  }

  /** The answer and receipt of a call the holder quota covered: nothing paid, nothing counted against the limits. */
  private async covered<T>(res: Response, use: QuotaUse, api: Api, url: string, account: PrivateKeyAccount, day: string): Promise<CallResult<T>> {
    const text = await res.text();
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
    if (!res.ok) {
      const j = (data && typeof data === "object" ? data : {}) as { message?: unknown; error?: unknown };
      const detail = typeof j.message === "string" ? j.message : typeof j.error === "string" ? j.error : "";
      fail("api_error", `${api.name} answered ${res.status}${detail ? `: ${detail}` : ""}. The holder quota covered the call, so nothing was paid and it doesn't count.`);
    }
    const spent = await this.store.get(day);
    const dollars = (spent.usdg ?? 0n) + (spent.usdc ?? 0n);
    return {
      data: data as T,
      receipt: {
        api: { slug: api.slug, name: api.name },
        url,
        route: "quota",
        amount: "0",
        token: TOKENS.usdg.symbol,
        chain: "Robinhood Chain",
        payer: account.address,
        payTo: "",
        tx: null,
        explorer: null,
        borrowTxs: [],
        approveTx: null,
        at: new Date().toISOString(),
        spentToday: `${formatUnits(dollars, 6)} of ${formatUnits(this.daily.usdg, 6)} USDG and USDC`,
        holderPrice: false,
        quota: use,
      },
    };
  }

  /** Remembers a day pass. A store that can't be written only means asking again next time. */
  private async keepPass(key: string, entry: QuotaEntry | null): Promise<void> {
    try {
      await this.quotaStore.set(key, entry);
    } catch {
      // The pass in hand still works.
    }
  }

  /** Today's day pass: remembered, or asked for (once, however many calls want it). null when the wallet has none. */
  private async dayPass(account: PrivateKeyAccount, key: string): Promise<QuotaEntry | null> {
    const saved = await Promise.resolve(this.quotaStore.get(key)).catch(() => null);
    if (saved && Date.now() < saved.until) return saved.pass ? saved : null;
    let asking = this.quotaAsking.get(key);
    if (!asking) {
      asking = this.askPass(account)
        .then(async (entry) => {
          await this.keepPass(key, entry);
          return entry.pass ? entry : null;
        })
        .finally(() => this.quotaAsking.delete(key));
      this.quotaAsking.set(key, asking);
    }
    return asking;
  }

  /** Signs today's message (no transaction) and asks Autonomo for the day pass. Never throws: no pass, no quota. */
  private async askPass(account: PrivateKeyAccount): Promise<QuotaEntry> {
    const now = Date.now();
    const later = (none: string, ms: number): QuotaEntry => ({ none, until: Math.min(now + ms, nextUtcMidnight(now)) });
    const own = account.address.toLowerCase();
    let message = quotaMessage(own, today());
    for (let attempt = 0; attempt < 2; attempt++) {
      let res: Response;
      let body: { data?: Record<string, any>; error?: unknown; messageToSign?: unknown } | null;
      try {
        const signature = await account.signMessage({ message });
        res = await this.fetch(`${this.base}/api/v1/quota/${account.address}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ signature, ...(this.quotaHolder ? { holder: this.quotaHolder } : {}) }),
          signal: AbortSignal.timeout(15_000),
        });
        body = await res.json().catch(() => null);
      } catch {
        return later("unavailable", QUOTA_RETRY_SOON);
      }
      const d = body?.data;
      if (res.ok && typeof d?.pass === "string") {
        const until = Date.parse(String(d.expires));
        return {
          pass: d.pass,
          holder: typeof d.holder === "string" ? d.holder : own,
          calls: Number(d.calls) || 0,
          until: Number.isFinite(until) ? until : nextUtcMidnight(now),
        };
      }
      // Near midnight this machine and Autonomo can disagree on the day. Sign the day Autonomo names, once, and only a
      // message of exactly this form, for this wallet, within a day of now.
      const asked = body?.messageToSign;
      if (res.status === 401 && attempt === 0 && typeof asked === "string" && asked !== message && isQuotaMessageFor(asked, own, now)) {
        message = asked;
        continue;
      }
      const error = typeof body?.error === "string" ? body.error : `http_${res.status}`;
      if (res.status === 404) return later("off", QUOTA_RETRY_LATER);
      if (res.status === 429 || res.status >= 500) return later(error, QUOTA_RETRY_SOON);
      return later(error, QUOTA_RETRY_LATER);
    }
    return later("invalid_signature", QUOTA_RETRY_LATER);
  }

  /**
   * Signs an x402 exact payment (EIP-3009 for USDG and USDC on Base, Permit2 for $AUTONOMO) and sends the request with
   * it. `chainId` is the chain the offer is paid on; a Permit2 approval is only ever sent on Robinhood Chain.
   */
  private async payExact(url: string, required: PaymentRequired, offer: Accept, account: PrivateKeyAccount, pub: ReturnType<typeof createPublicClient>, chainId: number) {
    let approveTx: string | null = null;
    const now = Math.floor(Date.now() / 1000);
    const timeout = offer.maxTimeoutSeconds ?? 300;
    let payload: Record<string, unknown>;

    if (offer.extra?.assetTransferMethod === "permit2") {
      if (chainId !== CHAIN_ID) fail("bad_offer", "A Permit2 payment is only expected on Robinhood Chain.");
      const allowance = await pub.readContract({ address: getAddress(offer.asset), abi: erc20Abi, functionName: "allowance", args: [account.address, PERMIT2] });
      if (allowance < BigInt(offer.amount)) {
        const wallet = createWalletClient({ account, chain: this.chain, transport: http(this.rpc) });
        const hash = await wallet.writeContract({ address: getAddress(offer.asset), abi: erc20Abi, functionName: "approve", args: [PERMIT2, maxUint256] });
        await pub.waitForTransactionReceipt({ hash });
        approveTx = `${EXPLORER}/tx/${hash}`;
      }
      const auth = {
        from: account.address,
        permitted: { token: getAddress(offer.asset), amount: offer.amount },
        spender: PERMIT2_PROXY,
        nonce: BigInt(randomHex(32)).toString(),
        deadline: String(now + timeout),
        witness: { to: getAddress(offer.payTo), validAfter: "0" },
      };
      const signature = await account.signTypedData(permit2TypedData(auth));
      payload = { signature, permit2Authorization: auth };
    } else {
      const name = offer.extra?.name as string | undefined;
      const version = offer.extra?.version as string | undefined;
      if (!name || !version) fail("bad_offer", "The price list is missing the token's EIP-712 name and version.");
      const auth = {
        from: account.address,
        to: getAddress(offer.payTo),
        value: offer.amount,
        validAfter: "0",
        validBefore: String(now + timeout),
        nonce: randomHex(32),
      };
      const signature = await account.signTypedData(eip3009TypedData(auth, offer.asset, name!, version!, chainId));
      payload = { authorization: auth, signature };
    }

    const envelope =
      required.x402Version === 1
        ? { x402Version: 1, scheme: offer.scheme, network: offer.network, payload }
        : { x402Version: required.x402Version, payload, extensions: required.extensions, resource: required.resource, accepted: offer };
    const header = b64(JSON.stringify(envelope));
    const res = await this.fetch(url, {
      headers: {
        ...(required.x402Version === 1 ? { "X-PAYMENT": header } : { "PAYMENT-SIGNATURE": header }),
        ...(this.ref ? { "X-Autonomo-Ref": this.ref } : {}),
      },
      signal: AbortSignal.timeout(60_000),
    });
    const settled = unb64<{ transaction?: string }>(res.headers.get("payment-response") ?? res.headers.get("x-payment-response"));
    return { res, tx: settled?.transaction ?? null, extra: { approveTx, payTo: getAddress(offer.payTo) } as Partial<Receipt> };
  }

  /** The link to rate a paid answer, from X-Autonomo-Feedback. Only Autonomo's own: no other address goes on a receipt. */
  private rateUrlOf(res: Response): { rateUrl?: string } {
    const link = res.headers.get("x-autonomo-feedback") ?? "";
    const start = `${this.base}/f/`;
    return link.startsWith(start) && /^[0-9A-Z]{10}$/.test(link.slice(start.length)) ? { rateUrl: link } : {};
  }

  /** Asks Borro for the borrow that covers what the wallet is short, sends it and waits for the USDG to land. */
  private async borrow(url: string, offer: Accept, account: PrivateKeyAccount, pub: ReturnType<typeof createPublicClient>): Promise<Hex[]> {
    const borro = this.borro!;
    const required = await this.priceList(url);
    const raw = b64(JSON.stringify(required));
    const result = await mcpCall(this.fetch, borro.mcpUrl, "credit_bill", {
      wallet: account.address,
      account: borro.account,
      payment_required: raw,
      max_usdg: formatUnits(this.perCall.usdg, 6),
    });
    const need = BigInt(offer.amount);
    // Borro's answer is checked before anything is signed: it may only borrow, on this line, into this wallet, at most the price.
    const tx = checkBorrow(findTransactions(result), { line: borro.account, wallet: account.address, most: need });
    const wallet = createWalletClient({ account, chain: this.chain, transport: http(this.rpc) });
    const hash = await wallet.sendTransaction({ to: tx.to, data: tx.data, value: 0n });
    const link = `${EXPLORER}/tx/${hash}`;
    const r = await pub.waitForTransactionReceipt({ hash });
    if (r.status !== "success") fail("borrow_failed", `The borrow on your Borro line failed, so nothing was borrowed and the API isn't paid: ${link}`);
    for (let i = 0; i < 20; i++) {
      const bal = await pub.readContract({ address: TOKENS.usdg.address, abi: erc20Abi, functionName: "balanceOf", args: [account.address] });
      if (bal >= need) return [hash];
      await sleep(1000);
    }
    return fail("borrow_failed", `Borrowed ${formatUnits(tx.amount, 6)} USDG on your Borro line (${link}), but it hasn't reached the wallet yet. The API isn't paid; try again shortly.`);
  }
}

// ---------- Helpers ----------

const sameAddr = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Whether `message` is the day-pass message for `wallet`, for a UTC day within a day of now. */
function isQuotaMessageFor(message: string, wallet: string, now = Date.now()) {
  const m = /^Autonomo quota · (0x[0-9a-f]{40}) · (\d{4}-\d{2}-\d{2})$/.exec(message);
  if (!m || m[1] !== wallet.toLowerCase()) return false;
  const day = Date.parse(`${m[2]}T00:00:00Z`);
  return Number.isFinite(day) && Math.abs(day - Math.floor(now / 86_400_000) * 86_400_000) <= 86_400_000;
}

/** Why the holder quota didn't cover a call, in words, when that's worth telling a wallet that then can't pay. */
function quotaRefusalText(q: QuotaUse): string | null {
  const left = q.left ? ` (${q.left})` : "";
  if (q.reason === "used") return `the holder quota has no calls left today${left}`;
  if (q.reason === "too-few-left") return `this API counts for more holder calls than are left today${left}`;
  if (q.reason === "daily-limit") return "the holder quota's limit for today is reached";
  return null;
}
const tokenByAsset = (asset: string, network?: string) =>
  Object.values(TOKENS).find((t) => sameAddr(t.address, asset) && (network === undefined || t.network === network));

export function eip3009TypedData(
  auth: { from: string; to: string; value: string; validAfter: string; validBefore: string; nonce: string },
  asset: string,
  name: string,
  version: string,
  chainId: number = CHAIN_ID,
) {
  return {
    domain: { name, version, chainId, verifyingContract: getAddress(asset) },
    types: {
      TransferWithAuthorization: [
        { name: "from", type: "address" },
        { name: "to", type: "address" },
        { name: "value", type: "uint256" },
        { name: "validAfter", type: "uint256" },
        { name: "validBefore", type: "uint256" },
        { name: "nonce", type: "bytes32" },
      ],
    },
    primaryType: "TransferWithAuthorization" as const,
    message: {
      from: getAddress(auth.from),
      to: getAddress(auth.to),
      value: BigInt(auth.value),
      validAfter: BigInt(auth.validAfter),
      validBefore: BigInt(auth.validBefore),
      nonce: auth.nonce as Hex,
    },
  };
}

export function permit2TypedData(auth: {
  permitted: { token: string; amount: string };
  spender: string;
  nonce: string;
  deadline: string;
  witness: { to: string; validAfter: string };
}) {
  return {
    domain: { name: "Permit2", chainId: CHAIN_ID, verifyingContract: PERMIT2 as Hex },
    types: {
      PermitWitnessTransferFrom: [
        { name: "permitted", type: "TokenPermissions" },
        { name: "spender", type: "address" },
        { name: "nonce", type: "uint256" },
        { name: "deadline", type: "uint256" },
        { name: "witness", type: "Witness" },
      ],
      TokenPermissions: [
        { name: "token", type: "address" },
        { name: "amount", type: "uint256" },
      ],
      Witness: [
        { name: "to", type: "address" },
        { name: "validAfter", type: "uint256" },
      ],
    },
    primaryType: "PermitWitnessTransferFrom" as const,
    message: {
      permitted: { token: getAddress(auth.permitted.token), amount: BigInt(auth.permitted.amount) },
      spender: getAddress(auth.spender),
      nonce: BigInt(auth.nonce),
      deadline: BigInt(auth.deadline),
      witness: { to: getAddress(auth.witness.to), validAfter: BigInt(auth.witness.validAfter) },
    },
  };
}

/** Calls one tool on an MCP server over plain JSON-RPC and returns its result, parsed from JSON when it's JSON. */
async function mcpCall(f: typeof fetch, url: string, name: string, args: Record<string, unknown>): Promise<unknown> {
  const res = await f(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    signal: AbortSignal.timeout(30_000),
  });
  let text = await res.text();
  if (text.startsWith("event:") || text.startsWith("data:")) {
    text = text.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5)).join("");
  }
  let body: { result?: { isError?: boolean; content?: Array<{ text?: string }>; structuredContent?: unknown }; error?: { message?: string } };
  try {
    body = JSON.parse(text);
  } catch {
    return fail("borro_error", `Borro answered ${res.status}.`);
  }
  if (body.error) fail("borro_error", `Borro: ${body.error.message ?? "error"}`);
  const out = body.result?.content?.map((c) => c.text ?? "").join("") ?? "";
  if (body.result?.isError) fail("borro_refused", `Borro: ${out}`);
  if (body.result?.structuredContent) return body.result.structuredContent;
  try {
    return JSON.parse(out);
  } catch {
    return out;
  }
}

/** borrow(uint256 amount, address to) on a Borro credit line. */
const BORROW_SELECTOR = "0x4b3fd148";

/**
 * The one transaction an honest Borro `credit_bill` answer holds: "one unsigned borrow of just what it is short, from the
 * line to the wallet itself". Anything else is refused before it is signed: another target, ETH value, another function,
 * another recipient, more than the call's price, or more than one transaction. A borrow's USDG lands in the agent's own
 * wallet, so the caps on the call still bound what can be spent.
 */
export function checkBorrow(
  txs: Array<{ to: string; data: string; value?: string }>,
  opts: { line: string; wallet: string; most: bigint },
): { to: Hex; data: Hex; amount: bigint } {
  const refuse = (why: string): never =>
    fail("borro_unsafe", `Borro's answer wasn't a plain borrow from your line into this wallet (${why}), so nothing was signed or sent.`);
  if (txs.length === 0) refuse("it held no borrow transaction");
  if (txs.length > 1) refuse(`it held ${txs.length} transactions, and a borrow is one`);
  const [t] = txs;
  if (!sameAddr(t.to, opts.line)) refuse(`it goes to ${t.to}, not your credit line ${opts.line}`);
  let value: bigint;
  try {
    value = t.value === undefined || t.value === "" ? 0n : BigInt(t.value);
  } catch {
    return refuse(`its value "${t.value}" isn't a number`);
  }
  if (value !== 0n) refuse(`it sends ${formatEther(value)} ETH`);
  const data = t.data.toLowerCase();
  if (!data.startsWith(BORROW_SELECTOR)) refuse(`it calls ${data.slice(0, 10)}, not borrow`);
  if (data.length !== 10 + 128) refuse("its borrow arguments aren't an amount and a recipient");
  const amount = BigInt(`0x${data.slice(10, 74)}`);
  const word = data.slice(74);
  if (!/^0{24}/.test(word)) refuse("its recipient isn't an address");
  const to = `0x${word.slice(24)}`;
  if (!sameAddr(to, opts.wallet)) refuse(`it borrows into ${getAddress(to)}, not this wallet`);
  if (amount === 0n) refuse("it borrows nothing");
  if (amount > opts.most) refuse(`it borrows ${formatUnits(amount, 6)} USDG, more than the call's ${formatUnits(opts.most, 6)}`);
  return { to: getAddress(t.to), data: data as Hex, amount };
}

/** Every transaction ({ to, data }) inside a tool result, in order. */
export function findTransactions(value: unknown): Array<{ to: string; data: string; value?: string }> {
  const out: Array<{ to: string; data: string; value?: string }> = [];
  const walk = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (!v || typeof v !== "object") return;
    const o = v as Record<string, unknown>;
    if (typeof o.to === "string" && /^0x[0-9a-fA-F]{40}$/.test(o.to) && typeof o.data === "string" && /^0x[0-9a-fA-F]*$/.test(o.data) && o.data.length > 2) {
      out.push({ to: o.to, data: o.data, value: o.value === undefined || o.value === null ? undefined : String(o.value) });
      return;
    }
    // Skip the typed data to sign: its "message" holds from/to/value but no calldata.
    Object.entries(o).forEach(([k, x]) => k !== "typed_data" && walk(x));
  };
  walk(value);
  return out;
}

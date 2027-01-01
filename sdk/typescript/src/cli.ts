#!/usr/bin/env node
// Autonomo CLI: the SDK from a terminal, for people and for agents that run shell commands.
//
//   npx autonomo-sdk find "wallet holdings"            look, free
//   npx autonomo-sdk risk 0x… --dry-run                the price, without paying
//   AUTONOMO_WALLET_KEY=0x… npx autonomo-sdk risk 0x…  pay and print the answer
//   npx autonomo-sdk risk 0x… --private                pay from a private Gloam balance instead
//   AUTONOMO_WALLET_KEY=0x… npx autonomo-sdk quota     the wallet's holder quota today, free
//
// The answer goes to stdout and everything else (the receipt, questions, errors) to stderr, so `autonomo … | jq`
// works. The wallet key is only ever read from the environment, never from a flag, so it stays out of shell
// history. The SDK's per-call cap and daily budget apply to every paid call. With --private the payment is made by
// Gloam's own server, started on this machine with its own key and limits (see gloam.ts); no wallet key is needed.
// A wallet with a holder quota (its own, or a holder's that linked it) gets its calls to the official APIs covered,
// unless --no-quota or AUTONOMO_QUOTA=off; the day's pass is kept in ~/.autonomo/quota.json.

import { realpathSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { formatUnits } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { startGloam, type GloamSession } from "./gloam.js";
import {
  Autonomo,
  AutonomoError,
  DEFAULT_LIMITS,
  TOKENS,
  VERSION,
  fileStore,
  type Api,
  type CallOptions,
  type Limits,
  type QuotaStore,
  type Receipt,
  type SpendStore,
  type TokenName,
} from "./index.js";

/** Everything the CLI touches outside itself, so tests can swap it. */
export type Io = {
  env: Record<string, string | undefined>;
  out: (text: string) => void;
  err: (text: string) => void;
  /** True when a person is at the terminal, so a paid call asks first. */
  interactive: boolean;
  confirm: (question: string) => Promise<boolean>;
  fetch?: typeof fetch;
  spendStore?: SpendStore;
  /** Where the holder quota's day pass is kept. The default is ~/.autonomo/quota.json. */
  quotaStore?: QuotaStore;
  /** Starts Gloam's server for --private. The default runs `npx -y @gloamtrade/mcp`. */
  startGloam?: () => Promise<GloamSession>;
};

export const EXIT = { ok: 0, failed: 1, usage: 2, overLimit: 3, cannotPay: 4, refused: 5, notFound: 6 } as const;

const HELP = `Autonomo CLI ${VERSION}: find and pay for APIs on autonomo.fun

Usage
  autonomo find [words] [input]     List APIs, best matches first. Free.
  autonomo quote <words> [input]    The API a call would use and its prices. Free.
  autonomo call <words> [input]     Find the right API, pay for one call, print the answer.
  autonomo spend                    Today's spending against your limits.
  autonomo wallet                   What the wallet holds on Robinhood Chain and Base.
  autonomo quota [wallet]           The wallet's holder quota today. Free, signs nothing.

Shortcuts for the official APIs
  autonomo price [token address]    $AUTONOMO's price, or any token's
  autonomo launches [how many]      Newest token launches
  autonomo risk <token address>     Rug-risk check
  autonomo holders <token address>  Top holders, bundles and snipers
  autonomo dev <token address>      What the token's creator did
  autonomo tx <transaction hash>    A transaction in plain words
  autonomo payment <tx hash>        Did an x402 payment settle, and who paid whom
  autonomo portfolio <wallet>       What a wallet holds
  autonomo gas                      The gas price and what common actions cost
  autonomo read <https link>        A web page's text
  autonomo site <link or domain>    Trust check for a website
  autonomo health <https link>      Is an x402 API up and payable
  autonomo jobs <the work>          Open paid jobs on Tokyo Futuro

Options
  --max <dollars>           Most to pay for one call in USDG or USDC (default ${DEFAULT_LIMITS.perCall.usdg})
  --daily <dollars>         Most to spend per UTC day in USDG and USDC together (default ${DEFAULT_LIMITS.daily.usdg})
  --max-autonomo <amount>   The same two limits when paying in $AUTONOMO
  --daily-autonomo <amount> (defaults ${DEFAULT_LIMITS.perCall.autonomo} and ${DEFAULT_LIMITS.daily.autonomo})
  --pay-with <token>        usdg, autonomo, usdc or auto (default: USDG, then $AUTONOMO, then USDC on Base)
  --chain <chain>           robinhood or base, for the shortcuts that read a chain: price with a token, launches, risk,
                            holders, dev, tx, payment, portfolio and gas. Left out: Robinhood Chain, and Base when the
                            token, wallet or transaction is only there
  --borro <credit line>     Borrow from this Borro line when the wallet is short of USDG
  --private                 Pay from your private Gloam balance, so the payment doesn't link to a wallet
  --retry-header <header>   With --private: finish a call Gloam paid for but the API didn't answer, without paying again
  --slug <api> --path <p>   With call or quote: use this API and path, skipping the search
  --no-quota                Pay for every call, even one the holder quota would cover
  --quota-holder <wallet>   For an agent wallet several holders linked: whose quota to use
  --dry-run                 Show the price instead of paying
  --min-holders <n>         With launches: only tokens that at least this many buyers still hold (Robinhood Chain)
  --spend-file <path>       Where the day's spending is kept (default ~/.autonomo/spend.json)
  --ref <code>              The ref code of whoever brought the call, sent with a paid one: autonomo.fun/rewards
  --yes                     Don't ask before paying
  --json                    One JSON object on stdout: { data, receipt }
  --help, --version

Wallet
  Set AUTONOMO_WALLET_KEY to the private key of a wallet made just for the agent, holding only what it may spend.
  The same wallet pays with USDG or $AUTONOMO on Robinhood Chain, or with USDC on Base; it needs no ETH on either.
  find, quote, spend and --dry-run need no wallet. wallet only reads balances and signs nothing.
  Without AUTONOMO_WALLET_KEY, the key in AEON_X402_WALLET_PRIVATE_KEY is used: the name x402 skill packs share on
  Diel Cloud (formerly Aeon).

Unattended runs
  The daily limit only holds if the spend record outlives the run. On a runner that starts fresh each time, keep it
  somewhere that is saved: --spend-file or AUTONOMO_SPEND_FILE. A call is refused before paying when the record can't
  be written. AUTONOMO_REF does what --ref does.

Holder quota
  A wallet that held 1,000,000 Autonomo-token on average over the previous UTC day, or an agent wallet a holder
  linked at autonomo.fun/quota, has calls to Autonomo's official APIs each day that the project pays for. Calls use
  it first: once a day the wallet signs a message (no transaction) for a day pass, kept in ~/.autonomo/quota.json.
  A call it covers costs nothing and doesn't count against --max or --daily; one it can't cover is paid as usual.
  Turn it off with --no-quota or AUTONOMO_QUOTA=off. AUTONOMO_QUOTA_HOLDER does what --quota-holder does.

Private payments
  --private starts Gloam's own server on this machine (npx @gloamtrade/mcp) and has it pay in USDG. It needs no
  AUTONOMO_WALLET_KEY: Gloam uses its own key and limits from ~/.gloam/agent.env, and that key is never read by
  this command. Deposit USDG into Gloam's private balance first. The price includes Gloam's fee, counts against
  --max and --daily, and paying can take a few minutes. Setup: autonomo.fun/docs/sdk#pay-privately-with-gloam

Exit codes
  0 done   1 failed   2 bad usage   3 over a limit   4 can't pay   5 payment refused   6 no such API`;

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const TX_HASH = /^0x[0-9a-fA-F]{64}$/;
const AMOUNT = /^\d+(\.\d+)?$/;
const REF_CODE = /^[A-Za-z0-9]{3,20}$/;
const GLOAM_SETUP = "Gloam needs its own key and limits in ~/.gloam/agent.env: autonomo.fun/docs/sdk#pay-privately-with-gloam";

class UsageError extends Error {}
const usage = (message: string): never => {
  throw new UsageError(message);
};

/**
 * Each shortcut names its API and builds the path, so nothing is searched. `chain` marks the APIs that read a chain
 * and so take --chain.
 */
const SHORTCUTS: Record<string, (args: string[]) => { slug: string; path: string; chain?: boolean }> = {
  price: ([token]) => {
    // $AUTONOMO is a Robinhood Chain token, so on its own price takes no --chain.
    if (token === undefined) return { slug: "token-lookup", path: `/price/${TOKENS.autonomo.address}` };
    if (!ADDRESS.test(token)) usage("price takes a token contract address (0x and 40 hex characters), or nothing for $AUTONOMO.");
    return { slug: "token-lookup", path: `/price/${token}`, chain: true };
  },
  launches: ([count = "10"]) => {
    if (!/^\d{1,3}$/.test(count) || Number(count) < 1) usage("launches takes how many to show, e.g. autonomo launches 5.");
    return { slug: "new-launches", path: `/launches?limit=${Number(count)}`, chain: true };
  },
  risk: ([token]) => {
    if (!token || !ADDRESS.test(token)) usage("risk takes a token contract address: autonomo risk 0x…");
    return { slug: "token-risk", path: `/risk/${token}`, chain: true };
  },
  holders: ([token]) => {
    if (!token || !ADDRESS.test(token)) usage("holders takes a token contract address: autonomo holders 0x…");
    return { slug: "holders-bundles", path: `/holders/${token}`, chain: true };
  },
  dev: ([token]) => {
    if (!token || !ADDRESS.test(token)) usage("dev takes a token contract address: autonomo dev 0x…");
    return { slug: "dev-wallet", path: `/dev/${token}`, chain: true };
  },
  tx: ([hash]) => {
    if (!hash || !TX_HASH.test(hash)) usage("tx takes a transaction hash (0x and 64 hex characters).");
    return { slug: "tx-explainer", path: `/tx/${hash}`, chain: true };
  },
  payment: ([hash]) => {
    if (!hash || !TX_HASH.test(hash)) usage("payment takes the payment's transaction hash (0x and 64 hex characters).");
    return { slug: "payment-check", path: `/payment/${hash}`, chain: true };
  },
  portfolio: ([wallet]) => {
    if (!wallet || !ADDRESS.test(wallet)) usage("portfolio takes a wallet address: autonomo portfolio 0x…");
    return { slug: "wallet-portfolio", path: `/portfolio/${wallet}`, chain: true };
  },
  gas: (args) => {
    if (args.length) usage("gas takes nothing: autonomo gas, or autonomo gas --chain base.");
    return { slug: "gas-now", path: "/gas", chain: true };
  },
  read: ([link]) => {
    if (!link || !/^https:\/\/\S+$/i.test(link)) usage("read takes an https:// link.");
    return { slug: "page-reader", path: `/page?url=${encodeURIComponent(link)}` };
  },
  site: ([site]) => {
    if (!site || /\s/.test(site) || !/^(https?:\/\/)?[a-z0-9-]+(\.[a-z0-9-]+)+/i.test(site)) usage("site takes a website link or a domain: autonomo site example.com");
    return { slug: "website-check", path: `/site?url=${encodeURIComponent(site)}` };
  },
  health: ([link]) => {
    if (!link || !/^https:\/\/\S+$/i.test(link)) usage("health takes the https:// address of an x402 API.");
    return { slug: "endpoint-health", path: `/endpoint?url=${encodeURIComponent(link)}` };
  },
  jobs: (words) => {
    const q = words.join(" ").trim();
    if (!q) usage('jobs takes the work you are after: autonomo jobs "write a summary"');
    return { slug: "tokyo-futuro-job-finder", path: `/jobs?q=${encodeURIComponent(q)}` };
  },
  offers: (words) => {
    const q = words.join(" ").trim();
    if (!q) usage('offers takes what you need done: autonomo offers "summarize a document"');
    return { slug: "ostrapad-offer-finder", path: `/offers?q=${encodeURIComponent(q)}` };
  },
};

const price = (api: Api) => {
  const parts = [
    api.price.usdg !== undefined && api.price.usdg !== null && `${api.price.usdg} USDG`,
    api.price.autonomo !== undefined && api.price.autonomo !== null && `${api.price.autonomo} AUTONOMO`,
    api.price.usdcBase !== undefined && api.price.usdcBase !== null && `${api.price.usdcBase} USDC on Base`,
  ].filter(Boolean);
  return parts.join(" or ") || "see quote";
};

/** The line after an answer: what was paid, or that the holder quota covered it. */
function receiptLine(r: Receipt): string {
  if (r.route === "quota") {
    const linked = r.quota && r.quota.holder.toLowerCase() !== r.payer.toLowerCase();
    const whose = linked ? `the holder quota of ${r.quota!.holder}, which linked this wallet` : "this wallet's holder quota";
    return `Covered by ${whose}${r.quota?.left ? ` (${r.quota.left} calls left today)` : ""}, so nothing was paid. Today: ${r.spentToday}.`;
  }
  const why = r.quota && !r.quota.covered && ["used", "too-few-left", "daily-limit"].includes(r.quota.reason ?? "");
  const note = why ? ` The holder quota couldn't cover it (${r.quota!.reason}${r.quota!.left ? `, ${r.quota!.left} left` : ""}).` : "";
  return `Paid ${r.amount} ${r.token} to ${r.api.name}${r.holderPrice ? " at the holder price" : ""}${r.route === "borro" ? " on Borro credit" : ""}. Today: ${r.spentToday}.${note}`;
}

function exitFor(e: unknown): number {
  if (e instanceof UsageError) return EXIT.usage;
  if (!(e instanceof AutonomoError)) return EXIT.failed;
  if (e.code === "over_limit") return EXIT.overLimit;
  // cannot_pay covers both a limit and an empty wallet; the limit ones say "cap" or "budget".
  if (e.code === "cannot_pay") return /per-call cap|budget/.test(e.message) && !/the wallet holds/.test(e.message) ? EXIT.overLimit : EXIT.cannotPay;
  if (e.code === "no_wallet" || e.code === "bad_key" || e.code === "no_gloam" || e.code === "no_private_option") return EXIT.cannotPay;
  if (e.code === "payment_refused" || e.code === "paid_not_served") return EXIT.refused;
  if (e.code === "not_found") return EXIT.notFound;
  return EXIT.failed;
}

/** Runs one command and returns its exit code. `argv` is what follows the program name. */
export async function run(argv: string[], io: Io): Promise<number> {
  let json = argv.includes("--json");
  try {
    const { values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        max: { type: "string" },
        daily: { type: "string" },
        "max-autonomo": { type: "string" },
        "daily-autonomo": { type: "string" },
        "pay-with": { type: "string" },
        borro: { type: "string" },
        chain: { type: "string" },
        private: { type: "boolean" },
        "retry-header": { type: "string" },
        slug: { type: "string" },
        path: { type: "string" },
        "dry-run": { type: "boolean" },
        "no-quota": { type: "boolean" },
        "quota-holder": { type: "string" },
        "min-holders": { type: "string" },
        "spend-file": { type: "string" },
        ref: { type: "string" },
        yes: { type: "boolean", short: "y" },
        json: { type: "boolean" },
        help: { type: "boolean", short: "h" },
        version: { type: "boolean", short: "v" },
        key: { type: "string" },
        "private-key": { type: "string" },
      },
    });
    json = Boolean(values.json);
    if (values.key !== undefined || values["private-key"] !== undefined) {
      usage("The wallet key isn't taken as a flag, so it stays out of your shell history. Set AUTONOMO_WALLET_KEY instead.");
    }
    if (values.version) return io.out(VERSION), EXIT.ok;
    const [command, ...rest] = positionals;
    if (values.help || command === undefined || command === "help") return io.out(HELP), EXIT.ok;

    const amount = (flag: "max" | "daily" | "max-autonomo" | "daily-autonomo") => {
      const v = values[flag];
      if (v !== undefined && !AMOUNT.test(v)) usage(`--${flag} takes an amount in whole tokens or dollars, e.g. --${flag} 0.05.`);
      return v;
    };
    const limits: Limits = {
      perCall: { usdg: amount("max") ?? DEFAULT_LIMITS.perCall.usdg, autonomo: amount("max-autonomo") ?? DEFAULT_LIMITS.perCall.autonomo },
      daily: { usdg: amount("daily") ?? DEFAULT_LIMITS.daily.usdg, autonomo: amount("daily-autonomo") ?? DEFAULT_LIMITS.daily.autonomo },
    };
    const payWith = values["pay-with"] ?? "auto";
    if (payWith !== "usdg" && payWith !== "autonomo" && payWith !== "usdc" && payWith !== "auto") usage("--pay-with takes usdg, autonomo, usdc or auto.");
    const borro = values.borro ?? io.env.AUTONOMO_BORRO_ACCOUNT;
    if (borro !== undefined && !ADDRESS.test(borro)) usage("--borro takes the credit line's address.");
    const retryHeader = values["retry-header"];
    if (values.private && (values["pay-with"] !== undefined || values.borro !== undefined)) {
      usage("--private pays in USDG from your Gloam balance, so it can't be combined with --pay-with or --borro.");
    }
    if (retryHeader !== undefined && !values.private) usage("--retry-header goes with --private: it finishes a call Gloam already paid for.");
    if (retryHeader !== undefined && !retryHeader.trim()) usage("--retry-header takes the paymentHeader from the earlier result.");
    const quotaOn = !values["no-quota"] && io.env.AUTONOMO_QUOTA?.trim().toLowerCase() !== "off";
    const quotaHolder = values["quota-holder"] ?? (io.env.AUTONOMO_QUOTA_HOLDER?.trim() || undefined);
    if (quotaHolder !== undefined && !ADDRESS.test(quotaHolder)) usage("--quota-holder takes the holder's wallet address.");
    if (values.private && values["quota-holder"] !== undefined) usage("--private pays through Gloam and never uses the holder quota, so it takes no --quota-holder.");

    if (values["spend-file"] !== undefined && !values["spend-file"].trim()) usage("--spend-file takes a path, e.g. --spend-file spend.json.");
    const spendFile = values["spend-file"]?.trim() ?? (io.env.AUTONOMO_SPEND_FILE?.trim() || undefined);
    const ref = values.ref ?? (io.env.AUTONOMO_REF?.trim() || undefined);
    if (ref !== undefined && !REF_CODE.test(ref)) usage("--ref takes a ref code: 3 to 20 letters or digits.");
    if (values.private && values.ref !== undefined) usage("--private pays through Gloam, which can't pass on a ref code, so it takes no --ref.");
    const walletKey = io.env.AUTONOMO_WALLET_KEY?.trim() || io.env.AEON_X402_WALLET_PRIVATE_KEY?.trim() || undefined;

    const store = io.spendStore ?? fileStore(spendFile);
    const client = (withWallet: boolean) =>
      new Autonomo({
        privateKey: withWallet ? walletKey : undefined,
        ref,
        payWith: payWith as TokenName | "auto",
        limits,
        borro: borro ? { account: borro } : undefined,
        spendStore: store,
        quota: quotaOn,
        quotaHolder,
        quotaStore: io.quotaStore,
        fetch: io.fetch,
      });
    const print = (value: unknown) => io.out(typeof value === "string" ? value : JSON.stringify(value, null, 2));

    if (command === "find") {
      const [words = "", input] = rest;
      let apis: Api[];
      if (input !== undefined) {
        apis = await client(false).find(words, input);
      } else {
        // Browsing: with no input to fit, show every API whose text matches, including the ones that need an input.
        const terms = words.toLowerCase().split(/[^a-z0-9$]+/).filter((w) => w.length > 2);
        const hits = (a: Api) => terms.filter((w) => `${a.slug} ${a.name} ${a.description}`.toLowerCase().includes(w)).length;
        apis = (await client(false).find()).filter((a) => terms.length === 0 || hits(a) > 0).sort((x, y) => hits(y) - hits(x));
      }
      if (json) return print(apis), EXIT.ok;
      if (apis.length === 0) return io.err(`No API matches "${words}". Run autonomo find to see them all.`), EXIT.notFound;
      for (const a of apis) io.out(`${a.slug}  ${price(a)}${a.verified ? "  verified" : ""}\n  ${a.name}: ${a.description}\n  ${a.path}`);
      return EXIT.ok;
    }

    if (command === "wallet") {
      const b = await client(true).balances();
      if (json) return print(b), EXIT.ok;
      const shown = (v: string) => Number(v).toLocaleString("en-US", { maximumFractionDigits: 6 });
      io.out(`Wallet ${b.address}`);
      io.out(`  Robinhood Chain  ${b.robinhood ? `${shown(b.robinhood.usdg)} USDG, ${shown(b.robinhood.autonomo)} AUTONOMO, ${shown(b.robinhood.eth)} ETH` : "couldn't be read just now"}`);
      io.out(`  Base             ${b.base ? `${shown(b.base.usdc)} USDC` : "couldn't be read just now"}`);
      if (b.robinhood && Number(b.robinhood.autonomo) > 0 && Number(b.robinhood.eth) === 0) {
        io.err("Paying in $AUTONOMO needs a little ETH on Robinhood Chain once, for the Permit2 approval. USDG and USDC need none.");
      }
      return EXIT.ok;
    }

    if (command === "spend") {
      const day = new Date().toISOString().slice(0, 10);
      const spent = await store.get(day);
      const usd = (t: TokenName) => formatUnits(spent[t] ?? 0n, TOKENS[t].decimals);
      // USDG and USDC on Base share the dollar limits.
      const dollars = {
        spent: formatUnits((spent.usdg ?? 0n) + (spent.usdc ?? 0n), 6),
        usdg: usd("usdg"),
        usdcBase: usd("usdc"),
        daily: limits.daily!.usdg!,
        perCall: limits.perCall!.usdg!,
      };
      const autonomo = { spent: usd("autonomo"), daily: limits.daily!.autonomo!, perCall: limits.perCall!.autonomo! };
      // `usdg` keeps its shape from earlier versions and now holds the dollar limits: USDG and USDC on Base together.
      const report = {
        day,
        wallet: client(true).address,
        usdg: { spent: dollars.spent, daily: dollars.daily, perCall: dollars.perCall },
        autonomo,
        spentByToken: { usdg: dollars.usdg, usdcBase: dollars.usdcBase, autonomo: autonomo.spent },
      };
      if (json) return print(report), EXIT.ok;
      io.out(`Today (${day}, UTC)`);
      io.out(`  Dollars   ${dollars.spent} of ${dollars.daily} spent (USDG ${dollars.usdg}, USDC on Base ${dollars.usdcBase}), up to ${dollars.perCall} a call`);
      io.out(`  AUTONOMO  ${autonomo.spent} of ${autonomo.daily} spent, up to ${autonomo.perCall} a call`);
      io.out(`  Wallet    ${report.wallet ?? "none set (AUTONOMO_WALLET_KEY)"}`);
      return EXIT.ok;
    }

    if (command === "quota") {
      const [given] = rest;
      if (rest.length > 1 || (given !== undefined && !ADDRESS.test(given))) usage("quota takes a wallet address, or nothing for the wallet in AUTONOMO_WALLET_KEY.");
      const c = client(given === undefined);
      if (given === undefined && !c.address) {
        throw new AutonomoError("No wallet set. Put the agent wallet's private key in AUTONOMO_WALLET_KEY, or name one: autonomo quota 0x…", "no_wallet");
      }
      const q = await c.quota(given);
      if (json) return print(q), EXIT.ok;
      if (!q) return io.out("The holder quota is switched off on Autonomo right now."), EXIT.ok;
      const own = q.holder.toLowerCase() === q.wallet.toLowerCase();
      const whole = (n: number) => Math.floor(n).toLocaleString("en-US");
      io.out(`Holder quota for ${q.wallet}, ${q.day} (UTC)`);
      if (q.calls === 0) {
        io.out(
          own
            ? `  No calls today: it held ${whole(q.averageTokens)} Autonomo-token on average on ${q.measuredDay}. The quota starts at 1,000,000.`
            : `  No calls today: ${q.holder}, which linked it, held under 1,000,000 Autonomo-token on average on ${q.measuredDay}.`,
        );
      } else {
        io.out(`  ${q.left} of ${q.calls} calls left today (${q.used} used), ${own ? "its own quota" : `the quota of ${q.holder}, which linked it`}`);
        io.out(`  Until ${q.expires}`);
      }
      if (q.agents?.length) io.out(`  Linked agents  ${q.agents.map((a) => a.agent).join(", ")}`);
      if (q.linkedBy?.length) io.out(`  Linked by      ${q.linkedBy.join(", ")}`);
      if (!quotaOn) io.err("The quota is off here (--no-quota or AUTONOMO_QUOTA=off), so calls are paid.");
      return EXIT.ok;
    }

    // Everything else is a call: a shortcut, or `call` / `quote` with words.
    let words = "";
    let opts: CallOptions;
    const quoteOnly = command === "quote" || Boolean(values["dry-run"]);
    if (command === "call" || command === "quote") {
      if (values.slug) {
        opts = { slug: values.slug, path: values.path, input: rest[0] };
      } else {
        if (values.path) usage("--path needs --slug, the API it belongs to.");
        if (!rest[0]) usage(`${command} takes what you need in words: autonomo ${command} "is this token safe" 0x…`);
        if (rest.length > 2) usage(`Put the words in quotes: autonomo ${command} "is this token safe" 0x…`);
        words = rest[0];
        opts = { input: rest[1] };
      }
    } else if (Object.hasOwn(SHORTCUTS, command)) {
      if (values.slug || values.path) usage(`${command} already names its API. Use call with --slug and --path instead.`);
      const shortcut = SHORTCUTS[command](rest);
      let path = shortcut.path;
      if (values.chain !== undefined) {
        const chain = values.chain.toLowerCase();
        if (chain !== "robinhood" && chain !== "base") usage("--chain takes robinhood or base.");
        if (!shortcut.chain) usage(`${command}${rest.length ? "" : " on its own"} doesn't read a chain, so it takes no --chain.`);
        path += `${path.includes("?") ? "&" : "?"}chain=${chain}`;
      }
      const minHolders = values["min-holders"];
      if (minHolders !== undefined) {
        if (command !== "launches") usage("--min-holders goes with launches.");
        if (!/^[1-9]\d{0,2}$/.test(minHolders) || Number(minHolders) > 100) usage("--min-holders takes a whole number from 1 to 100.");
        if (values.chain?.toLowerCase() === "base") usage("--min-holders works on Robinhood Chain only.");
        path += `&min_holders=${minHolders}`;
      }
      opts = { slug: shortcut.slug, path };
    } else {
      return usage(`Unknown command "${command}". Run autonomo --help.`);
    }
    if (values.chain !== undefined && (command === "call" || command === "quote")) {
      usage("--chain goes with the shortcuts. With call or quote, put chain=base in --path instead.");
    }
    if (values["min-holders"] !== undefined && (command === "call" || command === "quote")) usage("--min-holders goes with launches.");

    if (quoteOnly) {
      // The price is shown for the agent's wallet when its key is set, so a holder sees the holder price. Nothing is signed.
      const payer = walletKey && /^0x[0-9a-fA-F]{64}$/.test(walletKey) ? privateKeyToAccount(walletKey as `0x${string}`).address : undefined;
      const q = await client(false).quote(words, { ...opts, payer });
      if (json) return print(q), EXIT.ok;
      io.out(`${q.api.name} (${q.api.slug})\n  ${q.url}`);
      for (const o of q.offers) io.out(`  ${o.amount} ${o.token}${o.private ? "  private, through Gloam" : ""}`);
      if (q.holderPrice) io.out(`  Holder price: half, because ${payer} held $20 of Autonomo-token on average yesterday.`);
      return EXIT.ok;
    }

    if (values.private) {
      // Gloam's server is only started once a payment is really going to be made, and always stopped afterwards.
      let session: GloamSession | undefined;
      const gloam = async (notice: string) => {
        if (session) return session;
        if (!json) io.err(notice);
        try {
          return (session = await (io.startGloam ?? (() => startGloam(io.env, undefined, VERSION)))());
        } catch (e) {
          throw new AutonomoError(`${e instanceof Error ? e.message : String(e)} ${GLOAM_SETUP}`, "no_gloam");
        }
      };
      try {
        const autonomo = new Autonomo({
          limits,
          spendStore: store,
          fetch: io.fetch,
          gloam: { fetchPaid: async (args) => (await gloam("Paying privately through Gloam. This can take a few minutes…")).fetchPaid(args) },
        });
        if (retryHeader !== undefined) {
          const q = await autonomo.quote(words, opts);
          const r = await (await gloam("Asking Gloam to present the earlier payment…")).fetchPaid({ url: q.url, paymentHeader: retryHeader.trim(), prefer: "gloam-cashout" });
          if (r.status !== "ok") {
            throw new AutonomoError(`Not answered yet: ${r.message ?? r.error ?? r.code ?? r.status}. Nothing more was paid; try again with the same --retry-header.`, "paid_not_served");
          }
          let data: unknown = r.body ?? "";
          try {
            data = JSON.parse(String(data));
          } catch {
            // Plain text is fine.
          }
          if (json) return print({ data, receipt: null }), EXIT.ok;
          print(data);
          io.err(`Answered by ${q.api.name} with the earlier payment. Nothing more was paid.`);
          return EXIT.ok;
        }
        if (io.interactive && !values.yes) {
          const q = await autonomo.quote(words, opts);
          const offer = q.offers.find((o) => o.private);
          if (!offer) throw new AutonomoError(`${q.api.name} doesn't offer private payment.`, "no_private_option");
          const question = `${q.api.name} costs ${offer.amount} ${offer.token} privately through Gloam, its fee included. Pay from your Gloam balance? [y/N] `;
          if (!(await io.confirm(question))) return io.err("Not paid."), EXIT.ok;
        }
        const { data, receipt } = await autonomo.call(words, { ...opts, private: true });
        if (json) return print({ data, receipt }), EXIT.ok;
        print(data);
        io.err(`Paid ${receipt.amount} ${receipt.token} privately through Gloam to ${receipt.api.name}. Today: ${receipt.spentToday}.`);
        if (receipt.explorer) io.err(receipt.explorer);
        return EXIT.ok;
      } finally {
        await session?.close().catch(() => {});
      }
    }

    const autonomo = client(true);
    if (!autonomo.address) {
      throw new AutonomoError("No wallet set. Put the agent wallet's private key in AUTONOMO_WALLET_KEY, or add --dry-run to see the price.", "no_wallet");
    }
    if (io.interactive && !values.yes) {
      const q = await autonomo.quote(words, opts);
      const prices = q.offers.filter((o) => !o.private).map((o) => `${o.amount} ${o.token}`).join(" or ");
      // Whether the holder quota may cover it: free to ask, and it signs nothing.
      const mine = quotaOn && q.api.official ? await autonomo.quota().catch(() => null) : null;
      const question =
        mine && mine.left > 0
          ? `${q.api.name} costs ${prices}${q.holderPrice ? " (holder price)" : ""}. The holder quota covers it if it can (${mine.left}/${mine.calls} calls left today), and then nothing is paid. Go ahead from ${autonomo.address}? [y/N] `
          : `${q.api.name} costs ${prices}${q.holderPrice ? " (holder price)" : ""}. Pay from ${autonomo.address}? [y/N] `;
      if (!(await io.confirm(question))) return io.err("Not paid."), EXIT.ok;
    }
    const { data, receipt } = await autonomo.call(words, opts);
    if (receipt.spendRecorded === false) io.err("Paid, but the spend record couldn't be written, so this call isn't counted against the daily limit.");
    if (json) return print({ data, receipt }), EXIT.ok;
    print(data);
    io.err(receiptLine(receipt));
    if (receipt.explorer) io.err(receipt.explorer);
    if (receipt.rateUrl) io.err(`Was the answer right? Open ${receipt.rateUrl}/good or ${receipt.rateUrl}/bad (free, once, within 24 hours).`);
    return EXIT.ok;
  } catch (e) {
    const code = e instanceof AutonomoError ? e.code : e instanceof UsageError || (e as { code?: string })?.code?.startsWith?.("ERR_PARSE_ARGS") ? "usage" : "failed";
    const message = e instanceof Error ? e.message : String(e);
    io.err(json ? JSON.stringify({ error: { code, message } }) : code === "usage" ? `${message}\nRun autonomo --help for the commands.` : message);
    return code === "usage" ? EXIT.usage : exitFor(e);
  }
}

const isMain = (() => {
  try {
    return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (isMain) {
  const code = await run(process.argv.slice(2), {
    env: process.env,
    out: (text) => console.log(text),
    err: (text) => console.error(text),
    interactive: Boolean(process.stdin.isTTY && process.stderr.isTTY),
    confirm: async (question) => {
      const rl = createInterface({ input: process.stdin, output: process.stderr });
      try {
        return /^y(es)?$/i.test((await rl.question(question)).trim());
      } finally {
        rl.close();
      }
    },
  });
  process.exitCode = code;
}

// LangChain.js tools for Autonomo: let an agent find a paid API on Autonomo, see its price and pay for a call.
//
//   import { AutonomoToolkit } from "langchain-autonomo";
//   const tools = new AutonomoToolkit({ privateKey: process.env.AUTONOMO_WALLET_KEY }).getTools();
//
// The payments are made by the Autonomo SDK (autonomo-sdk on npm), with its per-call and daily caps. On top of those,
// the toolkit stops after maxCalls paid calls, so a looping agent can't keep paying. A wallet with a holder quota (its
// own, or a holder's that linked it) gets its calls to Autonomo's official APIs covered first, paying nothing.

import { tool, type StructuredToolInterface } from "@langchain/core/tools";
import { Autonomo, AutonomoError, type Api, type AutonomoOptions } from "autonomo-sdk";
import { z } from "zod";

export const VERSION = "0.2.0";

const DEFAULT_MAX_CALLS = 10;
const DEFAULT_MAX_OUTPUT_CHARS = 20_000;
const FIND_LIMIT = 15;

export type AutonomoToolkitOptions = AutonomoOptions & {
  /** An Autonomo client you set up yourself, for example with Gloam or Borro. Instead of the SDK options. */
  client?: Autonomo;
  /**
   * Paid calls through this toolkit, then it stops. Default 10; null for no limit; 0 gives only the free tools. Calls
   * the holder quota covers aren't paid, so they don't count.
   */
  maxCalls?: number | null;
  /** Longer answers are cut before they reach the model. Default 20,000 characters. */
  maxOutputChars?: number;
};

const apiInfo = (a: Api) => ({
  slug: a.slug,
  name: a.name,
  description: a.description,
  path: a.path,
  price: a.price,
  verified: a.verified,
  official: a.official,
  successRate30d: a.successRate,
  paidCalls30d: a.paidCalls30d,
});

const clip = (text: string, limit: number) =>
  text.length <= limit ? text : `${text.slice(0, limit)}\n[cut: the answer was ${text.length} characters, the first ${limit} are shown]`;

/** What the model sees when a tool can't do what it asked: the reason, so it can choose another way. */
const refusal = (e: unknown) => {
  if (e instanceof AutonomoError) return JSON.stringify({ error: e.code, message: e.message });
  throw e;
};

const FIND_SCHEMA = z.object({
  query: z.string().default("").describe('What you need, in a few words, e.g. "is this token safe" or "wallet holdings". Empty lists every API.'),
  input: z
    .string()
    .optional()
    .describe("The value you'll pass, if any: a token or wallet address, a transaction hash or a link. Only APIs that take it are shown."),
});

const PRICE_FIELDS = {
  slug: z.string().optional().describe("The API's slug from autonomo_find_apis, e.g. token-risk."),
  path: z
    .string()
    .optional()
    .describe("The API's path with every <placeholder> filled in, e.g. /risk/0x86b5...ec49. Leave empty to use the API's example path filled with input."),
  query: z.string().default("").describe("Used only without a slug: what you need, to pick the best API."),
  input: z.string().optional().describe("The address, transaction hash, link or text to put in the path's <placeholder>."),
};
const PRICE_SCHEMA = z.object(PRICE_FIELDS);
const CALL_SCHEMA = z.object({
  ...PRICE_FIELDS,
  private: z.boolean().default(false).describe("Pay privately through Gloam. Only works when Gloam is set up; never falls back to a public payment."),
});

/** Autonomo's tools for a LangChain.js or LangGraph.js agent. */
export class AutonomoToolkit {
  readonly client: Autonomo;
  readonly maxCalls: number | null;
  readonly maxOutputChars: number;
  private readonly canPayWith: boolean;
  private readonly quotaOn: boolean;
  private paid = 0;
  private covered = 0;

  /**
   * Pass a wallet key (a new wallet just for the agent) to let it pay, or a `client` you set up yourself. Without
   * either, only the free tools are given: finding APIs and their prices.
   */
  constructor(opts: AutonomoToolkitOptions = {}) {
    const { client, maxCalls = DEFAULT_MAX_CALLS, maxOutputChars = DEFAULT_MAX_OUTPUT_CHARS, ...sdk } = opts;
    if (client && Object.values(sdk).some((v) => v !== undefined)) throw new Error("Pass either an Autonomo client or the options to make one, not both.");
    if (maxCalls !== null && !(Number.isInteger(maxCalls) && maxCalls >= 0)) throw new Error("maxCalls should be 0 or more, or null for no limit.");
    this.client = client ?? new Autonomo(sdk);
    this.maxCalls = maxCalls;
    this.maxOutputChars = maxOutputChars;
    // Gloam is set on the client; a private call can pay without a wallet key.
    const gloam = client ? (client as unknown as { gloam?: unknown }).gloam : sdk.gloam;
    this.canPayWith = Boolean(this.client.address || gloam);
    // The holder quota needs the wallet's key to sign the day pass, and is on unless the client was made with quota: false.
    const quotaOff = client ? (client as unknown as { useQuota?: boolean }).useQuota === false : sdk.quota === false;
    this.quotaOn = Boolean(this.client.address) && !quotaOff;
  }

  /** True when getTools() gives the paying tool: a wallet key or Gloam is set, and maxCalls isn't 0. */
  get canPay(): boolean {
    return this.canPayWith && this.maxCalls !== 0;
  }

  /** Paid calls made through this toolkit's tools so far. */
  get paidCalls(): number {
    return this.paid;
  }

  /** Calls the holder quota covered so far: nothing was paid for them, and they don't count toward maxCalls. */
  get coveredCalls(): number {
    return this.covered;
  }

  getTools(): StructuredToolInterface[] {
    const client = this.client;

    const find = tool(
      async ({ query, input }) => {
        try {
          const apis = await client.find(query ?? "", input);
          if (!apis.length) return JSON.stringify({ apis: [], note: "No API matches. Try other words, or an empty query to list them all." });
          return JSON.stringify({ apis: apis.slice(0, FIND_LIMIT).map(apiInfo) });
        } catch (e) {
          return refusal(e);
        }
      },
      {
        name: "autonomo_find_apis",
        description:
          "Search Autonomo's paid APIs: crypto data on Robinhood Chain (token risk and prices, wallets, transactions, new launches) " +
          "and more, such as reading web pages. Free. Returns the best matches with each API's slug, what it does, its path " +
          "(with <placeholders> to fill), its price in USDG and $AUTONOMO, or USDC on Base, and its track record. Prefer verified APIs. " +
          "official: true marks Autonomo's own APIs, the ones a holder quota covers.",
        schema: FIND_SCHEMA,
      },
    );

    const price = tool(
      async ({ slug, path, query, input }) => {
        try {
          const q = await client.quote(query ?? "", { slug, path, input });
          return JSON.stringify({ api: { slug: q.api.slug, name: q.api.name }, url: q.url, offers: q.offers });
        } catch (e) {
          return refusal(e);
        }
      },
      {
        name: "autonomo_get_price",
        description:
          "See what one call to an Autonomo API costs, without paying: the exact URL and every way to pay it. Free. " +
          "Give the slug and path from autonomo_find_apis, or a query and input to pick the API.",
        schema: PRICE_SCHEMA,
      },
    );

    const tools: StructuredToolInterface[] = [find, price];
    if (!this.canPay) return tools;

    const quota = tool(
      async () => {
        try {
          const q = await client.quota();
          if (!q) return JSON.stringify({ quota: null, note: "The holder quota is switched off on Autonomo right now, so every call is paid." });
          const note =
            q.calls === 0
              ? "This wallet has no holder quota today, so every call is paid."
              : q.left === 0
                ? "Today's calls are used up, so calls are paid until the next UTC day."
                : "Calls to Autonomo's official APIs (official: true) use these first and cost nothing. Most count as one call; a dearer API counts for more.";
          return JSON.stringify({ quota: { wallet: q.wallet, holder: q.holder, day: q.day, calls: q.calls, used: q.used, left: q.left }, note });
        } catch (e) {
          return refusal(e);
        }
      },
      {
        name: "autonomo_holder_quota",
        description:
          "See this agent wallet's holder quota today: how many calls to Autonomo's official APIs the project pays for, and " +
          "how many are left. Free, and it signs nothing. A wallet has one when it held 1,000,000 Autonomo-token on average " +
          "the day before, or when a holder linked it as an agent.",
        schema: z.object({}),
      },
    );

    const call = tool(
      async ({ slug, path, query, input, private: priv }) => {
        // Reserve the call first, so calls running at the same time can't pass maxCalls together.
        if (this.maxCalls !== null && this.paid >= this.maxCalls) {
          return JSON.stringify({
            error: "over_limit",
            message: `This agent already made ${this.paid} paid calls, its limit (maxCalls). Don't call again; answer with what you have.`,
          });
        }
        this.paid++;
        try {
          const { data, receipt } = await client.call(query ?? "", { slug, path, input, private: priv });
          // The holder quota covered it: nothing was paid, so it gives its place back.
          if (receipt.route === "quota") {
            this.paid--;
            this.covered++;
          }
          const text = typeof data === "string" ? data : JSON.stringify(data);
          // A long answer is cut to fit the model's context; the payment was for the whole answer either way.
          return JSON.stringify({ receipt, data: text.length > this.maxOutputChars ? clip(text, this.maxOutputChars) : data });
        } catch (e) {
          // A call paid but not answered (paid_not_served) still counts. Anything else gives its place back, such as an
          // API that failed on a call the holder quota covered (api_error).
          if (!(e instanceof AutonomoError && e.code === "paid_not_served")) this.paid--;
          return refusal(e);
        }
      },
      {
        name: "autonomo_call_api",
        description:
          "Call an Autonomo API and pay for it from this agent's wallet, then return its answer and a receipt with the " +
          "payment's transaction link. Give the slug and path from autonomo_find_apis (best), or a query and input. " +
          "The price is checked against the spending limits before anything is signed; failed calls aren't charged. " +
          (this.quotaOn
            ? "When this wallet has a holder quota, calls to Autonomo's official APIs use it first and cost nothing until " +
              "today's calls are used up (the receipt's route is then quota). Other calls cost money, so call only what the task needs."
            : "Each call costs money, so call only what the task needs."),
        schema: CALL_SCHEMA,
      },
    );
    return this.quotaOn ? [...tools, quota, call] : [...tools, call];
  }
}

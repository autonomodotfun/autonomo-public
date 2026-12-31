import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  customType,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

const tsvector = customType<{ data: string }>({
  dataType: () => "tsvector",
});

import { CATEGORIES, type Category } from "../lib/constants";

export { CATEGORIES, type Category };

export const PROJECT_STATUSES = ["approved", "pending", "hidden"] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

export const projects = pgTable(
  "projects",
  {
    id: serial("id").primaryKey(),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    category: text("category").$type<Category>().notNull(),
    website: text("website"),
    github: text("github"),
    twitter: text("twitter"),
    docs: text("docs"),
    logoUrl: text("logo_url"),
    // Hostname that bazaar-imported endpoints are grouped under.
    host: text("host"),
    tags: text("tags").array().notNull().default(sql`'{}'::text[]`),
    networks: text("networks").array().notNull().default(sql`'{}'::text[]`),
    status: text("status").$type<ProjectStatus>().notNull().default("approved"),
    source: text("source").notNull(),
    featured: boolean("featured").notNull().default(false),
    endpointCount: integer("endpoint_count").notNull().default(0),
    calls30d: integer("calls_30d").notNull().default(0),
    payers30d: integer("payers_30d").notNull().default(0),
    minPriceUsd: numeric("min_price_usd", { precision: 18, scale: 6 }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    search: tsvector("search").generatedAlwaysAs(
      sql`setweight(to_tsvector('english', coalesce(name, '')), 'A') ||
          setweight(to_tsvector('english', coalesce(description, '')), 'B')`,
    ),
  },
  (t) => [
    uniqueIndex("projects_slug_idx").on(t.slug),
    uniqueIndex("projects_host_idx").on(t.host),
    index("projects_category_idx").on(t.category),
    index("projects_status_idx").on(t.status),
    index("projects_search_idx").using("gin", t.search),
  ],
);

export const endpoints = pgTable(
  "endpoints",
  {
    id: serial("id").primaryKey(),
    projectId: integer("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    url: text("url").notNull(),
    method: text("method").notNull().default("GET"),
    type: text("type").notNull().default("http"),
    description: text("description").notNull().default(""),
    network: text("network"),
    asset: text("asset"),
    amount: text("amount"),
    priceUsd: numeric("price_usd", { precision: 18, scale: 6 }),
    payTo: text("pay_to"),
    scheme: text("scheme"),
    facilitator: text("facilitator").notNull(),
    x402Version: integer("x402_version"),
    tags: text("tags").array().notNull().default(sql`'{}'::text[]`),
    bazaarInfo: jsonb("bazaar_info"),
    calls30d: integer("calls_30d").notNull().default(0),
    payers30d: integer("payers_30d").notNull().default(0),
    lastCalledAt: timestamp("last_called_at", { withTimezone: true }),
    sourceUpdatedAt: timestamp("source_updated_at", { withTimezone: true }),
    // Filled in by the Phase 2 health checker.
    lastCheckedAt: timestamp("last_checked_at", { withTimezone: true }),
    lastStatus: integer("last_status"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("endpoints_url_method_idx").on(t.url, t.method),
    index("endpoints_project_idx").on(t.projectId),
    index("endpoints_network_idx").on(t.network),
  ],
);

export const SUBMISSION_STATUSES = ["pending", "approved", "rejected"] as const;
export type SubmissionStatus = (typeof SUBMISSION_STATUSES)[number];

export const submissions = pgTable(
  "submissions",
  {
    id: serial("id").primaryKey(),
    name: text("name").notNull(),
    description: text("description").notNull(),
    category: text("category").$type<Category>().notNull(),
    website: text("website").notNull(),
    github: text("github"),
    twitter: text("twitter"),
    endpointUrl: text("endpoint_url"),
    contact: text("contact"),
    status: text("status").$type<SubmissionStatus>().notNull().default("pending"),
    reviewNote: text("review_note"),
    projectId: integer("project_id").references(() => projects.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
  },
  (t) => [index("submissions_status_idx").on(t.status)],
);

// Hosted x402 gateways: an owner puts an existing API behind autonomo.fun/x/<slug>, priced per call.
// Payments go straight to the owner's wallet, or to payTo when one is set, unless burning is on: then they go through
// that wallet's burn splitter (src/lib/payments/burn.ts). Autonomo never holds funds.
export const GATEWAY_STATUSES = ["active", "paused"] as const;
export type GatewayStatus = (typeof GATEWAY_STATUSES)[number];
export const GATEWAY_LISTINGS = ["unlisted", "pending", "listed", "rejected"] as const;
export type GatewayListing = (typeof GATEWAY_LISTINGS)[number];

export const gateways = pgTable(
  "gateways",
  {
    id: serial("id").primaryKey(),
    slug: text("slug").notNull(),
    // Lowercased wallet address of the owner, who signs in and manages the gateway.
    owner: text("owner").notNull(),
    // Lowercased wallet that gets paid and holds for Verified instead of the owner, such as a Safe. The owner sets the
    // first one with a signature from their wallet, not just their session; after that only /admin changes it.
    payTo: text("pay_to"),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    upstreamUrl: text("upstream_url").notNull(),
    // Optional header Autonomo adds when calling the upstream; the value is AES-GCM encrypted at rest.
    upstreamAuthHeader: text("upstream_auth_header"),
    upstreamAuthSecret: text("upstream_auth_secret"),
    priceUsd: numeric("price_usd", { precision: 18, scale: 6 }).notNull(),
    acceptUsdg: boolean("accept_usdg").notNull().default(true),
    // Whole $AUTONOMO tokens per call; null means $AUTONOMO is not accepted.
    autonomoAmount: text("autonomo_amount"),
    // USDC on Base at priceUsd, paid to the creator's splitter on Base. Only offered while Base is set up and the
    // payee can be paid there (see basePayToFor in the gateway route).
    acceptBase: boolean("accept_base").notNull().default(true),
    // The router (src/lib/router/router.ts). The service this API serves, such as "token-price"; null means it is only
    // callable by name.
    routeCapability: text("route_capability"),
    // How a routed request becomes a call to this API: its path with the capability's inputs in braces, such as
    // "/v1/price/{token}?chain={chain}".
    routePath: text("route_path"),
    // Standard field name -> where it is in this API's own answer, such as { "price_usd": "priceUsd" }. Null when the
    // API already answers with the standard field names.
    routeMapping: jsonb("route_mapping").$type<Record<string, string>>(),
    // Passed the format test for its capability, and when: that starts its days of ten probes a day.
    routeFormatOk: boolean("route_format_ok").notNull().default(false),
    routeListedAt: timestamp("route_listed_at", { withTimezone: true }),
    status: text("status").$type<GatewayStatus>().notNull().default("active"),
    listing: text("listing").$type<GatewayListing>().notNull().default("unlisted"),
    projectId: integer("project_id").references(() => projects.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("gateways_slug_idx").on(t.slug),
    index("gateways_owner_idx").on(t.owner),
    index("gateways_listing_idx").on(t.listing),
  ],
);

// One row per paid attempt through a gateway (requests that carried a payment).
export const gatewayCalls = pgTable(
  "gateway_calls",
  {
    id: serial("id").primaryKey(),
    gatewayId: integer("gateway_id")
      .notNull()
      .references(() => gateways.id, { onDelete: "cascade" }),
    method: text("method").notNull(),
    path: text("path").notNull(),
    status: integer("status").notNull(),
    latencyMs: integer("latency_ms").notNull(),
    rail: text("rail"),
    asset: text("asset"),
    // The whole payment, whatever share of it is burned.
    amount: text("amount"),
    // The share of this payment burned, in basis points. 0 for payments that went straight to the payee.
    burnBps: integer("burn_bps").notNull().default(0),
    payer: text("payer"),
    settled: boolean("settled").notNull().default(false),
    tx: text("tx"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("gateway_calls_gateway_created_idx").on(t.gatewayId, t.createdAt)],
);

// Every change of a creator's wallet made from /admin. Rows are only ever added.
export const walletSwitches = pgTable("wallet_switches", {
  id: serial("id").primaryKey(),
  fromOwner: text("from_owner").notNull(),
  toOwner: text("to_owner").notNull(),
  slugs: text("slugs").array().notNull(),
  // "owner" moved the gateways to a new owner; "pay_to" changed where the owner's gateways get paid, from /admin;
  // "pay_to_signed" is an owner setting their first Safe with a signature from their sign-in wallet only (before the
  // Safe had to sign); "pay_to_safe_signed" is the same with the Safe's own signature as well.
  kind: text("kind").notNull().default("owner"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// Every decision made from /admin: listings approved or rejected, APIs paused, projects hidden, payout changes.
// Rows are only ever added. `subject` is what it was about, written the way the admin page shows it ("/x/slug", a
// project's slug, a wallet). `note` is the reason typed with a rejection, which the creator sees on their dashboard.
// `gatewayId` is a plain number, not a reference, so the history outlives an API that is later deleted.
export const adminEvents = pgTable(
  "admin_events",
  {
    id: serial("id").primaryKey(),
    kind: text("kind").notNull(),
    subject: text("subject").notNull(),
    detail: text("detail"),
    note: text("note"),
    gatewayId: integer("gateway_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("admin_events_created_idx").on(t.createdAt), index("admin_events_gateway_idx").on(t.gatewayId)],
);

// Every burn, copied from the chain's events by the burn keeper for the public /burn page. See src/lib/payments/burn.ts.
export const burnReceipts = pgTable(
  "burn_receipts",
  {
    tx: text("tx").notNull(),
    logIndex: integer("log_index").notNull(),
    // "payment" burned part of a $AUTONOMO payment; "buyback" bought with USDG; "other" burned tokens sent to the buyback.
    kind: text("kind").notNull(),
    // Atomic units, as text.
    burned: text("burned").notNull(),
    usdgIn: text("usdg_in"),
    blockNumber: bigint("block_number", { mode: "number" }).notNull(),
    burnedAt: timestamp("burned_at", { withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.tx, t.logIndex] }), index("burn_receipts_block_idx").on(t.blockNumber)],
);

// What the daily burn run carries from one day to the next, one row per name (src/lib/payments/burn-state.ts):
//   receipts_scanned_to  The last block whose burn events were copied into burn_receipts, so each run reads on from
//                        there and never reads a stretch of the chain twice.
//   base_paid_removed    Settled Base payments of APIs that were deleted, in USDC's smallest unit. Deleting an API
//                        deletes its call rows, and the mirror burn's total has to keep counting them: the pot's
//                        on-chain total can never go down.
export const burnState = pgTable("burn_state", {
  name: text("name").primaryKey(),
  value: text("value").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// A creator asking from the dashboard to move their APIs from their Safe to another. Only /admin approves it, so a
// signed-in session alone can't redirect the money. At most one is pending per owner.
export const PAY_TO_REQUEST_STATUSES = ["pending", "approved", "rejected", "cancelled"] as const;
export type PayToRequestStatus = (typeof PAY_TO_REQUEST_STATUSES)[number];

export const payToRequests = pgTable(
  "pay_to_requests",
  {
    id: serial("id").primaryKey(),
    owner: text("owner").notNull(),
    payTo: text("pay_to").notNull(),
    status: text("status").$type<PayToRequestStatus>().notNull().default("pending"),
    reviewNote: text("review_note"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("pay_to_requests_pending_idx").on(t.owner).where(sql`${t.status} = 'pending'`)],
);

export type Gateway = typeof gateways.$inferSelect;
export type GatewayCall = typeof gatewayCalls.$inferSelect;
export type Project = typeof projects.$inferSelect;
export type Endpoint = typeof endpoints.$inferSelect;
export type Submission = typeof submissions.$inferSelect;

// One row per paid answer the Telegram agent bot gave, for each user's free daily allowance.
export const telegramQuestions = pgTable(
  "telegram_questions",
  {
    id: serial("id").primaryKey(),
    userId: text("user_id").notNull(),
    chatId: text("chat_id").notNull(),
    tx: text("tx"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("telegram_questions_user_created_idx").on(t.userId, t.createdAt)],
);

// One row per paid answer the Agent Playground gave a visitor, for the free daily allowance per visitor. The visitor
// is a SHA-256 hash of their IP, so raw IPs are never stored.
export const playgroundPayments = pgTable(
  "playground_payments",
  {
    id: serial("id").primaryKey(),
    visitor: text("visitor").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("playground_payments_visitor_created_idx").on(t.visitor, t.createdAt)],
);

// The $AUTONOMO amount a wallet is held to for Verified, saved when it first qualifies. See src/lib/trust/verified.ts.
export const verifiedWallets = pgTable("verified_wallets", {
  // Lowercased wallet address.
  owner: text("owner").primaryKey(),
  // Whole tokens.
  tokens: integer("tokens").notNull(),
  lockedAt: timestamp("locked_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// The $AUTONOMO amount a wallet's provider bond is held to for Bonded, saved when it first qualifies. Like
// verified_wallets: it never goes up for that wallet, and it is dropped when the bond falls below it. See src/lib/trust/bond.ts.
export const bondedWallets = pgTable("bonded_wallets", {
  // Lowercased wallet address: the wallet the APIs pay, which is the wallet that bonds.
  wallet: text("wallet").primaryKey(),
  // Whole tokens.
  tokens: integer("tokens").notNull(),
  lockedAt: timestamp("locked_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// One row per question the AI agent took, for costs and to see who comes back. Questions themselves aren't stored.
export const agentQuestions = pgTable(
  "agent_questions",
  {
    id: serial("id").primaryKey(),
    // "web", "telegram", "docs", "listing" for an API read on "List your API", or "web-orbio" for a web question whose model ran on the visitor's Orbio balance.
    surface: text("surface").notNull(),
    // Keyed hash of the visitor's IP or Telegram id, never the id itself. See src/lib/agent/agent-limits.ts.
    subject: text("subject").notNull(),
    // "answer" or "fail".
    outcome: text("outcome").notNull(),
    // Null when the keyword agent answered, which uses no model.
    model: text("model"),
    inputTokens: integer("input_tokens").notNull().default(0),
    cachedTokens: integer("cached_tokens").notNull().default(0),
    cacheWriteTokens: integer("cache_write_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    // What it paid for: [{ api, amount, tx }].
    receipts: jsonb("receipts").$type<{ api: string; amount: string; tx: string | null }[]>().notNull().default([]),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("agent_questions_subject_created_idx").on(t.subject, t.createdAt), index("agent_questions_created_idx").on(t.createdAt)],
);

// Daily question counters. A counter row is updated in one statement, so simultaneous requests can't get past a limit.
export const agentLimits = pgTable("agent_limits", {
  // "<surface>:<subject>:<day>" for a visitor, "site:<day>" for everyone.
  key: text("key").primaryKey(),
  day: date("day", { mode: "string" }).notNull(),
  count: integer("count").notNull().default(0),
});

// The agent's recent conversations, so follow-up questions have context. See src/lib/agent/agent-conversations.ts.
export const agentConversations = pgTable(
  "agent_conversations",
  {
    // Random and unguessable: whoever holds it can continue the conversation.
    id: text("id").primaryKey(),
    surface: text("surface").notNull(),
    // Each turn: { question, answer, lookups }.
    turns: jsonb("turns").$type<{ question: string; answer: string; lookups: { tool: string; input: Record<string, unknown> }[] }[]>().notNull().default([]),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("agent_conversations_updated_idx").on(t.updatedAt)],
);

// Gloam cash-out payments (see src/lib/payments/gloam.ts). An agent pays from its private Gloam balance by cashing out an exact
// amount to the gateway's splitter. Each 402 issues a quote; the retry names the quote and the cash-out transaction.
export const gloamQuotes = pgTable(
  "gloam_quotes",
  {
    // Random and unguessable, never on chain: only the agent that got the 402 can redeem a payment against it.
    id: text("id").primaryKey(),
    gatewayId: integer("gateway_id")
      .notNull()
      .references(() => gateways.id, { onDelete: "cascade" }),
    method: text("method").notNull(),
    path: text("path").notNull(),
    // Lowercased splitter (or payee) the cash-out must reach.
    payTo: text("pay_to").notNull(),
    // The exact gross amount to cash out, in USDG base units: the price plus the vault fee plus a unique tag.
    gross: text("gross").notNull(),
    // The price the splitter must receive at least, in USDG base units.
    price: text("price").notNull(),
    // A hash of the requester's IP, to limit how many open quotes one visitor holds.
    requester: text("requester").notNull(),
    // While open, the gross amount is reserved for this splitter; a used or expired quote frees it.
    open: boolean("open").notNull().default(true),
    tx: text("tx"),
    issuedAt: timestamp("issued_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("gloam_quotes_open_amount_idx").on(t.payTo, t.gross).where(sql`${t.open}`),
    index("gloam_quotes_requester_idx").on(t.requester, t.issuedAt),
    index("gloam_quotes_issued_idx").on(t.issuedAt),
  ],
);

// Every cash-out transaction a gateway has taken. A row is claimed (locked) while the call runs, then marked used once
// the API answers below 400. A failed call releases it so the agent can retry with the same transaction.
export const gloamPayments = pgTable("gloam_payments", {
  tx: text("tx").primaryKey(),
  quoteId: text("quote_id").notNull(),
  used: boolean("used").notNull().default(false),
  lockedUntil: timestamp("locked_until", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// ---------- the router (src/lib/router/router.ts, read and written by src/lib/router/router-store.ts) ----------

// One row per measured call: a call the router sent to an API, or a paid probe. Direct calls by name are not here.
// The answer rate that decides whether an API is routed is taken from these rows.
export const routerCalls = pgTable(
  "router_calls",
  {
    id: serial("id").primaryKey(),
    // The gateway's slug.
    slug: text("slug").notNull(),
    at: timestamp("at", { withTimezone: true }).notNull(),
    valid: boolean("valid").notNull(),
    // How long the API took; null when it never answered.
    ms: integer("ms"),
    kind: text("kind").$type<"routed" | "probe">().notNull(),
    // Lowercased payer wallet, "" for a probe.
    payer: text("payer").notNull().default(""),
    settled: boolean("settled").notNull().default(false),
    reason: text("reason").notNull().default(""),
    // False for a "no answer for this input" (a 4xx), which is kept but is not part of the answer rate.
    counted: boolean("counted").notNull().default(true),
  },
  (t) => [index("router_calls_slug_at_idx").on(t.slug, t.at)],
);

// One row per free uptime probe, sent straight to an API's own server every 15 minutes.
export const routerUptime = pgTable(
  "router_uptime",
  {
    id: serial("id").primaryKey(),
    slug: text("slug").notNull(),
    at: timestamp("at", { withTimezone: true }).notNull(),
    up: boolean("up").notNull(),
  },
  (t) => [index("router_uptime_slug_at_idx").on(t.slug, t.at)],
);

// Executed slashes of the provider bond. A slash hits the pay-to wallet, so none of its APIs is routed for 30 days.
export const routerSlashes = pgTable(
  "router_slashes",
  {
    id: serial("id").primaryKey(),
    slug: text("slug").notNull(),
    // Lowercased pay-to wallet.
    payTo: text("pay_to").notNull(),
    at: timestamp("at", { withTimezone: true }).notNull(),
  },
  (t) => [index("router_slashes_slug_idx").on(t.slug), index("router_slashes_pay_to_idx").on(t.payTo)],
);

// Payers whose settlement failed after an API answered. The router refuses them until `until`.
export const routerBlockedPayers = pgTable("router_blocked_payers", {
  // Lowercased wallet address.
  payer: text("payer").primaryKey(),
  until: timestamp("until", { withTimezone: true }).notNull(),
});

// One row per 402 the router answered: which API was chosen for the request, so the paid request goes to the API the
// agent saw the price of. Valid for 60 seconds and used once.
export const routerRoutes = pgTable("router_routes", {
  id: text("id").primaryKey(),
  capability: text("capability").notNull(),
  inputs: jsonb("inputs").$type<Record<string, string>>().notNull(),
  slug: text("slug").notNull(),
  // The APIs already tried for this request, and whether each said it had no answer for the input. `readyAt` is the
  // time an API that said "not ready yet" asked to be called again.
  tried: jsonb("tried").$type<{ slug: string; noData: boolean; readyAt?: number }[]>().notNull(),
  expires: timestamp("expires", { withTimezone: true }).notNull(),
  used: boolean("used").notNull().default(false),
});

// Requests to /route counted per caller and minute, for the rate limit. `key` is "ip:<address>" or "payer:<wallet>".
export const routerHits = pgTable(
  "router_hits",
  {
    key: text("key").notNull(),
    // The start of the minute.
    minute: timestamp("minute", { withTimezone: true }).notNull(),
    n: integer("n").notNull().default(1),
  },
  (t) => [primaryKey({ columns: [t.key, t.minute] })],
);

// Each routable API's stats as last worked out from the tables above, so a request reads one row per API instead of
// counting its calls again. A copy only: the row is removed whenever the API's record changes, and one older than
// 15 minutes is not used (src/lib/router/router.ts).
export const routerStats = pgTable(
  "router_stats",
  {
    slug: text("slug").primaryKey(),
    // Lowercased pay-to wallet, so a slash can clear the rows of every API it covers.
    payTo: text("pay_to").notNull(),
    measured: integer("measured").notNull(),
    valid: integer("valid").notNull(),
    medianMs: doublePrecision("median_ms"),
    uptime: doublePrecision("uptime").notNull(),
    lastSlash: timestamp("last_slash", { withTimezone: true }),
    // When these stats were worked out.
    at: timestamp("at", { withTimezone: true }).notNull(),
  },
  (t) => [index("router_stats_pay_to_idx").on(t.payTo)],
);

// Inputs APIs answered validly on routed calls, which later probes use instead of one fixed input per service
// (src/lib/router/router.ts, REPLAY_INPUTS). One row per service, inputs and API. Only public chain data is kept: a
// token or a transaction, and the chain.
export const routerProbeInputs = pgTable(
  "router_probe_inputs",
  {
    id: serial("id").primaryKey(),
    capability: text("capability").notNull(),
    // The inputs as one text, the same whatever order they were given in.
    key: text("key").notNull(),
    inputs: jsonb("inputs").$type<Record<string, string>>().notNull(),
    // The API that answered.
    slug: text("slug").notNull(),
    // Lowercased wallet of the agent that paid for the call; "" when the answer was to a probe.
    payer: text("payer").notNull().default(""),
    at: timestamp("at", { withTimezone: true }).notNull(),
  },
  (t) => [uniqueIndex("router_probe_inputs_one_idx").on(t.capability, t.key, t.slug), index("router_probe_inputs_capability_at_idx").on(t.capability, t.at)],
);

// Ref codes: who brought a paid call. A wallet registers one code from its dashboard, clients send it with a call in
// the X-Autonomo-Ref header, and the calls made with it earn that wallet integrator rewards (src/lib/rewards).
export const refCodes = pgTable("ref_codes", {
  // Upper case, 3 to 20 letters or digits.
  code: text("code").primaryKey(),
  // Lowercased wallet that registered the code and is paid its rewards. One code per wallet.
  wallet: text("wallet").notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// What the monthly rewards need to know about each settled payment, beside its row in gateway_calls: the ref code it
// came with and whether the payer held the Agent Pass at that moment. Kept in its own table, joined on the payment's
// transaction, so the call log itself is untouched. Rows are only ever added.
export const rewardsCalls = pgTable(
  "rewards_calls",
  {
    id: serial("id").primaryKey(),
    // A plain number, not a reference, so the record outlives an API that is later deleted.
    gatewayId: integer("gateway_id").notNull(),
    // The payment's transaction, lowercased. One row per payment.
    tx: text("tx").notNull().unique(),
    // Lowercased wallet that paid. For a private Gloam payment, Gloam's vault.
    payer: text("payer").notNull(),
    // An official Autonomo API, which earns cashback and the higher integrator rate; otherwise a creator's API.
    official: boolean("official").notNull(),
    // The registered code the call carried, or null: none sent, or one nobody had registered.
    refCode: text("ref_code"),
    // Whether the payer held the Agent Pass minimum when it paid. Null when the balance couldn't be read.
    payerHasPass: boolean("payer_has_pass"),
    // The minimum that was checked against, in whole tokens.
    passMinTokens: integer("pass_min_tokens"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("rewards_calls_ref_created_idx").on(t.refCode, t.createdAt), index("rewards_calls_payer_created_idx").on(t.payer, t.createdAt), index("rewards_calls_gateway_created_idx").on(t.gatewayId, t.createdAt)],
);

// Who first funded each wallet that pays through the gateways, per chain: the senders of its first incoming transfer
// of a payment token there, and of its first gas when that can be read. Looked up once, soon after the wallet's first
// payment (src/lib/directory/payer-funding.ts), and compared every time a track record is read, so a creator can't
// count wallets it funded as outside customers, and a later payout change can't hide the link. Rows are only added.
export const payerFunding = pgTable(
  "payer_funding",
  {
    // Lowercased wallet that paid.
    payer: text("payer").notNull(),
    // "robinhood" or "base": the chain the wallet paid on.
    chain: text("chain").notNull(),
    // Lowercased senders, without repeats. Empty when the wallet has no incoming transfer of a payment token there.
    funders: text("funders").array().notNull(),
    // Whether the first gas was looked up too. It needs an explorer key (BLOCKSCOUT_KEY); without one, only tokens are.
    gasChecked: boolean("gas_checked").notNull().default(false),
    checkedAt: timestamp("checked_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.payer, t.chain] })],
);

// ---------------------------------------------------------------- Agent Desk (src/lib/desk)
// A trading desk that runs in simulation on Autonomo's own paid APIs. Positions, cash and fills are virtual; the only
// real money is what the desk pays for its Token Reports and Safe Swap quotes, from its own wallet.

// The desk's universe: launchpad tokens that graduated to a Uniswap v4 pool, found for free on chain
// (src/lib/desk/universe.ts), with their market numbers from DexScreener, refreshed in turns.
export const deskTokens = pgTable(
  "desk_tokens",
  {
    // Lowercased token address.
    token: text("token").primaryKey(),
    poolId: text("pool_id").notNull(),
    graduatedBlock: bigint("graduated_block", { mode: "number" }).notNull(),
    symbol: text("symbol"),
    priceUsd: doublePrecision("price_usd"),
    liquidityUsd: doublePrecision("liquidity_usd"),
    // What a seller could get out of the pool: its ETH or USDG side, in dollars.
    exitUsd: doublePrecision("exit_usd"),
    volume24hUsd: doublePrecision("volume_24h_usd"),
    change1h: doublePrecision("change_1h"),
    change24h: doublePrecision("change_24h"),
    pairCreatedAt: timestamp("pair_created_at", { withTimezone: true }),
    // When the market numbers were last read; null until the first read.
    marketAt: timestamp("market_at", { withTimezone: true }),
    // The first time it met the liquidity and age floors, so a newly eligible token can be told apart.
    eligibleSince: timestamp("eligible_since", { withTimezone: true }),
    // Why it is never bought: a red light, a Safe Swap block, no way to sell back. Null when it can be.
    blocked: text("blocked"),
    // The last Token Report the desk paid for on it.
    reportedAt: timestamp("reported_at", { withTimezone: true }),
    // The last trading cost measured on it: what buying round_trip_usd dollars of it and selling straight back lost,
    // in percent, from a free KyberSwap route there and back or from a Safe Swap quote.
    roundTripPct: doublePrecision("round_trip_pct"),
    roundTripUsd: doublePrecision("round_trip_usd"),
    roundTripAt: timestamp("round_trip_at", { withTimezone: true }),
  },
  (t) => [index("desk_tokens_market_at_idx").on(t.marketAt), index("desk_tokens_liquidity_idx").on(t.liquidityUsd)],
);

// One row per position a desk opened. Open while closed_at is null. Amounts are virtual.
export const deskPositions = pgTable(
  "desk_positions",
  {
    id: serial("id").primaryKey(),
    // The mandate's id (src/lib/desk/mandate.ts), e.g. "careful".
    desk: text("desk").notNull(),
    token: text("token").notNull(),
    symbol: text("symbol"),
    // Tokens bought, from the Safe Swap quote's expected amount: in base units (what a sell quote asks for), with
    // the token's decimals, and in whole tokens.
    amountRaw: text("amount_raw").notNull(),
    decimals: integer("decimals").notNull(),
    tokens: doublePrecision("tokens").notNull(),
    costUsd: doublePrecision("cost_usd").notNull(),
    entryPriceUsd: doublePrecision("entry_price_usd").notNull(),
    // What the report said at the buy, so a worse one can close the position.
    entry: jsonb("entry").$type<{ light: string; riskLevel: string | null }>().notNull(),
    lastReportAt: timestamp("last_report_at", { withTimezone: true }).notNull(),
    openedAt: timestamp("opened_at", { withTimezone: true }).notNull().defaultNow(),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    proceedsUsd: doublePrecision("proceeds_usd"),
    exitReason: text("exit_reason"),
  },
  (t) => [index("desk_positions_desk_closed_idx").on(t.desk, t.closedAt)],
);

// The journal: every decision a desk made, bought, sold or refused, with each analyst's signal, the limits at that
// moment, the fill and the receipts of the paid calls behind it.
export const deskDecisions = pgTable(
  "desk_decisions",
  {
    id: serial("id").primaryKey(),
    desk: text("desk").notNull(),
    token: text("token").notNull(),
    symbol: text("symbol"),
    action: text("action").$type<"buy" | "sell" | "refuse" | "hold">().notNull(),
    sizeUsd: doublePrecision("size_usd"),
    score: doublePrecision("score"),
    reasons: jsonb("reasons").$type<string[]>().notNull().default([]),
    signals: jsonb("signals").$type<Record<string, { signal: string; confidence: number; reasons: string[] }>>(),
    limits: jsonb("limits").$type<Record<string, unknown>>(),
    fill: jsonb("fill").$type<Record<string, unknown>>(),
    receipts: jsonb("receipts").$type<{ api: string; amount: string; tx: string | null }[]>().notNull().default([]),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("desk_decisions_desk_at_idx").on(t.desk, t.at)],
);

// Every Token Report the desk paid for, kept whole: our APIs answer the present state, so storing them from day one
// is what makes backtests possible later.
export const deskReports = pgTable(
  "desk_reports",
  {
    id: serial("id").primaryKey(),
    token: text("token").notNull(),
    report: jsonb("report").notNull(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("desk_reports_token_at_idx").on(t.token, t.at)],
);

// Small named values the desk keeps between runs: the block its universe scan reached, when the last full cycle ran,
// each desk's value at the start of the UTC day, and the lock that keeps two runs from overlapping. The hosted MCP
// server's allowance mode keeps its per-key lock and block here too, and the allowance watch the last block it read
// (names starting "mcp_allowance_", src/lib/mcp/allowance-chain.ts and allowance-watch.ts).
export const deskState = pgTable("desk_state", {
  name: text("name").primaryKey(),
  value: text("value").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// The scorecard (src/lib/scorecard): what the price did after a Token Report was sold, by the light the report gave.
// One row for a token's first report sold on a UTC day: the light, its flags and the price then, and the price 6, 24
// and 72 hours later, read for free from DexScreener by a cron. No payer is kept: the row says nothing about who asked.
export const reportOutcomes = pgTable(
  "report_outcomes",
  {
    id: serial("id").primaryKey(),
    chain: text("chain").notNull(),
    // Lowercased token address.
    token: text("token").notNull(),
    // The UTC day the report was sold on: a token counts once a day, however often it is asked about.
    day: date("day").notNull(),
    at: timestamp("at", { withTimezone: true }).notNull(),
    symbol: text("symbol"),
    light: text("light").notNull(),
    // The codes of the verdict's flags, to see later which of them a crash follows.
    flags: jsonb("flags").$type<string[]>().notNull().default([]),
    priceUsd: doublePrecision("price_usd").notNull(),
    // The pool the report read its price from, so the later prices come from the same one while it is listed.
    pool: text("pool"),
    // What a seller could get out of the pool then, and what a round trip of $100 lost, when the report had them.
    exitUsd: doublePrecision("exit_usd"),
    roundTripPct: doublePrecision("round_trip_pct"),
    // Paid for by one of Autonomo's own wallets (the Agent Desk, the test wallets), so the page can say how many were.
    house: boolean("house").notNull().default(false),
    // Each mark: when it was read, and the price and exit liquidity found. Read with no price: the token had no
    // pool on DexScreener then, or the mark was reached too late to be a fair reading.
    read6hAt: timestamp("read_6h_at", { withTimezone: true }),
    price6h: doublePrecision("price_6h"),
    exit6h: doublePrecision("exit_6h"),
    read24hAt: timestamp("read_24h_at", { withTimezone: true }),
    price24h: doublePrecision("price_24h"),
    exit24h: doublePrecision("exit_24h"),
    read72hAt: timestamp("read_72h_at", { withTimezone: true }),
    price72h: doublePrecision("price_72h"),
    exit72h: doublePrecision("exit_72h"),
  },
  (t) => [uniqueIndex("report_outcomes_token_day_idx").on(t.chain, t.token, t.day), index("report_outcomes_at_idx").on(t.at)],
);

// The Agent Arena (src/lib/arena): one row per wallet that entered. A no-code desk runs the desk engine with the
// player's settings, under the desk id "arena:<wallet>" in the desk tables; an own agent trades through the API.
export const arenaEntries = pgTable(
  "arena_entries",
  {
    // Lowercased wallet address: the one that signed the entry, holds the tokens and pays for the trades.
    wallet: text("wallet").primaryKey(),
    kind: text("kind").$type<"desk" | "agent">().notNull(),
    // A no-code desk's style and its three numbers (src/lib/arena/arena.ts); null for an own agent.
    settings: jsonb("settings").$type<{ style: string; tradeUsd: number; stopLossPercent: number; takeProfitPercent: number }>(),
    enteredAt: timestamp("entered_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    // Token balances in base units: at entry, and the lowest at any reading since.
    balanceAtEntry: numeric("balance_at_entry").notNull(),
    lowestBalance: numeric("lowest_balance").notNull(),
    lastReadAt: timestamp("last_read_at", { withTimezone: true }),
    // When a reading found the wallet under the holding: it is out from then on, even if it buys back.
    outAt: timestamp("out_at", { withTimezone: true }),
    // Trades left to make, from packs: each buy or sell uses one.
    credits: integer("credits").notNull().default(0),
    tradesMade: integer("trades_made").notNull().default(0),
  },
  (t) => [index("arena_entries_entered_at_idx").on(t.enteredAt)],
);

// One row per pack paid for: a settled payment from the entered wallet, keyed by its transaction.
export const arenaPacks = pgTable(
  "arena_packs",
  {
    tx: text("tx").primaryKey(),
    wallet: text("wallet").notNull(),
    trades: integer("trades").notNull(),
    rail: text("rail"),
    asset: text("asset"),
    amount: text("amount"),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("arena_packs_wallet_idx").on(t.wallet)],
);

// One reading an hour per entered wallet: its token balance (the holding rule), and during the week its desk's value
// and how much of it is in positions (the exposure rule and the leaderboard).
export const arenaReadings = pgTable(
  "arena_readings",
  {
    id: serial("id").primaryKey(),
    wallet: text("wallet").notNull(),
    hour: timestamp("hour", { withTimezone: true }).notNull(),
    // Null when the chain couldn't be read this hour.
    balance: numeric("balance"),
    valueUsd: doublePrecision("value_usd"),
    positionsUsd: doublePrecision("positions_usd"),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("arena_readings_wallet_hour_idx").on(t.wallet, t.hour), index("arena_readings_hour_idx").on(t.hour)],
);

// The holder quota (src/lib/quota): one row per call served from a holder's daily quota. A call that fails upstream
// leaves no row. Kept apart from gateway_calls and rewards_calls, whose rows are calls someone paid for.
export const quotaCalls = pgTable(
  "quota_calls",
  {
    id: serial("id").primaryKey(),
    gatewayId: integer("gateway_id")
      .notNull()
      .references(() => gateways.id, { onDelete: "cascade" }),
    // The wallet whose holding gives the quota, and the wallet that made the call: the holder, or an agent it linked.
    holder: text("holder").notNull(),
    caller: text("caller").notNull(),
    // The UTC day the call counts for.
    day: date("day", { mode: "string" }).notNull(),
    // The API's holder price at the time, in 6-decimal dollar units.
    priceAtomic: bigint("price_atomic", { mode: "bigint" }).notNull(),
    // How many of the day's calls it counts for: one per two full cents of that price, at least one (quota-rules.ts).
    weight: integer("weight").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("quota_calls_day_holder_idx").on(t.day, t.holder), index("quota_calls_day_gateway_idx").on(t.day, t.gatewayId)],
);

// Agent wallets a holder linked, to share its quota (src/lib/quota). One row per holder and agent: unlinking keeps the
// row and sets unlinked_at, linking again clears it. Times are those the holder signed, so an old signature sent again
// can't undo a newer one.
export const agentLinks = pgTable(
  "agent_links",
  {
    id: serial("id").primaryKey(),
    holder: text("holder").notNull(),
    agent: text("agent").notNull(),
    linkedAt: timestamp("linked_at", { withTimezone: true }).notNull(),
    unlinkedAt: timestamp("unlinked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("agent_links_holder_agent_idx").on(t.holder, t.agent), index("agent_links_agent_idx").on(t.agent)],
);

// What the project paid each official API for a day's quota calls (src/lib/quota/quota-settle.ts): one row per API and
// day, so a run sent again pays nothing twice. The transaction is signed and kept before it is sent, so a run that
// stops halfway sends the very same one again instead of a second payment.
export const quotaSettlements = pgTable(
  "quota_settlements",
  {
    id: serial("id").primaryKey(),
    day: date("day", { mode: "string" }).notNull(),
    gatewayId: integer("gateway_id")
      .notNull()
      .references(() => gateways.id),
    calls: integer("calls").notNull(),
    amountAtomic: bigint("amount_atomic", { mode: "bigint" }).notNull(),
    payTo: text("pay_to").notNull(),
    // pending: not signed yet. sent: signed (raw_tx) and sent, not seen in a block yet. paid. failed: needs a person.
    status: text("status").notNull().default("pending"),
    tx: text("tx"),
    rawTx: text("raw_tx"),
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("quota_settlements_day_gateway_idx").on(t.day, t.gatewayId), index("quota_settlements_status_idx").on(t.status)],
);

// Apps connected to an agent key with "Connect" (src/lib/connect): one row per approval. Codes and tokens are random and
// only their SHA-256 is here, and the key's secret isn't: key_hash is the hash that is public on chain.
export const connectGrants = pgTable(
  "connect_grants",
  {
    id: serial("id").primaryKey(),
    contract: text("contract").notNull(),
    allowanceId: text("allowance_id").notNull(),
    owner: text("owner").notNull(),
    keyHash: text("key_hash").notNull(),
    // The app's name as Autonomo knows it, never the one it gave itself.
    app: text("app").notNull(),
    clientHash: text("client_hash").notNull(),
    redirectUri: text("redirect_uri").notNull(),
    challenge: text("challenge").notNull(),
    codeHash: text("code_hash").notNull(),
    codeExpiresAt: timestamp("code_expires_at", { withTimezone: true }).notNull(),
    // When the code was swapped for tokens. Null: approved, not connected yet.
    connectedAt: timestamp("connected_at", { withTimezone: true }),
    accessHash: text("access_hash"),
    accessExpiresAt: timestamp("access_expires_at", { withTimezone: true }),
    oldAccessHash: text("old_access_hash"),
    oldAccessExpiresAt: timestamp("old_access_expires_at", { withTimezone: true }),
    refreshHash: text("refresh_hash"),
    oldRefreshHash: text("old_refresh_hash"),
    refreshedAt: timestamp("refreshed_at", { withTimezone: true }),
    // The key's own end date: nothing here outlives it.
    endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("connect_grants_code_idx").on(t.codeHash),
    uniqueIndex("connect_grants_access_idx").on(t.accessHash),
    index("connect_grants_old_access_idx").on(t.oldAccessHash),
    uniqueIndex("connect_grants_refresh_idx").on(t.refreshHash),
    index("connect_grants_old_refresh_idx").on(t.oldRefreshHash),
    index("connect_grants_owner_idx").on(t.owner),
  ],
);

// One paid call that can be rated, and what its payer said about it (src/lib/feedback). The row is made when the call is
// paid and answered once, within a day; until then `ok` is null. `why` is the payer's own words: private to the API's
// owner, never shown on a public page and never handed to an agent as anything but data.
export const callFeedback = pgTable(
  "call_feedback",
  {
    // Ten random letters and digits, given to the payer with the answer. Whoever has it can rate the call.
    code: text("code").primaryKey(),
    gatewayId: integer("gateway_id")
      .notNull()
      .references(() => gateways.id, { onDelete: "cascade" }),
    // Lowercased wallet that paid for the call.
    payer: text("payer").notNull(),
    // The payment's transaction hash, lowercased.
    tx: text("tx").notNull(),
    // The agent key that paid (its public id), so it can rate its last answer without the code. Null for a wallet's call.
    keyId: text("key_id"),
    ok: boolean("ok"),
    why: text("why"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    ratedAt: timestamp("rated_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("call_feedback_tx_idx").on(t.tx),
    index("call_feedback_gateway_rated_idx").on(t.gatewayId, t.ratedAt),
    index("call_feedback_key_idx").on(t.keyId, t.createdAt),
  ],
);


// Private calls: their tables are in a file of their own.
export { passSpends, passUsage } from "@/db/pass-schema";

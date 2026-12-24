# Autonomo

**Paid APIs for AI agents.** Put a price on an API, and agents find it and pay for each call from their own wallet. No API keys, no accounts, no invoices: the payment travels inside the HTTP request, with [x402](https://www.x402.org).

Payments work on **Robinhood Chain and Base**: USDG or $AUTONOMO on Robinhood Chain, USDC on Base.

[Website](https://autonomo.fun) · [Docs](https://autonomo.fun/docs) · [Directory](https://autonomo.fun/projects) · [Roadmap](https://autonomo.fun/roadmap) · [Changelog](CHANGELOG.md) · [X](https://x.com/useautonomo) · [Telegram](https://t.me/autonomodotfun)

This repository holds the code behind autonomo.fun: the site and its payment gateways, Autonomo's own APIs, the smart contracts, the SDKs and the MCP server. See [About this repository](#about-this-repository).

## Try it

Finding APIs and checking prices is free and needs no wallet. You need Node.js 20 or later.

```bash
npx -y autonomo-sdk find "token risk"
```

```bash
npx -y autonomo-sdk risk 0xe83c85e1ead16fcfe85401e2b337fb4fb5b5cc96 --dry-run
```

To pay for a call, set `AUTONOMO_WALLET_KEY` to the key of a new wallet made just for the agent, holding a little USDG or $AUTONOMO on Robinhood Chain, or USDC on Base, and leave out `--dry-run`. Never use your main wallet. The default limits are $0.50 a call and $5 a day. The [quickstart](https://autonomo.fun/docs/quickstart) walks through it.

To give Claude Code the same APIs:

```bash
claude mcp add autonomo -e AUTONOMO_WALLET_KEY=0xYOUR_AGENT_WALLET_KEY -- npx -y autonomo-mcp
```

## What's live

| What | About |
| --- | --- |
| **List your API** | Paste your API's URL and set a price in dollars. Agents call `autonomo.fun/x/<your-api>`, and each payment settles only if your API answered. Listing is free and your code doesn't change. [Guide](https://autonomo.fun/docs/launch) |
| **Official APIs** | 18 APIs run by Autonomo, for tokens, wallets, transactions and websites. [List below](#official-apis) |
| **Directory** | More than 6,500 x402 projects with over 200,000 paid endpoints (December 3, 2026), with prices, networks and 30-day usage. [Browse it](https://autonomo.fun/projects), or read it as free JSON. [Live totals](https://autonomo.fun/api/v1/stats) |
| **Agent tools** | An MCP server, SDKs for TypeScript and Python, a command line, an agent skill, and plugins for LangChain and elizaOS. [List below](#agent-tools) |
| **Router** | Ask for a service, such as a token's risk, and Autonomo picks the API. [How it stands](#the-router) |
| **Playground** | Ask a question and watch an agent pay for the answer, with a few free answers a day. On the [site](https://autonomo.fun/playground) and in [Telegram](https://t.me/autonomoagentbot) |
| **Burn** | 5% of every paid call through a gateway is for burning $AUTONOMO, directly or through a buyback. [Receipts](https://autonomo.fun/burn) |
| **Provider bond** | API creators can lock $AUTONOMO as a bond. If a bonded API takes payments and doesn't deliver, part of the bond is slashed: half of that refunds the payer, half is burned. [Rules](https://autonomo.fun/bond) |
| **Rewards** | $AUTONOMO each month for API creators, for integrators who bring paid calls, and for agents that hold the Agent Pass. The first payout is on January 1, 2027. [Rules](https://autonomo.fun/rewards) |
| **Security review** | Kann Audits reviewed the contracts. [What it found](#security) |

## Official APIs

Each one is at `https://autonomo.fun/x/<address>` and costs a few cents a call. Paying in $AUTONOMO costs 20% less, and a wallet that held $20 of $AUTONOMO on average the day before pays half ([holder price](https://autonomo.fun/docs/token#holder-price)). Live prices and the exact inputs are in [`/api/v1/gateways`](https://autonomo.fun/api/v1/gateways) and [`/openapi.json`](https://autonomo.fun/openapi.json); the [guide](https://autonomo.fun/docs/official-apis) shows how to call them.

| API | Address | What it answers | Reads |
| --- | --- | --- | --- |
| Token Report | `token-report/report/<token>` | Everything on one token: a green, orange or red light with the reasons. | Robinhood Chain, Base |
| Risk Checker | `token-risk/risk/<token>` | A rug-risk score: low, medium or high | Robinhood Chain, Base |
| Holders & Bundles | `holders-bundles/holders/<token>` | Who really holds a token, linked wallets and snipers | Robinhood Chain, Base |
| Buyers & Sellers | `buyers-sellers/buyers/<token>` | Who is buying a token and who is selling, over an hour, a day or a week | Robinhood Chain |
| Dev Wallet Tracker | `dev-wallet/dev/<token>` | What a token's creator bought, sold, locked and launched before | Robinhood Chain, Base |
| Insider Check | `insider-check/insider/<token>` | Who really controls a launch, and what else they launched | Robinhood Chain launchpad |
| Token Lookup | `token-lookup/price/<token>` | A token's live price and market cap | Robinhood Chain, Base |
| New Launches | `new-launches/launches` | The newest token launches | Robinhood Chain, Base |
| Safe Swap | `safe-swap/swap/quote` | Checks a token before a swap, quotes it, and builds the unsigned transactions | Robinhood Chain |
| Pool Depth | `pool-depth/depth/<token>` | What a buy or a sell would really cost at each size | Robinhood Chain |
| Stock Token Gap | `stock-token-gap/gap?symbol=<ticker>` | How far a Robinhood Stock Token's pool price is from its reference price | Robinhood Chain |
| Address Profile | `address-profile/address/<address>` | What an address is: wallet, smart wallet, Safe, token or other contract | Robinhood Chain, Base |
| Wallet Portfolio | `wallet-portfolio/portfolio/<wallet>` | What a wallet holds, in dollars | Robinhood Chain, Base |
| Trader Profile | `trader-profile/trader/<wallet>` | A wallet's trading record: what it traded and what it made | Robinhood Chain |
| Tx Explainer | `tx-explainer/tx/<hash>` | A transaction in plain English | Robinhood Chain, Base |
| Payment Check | `payment-check/payment/<hash>` | Whether an x402 payment settled, and who paid whom. | Robinhood Chain, Base |
| Gas Now | `gas-now/gas` | The gas price, and what common actions cost. | Robinhood Chain, Base |
| Endpoint Health | `endpoint-health/endpoint?url=<link>` | Whether an x402 API is up and can be paid. | The web |
| Website Check | `website-check/site?url=<link>` | A trust check for a website or domain | The web |
| Page Reader | `page-reader/page?url=<link>` | The text of a public web page | The web |
| Tokyo Futuro Job Finder | `tokyo-futuro-job-finder/jobs?q=<work>` | Open paid jobs an agent can take on Tokyo Futuro | Tokyo Futuro |

The source is in [`official-apis/`](official-apis/). APIs listed by other teams appear beside these in `/api/v1/gateways`.

## Payments

| Chain | Token | How it settles |
| --- | --- | --- |
| Robinhood Chain (4663) | USDG | One signature. Autonomo's own facilitator settles it and pays the gas |
| Robinhood Chain (4663) | [$AUTONOMO](https://robinhoodchain.blockscout.com/token/0xe83c85e1ead16fcfe85401e2b337fb4fb5b5cc96), 20% less | One signature, after a one-time Permit2 approval that costs a little ETH. Settled the same way |
| Base (8453) | USDC | One signature. Coinbase's facilitator settles it and pays the gas |

A creator chooses which of these an API takes. All 20 APIs live on December 3, 2026 take all three. A call whose API fails is not charged. Official APIs can also be paid privately from a [Gloam](https://autonomo.fun/docs/gloam) balance; that payment is made before the call, so if the call fails it can be sent again with the same payment for 7 days. An agent with a [Borro](https://autonomo.fun/docs/borro) credit line can pay without holding USDG first.

## Agent tools

| Tool | Install | Source | Guide |
| --- | --- | --- | --- |
| MCP server | `npx -y autonomo-mcp` | [`mcp/`](mcp/) | [Claude, Cursor, Codex](https://autonomo.fun/docs/agents#mcp) |
| Hosted MCP server | `https://autonomo.fun/mcp`, nothing to install | [`src/lib/mcp/`](src/lib/mcp/) | [Hosted MCP](https://autonomo.fun/docs/mcp-hosted) |
| TypeScript SDK and command line | `npm install autonomo-sdk` | [`sdk/typescript/`](sdk/typescript/) | [SDK](https://autonomo.fun/docs/sdk), [CLI](https://autonomo.fun/docs/cli) |
| Python SDK | `pip install autonomo-sdk` | [`sdk/python/`](sdk/python/) | [SDK](https://autonomo.fun/docs/sdk) |
| LangChain | `pip install langchain-autonomo` or `npm install langchain-autonomo` | [`sdk/langchain/`](sdk/langchain/) | [LangChain](https://autonomo.fun/docs/langchain) |
| elizaOS plugin (1.x and 2.x) | `npm install elizaos-plugin-autonomo` | [`sdk/eliza/`](sdk/eliza/) | [elizaOS](https://autonomo.fun/docs/eliza) |
| Agent skill | [autonomo.fun/skill.md](https://autonomo.fun/skill.md) | [`skills/autonomo/`](skills/autonomo/SKILL.md) | [Skill](https://autonomo.fun/docs/agents#skill) |
| Plain HTTP, no SDK | | | [HTTP](https://autonomo.fun/docs/http) |

Each tool that pays keeps to a limit per call and per day. For agents that read docs, there is [llms.txt](https://autonomo.fun/llms.txt).

## The Router

`https://autonomo.fun/route/<service>` takes a request for a service instead of an API: `token-risk`, `token-price`, `token-holders`, `dev-wallet`, `website-check`, `swap-quote`, `payment-check` or `job-finder`. It picks an API with a good record, you pay that API's own price, and only for an answer that passed a check.

It is switched on, and APIs are building their records. An API joins once it has 20 measured calls and answered at least 95% of them. On December 3, 2026 none had joined yet, so every service answered `503` and charged nothing. The [guide](https://autonomo.fun/docs/router) has every status and a tested example.

## Burn, bond and rewards

**Burn.** On Robinhood Chain, a gateway is paid at its creator's own splitter contract. A splitter burns 5% of the $AUTONOMO it gets, and sends 5% of the USDG to a contract that buys $AUTONOMO and burns it. The creator gets the other 95%. For payments in USDC on Base, the same 5% is burned on Robinhood Chain from a pot of USDG: once a day, when at least 0.01 USDG is due. Every burn has its on-chain receipt at [/burn](https://autonomo.fun/burn).

**Verified.** A wallet that holds about $27 of $AUTONOMO shows a Verified badge on the APIs that pay it. It says the wallet holds the token, not that anyone reviewed the API. [How it works](https://autonomo.fun/docs/token)

**Provider bond.** A creator who locks about $100 of $AUTONOMO shows as Bonded. A slash is for calls that were charged and came back empty, wrong or not as described. It takes at most 20% of a bond today, and the contract caps it at 50%; at least half of every slash is burned, and it can't run before a 3-day dispute window. Asking to withdraw starts a 14-day wait. [Rules](https://autonomo.fun/bond)

**Rewards.** A vesting contract was funded with 10,000,999 $AUTONOMO, about 1% of the supply, and releases it evenly from December 1, 2026 to May 30, 2027. 30% of the $AUTONOMO the official APIs receive is added. Each month is split between creators (40%), integrators (20%), cashback for agents (20%) and burning (20%). The first payout is on January 1, 2027. [Rules and limits](https://autonomo.fun/rewards)

The contracts' code, addresses and tests are in [`contracts/`](contracts/).

## Security

[Kann Audits](https://kannaudits.com) reviewed the contracts between November 23 and 28, 2026. [Its report](https://kannaudits.com/audits/autonomo-x402-launchpad-december-2026) covers the provider bond, `BurnSplitterV2`, `BuybackBurner`, `MirrorBurnPot`, the rewards vesting and `BaseSplitter`:

- 5 findings: 2 low and 3 informational. None critical, high or medium.
- 3 are fixed. All three were in the provider bond, and version 2 replaced it on November 29, 2026.
- 2 are acknowledged. The contracts they are about can't change, so those changes are planned for the next versions.

Kann raised 7 more findings in the site's code, which the report doesn't cover. The commits that answer all 12 are listed in the [audit record](https://github.com/autonomodotfun/autonomo-public/pull/1), a pull request that stays open on purpose. A review lowers the risk; it doesn't remove it.

Found a problem? [SECURITY.md](SECURITY.md) says how to report it.

## What's in this repository

```
src/             the site: gateways, directory, dashboard, docs, Playground and Router
official-apis/   the APIs Autonomo runs itself
contracts/       the smart contracts, for Robinhood Chain and Base
sdk/             the TypeScript and Python SDKs, the LangChain tools and the elizaOS plugin
mcp/             the MCP server
skills/          the agent skill
examples/        a script that pays a gateway step by step, and an elizaOS test agent
drizzle/         database migrations
scripts/         setup and maintenance scripts
```

The site is built with Next.js 16 (App Router), Tailwind 4 and Drizzle ORM, on Postgres: Neon in production, embedded PGlite locally. `official-apis`, `contracts`, `sdk`, `mcp` and each example have a README of their own.

## Run it locally

```bash
npm install
npm run db:setup   # migrate, add the curated projects, import the directory (takes a while)
npm run dev
```

The import is optional: `npm run db:migrate && npm run db:seed` is enough to start.

Without `DATABASE_URL`, the app uses an embedded Postgres in `./.pglite`. Only one process can open it at a time, so **stop `npm run dev` before running any `db:*` script**.

Settings go in `.env.local`, and everything is optional locally. A feature whose variables aren't set stays off. [`.env.example`](.env.example) lists the common ones; the rest are described at the top of the file that reads them (see [Configuration](#configuration)).

| Script | What it does |
| --- | --- |
| `npm test` | The site's tests |
| `npm run test:tools` | The official APIs' tests |
| `npm run lint` | Type check. In a fresh checkout, run `npx next typegen` once first |
| `npm run db:generate` | Make a migration after changing `src/db/schema.ts` |
| `npm run db:migrate` | Apply migrations |
| `npm run db:seed` | Add or update the curated projects |
| `npm run db:import` | Import the directory again. Refreshes stats; keeps names, categories and visibility you've edited. `-- --dry-run` writes nothing |
| `npm run db:remove -- <slug>` | Delete a project |
| `npm run telegram:setup` | Point the Telegram bot at the site |

The packages and the contracts have their own tests: see [`sdk/`](sdk/README.md), [`mcp/`](mcp/README.md) and [`contracts/`](contracts/README.md).

## How it works

### Gateways

Code: [`src/app/x`](src/app/x), [`src/lib/gateway`](src/lib/gateway), [`src/lib/payments`](src/lib/payments).

- **Signing in.** Creators sign in at `/dashboard` with Privy (email, Google, X or a wallet; someone without a wallet gets an embedded one), or directly with a browser wallet. The server keeps a signed session cookie for the owner's address.
- **A call.** An agent calls `/x/<slug>/<path>`. Without a payment the gateway answers `402` with its prices. With one, it verifies the payment, forwards the request to `<your API>/<path>`, and settles only if the API answers below 400. Every answer carries `Cache-Control: private, no-store`. Paid attempts are logged for the owner's dashboard.
- **Who settles.** On Robinhood Chain the app settles payments itself, with `FACILITATOR_PRIVATE_KEY`, a wallet that holds a little ETH for gas and nothing else. On Base, Coinbase's facilitator does.
- **Limits.** The API's address must be https and resolve to public addresses, checked when it's saved and on every call. Redirects aren't followed. Requests up to 1 MB, answers up to 5 MB, 25 seconds. An API key the owner adds is stored encrypted.
- **Prices.** One price in dollars, from $0.000001 to $100. The $AUTONOMO amount is worked out again every day from the previous day's average price, 20% lower.
- **Where the money goes.** By default, the wallet the creator signs in with. A creator can choose a [Safe](https://autonomo.fun/docs/safe) instead: it must need at least 2 signatures, and its own signers have to sign for it. The first one applies straight away; moving to another Safe later is a request that a person reviews.
- **Official APIs** answer only on their own paths ([`official-paths.ts`](src/lib/gateway/official-paths.ts)).

### Burn

Code: [`src/lib/payments/burn.ts`](src/lib/payments/burn.ts), [`contracts/`](contracts/).

With `BURN_SPLITTER_FACTORY` set, gateways are paid at each payee's splitter. A payment flushes its splitter once that holds 1,000 $AUTONOMO or 0.10 USDG, and a daily job catches the rest from 100 $AUTONOMO up, for payees paid in the last 7 days. A buyback sells at most 100 USDG a run, with a minimum it must get. Flushes and buybacks use a keeper wallet of their own (`BURN_KEEPER_PRIVATE_KEY`), separate from the facilitator. The keeper also copies burns from the chain for the `/burn` page. Creator APIs paid in USDC on Base go through a splitter there, which keeps the 5% that pays for the burn; official APIs on Base are paid straight to Autonomo's Safe.

### Private payments with Gloam

Code: [`src/lib/payments/gloam.ts`](src/lib/payments/gloam.ts).

An official API's `402` carries one more option, `gloam-cashout`: an exact USDG amount and a secret quote id. The agent has [Gloam](https://gloam.trade/docs) pay that amount from its private balance, then sends the request again with the transaction. The gateway checks that it paid this quote, within 10 minutes, and was never used. This payment lands before the call, so a call the API fails can be sent again with the same transaction for 7 days. That is why only official APIs offer it. Autonomo holds no Gloam keys or funds.

### The directory

Code: [`src/lib/directory`](src/lib/directory).

Paid services come from the discovery endpoints of two facilitators, Coinbase and PayAI, grouped into one project per host and refreshed every 3 days. Facilitators, SDKs and explorers are checked by hand ([`src/data/curated.ts`](src/data/curated.ts)). Anyone can submit a project at [/submit](https://autonomo.fun/submit), and a person reviews it. The [JSON API](https://autonomo.fun/api-docs) is free and needs no key.

### The Router

Code: [`src/lib/router`](src/lib/router), [`src/app/route`](src/app/route). Off unless `ROUTER_ENABLED=1`.

An API's score is its answer rate (60%) and speed (30%) over its last 20 measured calls, none older than 30 days, and its uptime (10%) over 7 days. APIs within 10% of the best share the traffic. A wallet whose bond was slashed is left out for 30 days. Scheduled test calls keep the records fresh. They reach an API the same way a routed call does.

### The agents

Code: [`src/lib/agent`](src/lib/agent), [`src/lib/docs`](src/lib/docs).

The Playground and the Telegram bot share one agent. It picks one of the APIs listed here, reads the live price and pays in $AUTONOMO from its own wallet, with limits per payment, per question and per day that the model can't change. The [docs search](https://autonomo.fun/docs/search) has an agent of its own, which answers from the guides and pays nothing.

## Configuration

The main variables, and where each is described:

| Feature | Variables | Described in |
| --- | --- | --- |
| Site, admin, scheduled jobs | `DATABASE_URL`, `NEXT_PUBLIC_SITE_URL`, `ADMIN_PASSWORD`, `CRON_SECRET` | [`.env.example`](.env.example), [`src/app/api/cron`](src/app/api/cron) |
| Sign-in and listing APIs | `SESSION_SECRET`, `GATEWAY_SECRET_KEY`, `NEXT_PUBLIC_PRIVY_APP_ID`, `PRIVY_APP_SECRET` | [`.env.example`](.env.example) |
| Payments on Robinhood Chain | `FACILITATOR_PRIVATE_KEY`, `ROBINHOOD_RPC_URL` | [`.env.example`](.env.example) |
| Payments on Base | `CDP_API_KEY_ID`, `CDP_API_KEY_SECRET`, `BASE_SPLITTER_FACTORY`, `BASE_RPC_URL` | [`payments.ts`](src/lib/payments/payments.ts), [`burn.ts`](src/lib/payments/burn.ts) |
| Burn | `BURN_SPLITTER_FACTORY`, `BUYBACK_BURNER`, `BURN_KEEPER_PRIVATE_KEY`, `BURN_START_BLOCK`, `MIRROR_BURN_POT` | [`burn.ts`](src/lib/payments/burn.ts) |
| Provider bond | `PROVIDER_BOND`, `PROVIDER_BOND_START_BLOCK` | [`.env.example`](.env.example) |
| Rewards | `REWARDS_ENABLED`, `AGENT_PASS_USD`, `INTEGRATOR_MIN_USD` | [`rewards.ts`](src/lib/rewards/rewards.ts) |
| Router | `ROUTER_ENABLED` | [`router-gateway.ts`](src/lib/router/router-gateway.ts) |
| Playground and Telegram bot | `PLAYGROUND_AGENT_PRIVATE_KEY`, `ANTHROPIC_API_KEY`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET` | [`playground-pay.ts`](src/lib/agent/playground-pay.ts), [`agent-ai.ts`](src/lib/agent/agent-ai.ts), [`telegram.ts`](src/lib/agent/telegram.ts) |

## Deploying (Vercel and Neon)

1. Create a Neon project and copy its pooled connection string.
2. Locally: `DATABASE_URL=… npm run db:setup` to create the tables and load the directory.
3. Import the repo in Vercel and set `DATABASE_URL`, `ADMIN_PASSWORD`, `NEXT_PUBLIC_SITE_URL` and `CRON_SECRET`, plus the variables for the features you want.
4. Deploying turns on the jobs in [`vercel.json`](vercel.json). Among them are the directory import (every 3 days), the burn and the repricing (daily), and the Router's and payers' records (every few minutes, which needs a Vercel plan that allows jobs more than once a day).

The official APIs are a separate Vercel project: see [`official-apis/tools/`](official-apis/tools/README.md).

## About this repository

Development happens in a private repository. Each release is copied here automatically, commit by commit, without the private parts: automation, brand files and agent settings. So pull requests can't be merged here. For a bug or an idea, open an issue or tell us on [Telegram](https://t.me/autonomodotfun).

The packages in `sdk/` and `mcp/` each carry an MIT licence in their own folder. The agent skill and the Solidity files are marked MIT in their own headers. No licence has been chosen for the rest of the repository.

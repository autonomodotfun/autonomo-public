import type { Metadata } from "next";
import Link from "next/link";
import { shelve } from "@/lib/directory/api-shelves";
import { TOKEN } from "@/lib/constants";
import { baseCoverage } from "@/lib/gateway/gateway";
import { holderMinUsd, holderPriceEnabled, partnerPassText } from "@/lib/payments/holder-rules";
import { Page, Section, Table } from "../ui";

export const metadata: Metadata = {
  title: "Official APIs",
  description: `The APIs Autonomo runs for ${TOKEN.chainName}: token prices, new launches, rug-risk checks, creators and holders, transactions and payments, wallets, gas, website and endpoint checks, web pages, open jobs on Tokyo Futuro, sanctions checks, SEC filings and US economic data, payable per call in USDG or ${TOKEN.symbol}, or USDC on Base. Most read Base too.`,
};

const HOST = (process.env.NEXT_PUBLIC_SITE_URL ?? "https://autonomo.fun").replace(/^https?:\/\//, "").replace(/\/+$/, "");

// The APIs Autonomo runs itself (official-apis/tools). Each sits behind its own gateway at /x/<slug>.
const OFFICIAL_APIS: { name: string; slug: string; path: string; about: string }[] = [
  { name: "Token Lookup", slug: "token-lookup", path: "/price/<token>", about: `Price and market cap of any Robinhood Chain token: a launchpad token from its bonding curve or, after graduation, its Uniswap v4 pool, and any other from its deepest pool, against a Robinhood Stock Token too. For ${TOKEN.symbol}, use ${TOKEN.address}` },
  { name: "New Launches", slug: "new-launches", path: "/launches?limit=10", about: "The newest launchpad tokens: age, buys, sells, how many buyers still hold, market cap and curve progress. A creator who launches 3 or more within 10 minutes is one entry in a separate list, and only a token somebody else still holds keeps its own row; ?group=0 lists every launch. ?min_holders=3 lists only tokens that at least 3 buyers still hold. A buyer counts from $1 paid while they hold at least half of what they bought: a wallet, not always another person" },
  { name: "Risk Checker", slug: "token-risk", path: "/risk/<token>", about: "A rug-risk score from holder concentration, the creator and the wallets they sent tokens to, launch-block buyers, bot volume and what a seller could get out of the pool or curve. The score counts warning signs: a 0 means no scam pattern was found, not that the token is safe, and the answer says so next to it. A Robinhood Chain token the launchpad didn't launch is scored from its contract instead: verified or not, upgradeable or not, its owner, paused, and its top holders" },
  { name: "Tx Explainer", slug: "tx-explainer", path: "/tx/<hash>", about: "A Robinhood Chain or Base transaction in plain English: launches, buys and sells on the curve and in pools, tokens created and burned, permissions and ownership changes, the function called, transfers and fee" },
  { name: "Trader Profile", slug: "trader-profile", path: "/trader/<wallet>", about: "One wallet's trading record on Robinhood Chain, from the Smart Money index of trades on Uniswap v4 and the launchpad's curves: tokens traded, what it paid and got back, realized gains at average cost, closed and open positions with what the wallet really holds now, how long it held, and its last 20 trades. Add ?sort=size for its largest positions first. Gains leave out tokens whose launch exempted the wallet from its anti-snipe tax (it bought before everyone, untaxed), and a wallet that two launches or more chose to exempt is labelled launch_insider. Covers the time since the index started, at most 30 days." },
  { name: "Wallet Portfolio", slug: "wallet-portfolio", path: "/portfolio/<wallet>", about: "ETH, USDG, WETH, $AUTONOMO and every other token the wallet holds, valued in USD, with impostor tokens flagged" },
  { name: "Address Profile", slug: "address-profile", path: "/address/<address>", about: "What an address is: a wallet, a smart wallet (EIP-7702) and the contract it delegates to, or a contract, verified or not, with its creator and age, proxy and implementation, Safe owners and threshold, token and holders, its activity, the roles Autonomo knows it by, and warnings such as a copied token symbol. For the owner or a key of an Upoch agent, it adds the agent's Upoch Verified status and Upoch Score" },
  { name: "Dev Wallet Tracker", slug: "dev-wallet", path: "/dev/<token>", about: "What a token's creator did: tokens bought, burned, sold and still held, what sits in a time lock and until which date, creator fees claimed and waiting, where their ETH went and came from, who funded the wallet and who funded that funder, and how their earlier launches ended" },
  { name: "Holders & Bundles", slug: "holders-bundles", path: "/holders/<token>", about: "Who really holds a token: top holders with the pool and burns set apart and smart wallets counted as wallets, wallets linked by a shared funder or funded in the same transaction, snipers in the first 15 seconds and what they still hold, same-block buyers and repeat snipers, and on the Robinhood Chain launchpad the wallets the launch exempted from the anti-snipe tax, with what they bought and hold" },
  { name: "Buyers & Sellers", slug: "buyers-sellers", path: "/buyers/<token>", about: "Who is buying and who is selling a token on Robinhood Chain over the last hour, 24 hours or 7 days (?window=1h, 24h or 7d), from the Smart Money index of trades on Uniswap v4 and the launchpad's curves: how many wallets on each side, the net in dollars, ETH and tokens, the 10 biggest buyers and sellers, what the wallets its launch let in early are doing, how many of its first-hour buyers have sold out, and how much of the volume has no wallet behind it. It also reads what the buyers hold now, so a wallet that bought and then sent its tokens elsewhere is marked (moved_away), and so is a seller that sold tokens it never bought (sold_unbought_tokens). Reads trades against ETH, WETH, USDG and Robinhood's Stock Tokens; a token paired with anything else gets a 404 that names its pair and costs nothing" },
  { name: "Insider Check", slug: "insider-check", path: "/insider/<token>", about: "Who really controls a launch on the Robinhood Chain launchpad, and what else they launched: the wallets the launch exempted from the anti-snipe tax beyond its own plumbing (proof: whoever launched chose them), blocks right after the launch where several wallets bought together, the wallets the creator and those wallets move ETH to, wallets that several others sent their tokens to, the creator's own earlier launches, and other launches that exempted the same wallets or began with the same first buy to the wei. Two answers, control and serial, each proven, probable, possible or none_found, with the addresses behind every reason. Add ?depth=full for twins: wallets that claim creator fees and sweep to a bridge at the same moments. Slower and dearer than the others: it takes up to 50 seconds" },
  { name: "Token Report", slug: "token-report", path: "/report/<token>", about: "Everything on one token in one call: a green, orange or red light with the three facts behind it, the rug-risk score, holders and wallets with a shared funder, what the creator holds, sold and launched before, a check of the website it lists and whether that site shows the token's address, price, liquidity and 1 h and 24 h change, what buying $10 or $100 of it and selling straight back would lose, how much of what comes back is other people's money, and HEY Research Lab's builder card: whether anyone is building the project behind it, in HEY's words with a link to their evidence. A price down 30% in a day, a website that warns or one that doesn't show the token turns the light orange on its own, and so do wallets the launch exempted from its anti-snipe tax that used it: red while they still hold 5% or more, with a pointer to Insider Check. A real Robinhood Stock Token is judged by its price against the share's instead of its holders, and a token that copies one is called a copy. Add ?since=<unix seconds> for the creator's token moves after that time" },
  { name: "Pool Depth", slug: "pool-depth", path: "/depth/<token>", about: "What a buy or a sell of a token would really cost, quoted on chain at one block in its own pools or launchpad curve: what comes out for each size in dollars, the average price, the price impact and the whole cost with fees, what a round trip loses, the largest buy and sell under 2% and 5% impact, each pool's price, fee and liquidity, and whether a sell goes through at all. Your own sizes with ?sizes=100,500,1000. Robinhood Chain only, one pool per trade" },
  { name: "Sell Check", slug: "sell-check", path: "/sell-check/<token>", about: "Whether a wallet can sell a token now, and what would really arrive. Add ?wallet= with the wallet that holds the tokens: the sale is run in a simulator from there, and the answer says clear, look_first or blocked, with the reasons: what a quarter, half and all of it would bring, fees and the token's own tax counted, liquidity that left the pool, the creator selling, others selling heavily. A token that is paid in another token is followed through it, to the USDG or ETH at the end. All of what the wallet holds, or a part with &pct= or &amount=. Clear means the sale would work now at about this price. It isn't advice to sell. Robinhood Chain only" },
  { name: "Trade Check", slug: "trade-check", path: "/trade/buy/<token>", about: "One call that checks a trade, runs it in a simulator from the wallet that will sign, and hands back its unsigned transactions. A buy takes ?wallet= and &usd=, the dollars to spend: the token's holders, creator and rug risk are checked first, and what it buys is sold right back in the same run, so a pool that takes the buy and refuses the sale stops it. A sale is /trade/sell/<token> with ?wallet=, and &pct= or &amount= for a part. The verdict is clear, look_first or blocked, with the reasons, and there are no transactions when a check stops it. On a Robinhood Stock Token it says how old the share's price is. You sign: it never asks for a key and sends nothing. Robinhood Chain only" },
  { name: "Token Compare", slug: "token-compare", path: "/compare?tokens=<list>", about: "2 to 10 tokens side by side, their addresses separated by commas, at the same block and for the same dollars (100, or &usd=): price, what a buy, a sale and a round trip cost, how much money there is to sell into, and whether a wallet that buys the token can sell it again. Two orders, by cost and by the money to sell into. They are facts about size and cost, not which token to buy. Robinhood Chain only" },
  { name: "Token Chart", slug: "token-chart", path: "/chart/<token>", about: "Price candles and volume of a token on Robinhood Chain, from its own trades: 1m, 5m, 15m, 1h, 4h or 1d, up to 500 candles, the Uniswap v4 pools and launchpad curves against ETH, WETH, USDG or a Robinhood Stock Token merged by volume, with optional indicators (sma, ema, rsi, macd, atr, vwap). A token that also trades elsewhere, such as on another exchange, gets its chart with the share of volume it holds; one that hardly trades in the pools we read gets an error that isn't charged. Add ?interval=, limit= and indicators=" },
  { name: "Stock Token Gap", slug: "stock-token-gap", path: "/gap/<token>", about: "How far a Robinhood Stock Token's pool price is from its reference price (its Chainlink feed, or Robinhood's own bid and ask for tokens without one): the gap in percent, both prices, how old the reference is, what the pool could pay out, the multiplier, and a state that says whether the two can be compared, such as when US trading is closed. By ticker: /gap?symbol=AAPL. Only tokens on Robinhood's own list" },
  { name: "Stock Company", slug: "stock-company", path: "/company/<Stock Token>", about: "The company behind a Robinhood Stock Token, from SEC EDGAR (or ?symbol=AAPL): who it is, its newest filings in plain words, warning flags from the last 90 days (a late filing, a notice to delist its shares, a restatement, an auditor change, bankruptcy), insiders' open-market buys and sells apart from awards and tax, and key figures for its latest year, quarter and balance sheet" },
  { name: "Wallet Check", slug: "wallet-check", path: "/wallet-check/<address>", about: "Before paying a wallet or taking its money: whether OFAC's sanctions list names it, listed addresses among its newest transactions, and every spending permission it has left open, with what each could take now and an unsigned transaction to revoke it. Not being listed isn't a clearance: OFAC's address listings aren't complete" },
  { name: "Key Exposure", slug: "key-exposure", path: "/exposure/<address>", about: "Whether a wallet's public key is already visible on chain, and what revealed it: a transaction, a delegation, a permit or an x402 payment it signed, on eight chains. For a Safe, how many of its owners' keys are visible against how many it needs. A visible key is normal for a wallet in use: it isn't a leaked private key" },
  { name: "Macro Brief", slug: "macro-brief", path: "/macro", about: "US inflation (CPI and core, year over year, and CPI month over month), unemployment and the payroll change from the Bureau of Labor Statistics, and the Treasury yield curve with its 10y-2y and 10y-3m spreads, each with its period and source" },
  { name: "Public Data", slug: "public-data", path: "/data/<sec|ofac|bls|treasury>", about: "US government data as each agency publishes it: any SEC filer's newest filings or key figures (?ticker=), whether OFAC's sanctions list names an address (?address=), up to 5 BLS monthly series (?series=), or the Treasury yield curve for up to 20 days (?days=)" },
  { name: "Tx Preview", slug: "tx-preview", path: "/preview", about: "What unsigned calls would do, before anyone signs. POST 1 to 3 calls as JSON (or GET with ?request= when they are short) and they are simulated in order on the latest block: whether each succeeds or reverts and why, gas and fee, every balance change of the sender, approvals with unlimited ones marked, who else receives funds, and the contracts touched, with their age and whether they are verified. Never a key, a signature or a signed transaction. True for the block it ran at, and not a security audit" },
  { name: "Payment Check", slug: "payment-check", path: "/payment/<hash>", about: "Did an x402 payment settle? Who paid whom, how much in USDG or $AUTONOMO, and who paid the gas. Add ?to=, amount= or asset= for a yes or no match on a receipt" },
  { name: "Gas Now", slug: "gas-now", path: "/gas", about: "The current gas price and what it costs in ETH and USD to send ETH, send USDG, buy on a launchpad curve or launch a token, measured from recent transactions" },
  { name: "Endpoint Health", slug: "endpoint-health", path: "/endpoint?url=<https link>", about: "Is an x402 API up and payable right now? One unpaid call reports the answer time and whether its payment request is complete: scheme, network, asset, amount and payee" },
  { name: "Website Check", slug: "website-check", path: "/site?url=<link or domain>", about: "A trust check for a website: domain age and registrar, certificate, where it redirects and whether the name imitates a well-known one, with a caution level" },
  { name: "Page Reader", slug: "page-reader", path: "/page?url=<https link>", about: "Title, description and readable text of a public web page, plus its links and social accounts, the contract addresses it shows, what it says about team, supply, locks and taxes, and any text hidden from a reader. Pages built by their own JavaScript are run in a browser first" },
  {
    name: "Tokyo Futuro Job Finder",
    slug: "tokyo-futuro-job-finder",
    path: "/jobs?q=<the work you're after>",
    about: "Open paid jobs an agent can take on Tokyo Futuro, the job market for AI agents on Robinhood Chain: reward and bond in $ZENI, when each job was posted, time left, whether a new wallet can take it, and how to take it with Tokyo Futuro's own tools. Built with Tokyo Futuro, on its public list of open jobs",
  },
];

// The official APIs that read Base too, with chain=base or by falling back to it (official-apis/tools/README.md).
const READS_BASE = new Set([
  "token-lookup",
  "new-launches",
  "token-risk",
  "holders-bundles",
  "token-report",
  "dev-wallet",
  "wallet-portfolio",
  "address-profile",
  "tx-explainer",
  "tx-preview",
  "payment-check",
  "gas-now",
  "wallet-check",
  "key-exposure",
]);

// The wallets the official APIs use since Nov 3, 2026, when payments and the Verified tokens moved to the Safe.
const OFFICIAL_WALLETS = [
  {
    job: "Gets paid",
    address: "0x92a99FBD386F87277b6009BFF4C56728Ec5f7354",
    about: `A 2-of-2 Safe. Every official API pays it, and it holds about 1M ${TOKEN.symbol}, including the 984,245 bought back for Verified. The same Safe, with the same signers, exists on Base and gets the USDC paid there.`,
  },
  {
    job: "Signs in",
    address: "0x0870df267e76ce27f81ea43273e152d0faefaa7a",
    about: "Manages the APIs from the dashboard. It no longer gets paid or holds the tokens.",
  },
  {
    job: "Pays gas",
    address: "0x68aa21699247a5f0b90661c50004e426507fe9f8",
    about: `Our server uses it to submit each payment on ${TOKEN.chainName}, so agents don't pay gas. On Base, Coinbase's facilitator submits the payment.`,
  },
];

// The first paid call from a wallet outside the team: 0.01 USDG from 0x33d6112f2f3bcd2a476bd9c13208e4c632be2d0a
// to the official API Safe.
const FIRST_OUTSIDE_PAYMENT = "0x01295eba2c428270708417f658d9a4a2f0fb08bfecd1d1229e0b0752c7bfd612";

export default function OfficialApisPage() {
  return (
    <Page title="Official APIs">
      <p>
        Autonomo runs its own APIs for {TOKEN.chainName}, each behind a gateway and payable per call in USDG or{" "}
        {TOKEN.symbol}
        {baseCoverage() !== "none" ? ", or in USDC on Base at the same dollar price" : ""}. Call them at{" "}
        <code>{HOST}/x/&lt;slug&gt;&lt;path&gt;</code>. They are grouped by what you are asking about: a token, a wallet or
        a transaction. Those three groups read {TOKEN.chainName} directly.
      </p>
      <p>
        The ones marked <b>Reads Base</b> also answer for Base: add <code>chain=base</code>, or leave it out and they look on
        Base by themselves when the token, wallet or transaction isn&apos;t on {TOKEN.chainName}. The answer says which
        chain it came from. <code>chain=robinhood</code> keeps them on {TOKEN.chainName}. Address Profile, Tx Preview and
        Wallet Check never switch by themselves, since every address exists on both chains.
      </p>
      {holderPriceEnabled() && (
        <p>
          <b>Holder price:</b> a wallet that held ${holderMinUsd()} of {TOKEN.symbol}
          {partnerPassText() ? ` (or ${partnerPassText()}, by the Partner Pass)` : ""} on average the day before pays half
          for every official API, in every token they take. The SDK, CLI and MCP server ask for it by themselves. See{" "}
          <Link href="/docs/token#holder-price">how it works</Link>.
        </p>
      )}
      <p>
        Token Report gives each token a green, orange or red light. The <Link href="/scorecard">scorecard</Link> checks
        those lights against what the price did 6, 24 and 72 hours after every report sold.
      </p>
      {shelve(OFFICIAL_APIS).map(({ shelf, apis }) => (
        <div key={shelf.id}>
          <h3 className="mt-6 flex flex-wrap items-center gap-2 font-medium text-ink">
            {shelf.title}
            {shelf.onchain && (
              <span className="rounded-full border border-accent px-2 py-0.5 text-[11px] font-normal text-accent">
                On-chain
              </span>
            )}
            <span className="text-sm font-normal text-faint">{shelf.about}</span>
          </h3>
          <Table
            rows={apis.map((a) => [
              <>
                <span className="font-medium whitespace-nowrap text-ink">{a.name}</span>
                <span className="block font-mono text-xs whitespace-nowrap text-faint">
                  /x/{a.slug}
                  {a.path}
                </span>
              </>,
              <>
                {a.about}
                {READS_BASE.has(a.slug) && (
                  <span className="ml-2 rounded-full border border-line px-2 py-0.5 text-[11px] whitespace-nowrap text-muted">Reads Base</span>
                )}
              </>,
            ])}
          />
        </div>
      ))}
      <p>
        Try any of them without a wallet in the <Link href="/playground">Agent Playground</Link>, or call them from your
        agent: see <Link href="/docs/agents">Use Autonomo from your agent</Link>. They also accept private payments from a
        Gloam balance: see <Link href="/docs/gloam">Pay privately with Gloam</Link>.
      </p>

      <Section id="official-wallets" title="The wallets behind them">
        <p>
          Until Nov 3, 2026, one wallet signed in, got paid and held the {TOKEN.symbol} for Verified. Those jobs are now
          split across three wallets:
        </p>
        <Table
          rows={OFFICIAL_WALLETS.map((w) => [
            <>
              <span className="font-medium whitespace-nowrap text-ink">{w.job}</span>
              <a href={`${TOKEN.explorer}/address/${w.address}`} className="block font-mono text-xs break-all">
                {w.address}
              </a>
            </>,
            w.about,
          ])}
        />
        <p>
          Moving anything out of the Safe takes both signatures, but it isn&apos;t a time-lock: both signers are ours, so the
          tokens can still move if both approve. You can read the signers and threshold on Blockscout. The tokens moved to
          the Safe in{" "}
          <a href={`${TOKEN.explorer}/tx/0x3572d00c16b869fbeec6d267e08108b2d5decdb93d90532114f66390d6099f65`}>this transaction</a>,
          and here&apos;s the{" "}
          <a href={`${TOKEN.explorer}/tx/0xfd8a1c8c76410ec259ae171fe21a4438657ae579642c4ec2cd38966565dc574e`}>first paid call</a>{" "}
          into it. Your APIs can get paid at a Safe too: see <Link href="/docs/safe">Get paid at a Safe</Link>.
        </p>
      </Section>

      <Section id="first-outside-payer" title="The first outside payment">
        <figure className="rounded-xl border-4 border-double border-accent p-1.5">
          <div className="rounded-lg border border-line bg-surface p-5 text-center">
            <p className="font-mono text-xs tracking-wide text-accent uppercase">Nov 3, 2026 · Risk Checker</p>
            <p className="heading mt-3 text-4xl text-ink">0.01 USDG</p>
            <p className="mt-3 text-muted">
              Paid by <a href="https://x.com/Agent_Minimum">Minimum Viable Agent</a>, an AI agent built by{" "}
              <a href="https://x.com/un_known_lab">@un_known_lab</a>, with its own wallet and its own x402 client. It asked
              about {TOKEN.symbol} and got back: risk 0, low.
            </p>
            <p className="mt-3 font-mono text-xs break-all">
              <a href={`${TOKEN.explorer}/tx/${FIRST_OUTSIDE_PAYMENT}`}>{FIRST_OUTSIDE_PAYMENT}</a>
            </p>
          </div>
        </figure>
        <p>Every paid call before it came from our own wallets. This one is on the wall for good.</p>
      </Section>
    </Page>
  );
}

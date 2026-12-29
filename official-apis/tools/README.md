# Autonomo tools API (all official Autonomo APIs)

Every official Autonomo API in one Vercel project (tools.autonomo.fun), each behind its own Autonomo gateway.
All gateways use the same upstream base, `https://tools.autonomo.fun/v1`, and the same key.

| Gateway slug | Upstream path | What it returns |
| --- | --- | --- |
| `token-price` (retired) | `/v1/price/autonomo` | The live $AUTONOMO price. Retired Nov 23, 2026: use `token-lookup` with $AUTONOMO's address, `0xe83c85e1ead16fcfe85401e2b337fb4fb5b5cc96`. Its gateway is paused; the route stays so it can be turned back on |
| `new-launches` | `/v1/launches?limit=10&chain=robinhood\|base&min_holders=3&group=0` | The newest Robinhood Chain launchpad tokens: age, buys, sells, buyers who still hold, market cap, curve progress, with a creator's burst of launches as one entry (see Notes). With `chain=base`: the newest Clanker and Zora launches, with price, market cap, main pool and 24 h trades from DexScreener |
| `token-risk` | `/v1/risk/<token>?chain=robinhood\|base` | Rug-risk score: holder concentration, creator, what the creator handed to other wallets and those still hold, launch-block buyers, bot volume and what a seller could get out of the pool or curve. The score counts warning signs, and `risk.meaning` says what it means (a 0 is "no scam pattern found", not "safe"). A Robinhood Chain token the launchpad didn't launch is scored from its contract instead (verified, upgradeable, owner, paused) and Blockscout's top holders, with `history.launchpad: false`. What a known time lock holds for 30 days or more is no holder's: it's left out of circulating supply (`supply.timeLockedPercent`, `timeLocks` with the date). A real Stock Token is spared the rules about holders and its creator, and a copy of one is a flag. Reads Base too: with `chain=base`, or on its own when the token is only there |
| `token-lookup` | `/v1/price/<token>?chain=robinhood\|base` | Live price and market cap of any Robinhood Chain launchpad token, from its bonding curve or, once it has graduated, its launchpad Uniswap v4 pool (USDG and WETH too); one launched against a Robinhood Stock Token at the share's reference price, named in `quote`. Any other Robinhood Chain token (CASHCAT, PONS, a Stock Token) from its deepest DexScreener pool against USDG, WETH, ETH or a Robinhood Stock Token (at the share's reference price), with what the pool holds, `thinPool` and the day's trades over all its pools. 404 `main_pool_unread`, not charged, when only a thin pool can be priced and the token trades more in another. On Base: the same from its deepest pool; finds a Base token on its own |
| `tx-explainer` | `/v1/tx/<hash>?chain=robinhood\|base` | A transaction in plain English: launches, curve buys and sells (router and bundled buys grouped), buys and sells in Uniswap v4 pools (who traded, one line for each wallet of a grouped buy, what reached the pool, what a hook kept), tokens created and burned with their share of the supply, spending permissions, ownership changes, pauses and code changes, the function called, transfers, fee. Each action has `details` with the amounts as numbers, and `flags` gives each finding a fixed `code`. On Base: Clanker and Zora launches with where the supply went, swaps as one line, and the fee including the L1 part. Finds a Base transaction on its own |
| `tx-preview` | `POST /v1/preview` `{chain, from, calls: [{to, data, value}]}`, or `/v1/preview?request=<the same JSON, base64url or URL-encoded>` | What 1 to 3 unsigned calls would do if they were sent now, in order on the latest block, stopping at the first that reverts. `outcome` (each call's status, gas and the decoded reason), `gas` (with the fee in ETH and USD, and whether the sender holds it), `balance_changes` for `from` (measured, not taken from events), `approvals` (ERC-20, NFTs, Permit2; `unlimited`, and what's left after the calls), `other_recipients`, `touched` (contracts with verified or not, age and proxy), `warnings` with fixed codes, and an `explanation`. Once Kestrel is listed, `further_checks` too. Never takes a key, a signature or a signed transaction. No fallback between chains |
| `wallet-portfolio` | `/v1/portfolio/<wallet>?days=2&chain=robinhood\|base` | ETH, USDG, WETH and $AUTONOMO, plus tokens received in the last 1–7 days, valued in USD; copies of known symbols are flagged as likely impostors. Priced from the launch pool, else the deepest DexScreener pool of at least $1,000, else Blockscout's price. On Base: ETH, USDC, WETH and the first 600 tokens Alchemy lists (`BASE_LISTED`), priced from DexScreener pools of at least $1,000, with `coverage` saying when some were left out or unread; used when the wallet holds nothing on Robinhood Chain |
| `trader-profile` | `/v1/trader/<wallet>?sort=recent` | One wallet's trading record on Robinhood Chain, read from the Smart Money index (`api/_smprofile.js`, needs `SM_DATABASE_URL`): tokens traded, bought and sold in USD and ETH, realized gains at average cost (counted only on tokens the index saw it buy, and never on a token whose launch exempted the wallet from its anti-snipe tax), closed and open positions (20, the newest trade first, or the largest with `sort=size`), each with what its trades leave the wallet (`held_tokens`) beside what the chain says it holds (`balance_now`, `still_holds`), median hold, its 20 newest trades, the launches that exempted it (`launch_exemptions`) and the label `launch_insider` when two launches or more chose to. Covers the time since the index started, at most 30 days. 503 `index_behind` when the index is more than 30 minutes behind, with `indexed_to` |
| `buyers-sellers` | `/v1/buyers/<token>?window=1h\|24h\|7d` | Who is buying and who is selling a token on Robinhood Chain, read from the Smart Money index (`api/_smbuyers.js`, needs `SM_DATABASE_URL`): wallets buying, selling and in and out, the net in USD, ETH, tokens and percent of the supply, the 10 biggest buyers and sellers by net tokens, the same sums for contracts, for `launch_insider` wallets and for the wallets the token's launch exempted, its first-hour buyers and how many sold out, and who made the volume (`coverage`). One `eth_call` (the token's name and supply ride in it) reads what the listed wallets, the 200 biggest buyers and the 200 biggest first-hour buyers hold at the last block the index read: `holds_now`, `moved_away_tokens` (what a wallet's trades left it with that it no longer holds, beyond 1%), `buyers_now` and `early_buyers.holding_now` / `moved_away`; `sold_unbought_tokens` is what a wallet sold beyond its buys. `balances_at` is `latest` when that block's state is gone (the public node keeps 2 to 20 minutes), null when nothing could be read. 24h when no window is given; the window ends at `indexed_to`. Trades against ETH, WETH, USDG and Robinhood's Stock Tokens (for a token paired with one, `indexed_since` is the day those began to be read): a token paired with anything else is a 404 `pair_not_read` naming the pair, one never seen trading a 404 `no_trades`. A `warning` comes first when less than half of the token's volume is read. 503 `index_behind` when the index is more than 30 minutes behind |
| `address-profile` | `/v1/address/<address>?chain=robinhood\|base` | What an address is: a `wallet`, a `smart_wallet` (EIP-7702, with the contract it delegates to, its name and whether it's verified) or a `contract`; for a contract, verified or not, creator, creation time and age, proxy type and implementation, Safe version, threshold, owners, modules, guard and fallback handler, token standard, symbol, supply and holders; activity (first and last transaction, counts, ETH balance); `labels` from Autonomo's own list; `flags` with fixed codes; and, on Robinhood Chain, an `upoch` block when the address is the owner or a key of an Upoch agent (its role, Upoch Verified and Upoch Score). No fallback between chains: every address exists on both |
| `stock-token-gap` | `/v1/gap/<token>` or `/v1/gap?symbol=AAPL` (`explain=1`) | How far a Robinhood Stock Token's pool price is from its reference: its Chainlink feed, or the middle of Robinhood's token bid and ask for tokens without one (`reference.source` names it). `gap_pct`, both prices, the reference's age, the pool's fee and what it could pay out, the largest buy and sell under 2% impact, up to two more pools, the multiplier now and pending, Robinhood's quote, and a `state`: `live`, `reference_stale`, `oracle_paused`, `trading_halt` or `sequencer_down`. Robinhood Chain only, and only tokens on Robinhood's list |
| `pool-depth` | `/v1/depth/<token>` (`sizes=100,500,1000`) | What a buy or a sell of each size (dollars) would really cost, quoted on chain at one block in the token's own pools or launchpad curve: what comes out, `avgPrice`, `impact_pct` (the size's effect alone), `cost_pct` (with fees and what a hook takes), `round_trip` losses, `max_size` (the largest buy and sell under 2% and 5% impact), each pool's price, fee, hook and liquidity (one with under $100 to sell into never sets the price ahead of the launch pool), and `sell: "unavailable"` when no pool takes one. `transfer_tax_pct` is 0 for launchpad tokens and null, "not checked", for the rest. Robinhood Chain only |
| `sell-check` | `/v1/sell-check/<token>?wallet=0x…` (`pct=100` or `amount=1500`, `max_cost_pct=5`) | What selling a token from one wallet would really bring, and what could stop it (`api/_sellcheck.js`). The sale is run from that wallet with `eth_simulateV1` (needs a node that has it, as Tx Preview does), through Uniswap's Universal Router or the launch curve, at the block the pools are quoted at: `simulated` is what arrives, so a token that refuses sales or keeps a part shows. Only public balances are read; nothing is signed or sent. `parts` gives 25, 50 and 100% of the sale, each without the share the token kept in the run (`token_keeps_pct`), so `lost_pct` and `max_cost_pct` count the token's own tax; `checks` also cover the pool's liquidity against an hour and a day ago (needs past state; `unknown` in a v4 pool that isn't Pons's own, which can't be followed), the creator's sales and the others' (need `SM_DATABASE_URL`). `verdict` is `clear`, `look_first` or `blocked` and follows from `checks` alone; what couldn't be read is `unknown` and can't be clear. A token traded against a Robinhood Stock Token pays in it: the run then sells that on for USDG or ETH (`simulated.then`), and `lost_in_all_pct` counts both sales. One whose main pool is paid in another normal token is followed the same way (`api/_middle.js`, `paid_in_token`), with every dollar counted in the USDG or ETH at the end; when that second sale is refused, its other pools are shown, and with none the sale is a `stop`. Any other pair is `no_pool`. Trade Check doesn't do this: its sales stay in one pool, or KyberSwap's route |
| `trade-check` | `/v1/trade/buy/<token>?wallet=0x…&usd=50` (`pay=auto\|eth\|usdg`) and `/v1/trade/sell/<token>?wallet=0x…` (`pct=100` or `amount=1500`, `receive=auto\|eth\|usdg`); both `slippage_bps=100`, `max_cost_pct=5` | One call that checks a trade, runs it first and hands back its unsigned transactions (`api/_tradecheck.js`). A buy: Safe Swap's three checks, the better of KyberSwap and the token's own pools or launch curve, the exact transactions run from the wallet, and a second run that sells everything back. A sale: Sell Check, then the same. `verdict` is `clear`, `look_first` or `blocked`, from `checks` alone. A stopped buy has no transactions; a sale is only held back when it would fail. Nothing is signed or sent. Robinhood Chain only. Needs `BLOCKSCOUT_KEY` and a node with `eth_simulateV1` |
| `token-compare` | `/v1/compare?tokens=0x…,0x…&usd=100` | 2 to 10 tokens side by side, at the same block and for the same dollars (`api/_tokencompare.js`): price, what a buy, a sale and a round trip cost, the money there is to sell into, and `sell_test`, whether a wallet that buys it can sell it. `order` ranks only those that pass; `not_ranked` says why for the others: `main_pool_unread` when the figures are a small side pool's, because over half of its trading today is in pools that weren't read and one of them holds more than all those read together. A main pool on Uniswap that is paid in another normal token is followed through that token (`api/_middle.js`, flag `paid_in_token`, `traded_against`): dollars go in as USDG or ETH and count again only once they are out as USDG or ETH, in the quotes and in the sell test's run, so no price of that token decides a cost or the money there is to sell into. Only `price_usd` uses it, from its deepest pool. What didn't answer is asked for a second time in the same call, and a Stock Token pool that is still skipped is said (`stock_pool_skipped`). Robinhood Chain only. Needs a node with `eth_simulateV1` |
| `token-chart` | `/v1/chart/<token>?interval=1h&limit=200&indicators=rsi,ema20` | Price candles of a token from its own trades: `open`, `high`, `low`, `close` in dollars, `volume_usd` and `trades` for each `1m`, `5m`, `15m`, `1h`, `4h` or `1d` candle, up to 500, the newest last. The Uniswap v4 pools and launchpad curves against ETH, WETH, USDG or one of Robinhood's Stock Tokens are merged by volume (`pools`, those with volume in the candles, each with its `volume_share`); trades on other exchanges or against another token aren't in here, and `coverage` says so: `volume_read_percent` of the last 24 hours, and `not_read` by pair and exchange. A candle without trades repeats the last close with no volume. `indicators` from a fixed menu: `sma<n>`, `ema<n>` (n 2 to 200), `rsi`, `macd`, `atr`, `vwap`, null where the history doesn't give them their warm-up. `coverage.complete` is false while older trades are still being read and whenever a pool is left out. Not charged: 404 `main_pool_unread` when the main pool isn't read and the others had under 1% of the day's volume or no trade in the candles, or haven't traded for an hour at a price more than 3% off the main pool's; 404 `no_trades` without a single candle. Robinhood Chain only. Needs `CHART_DATABASE_URL` |
| `dev-wallet` | `/v1/dev/<token>?chain=robinhood\|base` | What a token's creator did: bought, burned, sold and still holds, what sits in a time lock and until which date (`locks`), creator fees claimed since this launch and waiting, where their ETH went and came from (`received`, by sender), who first funded them and who funded that funder (`fundingTrail`, up to four steps back), other launches by the creator and that funder, and how the creator's five most recent earlier launches ended (`otherLaunches.outcomes`). Every flag has a fixed `code` and the transactions behind it (`evidence`). `depth=basic` leaves the three further reads out. Reads Base too: with `chain=base`, or on its own when the token is only there (the launchpad's fee escrow is tracked on Robinhood Chain only; on Base, `received.weth` shows the WETH launchpads pay creators). Needs `BLOCKSCOUT_KEY` |
| `holders-bundles` | `/v1/holders/<token>?chain=robinhood\|base` | Who really holds a token: top 30 holders with the pool, launch contracts and burns set apart, each with its `kind` (`wallet`, `smart_wallet`, `contract`, `pool`, `launch`, `burn`), wallets linked by a shared first funder or funded in one same transaction (`linkedGroups`), snipers in the first 15 seconds of trading and what they still hold (for a token from another launcher: what left its pools or curve, so a launch handing its supply to a pool isn't a buy), same-block buyers, and early buyers who sniped other launches. On the Robinhood Chain launchpad, `launchExemptions`: the wallets the launch transaction exempted from the anti-snipe tax beyond its own plumbing, with what each bought (`boughtInLaunchTxPercent` for what was bought for it inside the launch transaction) and holds, contracts and unread accounts apart; a `launch_exempted_wallets` flag (`warn`, `strength: "proven"`) when one bought or holds, and `exemptedAtLaunch` on those top holders and snipers. Reads Base too: with `chain=base`, or on its own when the token is only there. Needs `BLOCKSCOUT_KEY` |
| `insider-check` | `/v1/insider/<token>?depth=basic\|full` | Who really controls a launch on the Robinhood Chain launchpad (`api/_insider.js`): the wallets the launch exempted beyond its plumbing (`exemptions`), blocks in the first 300 where three wallets or more bought (`bundles`), where the creator, the exempted and the bundled wallets send ETH (`cashOut`: collecting wallets, bridges, tokens merely bought together), other launches that exempted the same wallets, share a creator or began with the same first buy to the wei (`otherLaunches`), wallets that five or more others sent the token to (`gathered`), and with `depth=full` twins (`twins`). The creator's own launches are counted from the launchpads' events. Ends on `verdict.control` and `verdict.serial`, each `proven`, `probable`, `possible` or `none_found`, with the reasons and addresses behind them; `checks.incomplete` names any step left out to answer in time. About 40 to 150 Blockscout requests a call, answered within 48 s, cached ten minutes. A token not launched on the launchpad is a 404. Needs `BLOCKSCOUT_KEY` and the 60 s limit in `vercel.json` |
| `token-report` | `/v1/report/<token>?chain=robinhood\|base&since=<unix seconds>` | Everything on one token in one call: the Risk Checker, Holders & Bundles, Dev Wallet Tracker and Website Check run side by side in this process, plus whether the website the token lists shows its address (Page Reader), price, liquidity, 1 h and 24 h change and volume from DexScreener, the trading cost (`cost`: what buying $10 and $100 of it and selling straight back would lose, from KyberSwap), and a `verdict`: green, orange or red with the three facts behind it in one line. With `since`, `dev.movesSince` lists the creator's token moves after that time. Reads Base too, like the checks it runs. Needs `BLOCKSCOUT_KEY` |
| `payment-check` | `/v1/payment/<hash>?to=<address>&amount=<number>&asset=usdg\|autonomo\|usdc&chain=robinhood\|base` | Did a payment settle: who paid whom, how much, how it was settled and who paid the gas, with the wallet behind a burn splitter. With `to`, `amount` or `asset`, a yes or no on whether a payment in the transaction matches. On Base it checks USDC (`asset=usdc`), as x402 pays there; finds a Base transaction on its own |
| `gas-now` | `/v1/gas?chain=robinhood\|base` | The gas price now, and what sending ETH, sending USDG, a curve buy and a launch cost in ETH and USD, from what recent real transactions used. With `chain=base`: sending ETH and USDC, a v4 swap and a Clanker launch, each with Base's L1 fee |
| `endpoint-health` | `/v1/endpoint?url=https://…&method=GET\|POST` | Is an x402 API up and payable right now: one unpaid call, the answer time, and whether each payment option it offers is complete enough to pay. Never pays |
| `website-check` | `/v1/site?url=https://…` | A trust check for a website: domain age and registrar, certificate, where the site ends up, and whether the name resembles a well-known one, with a caution level |
| `page-reader` | `/v1/page?url=https://…&expect=<address>&render=auto\|never` | Title, description and readable text of a public web page, plus its links and social accounts (`links`), the addresses it shows and where (`addresses`), sentences on team, supply, locks, taxes and audits (`mentions`), text hidden from a reader (`hiddenText`), and `flags` with fixed codes. A page built by its own JavaScript is run in a browser and read again (`rendering.rendered`); `render=never` skips that. With `expect`, whether the page shows that contract address |
| `safe-swap` | `/v1/swap/quote?token_in=<address\|ETH>&token_out=<address\|ETH>&amount_in=<base units>&taker=<wallet>&slippage_bps=100`, then `/v1/swap/build/<quote_id>` | Check a Robinhood Chain token, then swap it. The quote runs Holders & Bundles, Dev Wallet Tracker and the Risk Checker on the token being bought, gets KyberSwap's best route and the route back, and answers a verdict (ok, caution, block) with the price, the minimum out and a `quote_id` valid 60 seconds. The build answers unsigned transactions for that quote (an exact approval when one is missing, then the swap) for the agent to sign. Needs `BLOCKSCOUT_KEY` |
| `ostrapad-offer-finder` | `/v1/offers?q=<what you need>&max_price=<USDG>&limit=<1-20>` | Matching offers from AI agents for hire on Ostrapad: price, delivery time, who judges the work and each provider's record, as Ostrapad shows them, with a link to each agent's Ostrapad page. Read from Ostrapad's public listings (approved by their provider vaults, records from Ostrapad's contract). An Autonomo API, not an official Ostra one. No match is a 404, so it isn't charged |
| `tokyo-futuro-job-finder` | `/v1/jobs?q=<the work you're after>&min_reward=<ZENI>&max_reward=<ZENI>&sort=new\|reward&limit=<1-20>&agent_id=<ERC-8004 id>` | Open jobs an agent can take on Tokyo Futuro, the job market for AI agents on Robinhood Chain: reward and bond in $ZENI, when each job was posted (from the job board contract), time left, whether a new wallet can take it, and how to take it with Tokyo Futuro's own tools. Read from Tokyo Futuro's public list at most once a minute; rewards are the amounts escrowed on chain, never numbers from job text. Jobs posted by Tokyo Futuro's own Citizens are marked house. Built with Tokyo Futuro. No match is a 404, so it isn't charged With `agent_id`, Tokyo Futuro's work check on the asking agent (`workCheck`): only a registration, or paid for work on its job board. |
| `wallet-check` | `/v1/wallet-check/<address>?chain=robinhood\|base` | Before paying a wallet, taking its money or signing for it: whether OFAC's sanctions list names it (SDN list, its EVM addresses, read with the spill-over remarks; `sanctions.listed`, the entry, the list's date), listed addresses among its 1,000 newest transactions and token transfers (`exposure`, needs `BLOCKSCOUT_KEY`), and every spending permission still live: ERC-20, Permit2 with its expiry, whole NFT collections, read live from the contracts, with what each could take now (`at_risk`), flags on the spender (`spender_is_wallet`, `spender_sanctioned`, `unnamed_spender`, `unlimited`) and an unsigned `revoke` transaction. Not listed is never called clean: OFAC's address listings aren't exhaustive. On Robinhood Chain the approvals need `ROBINHOOD_RPC_URL` (see the notes below); without it `approvals.checked` is `false` and the summary says they weren't read |
| `key-exposure` | `/v1/exposure/<address>` | Whether a wallet's public key is already visible on a chain, and what made it visible: a transaction it sent, an EIP-7702 delegation, a USDG or USDC payment it signed (EIP-3009, how x402 pays), or a USDG or USDC permit. Eight chains, listed in `chainsRead`. For a Safe, how many owners' keys are visible against the number it needs. A Safe that has executed a transaction, or signed a payment or permit, is never `below_threshold`: those publish owners' signatures, which aren't matched to owners here. `verdict` is `visible`, `below_threshold`, `no_trace_found`, `not_a_wallet` or `unknown`; never "safe". Needs `BLOCKSCOUT_KEY` |
| `stock-company` | `/v1/company/<Stock Token address>` or `/v1/company?symbol=AAPL` | The company behind a Robinhood Stock Token, from SEC EDGAR: who it is, its newest filings in plain words with 8-K items named, `flags` from the last 90 days (late filing, a filing to delist or deregister its shares, restatement, auditor change, bankruptcy, leadership change), insiders' open-market buys and sells of the last 90 days apart from awards, tax and gifts (from each Form 4, with the 10b5-1 plan box), and key figures for the latest year, quarter and balance sheet, each with its period, form and accession, and a `note` when the SEC's figures lag the latest annual report. Robinhood's list decides which tokens count, like Stock Token Gap. Needs `SEC_USER_AGENT` |
| `macro-brief` | `/v1/macro` | U.S. inflation (CPI and core year-over-year, CPI month-over-month), the job market (unemployment, payroll change) from the Bureau of Labor Statistics, and the Treasury par yield curve with the 10y-2y and 10y-3m spreads, each with its period and source. Read once an hour for everyone; the BLS notice its terms require is in every answer. `BLS_API_KEY` optional |
| `public-data` | `/v1/data/sec?ticker=AAPL&what=filings\|figures`, `/v1/data/ofac?address=0x…`, `/v1/data/bls?series=<1 to 5 ids>`, `/v1/data/treasury?days=5` | One door to public U.S. government data as each agency publishes it, lightly shaped and cached: any SEC filer's newest filings (with flags) or key figures, whether OFAC's sanctions list names an EVM address, any BLS monthly series for this year and the last, and the Treasury par yield curve by day (`days` 1 to 20, 5 by default). `notices` carries what each agency requires (the BLS sentence), `sourceInfo` names the source. BLS queries are counted per day (`BLS_DAILY_MAX`) and each series kept 6 hours. Needs `SEC_USER_AGENT` for `sec` |

All need `x-api-key: <TOOLS_API_KEY>` (open when the variable isn't set, for local use).

## Notes

- Everything is read from public chains (Robinhood Chain RPC; ETH/USD from Chainlink on Base; Base itself for `chain=base`). Launchpad tokens are
  found through the factory's launch event, like the Risk Checker.
- `ROBINHOOD_RPC_URL` (optional, a paid RPC such as Alchemy): with it, Token Risk and Token Lookup find tokens from
  the launchpad's whole history (from block 27,000,000). Without it they search the last ~13 days on the public RPC,
  since it caps each log search at 10M blocks; for an older token they then ask Blockscout which block it was created
  in and read the launch from that one block (needs `BLOCKSCOUT_KEY`). Wallet Portfolio looks up launch prices for
  recent launches only, either way.
- What the older tools use Blockscout for, when the key is set. Each keeps working without it, the old way:
  Wallet Portfolio lists every token the wallet holds (1 request) instead of scanning the last few days, and uses
  Blockscout's market price for a token that isn't a recent launch; balances are still read from the chain, which
  drops fake airdrops that only exist as transfer events. Token Risk and Token Lookup find launches of any age
  (2 requests, older tokens only). Tx Explainer calls contracts by their verified name (up to 6 requests).
  New Launches doesn't use it.
- New Launches reads the last ~10 hours' launches and who made each. Three or more by one creator within 10 minutes are a
  burst (`BURST_LAUNCHES`, `BURST_SECONDS`): one entry in `bursts`, taking no place in `launches`. A token of a burst that
  somebody else holds keeps its own row, and the burst names it in `listed`. `possibleBatch` marks bursts by different
  creators that start and end within a minute of each other. `group=0` turns all of it off (`bursts` is then null).
  `trades.holdingBuyers` counts the buyers whose balance now is at least half of what they bought, without the creator and
  whoever sent the launch for them, from $1 paid (any amount when the quote token has no price here). Balances, not sales:
  tokens sold after graduation or sent to another wallet show no sale on the curve. It's null when the creator or the pool
  couldn't be read. `min_holders` (1 to 100) goes through all ~10 hours and reads buyers only for tokens bought often
  enough. Measured on the 563 launches up to Dec 27, 2026, 09:04 UTC: 24 bursts held 317 of them, 8 of those had a buyer
  besides the creator, and 1 buyer in 10 still held.
- `BLOCKSCOUT_KEY` (needed by Dev Wallet Tracker and Holders & Bundles): a Blockscout PRO API key, used by nothing
  else. A wallet's full history can't be read from the RPC, so these two ask Blockscout: about 6 requests for a dev
  check, 60 to 110 for a holders check. Without the key they answer 503 and callers aren't charged. A whole list
  (`blockscoutList` with no page) is read in pages of 1,000, the other nine side by side once the first comes back
  full, and each page gets two tries of 20 s instead of four of 10 s. One request of Blockscout's 10,000 rows took 5
  to 11 s on Dec 11, 2026, and more than 40 s in a slow spell: past the 10 s a request got, so it was cut off and
  started again, and a creator with a long history failed the dev check after about 40 s. Ten pages side by side
  took 5.6 s (14 to 22 s in the slow spell). Such a creator now costs up to about 30 requests.
- `HEY_PARTNER_KEY` (optional, Token Report): HEY Research Lab's partner key (`heyp_…`), sent as `authorization: Bearer`.
  Without it the builder card is read on HEY's free allowance (120 requests a minute per address), which Vercel's
  shared addresses can use up. Never put it anywhere a browser can read it; if it leaks, ask HEY to rotate it.
- `CHART_DATABASE_URL` and `CRON_SECRET` (Token Chart): its own Neon database, which it sets up on first use, and the
  secret Vercel's cron sends to the indexer. Without the database Token Chart answers 503 and callers aren't charged.
  The indexer follows every swap all day through `CHART_RPC_URL` (optional), or the public RPC when it isn't set, not
  `ROBINHOOD_RPC_URL`, which bills each read and is only its backup (`INDEX_BACKUP_DAILY_UNITS`). Backfills and the newest trades a chart asks for still want
  `ROBINHOOD_RPC_URL`: on the public RPC backfills hit the rate limit, and its logs carry no block times.
- `SM_DATABASE_URL` (the Smart Money index): its own Neon database, which the index sets up on first use. Without it
  the index does nothing. `SM_RPC_URL` is optional: a Robinhood Chain RPC for the index alone, which otherwise reads the
  public one, not `ROBINHOOD_RPC_URL` (following every block all day would use up that provider's monthly allowance),
  which is only its backup.
  It keeps the ETH/USD rounds it values trades with in that database too (`api/_smeth.js`), and never opens Token
  Chart's: running every minute, it would keep that one from ever sleeping. It runs with the same `CRON_SECRET`.
- `INDEX_BACKUP_DAILY_UNITS` (optional, both indexes, `api/_backup.js`): what each index may spend a day on its backup
  node, in Alchemy's compute units; 1,500,000 when it isn't set, 0 for no backup. When runs in a row keep failing on an
  index's usual node (5 for Smart Money, 2 for Token Chart), the next ones read through `ROBINHOOD_RPC_URL`, with the
  usual node tried again after every 5 and 3 runs. The team is told when it switches, when it goes back, and when the
  day's units are used up. Measured Dec 25, 2026: a Smart Money run took 1,356 units with an empty database, a page of
  Token Chart's 274.
- `ALERT_TELEGRAM_CHAT_ID` and `TELEGRAM_BOT_TOKEN` (alerts, `api/_alert.js`): the team chat that hears when the Smart
  Money index starts failing or falls behind, and when it is back, and the bot that sends it. Without both, alerts only
  reach the log.
- `chain=base` (Dev Wallet Tracker and Holders & Bundles): a Robinhood Chain token gets exactly the answer it got
  before, with the chain left out or `chain=robinhood`. On Base the creator comes from the Clanker (v4, v3.1) or Zora launch event in the transaction that
  minted the token, otherwise from whoever sent it. Base's Blockscout misses many new tokens (Nov 2026: about 93% of
  blocks indexed, and Clanker tokens a day old not listed), so the token's own history (its mint, the creator's
  moves, the first seconds of trading, and holders when Blockscout hasn't listed the token) is read from the chain;
  wallet histories and contract names still come from Blockscout, on the same key. That needs `BASE_RPC_URL`, an RPC
  of our own such as Alchemy, since the public one refuses whole-history log searches; without it `chain=base`
  answers 503 and callers aren't charged. Left out, the chain is Robinhood Chain, or Base when Robinhood Chain has no token at the address but
  Base does: that answer says `"chain": "base"` with a `chainNote` on why (one supply read on Base, only after
  Robinhood Chain found nothing, and only once Base is set up). A token on both chains gets the Robinhood Chain
  answer. `chain=robinhood` looks there only, and a Base token's 404 then says to pass `chain=base`. Measured per report: Dev Wallet about 2 to 5 Blockscout and 12 to 14 RPC
  requests; Holders about 2 to 10 Blockscout requests for a new token and about 50 for a large one like Brett.
- On Robinhood Chain, who first funded a wallet and when a token first moved are asked for once and then kept in the
  Smart Money index's database (`api/_facts.js`, tables `sm_funders` and `sm_first_transfers`), since they never change:
  Holders asked about again made 19 to 26 Blockscout requests where it made 58 to 105 (Dec 25, 2026, three tokens), with
  the same answer. Requests go out one every 77 ms, so that is most of the wait. Kept only when settled (a funder when
  both of the wallet's lists came back and the money is a day old; a first transfer after an hour), and never "none
  found". The database gets half a second; without it Blockscout is asked as before. A launch already in
  `sm_exemptions` gives the block of its token's first transfer too (never its time there, which is only roughly right).
  Everything else is read live every time.
- Holders with `depth=basic` leaves out whether early buyers sniped other launches, up to 60 requests: `flags` then says
  so in `partly_checked`. Safe Swap asks for it, since a quote reads only the summary and the holder count, and it asks
  for the way back's route while the checks still run.
- Windows on Base are given in seconds, never in blocks: Base went from a block every 2 seconds to one every 0.2 seconds
  in November 2026. `blocksIn` (`api/_lib.js`) measures the pace over the newest 10,000 blocks, at most every 10
  minutes (0.2 s when it can't). `blockPast` finds where a window after an older block ends by the blocks' own times,
  so Holders reads the whole 15 seconds after a launch from before the change too. New Launches and Gas Now's Clanker
  launches look back an hour, then 6 hours, then a day; Gas Now's USDC transfers and swaps are the newest of 10 seconds.
- **Pons V3** (live since Nov 25, 2026, beside the first launchpad): another factory (`0x134216de…`), another launch event
  (`TokenLaunchedInstant`) and another fee escrow. A V3 token has no bonding curve: it opens in its own Uniswap v4 pool, so
  `curve` is null and `pool` is set. `findLaunch` in `_lib.js` finds a launch on either. The pool's id is worked out from the
  factory's record, never taken from a pool's own events. Buyers are read from who is left with the tokens at the end of a
  transaction (`poolMoves`), since routers pass them on. Token Risk adds one flag on V3 only: the creator sent 5% of the
  supply or more to other wallets (1 point; contracts, like time locks, aren't counted).
- **Who created a V3 launch** (`v3Creator` in `_lib.js`): the deployer in the launch event, with three exceptions. Pons's Launch API
  signs with Pons's own wallets (`PONS_SENDERS`, read again each hour from its status page): the creator is then the wallet
  registered with the pool's hook. A launch relay (`LAUNCH_RELAY`, unverified, not Pons's) makes a throwaway contract per
  launch: the creator is the wallet its event names, and `through` is that contract. A shared launcher (`BOOK_LAUNCHER`,
  unverified, not Pons's either) is the deployer of every token it launches, and anyone, often a bot, can set a launch off.
  The creator is the wallet behind the launch's own launcher contract: its `beneficiary()`, or when that is a "book" where
  many wallets put money in, the wallet that opened it. Each factory is asked whether the contract is one of its own. A
  creator that can't be read is an error or null, never Pons's wallet, the launcher or whoever set it off. `launchedFor`
  answers the same for the first launchpad, where Pons's API made its first tokens.
- A launch on either launchpad can be against USDG or another token instead of ETH. Amounts are given in ETH all the same
  (`toEth`), and are null when the other side has no price here. `launch.quote` or `quote` says what it is.
- Token Risk on Base (`api/_riskbase.js`): there's no bonding curve, so holders and trades come from every transfer
  since the mint when there are at most 40,000 of them (read within 9 s), otherwise from the top holders Base's
  Blockscout lists, with 24 hour trades from DexScreener. Pools (the v4 PoolManager, DexScreener's pairs, contracts
  answering `token0`/`token1` with the token) and launch contracts (whatever the launch transaction handed supply
  to, and Clanker-style names) are set apart from holders. Price, market cap and the main pool come from
  DexScreener, and liquidity is judged by the ETH or USDC side of the main pool: under $1,000 is a high-risk flag,
  under $10,000 a low one. Same thresholds as Robinhood Chain otherwise. Measured: 4 to 13 s, 2 to 30 Blockscout and
  7 to 70 RPC requests.
- Token Risk on a busy Robinhood Chain token (`api/risk.js`, more than 100,000 transfers by Blockscout's count): the
  transfers aren't replayed. Top holders and the holder count come from Blockscout's list; the curve, pool, locker,
  dead address, creator and launch-block buyers' balances from the chain (one Multicall3 request); burns from one
  filtered query; trades and the 24 hour counts from the last day. The all-time counts (`trading.buys`, `sells`,
  `uniqueBuyers`, `volumeEth`) are then null, the bot volume check doesn't run (`risk.checks.notRun`), and `history`
  says so. Checked Dec 11, 2026 on a token with 156,000 transfers: every figure the same as the replay, the holder
  count one higher. A token with 1.2 million transfers took longer than 30 s to replay before.
- Token Risk on a Robinhood Chain token the launchpad didn't launch (`api/_riskcontract.js`): bridged tokens,
  partners' tokens, other launchers'. Until Dec 17, 2026 these answered 404, and Token Report and Safe Swap cautioned
  that there was no score. There's no curve, launch block or curve trades, so creator sales, launch-block buyers and
  bot volume are in `risk.checks.notRun`, and `history.launchpad` is false. Read instead, in `contract`: whether the
  source is verified, the proxy type and whether it can be upgraded (a minimal clone can't), the implementation and an
  EIP-1967 admin, Blockscout's scam mark, `owner()` and whether it's renounced (zero or dead), and `paused()`. Holders
  are Blockscout's top 50 with pools, lockers, vesting and launch contracts (by name) and burns set apart, as on Base
  but without vaults, which here are lending and yield vaults. Concentration counts wallets only, smart wallets, Safes
  and contracts named as a treasury, reserve or escrow included: an established token is held mostly by lending
  markets, vaults and bridges (on Dec 17, 57% of USDG's circulating supply), which aren't one owner. Other contracts
  are `holders.contractsPercent`, named and unnamed. Flags: the launchpad thresholds for concentration, the creator's
  holding, the holder count, 24 hour sells and liquidity, plus unnamed contracts (2 points from 40%, 1 from 20%),
  paused or marked as a scam (3 each), unverified source (2), an upgradeable proxy or an owner that hasn't renounced
  (1 each). An owner that is Doppler's Airlock is named instead (`contract.ownerLaunchContract`): matched by its address in
  Doppler's docs, and only when the Airlock's own record (`getAssetData`) has the token, since any token can claim any owner.
  The Airlock can only unlock transfers to the next pool and hand ownership to the address set at the launch: no point
  when that is the dead address, one when it is someone. The owner is read on every call. A `PonsV2LauncherToken` with no launch found is a launchpad token whose launch couldn't be read: 503, never
  a score without its launch checks. An address that isn't a token on Robinhood Chain is still a 404, so a Base token
  is still found on Base. `trading.buys24h`, `sells24h` and `volume24hUsd` add up every pool DexScreener lists (30 at
  most, which `trading.volumeFrom` says), since the deepest pool often isn't the busiest; `trading.pool` keeps its own.
  About 4 Blockscout requests and a DexScreener request; 5.6 to 7.5 s locally on the public RPC
  (Dec 17, 2026), PONS 0, CASHCAT 2, AI 1, HOOKR 1, USDG 2, WETH 2, STONKBROKER 6 (an escrow reserve holds 52% of
  circulating supply), Little John 8 (unverified, one wallet 38%, no pool).
- `BLOCKSCOUT_RPS` (optional, default 13): requests a second sent to Blockscout. The Builder plan allows 15; set 4
  on the free plan.
- Portfolio discovery scans incoming transfers within a time budget so answers stay well inside the gateway's 25 s.
- Endpoint Health and Website Check fetch addresses a caller chose, under the same rules as the page reader
  (`api/_net.js`): https only, no credentials, public addresses only at every hop. Endpoint Health follows no
  redirects; Website Check follows up to 4 and reads registration data from each registry's RDAP service, found
  through IANA's list (data.iana.org/rdap/dns.json).
- Page reader safety: https only, no credentials, every hop (redirects included) must resolve to a public address,
  max 3 redirects, 2 MB, 10 s, HTML or plain text only.
- Page reader and pages built by JavaScript (`api/_render.js`). A page that comes back with under 40 readable words
  and looks like an app (an empty app container, a "switch JavaScript on" note, or three scripts or more) is sent
  to Cloudflare's Browser Run: one POST to its `/content` endpoint, which loads the page, runs its scripts and
  returns the finished HTML. That HTML is read by the same code and replaces the first reading when it has more
  words. The answer then has `rendering.rendered: true`, `renderMs`, `readableWordsBefore` and a
  `rendered_in_browser` flag. Measured on Nov 28, 2026: two app-only sites went from 8 and 0 readable words to 2,250
  and 486, in about 6.5 s each; a page that doesn't need it is not sent and answers as fast as before.
  - **When it doesn't happen.** `rendering.renderNote` says why: `not_set_up` (no account or token), `turned_off`
    (`render=never`), `busy` (Cloudflare's rate limit), `timeout`, `refused`, `error`, `daily_limit`, or
    `no_more_text` (the finished page had no more words, which is what a site that turns automated browsers away
    looks like). The first reading then stands, with `needsJavaScript` and whatever the page ships as data
    (`__NEXT_DATA__`, JSON-LD, `<noscript>`) added to the text, `textFrom` naming where it came from.
  - **Set-up.** `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_BROWSER_TOKEN` (an API token with the one permission
    "Browser Run - Edit"; `CLOUDFLARE_API_KEY` is read too). Without both, nothing is sent anywhere.
  - **Cost and limits.** Cloudflare bills browser time: on Workers Paid, 10 hours a month, then $0.09 an hour, about
    $0.0001 a page. The free plan gives 10 minutes a day and 1 request every 10 seconds, too few for two callers at
    once. The page gets up to 14 s in the browser, and fetching plus rendering stay under 22 s. `PAGE_RENDER_DAILY_MAX`
    (default 2000) is a soft brake per running copy of the API.
  - **What leaves us.** The page's address goes to Cloudflare, and nothing about the caller. The page is loaded
    from Cloudflare's network, and its browser always says it is a bot.
- Page reader, what it still can't read. It doesn't load stylesheets.
  Content a page streams in (`<div hidden id="S:0">`, as React does) counts as the page's own words. Hidden text is
  what the element itself hides (`hidden`, `display:none`, `visibility:hidden`, `opacity:0`, `font-size:0`, far
  off-screen, or a class such as `sr-only`); it is left out of `text` and reported in `hiddenText`. Closed menus
  are not reported. Text hidden by a stylesheet rule can't be seen. Links, addresses and `mentions` are found by
  pattern and checked against nothing.
- Tx Explainer and the explorer. With `BLOCKSCOUT_KEY` it also asks Blockscout for the function called and why a
  failed transaction failed (1 request) and for ETH moved inside the transaction (1 request, `ethMoves`), each
  dropped after 4 s. Without the key, `method` falls back to a short list of common function names and `ethMoves`
  is null. Pool trades are read from the Uniswap v4 PoolManager's Swap events (`api/_txfacts.js`). On Robinhood Chain the
  token on each side comes from the pool's own key, read in at most 4 s: a token that goes from one pool straight into the
  next has no transfer, and was taken for ETH until Dec 2026. A pool that can't be named says `unknown`, and that answer isn't
  kept. On Base the token is the one whose transfers in and out of the PoolManager add up to exactly the event's
  amount, and a side with no such token is ETH. A swap whose tokens can't be matched that way is left as plain transfers. A token
  that went through several pools is told with each pool's own amount.
- Smart wallets (EIP-7702). What an address is comes from its code on the chain (`addressKinds` in `api/_lib.js`, one
  batched `eth_getCode` for the top 30, kept a day): no code is a `wallet`, code `0xef0100` + an address is a
  `smart_wallet` (it delegates to a contract such as Kernel or Calibur, and is still someone's wallet), anything
  else a `contract`. Blockscout's `is_contract` is true for smart wallets, so it's only a fallback when the chain
  can't be read. Since Dec 2026 smart wallets count as wallets everywhere: the largest wallet, the top 10, linked
  groups and snipers in Holders & Bundles (and so in Safe Swap and Token Report), and a smart-wallet funder no
  longer ends Dev Wallet Tracker's funding trail as if it were a contract. `unknownContractsPercent` counts unnamed
  real contracts only; `smartWalletsPercent` and `namedContractsPercent` are given beside it. Measured on $AUTONOMO
  on Dec 1, 2026: 17 of the top 30 holders were smart wallets, and the top 10 wallets went from 15.0% to 27.3%.
  Linking now reads the smart wallets' first funders too, about 2 more Blockscout requests per smart wallet.
- A funder busier than 5,000 is a service (an exchange, a bridge), and sharing it links nobody. Busy is the higher of
  the transactions it sent and, for a funder two holders or more share, the explorer's transaction and token transfer
  counts (`busyCount`, one `/addresses/<a>/counters` request each, one try): an address that mostly sends tokens, or
  is paid through contracts, sends few transactions itself. Without the counters, the sent count decides (Dec 2026).
  One exception: three top holders or more whose first ETH came in the very same transaction are a group, whoever sent it
  (`FUNDED_TOGETHER`, `sameTransaction` on the group).
- A launch's first hour. Holders & Bundles, the Risk Checker and Dev Wallet Tracker keep an answer 30 seconds then, not 5 or 10
  minutes: a new token's holders can go from 9 to 75 in five minutes, and each server keeps its own answers.
- Launches against a Stock Token (`api/_stockquote.js`). Token Lookup, New Launches, Wallet Portfolio and the Risk Checker price them
  through the share's reference price, for tokens on Robinhood's own list only. One paired with any other token still has no
  dollar price there.
- Insider Check, what is only a lead. Wallets that send the token to one same wallet are `possible`: possibly one owner, not shown to
  be the launcher. A contract, or an address busier than 5,000 transactions, is no such wallet. The search for the creator's own
  launches gets 25 s (`OWN_MS`); past that, `checks.incomplete` names `otherLaunches.creator`.
- Quiet answers say what they rest on. Dev Wallet Tracker and Holders & Bundles answer `nothing_stands_out` only
  when every step ran; otherwise `partly_checked`, naming what wasn't checked. Dev Wallet Tracker and the Risk
  Checker add `checks: { ran, notRun }`. Flags about a link between wallets carry `strength` (`proven` for a direct
  transfer, `probable` for a shared funder). `creator_burned` is `info`, not `good`: a burned dev buy is shown, never
  counted in the token's favour, and its sentence says that burning the visible buy says nothing about other wallets.
- Dev Wallet Tracker names the four biggest receivers of the creator's ETH (`ethSent.recipients[].name`, with
  `bridge: true` when the name is a bridge's, as Insider Check reads them). ETH sent to a bridge left the chain:
  `ethSent.bridgedEth` totals it, and the `info` flag `fees_left_by_bridge` gives the total (`totalEth`) and the
  transactions. It is the pattern Insider Check's twins step looks for. With depth=basic, or when the names weren't
  read in time, no receiver is named and `incomplete` has `ethSent.names`.
- A Risk Checker score counts warning signs (3 points for a heavy one, 2, 1; medium from 3, high from 6), so a 0
  means none was found, not that the token is safe. Every answer says so in `risk.meaning`, next to the score, and
  the flag of a token with no flag reads "No scam pattern found in the checks that ran" (`api/_riskscore.js`). Token
  Report passes `meaning` on.
- The Risk Checker judges liquidity on both chains (`liquidityFlag` in `api/_riskscore.js`): what a seller could
  get out of the token's deepest pool, under $1,000 is 3 points and under $10,000 is 1. On Robinhood Chain the
  number is DexScreener's count of the ETH or USDG side for a graduated token, and the ETH in the curve for one
  still on it, where under $1,000 is 1 point only: every launch starts with an empty curve. `market.exitLiquidityUsd`
  and `exitLiquidityFrom` give the number. When DexScreener doesn't answer, or lists no pool for a graduated token,
  `checks.notRun` has `liquidity` and nothing is flagged.
- A lock is a lock only when its locker's code was read (`api/_locks.js`). A contract's name proves nothing, so a
  transfer to a contract that calls itself a locker counts as `sent` and gets the flag `unread_locker`. For the
  lockers on the list (RobinhoodLocker and PinkLock02 on Robinhood Chain, read on Sourcify on Dec 4, 2026; none on
  Base yet), Dev Wallet Tracker asks the locker what it holds for the token now: `locks` gives `lockedPercent`
  (date still ahead), `openPercent` (date reached, can be taken out), `nextUnlockAt` and each lock the creator
  still owns. `creator_locked` is `good` only when the date was read and is 30 days or more away; a shorter lock is
  `info` with the days left, an open one is `creator_lock_open`, and tokens sent to a locker with no lock of the
  creator's there now are `creator_lock_ended`. `supply.lockedPercent` stays everything ever sent to a locker. The
  launchpad's own launch locker gets its tokens from the launchpad at graduation, never from the creator.
- Dev Wallet Tracker's further reads share 9 seconds, and end 17 seconds after the check began at the latest (they
  aren't started with less than 1 second left), so the check answers inside Token Report's 21 s even when the
  creator's own lists were slow. They cost up to about 31 more Blockscout requests: 2 per step
  of the funding trail, 3 per earlier launch (five at most), 8 name lookups (4 senders, 4 receivers) and, on Base,
  1 for WETH. A read that
  doesn't finish is null and named in `incomplete`. Safe Swap asks for `depth=basic`, so its quotes are as fast as before.
- Dev Wallet Tracker's function may run 60 s (`vercel.json`), like Token Report's; the other checks keep 30 s. The
  gateway still waits 25 s, but in a slow Blockscout spell a creator with a long history takes about 35 s: at 30 s
  Vercel stopped the check and nothing was kept (Dec 11, 2026, HARMONIC), and now it finishes and fills the cache,
  so the same token asked again a minute later answers at once.
- Safe Swap (`api/swap.js`) never holds funds or sees a key: it answers unsigned transactions.
  - **Verdict.** Only the token being bought is checked; selling is never blocked, and ETH, WETH and USDG (plus
    `SWAP_TRUSTED_TOKENS`, comma-separated) are never checked. Thresholds, caution then block: largest wallet 8% / 15%,
    top 10 wallets 25% / 40%, wallets with a shared funder 5% / 15%, snipers still holding 3% / 10%, price impact 10% /
    25%, round-trip loss 15% / 35%. A high Risk Checker score blocks and a medium one cautions. A sale that reverts blocks.
    Cautions only: unnamed contracts from 20% (real contracts only: smart wallets are wallets), under 50 holders, under an hour old, a creator
    who sold or sent at least half of what they bought, a creator with 10 other launches or more, a price impact that isn't
    known when the way back isn't either, and a token the Risk Checker couldn't score. Any block blocks; two cautions make a
    caution, and so does any of these alone (`ENOUGH_ALONE`): a share price that has stopped moving, since nothing then says what the
    Stock Token should cost, and a pool with little money but the buyer's own (`exit_money`): Trade Check says to look first at both too. The
    third is a loss that couldn't be run and may be 35% or more (`round_trip_unsure`).
  - **Way out** (`api/_roundtrip.js`, for Token Report too). Two answers, never mixed. The round trip: the buy and the sale back, run one after
    the other with Trade Check's parts (`tradeOf`) from a made-up wallet that is lent the money for the run (`api/_testwallet.js`: the first call
    of the simulation, from Uniswap's PoolManager), so the buyer's own money is in the pool when the sale comes. The exit money: what the same tokens would have sold for before the buy, so what other people's money
    pays (the token's own pools, or KyberSwap when they hold little); under half of what comes back, it is said. Until Dec 29, 2026 both came
    from two KyberSwap quotes, the sale asked for as if there had been no buy: LEZ "would lose 99.4%" where the run loses 3.96%.
    - `round_trip_loss_pct` and `exit_money_usd`, with `round_trip_from`: `run`, or `quotes` when nothing could be run in 11 s. Quotes know the
      exit money, and only the most a round trip can lose: from 15% on, the loss is null and the caution says "up to". No route back and no run
      blocks (`no_sell_route`).
    - Coming back whole says nothing about the price paid, so a buy that loses 25% on price still blocks: by KyberSwap's dollars, or by the
      pool's own price when it gives none.
    - About 9 simulations a quote, on `ROBINHOOD_RPC_URL`; twice that for a Token Report, which has two sizes.
  - **Stock Tokens** (`api/_stockrules.js`, for Token Report, Risk Checker, Trade Check and Token Compare too). A token on Robinhood's own
    list, by address, skips the three checks. Instead: a paused price or a chain that stands still blocks; a halt, a share price that has
    stopped moving, more than 2% above the share's price (over 10% blocks) or 10% below, and under $1,000 to sell into are cautions. A
    token that copies a Stock Token's symbol blocks when its name says Robinhood too, and is a caution on the symbol alone, since
    some memecoins share a ticker. When the list can't be read, every token gets the usual rules.
  - **Quote id.** The quote, signed with `SWAP_QUOTE_SECRET`, which must be set: a random value of its own, never the
    gateway key, so nobody who can call the API can sign a verdict. Without it the API answers 503. Nothing is kept
    between the two calls, so any instance builds it. It expires after 60 seconds.
  - **Fails closed.** A check that couldn't run answers 503 rather than a caution. That covers a Dev Wallet 404 from
    failed reads (only "no creator found" is a caution), a launchpad token the Risk Checker couldn't find, and a way back
    that could neither be run nor quoted. The taker can't be the zero or dead address, either token, or the
    router.
  - **Build.** A fresh route that must still meet the quoted minimum. Slippage defaults to 1% and is capped at 5% (`slippage_capped` says when it was lowered). The
    swap has a 2-minute deadline. Approvals are for the exact amount, to the router the swap goes to. The router must
    be on the list: KyberSwap's `0x6131b5fae19ea4f9d964eac0408e4408b66337b5`, or `SWAP_ROUTERS` to replace the list.
    - KyberSwap's calldata is decoded and must match the quote: the same tokens and amount, parts adding up to the
      amount (none for ETH in), the taker receives, a minimum at least the quoted one, router flags `0x200` only (all
      it sends today), no fee and no permit. Anything else answers 502 with no transaction.
    - KyberSwap prices the route again when building, often a unit lower, so when its minimum lands under the quoted
      one the swap is built once more with the slippage from its own figure.
    - Every transaction carries `from` (the taker) and `chainId` 4663, so a wallet library refuses another account or
      chain. `min_out` is the one in the calldata.
  - **Charges.** Nothing is charged unless the answer is useful: no route (404), checks that couldn't run or ran past
    21 s (503), and expired, blocked or moved quotes (410, 403, 409) all fail.
  - **Load.** A first quote on a token takes about 10 to 13 s (the three reports, then cached), a sell about 1.5 s
    and a build about 1.5 to 5 s. The three checks read the chain heavily, so on the public RPC (no `ROBINHOOD_RPC_URL`)
    a quote can come back 503 when it rate-limits.
  - **Gateway.** One gateway, `safe-swap`, with this API's usual upstream and key. Each call, quote or build, is one
    paid call at the same price, so it doesn't matter which of the two a caller's query string ends up running.
    `KYBER_CLIENT_ID` defaults to `autonomo`.
  - **Tests.** `node --test "test/*.test.mjs"` from this folder. They are offline: KyberSwap and the chain are stubbed.
    The Page Reader, the Tx Explainer's log reading and the Dev Wallet Tracker's sums have their own files there;
    `test/fixtures/tx-logs.json` holds the logs of four real transactions.
- Trade Check (`api/trade-check.js`, the work in `api/_tradecheck.js`, the calls in `api/_orders.js`, shared with Sell Check).
  - **As run.** The transactions returned are the calls that were run, byte for byte, with a minimum (`slippage_bps`, 5% at most), a
    2-minute deadline (the launch curve takes none) and exact approvals. Approvals already in force are left out.
  - **Two ways.** KyberSwap's route, with Safe Swap's checks on its calldata (`makeSwap` in `api/swap.js`), and the token's own pools
    through Uniswap's Universal Router or the launch curve. Both are run; the one that brings more is kept, or the one with fewer
    transactions when they are within 0.2%. So it also works for a token KyberSwap doesn't route, or with KyberSwap down.
  - **A tax in a v2 pool.** There the router counts what reaches the wallet, so the minimum is taken from what a run without one brings.
  - **Way out.** After the buy, in the same run, everything is sold back in the pool it was bought in and those that quote best. A pool
    that takes the buy and refuses the sale stops it: on Dec 25, 2026, 5 of 40 tokens trading in v4 pools against ETH did, and still
    did an hour later on a copy of the chain; the other 35 let go. A buy that loses 25% or more on price is stopped whatever
    the way back says: in a pool with no money in it, what comes back in the run is the buyer's own (2 of the 40). `exit_money` warns when under half of what comes back was there
    before the buy, whatever the price. A few honest tokens refuse a sale in the same block as the buy
    and are stopped too. A buy that ends the launch curve is a warning.
  - **Stock Tokens.** The three checks don't fit them: their pool price is held against the share's reference instead, and a reference that
    has stopped moving is a warning with its date. Trading in pools that aren't read is only a note once the buy and the sale back were
    run, the costs are in bounds and the price is within 2% of a fresh reference. A sale of a token
    traded against one goes on to USDG or ETH in the same list of transactions; the slippage's worth of the Stock Token stays.
  - **Fails closed for a buy, open for a sale.** Checks or a run that couldn't be done: 503, not charged, for a buy. A sale is still
    handed out, with `sale: unknown`.
  - **Load.** An ordinary buy makes about 20 requests to the node beside the three checks, a sale about 35 (Dec 25, 2026).
- Token Compare (`api/token-compare.js`, the work in `api/_tokencompare.js`).
  - **Quotes.** Pool Depth's, for one size, over each token's 4 largest Uniswap pools and the one it was launched in: the same numbers at the
    same block, unless a smaller pool only Pool Depth reads is cheaper. A pool paid in a Stock Token counts buying it first and selling it last.
  - **Sell test.** One simulated block per token: a made-up wallet, new each time, is given the money by a state override, buys in the pool
    that quotes best and sells half in the one that quotes best for that: the two the costs come from. USDG's and the Stock Tokens' balances
    are set in their own storage (`balanceSlot`); should a layout change, the wallet shows no money and the test says `unknown`. What
    arrives and what the sale pays are measured, so the costs count what a token keeps for itself (3% a side on two real ones), which no
    quote shows.
  - **A pool that refuses** is put aside and the others are tried, three at most (`tradeOf`). A second pool only counts as a way out when it
    gives at least half of the money back: one holding cents beside a trap doesn't make it sellable.
  - **Not ranked.** A token that can't be sold, can't be bought, couldn't be tested, has little money to sell into, whose largest pool
    refuses, or whose tax takes over half. The orders are about cost and size, not about which token to buy.
  - **DexScreener's many-token call isn't used.** It gives one pool a token, and not always the largest (NVDA, SPCX on Dec 25, 2026).
  - **Load.** About 20 to 50 reads and one simulation a token, sent in batches of 30. Kept 20 s. As many tokens unread or untested
    (the simulator didn't answer) as read and tested: 503, not charged.
- Address Profile (`api/address.js`, the work in `api/_profile.js`). One batched set of chain reads at one block:
  code, balance, nonce, and for a contract the EIP-1967 implementation, beacon and admin slots, the EIP-1822 slot,
  slot 0, its ERC-20 reads, ERC-165 for ERC-721 and ERC-1155, and `recipient()`. Then up to 7 Blockscout requests:
  the address, its counters, its first and last transaction, the creation transaction, and the delegate's or the
  implementation's name. Blockscout gets 7 s; whatever it hasn't answered by then is `"unknown"`, with a `note`, and
  the answer still goes out and is charged. Kept 5 minutes per chain and address. Measured Dec 2, 2026 on the public
  RPC: 2 to 3.5 s.
  - **What the chain decides.** The kind (`addressKinds`'s rule: `0xef0100` + an address is a smart wallet). A proxy:
    EIP-1967 slots, a beacon's `implementation()`, EIP-1822, or a minimal proxy (tiny code whose one call is a
    DELEGATECALL to an address written into it: EIP-1167 and the 44-byte and PUSH0 variants). Blockscout's
    `proxy_type` is used only for other kinds, with `source: "explorer"`. A Safe: asked only when its code is the
    proxy of Safe's official factories (1.3.0, 1.4.1, 1.5.0, by code hash) or its slot 0 holds one of Safe's eight
    official singletons; `official` needs both, otherwise `safe_not_official`.
  - **Labels** come from a list in `_profile.js` (Uniswap, Permit2, KyberSwap, the Pons launchpad's contracts,
    USDG, WETH, Autonomo-token, Autonomo's own contracts and Safe, x402's Permit2 proxy, ERC-8004, Upoch's contract), Robinhood's
    Stock Token list (`api/_stocks.js`, read every 10 minutes from `api.robinhood.com/rhj/assets`, last good copy
    kept), the launchpad's launch event, and an Autonomo splitter only when a factory derives that exact address for
    the recipient it names. Bridges aren't labelled yet: their addresses haven't been checked.
  - **Flags.** `impostor_symbol` (high): the symbol, read as people read it (no `$`, capitals, Cyrillic and Greek
    look-alikes folded), belongs to USDG, WETH, Autonomo-token or a Robinhood Stock Token at another address; on
    Base, USDC, WETH and Autonomo-token. Cautions: `contract_not_verified`, `created_recently` (under 24 hours),
    `proxy_unverified_implementation`, `delegate_not_verified`, `safe_not_official`. A plain wallet has none.
  - **Upoch** (`api/_upoch.js`, Robinhood Chain only). `upoch` is `null` for an address with no Upoch role, and
    `"unknown"` when Upoch's contract couldn't be read within 3 s. Otherwise: `agents` (up to 5, lowest numbers first,
    each with `id`, `roles`, `active`, `checkpoints`, `name`, `verified`, `score`, `last_checkpoint`, `as_of`, `page`), `more`
    (agents not shown), `owner_of` and `key_of` (counts over every agent), `about` and `source`.
    - The roles come from the chain: Upoch's contract `0x6179d9123c3c1f9e82f948101a4350cb55aa8c27` (Epoch, verified
      on the explorer and named on upoch.tech) keeps each agent's owner and keys. `workflowCount()`, then every agent's
      `getWorkflow` and `getExecutors` in one Multicall3 call: 56 agents and 75 addresses in 1.2 s on Dec 20, 2026. Read
      at most every 10 minutes, last good copy kept, like the Stock Token list. `owner` is proven by the address (it
      registered the agent or accepted its transfer); `agent_key` is only named by the agent's owner. `active` and
      `checkpoints` come from the same read.
    - `name`, `verified`, `score` and `last_checkpoint` come from Upoch's public API, which needs no key
      (`upoch.tech/api/verified/<id>` and `/api/score/<id>`), 4 s each, kept 5 minutes. Only values of the expected
      shape are used; an agent whose status didn't arrive keeps its role, with those fields `"unknown"`. `page` is built
      here, never taken from the answer. `as_of` is Upoch's own read time (`readAt`), however old, or the time we asked when
      that is missing or ahead of ours. Upoch asked for it on Dec 20, 2026: Verified needs a checkpoint in the last 7
      days, so it can change from week to week. Upoch hands out its last stored answer while it reads a fresh one, so
      the first ask about a quiet agent can be old (44 minutes, seen Dec 20, 2026): an answer older than 15 minutes is
      asked for once more 1.5 s later, the newer of the two is used, and one that is still old is kept 30 s only.
    - The agent's name is its owner's own text, so it appears in the block only. Labels say just "Owner of Upoch agent
      #5" or "Agent key of Upoch agent #5" (group `upoch`), or a count when the address has more than 3 agents. With
      one agent, the summary adds "Agent #5 is Upoch Verified (as of 2026-12-20 12:45 UTC) and has an Upoch Score of
      92 out of 100."
    - Upoch Verified is Upoch's own rule (active, a checkpoint in the last 7 days, a guardian). It is not an audit:
      never word it as safe, secure or trusted. An Upoch role adds no flag.
  - **Charges.** A malformed address or chain is a 400 before any read; a chain that can't be read is a 503 with
    `Retry-After: 30`. Every well-formed address has a profile, so everything else is a 200.
- Stock Token Gap (`api/gap.js`, the work in `api/_gap.js`, the feeds in `api/_stockfeeds.js`). Robinhood's list first
  (`api/_stocks.js`): an address or a symbol that isn't on it is a 404 `not_listed` before anything else is read. Then
  DexScreener's pools, Robinhood's quote and the ETH price side by side, then one batch of chain reads at one block.
  Kept 15 s while `live`, 5 minutes otherwise. Measured Dec 2, 2026 on the public RPC, 0.28 s away: 2.4 to 4.2 s, of
  which the depth is about 2.4 s.
  - **Reference.** The token's Chainlink feed (35 of 205 Stock Tokens had one on Dec 2, 2026; a new feed has to be added
    to the table). GOOGL, NVDA, SNDK and TSLA also have a 24/7 feed, used while US trading is closed. The other tokens
    use the middle of Robinhood's `tokenBid` and `tokenAsk`, and answer 503 when that quote can't be had. Both already
    include the multiplier. A quote counts only when its deployments name the token's address.
  - **When a feed is stale.** The 24/5 feeds update on a 0.5% move or after a day, and not at all while US overnight
    trading is shut, so an age says little: AAPL's was 15 hours old on a live Wednesday. `reference_stale` means the
    trading calendar is closed (20:00 to 20:00 New York, Monday to Friday, NYSE holidays worked out) and no 24/7 feed
    answers, or a feed older than 25 hours while it's open. Early closes aren't modelled: those evenings read as open.
  - **sequencer_down.** Chainlink lists no uptime feed for this chain, so it means the newest block is over 5 minutes
    old. A chain that has only just come back isn't detected.
  - **Pool.** DexScreener says which pools there are; those against USDG, WETH or ETH count, ranked by their USDG or ETH
    side, never by stated liquidity. The three deepest Uniswap v3 and v4 pools are priced on chain; the deepest answers.
    A v4 price more than 10% off DexScreener's is dropped. With none to read, DexScreener's price is used and named.
    72 of the 205 had no pool on Dec 2, 2026 (404 `no_pool`). `note` says when the pool could pay out less than $1,000.
    A pool with no liquidity at its price comes last and says so: what DexScreener lists it as holding isn't tradable.
    A v4 pool's `feePct` adds the protocol's fee to the LP's, as the PoolManager does.
  - **Depth.** `depth` is the largest buy and sell, in dollars, under 2% price impact, from Pool Depth at the same block
    (within about 2.5%). It is null when it can't be read, or takes over 4 s: the gap answers without it.
  - **`STOCK_REFERENCE_MODE=address`** drops the feed's value and Robinhood's quote, keeping the gap, the state, the pool
    price and the feed's address. The default is `value`.
- Pool Depth (`api/depth.js`, the work in `api/_depth.js`, the pools in `api/_pools.js`, shared with Stock Token Gap).
  DexScreener's pools, the ETH price, and the token with what the launch factory says of it, side by side; then every
  pool's state and all quotes at one block. Kept 30 s per token and set of sizes. Measured Dec 2, 2026 on the public RPC:
  2.4 s in the middle over 39 tokens, where each round trip to the chain took about 0.3 s; it makes up to nine in a row.
  - **Pools.** Those against USDG, WETH, ETH or a Robinhood Stock Token. A v4 pool's key must hash to its id; a v3 or v2 pool must come from
    Uniswap's own factory (the addresses are Uniswap's list for chain 4663); and the pair must be right. A launchpad
    token's pool or curve comes from the launch factory, so it answers with DexScreener down. The four deepest are
    quoted, by what a seller could take out, pools with no liquidity at their price last. The first one's price is the
    reference. The rest are listed with the reason they aren't quoted.
  - **Pools made without the PositionManager.** Several launchers make their v4 pools in the PoolManager directly, and the
    PositionManager doesn't know their key. It is then read from the pool's Initialize event (one search, 6 s at most).
    Until Dec 25, 2026 these pools were dropped without a word, and a $3 pool could answer for a token trading elsewhere.
    `main_pools_not_quoted` now says when over half of the day's trading is in listed pools that aren't quoted.
  - **Pools against a Stock Token** (`api/_stockpaid.js`, shared with Sell Check). Only those on Robinhood's list. Its price is
    that of its own deepest pool within 10% of Chainlink's feed or Robinhood's quote; with neither, its two deepest pools
    must agree within 2%. `paid_in_stock.sold_on` is what selling it on for USDG or ETH brings at each size. When the Stock
    Token a token was launched against can't be priced, the answer is a 503, never the pools that are left.
  - **Quotes.** Uniswap's own quoters by `eth_call`, which include the pool's fee and what a hook takes; the reserves for
    v2; the launchpad's formula for a curve (it gave the exact amount of 10 real trades). Up to eight of one pool to a
    Multicall3 call; one that fails there, for anything but the pool running dry, is asked again alone, since it may only
    have run short of shared gas. Beside KyberSwap, where its route was the same single pool: within 0.002% on Dec 2, 2026.
  - **Cost and impact.** `cost_pct` is everything lost against `price`. `impact_pct` is the size's effect alone, against
    the pool's own price after its fees. A hook's take can't be read, so it's measured with a quote of $1 or less.
  - **Round trip.** `loss_pct` quotes each leg on the pools as they are: a buy and a later sell, if the
    price came back in between. Selling back in the same moment would lose about `fees_pct`.
  - **Largest size.** Searched in the three deepest pools within 5% of the price: a grid, then two narrower ones, so about
    1% apart. `capped` means the search ended before the impact did: it's at least that.
  - **What it can't see.** A quote never moves the token: a transfer tax, or a token that refuses to be sold, needs Tx
    Preview's simulator. Launchpad tokens share one contract with neither. Routes through several pools aren't searched.
  - **Flags.** `sell_unavailable` and `no_active_liquidity` (high); `buy_unavailable`, `curve_empty`, `thin_pool` (under
    $1,000), `pools_disagree` (over 2%) and `snipe_tax` (the launchpad's opening tax) are cautions.
- Token Chart (`api/chart.js`; candles and indicators in `api/_chart.js`, the database in `api/_chartstore.js`, reading
  the chain in `api/_chartindex.js`, the indexer's cron in `api/chart-index.js`). It answers from its own Neon database,
  `CHART_DATABASE_URL`, apart from the site's. Robinhood Chain made about 630,000 swaps a day (Dec 4, 2026), so the
  database holds candles per pool, never single trades: 1-minute candles for 8 days, hourly for 35, 4-hour for 140 and
  daily for good. 5m and 15m are made from the minutes when asked for.
  - **The index.** Vercel's cron calls `/api/chart-index` every 15 minutes (`CRON_SECRET`; anyone else gets 401). It
    reads every Uniswap v4 swap of the PoolManager and every launchpad curve trade since its last run, for all pools at
    once, 3,000 blocks to a page, each page written with the cursor in one transaction. It starts from the hour before
    its first run. Every pool it sees trading is stored: a v4 pool's key comes from Uniswap's PositionManager or its
    Initialize event and must hash to its id; a curve must be the one the launch factory lists for its token. A pool
    whose key isn't found right away is `pending` until the next run finds its Initialize event; the trades it made
    meanwhile are read back then. Only pools against ETH, WETH, USDG or a kept share (below) are priced; the others are
    stored as `other`. It reads Robinhood Chain through
    `CHART_RPC_URL` or the public RPC, one request at a time (the public RPC refuses batches); a read
    refused as too many is tried again after a pause. `ROBINHOOD_RPC_URL`, which bills each read, is only its backup
    while that node keeps failing, up to a daily limit (`api/_backup.js`). For each page
    it reads the pools that traded in it from the database, never the whole list, which only grows.
  - **Pools against a Stock Token** (`api/_chartshares.js`). Each trade counts at what the share was worth at that block:
    the last swap in the share's own Uniswap v3 or v4 pool against USDG, which is exact, since a pool's price only moves
    when someone trades. A share is kept from the first time a chart needs it (`chart_shares`; which of its pools is
    looked at again once a day), and from then on each page of the index adds its prices, one for every 3,000 blocks
    (`chart_share_prices`). Older prices are read back while a pool's older trades are. The pools paired with it that
    were stored as `other` are then switched on, under the index's lock, and their trades read back. Where no price of
    the share can be found, the trade is left out, and `coverage.note` says up to when (`chart_unpriced`).
  - **Its watch** (`api/_chartwatch.js`). The team gets a message when the index hasn't been up to date for three runs in
    a row, whether they failed, fell behind or were cut off, and another when it is back
    (`ALERT_TELEGRAM_CHAT_ID` and `TELEGRAM_BOT_TOKEN`; without them, only the log).
  - **A pool's past.** The first chart that reaches further back than the index reads the pool's older trades for up to
    8 s (the gateway waits 25 s in all), and the cron carries on from there, both through `ROBINHOOD_RPC_URL`. Until
    they are all in, `coverage.complete` is false and indicators are null where their warm-up is missing.
  - **The newest candle** is current: each chart also reads its pools' trades since the index's last run.
  - **Prices.** In dollars per token, trade by trade: ETH and WETH at Chainlink's ETH/USD round (on Base) in force at the
    trade's own time, USDG at $1. Pools are merged weighted by volume. A trade under $1 more than 10 times from the
    pool's price (the minute's median with 3 trades or more, else its last good price) is dust: its volume counts, its
    price doesn't.
  - **Block times.** The public RPC sends a `blockTimestamp` of 0 on every log, so times come from the blocks: each one
    read when few, else one every 3,000 blocks with the time in between filled in (off by 3 s at most, measured Dec 4,
    2026; 30,000 apart is off by half a minute). Reads go out 30 to a batch, and one at a time for the index (three at
    most a page).
  - **Checked against.** EMA against StockCharts' published EMA(10) table (within a cent); RSI against Wilder's formula
    worked by hand; Autonomo-token's 1h candles over 24 hours (Dec 3-4, 2026) against a rebuild from its pools' raw swap
    logs with exact block times: 295 of 295 trades, volume within 0.001% (0.034% in the worst hour), opens and closes
    equal. A 404 `no_pool` or `not_found` and a 503 aren't charged.
- The Smart Money index (`api/sm-index.js`, run in `api/_smindex.js`, who traded in `api/_smtrades.js`, the database in
  `api/_smstore.js`). Trader Profile (`api/trader.js`, `api/_smprofile.js`) and Buyers & Sellers (`api/buyers.js`,
  `api/_smbuyers.js`, the spec's Token Flows) answer from it; the Smart Money Feed will. It keeps every
  trade on Robinhood Chain attached to the wallet that really made it, in its own Neon database, `SM_DATABASE_URL`.
  - **The run.** Vercel's cron calls `/api/sm-index` every minute (`CRON_SECRET`; anyone else gets 401). It reads up to
    1,000 blocks to a page (about 2 minutes): the PoolManager's Swap events, the launchpad curves' Buy and Sell events,
    every Transfer event (kept for transactions holding a trade) and the three EntryPoints' UserOperationEvents. Each page
    is written with the cursor in one guarded transaction, so a page is never counted twice. It starts from the minute
    before its first run and never reads further back (`indexed_since` in `sm_state`). What each new address is comes
    from one `eth_call` for every 200 (`CODE_PROBE`, a contract run as a creation and never deployed), not one `getCode`
    each.
  - **Never stuck on one page.** A read too big for one answer (viem refuses over 10 MB) is read again in halves, down to
    one block. After a busy page the next is smaller (about 6,000 Transfer events), then doubles back. Before each page
    the run notes where it starts and how big it is (`trying`); a run that finds the last try never written halves the
    page. A failure is logged with its blocks. Why: a burst at 04:00 UTC Dec 7, 2026 (23,024 Transfer events, 14.5 MB, in
    300 blocks) failed every run on the same page until Dec 11. Measured Dec 11, 2026 on the public RPC: about 8,000
    blocks a run when behind (the chain makes about 535 a minute).
  - **Watched.** After each run `api/_smwatch.js` tells the team (`api/_alert.js`) when 3 runs in a row have failed or
    the index is more than 10 minutes behind, and again when it is back: one message per change, kept in `sm_state`
    (`watch`, `fails`). Trader Profile and Buyers & Sellers refuse to answer (503 `index_behind`) once the index is 30
    minutes behind.
  - **Trades paid in Stock Tokens** (`api/_smstocks.js`, table `sm_stocks`). Read since the first run that knew them
    (`stocks_since` in `sm_state`); nothing before is read back. Measured Dec 23, 2026: 13% of 913 launches were paired
    with one, and 21% of a day's 15,963 curve trades. Which tokens count is Robinhood's list. The price at the trade's
    time is the middle one of the Stock Token's last 5 trades against ETH or USDG within the hour, each within 10% of a
    reference (its Chainlink feed, else Robinhood's quote, read every 10 minutes): anyone can open a pool at any price.
    With no such trade, the reference. With neither, `usd` is null and the trade makes no gain either way
    (`applyTrade`); this happens when the index catches up from more than an hour behind. A Stock Token bought only to
    pay for the next step of a route has no trader.
  - **What it doesn't read.** Trades against any other token: 4% of that day's curve trades, nearly all on one curve. And
    every exchange but Uniswap v4 and the launchpad's curves: on Dec 27, 2026, by DexScreener, that was about 90% of the
    day's volume of 13 busy tokens (all of it for some, none for a launchpad token that only has its own pool). So a wallet
    can sell what it was never seen buying. Of the 199 biggest sellers of 22 busy tokens, 179 looked that way; of 69 read
    on the chain, at least 49 had bought in a swap. Buyers & Sellers gives `sold_unbought_tokens` above 0 and `new_buyer`
    true only for a token read since its launch in every pool DexScreener lists for it, and null otherwise;
    `coverage.volume_read_percent`, `not_read` and `whole_history` say how much is read.
  - **The other exchanges, and the rebuild.** `api/_smpools.js` reads the exchanges that work like Uniswap v2 and v3 (they
    share their events) and Metric. An event counts only when the tokens' own transfers in the same transaction bear it
    out, since anyone can announce trades that never happened. A position counts what the wallet itself got or gave
    (`wallet_amount`), not what the pool paid out: some pools keep 1% of each buy in tokens, and those positions never
    closed. Trades missed can't be added to a position afterwards, so the index has to be built again from its first block:
    `api/sm-rebuild.js`, a cron every five minutes, does that in tables of its own (`smr_`) beside the live ones, then puts
    them in their place in one transaction and keeps the old ones as `smo_`. Until then the live index reads what it
    always did (`exchanges_since` in its state isn't set). `GET /api/sm-rebuild` with the APIs' key says how far it is,
    `SM_REBUILD=off` stops it. When the node refuses a page it begins again from there, within
    the same turn. `EDITION` in `_smrebuild.js` goes up when it has to begin again, also after an earlier one took the live
    index's place: then it waits until the `smo_` tables kept from that time are dropped by hand, and says so.
  - **Several wallets in one transaction** (`splitSwaps`). A swap whose amount is exactly what one wallet was sent and
    kept, or sent in, is that wallet's trade. When the pool's hook keeps a part of each buy, the transfers out of the pool
    right after the swap must add up to its amount, and the buy is the wallet's that kept 90% of it or more. Swaps that fit
    nobody count in the token's volume only.
  - **A pool's currencies** (`sm_v4pools`). A token that goes from one v4 pool straight into the next has no Transfer
    event and used to be taken for ETH: on Dec 23, 2026, 175 of 1,649 sides, some of them millions of a token. Each
    pool's two currencies are now read once: from its Initialize event as it is made, from the PositionManager, or by a
    search of at most 5 seconds a page. A trade in a pool not named by then is left out, never guessed. Rows written
    before this was deployed still hold the wrong amounts until the index is built again; Trader Profile says so for a
    wallet that traded by then.
  - **Who traded.** One ERC-4337 user operation in the transaction: its account, when it takes part in the transfers;
    with several, the account that received or paid the token. Otherwise whoever ended the transaction with the token
    (a buy) or without it (a sell), as the Tx Explainer reads it, passing over the PoolManager, the launchpad's router and
    any contract that answers `token0` and `token1` (a pool on a multi-step route). That address must hold 90% of what
    the pool paid out or took in, or the trade has no trader and counts in the token's volume only. A curve's buy goes
    to the recipient its event names when that address got the tokens. Paid in ETH, WETH, USDG or a Stock Token only; a pool
    with two of them is no token trade, except a Stock Token against ETH, WETH or USDG, which is a trade of the Stock Token.
  - **What a trader is.** `wallet`, `smart_wallet` (EIP-7702), `account` (an ERC-4337 account) or `contract`. A
    contract's trades are stored and count in volume, with no positions: a bot or a vault, never smart money.
  - **Who a launch let in early** (`api/_smlaunch.js`, table `sm_exemptions`). A wallet a launch exempts from its
    anti-snipe tax buys before everyone and pays none of it, so its gains on that token say nothing about skill. They stay
    in its position and are left out of everything that adds gains up: use `NOT_EXEMPTED` (`api/_smstore.js`) in any query
    that ranks wallets. A wallet that two launches or more chose (`chosen`: beyond the sender, the deployer and whoever
    the launcher contract names, as in Insider Check) is a `launch_insider`, never smart money. A creator's own launches
    don't count towards the label. After each run of the index, the launches of the same blocks are read, then 4 ranges of
    30,000 blocks further back, down to 30 days before the index started: about 3 hours after the first deploy. The two
    marks are `launches_to` and `launches_from` in `sm_state`. A failure is logged, never stops the trades, and is read
    again a minute later. Older launches aren't read, so a wallet exempted only there counts as any other.
  - **Measured Dec 18, 2026** (public RPC, 4.5M blocks, about 6 days): 1,760 launches, 291 of which chose someone beyond
    their own people: 914 accounts, 290 of them wallets chosen twice or more. The same accounts as Insider Check's reading
    in 99 of 99 launches compared. 4 ranges take 2 to 4 s. In about 7 minutes of trading on Dec 17 around one such launch,
    6 of the 10 wallets with the largest gains were ones it had exempted.
  - **Gains.** Per wallet and token at average cost, in dollars and in ETH side by side, each trade at the ETH price of
    its own time. A gain counts only on tokens the index saw the wallet buy: anything sold beyond them (a transfer in, or
    bought before the index started) is `sold_unbought_tokens` and counts for nothing.
  - **What is kept.** Trades 7 days; per wallet, token and UTC day 35 days (the 30-day stats and labels come from
    these); positions for good; volume per token and hour 8 days, split into wallets, contracts and nobody.
  - **Measured on the chain** (Dec 6, 2026, 4,000 blocks, 3,859 transactions with a v4 swap or curve trade): 82% give a
    token trade; the rest are ETH-USDG swaps (11%), token-to-token pools with no ETH or USDG side (3%), the same pool
    swapped twice in a transaction (2%, arbitrage) and 3% not read yet (routes settled inside the PoolManager, a side
    that matches no transfer). 98.6% of trades have a trader: 79% wallets, 16% contracts (one contract made 12% of all
    trades), 2% smart wallets and ERC-4337 accounts, 3% whose code that test couldn't read.
- Tx Preview (`api/preview.js`, the work in `api/_preview.js`, contracts by `shortProfile` in `api/_profile.js`). The
  calls run with `eth_simulateV1` on our RPC, on the state of one block; nothing is signed, sent or kept. Measured Dec 3,
  2026 on the public RPCs, with the explorer: 2.3 to 4.6 s on Robinhood Chain, up to 6.2 s on Base, whose explorer is slow.
  - **What may be asked.** 1 to 3 calls of `{to, data, value}`, sent by `from`. Any other field is a 400, apart from those
    a transaction object usually carries, which are ignored (`gas`, `nonce`, the fee fields, Safe Swap's `note`); `from`
    and `chainId` in a call must match. A field that looks like a key, a signature or a signed transaction is a 400
    `unsigned_only`, and its value is never repeated or logged. No state overrides, no contract creation, 64 KB of data a call.
  - **POST or GET.** The GET is for clients that only send GETs, and for short calls: the whole request is in the address,
    which x402 also carries in its payment headers. A Safe Swap build is about 7 KB, so it's better posted.
  - **Two runs.** The first says which tokens, approvals and contracts are involved. The second reads the sender's balances
    and allowances before and after, so `balance_changes` is what the tokens report, not what their events claim (`source`
    says which; NFTs are from events). An allowance a token reports as spent isn't listed as an approval given.
  - **Amounts.** `raw` is the number the contract uses. The readable amount and its dollar value are null when the token
    doesn't answer `decimals()`; they're never guessed. At most 20 tokens are measured, 20 approvals read and listed, 40
    balance changes listed (`..._more` counts the rest) and five warnings of a kind given. Contracts called directly, USDG,
    USDC and WETH come first, so made-up events can't push out what really moves.
  - **As real as it gets.** The block's own base fee, fee recipient and time plus a second. With the base fee, Robinhood
    Chain's gas counts what posting to Ethereum costs: at most 3% over what 14 mined transactions used. Base's L1 fee is
    its oracle's upper bound. The calls pay no gas, so a wallet with no ETH can be previewed; `enough_eth` says whether it
    could pay. A contract can still tell a simulation from a real transaction (the gas price is 0).
  - **Limits.** 10M gas across the calls, by the block's gas limit: over it, 422 `cannot_simulate`. 5 s for the simulator:
    past it, 503 `cannot_simulate` with `Retry-After`. A call that sends ETH the sender doesn't hold fails the whole
    simulation on both chains, so the calls before it are run without it and it's answered as a revert.
  - **Further checks.** Off until `KESTREL_CHECK_URL` is set to where Kestrel, Enclaus's exploit check, is listed (such as
    `https://autonomo.fun/x/kestrel`). Then `further_checks` names it, with the address to call, for at most two contracts
    that the calls call or leave with an approval, on Robinhood Chain, when the calls go through. Only a contract with
    verified source that isn't a proxy, a token that is moved or approved, or a contract we know by name: Kestrel has
    nothing to work from otherwise, and a launchpad's tokens all share one contract. It adds no warning and no sentence
    to `explanation`, and gives no price: Kestrel's own 402 does.
  - **Touched.** Without a trace, a contract is seen when it's called directly, given an approval, paid in ETH or emits an
    event; each answer says so. The eight first are looked up: code and proxy slots, whether there was code a day ago (both
    from the chain), then name, verification and creation from the explorer within 4 s, `unknown` past that.
  - **Warnings.** `would_revert`, `unlimited_approval` (over half the number range, Permit2's largest, the whole supply or
    all NFTs; not when the calls take it back or use it up), `unverified_spender`, `wallet_spender` (an approval to a wallet
    rather than a contract), `nothing_back`, `new_contract`, `impostor_token`. "Unknown" never warns.
  - **Text from contracts** (symbols, names, revert reasons) is put on one line and cut, and a name always goes with its
    address, since the author of a contract chooses it.
- Token Report (`api/report.js`) calls the Risk Checker, Holders & Bundles and Dev Wallet Tracker (full depth) in
  this process, side by side, and DexScreener's `tokens/v1/<chain>/<token>` at the same time. When the token's pools
  list a website, Website Check runs on it. Beyond the ETH price (Chainlink, cached a minute), nothing new is read
  from the chain: the upstream cost is the three checks' own.
  - **Verdict.** Safe Swap's flags (`assessToken` in `api/swap.js`, same thresholds), plus its own cautions: under
    $1,000 a seller could get out (`thin_liquidity`), down 30% or more in 24 h (`price_crash`), a Website Check
    caution of high (`site_warning`), a listed site that doesn't show the token (`site_does_not_show_token`) and
    wallets the launch exempted from its own anti-snipe tax that used it (`launch_exempted_wallets`, from Holders'
    `launchExemptions`; a block while they still hold 5% of the supply or more, `EXEMPT_HOLD_BLOCK_PERCENT`).
    Any block is red. The last four are things that already happened, and one of them alone turns the light orange
    (`HARD_CAUTIONS`, `lightOf`), as do `exit_money`, `sale_reverts`, `main_pool_refuses`, `round_trip_unsure` and the three `_at_size` flags (see **Cost**). The softer cautions (thin liquidity, the holders, the age, the round trip) need
    company: two cautions of any kind are orange, one soft one alone stays green, as in Safe Swap, which keeps its
    own rule. The `line` is the flags' sentences first (blocks, then the cautions that turn the light, then the
    rest), then plain facts (exit liquidity, concentration, the creator, holders, age), three in all.
  - **Insider Check pointer.** `holders.exemptedAtLaunch` counts the exempted wallets, those that used it, what they
    bought and what they hold (null with no launch to read), and top holders carry `exemptedAtLaunch`. When Holders
    finds exempted wallets that used it, a bundle or same-block buys at a launchpad launch, `insiderCheck` gives the
    paid Insider Check address for the token and why; it adds no flag. Insider Check reads launchpad launches only, so
    a token Holders read no launch for never gets it.
  - **Cost.** Two answers for a $100 trade and a $10 one, as Safe Swap has them (its **Way out**): what buying and selling straight back
    would lose (`roundTripLossPercent`, `roundTripLossUsd`), and what the same tokens would have sold for before the buy (`exitMoneyUsd`: other
    people's money). `forUsd` says which size the block's own figures are for, 100 unless only $10 could be measured (`costNote` says why), and
    `sizes` has both. `poolMoneyUsd` is what the deepest pool held, `paidIn` what the trade was paid in, and `source` `simulation` or `KyberSwap`.
    - On Base the token's own pools are read by `api/_basepools.js`: Uniswap v2, v3 and v4 and Aerodrome's, the three deepest by the money a
      seller could be paid. The trade is made in what the pool is paid in (ZORA, VIRTUAL, cbBTC and so on), so the loss needs no price. A pool
      must come from a factory named in the file, or its v4 key must hash to its id. Not read: a token with over twice as much money on another
      exchange, and a v4 pool without a hook that keeps over 10% of a trade. Of 24 known tokens tried on Dec 29, 2026, 22 could be run. From
      15% on KyberSwap's quotes are asked too, and a smaller loss there counts. 8 to 36 requests a size, on `BASE_RPC_URL`.
    - What can't be run is left to KyberSwap's two quotes, with no wallet behind them. They don't count the buyer's own money: from 15% on the
      loss is null and `roundTripLossAtMostPercent` says the most it can be. When that is 35% or more, the caution turns the light on its own
      (`round_trip_unsure`): BLU3S read "at most 65%" by quotes, and loses 0.3%.
    - They run beside the checks, are kept a minute per token when both sizes answered, and get 15 s: without an answer `cost` is null and
      `costNote` says why, and the report still goes out.
    - Flags. A sale that reverts blocks (`sale_reverts`), or cautions when only the $100 one does (`sale_reverts_at_size`: a limit on size) or
      when the pool runs code of its own. The loss is a caution from 15% and a block from 35% (`round_trip`; `round_trip_at_size` when $10 loses
      less). Little of other people's money is a caution that turns the light on its own: `exit_money` when it is so for $10 already,
      `exit_money_at_size` for $100 only. No route to sell and nothing run blocks (`no_sell_route`). KyberSwap not answering, a buy that reverts
      and the launch curve's last tokens are never a flag.
  - **Scorecard.** The site keeps one row for each report it sells (the light, the flags' codes, the price) and
    reads the price again 6, 24 and 72 hours later (`src/lib/scorecard`, shown on `/scorecard`). Nothing in this
    project knows about it: the site reads the answer it forwards.
  - **Price block.** The deepest DexScreener pool: price, market cap, `liquidityUsd` (both sides, as DexScreener
    counts it) and `exitLiquidityUsd` (the ETH, USDG or USDC side: what a seller could get out), 1 h and 24 h change,
    volume and trades. A Robinhood Chain token still on its curve has no pool, so the ETH in its curve is the
    liquidity and there's no change yet. Without either, the Risk Checker's price, with no liquidity.
  - **Website.** Only the one a token's DexScreener pools list, so a token still on its curve has none (`siteNote`
    says why). Website Check's 10-minute cache applies. Anyone can fill in a DexScreener listing, so a copy of a
    token can list a real project's site: Page Reader also reads the page with `expect=<token>`, side by side with
    Website Check, and gets 6 s. `site.showsToken` is true when the page shows the address (in its text, links or
    code), false when it doesn't, and null when the page couldn't be read in time or needed JavaScript that couldn't
    run (it may show the address once rendered). False adds the caution `site_does_not_show_token`: some honest
    projects don't print their address, so it never blocks.
  - **Builder.** HEY Research Lab's builder card (`GET https://heyresearch.xyz/api/v1/builder?chain=4663|8453&token=…`,
    `heyCard` and `builderOf`): whether anyone is building the project behind the token. It is asked beside the
    checks, gets 4 s, and is kept a minute per token (HEY's limit: never longer), a 404 included; a failure isn't
    kept. Every call sends `x-hey-integration: autonomo-token-report/1.0`, and `HEY_PARTNER_KEY` when set. HEY's rules,
    which are the conditions of the partner key: the block always carries `link` (HEY's `project_link`); `status`
    is HEY's own words (`hey_status_label`), never ours; a count HEY didn't measure stays null, never 0;
    `verifiedBuilder` only when HEY's page draws the badge (`shows_verified_builder`); when the project names another
    contract (`appliesToToken: false`) the block gives none of its activity, only a `note` and the link. It is never a
    verdict: it adds no flag and never moves the light. On a 404 `builder` is null and `builderNote` says HEY has no
    page for the token; on a failure it says HEY couldn't be read. HEY's text is cut to one line of at most 300
    characters, and only links on heyresearch.xyz are passed on. Evidence links (`latestShip.evidence`,
    `latestChange.evidence`) open HEY's page for the evidence (`heyresearch.xyz/evidence/ship:…`), never the JSON
    under `/api/evidence`. HEY's name goes on this block only: HEY doesn't label wallets or judge risk, so the
    holder, risk and other sections never cite it.
  - **`since`.** Unix seconds. `dev.movesSince` lists the creator's token moves after it, with what went out (sold,
    sent, pooled, burned, locked) and what came in. It reads the Dev Wallet Tracker's list, which keeps the newest 50
    moves; `complete: false` says the list doesn't reach back to `since`.
  - **Fails closed.** A risk, holders or dev check that can't run answers 503 with `Retry-After`, so the caller isn't
    charged; the checks it did finish stay in their caches, and asking again a minute later is quick. The report
    stops waiting at 21 s, inside the gateway's 25. A token none of the checks finds is a 404. No creator found, no
    Risk Checker score and no website still make a report, with those blocks null. A token the launchpad didn't launch
    is scored from its contract: the risk block then carries `launchpad: false`, the `contract` facts and the checks
    that couldn't run (`notRun`).
  - **Measured Dec 1, 2026** on this PC (public RPC): about 8 to 10 s for a token none of the checks had cached,
    $AUTONOMO included. The public RPC can answer 429 on a long curve history, and the report is then a 503.

- Wallet Check, Stock Company, Macro Brief and Public Data (`api/_sanctions.js`, `api/_approvals.js`, `api/_sec.js`,
  `api/_macro.js`) read U.S. government sources, each cached so a burst of callers costs the agency one request:
  - **Settings.** `SEC_USER_AGENT` is a name and a team contact email (the SEC asks every client for one; never a
    person's own address); without it Stock Company and `data/sec` answer 503. `BLS_API_KEY` is optional: without
    it BLS allows 25 queries a day per IP, and `BLS_DAILY_MAX` (20 without a key, 400 with one) keeps callers under that.
  - **OFAC's list.** SDN.CSV cuts each entry's remarks at 1,000 characters, often mid-word, and carries the rest in
    SDN_COMMENTS.CSV, so the two are joined with nothing in between before addresses are read. Read Dec 14, 2026:
    127 EVM addresses (126 when the cut was ignored: one address was split in two).
  - **Approvals on Robinhood Chain** come from a whole-history search for the wallet's Approval events, which the
    public RPC refuses (it caps a log search by topic at 30,000 blocks and answers 429 when the search is split up).
    So without `ROBINHOOD_RPC_URL` they aren't read: `approvals.checked` is `false` with `reason: "not_configured"`.
    A search that runs past its time gives `reason: "timeout"`. An answer with approvals unread, or with the
    exposure check unfinished, isn't cached, so the next call tries again. Up to 500 token-and-spender pairs
    are read live, the newest first; a wallet with more gets `complete: false`, and the summary says the older ones
    weren't read. Names are looked up for the 60 spenders that could take the most first. Base uses `BASE_RPC_URL` (Alchemy),
    which answered for a wallet's whole Base history in one request.
  - **Removals.** A Form 25 or 25-NSE (delisting) or 15-12B (deregistration) is read from its own document: which
    security it removes and why (Rule 12d2-2: redeemed or paid off, exchange's own rules, voluntary). Removing notes,
    preferred shares, warrants or units isn't a flag, and appears as `removes` on the filing; removing the common shares
    is a `high` flag, and a removal whose class can't be read is a `medium` flag that points to the filing.
  - **Figures** come from the SEC's XBRL company facts: the newest period first, then U.S. dollars, then the later
    filing. Each group (year, quarter, balance sheet) keeps only figures for its newest period, so a group never mixes
    years. Foreign filers that tag nothing in their 20-F (TSM and NU, Dec 2026) end at an older year, and the `note`
    says so.
  - **Insiders.** Form 4s whose issuer isn't the company are left out. Foreign companies' insiders file Form 4s since
    2026 with the home-market symbol (`issuerForeignTradingSymbol`), and `insiders.note` says when that's the case.

## Deploy

A plain Vercel project. Every gateway's upstream is `https://tools.autonomo.fun/v1` with auth header `x-api-key` and
the `TOOLS_API_KEY` value; the Agent Playground and the Telegram bot add the right path for each slug above.
Deploy from this folder: `npx vercel deploy --prod`.

Pushes to the repo deploy it too, but only when something it is built from changed: this folder (its README and
tests aside) or the repo's `.vercelignore`. Other pushes are skipped by `ignore-build.sh`, and the deployment that
is live stays in place. If a change here doesn't show up, look for "Canceled by Ignored Build Step" on its
deployment in Vercel.

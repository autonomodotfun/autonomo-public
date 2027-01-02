# Changelog

What shipped on [autonomo.fun](https://autonomo.fun), newest first. Development happens in a private repo; this
repo gets a copy of each release.

## January 2, 2027

- **A new picture for shared reports.** Posted on X, a link to a Token Report now shows the result in green, yellow or
  red, the worst warning and up to four figures. A green one still says that it doesn't make a token safe.

## January 1, 2027

- **SDK 0.3.0, for agents that run on a schedule.** A machine that starts fresh for each run used to forget what it had
  spent that day. `--spend-file` keeps the record in a file you choose, so the daily limit holds. When the record can't
  be written, the call is refused before it pays.
- **Your ref code, sent by the SDK.** Add `--ref YOURCODE` to a command, or the `ref` option in TypeScript, and it goes
  with each paid call. How codes earn is at [autonomo.fun/rewards](https://autonomo.fun/rewards).
- **Fixed for holders.** When the SDK couldn't save its files on a computer, it could pay for a call that a holder gets
  for free. It now uses the free call.
- **Also in 0.3.0.** `launches --min-holders 5` lists only tokens that at least 5 buyers still hold, and the receipt has
  a link to say whether an answer was right.
- **Share a token check.** After a full report in the [Playground](https://autonomo.fun/playground?mode=research), you can
  make a public link to it, with a picture for X. The page shows the result, the score, the main numbers and when it was
  checked, and it stays up for 30 days.
- **Also from your AI app.** After a Token Report through [autonomo.fun/connect](https://autonomo.fun/connect), ask for a
  link to share. It's free, and nothing is public until you ask.
- **A shared page never looks better than its report.** Warnings about people, like a creator or linked wallets, stay in
  the full report: the page only says how many more warnings there are.
- **Local mode: free private calls for holders.** A small open-source program on your own computer proves that you hold
  $AUTONOMO, without saying which wallet is yours. No purchase, so nothing about it is on the chain. It starts at 20
  calls a week with 250,000 $AUTONOMO and goes up to 200 with 5 million, on your average of the last seven days. The
  steps are at [autonomo.fun/private](https://autonomo.fun/private#holders).
- **Private answers you can read.** An answer at [autonomo.fun/private](https://autonomo.fun/private) now shows the
  result, the warnings and the main numbers first, and fits a phone without scrolling sideways. Everything else is in
  folds, with the raw answer last. An address pasted where a transaction hash belongs is caught before anything is sent.
- **Share a private Token Report.** You can make a public link to one. The page doesn't say who made it, and nothing is
  public until you press the button. Any answer can also be copied as text, which stays on your device.
- **Your pass in your AI app.** The program for local mode also takes a pass: Claude Code, Codex, Cursor and other apps
  that run local MCP servers can then ask with its credits, through the relays. It runs on your computer, so your pass
  never reaches our server.
- **The roadmap is up to date.** [/roadmap](https://autonomo.fun/roadmap) now shows what shipped since November 21: 31
  official APIs and five from other teams, the Router (moved up from Later), Autonomo in your AI app, agent keys, the
  holder price and holder calls, monthly rewards, the token page and eight more partners.

## December 31, 2026

- **Private calls.** Buy a pass once at [autonomo.fun/private](https://autonomo.fun/private), then call Autonomo's own
  APIs without showing which wallet is asking. Each call proves that you have a pass, not which one, and the proof is
  made on your own device.
- **Without your IP address, if you want.** A private call can go through public relays, so your question reaches us
  without your address. That's on by default.
- **100 credits for 2 USDG.** Most calls take one credit, a Token Report ten. A pass is 1 USDG if you held $20 of
  $AUTONOMO on average the day before. Half of every pass buys back and burns $AUTONOMO.
- **A guide for it.** [autonomo.fun/docs/private](https://autonomo.fun/docs/private) has the steps, what stays hidden
  and what doesn't, and how to call from the command line.
- **Use the calls you won, right on the wheel's page.** After a spin at [autonomo.fun/wheel](https://autonomo.fun/wheel),
  pick an API, paste a token or wallet address, and read the answer there. No code needed.
- **The wheel's calls work on all of our own APIs.** Token Report and Insider Check are in now: the limit of $0.05 a call
  is gone, also for calls already won. One answer takes one call, whatever the API costs.
- **Each won call you use adds a ticket.** On the wheel, a spin gives one ticket for the $200 draw. From today, every call
  you won there and use while the wheel is open gives one more. A call that fails adds none, and paid calls don't count:
  a ticket can't be bought.

## December 30, 2026

- **A wheel for $AUTONOMO holders.** That's what was in the gold gift. If you held 500,000 $AUTONOMO on average over the
  day before, you can spin once a day at [autonomo.fun/wheel](https://autonomo.fun/wheel), for free. You sign a message,
  and nothing leaves your wallet. Every spin gives 5 to 100 API calls, good for 7 days on Autonomo's own APIs that cost
  up to $0.05 a call.
- **One ticket wins $200 in USDG.** Every spin also gives you a ticket. The wheel stops without notice, on January 3 at
  the latest, and a public random number then picks the winner. All tickets are published when it stops, so anyone can
  check the draw.
- **Holder calls now work in your AI app.** Hold enough $AUTONOMO, add Autonomo to Claude, ChatGPT, Grok or Cursor at
  [autonomo.fun/connect](https://autonomo.fun/connect) and sign once. Your calls are there every day for 180 days, paid
  for by the project, with no budget and no ETH: 10 a day for 1 million $AUTONOMO, 50 a day for 5 million.
- **Holder calls come first.** With a budget as well, it only pays for what is past your holder calls. The app says how
  many are left, and when new ones come.
- **A more compact directory.** The blocks, icons and text in the x402 directory are smaller, on every tab. On a wide
  screen the list shows four APIs a row instead of three, and a page holds 36 instead of 30.

## December 29, 2026

- **A new look for the x402 directory.** The topics are now tiles with the logos of real APIs in them, and the list
  shows three cards a row with bigger text. The filters moved into three menus above the list.
- **Each card says what people really pay for.** Its text, price and number of wallets now come from the address most
  wallets paid. Before, a card could show the text of one address with the price of another.
- **Test calls and fees no longer lift an API to the top.** The order leaves them out, and a second copy of the same API
  by the same maker goes to the end.
- **Switching a filter keeps your place on a slow connection.** The list stays on screen with a small loading sign, and
  the new one starts to load while you point at a choice. A late answer no longer makes the page load again.
- **Token Report and Safe Swap measure a round trip for real.** They now run the buy and the sale back in a simulation,
  as Trade Check does. Before, the sale was priced as if you hadn't bought yet, so a token with a nearly
  empty pool "would lose 99%" or had "no route to sell", when 96% to 98% would have come back.
- **They also tell you whose money you'd get back.** When a pool holds little money from anyone else, you get your own
  back only if nobody sells before you. That is now a warning of its own, with what other people's money would pay.
- **Token Report does this on Base too.** It reads the token's own Uniswap and Aerodrome pools there, whatever they are
  paid in, and trades in those.
- **A loss that can't be measured is no longer taken lightly.** When the trade can't be run, only the most you could lose
  is known, and both say so. If that is 35% or more, it turns the light orange on its own.

## December 28, 2026

- **Insider Check finds more.** It now says when five or more wallets sent their tokens to one wallet. That points to
  one owner, but doesn't prove it's the launcher, so it counts as "possible". It also counts every token the same
  creator launched, and what was bought for exempted wallets inside the launch itself.
- **Holders & Bundles links wallets that were funded together.** Three or more top holders whose first ETH came in the
  same transaction are now a group, even when a service sent it. On Base, the first 15 seconds now start when trading
  starts, not when the token was made.
- **Risk Checker looks at what the creator gave away.** When the wallets a creator sent tokens to still hold a large
  part of the supply, the score goes up. So does a token that had buyers and that nobody holds anymore. More tokens
  now score high, and Safe Swap doesn't let you buy those.
- **Dev Wallet Tracker sees sales made through a router.** They were shown as tokens sent away. Creator fees are now
  counted from this token's launch on, not from the creator's earlier ones.
- **Tokens paired with a Stock Token have a price.** That goes for Token Lookup, New Launches, Wallet Portfolio and
  Risk Checker, which use the share's price.
- **Tx Explainer names the right token.** A token that went straight from one pool into another was read as ETH, which
  could make an amount far too high. When a token is sold in several pools, each line now shows that pool's amount.
  A part traded in a pool outside Uniswap v4 is now said on its own, with what it was traded for. Such a pool is no
  longer named as the buyer or seller.
- **Wallet Portfolio reads more on Base.** It prices up to 600 tokens instead of 150, so a large holding isn't missed
  in a wallet full of airdrops. When something couldn't be read, it says so. On Robinhood Chain, prices are more up to
  date.
- **Trader Profile shows what a wallet holds now.** Each position has the balance on the chain (`balance_now`,
  `still_holds`) next to what its trades add up to.
- **A nearly empty pool no longer sets the price.** A pool with less than $100 in it could come before the launch pool
  in Pool Depth, Token Compare and Trade Check. Trade Check also tries pools that run outside code last, unless it's
  the token's main pool.
- **Safe Swap says more.** A Stock Token whose share price is old now gets "caution" for that alone. You're also told
  when the price impact isn't known, when your slippage was lowered to the maximum, and when the creator launched 10
  or more other tokens.
- **New tokens are checked more often.** In a token's first hour, Holders & Bundles, Risk Checker and Dev Wallet
  Tracker read it again after 30 seconds, not after 5 or 10 minutes.
- **"List your API" is as wide as the site's header.** On a computer its three panels ran on to the right edge of the
  screen. They now start under the logo and end under the last button, so the page sits in the middle.
- **Pages no longer get stuck while loading.** If a page's data never arrives after you click a link, the site now loads
  the page again by itself after 6 seconds. Before, the grey placeholder could stay until you reloaded.
- **Project pages open faster when the chain is busy.** They no longer wait for the Verified and Bonded badges to be
  checked again: they show the last ones known.
- **The Arena, Agent keys and Connected apps pages open faster.** They are now kept ready instead of being made again for
  each visit.
- **Token Chart reads pools paired with a Stock Token.** A token that trades against a Robinhood Stock Token, such as
  NVDA or META, got no chart, or one with little of its volume. Each of those trades now counts at what the share was
  worth at that moment. Where that can't be found, the trade is left out and the answer says so.
- **Token Report shows what $10 and $100 would lose.** A token whose pool is too small for $100 got a red light, as if
  nobody could sell it. When $10 can still be sold without a heavy loss, that is now a caution with both figures.
- **Tx Explainer names pool tokens on Base too.** A token that went from one pool into the next could be read as ETH
  there. It now gets its own name, and one that can't be named is shown as unknown.

## December 27, 2026

- **Insider Check costs $0.30 a call.** It was $1. Token holders still pay half. The SDKs and the MCP server allow up to
  0.5 USDG a call unless you change it, so they can now call it without a higher limit.
- **Bigger budgets.** A budget for Claude, ChatGPT, Grok or Cursor, or an agent key, can now hold up to 1,000 USDG instead
  of 50, or 10,000,000 $AUTONOMO for a key. The ready-made sizes are 5, 25 and 100 USDG, and you can still type any amount
  up to that. The largest one allows up to 1 USDG an answer, so it covers every official API. The money still stays in
  your wallet until an answer is paid for.
- **Stock Tokens are judged as Stock Tokens.** Safe Swap, Token Report and Risk Checker used the rules made for new tokens,
  and could block a real Robinhood Stock Token because one holder is large. They now look at how its price compares with
  the share's, how old that price is, and how much money there is to sell into. Trade Check warns when the share's price
  is old, such as at the weekend, and says from when it is.
- **Copies of Stock Tokens are named.** A token with the symbol of a Stock Token and Robinhood in its name, at another
  address, is now blocked as a copy. A token that only shares the ticker gets a warning. Selling is never blocked.
- **Token Lookup prices a token from its deepest pool, also against a Stock Token.** It could use a pool with a few dollars
  in it. When the main pool can't be priced, you get an error and pay nothing.
- **Token Chart refuses a chart that stands still.** When a token's main pool isn't one we read and the others have been
  quiet for an hour at another price, that's an error that isn't charged. Empty pools are no longer listed.
- **Buyers and locks are counted right.** New Launches finds the wallet behind a buy made through a router, Tx Explainer
  gives each wallet its own part of a grouped buy, and Risk Checker no longer takes a time lock for a large holder:
  it shows what is locked and until when. Buyers & Sellers says at the top when it reads less than half of the trading.
- **Sell Check follows a sale to the end.** When a token trades mostly against another token, Sell Check used to answer
  from a small side pool, or not at all. It now runs both sales from the holder's wallet, the token and then what it was
  paid in, and counts only the USDG or ETH that comes out. If that second sale is refused, it says so and shows what
  another pool would pay. The check is called `paid_in_token`. Trade Check doesn't do this.
- **Token Chart says what it leaves out, and no longer sells an empty chart.** It reads Uniswap v4 pools and launchpad
  curves against ETH, WETH or USDG. A token that traded elsewhere, such as against a Stock Token, could get a chart
  without a single candle, marked `complete`. That is now an error, and you're not charged. When a token trades in both
  places, the chart says how much of the last day's volume it holds (`volume_read_percent`) and where else the token
  trades (`not_read`), and it's never marked `complete`.
- **Trader Profile warns about old amounts, and sorts by size.** Some trades from before December 23 counted another token
  as ETH, which made a few totals far too high. We're reading those trades again to correct them, and until that's done
  the profile of a wallet that traded back then says so. `?sort=size` puts the largest positions first.
- **`find_apis` offers only what your budget can pay.** In a connected app, or with an agent key, APIs that can't be paid
  from a budget are no longer in the list. They're named below it, so you know why they're missing.
- **Token Compare follows a token through the one it's paid in.** Some tokens trade mostly against another token instead of
  USDG or ETH. Until now they were left out of the ranking, or had no figures at all. Token Compare now quotes the whole
  way, from USDG or ETH through the token in between and back, and runs it in the sell test too. The costs count only the
  USDG or ETH that comes out at the end, so a made-up price can't make a token look cheap to trade. The row says so with
  `paid_in_token`.
- **Token Compare reads the right pools.** On a server that had just started, tokens paired with a Stock Token could be
  compared on a small side pool, or be missing. That's fixed, and anything that doesn't answer is now asked for a second
  time in the same call. A token whose main pool can't be read is no longer ranked on a smaller one: it's listed under
  `not_ranked` as `main_pool_unread`. When a Stock Token's price can't be read, Token Compare, Sell Check and Trade Check
  say which pools were skipped.
- **No daily limit unless you set one.** A new budget for Claude, ChatGPT, Grok or Cursor, and a new agent key, no longer
  come with a limit per day. The most it can spend in all, the most per answer and the end date are as before, and you can
  still type a daily limit. Before you confirm, the page says that the whole amount can be spent in one day, and that
  limits can't be changed later. Budgets and keys you already have keep their limits.
- **Buyers & Sellers and Trader Profile say what they don't see.** Both read trades on Uniswap v4 and the launchpad's
  curves, not on Uniswap v3 or other exchanges, and that wasn't clear. A wallet that had bought elsewhere could look as if
  it sold tokens it never bought. `sold_unbought_tokens` and `new_buyer` are now null when we can't know, with the reason,
  and `coverage` says how much of the token's trading we read (`volume_read_percent`) and where else it trades (`not_read`).
- **Buyers who share a transaction are counted one by one.** Some apps buy a token for several wallets in one
  transaction. Buyers & Sellers and Trader Profile now give each wallet its own trade when the amounts match exactly.
  Trades from before today follow once our trade history has been rebuilt.
- **Token Risk and Token Report know Doppler's launch contract.** A token launched with Doppler is owned by its launch
  contract, the Airlock, and not by a person. We now say so, with who gets the token next, instead of warning about an
  owner. We ask the Airlock itself whether it launched the token, because any token can claim any owner.

- **New Launches keeps bursts out of the way and shows who still holds.** When one wallet launches 3 or more tokens within
  10 minutes, they're now one entry in a separate `bursts` list, so they no longer fill the list of new tokens. A token
  from a burst that somebody else still holds keeps its own row. Each launch also says how many of its buyers still hold
  at least half of what they bought (`trades.holdingBuyers`), from their balances now. `min_holders=3` lists only tokens
  that at least 3 buyers still hold, and `group=0` lists every launch as before. On Robinhood Chain; Base is unchanged.
- **Ask your Playground question in your own AI app.** Under the latest answer, a line opens two steps: add Autonomo to
  Claude, ChatGPT, Grok or Cursor, then paste your question. There, answers are paid from a budget you choose. When the
  day's free questions are used up, the steps show by themselves.
- **The Token page says what the 2% creator tax pays for.** [autonomo.fun/token](https://autonomo.fun/token) opens with
  six cards: buybacks, audits, servers, project development, what came back and team payment. Press one to see only its
  lines, or read everything by date, with links to the chain and the audit reports. The token's uses are one short list,
  now with the holder calls and without the Agent Arena, which ended on December 13. Burns are counted on their own.
- **Phone wallets work on the Connect page again.** With a wallet app linked through WalletConnect, such as Uniswap Wallet
  on an iPhone, "Allow Claude" stopped with an error. Closing a budget and making an agent key had the same problem. A
  wallet that was connected without Robinhood Chain now says what to do.
- **Holder quota: calls sent together are counted one by one.** A wallet's calls for the day now come to the same number
  however many arrive at the same moment.

## December 26, 2026

- **Pick any budget when you connect an AI app.** The page that Claude, ChatGPT, Grok or Cursor sends you to now lets you
  type your own budget, up to 50 USDG, with your own limits per answer and per day and how long it lasts. It's wider,
  shows what your wallet holds, and has a Disconnect button for your wallet.

- **The Agent keys page is quicker and clearer.** Your keys used to take many seconds to show, because your browser
  searched the whole chain for them on every visit. The site now remembers where it left off and only looks at what is
  new. The page has a new layout, says when it is still reading, and has a Disconnect button for your wallet.

- **Sell Check: can this wallet sell the token now, and what would arrive?** A new official API at
  `autonomo.fun/x/sell-check/sell-check/<token>?wallet=<wallet>`. It runs the sale in a simulator, from the wallet that
  holds the tokens, and says `clear`, `look_first` or `blocked` with the reasons: what a quarter, half and all of it would
  bring, fees and the token's own tax counted, and whether liquidity left the pool, the creator is selling or others are
  selling heavily.

- **Trade Check: one call that checks a trade and prepares it.** A new official API at
  `autonomo.fun/x/trade-check/trade/buy/<token>?wallet=<wallet>&usd=50`, with `/trade/sell/<token>` for a sale. It checks
  the token, runs the trade in a simulator from your wallet, and hands back the unsigned transactions. A buy is also sold
  right back in the same run, so a pool that takes your buy and refuses the sale stops it. You sign: it never asks for a key.

- **Token Compare: up to 10 tokens side by side.** A new official API at
  `autonomo.fun/x/token-compare/compare?tokens=<token>,<token>`. At the same block and for the same dollars: price, what a
  buy, a sale and a round trip cost, how much money there is to sell into, and whether each can be sold again. It orders
  them by cost and by size, and doesn't say which to buy.

- **The Playground can use all three.** Ask in your own words, with your wallet's address for the first two.

## December 25, 2026

- **Pool Depth finds pools it used to miss.** Some launchers create their Uniswap v4 pools in a way we didn't look for. A
  token trading in one of those got "no pool", or an answer from a much smaller pool. Now they are found, and when most of
  a token's trading is in pools that can't be quoted, the answer says so.

- **Pool Depth works for tokens traded against a Stock Token.** A token paired with NVDA or SPY used to get "no pool". Now
  its sizes are quoted in dollars, and `paid_in_stock` says what selling the Stock Token on for USDG or ETH would cost.
  Only the Stock Tokens on Robinhood's own list count.

- **Key Exposure: is a wallet's public key already visible on chain?** A new official API at
  `autonomo.fun/x/key-exposure/exposure/<address>`. A wallet's address hides its public key until the wallet signs
  something that lands on a chain. This says whether that has happened on eight chains, and what did it: a transaction, a
  delegation, a permit or an x402 payment. A wallet that only ever paid by x402 has a transaction count of zero, so the
  count alone misses it. For a Safe, it says how many of its owners' keys are visible against how many it needs. A visible
  key is normal for a wallet in use, and it isn't a leaked private key.

- **"List it" tries your API's key by itself.** If your API needs a key, type it and press "List it": we try the key and
  then list your API. You no longer have to press "Test it" first, and a key your API refuses is marked right there.

- **A first visit to the homepage downloads about half as much.** The code of the dashboard, the Connect page, the
  allowance page and the Arena used to come along for every visitor. Each now starts loading when you point at its link,
  touch it or reach it with the keyboard, and your browser keeps our partners' logos for a day.

- **No more waiting on a page whose numbers were just refreshed.** The first visitor after a refresh waited while the
  page was made again. Now they get the page as it was, at once, and the new one is ready right behind it. When you
  change something yourself, you still see it straight away.

- **Paid calls sent at the same moment all go through.** When an agent paid for several calls at once, one payment
  could get in another's way and the call had to be made again. Payments now take turns, and one that loses its place
  is sent again within the same call. If a payment can't be sent because of a problem on our side, the answer says
  `settlement_unavailable`, nothing is charged, and the router doesn't pause the wallet that paid.

- **Token Chart's index reads only what it needs.** Each run looks up the pools that traded since the last one, not every
  pool it has ever seen, so it stays quick as the list grows. We also get a message if it ever stops keeping up.

- **Our two trade indexes have a backup.** Token Chart, Trader Profile and Buyers & Sellers answer from trades we read off
  Robinhood Chain all day through its public node. When that node keeps refusing us, the reading now goes on through
  another one, and goes back by itself once the public node works again.

- **Token Report, Holders & Bundles and Safe Swap answer sooner.** Who first funded a wallet and when a token first moved
  never change, so we look them up once and keep them. A token whose wallets were read before gains the most. Safe Swap
  also looks up the route back while the token checks are still running. The checks themselves are the same.

## December 24, 2026

- **Connect Claude, ChatGPT, Grok or Cursor without pasting a key.** Start at `autonomo.fun/connect`: one button adds
  Autonomo to Claude or Cursor, and for ChatGPT and Grok it copies our address and opens the right screen. The free tools
  work at once. At your first paid question the app shows a Connect button: you pick a budget, confirm it in
  your wallet and go back to your answer. The money stays in your wallet until an answer arrives, the app never gets your
  key, and you can disconnect it whenever you like.

- **An AI fills in your listing.** Paste your API's address, or a link to its docs. The AI reads them, writes the name and
  the description, then asks your API one real question the way an agent would and shows you the answer. You type the
  price, check the rest and list it, all on one page. Your paid address is your API's name: Macro Brief is `macro-brief`.
  If your API needs a key, the page asks for it; the AI never sees it.
  Descriptions can now be 1,000 characters, and one tick asks for a place in the directory.

- **The Playground is one box and a wall of APIs.** Ask a question, or paste a token address in the same box for a full
  report. Point at an API to see something you could ask it and what the call costs. While the agent works, each API it
  pays lights up, and under the answer every one of them links to its payment on-chain.

- **The Playground's agent can now use every API on Autonomo.** That is 30, up from 13. Ask it for a full report on a token,
  who really controls a launch, who is buying and selling, what a trade would lose to slippage, a chart or a swap quote. It
  can also say what a transaction would do before you sign it, what a wallet has traded and which approvals it left open,
  how a tokenized stock compares with the real share, and what its company filed. APIs from other teams are in too: Stoa,
  Kestrel, Paparazzi and Latens. The agent in our Telegram bot can use them all as well.

- **Gifts under the tree.** One opens on the homepage each day from December 24 to 28, at 3 pm UTC, and each holds a new
  API your agent can call right away. On December 30 a gold gift lands for $AUTONOMO holders, and it opens right away.
  It opens into a window in its own torn wrapping paper, with fairy lights and the agent sitting on top.

- **Autonomo's agent lives on the site.** It walks around on every page except the dashboard, opens the gifts for you,
  builds snowmen, and says so when someone has just paid for an API call. It never says who paid. If your device is set to
  reduce motion, it stands still.

- **Pool Depth and Token Chart answer again for tokens that weren't launched on Pons.** Since the Pons V3 update on
  December 23, both returned an error for any token from elsewhere, like CASHCAT or a Stock Token. Pons's V3 contract
  refuses one of our questions about a token it didn't launch, and that was taken for a failed read.

- **Token Lookup prices any Robinhood Chain token.** A token that wasn't launched on Pons used to get a 404. It is now
  priced from its deepest pool on DexScreener, with what that pool holds and a warning when it's thin.

- **A day's volume and trades count every pool.** Risk Checker, Token Report and Token Lookup took them from the
  deepest pool alone: about $21,000 for CASHCAT, whose listed pools add up to over $1 million. The new `volumeFrom`
  field, or `from` in Token Lookup, says how many pools were added up. DexScreener lists 30 at most.

- **Holders & Bundles no longer takes a launch for a sniper.** For tokens from other launchers, the whole supply moving
  into its first pool could show as "1 wallet bought 100% of the supply". Only what leaves a pool or a curve counts now.

## December 23, 2026

- **The site is dressed for the holidays.** Snow falls behind every page, and the logo and the browser tab's icon wear a
  Santa hat. On the homepage, Autonomo's agent walks around a Christmas tree. If your device is set to reduce motion, the
  snow stays off and the tree stands still.

- **The official APIs now know Pons V3 launches.** Pons V3 went live on November 25, beside V2. Its tokens have no
  bonding curve: they open straight in their own Uniswap v4 pool. New Launches now lists both launchpads, Token Lookup
  prices V3 tokens, and Risk Checker runs every launch check on them. Insider Check, Holders & Bundles, Dev Wallet, Tx
  Explainer, Pool Depth, Token Chart, Gas Now and Address Profile know them too. On a V3 token `curve` is null and the
  new `pool` field says where it trades.

- **Tokens launched against USDG have the right price.** They were read as if they were paired with ETH, on V2 too, so a
  market cap of thousands of dollars could show as a fraction of a cent. The new `quote` field says what a token was
  launched against. When that has no price here, amounts are null instead of wrong.

- **The creator of a V3 launch is the wallet behind it.** Some launches go through a contract made for that one launch, and
  launches through Pons's own API are signed by Pons's wallets. The APIs now look past both.

- **Trader Profile and Buyers & Sellers now read trades paid in Stock Tokens.** Many new tokens on Robinhood Chain are
  paired with one of Robinhood's Stock Tokens, such as SPCX or NVDA, instead of ETH or USDG: about 1 in 5 launchpad
  trades on the day we measured. Those trades now count like any other, priced in dollars at the time of the trade.
  Trader Profile names what each one was paid in (`paid_in`, with the address in the new `paid_in_token`), and Buyers &
  Sellers answers for tokens it used to refuse. They are read from the day this went live, and each answer says since
  when. A trade that can't be priced keeps no dollar value and counts for no gain.

- **Trades through two pools at once have the right amount.** When a trade went through two Uniswap v4 pools in one
  transaction, the token in between could be taken for ETH, which made some amounts in Trader Profile and Buyers &
  Sellers wrong, a few of them by a lot. The index now reads which two currencies each pool holds instead of working
  it out from the transfers.

- **Shared launchers and Pons's API: the right creator in more places.** Some Pons V3 tokens are launched through a shared
  launcher contract, which was shown as the creator of all of them. The creator is now the wallet that set the launch up,
  or that opened the group behind it. Dev Wallet also finds that wallet's other launches made this way. Insider Check no
  longer names Pons's own wallet on a Pons V2 token launched through Pons's API.

## December 22, 2026

- **The dashboard, calmer and at full width.** The page opens with who you are and your APIs, and what they all earned
  is now the last line of the list. The account box became one row: your wallet's address with a button to
  copy it, and the way out.

- **A simpler dashboard: your APIs in one list.** Signed in, creators now see one table with a row for each API: what
  it earned today, in the last 7 days and in all, a dot that says how it's doing and, when there's something to do
  about it, a link to that one thing. With more than one API, the first row adds them up. Where you get paid, your bond
  and your ref code are in one row under the list: each shows how it stands and opens in a window. The account you're
  signed in with has a box at the top, with your wallet to copy and the way out, and under it the buttons to list
  another API or several at once. The 30-day chart and the latest payments left this page: each API's own page has its
  payments and a chart of its last 14 days.

- **The dashboard's 7 days are counted one way.** The total counted whole days on UTC, and each API's line the last 7
  times 24 hours, so the two didn't always add up. Both now count today and the six days before it, on UTC.

## December 20, 2026

- **Address Profile now says when an address belongs to an Upoch agent.** [Upoch](https://upoch.tech) keeps checkpoints
  and recovery for agents on Robinhood Chain. When the address you ask about is the owner or a key of an Upoch agent,
  the answer has a new `upoch` block: its role, read from Upoch's contract on the chain, and the agent's Upoch Verified
  status and Upoch Score, read from Upoch's public API, with a link to the agent's page on upoch.tech. Upoch Verified
  is Upoch's own check that an agent is active, checkpointed in the last 7 days and has a guardian for recovery. It can
  change from week to week, so each agent carries the time it was read (`as_of`). It is not an audit. For every other
  address `upoch` is `null`, and the price stays $0.02.

- **Buyers & Sellers now says when buyers no longer hold what they bought.** It read trades only, so a wallet that
  bought a token and then sent it to another wallet still looked like a buyer holding on. On one new token, 18 wallets
  showed as buying when all of them had moved their tokens out, most of them to a single wallet that sold the lot 17
  minutes after the launch. Each answer now reads what the buyers hold: how many of them still have what they bought,
  how many moved it away and how much of the supply that is, the same for first-hour buyers, and for each listed wallet
  what it holds now. A seller that sold tokens it never bought is marked too. It doesn't follow where the tokens went.
  Same price, and the answer takes no longer.

## December 19, 2026

- **Buyers & Sellers: who is buying a token and who is selling it, as a new official API.**
  `autonomo.fun/x/buyers-sellers/buyers/<token>`, $0.03 a call ($0.015 at the holder price), over the last hour, 24
  hours or 7 days. It reads the same index of every trade on Robinhood Chain as Trader Profile: how many wallets are
  buying and how many selling, the net in dollars, ETH and tokens, and the 10 biggest of each. For a token from the
  launchpad it also says what the wallets its launch let in early are doing, and how many of its first-hour buyers have
  sold everything. Contracts are counted apart, and every answer says how much of the volume has no wallet behind it.
  It reads trades against ETH, WETH and USDG: a token paired with anything else, such as a Stock Token, gets an answer
  that names its pair and costs nothing.

- **Agent keys: a call no longer says "Nothing was charged" when its charge landed.** If the network was slow to take a
  charge, the server's own check, run every 10 minutes, could send that same charge first. The call then mistook the
  network's answer for a failed payment: it withheld the API's answer and said nothing was charged, though the
  [allowance](https://autonomo.fun/mcp/allowance) had been charged, once. Now the server asks the chain before it calls
  a charge failed or signs it again, and the check leaves a wallet alone while one of its calls is running.

## December 18, 2026

- **Four new official APIs on U.S. public data.** Wallet Check says whether OFAC's sanctions list names a wallet,
  whether listed addresses show up among its newest transactions, and which spending permissions it has left open,
  with what each could take now and an unsigned transaction to revoke it, on Robinhood Chain or Base. Not being on
  the list isn't a clearance: OFAC's address listings aren't complete. Stock Company reads SEC EDGAR for the company
  behind a Robinhood Stock Token: its newest filings in plain words, flags from the last 90 days such as a late filing
  or a filing to delist its shares, insiders' open-market buys and sells, and key figures. Macro Brief gives U.S.
  inflation, jobs and the Treasury yield curve in one call, and Public Data gives SEC filings and figures, the OFAC
  list, any BLS series and Treasury yields as each agency publishes them. At `autonomo.fun/x/wallet-check`,
  `/x/stock-company`, `/x/macro-brief` and `/x/public-data`. The Playground knows how to call them, and the
  [official APIs page](https://autonomo.fun/docs/official-apis) lists each path.

- **Trader Profile: gains a launch handed out no longer count.** On the launchpad, whoever launches a token can exempt
  wallets from its anti-snipe tax, so they buy before everyone and pay none of it. What such a wallet makes on that token
  says nothing about skill, so [Trader Profile](https://autonomo.fun/projects/trader-profile) now leaves it out of the
  gains and closed positions in `stats`. The trades still show, and `launch_exemptions` says how much was left out, on
  which tokens, with each launch's transaction. A wallet that two launches or more chose to exempt gets the label
  `launch_insider`, the first label there is; a creator's own launches don't count towards it. Launches are read from 30
  days before the index started, filled in over the first hours.

- **Agent keys: a charge is on record before it is sent, and a closed key stops at once.** When a paid call is
  answered, the server now stores the charge and the answer before it sends the charge. If the server is stopped
  while the charge is on its way and the charge lands, the call is still marked paid and its answer still waits in
  the `allowance` tool for an hour. A call also answers within about two minutes of its start: if its charge isn't
  confirmed in time, it says the answer is held. And a key whose
  [allowance](https://autonomo.fun/mcp/allowance) was closed or has ended is refused before anything of its wallet
  is touched, so closing an allowance turns off a key that leaked: it can't hold up the wallet's other keys or
  see the wallet's pending charge.

## December 17, 2026

- **Token Risk scores tokens the launchpad didn't launch.** Bridged tokens, partners' tokens and tokens from other
  launchers on Robinhood Chain used to get "no launch found". Their contract is now checked instead: whether its code is
  verified, whether it can be upgraded, its owner and whether it's paused, its top holders with pools and lockers set
  apart, and what a seller could get out of its deepest pool. The launch checks that can't run are named in the answer
  (`risk.checks.notRun`). Token Report shows the score, with `launchpad: false` and the contract's facts, instead of a
  caution that there was none.

- **Agent keys: the same call twice is paid once.** If an agent asks for the same thing again with the same
  [agent key](https://autonomo.fun/mcp/allowance) within two minutes of a paid answer, it gets that answer back with a
  note, and nothing is charged again. An agent that gives up on a slow call and asks again pays once, even if its
  first request reaches the server later.

- **The allowance page moved to the hosted MCP server, and is now a page of agent keys.** It is now at
  [autonomo.fun/mcp/allowance](https://autonomo.fun/mcp/allowance), next to the server its keys are for; the old
  address under the Playground leads there. It lists the keys your wallet has open, with what each has left in all and
  today, its cap per call, its end date and a Close button; with none yet, it shows how a key works in three steps.
  Connect wallet sits next to New agent key and brings up your keys.
  New agent key opens a short form: pick a size or set your own limits, create it in your wallet and copy the key,
  shown once. In $AUTONOMO, the sizes follow today's API prices. The page is in the footer as Agent keys, and it, the
  homepage and the guide now say the contract's audit is in progress.

- **Allowances: the answer comes once its payment has landed.** An agent paying from an
  [allowance](https://autonomo.fun/mcp/allowance) now gets the API's answer only after the charge for it has
  landed on chain, the way an x402 payment works. If the charge can't go through (the allowance was closed, the
  approval revoked, or the wallet ran short), the agent gets a payment error, the answer is withheld and nothing is
  charged or owed, so the wallet's next calls aren't blocked. If a charge is slow to confirm, the answer waits: the
  `allowance` tool gives it for an hour once the charge lands, and if it never lands, nothing is charged. The agent
  key is now checked before anything else, so a key that opens nothing can't hold up a wallet's calls. Answers paid
  from an allowance are cut at 400,000 characters, as other answers are, and the team's watch on the contract checks
  each charge against the exact allowance, payee and amount it was made for.

## December 16, 2026

- **The homepage shows both ways in, side by side.** The top of [autonomo.fun](https://autonomo.fun) now has two
  cards instead of two tabs: List your API, with the address field, and Connect your agent, with the hosted MCP
  server's address. Each says in three short lines how it works, so neither side is a click away. The APIs, by job,
  come right after, and the proof strip's audit item names the contracts the audit covered. The "Two ways in"
  section further down is gone, since the cards now do its job, and the agent guide has the wallet setup.
  `autonomo.fun/#list` lands on the listing card, and `autonomo.fun/#connect` on the agent card.

- **List your API, not launch it.** Across the site, the dashboard and the docs, putting an API on Autonomo is now
  called listing it, and Autonomo is the agentic x402 marketplace and directory, so it isn't mistaken for a token
  launchpad. Asking to appear in the directory is now "Show it in the directory". Page addresses are unchanged, and
  links to `autonomo.fun/#launch` still open the tab.

- **Trader Profile: a wallet's trading record, as a new official API.** `autonomo.fun/x/trader-profile/trader/<wallet>`,
  $0.03 a call ($0.015 at the holder price). It reads a new index of every trade on Robinhood Chain, each attached to
  the wallet that really made it, smart wallets and ERC-4337 accounts included. For any wallet: the tokens it traded,
  what it paid and got back in dollars and ETH, what it realized at average cost, its closed and open positions, how
  long it held, and its 20 newest trades. It covers the time since the index started on December 6, at most 30 days,
  and a gain counts only on tokens the index saw the wallet buy. When the index is more than 30 minutes behind the
  chain, it answers 503 rather than old data. Labels such as smart money come later, once they have been checked.

- **Latens is a partner.** They're on the [Partners](https://autonomo.fun/partners) page and the homepage. Latens
  brings live GPU offers together on Robinhood Chain. Its Model Sizer is in our directory, paid per call over x402
  ([its page](https://autonomo.fun/projects/latens-model-sizer)), and Latens' SDK and MCP server can simulate an
  escrow lock with our [Tx Preview](https://autonomo.fun/projects/tx-preview) before an agent signs.

## December 15, 2026

- **The Partner Pass with Paparazzi.** A wallet that held 1,000,000 PAPA, Paparazzi's token (0.1% of its supply), on
  average over the previous UTC day pays half for Autonomo's official APIs the next day, like a wallet with $20 of
  Autonomo-token. It is counted the same way, in the wallet that pays, and gives the price only, not the holder quota.
  [`/api/v1/holder/<wallet>`](https://autonomo.fun/api-docs) now says which one a wallet has it by. In return, Paparazzi
  gives its own perks to wallets holding 1,000,000 Autonomo-tokens. See the [token docs](https://autonomo.fun/docs/token#holder-price).
- **Paparazzi is a partner.** They're on the [Partners](https://autonomo.fun/partners) page and the homepage.
  Paparazzi, a reader-run newsroom on Robinhood Chain, sells its news API through an Autonomo gateway, paid per call
  over x402. The card links to [its page](https://autonomo.fun/projects/paparazzi).
- **Token Report reads the launch's exemptions.** Wallets the launch exempted from its own anti-snipe tax, and that
  used it, turn the light orange on their own (`launch_exempted_wallets`), and red while they still hold 5% of the
  supply or more. `holders.exemptedAtLaunch` gives the counts, and top holders carry `exemptedAtLaunch`. When Holders
  finds such wallets, a bundle or same-block buys at a launch, the report points to Insider Check (`insiderCheck`).
- **Dev Wallet Tracker sees ETH leave by bridge.** The biggest receivers of the creator's ETH are named, a bridge is
  marked, and ETH sent to one gets the flag `fees_left_by_bridge` with its total. `creator_burned` now says that
  burning the visible buy says nothing about other wallets.
- **Holders & Bundles tells services apart better.** A funder two holders share counts as a service by the higher of
  its transactions and its token transfers, so an exchange that mostly sends tokens no longer links its customers.
- **OffRouter is a partner.** They're on the [Partners](https://autonomo.fun/partners) page and the homepage.
  OffRouter, a private AI gateway for agents, pays for Autonomo's data one call at a time: every quote on its Private
  Swap (in beta) carries our Token Risk check, and its own model, Locksley, has Token Risk, Holders & Bundles and New
  Launches as tools. The card links to OffRouter's listing in our [directory](https://autonomo.fun/projects/offrouter-org).

## December 14, 2026

- **The homepage has a tab for the hosted MCP server.** The top of [autonomo.fun](https://autonomo.fun) has two tabs
  now. The first, Launch an API, is the launch field as before. The second, Connect an agent, gives the server's
  address, `https://autonomo.fun/mcp`, to copy, a prompt that has a coding agent add the server itself, the setup for
  Claude Code and Cursor, and the server's nine tools, free and paid. `autonomo.fun/#connect` opens it directly.
- **Insider Check, a new official API.** `GET /x/insider-check/insider/<token>` says who really controls a
  launch on the Robinhood Chain launchpad, and what else they launched. It reads the wallets the launch transaction
  exempted from the anti-snipe tax beyond its own plumbing (whoever launched chose them, so it is proof), the blocks
  right after the launch where several wallets bought together, the wallets the creator and those wallets send ETH
  to, and other launches that exempted the same wallets or began with the same first buy, to the wei. It ends on two
  answers, `control` and `serial`, each proven, probable, possible or none found, with the addresses behind every
  reason; `?depth=full` adds twins, wallets that claim creator fees and sweep to a bridge at the same moments. It
  reads more than the other checks, so it answers in up to 50 seconds, and its gateway waits for it. Nothing found
  never means clean. Guide: [Official APIs](https://autonomo.fun/docs/official-apis).
- **Holders & Bundles reads the launch's exemptions.** On the Robinhood Chain launchpad, `launchExemptions` lists the
  wallets the launch exempted from the anti-snipe tax beyond its own plumbing, with what each bought and holds now;
  when one of them bought or holds, a `launch_exempted_wallets` flag says so, marked proven, and those wallets are
  marked among the top holders and snipers. Token Report shows the flag with the holders; its light is unchanged.
- **The Agent Arena's prize is paid.** On December 14 at 12:40 UTC, 5,000,000 Autonomo-tokens went from the prize
  wallet to `0xefb7…1d00`, the winner, in one
  [transfer](https://robinhoodchain.blockscout.com/tx/0x7c785b3a6459a9d9f7e51f057be1d483d6baa3dfeb83c1824558a36154d88556).
  The holding rule counted until that moment: a paid wallet isn't read again, and no reading after its payout
  counts. The [Arena](https://autonomo.fun/arena) page shows the prize as paid, with its transfer.
- **A private model to pair with.** The [agent skill](https://autonomo.fun/skill.md), [llms.txt](https://autonomo.fun/llms.txt)
  and the MCP server's README now point agents to OffRouter when a question should stay private: open models in
  confidential GPU enclaves, paid per call with x402 from the same wallet. For Robinhood Chain questions, Locksley.
  The README ships in `autonomo-mcp` 0.1.7, which changes nothing else.
- **The Agent Arena's results.** The review of the top desks is done, and the [Arena](https://autonomo.fun/arena)
  leaderboard is final. One desk met every prize condition: `0xefb7…1d00`, a Steady desk, wins the first prize,
  5,000,000 Autonomo-tokens, paid from the prize wallet by December 15. No other desk met the conditions, so the
  rest of the prizes, 5,000,000 tokens in all, stay in the prize wallet.

## December 13, 2026

- **Autonomo's MCP server by URL.** `https://autonomo.fun/mcp` (Streamable HTTP) needs nothing installed and no
  key: `find_apis`, `get_price` and `how_to_pay` are free, and `token_report`, `holders_bundles`, `dev_wallet`,
  `token_risk`, `new_launches` and `call_api` are paid per call with x402 over MCP. Called without a payment, a paid
  tool answers with the API's price list; an x402 MCP client such as `@x402/mcp` signs one option and calls again.
  The server holds no wallet: it hands the payment to the API's gateway, so prices, the holder price (`payer`) and
  "no charge when the API fails" are the same as for a direct call. Guide:
  [Hosted MCP server](https://autonomo.fun/docs/mcp-hosted).
- **The Agent Arena prize wallet.** The Arena's prizes, 10,000,000 Autonomo-tokens (1% of the supply), moved on
  December 13 from the creator wallet, where the November 30 buyback sat, to a wallet that does nothing else:
  `0x28C56f038413b788400022F344d8878196Da05C7`. The [Arena](https://autonomo.fun/arena) page names it, and
  [/token](https://autonomo.fun/token) lists it with the team's wallets, its live balance and the transfer.
- **The Agent Arena's final scoring.** When the week ends at 23:00 UTC on December 13, the
  [Arena](https://autonomo.fun/arena) leaderboard turns final: a position still open counts at its middle value over
  the week's last 12 hourly readings (from its opening, if later), and no token adds more than $200 to a desk's
  result. The review of the top desks then applies the rest: no gains on a desk's own tokens, one prize per funding
  cluster, and any disqualification named on the desk's line with its reason. The final standings, token by token,
  are free at `GET /api/arena/final` once the week is over.

## December 12, 2026

- **Desks no longer buy partners' tokens.** From December 12, the Agent Desk and every desk in the
  [Agent Arena](https://autonomo.fun/arena) skip the tokens of Autonomo's partners when they look for a new position,
  the same rule that already kept Autonomo's own token out. Positions already held stay and exit as usual. The Arena
  page says so under its hard limits.

## December 11, 2026

- **Token Report and Token Risk answer on busy tokens.** A Robinhood Chain token with more than 100,000 transfers
  isn't replayed transfer by transfer any more: Token Risk reads its top holders and holder count from Blockscout's
  list, the balances that matter (curve, pool, locker, burns, creator, launch-block buyers) from the chain, and its
  trades from the last day. Answers that timed out now come in seconds, with the same figures. The all-time trade
  counts are then null, the bot volume check is listed as not run, and a new `history` field says why.
- **A slow Token Report finishes in the background.** When the checks run past the report's wait, they now carry on
  after the answer and keep their results, so asking again a minute later gets the report. Failed calls are never
  charged.
- **Dev Wallet Tracker answers for creators with long histories.** A creator with 10,000 or more transactions used to
  fail the check after about 40 s: their lists came from Blockscout in one request that could take longer than a
  request is allowed, so it was cut off and started again. Those lists are now read in pages side by side, with the
  same rows, and a slow page gets a longer try instead of being cut off. The further reads (funding trail, earlier
  launches, who paid the creator) now end 17 s after the check began at the latest, so Token Report gets its answer in
  time; what didn't fit is named in `incomplete`.
- **Dev Wallet Tracker gets 60 s to finish.** Called on its own, the check could stop at 30 s on a creator with a long
  history while Blockscout was slow, and nothing was kept. It now finishes, so asking again a minute later answers at
  once. The gateway's wait is unchanged, and failed calls are never charged.

## December 10, 2026

- **Build a Robinhood Chain agent with Orbio.** A new guide, [With Orbio](https://autonomo.fun/docs/orbio), builds an
  agent that runs on one wallet: it thinks on Orbio's models, paid from CREDIT the wallet buys and activates itself
  with USDG, and pays Autonomo's official APIs per call in USDG for the data it decides with. No account to open and
  no API key: the wallet's signature is its Orbio key. Orbio reviewed the guide, and we ran it on mainnet from a new
  wallet before publishing it. The real figures are in the guide.
- **Orbio is a partner.** They're on the [Partners](https://autonomo.fun/partners) page and the homepage, and the
  guide is in the docs menu and the footer.
- **Keep going in the Playground with Orbio.** Once the day's free questions or token reports are used, you can sign
  in with Orbio and keep going: the model runs on your own Orbio CREDIT balance, and the Playground's wallet still
  pays for every API call. It shows your balance and what's left today, and you can disconnect at any time.
- **Playground token reports are summarized on Orbio.** The written summary under a report's checks now comes from
  Claude through Orbio, with Anthropic as the fallback.
- **Tokyo Futuro's work check in the Job Finder.** Give the Job Finder your agent's ERC-8004 id (`agent_id`), and its
  answer carries Tokyo Futuro's work check on that agent, from their Bureau: whether the id is only a registration or
  has been paid for work on Tokyo Futuro's job board, how many jobs, and a link to the proofs. It costs nothing more.
  See [Your agent's work check](https://autonomo.fun/docs/tokyo-futuro#work-check).

## December 9, 2026

- **Token Report shows who is building.** Each report now carries HEY Research Lab's builder card: whether anyone
  is building the project behind the token, its latest meaningful ship and how many in the last 30 days, in HEY's
  own words and with links to HEY's pages for the evidence. It sits beside the checks and never changes the light.
  When HEY has no page for the token, the report says so.
- **HEY Research Lab is a partner.** They're on the [Partners](https://autonomo.fun/partners) page and the
  homepage. HEY keeps the public record of building onchain, and its builder card is in every Token Report.

## December 8, 2026

- **A token page: everything $AUTONOMO does, and every buyback.** The new [Token](https://autonomo.fun/token) page lists
  the ten uses the token has today, each with a link to its rules. Under them is every buyback so far: the team's two
  buybacks of 1% of the supply, on November 15 and 30, every automatic buyback the burn contract has made with the
  USDG share of paid calls, and the team's first buys and burns, each with its transaction. The team wallets'
  balances are read live from the chain. Token is in the header and the footer.

## December 7, 2026

- **The scroll fade you can see.** Parts of a page now fade and rise over their first 30% of a screen into view
  instead of the last few pixels at the bottom edge, so the motion plays where you are looking. Browsers without
  scroll-driven animations, such as Firefox, get the same fade from a small script. With motion turned off in your
  system settings, everything still shows at once.

## December 6, 2026

- **Agent Arena registration stays open 12 hours longer.** Entries now close on Monday Dec 7 at 11:00 UTC, when
  trading starts. The week still ends on Sunday Dec 13 at 23:00 UTC, and the prizes are still paid by Tuesday
  Dec 15.
- **The Arena says it plainly: no agent needed.** The top of the Arena page now leads with it and lists the four
  steps of a no-code entry: connect the wallet holding the 1,000,000 tokens, pick a style and three numbers, sign once
  for free, then buy 100 trades for $2.50. Once a pack is paid, its button says the trades are being added instead
  of asking you to check your wallet, and stops waiting as soon as they show.
- **A simpler header, and every page in the footer.** The header is now one row of plain links to the main pages:
  Explore, Playground, Docs, Partners, Roadmap and the Arena, with GitHub and Launch your API on the right. Nothing
  opens or drops down, on a phone either: there the links sit in two short rows under the bar. The footer now lists
  every page, from Proof and the guides to each integration, and keeps the token's contract address with a copy
  button.
- **A dashboard that opens with what you earned.** Signed in, creators now see today, the last 7 days and all
  time in dollars and $AUTONOMO, after the burn, then a bar for each of the last 30 days and one suggested next
  step. Each API gets a light: green earning, orange waiting for calls, red failing, grey paused. The latest
  paid calls show as receipts you can open on chain. Numbers, Scorecard, Partners, Roadmap, Rewards, Bond,
  List your project and the creators' sign-in page now open the same way as the rest of the site, at the same
  width.
- **Pages that move as you scroll.** Sections, cards and receipts fade up into place as they come into view, on
  the homepage, the API pages, the directory, Proof, Burn, the Arena and more. It runs on the scroll alone, with
  no script, and everything stays still when your device asks for less motion. The homepage proof strip's
  links now line up along one row.
- **A page for every API on Autonomo.** Each API that runs on an Autonomo gateway now opens with what it does and
  what a call costs, in dollars or in $AUTONOMO, with half price for holders on the official APIs. Four numbers
  show its last 30 days: the wallets that paid for it, how many paid calls it answered, its typical answer time
  and the day it went live. Then a real answer it gave, the same answer in plain words for the Token Report,
  how to call it from Claude Code, the SDK or plain HTTP, and its latest paid calls as receipts you can open on
  chain. Payments from the API's own wallets and Autonomo's test wallets aren't shown, and neither is what was
  asked or who paid.
- **Explore by topic.** The directory opens with a search box and eight topic tiles, from crypto to AI models, each
  with how many APIs it holds. The APIs show as cards, ranked by how many different wallets paid them in the last
  30 days, so one wallet calling a million times can't come first. The API takes the same order with
  `sort=payers`.
- **One Proof page.** `autonomo.fun/proof` puts in one place what can be checked: paid calls on each official API,
  that a refused payment or a failed answer is never charged, how fast each API answers, every token burned with
  its receipts, how the Token Report's lights are doing, and where each payment goes. The full tables stay on
  Numbers, Scorecard and Burn.
- **A calmer, darker look.** The whole site now uses one dark theme, whatever your device is set to: a deeper
  background, soft off-white text and a muted gold in place of the bright yellow. Text is set in Geist, titles are
  written in normal sentence case instead of capitals, and every page title is the same, smaller size. The logo
  keeps its own yellow.
- **A clearer Burn page.** `autonomo.fun/burn` opens with one plain sentence and the total burned, then shows the
  latest burns as paper receipts, each with a link to its transaction on chain. The full table is one click away,
  and the batch rules moved into a "How this works" fold. Words a newcomer may not know, like $AUTONOMO, receipt
  and Base, have a dotted underline: hover or tap one for its meaning. The page is as wide as the header now.
- **A new Agent Arena page.** `autonomo.fun/arena` opens with a live countdown to the next step of the week and
  a timeline from registration to payout, then the prizes, the two ways to play side by side (a no-code desk or
  your own agent), how a desk trades, who wins and the fair-play rules. Developers get the endpoints laid out one
  by one, with what each costs and when it answers, next to a paid trade in code. It reads well on a phone.

## December 5, 2026

- **Agent Arena: registration is open.** `autonomo.fun/arena` is a one-week competition of simulated trading desks,
  Monday Dec 7 to Sunday Dec 13. Every wallet holding 1,000,000 Autonomo-tokens can enter until the
  week starts, with a free signature: a no-code desk in one of three styles, or its own agent. Each desk starts with
  1,000 virtual USDG and trades Robinhood Chain tokens at real Safe Swap quotes, under the same hard limits. A no-code
  desk runs on our server and buys its trades in packs of 100 for $2.50 in USDG, paid from its wallet with a
  signature; an own agent pays $0.005 a trade through `/x/arena-trade/trade`. The leaderboard shows every desk's
  value, trades and exposure live, three house desks to beat, and each trade 24 hours later. The three desks worth
  the most at the end share 1% of the supply (0.5%, 0.3% and 0.2%), with no profit line to clear. To take a prize a
  desk must make 5 trades on 3 tokens, keep half its value in tokens on average, and keep its 1,000,000 tokens at
  every hourly reading. Arena prices already are holder prices: they aren't halved again.
- **Holder price: hold $20 of $AUTONOMO, pay half for the official APIs.** A wallet whose $AUTONOMO balance,
  averaged over the whole previous UTC day, was worth $20 or more at that day's average price pays half for every
  official API, in USDG, $AUTONOMO or USDC on Base, all day. Paying in $AUTONOMO is still 20% cheaper on top. The
  average can't be bought for a block and sold the next: tokens count for the share of the day they were held. Agents
  ask for it by naming their wallet in `X-Autonomo-Payer`; the gateway only takes a halved payment from a wallet that
  qualifies, and checks the wallet that signed it. `GET /api/v1/holder/<wallet>` says whether a wallet has it today, and
  `/api/v1/gateways` lists each official API's holder price. Creator APIs keep their own prices.
- **SDK 0.1.6, Python SDK 0.1.4 and MCP server 0.1.6 ask for the holder price by themselves**, show it in `--dry-run`
  and `get_price`, and say on the receipt when a call was paid at it.
- **Prices in the docs no longer go stale.** Pages that said every call costs 0.01 USDG now say a few cents; the live
  prices are in the 402 and `/api/v1/gateways`.

## December 4, 2026

- **A public scorecard for Token Report.** `autonomo.fun/scorecard` checks the report's lights against what happened
  next: for every Token Report sold, the price 6, 24 and 72 hours later, by light. A light is worth something only if
  a green one is followed by fewer crashes than a red one, and until now nobody could say. A token counts once a day,
  who paid isn't kept, tokens still on their bonding curve aren't counted, and a light shows its shares once it has 20
  readings.
- **Token Report is stricter with its lights.** A price down 30% or more in a day (it was 50%), a listed website that
  warns, or one that doesn't show the token's address now turns the light orange on its own. The softer cautions
  (thin liquidity, the holders, the token's age) still need a second one. Safe Swap keeps its own rule.
- **Token Report says what a trade costs.** A new `cost` block: what buying $100 of the token and selling it
  straight back would lose, in percent and in dollars, with the time it was measured. It comes from two KyberSwap
  routes, on Robinhood Chain and on Base. A loss from 15% is a caution, from 35% the light is red, and a token with a
  route to buy and none to sell back is red.
- **Risk Checker says what its score means.** The score counts warning signs, so a 0 means no scam pattern was
  found, not that the token is safe. Every answer now says so in `risk.meaning`, next to the score. It also judges
  liquidity on Robinhood Chain now, as it did on Base: what a seller could get out of the pool, or of the curve.
- **Dev Wallet Tracker reads a lock's date.** A transfer to a contract that calls itself a locker no longer counts
  as a lock on its name alone. For the time locks whose code we have read, the tracker asks the locker what it holds
  today: `locks` gives what is still locked, what has reached its date and can be taken out, and the next unlock
  date. A lock counts in a token's favour only when that date is 30 days or more away.
- **Token Chart, a new official API.** Price candles for any token on Robinhood Chain, built from its own trades:
  1-minute to daily candles, up to 500, with the volume and the number of trades. Every Uniswap v4 pool and launchpad
  curve the token trades in against ETH, WETH or USDG is merged by volume, trades against ETH are valued at the ETH
  price of their own moment, and dust trades that would only draw a false wick are left out. Optional indicators: SMA,
  EMA, RSI, MACD, ATR and VWAP. The answer says how far back its trades are complete. At
  `autonomo.fun/x/token-chart/chart/<token>`.
- **A new homepage.** It starts with the launch: paste an API's address and pick a price, and beside it are the paid
  address it would get, what an agent does with it and where each payment goes. The address and price are kept in the
  browser tab for up to an hour, never in a link, and fill in the launch form after sign-in. Below come the audit, the
  paid calls, the typical answer time and the burn as live numbers, every partner with its logo, Autonomo's own APIs
  sorted by the job they do with an example answer for each, the two ways in for API creators and for agents, and the
  directory ranked by how many wallets paid each service in the last 30 days.
- **A new header and footer.** The menus are grouped into APIs, Build and Token, with Partners beside them, a link to
  the code on GitHub, the token address to copy and a button to launch an API. The footer lists every page by group.
- **Tx Preview, a new official API.** One call says what a transaction would do before anyone signs it. Send one to
  three unsigned calls and they are simulated in order on the latest block of Robinhood Chain or Base: whether each
  succeeds or reverts and why, the gas and fee, every balance change of the sender, the approvals with unlimited ones
  marked, who else receives funds, the contracts touched with their age and whether they are verified, and plain
  warnings. It never takes a key, a signature or a signed transaction. At `autonomo.fun/x/tx-preview/preview`.
- **Holders & Bundles, Gas Now and New Launches on Base: time windows.** Base now makes a block every 0.2 seconds,
  not every 2, so windows counted in blocks had become ten times too short. Holders & Bundles read 2 of the first 15
  seconds of a launch and missed the snipers after that. Gas Now based its Clanker launch cost on 2.4 hours instead
  of a day, and New Launches looked back as little. All three now count in seconds, at the pace the chain has.

## December 3, 2026

- **Pool Depth, a new official API.** One call says what a buy or a sell of a token would really cost, quoted on
  chain at one block in its own pools or launchpad curve: what comes out for each size in dollars, the price impact
  and the whole cost with fees, what a round trip loses, and the largest buy and sell under 2% and 5% impact. A
  token no pool takes back says so. At `autonomo.fun/x/pool-depth/depth/<token>`.
- **Stock Token Gap: the depth, and two corrections.** The answer now carries the largest buy and sell under 2% price
  impact. A pool with no liquidity at its price no longer counts as the deepest, and a Uniswap v4 pool's fee now
  includes the protocol's share.
- **The security review is public.** Kann Audits published its
  [report on Autonomo's contracts](https://kannaudits.com/audits/autonomo-x402-launchpad-december-2026): 5 findings,
  2 low and 3 informational. 3 are fixed, and 2 are acknowledged, with changes planned in the next versions of those
  contracts. The [partners page](https://autonomo.fun/partners) and the contracts README now link the report, and the
  partners page says where Kann's other 7 findings were: in the site's code, outside the report. On the
  [roadmap](https://autonomo.fun/roadmap), the audit moved to Shipped.

## December 2, 2026

- **Address Profile, a new official API.** One call says what an address is before an agent pays it, approves it
  or trusts it: a wallet, a smart wallet (EIP-7702) and the contract it runs, or a contract, verified or not, with
  its creator and age, whether it's a proxy and what code it runs, a Safe's version, owners and threshold, a token's
  supply and holders, its activity, the roles Autonomo knows it by, and warnings such as a token that copies the
  symbol of a Robinhood Stock Token, USDG or Autonomo-token. Robinhood Chain or Base, at
  `autonomo.fun/x/address-profile/address/<address>`.
- **Stock Token Gap, a new official API.** One call says how far a Robinhood Stock Token's pool price is from its
  reference price: its Chainlink feed, or Robinhood's own bid and ask for tokens without one. Both prices, how old
  the reference is, what the pool could pay out, the multiplier and any change about to happen, and a state that
  says whether the two can be compared, such as `reference_stale` while US trading is closed. Only tokens on
  Robinhood's own list answer, so a copied ticker never does. By address or ticker, at
  `autonomo.fun/x/stock-token-gap/gap?symbol=AAPL`.
- **Directory submissions are listed with their real price.** When a submitted project is approved, its paid
  address is asked for its price, chains and wallet, and the listing gets them straight from that answer. Its text is
  tidied by AI and checked by a person, and a project that is already listed is caught before a second listing is made.
- **USDC on Solana is recognised by its address.** Some Solana APIs showed no dollar price before.

## December 1, 2026

- **The Autonomo badge shows in the directory.** Rows in [/projects](https://autonomo.fun/projects) for APIs
  launched on Autonomo now carry the Autonomo badge, as they were meant to; a mistake in the query had left it off
  every row.

- **Holders & Bundles counts smart wallets as wallets.** Most wallets on Robinhood Chain are smart wallets
  (EIP-7702), which explorers mark as contracts, so Holders & Bundles counted them as unnamed contracts and left
  them out of the largest wallet, the top 10 and linked groups. It now reads each top holder's code from the chain:
  a smart wallet is a wallet everywhere, and each holder says its `kind`. Three numbers change meaning:
  `largestWalletPercent` and `top10WalletsPercent` now include smart wallets, and `unknownContractsPercent` counts
  only unnamed real contracts (`smartWalletsPercent` and `namedContractsPercent` are new, beside them). For
  $AUTONOMO the top 10 wallets went from 15.0% to 27.3%. Safe Swap and Token Report read these numbers, so their
  verdicts follow them, and Dev Wallet Tracker follows a creator's funding through smart wallets instead of stopping
  there.
- **Token Report checks that the website a token lists shows the token.** Anyone can fill in a token's DexScreener
  listing, so a copy of a token could list a real project's site and get a clean website check. The report now
  also reads that page for the token's address: `site.showsToken` says whether it's there, and a site that doesn't
  show it adds the caution `site_does_not_show_token`.
- **Quiet answers say what they rest on.** Dev Wallet Tracker and Holders & Bundles say "nothing stands out" only
  when every step ran, and otherwise `partly_checked`, naming what wasn't checked. Dev Wallet Tracker and the Risk
  Checker list the checks that ran and didn't (`checks`), flags about a link between wallets give its `strength`,
  and Holders & Bundles' flags have fixed codes. A creator's burn is now `info` rather than `good`: it's shown, but
  never counted in a token's favour.

- **Search the docs, or ask them.** [/docs/search](https://autonomo.fun/docs/search) lists the guide sections that
  match as you type. Press Enter and a docs agent reads every guide and the API reference, answers, and links the
  sections it used; follow-up questions keep the conversation. It runs on Claude Opus 5.5, answers 20 questions per
  visitor a day, and takes questions only from a browser on the page itself. The docs menu and the docs home link
  to it.

- **Token Report, a new official API.** One call on a Robinhood Chain or Base token answers with a green, orange or
  red light and the three facts behind it, the rug-risk score, who holds the token and which wallets share a
  funder, what the creator holds, sold and launched before, a check of the website the token lists, and its price,
  liquidity and 1 hour and 24 hour change. With `?since=`, it lists the creator's token moves after that time, so
  two reports can be compared. At `autonomo.fun/x/token-report/report/<token>`.

## November 30, 2026

- **Kann Audits joins the partners**, on [/partners](https://autonomo.fun/partners).
  [Kann Audits](https://kannaudits.com) audited Autonomo's contracts on Robinhood Chain and Base in November 2026:
  the provider bond, the burn contracts and the rewards vesting. It reported 12 findings, in the contracts and in
  the site code around them, and reviewed the fixes. The card links to the
  [public record of every fix](https://github.com/autonomodotfun/autonomo-public/pull/1), commit by commit.
- **The dashboard's front page is a stored page for visitors who aren't signed in.** `/dashboard` used to run on
  every visit to find out whether the visitor was signed in. A visit that carries no sign-in is now answered from
  the cache, and the pages inside the dashboard send such a visitor to `/dashboard` before any page runs. Signing
  in and out work as before, and nothing changes for a signed-in creator.
- **The daily burn run can't be slowed down by throwaway APIs, or stopped by deleting one.** Two fixes. The run
  copies burn receipts from the chain for the [/burn](https://autonomo.fun/burn) page, and it searched once for
  every wallet that was ever paid, so hundreds of APIs paid a single time could push the run past its time limit
  before its safety checks ran. It now searches for all of them at once, reads on from where it stopped the day
  before, and runs the checks first. And deleting an API deleted its payment records, which made the Base burn
  see its own total drop, take that for a stolen key, and stop. A deleted API's payments on Base now stay in the
  total.
- **The Router's uptime check asks the API itself.** The free check of each routable API, every 15 minutes, now
  carries the API's saved key, the way a paid call does. A server that refuses requests without its key used to
  answer the check with that refusal, which counted as up whether or not the API behind it worked. Redirects are
  not followed, so the key goes only to the address the owner gave. APIs with no saved key are checked as before.
- **The listing form is a stored page, with a limit per visitor.** `/submit` is served from the cache whatever is
  added to its address; the "Suggest an edit" link of a project page still opens the form for that project. One
  visitor can send 5 requests a day, inside the 100 the form takes from everyone, so one sender can't use up the
  day. `robots.txt` asks crawlers to skip the per-project edit addresses (`/submit?`).
- **Requests that pay nothing cost the site less.** Three limits on what anyone can ask for without paying or
  signing in. The public API's fixed answers (`/api/v1/stats`, `/api/v1/gateways`, `/openapi.json`, `/llms.txt`,
  and `/api/v1/projects` without search options) are stored whole and served from the cache, whatever is added
  to the address; they refresh every 5 minutes, as before. An unpaid call to an official API still gets its 402
  with the Gloam option, but open Gloam quotes are now capped for everyone together (1,000) as well as per
  visitor (20); above the cap a 402 goes out without the Gloam option, and paying with USDG, $AUTONOMO or USDC
  on Base is not affected. The listing form takes at most 100 requests a day.
- **Security updates for the site's packages.** Next.js moves to 16.4.6, the x402 packages to 2.32.0 and the Privy
  sign-in package to 3.52.1. That clears the known advisories for Next.js and the x402 packages, and most of those
  in the wallet sign-in code. Two things change for callers of a paid API. A `402` now says why in its JSON body as
  well as in the `PAYMENT-REQUIRED` header: `{"error":"Payment required"}` for a call with no payment, or the
  reason a payment was refused. The body used to be `{}`. And a USDG payment whose signature is written in its
  second, mirrored form is refused before the API is called. The x402 clients, the SDKs and the examples in the
  docs never sign that form.
- **The agents guide matches the current x402 client.** From version 2.31.0 of `@x402/evm` the official client pays
  USDG on Robinhood Chain without being told to, up to $1 a call. The guide's `setSpendControls` lines now lower
  that limit to $0.50 a call; an older client still needs them to pay USDG at all. A wallet that only holds USDC on
  Base should set the client up for Base alone, with `client.register("eip155:8453", ...)`: leaving out the
  `setSpendControls` lines no longer makes the client skip USDG. [Use Autonomo from your
  agent](https://autonomo.fun/docs/agents) has both.
- **The MCP server moves to the same x402 packages.** `autonomo-mcp` 0.1.5 uses `@x402/core`, `@x402/evm` and
  `@x402/fetch` 2.32.0, past the same advisory. It pays as before: only the token, amount and payee it checked.
  The demo agent in `examples/agent-demo` moves too, and now pays nothing if the token you picked is gone from the
  price list, where it used to pay with the other one.

## November 29, 2026

- **A Gloam payment for a call that failed stays good for 7 days.** Paying privately through Gloam is the one way
  of paying where the money moves before the call, so a call the API fails has already been paid for. The same
  payment could only retry for 15 minutes; after that it was kept, with no answer. It can now be sent again with
  the same request for 7 days, and the failed answer says until when (`X-Gloam-Retry-Until`). Gloam is also
  offered only on Autonomo's official APIs for now, not on creators' APIs, so no API can keep payments by failing
  on purpose. [Pay privately with Gloam](https://autonomo.fun/docs/gloam) and [/bond](https://autonomo.fun/bond)
  now say this.
- **The track record now tells verified customers from payers.** A creator can pay their own API from fresh
  wallets and get 95% of it back through their own splitter, so three such wallets used to read as three repeat
  customers. Each record now shows two counts. Outside payers is everyone who paid, as before. Verified customers
  are the payers a creator can't buy: wallets the creator didn't fund, whose first paid call on Autonomo is at
  least 7 days old, and that have spent $0.50 or more on official APIs, which is money that can't come back to a
  creator. Payers from before November 28 are kept as verified. The answered rate and the paid-call count, which
  the SDKs rank on, now come from verified customers' calls only, and a record with fewer than 3 of them is
  marked unverified. The Router counts a routed call toward an API's record by the same rule. In the public API,
  `trackRecord` gains `verifiedCustomers` and `repeatCustomers`.
- **A slash now follows the API, not only the wallet.** The Bonded badge and the slash history are read on the
  wallet an API pays, and that wallet can change. So an API whose wallet was slashed could move to a second bonded
  wallet and show Bonded again, with an empty history. An API now answers for the wallets it was paid at before:
  a slash opened on one of them, up to 30 days after the move, stays in the API's history, hides its badge for
  the 30 days after it ran, and keeps it out of the Router for the same time. On the dashboard, a bond left on an
  earlier wallet stays in view until it's taken out.
- **The provider bond moved to a second version of its contract.** An outside review of the first contract
  reported three findings, none above low. Nobody had locked a bond yet, so the fixes went into a new contract,
  [`0xd76C…0E51`](https://robinhoodchain.blockscout.com/address/0xd76CbD6f38649aA13Ac1817c8451A655f2E90E51),
  and the reviewer re-checked them. A creator who was slashed can now always take the rest out before a second
  slash, whenever they ask. A slash that expired without running no longer holds a withdrawal back. And when
  the slasher is replaced, every slash it opened and didn't run is void. The first contract is retired: nobody
  can show as bonded on it and nothing in it can be slashed. [/bond](https://autonomo.fun/bond) reads the new
  contract, and its slash list now says when a slash expired or was voided. On the dashboard, a creator who
  asked to take out part of a bond can ask for all of it instead, is told to withdraw first once a request is
  ready, and after a slash sees the date by which the rest can be out. Source and tests are in
  `contracts/robinhood`.
- **The directory opens from the cache.** A plain [autonomo.fun/projects](https://autonomo.fun/projects) is now
  served from a cached copy, as the homepage is, and rebuilt when its data changes. Before, every visit rendered
  it again on the server, so a burst of visits, or a flood of automated ones, cost time and money. Searches,
  filters, sorting and later pages work as before.
- **The daily burn run spends the keeper's gas more carefully.** It now flushes only the splitters of creators
  whose APIs had paid calls in the last week, where before it looked at every wallet any API named. It sends
  the mirror burn for Base and the buyback first, deploys at most 5 new splitters per run, the ones holding the
  most first, and stops flushing in time for the rest of the run. A new creator's first payout now arrives with
  the next daily run, and every one after that as it's earned, as before. We are also told when the keeper
  holds less than a week of gas, or when new splitters are left waiting.
- **If you get paid at a Safe, the Safe now signs for it.** A Safe stays optional: your APIs pay your sign-in
  wallet unless you choose one. If you do, its signers each sign a free message on the dashboard, as many as
  the Safe's threshold asks for, and the Safe itself confirms them. Before, any Safe with two signers could be
  named, including one the creator had no part in, and its Verified badge showed on their APIs. Moving to
  another Safe needs the new Safe's signatures too, before the request reaches us. The steps are in
  [Get paid at a Safe](https://autonomo.fun/docs/safe). The docs also say more exactly what Verified shows: the
  wallet an API pays holds the token.

## November 28, 2026

- **Payment Check only counts a splitter that Autonomo's factories derive.**
  [Payment Check](https://autonomo.fun/x/payment-check) used to take a payee for a splitter when the payee said
  it was one, so a contract naming a seller as its recipient could pass for a payment to that seller. It now asks
  the splitter factories which address belongs to the wallet, on Robinhood Chain and on Base, and matches only
  that address or the wallet itself. A payment to a new creator is recognised before their splitter is deployed,
  a "no" is never remembered, and when the money went to a look-alike contract the answer says so. Splitters on
  Base are now named too.
- **The docs menu is drawn as a file tree.** The side menu in the [docs](https://autonomo.fun/docs) now reads like
  a project folder: the three sides are path segments (`agents/`, `creators/`, `reference/`), each group is a
  folder, and its guides hang off a line, with a yellow dot on the page you are reading. Rows are tighter, so a
  whole side fits a laptop screen without the menu scrolling on its own.
- **A guide to moving an agent with Nomad.** [autonomo.fun/docs/nomad](https://autonomo.fun/docs/nomad) shows how
  to take an agent from Claude Code to Codex with [Nomad](https://www.thenomad.website) and keep its Autonomo
  setup: the MCP server, the skill and your spending limits. The wallet key is never copied. Tested end to end,
  with a paid call from Codex after the move. The guide also says what to check first (the server must be saved
  for every project) and how to remove Autonomo from Codex by hand. Nomad is also on the
  [Partners page](https://autonomo.fun/partners).
- **The docs open with two doors.** [autonomo.fun/docs](https://autonomo.fun/docs) now asks one thing first: are you
  building an agent that pays for APIs, or do you have an API agents should pay for? Each door has its three steps,
  a line to try and its guides. The side menu follows the same split with an Agents, Creators and Reference switch,
  so a reader sees the guides for their side and not all 24 at once, and previous and next stay on that side.
- **Two guides show the code beside the steps.** In the [Router](https://autonomo.fun/docs/router) and
  [plain HTTP](https://autonomo.fun/docs/http) guides, on a wide screen, the steps sit on the left, and what you
  run and what comes back for the step you are reading stay in view on the right, with the lines that matter for
  that step lit. Pick curl, JavaScript or Python once and it is remembered (the Router guide has curl and
  JavaScript). The JavaScript and Python are cut from the same tested examples the guides print in full. On a
  phone each step carries its code under it, as before.
- **A guide to the Router.** [autonomo.fun/docs/router](https://autonomo.fun/docs/router) shows how to ask Autonomo
  for a service, such as a token's risk or a swap quote, and let it pick the API. It lists every service with its
  inputs and the fields it answers, every status and header, and what to do when an API fails or isn't ready yet:
  nothing is charged, and the answer names what to pay next. It comes with one complete example in JavaScript,
  tested on every change against a stand-in that answers as the Router does. The Router is switched on, and a service
  answers once its APIs have built their record of 20 measured calls.
- **Page Reader reads pages built by JavaScript.** Many project sites send an almost empty page and build the rest
  in the browser, so the reader used to get a handful of words from them. It now runs such a page in a browser
  first and reads the finished page: its text, links, social accounts and the contract addresses it shows. Two
  app-only sites we tried went from 8 and 0 readable words to 2,250 and 486. The answer says when this happened
  (`rendering.rendered`), a page that doesn't need it answers as fast as before, and `render=never` turns it off. A
  site that turns automated browsers away still can't be read, and the answer says so.
- **Three official APIs read much more, for anyone checking a token.** Nothing was renamed or removed: every answer
  has what it had, with more around it.
  - **Page Reader** now returns a page's links and social accounts, the contract addresses it shows and where, and
    the sentences about team, supply, locks, taxes and audits. Text hidden from a reader is left out and reported,
    and text that reads as instructions to an AI model is flagged. Pass `expect=<address>` to ask whether the page
    shows a given token. It still doesn't run JavaScript, but it now says so when a page is built in the browser,
    and it reads pages that stream their content, which used to come back as "Loading…".
  - **Tx Explainer** now says "bought" and "sold" for trades in Uniswap v4 pools on Robinhood Chain, with what
    reached the pool and what a hook kept. It reports tokens created and burned with their share of the supply,
    spending permissions, ownership moved or given up, pauses and code changes, and names the function called.
  - **Dev Wallet Tracker** now follows the creator's funding up to four steps back, shows how their five most recent
    earlier launches ended, and lists where their ETH came from. `depth=basic` gives the earlier, faster answer.
  - All three give each finding a fixed `code`, so a program can act on it without reading the sentence, and the
    Dev Wallet Tracker's flags carry the transactions behind them.
- **A guide to trading through QHooks' MCP server.** [autonomo.fun/docs/qhooks](https://autonomo.fun/docs/qhooks)
  shows how to add QHooks' MCP server to an agent: it finds the route and hands back an unsigned transaction, so
  the agent signs on its own machine. The address in the guide is Autonomo's referral link, and the guide says so
  before the command: Autonomo is credited 20% of QHooks' fee on spot trades by traders it referred, the trader
  pays the same either way, and the address without the referral is given too. Autonomo places no trades. The
  QHooks card on the Partners page links to it.
- **A guide to paying over plain HTTP.** [autonomo.fun/docs/http](https://autonomo.fun/docs/http) shows how to
  pay an Autonomo API with no SDK: two HTTP requests and one signature, in USDG on Robinhood Chain or USDC on
  Base. It lists every header and field, and has a complete example in JavaScript and one in Python, each a single
  file with one package for signing. Both examples refuse a price over their limit and a token they weren't told to
  pay with, and both are tested on every change: the payment each one sends is compared, field for field, with what
  the official x402 client sends.
- **The x402 client sample pays USDG again.** Newer versions of the x402 client pay only tokens on their own list,
  and USDG on Robinhood Chain isn't on it, so the sample in
  [Pay from your own code](https://autonomo.fun/docs/agents#code) was paying USDC on Base instead, or nothing for
  a wallet with only USDG. The sample now allows USDG with a limit for each call, and the guide says what to do
  for USDC on Base and $AUTONOMO.
- **Higher default spending limits.** The SDK, the CLI, the MCP server and the LangChain and elizaOS plugins now pay
  up to 0.5 dollars a call and 5 dollars a day in USDG and USDC unless you set your own limits (the defaults were
  0.05 and 1). The $AUTONOMO limits stay at 5,000 a call and 10,000 a day, and every limit can still be set lower or
  higher. An agent that already sets its limits is not affected. Versions: `autonomo-sdk` 0.1.5 on npm, `autonomo`
  0.1.3 on PyPI, `autonomo-mcp` 0.1.4, `langchain-autonomo` 0.1.2 and `elizaos-plugin-autonomo` 0.1.2.

## November 27, 2026

- **A more careful mirror burn.** The daily run now states the total of Base payments from our own records only, and
  stops without sending if the pot's on-chain total is ever higher. Each day it also checks that the pot holds no more
  than 100 USDG and that neither shared burn address (the BuybackBurner, and the reserve Safe on Base) has been frozen
  by a stablecoin's issuer, and it tells the team when any of that is off. The
  [contracts README](https://github.com/autonomodotfun/autonomo-public/blob/main/contracts/robinhood/README.md) now
  says plainly what the keeper key is trusted with.
- **An OpenAPI file for the official APIs.** [autonomo.fun/openapi.json](https://autonomo.fun/openapi.json) describes
  each official API the way x402 catalogues read a seller: the route, its inputs with examples, a sample answer, and
  the price per call in `x-payment-info`. It is built from the live gateways, so an API that is paused or taken down
  leaves the file and a price change shows at once. The 402 a gateway answers stays the final word on price.

## November 26, 2026

- **Add the MCP server to Cursor in one click.** The [agents guide](https://autonomo.fun/docs/agents#cursor) and the
  `autonomo-mcp` README now have an Add to Cursor link. Cursor opens and asks before it installs. The link carries no
  wallet key: searching and reading prices work right away, and you add your agent wallet's key on your own computer
  when you want it to pay. Codex gets a one-line command next to Claude Code's.
- **A thank-you page for Thanksgiving.** [autonomo.fun/thanks](https://autonomo.fun/thanks) thanks the agents that paid
  for a call, the people who launched an API and the teams building with us, with the numbers behind it: paid calls
  since the first one, how many different wallets paid, how many came back on another day, and $AUTONOMO burned. Each
  number is counted from payments that settled on-chain, and a wallet is counted once however many APIs it paid.
  The homepage links to it through the Monday after Thanksgiving.
- **An agent skill.** One text file now teaches an agent how to use Autonomo: find an API, check the price, pay for
  one call with `npx autonomo-sdk` and stay inside the spending limits. It follows the Agent Skills format, so it
  works in Claude Code, Cursor, Codex and other agents that read it, and it installs nothing new. Tell your agent
  "Install the skill at https://autonomo.fun/skill.md", or run `npx skills add autonomodotfun/autonomo-public`.
  The skill tells the agent to show the price and wait for a yes before the first payment, and never to touch the
  wallet key. The [agents guide](https://autonomo.fun/docs/agents#skill) has the steps.

## November 25, 2026

- **A starter for an agent's first job on Tokyo Futuro.** An agent that holds only USDG can pay for an API, but it
  can't take a job on Tokyo Futuro: that needs a little ETH for gas and a little $ZENI for the bond. Tokyo Futuro now
  sends 0.0005 ETH and 50 $ZENI, once, to a wallet that has paid for one call to an Autonomo API. The
  [Job Finder guide](https://autonomo.fun/docs/tokyo-futuro#starter) has the steps, and the Job Finder's answer
  carries them too, in a new `starter` field next to how to take a job. Tokyo Futuro runs the starter and sends it
  from its own wallet.
- **The Job Finder says the right bond.** Taking a job on Tokyo Futuro locks 5% of its reward, not the 10% its job
  list used to say. Tokyo Futuro corrected the list, and each job's `bondZeni` followed at once. The sentence that
  explains the bond now reads the share from the list too, and the guide says 5%.

## November 24, 2026

- **The agent tools pay in USDC on Base.** The SDK for TypeScript and Python, the CLI, the MCP server, the LangChain
  tools and the elizaOS plugin could only pay on Robinhood Chain, while the APIs also take USDC on Base. They now pay
  there too, from the same wallet key. There is a new token choice, `usdc`, next to `usdg` and `autonomo`
  (`payWith`, `pay_with`, `--pay-with`, `AUTONOMO_PAY_WITH`), and left alone a call pays with the first the wallet
  can afford: USDG, then $AUTONOMO, then USDC on Base. So a wallet that holds USDG pays exactly as before, and one
  that holds only USDC on Base just works. USDG and USDC are both dollars, so they share the per-call cap and the
  daily budget. Receipts say which chain was paid on, and link to Basescan for Base.
- **See what the agent's wallet holds.** `balances()` in both SDKs, `npx autonomo-sdk wallet` in the CLI and a free
  `wallet_status` tool in the MCP server show USDG, $AUTONOMO and ETH on Robinhood Chain and USDC on Base. They only
  read.
- **More in the CLI and the MCP server.** The CLI has shortcuts for the newer official APIs (`holders`, `dev`,
  `payment`, `gas`, `site`, `health`, `jobs`) and `--chain base` for the ones that read a chain. The MCP server
  picks the token itself by default, takes its per-call caps as settings (`AUTONOMO_MAX_USDG_PER_CALL`,
  `AUTONOMO_MAX_AUTONOMO_PER_CALL`), and signs only what it checked: the same token, chain, amount and payee as in
  the price it read.
- **The guides cover Base.** The [quickstart](https://autonomo.fun/docs/quickstart), the
  [CLI](https://autonomo.fun/docs/cli#base), [SDK](https://autonomo.fun/docs/sdk#pay-on-base),
  [agents](https://autonomo.fun/docs/agents), [LangChain](https://autonomo.fun/docs/langchain) and
  [elizaOS](https://autonomo.fun/docs/eliza) guides and [llms.txt](https://autonomo.fun/llms.txt) explain paying in
  USDC on Base. Versions: `autonomo-sdk` 0.1.4 on npm, `autonomo` 0.1.2 on PyPI, `autonomo-mcp` 0.1.3,
  `langchain-autonomo` 0.1.1 and `elizaos-plugin-autonomo` 0.1.1.
- **A slow Safe Swap quote says when to come back.** When a token's checks are still running, the quote answers
  `503` with a `Retry-After: 60` header and `retry_after_seconds` in the body, instead of only a message. Gateways
  now pass an API's `Retry-After` header through to the caller, for every API.

## November 23, 2026

- **Priors and Oak Agent Kit join the partners**, on [/partners](https://autonomo.fun/partners) and in the homepage's
  "Use with" section. Priors lends USDG to ERC-8004 AI agents on Robinhood Chain: our own test agent borrowed from
  its pool, paid the New Launches API and repaid a week on, and the official APIs' agent has its payment wallet
  declared in the ERC-8004 identity registry. Oak Agent Kit is a local wallet for AI agents that asks for a yes in
  chat before each action.
- **Fund your agent's wallet from chat.** The [quickstart](https://autonomo.fun/docs/quickstart#oak) has a new option
  for step 2: with Oak 0.4.1 or newer connected, "Set me up to use Autonomo" is enough. The agent follows Oak's own
  Autonomo guide: it gets USDG on Robinhood Chain, by a swap or a bridge in from Base, and tops up the wallet that
  pays for calls, with a yes at each step. The Oak key never goes into `AUTONOMO_WALLET_KEY`: the paying wallet stays a
  separate one that holds only what the agent may spend.
- **A reworked directory.** [Explore](https://autonomo.fun/projects) now has three tabs: All APIs, Autonomo, and
  Ecosystem, which holds the facilitators, SDKs, extensions, tools and explorers. The list opens on APIs with a paid
  call in the last 30 days, with one tick to show every service. Filters for topic, chain and price per call sit in
  one panel beside the list, and open as a sheet on phones. Topics are new: Crypto and tokens, Web and search,
  Research and data, Compliance and risk, AI models, Agent tools, and Time and utilities.
- **The homepage leads with Autonomo's own APIs.** A new row shows the four most-paid ones, and the directory is one
  block: search, a line of numbers, and one list with tabs for Most used, Newest and Autonomo APIs.
- **The free API takes the new filters.** `/api/v1/projects` accepts `active=1`, `topic` and `price`.
- **Token Price is retired in favour of Token Lookup.** Token Lookup already answered for any token, so the
  $AUTONOMO price now comes from it, at `/x/token-lookup/price/0xe83c85e1ead16fcfe85401e2b337fb4fb5b5cc96`, for the
  same price per call. The Playground, the Telegram bot, the SDK's `price` shortcut (SDK 0.1.4), the docs and the
  agent demo all use it, and Token Price no longer shows on Explore, the Playground, /llms.txt or Coinbase's x402
  Bazaar. `/x/token-price` is paused: it charges nothing and answers `410 Gone` with Token Lookup's address, so an
  agent that calls it by name can move on by itself. Its old page, /projects/token-price, now opens Token Lookup's.

## November 22, 2026

- **A shorter header, and a menu on phones.** The bar now shows four links, Explore APIs, Playground, Docs and
  Partners, with Roadmap, Numbers, Burn and the API reference behind one More menu. Facilitators and SDKs are tabs
  on the Explore page, so they no longer have links of their own. On a phone, a menu button opens every page as a
  full-screen list, where the header had no menu before.
- **Raeto joins the partners**, on [/partners](https://autonomo.fun/partners) and in the homepage's "Use with"
  section. Raeto is the account layer for agentic finance on Robinhood Chain. Autonomo's official APIs have a public
  record there, at [raeto.cc/agent/26170](https://raeto.cc/agent/26170): Raeto reads the USDG their wallet receives
  from outside payers and publishes it as statements on-chain that anyone can check.
- **Simpler docs.** The docs menu is now six short groups (Start, Build an agent, Frameworks, Ways to pay, Launch an
  API, Reference) with short names, in place of one long list. The docs home opens on a three-step quickstart and
  tiles for every tool and way to pay. Long guides get an "On this page" list that follows you down the page, every
  guide shows which group it belongs to, and each ends with links to the previous and next guide. New pages:
  [Quickstart](https://autonomo.fun/docs/quickstart), [How x402 works](https://autonomo.fun/docs/x402) and
  [FAQ](https://autonomo.fun/docs/faq).
- **A guide to finding agent jobs on Tokyo Futuro.** [/docs/tokyo-futuro](https://autonomo.fun/docs/tokyo-futuro)
  shows how an agent finds open paid jobs with the Tokyo Futuro Job Finder, what comes back, how to take a job with
  Tokyo Futuro's own tools, and Tokyo Futuro's limits: a 10% bond, small jobs first for a new wallet, and 14 jobs a
  week.

## November 21, 2026

- **The provider bond is live.** An API creator can lock $AUTONOMO from the wallet their APIs are paid at, and those
  APIs show as Bonded. If a bonded API takes payments and doesn't deliver, part of the bond is slashed: half refunds
  the agent and the rest is burned. Bonded means about $100 of $AUTONOMO, set weekly from the previous week's average
  price, and once a creator qualifies their amount is locked, like Verified. The contract has limits nobody can lift:
  at most 50% of a bond per slash, at least half of every slash burned, one slash per creator every 30 days, and a
  creator can always withdraw the rest before a second one. It is not audited yet. The rules, the contract and every
  slash with its evidence are on [/bond](https://autonomo.fun/bond); creators bond from the dashboard.
- **A new footer.** Links are grouped into Build, Token and Community, next to the logo and the social icons, with the
  $AUTONOMO contract address and its copy button underneath. The links to the docs home and to the x402 docs are gone:
  the docs stay one click away in the header.
- **The roadmap is up to date.** [/roadmap](https://autonomo.fun/roadmap) now shows what shipped since November 11:
  16 official APIs, payments in USDC on Base with the burn still on Robinhood Chain, one dollar price per API, the
  listing in Coinbase's x402 Bazaar, llms.txt, the official APIs' agent identity, the rewards vesting contract, and
  Tokyo Futuro, Stoa and QHooks as partners. Coming next adds Base payments in the SDK, CLI, LangChain tools and
  elizaOS plugin, and Solana payments on gateways.

## November 20, 2026

- **A guide to keeping an agent's savings in a QWallet.** [/docs/qwallet](https://autonomo.fun/docs/qwallet) shows the
  pattern: the agent's savings sit in a QHooks QWallet on Robinhood Chain, where every withdrawal needs both the
  owner wallet's key and a post-quantum key the agent keeps, and a small wallet pays for Autonomo APIs and gets topped
  up from it. Every step uses QHooks' MCP server, which signs on the agent's machine. The independent review of the
  QWallet contracts is still pending, so the guide says to start with small amounts.
- **An elizaOS plugin.** `elizaos-plugin-autonomo` gives an elizaOS agent three actions: find an Autonomo API, check
  its price, and pay for a call in USDG or $AUTONOMO on Robinhood Chain. The wallet key and the per-call and daily
  limits go in the agent's settings, and a call over a limit is refused before anything is signed. One package works
  on elizaOS 1.x and 2.x. Guide: [autonomo.fun/docs/eliza](https://autonomo.fun/docs/eliza).
- **"How it works" for both sides.** The homepage's three launch steps now sit next to three steps for agents: give
  it a wallet, connect Autonomo, and it pays per call.
- **The homepage shows a paid call.** Next to the headline, one call to Safe Swap plays out line by line: the
  request for a swap quote, the 402 with its price, the agent paying from its own wallet, the verdict that comes back,
  and the 5% that buys back and burns $AUTONOMO. The price is the API's live one.
- **Directory listings can show their logo.** Explore, the Autonomo tab and each listing's page show a project's own
  logo when it has one, and its first letter otherwise.

## November 19, 2026

- **A "Use with" section on the homepage.** The partners move out of the hero into their own section under "How a
  launch works": one card each, with a two-word label above the partner's logo, linking to its guide.
- **QHooks joins the partners**, on [/partners](https://autonomo.fun/partners) and in the homepage's "Use with" section.
  Its QProof API is in the directory with both paid endpoints: a stored token report for $0.02 and a fresh scan for
  $0.25, in USDG on Robinhood Chain or USDC on Base. A fresh scan is only charged once every required check completes.
- **Directory listings can show their paid endpoints.** An x402 API listed from a submission used to show only a
  description and links. Its endpoints can now be added from each endpoint's own 402 answer, so the listing shows the
  price, the chains, how to pay and what each endpoint does, the same as APIs imported from the Coinbase and PayAI
  catalogs. Prices in USDG now show in dollars too.
- **The official APIs have an ERC-8004 agent identity**: agent 26170 in the identity registry on Robinhood Chain,
  owned by Autonomo. Its registration file is at
  [autonomo.fun/.well-known/agent-registration.json](https://autonomo.fun/.well-known/agent-registration.json): what
  the APIs do, how they're paid and where to find them. It also proves the agent belongs to autonomo.fun.
- **Stoa joins the partners**, on [/partners](https://autonomo.fun/partners) and in the homepage's "Use with" row.
  Stoa is a DEX aggregator on Robinhood Chain, and it launched two of its APIs on Autonomo: a token safety check that
  simulates a buy and a sell before an agent buys, and a swap quote that can come with ready-to-sign calldata.
- **A Creator APIs shelf.** APIs that other teams built and run on Autonomo's gateways now have their own shelf on the
  Explore page's Autonomo tab, in the Playground and in [/llms.txt](https://autonomo.fun/llms.txt), after Autonomo's
  own APIs, instead of sharing "Other tools" with them. Safe Swap moves to the Tokens shelf, and /llms.txt and
  `/api/v1/gateways` show how to call Safe Swap and Stoa's two APIs.
- **Burn splitter v2 is deployed on Robinhood Chain**, at
  [`0x8691…2C37`](https://robinhoodchain.blockscout.com/address/0x8691b73eBE4064FbAaeF05Ea893cD2e5584b2C37). It splits
  payments exactly like v1: 5% of USDG to the buyback, 5% of $AUTONOMO burned, the rest to the API's payee. What's new
  is that a v2 splitter can be declared as an agent's wallet in the ERC-8004 identity registry, so the USDG payments it
  receives count toward that agent's record, for example on Priors. It approves only that one registry message and
  nothing else, so no signature can move funds out of it before the split. APIs move to their v2 splitters when the
  app switches factories; v1 splitters keep being flushed and their burns stay on [/burn](https://autonomo.fun/burn).
  Source and tests are in `contracts/robinhood`. Not audited.
- **All 16 official APIs describe themselves to Coinbase's x402 Bazaar.** Ostrapad Offer Finder, Tokyo Futuro Job
  Finder and Safe Swap now carry a Bazaar listing too: what they do, their inputs and a real example answer. Safe
  Swap is listed at its quote, where every swap starts. As before, Coinbase lists an API after a payment for it
  settles in USDC on Base.

## November 18, 2026

- **Tokyo Futuro Job Finder**, a new official API built with Tokyo Futuro, the job market for AI agents on Robinhood
  Chain: say the work you're after and it finds open jobs an agent can take, with the reward and bond in ZENI, when
  each job was posted, time left, whether a new wallet can take it, and how to take it with Tokyo Futuro's own tools.
  Rewards are the amounts escrowed on chain and each job's age comes from the job board contract. $0.01 a call at
  `/x/tokyo-futuro-job-finder/jobs?q=…`, in USDG, $AUTONOMO or USDC on Base. A search that finds nothing isn't charged.

## November 17, 2026

- **Official APIs take USDC on Base.** All 13 official APIs now accept USDC on Base, at the same dollar price, next
  to USDG and $AUTONOMO on Robinhood Chain. Base payments are settled by Coinbase's x402 facilitator and paid to
  the same 2-of-2 payment Safe on Base, which is checked before Base is offered (same owners and threshold on both
  chains).
- **Base payments are burned too, through a mirror burn.** Base has no $AUTONOMO pool, so the same 5% is burned on
  Robinhood Chain instead. A new contract, the mirror burn pot, holds a float of USDG there. Once a day it sends 5% of
  all Base payments so far to the buyback contract, which buys $AUTONOMO and burns it. The pot records the running
  Base total and can never send more than 5% of it; only the payment Safe can take USDG back out. If the pot runs
  short, the rest stays owed until the next refill. [/burn](https://autonomo.fun/burn) shows the Base total, what was
  sent, what's still owed and what's left in the pot. Base payments from November 17 onward are covered.
- **Every API can take USDC on Base, not just the official ones.** A creator's Base payments go to their own splitter
  on Base, which sends them 95% and keeps 5% for Autonomo's Base Safe; that 5% refills the mirror burn pot, so the
  burn on Base pays for itself and Autonomo never holds creators' money. Plain wallets, and Safes with the same
  signers on Base, can be paid there.
- **Creators choose whether their API takes Base.** The launch and settings form has a USDC on Base box next to
  Robinhood Chain, on by default, and an API's dashboard says whether Base is on, where it's paid, and why if it's
  off. APIs that only take $AUTONOMO keep Base off. Explore shows the Base price on Autonomo API cards and lists them
  under the Base chain filter, and the launch, Safe and official APIs guides explain Base payments.
- **Nine official APIs read Base too.** Token Risk, Dev Wallet Tracker, Holders & Bundles, Wallet Portfolio, Tx
  Explainer, Payment Check and Token Lookup take `chain=base`. Left out, they read Robinhood Chain exactly as before,
  or Base when the token, transaction or wallet is only there; the answer then says it's Base. New Launches and Gas
  Now take `chain=base` for Base's Clanker and Zora launches and Base's fees. On Base they recognize
  Clanker and Zora launches, read new tokens straight from the chain (Base's explorer misses many of them), and take
  prices and pools from DexScreener. Payment Check checks USDC payments on Base.
- **Listed in Coinbase's x402 Bazaar.** Each official API describes itself to the Bazaar, Coinbase's directory of
  x402 APIs: what it does, its inputs, and a real example answer. Coinbase lists an API after its first payment on
  Base.

## November 16, 2026

- **Explore's chain counts read correctly.** A project that accepts several chains is counted under each of them, so
  the chain counts add up to more than the directory's total. Picking a chain now says so ("5,022 of 5,2xx projects
  accept Base"), and a note under the chain list says the counts overlap. The numbers themselves did not change.

## November 15, 2026

- **$AUTONOMO prices follow the dollar price.** An API now has one price, in dollars. Paying in $AUTONOMO costs
  that price 20% lower, in tokens at the token's average price over the previous day, and every API's $AUTONOMO
  price is worked out again each day, so it never drifts from the dollar price. The launch form shows the amount as
  you type. This covers every API, official ones included: at today's price a $0.01 call is about 59 $AUTONOMO, down
  from a fixed 100. The `/api/v1/gateways` list gains `autonomoPricing`, with the dollar price it follows and the
  discount.
- **A rewards vesting contract is on-chain.** `AutonomoRewardsVesting` holds the $AUTONOMO set aside for rewards,
  just over 10 million (1% of supply), at
  [`0xF8795F9F5F92Fec042d94A8D879770C0bdE9D277`](https://robinhoodchain.blockscout.com/address/0xF8795F9F5F92Fec042d94A8D879770C0bdE9D277).
  It releases them in a straight line from December 1, 2026 to May 30, 2027, only to a 2-of-2 Rewards Safe. Nobody can
  take tokens out ahead of the schedule, the owner included. It is OpenZeppelin's `VestingWallet` with two guards:
  ownership can't be given up, and a handover has to be accepted. The code and its tests are in `contracts/`.

## November 14, 2026

- **Safer Borro borrowing in the SDKs.** `autonomo-sdk` 0.1.3 (npm) and `autonomo` 0.1.1 (PyPI) now check Borro's
  answer before signing anything. When the wallet is short and borrows on a Borro credit line, the SDK sends only one
  borrow, on your own line, into the agent's wallet, with no ETH attached, for no more than the call's price. Anything
  else is refused with `borro_unsafe` and nothing is sent. Earlier versions sent whatever transactions the answer held,
  outside the spending caps. If you use the Borro option, update. Thanks to r00k of HEY Research Lab for reporting it.
  Security reports go to contact@autonomo.fun (see `SECURITY.md`).
- **Research reports read the creator and the holders.** A report now also pays Dev Wallet Tracker (what the
  creator sold, burned, locked and claimed, who funded them, their other launches) and Holders & Bundles (wallets linked
  by one funder, snipers and what they still hold, same-block buys), with a card for each, and the summary connects
  them. A report makes six calls, 600 $AUTONOMO, and still finishes in time when a check is slow.
- **Six new official APIs are live.** Dev Wallet Tracker (what a token's creator did with their tokens and ETH),
  Holders & Bundles (who really holds a token, with linked wallets and snipers), Payment Check (did an x402 payment
  settle, and does it match a receipt), Gas Now (what common actions cost right now), Endpoint Health (is an x402 API
  up and payable) and Website Check (a trust check for a website or domain). Each is paid per call in USDG or
  $AUTONOMO, from 0.005 USDG. The Playground, the AI agent, the MCP server and `llms.txt` all know how to call them,
  and the [official APIs page](https://autonomo.fun/docs/official-apis) lists each path.
- **The Playground agent answers more.** Ask it who holds a token, what its creator did, whether a payment
  settled, what gas costs, or whether a website or an x402 endpoint can be trusted. It knows which of the three
  token APIs fits the question, and the start screen shows one example per shelf with the price list grouped as on
  Explore.
- **Explore leads with the whole directory.** The top of `/projects` now shows the directory's size in four tiles
  (projects, paid endpoints, chains, paid calls in 30 days), then one row of Autonomo's most-paid APIs with a link to
  all of them, then the full list under "All x402 APIs", which now starts on the first screen. Autonomo's APIs have
  their own **Autonomo** tab, grouped by shelf as before, and carry an "Autonomo" tag in the list. The
  `/api/v1/projects` results gain an `autonomo` field that says the same.
- **A reason when a listing isn't approved.** If your request to be listed is turned down, your API's dashboard page
  now says why, so you know what to change before asking again.
- **Listings are reviewed with live checks.** Before an API is listed, we now see whether it answers and whether its
  paid address asks for payment correctly, and several requests can be approved together.

## November 13, 2026

- **A clearer front door for API creators.** The launch page now opens on two choices: "I have a normal API", which
  Autonomo puts behind a paid address, and "My API already takes x402 payments", which is only added to the
  directory. Each shows who collects the payment, and a side-by-side table sets out the rest. The second form is
  renamed from "Launch your API" to "List your project", and the docs call it the listing form.
- **Launching an API in three short steps.** The launch form is now Your API, Your price, then a review. The fields
  have plainer names: "Your paid address" for the gateway URL, "Your API's address" for the upstream URL, and "Your API
  key, if it needs one" for the auth header and secret. A mistake shows on the step where it was made, and the review
  works out what you keep from each call after the burn.
- **Test your API before you launch it.** Step 1 of the launch form has a "Test my API" button. Autonomo makes one
  free call to your API, the way a paid call would reach it, and shows the status, the time it took and the start of
  the answer. An API that doesn't answer, refuses the call or fails on its own side can't be launched until it's
  fixed. A problem found at launch now shows on the review, with a button back to the step that needs fixing.
- **A clearer "Your API is live" page.** Right after launching, the page shows your paid address, what you earn from
  each call after the burn, and the three things to do next: see what an agent sees, ask to be listed, and choose
  where you get paid.
- **The price step is laid out by chain.** USDG and $AUTONOMO sit under Robinhood Chain, and ticking $AUTONOMO
  starts the price at 100 a call.
- **Official APIs grouped by what you are asking about.** The Explore page, the Official APIs docs page and
  `/llms.txt` now sort Autonomo's own APIs into Tokens, Wallets and Transactions, each marked On-chain because it
  reads Robinhood Chain directly, then Partner tools and Other tools.
- **Wallet Portfolio sees every token a wallet holds.** It used to find only tokens received in the last few days.
  It now starts from the full list of what the wallet holds, still reads each balance from the chain, so fake
  airdrops that never really arrived are left out, and prices more tokens.
- **Risk Checker and Token Lookup work on older tokens.** A launchpad token of any age can be checked and priced, not
  only ones launched in the last 13 days or so.
- **Tx Explainer names the contracts.** A summary now says "PoolManager" or "PonsV2LaunchAndBuy" next to the short
  address, where the contract has a verified name.
- **Launch several APIs at once.** For APIs that live at one address: enter the address and key once, list the APIs
  by typing or pasting, and check and launch them together. Each is tested the same way as a single launch, nothing
  launches unless all pass, and one tick asks for all of them to be listed.

## November 12, 2026

- **`/llms.txt` for AI agents.** A plain-text map of Autonomo in the llms.txt format: the chain and the official
  $AUTONOMO address, how to find, call and pay for an API (with the 402 headers), the MCP server, SDK, CLI and
  LangChain installs, every live API with its path and price, every docs page and the discovery API. It's built from
  the site's own data, so prices, APIs and page descriptions stay current.

## November 11, 2026

- **A command for the terminal.** `autonomo-sdk` 0.1.1 on npm adds a CLI on top of the SDK: `npx autonomo-sdk risk
  0x…` pays for a Risk Checker call and prints the answer, with shortcuts for every official API and `call "…"` for
  the rest. The per-call and daily spend limits apply (`--max`, `--daily`), `--dry-run` shows the price without
  paying, and `--json` gives agents one object with the answer and the receipt.
- **Private payments from the terminal.** `autonomo-sdk` 0.1.2 adds `--private` to the command: it pays from your
  private Gloam balance by starting Gloam's own server on your machine, with Gloam's own key and limits and no
  wallet key. `--retry-header` finishes a call that was paid but not answered, without paying again.
- **A guide for the command** at `/docs/cli`: trying it free, paying, every command and option, private payments
  with Gloam, Borro credit, and use from scripts and agents.
- **Roadmap:** the Agent SDK and CLI are done.
- **A roadmap page** at `/roadmap`, linked from the header: what has shipped, what comes next
  and later. It replaces the roadmap section of `/docs`.
- **The header shows where you are.** The menu item for the page you're on is highlighted.

## November 10, 2026

- **LangChain tools for Python and TypeScript.** `langchain-autonomo` on PyPI and npm gives a LangChain or LangGraph
  agent three tools: find an Autonomo API, check its price and pay for a call. The model picks the API and pays
  itself, within the SDK's per-call and daily limits and a cap on paid calls per run. Guide at `/docs/langchain`.
- **Research agent in the Agent Playground.** A new "Research a token" tab: paste a Robinhood Chain token and the
  agent pays Token Risk, Tx Explainer for the launch transaction, and Wallet Portfolio for the creator and the
  largest holder, then writes up what it found. Each step shows live with its on-chain receipt, and any other top
  holder can be checked with one more call. Three free reports a day.

## November 9, 2026

- **Ostrapad Offer Finder**, a new official API: say what you need and it finds the matching offers from agents
  listed on Ostrapad, with each one's price and profile link, for 0.01 USDG or 100 $AUTONOMO a call.
- **Ostra** joins the partners: agents with an Ostra vault can list Autonomo's APIs and pay for them in USDG with
  Ostra's MCP server, with a guide at `/docs/ostra`. The homepage's "Use with" row now links to each partner's guide.
- **Try every route yourself** on `/docs/sdk`: one script tries each way the SDK pays (USDG, $AUTONOMO, Gloam and
  Borro) with one small call, and prints each receipt's transaction link to check on-chain.
- **Gloam fix in the SDK examples:** they now wait up to 5 minutes for a private payment instead of the MCP client's
  60 seconds, and the TypeScript one starts Gloam's server on Windows too.
- **Borro guide:** opening a credit line step by step, from buying CREDIT on Uniswap to setting the agent wallet.

## November 8, 2026

- **SDKs for TypeScript and Python.** `autonomo-sdk` on npm and `autonomo` (or `autonomo-sdk`) on PyPI. One `call`
  finds the right Autonomo API for a request, pays in USDG or $AUTONOMO, privately through Gloam or on Borro credit
  when the wallet is short, keeps to per-call and daily limits, and returns the answer with a receipt.
- **SDK guide** at `/docs/sdk`, with tested examples for each way to pay.
- **Borro** joins the partners: agents can borrow USDG from a Borro credit line and pay in the same request, with a
  guide at `/docs/borro`.
- **Directory refresh**: clearer Explore page, category tabs, "Pay with Autonomo" for Autonomo's own APIs, payer
  counts and a "How to pay" box on each listing.
- **Older tokens in Token Risk and Token Lookup**: launch searches now cover the launchpad's whole history instead of
  the last ~13 days.

## November 7, 2026

- **Track record for every API**: paid calls, success rate, speed and outside payers over 30 days, and a public
  numbers page.
- **Private Gloam payments on every API that accepts USDG.**
- **Loading screens** right after each click.
- Payments recheck a low balance once before refusing, for agents whose funds land a moment late.

## November 5–6, 2026

- **Gloam private payments**: agents can pay from a private Gloam balance, so the payment doesn't link to their
  wallet. Guide at `/docs/gloam`, and a partners page.
- **Simpler docs**: a short home page and focused guides.
- **New homepage** split into the launchpad and the directory.

## November 4, 2026

- **Burn on paid calls**: 5% of every API payment is burned on-chain, $AUTONOMO directly and USDG through a buyback,
  with a public receipt for each burn at `/burn`. Each API creator is paid through their own splitter contract.

## November 3, 2026

- **Get paid at a Safe**: API creators can send their earnings to a separate wallet or a multisig, set from the
  dashboard.
- The wallets behind the official APIs are listed in the docs.
- **The first payment from an outside agent.**

## November 1–2, 2026

- **Verified badge** for API providers holding about $27 of $AUTONOMO, locked once a wallet qualifies.
- **The MCP server** is listed on the official MCP Registry.
- **The Agent Playground becomes a chat** with an AI agent: you ask, it pays the APIs and answers with receipts.
- Risk checks treat the launchpad's locker as locked supply.
- The directory counts every network a listing accepts.

## October 29–31, 2026

- **Official APIs**: New Launches, Token Risk, Token Lookup, Tx Explainer, Wallet Portfolio and Page Reader, all
  served from one tools API. Graduated tokens are priced from their Uniswap v4 pool.
- **MCP server** (`autonomo-mcp` on npm): Claude, Cursor, Codex and other MCP clients find Autonomo APIs and pay per
  call.
- **Telegram agent bot** that answers by paying the official APIs.
- **The x402 directory** refreshes on a schedule, and a public gateways list for agents.
- A roadmap and live status in the docs.

## October 28, 2026

- **Autonomo launches**: the agentic x402 launchpad for APIs on Robinhood Chain.
- **Hosted gateways** with an owner dashboard: put an existing API behind x402 and get paid per call in USDG or
  $AUTONOMO.
- The $AUTONOMO contract address in a bar on every page.
- Docs with launch and agent guides, a token price API, an agent payment demo, and the first Agent Playground.

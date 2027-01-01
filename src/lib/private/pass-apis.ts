import { MAX_CALL_CREDITS } from "@/lib/private/pass-rules";

// The APIs the local program (mcp-private) offers with a pass. It can't ask this site for the list: it never contacts it.
// So the list ships with the program. An API missing here can still be called by its name, and a price that changed
// corrects itself: the refusal says how many credits a call takes, and costs none. pass-local.test.ts checks the paths.
//
// Left out, as on the page: those that ask for the wallet that holds or trades the token, which would say who is asking.
// And Insider Check: at $0.30 it costs more than the MAX_CALL_CREDITS a pass can pay in one call, so the site refuses it.

export type PassApiInfo = { api: string; name: string; about: string; paths: string; credits: number };
const one = (api: string, name: string, about: string, paths: string, credits = 1): PassApiInfo => ({ api, name, about, paths, credits });

export const PASS_APIS: readonly PassApiInfo[] = [
  one("token-risk", "Risk Checker", "A token's rug-risk score, holders, creator and trading.", "/risk/<token contract address>"),
  one("token-report", "Token Report", "Every check on one token, with a green, orange or red light.", "/report/<token contract address>", MAX_CALL_CREDITS),
  one("token-lookup", "Token Lookup", "A token's price, market cap and last trade.", "/price/<token contract address>"),
  one("holders-bundles", "Holders & Bundles", "Who really holds a token: top wallets, snipers and linked groups.", "/holders/<token contract address>"),
  one("buyers-sellers", "Buyers & Sellers", "Who is buying a token and who is selling it.", "/buyers/<token contract address>, and optionally ?window=1h, 24h or 7d"),
  one("dev-wallet", "Dev Wallet Tracker", "What a token's creator bought, sold, burned and claimed.", "/dev/<token contract address>"),
  one("token-chart", "Token Chart", "Price candles, with indicators.", "/chart/<token contract address>, and optionally ?interval=1m, 5m, 15m, 1h, 4h or 1d, &limit=1 to 500, &indicators=rsi,ema20"),
  one("pool-depth", "Pool Depth", "What a buy or a sale of any size would really cost.", "/depth/<token contract address>"),
  one("token-compare", "Token Compare", "Up to 10 tokens side by side.", "/compare?tokens=<token contract addresses, separated by commas>", 2),
  one("new-launches", "New Launches", "The newest token launches.", "/launches, and optionally ?limit=10"),
  one("wallet-portfolio", "Wallet Portfolio", "What a wallet holds, in dollars.", "/portfolio/<wallet address>"),
  one("trader-profile", "Trader Profile", "A wallet's trading record.", "/trader/<wallet address>"),
  one("address-profile", "Address Profile", "What an address is: a wallet, a Safe, a token or another contract.", "/address/<address>"),
  one("wallet-check", "Wallet Check", "Whether a wallet is on a sanctions list, and the approvals it left open.", "/wallet-check/<wallet address>"),
  one("key-exposure", "Key Exposure", "Whether a wallet's public key is already visible on chain.", "/exposure/<wallet or Safe address>"),
  one("tx-explainer", "Tx Explainer", "What a past transaction did, in plain words.", "/tx/<transaction hash>"),
  one("payment-check", "Payment Check", "Whether an x402 payment settled, and who got it.", "/payment/<transaction hash>"),
  one("gas-now", "Gas Now", "The gas price, and what common actions cost.", "/gas"),
  one("stock-token-gap", "Stock Token Gap", "How far a Stock Token trades from the real share.", "/gap?symbol=<ticker>"),
  one("stock-company", "Stock Company", "The company behind a Stock Token: filings, figures and insider trades.", "/company?symbol=<ticker>"),
  one("macro-brief", "Macro Brief", "US inflation, jobs and the yield curve.", "/macro"),
  one("website-check", "Website Check", "Who is behind a website, and how old it is.", "/site?url=<link or domain>"),
  one("page-reader", "Page Reader", "A public web page as text.", "/page?url=<encoded https:// link>"),
];

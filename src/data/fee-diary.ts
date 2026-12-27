import { CREATOR_BURNS, CREATOR_TO_PRIZES, DEV_TO_VESTING, FOMO_BUYS, LAUNCH_BUY, TEAM_BUYBACKS } from "@/data/token-facts";
import { PAYOUTS } from "@/lib/arena/arena";
import { ALLOWANCE_AUDIT_REPORT, AUDIT_REPORT, TOKEN } from "@/lib/constants";

// What the 2% creator tax goes to, for /token: six uses, and a diary with a line for each payment, each move of the tokens
// it bought, and each larger thing it helped build. Two lines are here for completeness and say that the 2% didn't pay for
// them: the launch buy, and the buybacks that paid calls make. The buybacks card counts neither.
// To add a line, put it in DIARY on its day (UTC). fee-diary.test.ts checks the order and the links.

export const FEE_USES = [
  { id: "buybacks", name: "Buybacks", fact: "2.5% of the supply", text: "Bought on the market in three rounds, for rewards, prizes and our fomo team tag." },
  { id: "audits", name: "Audits", fact: "Two, both public", text: "Kann Audits, an outside security company, checked our contracts." },
  { id: "servers", name: "Servers", fact: "$1,000+ a month", text: "Keeps the site, every paid call and our APIs running, day and night." },
  { id: "development", name: "Project development", fact: "New things to use", text: "Building Autonomo: new features and APIs." },
  { id: "back", name: "What came back", fact: "20 million tokens", text: "Bought back, then set aside for monthly rewards and Agent Arena prizes." },
  { id: "team", name: "Team payment", fact: "Ongoing", text: "Pay for the people who build, run and advise Autonomo." },
] as const;

export type FeeUse = (typeof FEE_USES)[number]["id"];

export type DiaryLine = {
  /** The day in UTC, or null for a cost that has no single day. */
  day: string | null;
  /** Null for the launch, which isn't a use. */
  use: FeeUse | null;
  text: string;
  link?: DiaryLink;
  /** More links, in a row under the text. */
  links?: DiaryLink[];
  /** What a cost is made of, as a short list under the text. */
  parts?: { name: string; does: string }[];
};
export type DiaryLink = { label: string; href: string };

const onChain = (tx: string) => ({ label: "On chain", href: `${TOKEN.explorer}/tx/${tx}` });
const buyback = (id: string) => TEAM_BUYBACKS.find((b) => b.id === id)!.buys;
const eachBuy = (buys: readonly { tx: string }[]) => buys.map((b, i) => ({ ...onChain(b.tx), label: `Buy ${i + 1}` }));

/** Newest first. */
export const DIARY: DiaryLine[] = [
  { day: "2026-12-24", use: "development", text: "Connect went live: add Autonomo to Claude, ChatGPT, Grok or Cursor without pasting a key.", link: { label: "Open", href: "/connect" } },
  { day: "2026-12-14", use: "back", text: `The Agent Arena's winner was paid 5 million ${TOKEN.symbol}.`, link: onChain(PAYOUTS[0].tx) },
  { day: "2026-12-13", use: "audits", text: "Kann Audits was paid for checking the first version of the agent keys contract.", link: { label: "Report", href: ALLOWANCE_AUDIT_REPORT } },
  { day: "2026-12-13", use: "development", text: "The hosted MCP server went live, so an AI app needs nothing installed.", link: { label: "Guide", href: "/docs/mcp-hosted" } },
  { day: "2026-12-13", use: "back", text: "The 10 million tokens from the second buyback moved to the Agent Arena's prize wallet.", link: onChain(CREATOR_TO_PRIZES[0].tx) },
  { day: "2026-12-05", use: "development", text: "The holder price went live: half price on the official APIs for holders.", link: { label: "Rules", href: "/docs/token#holder-price" } },
  { day: "2026-11-30", use: "buybacks", text: "The creator wallet bought about 1% of the supply in one buy, later used for the Agent Arena's prizes.", link: onChain(buyback("second-buyback")[0].tx) },
  { day: "2026-11-22", use: "audits", text: "Kann Audits was paid for checking the bond, burn and rewards contracts.", link: { label: "Report", href: AUDIT_REPORT } },
  { day: "2026-11-21", use: "development", text: "The provider bond went live, so an API creator can back their API with tokens.", link: { label: "Open", href: "/bond" } },
  { day: "2026-11-15", use: "back", text: "The 10 million tokens from the first buyback went into the rewards contract, which releases them until May 30, 2027.", link: onChain(DEV_TO_VESTING[1].tx) },
  { day: "2026-11-15", use: "buybacks", text: "The dev budget wallet bought about 1% of the supply in four buys, for the monthly rewards.", links: eachBuy(buyback("first-buyback")) },
  { day: "2026-10-30", use: "buybacks", text: "The fomo team account bought about 0.5% of the supply in five buys over two days, for the verified team tag on fomo. It still holds all of it.", links: eachBuy(FOMO_BUYS) },
  {
    day: "2026-10-28",
    use: "buybacks",
    text: "The creator wallet bought about 1.1% of the supply in the launch transaction and burned 10.4 million tokens of it within two days. This came before any tax, so the 2% didn't pay for it.",
    links: [{ ...onChain(LAUNCH_BUY.tx), label: "Launch buy" }, { label: `Its ${CREATOR_BURNS.length} burns`, href: "#creator-burns" }],
  },
  { day: "2026-10-28", use: null, text: `${TOKEN.symbol} launched, and the 2% began.`, link: onChain(LAUNCH_BUY.tx) },
];

/**
 * The burn contract's own buybacks, for the diary's last group. Paid calls pay for these, and the line has to say so.
 * `count` is read from the burn receipts.
 */
export const automaticBuybacks = (count: number): DiaryLine => ({
  day: null,
  use: "buybacks",
  text: `Paid API calls also buy tokens back and burn them: ${count} ${count === 1 ? "time" : "times"} since December 2. The calls pay for these, not the 2%.`,
  link: { label: "Burns", href: "/burn" },
});

/** Costs without a day of their own, under the diary. */
export const ONGOING: DiaryLine[] = [
  {
    day: null,
    use: "servers",
    text: "More than $1,000 a month goes to these five services.",
    parts: [
      { name: "Database", does: "Keeps every listing, every paid call and the trades behind our charts." },
      { name: "Blockscout", does: "The block explorer our token and wallet checks read from." },
      { name: "Alchemy", does: "Reads Robinhood Chain and Base for us: payments, balances and prices." },
      { name: "Vercel", does: "Runs the website and answers every API call." },
      { name: "AI agent plan", does: "The AI that helps us build and fix Autonomo." },
    ],
  },
  { day: null, use: "team", text: "Pay for the people who build, run and advise Autonomo.", link: { label: "Wallets", href: "#wallets" } },
];

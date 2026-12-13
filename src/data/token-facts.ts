// The fixed facts on /token: what the team's wallets bought, burned and sent, each with its transaction. Every row was
// read from the chain on December 7, 2026: the token's transfers in and out of each wallet (Blockscout), and each buy
// transaction itself for the ETH it cost (value sent, minus any ETH the same transaction sent back). The automatic
// buybacks are not kept here: they are read from the burn receipts (getBuybacks in src/lib/payments/burn.ts), and the
// balances are read live (src/lib/token/token-live.ts).
//
// Amounts are whole tokens, to two decimals. token-facts.test.ts checks the totals. When a team wallet buys or burns
// again, add its row here and move CHECKED_ON.

export const CHECKED_ON = "2026-12-13";

/** The team's wallets named on /token, all on Robinhood Chain. */
export const TOKEN_WALLETS = {
  /** Launched the token, receives its creator fees, made the first burns and the second buyback. */
  creator: "0x46a84847300b93C147cb47e6bD9eac3eb3477616",
  /** Development spending, filled from the token's creator fees. Made the first buyback. */
  devBudget: "0x0BeE8d2D18DF27EB08Bf5e815C5e90c46F353B51",
  /** The wallet behind the team's account on fomo, which holds 0.5% of the supply for the verified team tag. */
  fomo: "0x08C24bBe5240Ba4CB16B901b09EFc6b273D9106d",
  /** The Agent Arena prize wallet: holds the Arena's prizes until they are paid, and does nothing else. */
  arenaPrizes: "0x28C56f038413b788400022F344d8878196Da05C7",
} as const;

export const FOMO_PROFILE = "https://fomo.family/profile/useautonomo";

export type TokenMove = { at: string; tokens: number; tx: string };
/** A market buy, with the ETH it cost. */
export type TokenBuy = TokenMove & { eth: number };

/** A buyback the team made by hand: one or more market buys from one wallet, and where the tokens went. */
export type TeamBuyback = {
  id: string;
  wallet: keyof typeof TOKEN_WALLETS;
  /** The day, in words. */
  when: string;
  buys: TokenBuy[];
  /** Where the tokens are now, in one sentence. */
  then: string;
};

/** The two buybacks of 1% of the supply, newest first. */
export const TEAM_BUYBACKS: TeamBuyback[] = [
  {
    id: "second-buyback",
    wallet: "creator",
    when: "November 30, 2026",
    buys: [{ at: "2026-11-30T16:50Z", tokens: 10_023_364.29, eth: 1.587929, tx: "0xf797322b3f937484ce884196224c2d0ea1252ed09641d0cee188f6949b5e4579" }],
    then: "Bought with the token's creator fees in one market buy. On December 13, 10,000,000 of them went to the Agent Arena prize wallet for the Arena's prizes.",
  },
  {
    id: "first-buyback",
    wallet: "devBudget",
    when: "November 15, 2026",
    buys: [
      { at: "2026-11-15T00:37Z", tokens: 2_507_919.4, eth: 0.187749, tx: "0x6015d12bf307fa4805e0224fe9a6d12143f06c9cc392ed996a73ceac16d9b8ce" },
      { at: "2026-11-15T02:14Z", tokens: 2_474_643.56, eth: 0.188738, tx: "0xcc061086a4c4f6d136606b11ecb1e90d0f12f17c4bbe21eea9665b24f8ca5216" },
      { at: "2026-11-15T02:39Z", tokens: 2_470_505.35, eth: 0.188738, tx: "0x014ce287287d653b977b073f70616eb5c6c66ba78f432d1080f70a8235d90d00" },
      { at: "2026-11-15T03:25Z", tokens: 2_591_449.02, eth: 0.197622, tx: "0xd3b57aea34a8dbfe806f44a736c9f6fdce15e3ed35d5ef7d3fb2b761a9515259" },
    ],
    then: "Bought in four market buys. 10,000,999 of them went to the rewards vesting contract the same day, which releases them for the monthly rewards.",
  },
];

/** What the dev budget wallet sent to the rewards vesting contract after the first buyback: a small test, then the rest. */
export const DEV_TO_VESTING: TokenMove[] = [
  { at: "2026-11-15T13:28Z", tokens: 1_000, tx: "0xecbafef740aa4b7eb9b3178481d76389b364076028d7abaf6cebf5f05a1406f3" },
  { at: "2026-11-15T13:31Z", tokens: 9_999_999, tx: "0x0e4247e02c535f4082be2bcedd02f305bb2fcea45122c243478fbef762e3c719" },
];

/** What the creator wallet sent to the Agent Arena prize wallet from the second buyback: the Arena's prizes, in one transfer. */
export const CREATOR_TO_PRIZES: TokenMove[] = [
  { at: "2026-12-13T07:46Z", tokens: 10_000_000, tx: "0xe66278a9f3e02297a36218cbed43a0197f650363a9250daa20c22758e4f1ee24" },
];

/** The launch transaction: it created the token, and the creator wallet bought this much of it in the same step. */
export const LAUNCH_BUY: TokenBuy = {
  at: "2026-10-28T08:10Z",
  tokens: 11_415_793.81,
  eth: 0.0205,
  tx: "0x4584a8397ac28201d8369769617d199f1a59c053a819fa2e3ae42ca4c592fae1",
};

/** The creator wallet's eight burns of its launch buy, to the dead address. */
export const CREATOR_BURNS: TokenMove[] = [
  { at: "2026-10-28T08:16Z", tokens: 1_415_793.81, tx: "0x9b7c2925a13421372a95ee559bab7793a793919de645fa6253a1b112fb460ccb" },
  { at: "2026-10-28T08:32Z", tokens: 1_000_000, tx: "0xaa4d3e33aefabaddad277817566fe82d8745a1380c137581ff18d14aafcf5948" },
  { at: "2026-10-28T09:03Z", tokens: 1_000_000, tx: "0xd5b3da9565dc459a18ec8c286df386fdafc05ae406623443433ff01ca9f19b3d" },
  { at: "2026-10-28T09:22Z", tokens: 2_000_000, tx: "0x6b1f37ae05668a82fea57878bf6b64dbfe1797a67c3f91cd0aee32b7ca8761c4" },
  { at: "2026-10-28T10:01Z", tokens: 1_000_000, tx: "0xc39b1bb02724eac8ff8bc6afcccbb2c13bf748276ec5b0a8c4bdcd9ff9197309" },
  { at: "2026-10-28T10:37Z", tokens: 1_000_000, tx: "0xac5dba134222b8e9d24bcf45959b93f446de1b3d6ffaae2670eb23a23fc536df" },
  { at: "2026-10-28T22:06Z", tokens: 2_000_000, tx: "0x866c1d281d3061e723a49cee8b913606c86bcc2e213d58f69df0e84546b17a6f" },
  { at: "2026-10-29T15:27Z", tokens: 1_000_000, tx: "0x18347ac89817485e2c4056a1a9f8336ad341aaee8e7a9db192e4d8d8759961b4" },
];

/** The five purchases that filled the fomo team account, made through the fomo app. */
export const FOMO_BUYS: TokenMove[] = [
  { at: "2026-10-29T12:49Z", tokens: 1_028_746.05, tx: "0x41a573d68a1acffe0d9086c81e9a97ac575c310034253c6072b14c8c6e1a7d4c" },
  { at: "2026-10-29T14:34Z", tokens: 1_037_321.9, tx: "0x4f968a63887e7bd4d49bdf7fc7a12316cad6f94d8ddcfcac1a6b42a27fb8b7ab" },
  { at: "2026-10-29T14:36Z", tokens: 1_063_460.44, tx: "0xe15935b3785b3643b5f53d2430d6fbec4686f8f1a20299857edf18e7e7cd6cc3" },
  { at: "2026-10-30T00:45Z", tokens: 1_021_338.37, tx: "0x1c5569ec753cc01d234ab9d246c74b2f7aafe6102a02e972a2a3eac8e9ff741f" },
  { at: "2026-10-30T00:46Z", tokens: 959_051, tx: "0xa2bef25eb2f9401c2c0f69452a621c5981367b01459b11e8f1edaa41ffdf2d5e" },
];

const round = (n: number, places: number) => Math.round(n * 10 ** places) / 10 ** places;
export const sumTokens = (moves: readonly { tokens: number }[]) => round(moves.reduce((a, m) => a + m.tokens, 0), 2);
export const sumEth = (buys: readonly { eth: number }[]) => round(buys.reduce((a, b) => a + b.eth, 0), 6);

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ARENA,
  arenaDay,
  arenaTime,
  cleanSettings,
  CLUSTER_BLOCK,
  closingFrom,
  closingValue,
  deskIdOf,
  exposurePercent,
  finalResult,
  HOLDING_RAW,
  holdingEndsAt,
  hourOf,
  judgeHolding,
  mandateFor,
  markKey,
  ownTokensOf,
  parseMark,
  payoutOf,
  phaseAt,
  prizeBlocks,
  rankStandings,
  STYLES,
  TOKEN_GAIN_CAP_USD,
  type Payout,
  type ScoredPosition,
  type Standing,
} from "./arena";
import { LIMITS } from "@/lib/desk/mandate";

const H = 3_600_000;
const at = (iso: string) => new Date(iso);

test("the week runs from Mon Dec 7, 23:00 UTC to Sun Dec 13, 23:00 UTC", () => {
  assert.equal(phaseAt(at("2026-12-07T11:00:00Z")), "registration");
  assert.equal(phaseAt(at("2026-12-07T22:59:59Z")), "registration");
  assert.equal(phaseAt(at("2026-12-07T23:00:00Z")), "running");
  assert.equal(phaseAt(at("2026-12-13T22:59:59Z")), "running");
  assert.equal(phaseAt(at("2026-12-13T23:00:00Z")), "review");
  assert.equal(phaseAt(at("2026-12-15T23:00:00Z")), "over");
  assert.equal(HOLDING_RAW, 1_000_000n * 10n ** 18n);
  assert.deepEqual(hourOf(at("2026-12-07T10:42:13Z")), at("2026-12-07T10:00:00Z"));
});

test("dates show the same way everywhere, in UTC", () => {
  assert.equal(arenaTime(ARENA.endsAt), "Sun Dec 13, 23:00 UTC");
  assert.equal(arenaTime(at("2026-12-08T09:05:00Z")), "Tue Dec 8, 09:05 UTC");
  assert.equal(arenaDay(ARENA.payoutBy), "Tue Dec 15");
});

test("the holding counts until the wallet's payout, or the payout deadline while its prize isn't paid", () => {
  const winner = `0x${"ab".repeat(20)}`;
  const paidAt = at("2026-12-14T08:10:00Z");
  const payouts: Payout[] = [{ rank: 1, wallet: winner, tx: `0x${"12".repeat(32)}`, at: paidAt }];
  assert.equal(payoutOf(winner.toUpperCase().replace("0X", "0x"), payouts)?.at, paidAt, "found whatever the case");
  assert.deepEqual(holdingEndsAt(winner, payouts), paidAt);
  assert.deepEqual(holdingEndsAt(`0x${"cd".repeat(20)}`, payouts), ARENA.payoutBy, "no prize paid: the deadline");
  assert.deepEqual(holdingEndsAt(winner, []), ARENA.payoutBy);
  const late = [{ ...payouts[0], at: at("2026-12-16T09:00:00Z") }];
  assert.deepEqual(holdingEndsAt(winner, late), ARENA.payoutBy, "never past the deadline");
});

test("the holding is judged on the readings before its end: one taken after a payout never counts", () => {
  const end = at("2026-12-14T08:10:00Z");
  const raw = (tokens: bigint) => (tokens * 10n ** 18n).toString();
  const kept = { balanceAtEntry: raw(1_200_000n), lowestBalance: raw(1_100_000n), outAt: null, lastReadAt: at("2026-12-14T08:00:30Z") };
  // Every reading came before the end: what the entry keeps stands, the readings aren't needed.
  assert.deepEqual(judgeHolding(kept, [], end), { lowest: 1_100_000n * 10n ** 18n, out: false });
  const wasOut = { ...kept, lowestBalance: raw(900_000n), outAt: at("2026-12-10T05:00:20Z"), lastReadAt: at("2026-12-10T05:00:20Z") };
  assert.deepEqual(judgeHolding(wasOut, [], end), { lowest: 900_000n * 10n ** 18n, out: true }, "out before the end stays out");

  // A reading after the end found it sold: the entry says out, the readings before the end say it held.
  const sold = { ...kept, lowestBalance: "0", outAt: at("2026-12-14T09:00:30Z"), lastReadAt: at("2026-12-14T09:00:30Z") };
  const readings = [
    { balance: raw(1_100_000n), at: at("2026-12-13T05:00:20Z") },
    { balance: null, at: at("2026-12-14T07:00:10Z") },
    { balance: raw(1_150_000n), at: at("2026-12-14T08:00:30Z") },
    { balance: "0", at: at("2026-12-14T09:00:30Z") },
  ];
  assert.deepEqual(judgeHolding(sold, readings, end), { lowest: 1_100_000n * 10n ** 18n, out: false });
  assert.deepEqual(judgeHolding(sold, readings, ARENA.payoutBy), { lowest: 0n, out: true }, "unpaid, the same reading counts");
});

test("settings from a player: unknown styles refused, numbers kept within bounds", () => {
  assert.equal(cleanSettings(null), null);
  assert.equal(cleanSettings({ style: "yolo" }), null);
  assert.equal(cleanSettings({ style: "__proto__" }), null);
  assert.deepEqual(cleanSettings({ style: "bold" }), { style: "bold", tradeUsd: 150, stopLossPercent: -15, takeProfitPercent: 40 });
  assert.deepEqual(cleanSettings({ style: "careful", tradeUsd: 10_000, stopLossPercent: -90, takeProfitPercent: 2 }), {
    style: "careful",
    tradeUsd: LIMITS.maxPositionUsd,
    stopLossPercent: -30,
    takeProfitPercent: 10,
  });
  assert.deepEqual(cleanSettings({ style: "steady", tradeUsd: "lots", stopLossPercent: Number.NaN }), { style: "steady", tradeUsd: 100, stopLossPercent: -10, takeProfitPercent: 25 });
});

test("a holder's desk runs its style with the player's numbers, under its own desk id", () => {
  const m = mandateFor("0xABCDEF0000000000000000000000000000001234", { style: "bold", tradeUsd: 75, stopLossPercent: -20, takeProfitPercent: 60 });
  assert.equal(m.id, "arena:0xabcdef0000000000000000000000000000001234");
  assert.equal(m.id, deskIdOf("0xabcdef0000000000000000000000000000001234"));
  assert.equal(m.tradeUsd, 75);
  assert.equal(m.stopLossPercent, -20);
  assert.equal(m.greenOnly, STYLES.bold.base.greenOnly);
});

test("every style can reach the exposure the prizes need, within the hard limits", () => {
  for (const [id, s] of Object.entries(STYLES)) {
    const perPosition = Math.min(s.base.tradeUsd, LIMITS.maxPositionUsd, (ARENA.startingCashUsd * LIMITS.maxPortfolioPercent) / 100);
    const most = Math.min(s.base.maxOpenPositions * perPosition, ARENA.startingCashUsd * (1 - LIMITS.minCashPercent / 100));
    assert.ok(most / ARENA.startingCashUsd >= ARENA.minExposurePercent / 100, `${id} tops out at ${most}`);
  }
});

test("exposure is the average share in positions over the week's hourly readings", () => {
  const start = ARENA.startsAt.getTime();
  const readings = [
    { hour: new Date(start - H), valueUsd: 1000, positionsUsd: 0 }, // before the week: not counted
    { hour: new Date(start), valueUsd: 1000, positionsUsd: 0 },
    { hour: new Date(start + H), valueUsd: 1000, positionsUsd: 600 },
    { hour: new Date(start + 2 * H), valueUsd: 900, positionsUsd: 810 },
    { hour: new Date(start + 3 * H), valueUsd: null, positionsUsd: null }, // unread hour: skipped
  ];
  assert.equal(exposurePercent(readings), 50);
  assert.equal(exposurePercent([]), null);
});

const desk = (over: Partial<Standing>): Standing => ({
  wallet: "0x1",
  kind: "desk",
  valueUsd: 900,
  trades: 10,
  tokens: 4,
  exposurePercent: 60,
  lowestTokens: 1_500_000,
  out: false,
  team: false,
  ...over,
});

test("no profit line: the highest value wins even under the starting capital", () => {
  assert.deepEqual(prizeBlocks(desk({ valueUsd: 640 })), []);
  const ranked = rankStandings([desk({ wallet: "0xa", valueUsd: 700 }), desk({ wallet: "0xb", valueUsd: 820 }), desk({ wallet: "0xc", valueUsd: 650 })]);
  assert.deepEqual(
    ranked.map((r) => [r.wallet, r.prizeRank]),
    [
      ["0xb", 1],
      ["0xa", 2],
      ["0xc", 3],
    ],
  );
});

test("a desk sitting in cash, a thin trader, a team wallet and one that dropped its holding can't take a prize", () => {
  const cash = desk({ wallet: "0xcash", valueUsd: 998, exposurePercent: 8 });
  const thin = desk({ wallet: "0xthin", valueUsd: 990, trades: 4, tokens: 2 });
  const team = desk({ wallet: "0xteam", valueUsd: 1200, team: true });
  const sold = desk({ wallet: "0xsold", valueUsd: 1100, lowestTokens: 900_000 });
  const fair = desk({ wallet: "0xfair", valueUsd: 760 });
  const ranked = rankStandings([cash, thin, team, sold, fair]);
  assert.equal(ranked[0].wallet, "0xfair");
  assert.equal(ranked[0].prizeRank, 1);
  assert.ok(ranked.slice(1).every((r) => r.prizeRank === null && r.blocks.length > 0));
  assert.match(prizeBlocks(cash).join(" "), /8% average exposure/);
  assert.equal(prizeBlocks(thin).length, 2);
});

test("ties go to the desk with fewer trades", () => {
  const ranked = rankStandings([desk({ wallet: "0xmany", valueUsd: 900, trades: 30 }), desk({ wallet: "0xfew", valueUsd: 900, trades: 8 })]);
  assert.deepEqual(
    ranked.map((r) => r.wallet),
    ["0xfew", "0xmany"],
  );
});

test("an open position's final value is its middle value over the week's last 12 hourly marks, from its opening on", () => {
  assert.deepEqual(closingFrom(), at("2026-12-13T11:00:00Z"));
  const value = (tokens: number, price: number) => tokens * price;
  const mark = (iso: string, priceUsd: number) => ({ hour: at(iso), priceUsd, exitUsd: null });
  const marks = [
    mark("2026-12-13T10:00:00Z", 100), // before the window: never counts
    ...Array.from({ length: 11 }, (_, i) => mark(`2026-12-13T${String(11 + i).padStart(2, "0")}:00:00Z`, 1)),
    mark("2026-12-13T22:00:00Z", 50), // a pump in the last hour
    mark("2026-12-13T23:00:00Z", 100), // after the end: never counts
  ];
  assert.equal(closingValue(10, at("2026-12-10T00:00:00Z"), marks, value), 10, "the pump moves the middle, not the value");
  assert.equal(closingValue(10, at("2026-12-13T21:30:00Z"), marks, value), 500, "opened late: only the marks read after it");
  assert.equal(closingValue(10, at("2026-12-13T20:30:00Z"), marks, value), 255, "two marks: halfway between them");
  assert.equal(closingValue(10, at("2026-12-13T22:30:00Z"), marks, value), null, "no mark after it opened: none");
  assert.equal(markKey(at("2026-12-13T11:00:00Z"), "0xABC"), "arena_mark:2026-12-13T11:00:00.000Z:0xabc");
});

test("a mark is read back from its desk_state row; anything else is ignored", () => {
  const name = markKey(at("2026-12-13T15:00:00Z"), "0xABC");
  assert.deepEqual(parseMark(name, JSON.stringify({ priceUsd: 0.5, exitUsd: 9000 })), { token: "0xabc", mark: { hour: at("2026-12-13T15:00:00Z"), priceUsd: 0.5, exitUsd: 9000 } });
  assert.equal(parseMark(name, JSON.stringify({ priceUsd: 0.5 }))?.mark.exitUsd, null);
  assert.equal(parseMark(name, JSON.stringify({ priceUsd: 0 })), null);
  assert.equal(parseMark(name, "not json"), null);
  assert.equal(parseMark("arena_ran:arena:0xabc", "1"), null);
});

test("final values: sales count what they brought in, open positions their closing value or their cost, capped per token", () => {
  assert.equal(TOKEN_GAIN_CAP_USD, 200);
  const value = (tokens: number, price: number) => tokens * price;
  const hours = Array.from({ length: 12 }, (_, i) => at(`2026-12-13T${String(11 + i).padStart(2, "0")}:00:00Z`));
  const marks: Record<string, { hour: Date; priceUsd: number; exitUsd: null }[]> = {
    "0xpump": hours.map((hour) => ({ hour, priceUsd: 5, exitUsd: null })),
    "0xflat": hours.map((hour) => ({ hour, priceUsd: 1, exitUsd: null })),
  };
  const pos = (p: Partial<ScoredPosition> & { token: string }): ScoredPosition => ({
    symbol: p.token.slice(2).toUpperCase(),
    tokens: 100,
    costUsd: 100,
    proceedsUsd: null,
    openedAt: at("2026-12-09T12:00:00Z"),
    closedAt: null,
    ...p,
  });
  const positions = [
    pos({ token: "0xpump" }), // open: 100 tokens at 5 = 500, a 400 gain, capped at 200
    pos({ token: "0xPUMP", closedAt: at("2026-12-10T12:00:00Z"), proceedsUsd: 150 }), // the same token, sold: +50 more, still capped
    pos({ token: "0xflat", costUsd: 150 }), // open at 100: a 50 loss, never capped
    pos({ token: "0xsold", closedAt: at("2026-12-11T12:00:00Z"), proceedsUsd: 180 }), // +80
    pos({ token: "0xlate", openedAt: at("2026-12-13T22:30:00Z") }), // no mark after it opened: at its cost, 0
    pos({ token: "0xafter", closedAt: at("2026-12-13T23:30:00Z"), proceedsUsd: 900 }), // a sale after the end doesn't count
  ];
  const { valueUsd, lines } = finalResult(positions, (t) => marks[t.toLowerCase()] ?? [], value);
  assert.equal(valueUsd, ARENA.startingCashUsd + 200 - 50 + 80 + 0 + 0);
  const line = (t: string) => lines.find((l) => l.token === t)!;
  assert.deepEqual(line("0xpump"), { token: "0xpump", symbol: "PUMP", pnlUsd: 450, countedUsd: 200, openAtEnd: true, rule: "cap" });
  assert.deepEqual([line("0xflat").countedUsd, line("0xflat").rule], [-50, null]);
  assert.deepEqual([line("0xsold").countedUsd, line("0xsold").openAtEnd], [80, false]);
  assert.equal(line("0xlate").countedUsd, 0);
  assert.deepEqual([line("0xafter").countedUsd, line("0xafter").openAtEnd], [0, true], "the sale after the end is ignored: open, with no mark, so at its cost");
  assert.equal(lines[0].token, "0xpump", "best first");

  // The same desk with 0xsold and 0xflat found to be its own tokens: the gain goes, the loss stays.
  const own = ownTokensOf("0xDESK", { done: false, ownTokens: { "0xdesk": ["0xSOLD", "0xflat"] }, clusters: [], disqualified: {} });
  const mine = finalResult(positions, (t) => marks[t.toLowerCase()] ?? [], value, own);
  assert.equal(mine.valueUsd, valueUsd - 80);
  assert.deepEqual([mine.lines.find((l) => l.token === "0xsold")!.rule, mine.lines.find((l) => l.token === "0xflat")!.countedUsd], ["own", -50]);
});

test("the review: a disqualified desk is named with its reason, and a funding cluster takes one prize", () => {
  const rows = [
    desk({ wallet: "0xA1", valueUsd: 900 }),
    desk({ wallet: "0xa2", valueUsd: 880 }), // funded from the same wallet as 0xa1
    desk({ wallet: "0xb", valueUsd: 870 }),
    desk({ wallet: "0xcheat", valueUsd: 2000 }),
    desk({ wallet: "0xc", valueUsd: 600 }),
  ];
  const ranked = rankStandings(rows, { clusters: [["0xa1", "0xA2"]], disqualified: { "0xcheat": "Traded a token its funder created." } });
  assert.deepEqual(
    ranked.map((r) => [r.wallet, r.prizeRank]),
    [
      ["0xA1", 1],
      ["0xb", 2],
      ["0xc", 3],
      ["0xcheat", null],
      ["0xa2", null],
    ],
  );
  assert.equal(ranked[3].blocks[0], "Disqualified: Traded a token its funder created.");
  assert.deepEqual(ranked[4].blocks, [CLUSTER_BLOCK]);
  assert.deepEqual(rankStandings(rows).map((r) => r.prizeRank), [1, 2, 3, null, null], "without the review, the live order");
});

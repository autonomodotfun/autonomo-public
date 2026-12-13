import assert from "node:assert/strict";
import { test } from "node:test";
import { ARENA, arenaDay, arenaTime, cleanSettings, closingFrom, closingValue, deskIdOf, exposurePercent, HOLDING_RAW, hourOf, mandateFor, markKey, phaseAt, prizeBlocks, rankStandings, STYLES, type Standing } from "./arena";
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
  assert.equal(closingValue(10, at("2026-12-13T22:30:00Z"), marks, value), null, "no mark after it opened: the caller keeps its last value");
  assert.equal(markKey(at("2026-12-13T11:00:00Z"), "0xABC"), "arena_mark:2026-12-13T11:00:00.000Z:0xabc");
});

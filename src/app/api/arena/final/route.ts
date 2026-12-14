import { ARENA, arenaTime, closingFrom, PAYOUTS, REVIEW, TOKEN_GAIN_CAP_USD } from "@/lib/arena/arena";
import { getBoard } from "@/lib/arena/arena-board";

// The Arena's final standings, free, once the week is over: every entered desk's final value, its place, why it can't
// take a prize if it can't, and what each token counted for, then each prize paid with its transfer. The review of
// the top desks reads it, and anyone can check the ranking with it. Before the end it answers 409: values then are
// live and trades still hidden.
// GET /api/arena/final

export async function GET() {
  const now = new Date();
  if (now < ARENA.endsAt) {
    return Response.json({ error: "not_over", message: `The final standings are published when the week ends, ${arenaTime(ARENA.endsAt)}.` }, { status: 409 });
  }
  try {
    const board = await getBoard();
    return Response.json(
      {
        at: board.at,
        reviewed: REVIEW.done,
        rules: {
          startingCashUsd: ARENA.startingCashUsd,
          closingMarks: { from: closingFrom().toISOString(), to: ARENA.endsAt.toISOString() },
          tokenGainCapUsd: TOKEN_GAIN_CAP_USD,
        },
        rows: board.rows.map((r, i) => ({
          place: i + 1,
          wallet: r.wallet,
          kind: r.kind,
          style: r.style,
          valueUsd: r.valueUsd,
          changePercent: r.changePercent,
          trades: r.trades,
          tokens: r.tokens,
          exposurePercent: r.exposurePercent,
          prizeRank: r.prizeRank,
          blocks: r.blocks,
          lines: r.lines,
        })),
        payouts: PAYOUTS.map((p) => ({ rank: p.rank, wallet: p.wallet, tx: p.tx, at: p.at.toISOString() })),
      },
      { headers: { "Cache-Control": "public, max-age=60" } },
    );
  } catch (e) {
    console.error("arena final read failed", e instanceof Error ? e.message : e);
    return Response.json({ error: "unavailable", message: "Try again in a minute." }, { status: 503 });
  }
}

import { date, index, integer, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";

// Private calls (src/lib/private). In a file of their own, re-exported by schema.ts.
//
// What isn't here is on purpose: no wallet, no IP address, no question, no API and no time next to a spent credit.

/** Credits spent or being spent. A nullifier is the only thing kept of one, and says nothing about whose pass it is. */
export const passSpends = pgTable(
  "pass_spends",
  {
    // A decimal number below the BN254 field, in its one valid form (readCallBody).
    nullifier: text("nullifier").primaryKey(),
    // Set while the call runs, null once it is spent. A call that fails deletes the row; one that dies on the way leaves
    // it held, and it can be taken again after HOLD_S.
    hold: text("hold"),
    heldAt: timestamp("held_at", { withTimezone: true }),
  },
  (t) => [index("pass_spends_hold_idx").on(t.hold)],
);

/** How many private calls an API answered in a UTC day, and for how many credits: what the data cost is worked out from. */
export const passUsage = pgTable(
  "pass_usage",
  {
    day: date("day").notNull(),
    api: text("api").notNull(),
    calls: integer("calls").notNull().default(0),
    credits: integer("credits").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.day, t.api] })],
);

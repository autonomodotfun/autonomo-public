// The in-memory Postgres (PGlite) the tests share. Starting one takes about two seconds and emptying one a few
// hundredths, so a test file keeps the databases it started: each test gets an empty one, and gives it back at its end.
// A test that asks for two gets two.

import { afterEach } from "node:test";
import { blankPg } from "../../../scripts/test-pg.mjs";

const free = [];
const taken = [];
afterEach(() => {
  free.push(...taken.splice(0));
});

/** An empty database, for the test that is running. */
export async function emptyPg() {
  const pg = free.pop() ?? blankPg();
  taken.push(pg);
  // On a new one this changes nothing. `discard all` can't run beside other statements.
  await pg.exec("drop schema public cascade; create schema public");
  await pg.exec("discard all");
  return pg;
}

/** The same, with the two calls the stores make: `query` gives rows, `tx` runs a list of queries in one transaction. */
export async function emptyDb() {
  const pg = await emptyPg();
  return {
    query: async (text, params = []) => (await pg.query(text, params)).rows,
    tx: (list) => pg.transaction(async (tx) => {
      const out = [];
      for (const [text, params] of list) out.push((await tx.query(text, params ?? [])).rows);
      return out;
    }),
  };
}

// A blank in-memory Postgres (PGlite) for the tests, started quickly. Making one from nothing takes about two seconds;
// starting from a saved blank one takes under half a second. The saved copy holds no tables and no data: each test still
// makes its own. Without it (one test file run by hand, or a new PGlite version) a database is made from nothing.
//
// `npm test` and `npm run test:tools` run this file first, which saves the copy when there is none for this PGlite.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";

const PACKAGE = join("@electric-sql", "pglite") + sep;
const entry = fileURLToPath(import.meta.resolve("@electric-sql/pglite"));
const root = entry.slice(0, entry.lastIndexOf(PACKAGE)); // node_modules
const { version } = JSON.parse(readFileSync(join(root, PACKAGE, "package.json"), "utf8"));
const COPY = join(root, ".cache", "autonomo-tests", `blank-pglite-${version}.tar`);

/** A blank database of its own. */
export function blankPg() {
  let copy;
  try {
    copy = readFileSync(COPY);
  } catch {
    return new PGlite();
  }
  return new PGlite({ loadDataDir: new Blob([copy]) });
}

async function save() {
  if (existsSync(COPY)) return;
  const pg = new PGlite();
  await pg.waitReady;
  const dump = Buffer.from(await (await pg.dumpDataDir("none")).arrayBuffer());
  mkdirSync(dirname(COPY), { recursive: true });
  // Written aside and moved into place, so a test never reads half a copy.
  writeFileSync(`${COPY}.${process.pid}`, dump);
  renameSync(`${COPY}.${process.pid}`, COPY);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await save();
  process.exit(0);
}

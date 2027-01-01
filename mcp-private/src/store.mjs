import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmdirSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// What is kept between runs: which of the week's calls were used, and the day's list. One small file per wallet, named by
// a hash, readable by this user only. The key and the questions are never written.
//
// Losing it costs nothing but time: calls already spent are refused, and others are taken.

/** A lock whose owner hasn't touched it for this long belongs to a program that died. */
const STALE_MS = 30_000;

export function holderStore(dir, wallet) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, `${createHash("sha256").update(`autonomo-private:${wallet}`).digest("hex").slice(0, 16)}.json`);
  const lock = `${file}.lock`;
  let queue = Promise.resolve();

  async function locked(work) {
    for (;;) {
      try {
        // Making a folder either works or fails, for one program at a time.
        mkdirSync(lock);
        break;
      } catch (e) {
        if (e.code !== "EEXIST") throw e;
        try {
          if (Date.now() - statSync(lock).mtimeMs > STALE_MS) rmdirSync(lock);
        } catch {
          // Gone in the meantime.
        }
        await new Promise((go) => setTimeout(go, 200));
      }
    }
    const touch = setInterval(() => {
      try {
        utimesSync(lock, new Date(), new Date());
      } catch {
        // Nothing to keep alive.
      }
    }, STALE_MS / 5);
    try {
      return await work();
    } finally {
      clearInterval(touch);
      try {
        rmdirSync(lock);
      } catch {
        // Already gone.
      }
    }
  }

  return {
    alone(work) {
      const mine = queue.then(() => locked(work));
      queue = mine.catch(() => {});
      return mine;
    },
    read() {
      let raw;
      try {
        raw = JSON.parse(readFileSync(file, "utf8"));
      } catch {
        return null;
      }
      const numbers = (v) => Array.isArray(v) && v.every((n) => Number.isInteger(n) && n >= 0);
      if (!Number.isInteger(raw?.week) || !numbers(raw.used) || !numbers(raw.shown)) return null;
      return { week: raw.week, used: raw.used, shown: raw.shown, list: raw.list && Number.isInteger(raw.list.day) && Array.isArray(raw.list.holders) && Array.isArray(raw.list.apis) ? raw.list : null };
    },
    write(state) {
      // Whole or not at all: a file cut short would forget which calls were used.
      writeFileSync(`${file}.new`, JSON.stringify(state), { mode: 0o600 });
      renameSync(`${file}.new`, file);
    },
  };
}

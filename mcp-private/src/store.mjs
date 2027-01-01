import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmdirSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// What is kept between runs: which of the week's calls were used and the day's list, or which of a pass's credits were.
// One small file per wallet or pass, named by a hash, readable by this user only. The key, the pass and the questions are
// never written.
//
// Losing it costs nothing but time: calls already spent are refused, and others are taken.

/** A lock whose owner hasn't touched it for this long belongs to a program that died. */
const STALE_MS = 30_000;

const numbers = (v) => Array.isArray(v) && v.every((n) => Number.isInteger(n) && n >= 0);

export const holderStore = (dir, wallet) =>
  fileStore(dir, `autonomo-private:${wallet}`, (raw) =>
    Number.isInteger(raw?.week) && numbers(raw.used) && numbers(raw.shown)
      ? { week: raw.week, used: raw.used, shown: raw.shown, list: raw.list && Number.isInteger(raw.list.day) && Array.isArray(raw.list.holders) && Array.isArray(raw.list.apis) ? raw.list : null }
      : null,
  );

/** `secret`: the pass's own text. Only a hash of it names the file, and it can't be worked back. */
export const passStore = (dir, secret) => fileStore(dir, `autonomo-private-pass:${secret}`, (raw) => (numbers(raw?.used) && numbers(raw.shown) ? { used: raw.used, shown: raw.shown } : null));

/** `check`: what a file holds, or null when it is damaged. */
function fileStore(dir, name, check) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, `${createHash("sha256").update(name).digest("hex").slice(0, 16)}.json`);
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
      try {
        return check(JSON.parse(readFileSync(file, "utf8")));
      } catch {
        return null;
      }
    },
    write(state) {
      // Whole or not at all: a file cut short would forget which calls were used.
      writeFileSync(`${file}.new`, JSON.stringify(state), { mode: 0o600 });
      renameSync(`${file}.new`, file);
    },
  };
}

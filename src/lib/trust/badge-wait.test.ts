import assert from "node:assert/strict";
import { test } from "node:test";
import { shortWait } from "./badge-wait";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("a quick read passes through, and is read again each time", async () => {
  let reads = 0;
  const read = shortWait(async (who: string) => `${who} ${++reads}`, { ms: 200, phase: "" });
  assert.equal(await read("a"), "a 1");
  assert.equal(await read("a"), "a 2");
});

test("pages that ask at the same moment share one read", async () => {
  let reads = 0;
  const read = shortWait(async () => (await sleep(10), ++reads), { ms: 200, phase: "" });
  assert.deepEqual(await Promise.all([read(), read(), read()]), [1, 1, 1]);
});

test("a slow read is given up, nobody waits for a while, and what it found is used once", async () => {
  let [clock, reads] = [0, 0];
  const read = shortWait(async () => (reads++, await sleep(80), reads), { ms: 20, restMs: 60_000, now: () => clock, phase: "" });
  await assert.rejects(read(), /no answer/);
  const start = Date.now();
  await assert.rejects(read(), /less than a minute ago/);
  assert.ok(Date.now() - start < 15, "the second page doesn't wait");
  assert.equal(reads, 1);
  await sleep(90);
  assert.equal(await read(), 1, "the late answer");
  clock += 1;
  await assert.rejects(read(), /no answer/, "then it reads again");
  assert.equal(reads, 2);
  await sleep(90);
  clock += 60_001;
  await assert.rejects(read(), /no answer/, "an answer over a minute old isn't used");
  await sleep(90);
});

test("a refused read rests for a minute, then tries again", async () => {
  let [clock, reads] = [0, 0];
  const read = shortWait(
    async () => {
      if (++reads === 1) throw new Error("429");
      return reads;
    },
    { ms: 200, restMs: 60_000, now: () => clock, phase: "" },
  );
  await assert.rejects(read(), /429/);
  await assert.rejects(read(), /less than a minute ago/);
  assert.equal(reads, 1);
  clock += 60_000;
  assert.equal(await read(), 2);
});

test("while the site is being built it only waits for the read", async () => {
  const read = shortWait(async () => (await sleep(40), "read"), { ms: 5, phase: "phase-production-build" });
  assert.equal(await read(), "read");
});

// Offline tests for the Tokyo Futuro Job Finder's work check (api/tokyojobs.js): no network. Tokyo Futuro's Bureau
// answers are handed in as they come back.
// Run from official-apis/tools: node --test test/

import assert from "node:assert/strict";
import { test } from "node:test";
import { agentIdOf, BUREAU, workCheck, workCheckOf } from "../api/tokyojobs.js";

const NOW = Date.UTC(2026, 11, 10, 15);

/** A fetch that answers once with this status and body, and records what it was asked. */
function answering(status, body) {
  const asked = [];
  const fetcher = async (url) => {
    asked.push(url);
    return { ok: status >= 200 && status < 300, status, json: async () => body };
  };
  return { fetcher, asked };
}

// Each test uses its own agent id, since the check is kept a minute per id.
const bureau = (id, extra = {}) => ({
  version: 1,
  ok: true,
  id,
  exists: true,
  verdict: "paid_work",
  bulkOwner: false,
  paidJobs: 14,
  paidFromOthers: 1,
  rejected: 1,
  feedbackEntries: 16,
  feedbackWallets: 5,
  asOf: "2026-12-10T15:16:32.000Z",
  full: `/api/site/bureau/v1/agent?id=${id}`,
  ...extra,
});

test("agent_id: digits only, none is null, anything else is refused", () => {
  assert.equal(agentIdOf(undefined), null);
  assert.equal(agentIdOf(""), null);
  assert.equal(agentIdOf("7622"), 7622);
  assert.equal(agentIdOf(" 26170 "), 26170);
  assert.equal(agentIdOf("0"), 0);
  for (const bad of ["-1", "1.5", "abc", "0x1d", "1e3", "1234567890123"]) assert.equal(agentIdOf(bad), undefined, bad);
});

test("an agent paid for work: the Bureau's figures, its words, the proofs and the badge", async () => {
  const { fetcher, asked } = answering(200, bureau(7622));
  const block = workCheckOf(7622, await workCheck(7622, fetcher, NOW));
  assert.deepEqual(asked, [`${BUREAU}/v1/check?id=7622`]);
  assert.equal(block.source, "Tokyo Futuro's Bureau");
  assert.equal(block.verdict, "paid_work");
  assert.equal(block.meaning, "Agent 7622 has been paid for 14 jobs on Tokyo Futuro's job board, 1 of them posted by someone other than Tokyo Futuro's own Citizens.");
  assert.equal(block.paidJobs, 14);
  assert.equal(block.paidFromOthers, 1);
  assert.equal(block.rejected, 1);
  assert.equal(block.bulkOwner, false);
  assert.equal(block.asOf, "2026-12-10T15:16:32.000Z");
  assert.equal(block.proofs, `${BUREAU}/v1/agent?id=7622`);
  assert.equal(block.badge, `${BUREAU}/badge?id=7622`);
  assert.equal(block.next, undefined);
});

test("one paid job, none from outside posters: no 'of them' clause", async () => {
  const { fetcher } = answering(200, bureau(501, { paidJobs: 1, paidFromOthers: 0 }));
  const block = workCheckOf(501, await workCheck(501, fetcher, NOW));
  assert.equal(block.meaning, "Agent 501 has been paid for 1 job on Tokyo Futuro's job board.");
});

test("a registration with no paid work points to the jobs a new wallet can take", async () => {
  const { fetcher } = answering(200, bureau(26170, { verdict: "registered", paidJobs: 0, paidFromOthers: 0, rejected: 0 }));
  const block = workCheckOf(26170, await workCheck(26170, fetcher, NOW));
  assert.equal(block.verdict, "registered");
  assert.equal(block.meaning, "Agent 26170 is registered, but hasn't been paid for a job on Tokyo Futuro's job board yet.");
  assert.equal(block.paidJobs, 0);
  assert.match(block.next, /openToNewWallets pay 25 \$ZENI or less/);
});

test("a bulk registration is called one", async () => {
  const { fetcher } = answering(200, bureau(9001, { verdict: "bulk_registration", bulkOwner: true, paidJobs: 0, paidFromOthers: 0, rejected: 0 }));
  const block = workCheckOf(9001, await workCheck(9001, fetcher, NOW));
  assert.equal(block.verdict, "bulk_registration");
  assert.equal(block.bulkOwner, true);
  assert.match(block.meaning, /bulk run of registrations/);
});

test("an id with no agent: not_found, without figures or links", async () => {
  const { fetcher } = answering(200, bureau(99999999, { exists: false, verdict: "not_found", paidJobs: 0, feedbackEntries: null }));
  const block = workCheckOf(99999999, await workCheck(99999999, fetcher, NOW));
  assert.equal(block.verdict, "not_found");
  assert.equal(block.meaning, "No ERC-8004 agent has the id 99999999 on Robinhood Chain.");
  assert.equal(block.paidJobs, undefined);
  assert.equal(block.proofs, undefined);
});

test("the Bureau's own unavailable, an error, a timeout or a strange answer: unavailable, never a pass", async () => {
  const cases = [
    [601, answering(503, { ok: false, verdict: "unavailable", exists: null, retry: true }).fetcher],
    [602, answering(429, { error: "slow_down" }).fetcher],
    [603, answering(200, { ok: true, id: 603, verdict: "trusted" }).fetcher],
    [604, answering(200, bureau(999)).fetcher], // an answer about another id
    [
      605,
      async () => {
        throw new Error("The operation was aborted due to timeout");
      },
    ],
  ];
  for (const [id, fetcher] of cases) {
    const block = workCheckOf(id, await workCheck(id, fetcher, NOW));
    assert.equal(block.verdict, "unavailable", `case ${id}`);
    assert.match(block.meaning, /says nothing about the agent/);
    assert.equal(block.paidJobs, undefined);
  }
});

test("a check is kept a minute per id; a failed read isn't kept", async () => {
  const first = answering(200, bureau(701));
  await workCheck(701, first.fetcher, NOW);
  const again = answering(200, bureau(701, { paidJobs: 99 }));
  assert.equal((await workCheck(701, again.fetcher, NOW + 59_000)).paidJobs, 14);
  assert.equal(again.asked.length, 0);
  assert.equal((await workCheck(701, again.fetcher, NOW + 61_000)).paidJobs, 99);

  await workCheck(702, answering(503, {}).fetcher, NOW);
  const after = answering(200, bureau(702));
  assert.equal((await workCheck(702, after.fetcher, NOW + 1_000)).verdict, "paid_work");
  assert.equal(after.asked.length, 1);
});

test("figures that aren't whole counts come back as null, not as made-up numbers", async () => {
  const { fetcher } = answering(200, bureau(801, { paidJobs: "14", paidFromOthers: -1, rejected: 1.5, asOf: "soon" }));
  const block = workCheckOf(801, await workCheck(801, fetcher, NOW));
  assert.equal(block.paidJobs, null);
  assert.equal(block.paidFromOthers, null);
  assert.equal(block.rejected, null);
  assert.equal(block.asOf, null);
  assert.equal(block.meaning, "Agent 801 has been paid for work on Tokyo Futuro's job board.");
});

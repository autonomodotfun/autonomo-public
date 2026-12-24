import assert from "node:assert/strict";
import { test } from "node:test";
import { AGENT_SLUGS } from "@/lib/agent/agent-tools";
import { TILES, tileFor } from "@/lib/agent/playground-wall";

// The agent has a tool for this one, but it isn't listed, so it has no tile.
const NOT_LISTED = new Set(["ostrapad-offer-finder"]);
const ON_THE_WALL = [...AGENT_SLUGS].filter((slug) => !NOT_LISTED.has(slug));

test("every API the agent can pay has a tile of its own", () => {
  assert.deepEqual(ON_THE_WALL.filter((slug) => !TILES[slug]), []);
});

test("a tile's question fits on two lines, and asking it sends a full question", () => {
  for (const slug of ON_THE_WALL) {
    const tile = tileFor(slug, slug);
    assert.ok(tile.question.length <= 31, `${slug}: "${tile.question}"`);
    assert.ok(tile.ask.length >= 3, slug);
  }
});

test("an API without a tile shows its own name and its example question", () => {
  const tile = tileFor("brand-new", "Brand New");
  assert.equal(tile.label, "Brand New");
  assert.equal(tile.question, tile.ask);
});

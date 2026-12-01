// How the docs agent's answers are split into blocks on /docs/search.
// Run: npx tsx --conditions=react-server --test src/app/docs/search/answer.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";
import { answerBlocks } from "./answer";

test("text between two code blocks stays text, and each block keeps its language", () => {
  const answer = ["Claude Code:", "", "```bash", "claude mcp add autonomo", "```", "", "Codex:", "", "```bash", "codex mcp add autonomo", "```", "Cursor and others:", "```json", '{ "mcpServers": {} }', "```"].join("\n");
  assert.deepEqual(answerBlocks(answer), [
    { kind: "p", lines: ["Claude Code:"] },
    { kind: "code", lang: "bash", code: "claude mcp add autonomo" },
    { kind: "p", lines: ["Codex:"] },
    { kind: "code", lang: "bash", code: "codex mcp add autonomo" },
    { kind: "p", lines: ["Cursor and others:"] },
    { kind: "code", lang: "json", code: '{ "mcpServers": {} }' },
  ]);
});

test("steps split by a blank line or code keep their own numbers, and indented code under a step is code", () => {
  const answer = ["1. Fund a wallet.", "", "2. Add the server:", "   ```bash", "   npx -y autonomo-mcp", "     --flag", "   ```", "3. Ask your agent", "   to find an API."].join("\n");
  assert.deepEqual(answerBlocks(answer), [
    { kind: "ol", start: 1, items: ["Fund a wallet."] },
    { kind: "ol", start: 2, items: ["Add the server:"] },
    { kind: "code", lang: "bash", code: "npx -y autonomo-mcp\n  --flag" },
    { kind: "ol", start: 3, items: ["Ask your agent to find an API."] },
  ]);
});

test("lists and paragraphs, and a code block still being written shows as code", () => {
  assert.deepEqual(answerBlocks("Two limits:\n- per call\n- per day\n\nSee the guide."), [
    { kind: "p", lines: ["Two limits:"] },
    { kind: "ul", items: ["per call", "per day"] },
    { kind: "p", lines: ["See the guide."] },
  ]);
  assert.deepEqual(answerBlocks("Run:\n```bash\nnpx autonomo-sdk fi"), [
    { kind: "p", lines: ["Run:"] },
    { kind: "code", lang: "bash", code: "npx autonomo-sdk fi" },
  ]);
  assert.deepEqual(answerBlocks("```\nplain\n```"), [{ kind: "code", lang: "text", code: "plain" }]);
});

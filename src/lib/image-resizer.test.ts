// The site's image resizer is closed (next.config.ts): no page uses it, and every new picture would cost money.
// Run: npx tsx --conditions=react-server --test src/lib/image-resizer.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";
import nextConfig from "../../next.config";

test("the image resizer takes no picture, neither another site's nor our own", () => {
  assert.deepEqual(nextConfig.images, { remotePatterns: [], localPatterns: [] });
});

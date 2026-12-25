import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

// Clearing a tag with { expire: 0 } throws the stored pages away, and the next visitor of each waits 2 to 4 seconds
// while it is made again. That is right after someone changed something and looks at it; a job nobody is looking at
// marks them old instead ("max"), and the next visitor gets the stored page at once.
test("no background job throws stored pages away", () => {
  const cron = join(process.cwd(), "src/app/api/cron");
  const files = [...(readdirSync(cron, { recursive: true }) as string[]).filter((f) => f.endsWith("route.ts")).map((f) => join(cron, f)), join(process.cwd(), "src/lib/payments/burn.ts")];
  assert.ok(files.length > 10, `only ${files.length} jobs read`);
  for (const f of files) assert.doesNotMatch(readFileSync(f, "utf8"), /expire: 0|\brevalidateCatalog\b|updateTag\(/, f);
});

// The one exception goes through its own function: the Playground's agent takes the most it will pay from these reads.
test("the daily repricing drops the gateways at once, and leaves the directory's pages alone", () => {
  const reprice = readFileSync(join(process.cwd(), "src/lib/payments/reprice.ts"), "utf8");
  assert.match(reprice, /dropGatewayReads\(\)/);
  assert.doesNotMatch(reprice, /revalidateCatalog|refreshDirectory/);
  const queries = readFileSync(join(process.cwd(), "src/lib/directory/queries.ts"), "utf8");
  assert.match(queries, /dropGatewayReads = \(\) => revalidateTag\(CATALOG_TAGS\.gateways, \{ expire: 0 \}\)/);
  assert.match(queries, /refreshDirectory = \(\) => revalidateTag\(CATALOG_TAGS\.directory, "max"\)/);
});

import { between } from "../excerpt";

// The pieces of route.mjs shown beside the guide's steps, each named by its first and its last line. They are cut
// from the tested file when the site is built, and route.test.ts checks each one is still there.
export const PARTS = {
  ask: ["const first = await fetch(url);", "};"],
  pay: ["  const { header, price } = await sign(step.required);", "  const body = await read(res);"],
  read: ["  if (res.status === 200) {", "  }"],
} as const;

export const parts = (example: string) => ({
  ask: between(example, ...PARTS.ask),
  pay: between(example, ...PARTS.pay),
  read: between(example, ...PARTS.read),
});

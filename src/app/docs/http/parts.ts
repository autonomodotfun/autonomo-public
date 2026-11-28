import { between } from "../excerpt";

// The pieces of pay.mjs and pay.py shown beside the guide's five steps, each named by its first and its last line
// (a mark that ends in "…" names a line by its start). They are cut from the tested files when the site is built,
// and pay.test.ts checks each one is still there.
export const STEPS = ["ask", "choose", "sign", "pay", "read"] as const;
type Marks = Record<(typeof STEPS)[number], readonly [string, string]>;

export const JS: Marks = {
  ask: ["const first = await fetch(url);", "const required = decode(…"],
  choose: ["const offer = required.accepts.find(", "if (price > MAX_PRICE) throw…"],
  sign: ["const authorization = {", "});"],
  pay: ["const payment = {", "const paid = await fetch(…"],
  read: ["if (paid.status === 402) {", "if (receipt) console.log(…"],
};

export const PY: Marks = {
  ask: ["first = get()", "required = decode(…"],
  choose: ["offer = next(", "    sys.exit(f\"The price is…"],
  sign: ["nonce = secrets.token_bytes(32)…", ")"],
  pay: ["payment = {", "paid = get(…"],
  read: ["if paid.status == 402:", "    print(f\"Paid…"],
};

const cut = (example: string, marks: Marks) =>
  Object.fromEntries(STEPS.map((step) => [step, between(example, ...marks[step])])) as Record<(typeof STEPS)[number], string>;

export const parts = (js: string, py: string) => ({ js: cut(js, JS), py: cut(py, PY) });

// Autonomo's end of the private line (src/lib/private/line-rules.ts): a program that stays on, listens on public relays and
// hands private calls to the site. The callers' IP addresses stop at the relays.
//
//   npx tsx --conditions=react-server scripts/private-line.ts key     makes a key pair, once
//   npx tsx --conditions=react-server scripts/private-line.ts         runs the desk
//   npx tsx --conditions=react-server scripts/private-line.ts check   tries each relay, from another computer
//
// Env: PRIVATE_LINE_SECRET   the desk's own key, 64 characters. Only here, never on the site. It holds nothing. Whoever has
//                            it could answer in the desk's place and read new questions, so change it if it leaks.
//      PRIVATE_LINE_RELAYS   the relays, separated by commas: the same list as the site's.
//      PRIVATE_LINE_KEY      the public key, for `check`: the same as the site's.
//      PRIVATE_PASS, PRIVATE_PASS_ADDRESS, ROBINHOOD_RPC_URL   as on the site.
//      AUTONOMO_URL          the site, https://autonomo.fun by default.
//
// Keep it running with whatever your server uses for that (systemd, pm2, Docker). Before an update, stop it with SIGTERM
// and give it up to 100 seconds: it finishes the calls it has.
//
// Run one copy. Two would both take every call, and the second would be told its credits are used.

import { generateSecretKey, getPublicKey } from "nostr-tools/pure";
import { openLine } from "@/lib/private/line-client";
import { lineDesk, type DeskAnswer } from "@/lib/private/line-desk";
import { relayLink, type RelayLink } from "@/lib/private/line-relay";
import { readLine } from "@/lib/private/line-rules";
import { passHome, rootAt } from "@/lib/private/pass-chain";
import { verifyCredit } from "@/lib/private/pass-verify";

const env = process.env;
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const stop = (why: string): never => {
  console.error(why);
  process.exit(1);
};
const mode = process.argv[2] ?? "run";

if (mode === "key") {
  const secret = generateSecretKey();
  console.log(`PRIVATE_LINE_SECRET=${hex(secret)}   (this program only)\nPRIVATE_LINE_KEY=${getPublicKey(secret)}   (the site)`);
  process.exit(0);
}

if (mode === "check") {
  const line = readLine(env.PRIVATE_LINE_KEY, env.PRIVATE_LINE_RELAYS) ?? stop("Set PRIVATE_LINE_KEY and PRIVATE_LINE_RELAYS.");
  let good = 0;
  for (const url of line.relays) {
    const t = Date.now();
    try {
      const one = await openLine({ ...line, relays: [url] });
      const opened = Date.now() - t;
      // An empty call: refused by the desk, never sent to the site. It is as large as a real one, and so is its answer.
      const res = await one.send({}).finally(one.close);
      if (res.status !== 400) throw new Error(`an unexpected answer (${res.status})`);
      console.log(`ok      ${url}   opened in ${opened} ms, a call and its answer in ${Date.now() - t - opened} ms`);
      good++;
    } catch (e) {
      console.log(`FAILED  ${url}   ${e instanceof Error ? e.message : e}`);
    }
  }
  process.exit(good === line.relays.length ? 0 : 1);
}
if (mode !== "run") stop("Use it with key, check, or nothing.");

// ---------- the desk ----------

const secretText = env.PRIVATE_LINE_SECRET?.trim() ?? "";
if (!/^[0-9a-f]{64}$/.test(secretText)) stop("Set PRIVATE_LINE_SECRET. `private-line.ts key` makes one.");
const secret = Uint8Array.from(Buffer.from(secretText, "hex"));
const { relays } = readLine(getPublicKey(secret), env.PRIVATE_LINE_RELAYS) ?? stop("Set PRIVATE_LINE_RELAYS.");
if (env.PRIVATE_LINE_KEY && env.PRIVATE_LINE_KEY.trim().toLowerCase() !== getPublicKey(secret)) stop("PRIVATE_LINE_KEY isn't this secret's public key.");
const home = passHome() ?? stop("Private calls are off: set PRIVATE_PASS and PRIVATE_PASS_ADDRESS.");
const site = new URL("/api/private/call", env.AUTONOMO_URL ?? "https://autonomo.fun");

/** Errors of a connection that was never made: the site can't have seen the call. */
const NEVER_SENT = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT", "EHOSTUNREACH", "ENETUNREACH"]);

const notReached: DeskAnswer = { status: 503, credits: "kept", type: "application/json", text: JSON.stringify({ error: "try_again", message: "Autonomo is briefly unavailable. Your credits are kept." }) };

async function forward(call: unknown): Promise<DeskAnswer> {
  let res: Response;
  try {
    res = await fetch(site, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(call), redirect: "manual", signal: AbortSignal.timeout(95_000) });
  } catch (e) {
    const code = (e as { cause?: { code?: string } }).cause?.code ?? "";
    if (!NEVER_SENT.has(code)) throw e;
    return notReached;
  }
  const credits = res.headers.get("x-autonomo-credits");
  if (credits === null && res.status < 500) {
    // Not our route: a redirect, the host's firewall, or a site where private calls are off. The call never got there.
    console.log(`the site turns calls away (${res.status}): check AUTONOMO_URL, PRIVATE_PASS on the site, and the host's firewall`);
    await res.body?.cancel();
    return notReached;
  }
  return { status: res.status, credits: credits === "kept" || credits === "spent" ? credits : null, type: res.headers.get("content-type") ?? "application/json", text: await res.text() };
}

/** Relays limit how fast anyone may write: what goes to each is spaced out. Two lines, and what a pass paid for goes first,
 * so people who send junk only slow each other down. */
const GAP_MS = 40;
type Event = Parameters<RelayLink["send"]>[0];
const waiting = relays.map(() => ({ paid: [] as Event[], rest: [] as Event[] }));
const MAX_LINE = 2_000;

const desk = lineDesk({
  secret,
  publish: (event, to, paid) =>
    to.forEach((i) => {
      const w = waiting[i][paid ? "paid" : "rest"];
      if (w.length < MAX_LINE) w.push(event);
    }),
  forward,
  rootAt: (count) => rootAt(home, count),
  holds: (call, proof, root) => verifyCredit(home, root, { api: call.api, path: call.path, query: call.query }, proof),
});

const notes = relays.map(() => 0);
const links = relays.map((url, i) =>
  relayLink({
    url,
    me: desk.key,
    watch: true,
    heard: (e) => desk.hear(e, i),
    ready: () => console.log(`listening on ${url}`),
    refused: (why) => {
      // What the relay says is a stranger's text: short, on one line, and not more than once a minute.
      if (Date.now() - notes[i] < 60_000) return;
      notes[i] = Date.now();
      console.log(`${url} refused: ${JSON.stringify(why.slice(0, 120))}`);
    },
  }),
);
setInterval(() => {
  // What waited through a cut is too old for the relays, and its caller has asked again since.
  const old = Date.now() / 1000 - 45;
  links.forEach((l, i) => {
    const { paid, rest } = waiting[i];
    for (const w of [paid, rest]) while (w.length && w[0].created_at < old) w.shift();
    const next = l.up() && (paid.shift() ?? rest.shift());
    if (next) l.send(next);
  });
}, GAP_MS);
setInterval(desk.tidy, 30_000);
setInterval(() => {
  const s = desk.state();
  const up = links.filter((l) => l.up()).length;
  console.log(`${up} of ${relays.length} relays, ${s.busy + s.waiting} calls being answered`);
}, 10 * 60_000);
// Told to stop, for an update: the calls being answered finish first, or their callers would lose their credits.
let stopping = false;
const leave = () => {
  links.forEach((l) => l.close());
  process.exit(0);
};
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    // Asked twice: at once.
    if (stopping) return leave();
    stopping = true;
    desk.close();
    console.log("finishing the calls being answered, then stopping");
    const end = Date.now() + 100_000;
    setInterval(() => {
      const s = desk.state();
      if ((!s.busy && !s.waiting && waiting.every((w) => !w.paid.length)) || Date.now() > end) leave();
    }, 1_000);
  });
}
console.log(`the private line's desk, key ${desk.key}`);

// Autonomo's end of the private line (src/lib/private/line-rules.ts): a program that stays on, listens on public relays and
// hands private calls to the site. The callers' IP addresses stop at the relays.
//
//   npx tsx --conditions=react-server scripts/private-line.ts key     makes a key pair, once
//   npx tsx --conditions=react-server scripts/private-line.ts         runs the desk
//   npx tsx --conditions=react-server scripts/private-line.ts check   tries each relay, from another computer
//   npx tsx --conditions=react-server scripts/private-line.ts trial   makes mcp-private/trial.json again, after the circuit changed
//
// Env: PRIVATE_LINE_SECRET   the desk's own key, 64 characters. Only here, never on the site. It holds nothing. Whoever has
//                            it could answer in the desk's place and read new questions, so change it if it leaks.
//      PRIVATE_LINE_RELAYS   the relays, separated by commas: the same list as the site's.
//      PRIVATE_LINE_KEY      the public key, for `check`: the same as the site's.
//      PRIVATE_PASS, PRIVATE_PASS_ADDRESS, ROBINHOOD_RPC_URL   as on the site.
//      AUTONOMO_URL          the site, https://autonomo.fun by default.
//
// Free private calls for holders (src/lib/private/holder-rules.ts) go through the same desk. For those, run
// `npm ci --ignore-scripts` in mcp-private first, and set:
//
//      HOLDER_PRIVATE_CALLS, PRIVATE_DESK_SECRET   as on the site.
//      BLOCKSCOUT_KEY        to find the holders. Any node will do: old balances are worked out from the transfers.
//
// Passes and holders' calls each work without the other.
//
// Keep it running with whatever your server uses for that (systemd, pm2, Docker). Before an update, stop it with SIGTERM
// and give it up to 100 seconds: it finishes the calls it has.
//
// Run one copy. Two would both take every call, and the second would be told its credits are used.

import { readFileSync, writeFileSync } from "node:fs";
import { generateSecretKey, getPublicKey } from "nostr-tools/pure";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { TOKEN } from "@/lib/constants";
import { holderChain } from "@/lib/private/holder-chain";
import { holderDesk } from "@/lib/private/holder-desk";
import { deskSignature, holderCallsOn } from "@/lib/private/holder-gateway";
import { holderPlace, holderRoot, type Holder } from "@/lib/private/holder-list";
import { DESK_HEADER, HOLDER_BYTES, publicValues, type HolderApi, type HolderHome } from "@/lib/private/holder-rules";
import { holderSeek } from "@/lib/private/holder-seek";
import { openLine } from "@/lib/private/line-client";
import { lineDesk, type DeskAnswer, type DeskDeps } from "@/lib/private/line-desk";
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

/** Where the proof tool is: next to this folder, here and on the server. */
const tools = new URL("../mcp-private/", import.meta.url);
type Proofs = { prove: (a: object) => Promise<{ proof: string; values: bigint[] }>; verify: (proof: string, values: bigint[]) => Promise<boolean> };
async function proofTools() {
  const { holderProofs } = (await import(new URL("proof.mjs", tools).href).catch(() => {
    throw new Error("run `npm ci --ignore-scripts` in mcp-private first");
  })) as { holderProofs: () => Promise<Proofs> };
  return holderProofs();
}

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
      const took = Date.now() - t - opened;
      // A holder's call is larger. A relay that takes one takes the parts of an answer too: they are the same size.
      const large = await openLine({ ...line, relays: [url] }, { callBytes: HOLDER_BYTES });
      if ((await large.send({}).finally(large.close)).status !== 400) throw new Error("an unexpected answer to a large call");
      console.log(`ok      ${url}   opened in ${opened} ms, a call and its answer in ${took} ms, and it takes holders' calls`);
      good++;
    } catch (e) {
      console.log(`FAILED  ${url}   ${e instanceof Error ? e.message : e}`);
    }
  }
  process.exit(good === line.relays.length ? 0 : 1);
}
if (mode === "trial") {
  // A proof by a wallet made up here, for the desk to check at its start. Make it again when the circuit changes.
  const key = generatePrivateKey();
  const holders: Holder[] = [{ wallet: privateKeyToAccount(key).address.toLowerCase() as Holder["wallet"], calls: 20 }];
  const shows = publicValues({ home: { chainId: TOKEN.chainId, token: TOKEN.address }, root: holderRoot(holders), week: 1, question: { api: "trial", path: "/trial", query: "" }, tags: ["1"] });
  const made = await (await proofTools()).prove({ key: BigInt(key), place: holderPlace(holders, holders[0].wallet), numbers: [0], week: shows[1], question: shows[2] });
  writeFileSync(new URL("trial.json", tools), `${JSON.stringify({ proof: made.proof, values: made.values.map(String) })}\n`);
  process.exit(0);
}
if (mode !== "run") stop("Use it with key, check, trial, or nothing.");

// ---------- the desk ----------

const secretText = env.PRIVATE_LINE_SECRET?.trim() ?? "";
if (!/^[0-9a-f]{64}$/.test(secretText)) stop("Set PRIVATE_LINE_SECRET. `private-line.ts key` makes one.");
const secret = Uint8Array.from(Buffer.from(secretText, "hex"));
const { relays } = readLine(getPublicKey(secret), env.PRIVATE_LINE_RELAYS) ?? stop("Set PRIVATE_LINE_RELAYS.");
if (env.PRIVATE_LINE_KEY && env.PRIVATE_LINE_KEY.trim().toLowerCase() !== getPublicKey(secret)) stop("PRIVATE_LINE_KEY isn't this secret's public key.");
const home = passHome();
const withHolders = holderCallsOn();
if (!home && !withHolders) stop("Private calls are off: set PRIVATE_PASS and PRIVATE_PASS_ADDRESS, or HOLDER_PRIVATE_CALLS and PRIVATE_DESK_SECRET.");
if (env.HOLDER_PRIVATE_CALLS?.trim().toLowerCase() === "on" && !withHolders) stop("PRIVATE_DESK_SECRET must be 32 characters or more.");
const at = (path: string) => new URL(path, env.AUTONOMO_URL ?? "https://autonomo.fun");

/** Errors of a connection that was never made: the site can't have seen the call. */
const NEVER_SENT = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT", "EHOSTUNREACH", "ENETUNREACH"]);

const notReached: DeskAnswer = { status: 503, credits: "kept", type: "application/json", text: JSON.stringify({ error: "try_again", message: "Autonomo is briefly unavailable. Nothing was spent." }) };

async function post(path: string, body: string, headers: Record<string, string> = {}): Promise<DeskAnswer> {
  let res: Response;
  try {
    res = await fetch(at(path), { method: "POST", headers: { "content-type": "application/json", ...headers }, body, redirect: "manual", signal: AbortSignal.timeout(95_000) });
  } catch (e) {
    const code = (e as { cause?: { code?: string } }).cause?.code ?? "";
    if (!NEVER_SENT.has(code)) throw e;
    return notReached;
  }
  const credits = res.headers.get("x-autonomo-credits");
  if (credits === null && res.status < 500) {
    // Not our route: a redirect, the host's firewall, or a site where private calls are off. The call never got there.
    console.log(`the site turns calls away (${res.status}): check AUTONOMO_URL, the switches on the site, and the host's firewall`);
    await res.body?.cancel();
    return notReached;
  }
  return { status: res.status, credits: credits === "kept" || credits === "spent" ? credits : null, type: res.headers.get("content-type") ?? "application/json", text: await res.text() };
}

// ---------- holders' calls ----------

/** Turns them on: checks a saved proof and a false one, so broken tools show at once, then works out today's list. */
async function startHolders() {
  const token: HolderHome = { chainId: TOKEN.chainId, token: TOKEN.address };
  const key = env.BLOCKSCOUT_KEY?.trim();
  if (!key) throw new Error("set BLOCKSCOUT_KEY, for the list of holders");
  const proofs = await proofTools();

  // A saved proof, not a new one: making one takes twice the memory of checking it, and the desk only ever checks.
  const saved = JSON.parse(readFileSync(new URL("trial.json", tools), "utf8")) as { proof: string; values: string[] };
  const good = saved.values.map(BigInt);
  const wrong = [...good];
  wrong[2] += 1n;
  if (!(await proofs.verify(saved.proof, good)) || (await proofs.verify(saved.proof, wrong))) throw new Error("the proof tools don't work here");

  const desk = holderDesk({
    home: token,
    decimals: TOKEN.decimals,
    chain: holderChain({ rpcUrl: env.ROBINHOOD_RPC_URL?.trim() || TOKEN.rpcUrl, token: TOKEN.address }),
    seek: holderSeek({ key, chainId: TOKEN.chainId, token: TOKEN.address }),
    verify: proofs.verify,
    forward: async (ask) => {
      const body = JSON.stringify(ask);
      return post("/api/private/holder-call", body, { [DESK_HEADER]: deskSignature(body) });
    },
  });
  const day = async () => {
    try {
      if (await desk.refresh()) console.log(`today's list: ${desk.latest()!.holders.length} wallets with calls`);
    } catch (e) {
      console.log(`today's list isn't there yet: ${e instanceof Error ? e.message.split("\n")[0].slice(0, 160) : "error"}`);
    }
  };
  let known = false;
  const offer = async () => {
    try {
      const res = await fetch(at("/api/private/holder-call"), { signal: AbortSignal.timeout(20_000), redirect: "manual" });
      if (!res.ok) return console.log(`the site has no APIs for holders (${res.status}): is HOLDER_PRIVATE_CALLS on there?`);
      const { apis } = (await res.json()) as { apis: HolderApi[] };
      desk.offer(apis);
      if (!known && apis.length) console.log(`${apis.length} APIs for holders`);
      known ||= apis.length > 0;
    } catch {
      console.log("the site's APIs for holders can't be read");
    }
  };
  await offer();
  await day();
  setInterval(day, 60_000);
  setInterval(offer, 5 * 60_000);
  // At first more often: until the APIs are known, holders get no list.
  const soon = setInterval(() => (known ? clearInterval(soon) : void offer()), 30_000);
  return desk.holders;
}
let holders: DeskDeps["holders"];
/** On the side: passes don't wait for the list of holders, and keep working when something about holders' calls is broken. */
async function bringHolders() {
  try {
    holders = await startHolders();
  } catch (e) {
    console.log(`holders' calls are off, trying again in a minute: ${e instanceof Error ? e.message.split("\n")[0].slice(0, 160) : "error"}`);
    setTimeout(bringHolders, 60_000);
  }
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
  forward: (call) => post("/api/private/call", JSON.stringify(call)),
  rootAt: async (count) => (home ? rootAt(home, count) : null),
  get holders() {
    return holders;
  },
  holds: (call, proof, root) => home !== null && verifyCredit(home, root, { api: call.api, path: call.path, query: call.query }, proof),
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
if (withHolders) void bringHolders();

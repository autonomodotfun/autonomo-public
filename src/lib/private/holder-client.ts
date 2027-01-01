import type { Hex } from "viem";
import { holderList, holderPlace, ListIncomplete, type Holder, type HolderChain } from "@/lib/private/holder-list";
import { AVERAGE_DAYS, dayAt, DAY_S, HOLDER_BYTES, HOLDER_CALL, HOLDER_LIST, holderQuestion, publicValues, weekOf, weekScope, weekStart, type HolderApi, type HolderHome } from "@/lib/private/holder-rules";
import { openLine, type OpenLine } from "@/lib/private/line-client";
import type { Line } from "@/lib/private/line-rules";
import { questionError, type PrivateQuestion } from "@/lib/private/pass-rules";

// The holder's side of free private calls. It runs on the holder's computer (mcp-private). The key stays there, and what
// leaves is the question, a proof and its tags, through the relays only.
//
// What it is careful about:
// - It never contacts Autonomo's site, and never falls back to it when the relays don't work.
// - It works out the list of holders itself, from a node Autonomo doesn't run, and never asks that node about its own
//   wallet alone.
// - A call's tag is the same every time, so a call sent with two questions would tie them together. Calls are written down
//   as used before anything leaves. The ones a failed question gives back are used last.
// - Each question gets a line of its own, with a new key, so two questions can't be tied together by that.

export type Prove = (a: { key: bigint; place: NonNullable<ReturnType<typeof holderPlace>>; numbers: number[]; week: bigint; question: bigint }) => Promise<{ proof: string; values: bigint[] }>;

/** What is kept between runs, per wallet. */
export type HolderState = {
  week: number;
  /** Calls spent this week, or sent without an answer. */
  used: number[];
  /** Calls still good that already went out once, with a question that failed. */
  shown: number[];
  /** The day's list, once checked. */
  list: { day: number; holders: Holder[]; apis: HolderApi[]; wallets: number } | null;
};
export type HolderStore = {
  /** Does one thing at a time, across every copy of the program that uses this wallet. */
  alone: <T>(work: () => Promise<T>) => Promise<T>;
  read: () => HolderState | null;
  write: (s: HolderState) => void;
};

/** Something the holder should read as it is. Nothing was asked, or the week's calls are kept. */
export class HolderStop extends Error {}

const MAX_ROUNDS = 6;
const CLOCK_MS = 5 * 60_000;
const join = (a: number[], b: number[]) => [...new Set([...a, ...b])].sort((x, y) => x - y);
const without = (a: number[], b: number[]) => a.filter((n) => !b.includes(n));

/** Picks `n` of the week's calls at random, those already seen once last, or null when too few are left. In order, two
 * copies of the program would keep taking the same one. */
export function pickNumbers(calls: number, s: Pick<HolderState, "used" | "shown">, n: number, random = (below: number) => crypto.getRandomValues(new Uint32Array(1))[0] % below) {
  const free = Array.from({ length: calls }, (_, i) => i).filter((i) => !s.used.includes(i));
  const fresh = free.filter((i) => !s.shown.includes(i));
  const seen = free.filter((i) => s.shown.includes(i));
  if (free.length < n) return null;
  return Array.from({ length: n }, () => {
    const from = fresh.length ? fresh : seen;
    return from.splice(random(from.length), 1)[0];
  });
}

export function holderClient(a: {
  key: bigint;
  /** The key's address, in small letters. */
  wallet: Hex;
  home: HolderHome;
  decimals: number;
  line: Line;
  chain: HolderChain & { contracts: (wallets: Hex[]) => Promise<boolean[]> };
  prove: Prove;
  store: HolderStore;
  open?: typeof openLine;
  now?: () => number;
}) {
  const clock = a.now ?? Date.now;
  let ahead: number | null = null;
  let set = 0;
  /** The chain's time rather than this computer's, which relays would turn away if it were a minute off. Looked up again now
   * and then: this program can stay on for days, on a computer that sleeps. */
  async function setClock() {
    if (ahead !== null && Math.abs(clock() - set) < CLOCK_MS) return;
    ahead = (await a.chain.latest()).unix * 1000 - clock();
    set = clock();
  }
  const now = () => clock() + (ahead ?? 0);
  const unix = () => Math.floor(now() / 1000);

  const line = () => (a.open ?? openLine)(a.line, { now, callBytes: HOLDER_BYTES });
  async function through<T>(work: (l: OpenLine) => Promise<T>) {
    const l = await line();
    try {
      return await work(l);
    } finally {
      l.close();
    }
  }

  function state(): HolderState {
    const kept = a.store.read();
    const week = weekOf(dayAt(unix()));
    if (!kept) return { week, used: [], shown: [], list: null };
    return kept.week === week ? kept : { week, used: [], shown: [], list: kept.list };
  }

  /** The day's list. Autonomo says which addresses to look at. Everything else is read from the chain and checked. */
  async function list(fresh = false) {
    await setClock();
    const s = state();
    if (!fresh && s.list?.day === dayAt(unix())) return s.list;
    const res = await through((l) => l.send({ v: HOLDER_LIST }));
    const said = (await res.json().catch(() => null)) as { message?: unknown; day?: unknown; root?: unknown; midnights?: unknown; holders?: unknown; apis?: unknown } | null;
    if (res.status !== 200 || !said) throw new HolderStop(typeof said?.message === "string" ? said.message.slice(0, 300) : "Autonomo didn't send today's list of holders.");
    const day = said.day;
    // Just after midnight, yesterday's list is still the newest there is.
    if (day !== dayAt(unix()) && day !== dayAt(unix()) - 1) throw new HolderStop("Autonomo's list of holders is out of date. Try again in a few minutes.");
    if (s.list?.day === day && !fresh) return s.list;

    const blocks = await checkMidnights(day, said.midnights);
    let made;
    try {
      made = await holderList({ chain: a.chain, day, decimals: a.decimals, candidates: Array.isArray(said.holders) ? said.holders : [], blocks });
    } catch (e) {
      if (e instanceof ListIncomplete) throw new HolderStop("Autonomo's list leaves out some holders. It was not used and nothing was asked: a shorter list could show who you are.");
      throw e;
    }
    if (String(made.root) !== said.root) throw new HolderStop("Autonomo's list of holders isn't the one on the chain. It was not used and nothing was asked.");
    const isContract = await a.chain.contracts(made.holders.map((h) => h.wallet));
    const next = { day, holders: made.holders, apis: readApis(said.apis), wallets: isContract.filter((c) => !c).length };
    a.store.write({ ...state(), list: next });
    return next;
  }

  /** The seven first blocks Autonomo gives save a long search. Each is checked, and searched for when it is wrong. */
  async function checkMidnights(day: number, given: unknown) {
    const blocks = new Map<number, number>();
    if (!Array.isArray(given) || given.length !== AVERAGE_DAYS) return blocks;
    for (let i = 0; i < AVERAGE_DAYS; i++) {
      const [d, b] = [day - AVERAGE_DAYS + 1 + i, given[i]];
      if (!Number.isSafeInteger(b) || b < 2) continue;
      const [before, at] = [await a.chain.unixOf(b - 1), await a.chain.unixOf(b)];
      if (before < d * DAY_S && at >= d * DAY_S) blocks.set(d, b);
    }
    return blocks;
  }

  async function status() {
    const l = await list();
    const s = state();
    const calls = l.holders.find((h) => h.wallet === a.wallet)?.calls ?? 0;
    return { calls, left: calls - s.used.filter((n) => n < calls).length, among: l.wallets, day: l.day, renews: weekStart(s.week + 1), apis: l.apis };
  }

  async function ask(question: PrivateQuestion, step: (s: "list" | "proof" | "asking") => void = () => {}) {
    const wrong = questionError(question);
    if (wrong) throw new HolderStop(wrong);
    return a.store.alone(async () => {
      step("list");
      let l = await list();
      const api = l.apis.find((x) => x.api === question.api);
      if (!api) throw new HolderStop(`No API called ${question.api} is free for holders. These are: ${l.apis.map((x) => x.api).join(", ")}.`);
      for (let round = 0, renewed = false; round < MAX_ROUNDS; round++) {
        const place = holderPlace(l.holders, a.wallet);
        if (!place) throw new HolderStop("This wallet isn't in today's list of holders. It takes an average of 250,000 $AUTONOMO over the last seven days: after a purchase, that takes a few days.");
        const s = state();
        const numbers = pickNumbers(place.calls, s, api.calls);
        if (!numbers) {
          const left = place.calls - s.used.filter((n) => n < place.calls).length;
          throw new HolderStop(`This question counts for ${api.calls} of the week's calls and ${left} ${left === 1 ? "is" : "are"} left. They renew on Monday, 00:00 UTC.`);
        }
        step("proof");
        const made = await a.prove({ key: a.key, place, numbers, week: weekScope(a.home, s.week), question: holderQuestion(a.home, question) });
        const tags = made.values.slice(4, 4 + numbers.length).map(String);
        const should = publicValues({ home: a.home, root: place.root, week: s.week, question, tags });
        if (made.values.length !== should.length || should.some((v, i) => v !== made.values[i])) throw new Error("the proof shows something else than it should");

        const used: HolderState = { ...s, used: join(s.used, numbers), shown: without(s.shown, numbers) };
        a.store.write(used);
        const back = (gone: number[] = []) => a.store.write({ ...used, used: join(s.used, gone), shown: without(join(s.shown, numbers), gone) });
        step("asking");
        const sent = { v: HOLDER_CALL, ...question, day: l.day, week: s.week, tags, proof: made.proof };
        const opened = await line().catch((e) => {
          a.store.write(s);
          throw e;
        });
        // If this throws, nobody knows whether the calls were spent: they stay written down as used.
        const res = await opened.send(sent).finally(opened.close);
        const body = await res.json().catch(() => null);
        if (res.headers.get("x-autonomo-credits") !== "kept") return { status: res.status, body, calls: api.calls, kept: false };

        const said = body as { error?: unknown; used?: unknown } | null;
        if (res.status === 409 && said?.error === "credit_used" && Array.isArray(said.used)) {
          // Spent by another copy of the program: those are gone, the others are still good.
          back(numbers.filter((_, i) => (said.used as unknown[]).includes(i)));
          continue;
        }
        back();
        if (res.status === 409 && (said?.error === "list_old" || said?.error === "week_over") && !renewed) {
          renewed = true;
          l = await list(true);
          continue;
        }
        return { status: res.status, body, calls: api.calls, kept: true };
      }
      throw new HolderStop("Most of this week's calls were used by another copy of this program. Try again.");
    });
  }

  return { status: () => a.store.alone(status), ask };
}

function readApis(raw: unknown): HolderApi[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 200).flatMap((r) => {
    const { api, name, about, calls, paths } = (r ?? {}) as Record<string, unknown>;
    if (typeof api !== "string" || typeof name !== "string" || typeof about !== "string" || typeof paths !== "string") return [];
    if (typeof calls !== "number" || !Number.isInteger(calls) || calls < 1 || calls > 5) return [];
    return [{ api: api.slice(0, 100), name: name.slice(0, 100), about: about.slice(0, 300), calls, paths: paths.slice(0, 400) }];
  });
}


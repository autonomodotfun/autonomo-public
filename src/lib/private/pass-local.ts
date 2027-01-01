import { openLine, type OpenLine } from "@/lib/private/line-client";
import type { Line } from "@/lib/private/line-rules";
import { PASS_APIS } from "@/lib/private/pass-apis";
import { askPrivately, creditsLeft } from "@/lib/private/pass-ask";
import { commitmentOf, type Prove } from "@/lib/private/pass-client";
import { MAX_CALL_CREDITS, PASS_CREDITS, questionError, type PassHome, type PrivateQuestion } from "@/lib/private/pass-rules";
import { splitTicket } from "@/lib/private/pass-ticket";

// A pass on its owner's own computer (mcp-private), for an AI app to use. The same pass as the page's, and the same care:
// pass-ask.ts makes the call, and what leaves is the question and its proofs, through the relays only.
//
// - It never contacts Autonomo's site, and never falls back to it when the relays don't work.
// - It reads the whole list of passes from a node, never one place in it.
// - Each question gets a line of its own, with a new key, so two questions can't be tied together by that.
// - The pass can be used here and on the page at once. Neither knows what the other spent, so credits that turn out to be
//   gone are replaced, and written down.

/** What is kept between runs, per pass: credits spent, and credits that already went out once with a question that failed. */
export type LocalPassState = { used: number[]; shown: number[] };
export type LocalPassStore = {
  /** Does one thing at a time, across every copy of the program that uses this pass. */
  alone: <T>(work: () => Promise<T>) => Promise<T>;
  read: () => LocalPassState | null;
  write: (s: LocalPassState) => void;
};
export type PassNode = {
  /** The chain's time, in seconds. */
  unix: () => Promise<number>;
  /** Every pass sold, in order. */
  list: () => Promise<bigint[]>;
};

/** Something the pass's owner should read as it is. Nothing was asked, or the credits are kept. */
export class PassStop extends Error {}

export function passClient(a: { secret: bigint; home: PassHome; line: Line; node: PassNode; prove: Prove; store: LocalPassStore; open?: typeof openLine; now?: () => number }) {
  const clock = a.now ?? Date.now;
  const mine = commitmentOf(a.secret);
  const kept = (): LocalPassState => a.store.read() ?? { used: [], shown: [] };

  async function passes() {
    const list = await a.node.list();
    if (!list.includes(mine)) throw new PassStop("This pass isn't among the passes that were bought. Buy it first at autonomo.fun/private. Right after buying it, wait a minute and try again.");
    return list;
  }

  async function status() {
    const list = await passes();
    return { left: creditsLeft({ secret: a.secret, ...kept() }), of: PASS_CREDITS, among: list.length };
  }

  /** One question on a line of its own. `said` is the answer when the site wants another number of credits. */
  async function once(question: PrivateQuestion, cost: number, list: bigint[], step: (s: "proof" | "asking") => void) {
    // The chain's time rather than this computer's, which relays would turn away if it were a minute off.
    const ahead = (await a.node.unix()) * 1000 - clock();
    const line: OpenLine = await (a.open ?? openLine)(a.line, { now: () => clock() + ahead });
    try {
      return await askPrivately({
        home: a.home,
        pass: { secret: a.secret, ...kept() },
        list,
        question,
        cost,
        prove: a.prove,
        send: line.send,
        save: ({ used, shown }) => a.store.write({ used, shown }),
        step: (s) => step(s.doing === "asking" ? "asking" : "proof"),
      });
    } finally {
      line.close();
    }
  }

  async function ask(question: PrivateQuestion, step: (s: "list" | "proof" | "asking") => void = () => {}) {
    const wrong = questionError(question);
    if (wrong) throw new PassStop(wrong);
    return a.store.alone(async () => {
      step("list");
      const list = await passes();
      let cost = PASS_APIS.find((x) => x.api === question.api)?.credits ?? 1;
      for (let again = false; ; again = true) {
        const left = creditsLeft({ secret: a.secret, ...kept() });
        if (left < cost) throw new PassStop(`This question costs ${cost} ${cost === 1 ? "credit" : "credits"} and the pass has ${left} left. Another pass is at autonomo.fun/private.`);
        const got = await once(question, cost, list, step);
        const said = got.body as { error?: unknown; credits?: unknown } | null;
        const wants = got.status === 402 && got.kept && said?.error === "credits_needed" ? said.credits : null;
        if (!again && typeof wants === "number" && Number.isInteger(wants) && wants >= 1 && wants <= MAX_CALL_CREDITS && wants !== cost) {
          cost = wants;
          continue;
        }
        // The ticket is for the page's Share button, and says nothing to the reader of the answer.
        return { ...got, body: splitTicket(got.body).body };
      }
    });
  }

  return { status: () => a.store.alone(status), ask };
}

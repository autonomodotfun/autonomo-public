import { makeCall, pickCredits, type Prove } from "@/lib/private/pass-client";
import { PASS_CREDITS, type CreditProof, type PassHome, type PrivateCallBody, type PrivateQuestion } from "@/lib/private/pass-rules";

// One private call from the buyer's side, credits included: the page (src/app/private) and the command line
// (scripts/private-call.ts) both use it.
//
// What it is careful about: a credit's nullifier is the same every time, so a credit sent with two questions ties them
// together. Credits are written down as used before they leave the device. The ones a failed call gives back are kept
// apart (`shown`) and used last, when no untouched one is left.

export type PassState = {
  secret: bigint;
  /** Credits spent, or sent without an answer. */
  used: number[];
  /** Credits still good that already went out once, with a call that failed. */
  shown: number[];
};

export const creditsLeft = (p: PassState) => PASS_CREDITS - p.used.length;

export type AskResult = { status: number; body: unknown; credits: number; kept: boolean };

/** The pass was used on another device, which this one can't know: after this many rounds of taken credits, give up. */
const MAX_ROUNDS = 12;

const join = (a: number[], b: number[]) => [...new Set([...a, ...b])].sort((x, y) => x - y);
const without = (a: number[], b: number[]) => a.filter((n) => !b.includes(n));

export async function askPrivately(a: {
  home: PassHome;
  pass: PassState;
  /** The whole list of passes, from the chain. */
  list: bigint[];
  question: PrivateQuestion;
  /** The credits the call costs. */
  cost: number;
  prove: Prove;
  send: (body: PrivateCallBody) => Promise<Response>;
  /** Writes the pass down. Called before anything is sent, and again when credits come back. */
  save: (pass: PassState) => void;
  step?: (s: { doing: "proving"; done: number; of: number } | { doing: "asking" }) => void;
}): Promise<AskResult> {
  let pass = a.pass;
  const keep = (p: PassState) => a.save((pass = p));

  /** The proofs that are still good, all for this question. */
  let good: CreditProof[] = [];
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const mine = good.map((p) => p.credit);
    const credits = pickCredits([...pass.used, ...mine], a.cost - mine.length, { last: pass.shown });
    if (!credits) {
      if (mine.length) keep({ ...pass, shown: join(pass.shown, mine) });
      throw new Error(`This call costs ${a.cost} ${a.cost === 1 ? "credit" : "credits"} and the pass has ${creditsLeft(pass)} left.`);
    }
    a.step?.({ doing: "proving", done: mine.length, of: a.cost });
    const made = await makeCall({
      home: a.home,
      secret: pass.secret,
      list: a.list,
      question: a.question,
      credits,
      prove: a.prove,
      progress: (n) => a.step?.({ doing: "proving", done: mine.length + n, of: a.cost }),
    });
    const body: PrivateCallBody = { ...made, proofs: [...good, ...made.proofs] };

    const before = pass;
    const out = body.proofs.map((p) => p.credit);
    keep({ ...pass, used: join(pass.used, out), shown: without(pass.shown, out) });
    a.step?.({ doing: "asking" });
    // If this throws, nobody knows whether the credits were spent: they stay written down as used.
    const res = await a.send(body);
    const said = (await res.json().catch(() => null)) as { used?: unknown } | null;
    // Our route always says what became of the credits. A refusal without a word on them came from something in front of it,
    // like the host's firewall, or from a site where private calls are off: the call never got there.
    const fate = res.headers.get("x-autonomo-credits");
    const turnedAway = fate === null && res.status >= 400 && res.status < 500;
    if (fate !== "kept" && !turnedAway) return { status: res.status, body: said, credits: a.cost, kept: false };

    const taken: unknown[] = res.status === 409 && Array.isArray(said?.used) ? said.used : [];
    const gone = out.filter((c) => taken.includes(c));
    if (!gone.length) {
      keep({ ...before, shown: join(before.shown, out) });
      return { status: res.status, body: said, credits: a.cost, kept: true };
    }
    // Used on another device: replace those, and keep the proofs of the others, which are for this same question.
    keep({ ...before, used: join(before.used, gone), shown: without(before.shown, gone) });
    good = body.proofs.filter((p) => !gone.includes(p.credit));
  }
  keep({ ...pass, shown: join(pass.shown, good.map((p) => p.credit)) });
  throw new Error("Most of this pass's credits were used somewhere else. Try again, or get another pass.");
}

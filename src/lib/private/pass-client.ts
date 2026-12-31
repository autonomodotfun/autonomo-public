import { babyjubjub } from "@noble/curves/misc";
import { poseidon2 } from "poseidon-lite/poseidon2";
import {
  creditScope,
  FIELD,
  MAX_CALL_CREDITS,
  PASS_CREDITS,
  questionMessage,
  type CreditProof,
  type PassHome,
  type PrivateCallBody,
  type PrivateQuestion,
} from "@/lib/private/pass-rules";
import { passPlace } from "@/lib/private/pass-tree";

// The buyer's side of private calls: makes a pass's secret, its commitment, and the proofs that spend its credits. All of
// it runs on the buyer's device. The secret never leaves it, and no request this file makes carries the pass's place in
// the list or its commitment.

/** The order of Baby Jubjub's prime subgroup. A secret is a number from 1 to one below it. */
const ORDER = 2736030358979909402780800718157159386076813972158567259200215660948447373041n;
/** Base8, the point circom's circuits multiply. */
const BASE8 = babyjubjub.Point.fromAffine({
  x: 5299619240641551281634865583518297030282874472190772894086521144482721001553n,
  y: 16950150798460657717958625567821834550301663161624707787222815936182638968203n,
});

/** A new secret, from 48 random bytes so that every value is as likely as any other. */
export function newSecret(random: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n))) {
  const n = random(48).reduce((v, b) => (v << 8n) | BigInt(b), 0n) % ORDER;
  if (n === 0n) throw new Error("no randomness");
  return n;
}

const PREFIX = "autonomo-pass-1:";

/** A secret as text to save: "autonomo-pass-1:" and 64 hex characters. */
export const secretText = (secret: bigint) => PREFIX + secret.toString(16).padStart(64, "0");

/** Reads a saved secret, or null when it isn't one. */
export function readSecret(text: string): bigint | null {
  const m = /^autonomo-pass-1:([0-9a-f]{64})$/.exec(text.trim());
  if (!m) return null;
  const n = BigInt(`0x${m[1]}`);
  return n > 0n && n < ORDER ? n : null;
}

/** What goes on the public list when the pass is bought: the hash of the secret's public key, as Semaphore makes it. */
export function commitmentOf(secret: bigint) {
  const { x, y } = BASE8.multiply(secret).toAffine();
  return poseidon2([x, y]);
}

/** Runs the circuit: snarkjs in the browser's worker, or in Node. */
export type Prove = (input: Record<string, unknown>) => Promise<{ points: string[]; values: string[] }>;

/**
 * Picks `n` credits not used yet, at random. In order (0, 1, 2…) a credit's number would say how much of its pass was
 * used, and calls could be told apart by it. The ones in `last` are only picked when no other is left.
 */
export function pickCredits(used: Iterable<number>, n: number, { last = [], below = randomBelow }: { last?: Iterable<number>; below?: (max: number) => number } = {}) {
  if (!Number.isInteger(n) || n < 1 || n > MAX_CALL_CREDITS) throw new Error("bad number of credits");
  const gone = new Set(used);
  const later = new Set(last);
  const free = Array.from({ length: PASS_CREDITS }, (_, i) => i).filter((i) => !gone.has(i));
  if (free.length < n) return null;
  const [first, second] = [free.filter((i) => !later.has(i)), free.filter((i) => later.has(i))];
  return Array.from({ length: n }, () => {
    const from = first.length ? first : second;
    return from.splice(below(from.length), 1)[0];
  });
}

function randomBelow(max: number) {
  // Rejects the few values that would make small numbers more likely.
  const limit = Math.floor(2 ** 32 / max) * max;
  for (;;) {
    const [v] = crypto.getRandomValues(new Uint32Array(1));
    if (v < limit) return v % max;
  }
}

/**
 * The body of a private call: one proof per credit. `list` is the whole list of passes, read from the chain: always all of
 * it, since asking for one place in it would tell whose pass this is.
 */
export async function makeCall(a: {
  home: PassHome;
  secret: bigint;
  list: bigint[];
  question: PrivateQuestion;
  credits: number[];
  prove: Prove;
  progress?: (done: number) => void;
}): Promise<PrivateCallBody> {
  const place = passPlace(a.list, a.list.indexOf(commitmentOf(a.secret)));
  const message = questionMessage(a.home, a.question);
  const proofs: CreditProof[] = [];
  for (const credit of a.credits) {
    const scope = creditScope(a.home, credit);
    const { points, values } = await a.prove({
      secret: a.secret.toString(),
      merkleProofLength: place.length,
      merkleProofIndex: place.index,
      merkleProofSiblings: place.siblings.map(String),
      scope: scope.toString(),
      message: message.toString(),
    });
    // The proof must say what was asked of it, before a credit goes out with it.
    const expected = [place.root, poseidon2([scope, a.secret]), message, scope].map(String);
    if (values.length !== 4 || values.some((v, i) => v !== expected[i]) || BigInt(values[1]) >= FIELD) throw new Error("the proof doesn't match");
    proofs.push({ credit, nullifier: values[1], points });
    a.progress?.(proofs.length);
  }
  return { v: 1, ...a.question, count: a.list.length, proofs };
}

/** A snarkjs proof's points in the order the server reads them (Semaphore's packing). */
export function packProof(p: { pi_a: string[]; pi_b: string[][]; pi_c: string[] }) {
  return [p.pi_a[0], p.pi_a[1], p.pi_b[0][1], p.pi_b[0][0], p.pi_b[1][1], p.pi_b[1][0], p.pi_c[0], p.pi_c[1]].map(String);
}

import { bn254 } from "@noble/curves/bn254";
import vkey from "@/lib/private/vkey-16.json";
import { creditScope, FIELD, questionMessage, type CreditProof, type PassHome, type PrivateQuestion } from "@/lib/private/pass-rules";

// Checks a credit's proof: Groth16 over BN254, for Semaphore V4's circuit at depth 16. The key (vkey-16.json) is the one
// published by the Semaphore project after its public ceremony (@zk-kit/semaphore-artifacts 4.13.0), unchanged.
//
// It is written on @noble/curves, already used by this repo, rather than on snarkjs: a few lines to read, no extra
// packages on the server. The tests compare it with snarkjs on real and damaged proofs.

type Fp2 = { c0: bigint; c1: bigint };
type G1 = InstanceType<typeof bn254.G1.ProjectivePoint>;
type G2 = InstanceType<typeof bn254.G2.ProjectivePoint>;

/** A point read from coordinates. It must be on the curve and in the right subgroup, or it throws. */
function g1(x: string, y: string): G1 {
  const p = bn254.G1.ProjectivePoint.fromAffine({ x: BigInt(x), y: BigInt(y) });
  p.assertValidity();
  return p;
}
function g2(x: Fp2, y: Fp2): G2 {
  const p = bn254.G2.ProjectivePoint.fromAffine({ x, y } as never);
  p.assertValidity();
  return p;
}
const fp2 = (v: string[]): Fp2 => ({ c0: BigInt(v[0]), c1: BigInt(v[1]) });

const VK = {
  alpha: g1(vkey.vk_alpha_1[0], vkey.vk_alpha_1[1]),
  beta: g2(fp2(vkey.vk_beta_2[0]), fp2(vkey.vk_beta_2[1])),
  gamma: g2(fp2(vkey.vk_gamma_2[0]), fp2(vkey.vk_gamma_2[1])),
  delta: g2(fp2(vkey.vk_delta_2[0]), fp2(vkey.vk_delta_2[1])),
  ic: vkey.IC.map((p) => g1(p[0], p[1])),
};
if (VK.ic.length !== 5) throw new Error("the proof key isn't Semaphore's");

/** Whether a proof holds for these public values: root, nullifier, message, scope, in the circuit's order. */
export function verifyGroth16(points: string[], values: bigint[]): boolean {
  if (points.length !== 8 || values.length !== 4) return false;
  // Values at or past the field would be taken as the smaller number they wrap to: refused, never wrapped.
  if (values.some((v) => v < 0n || v >= FIELD)) return false;
  try {
    // Packed as Semaphore does: the second coordinate of B's numbers comes first.
    const a = g1(points[0], points[1]);
    const b = g2({ c0: BigInt(points[3]), c1: BigInt(points[2]) }, { c0: BigInt(points[5]), c1: BigInt(points[4]) });
    const c = g1(points[6], points[7]);
    let sum = VK.ic[0];
    values.forEach((v, i) => {
      if (v !== 0n) sum = sum.add(VK.ic[i + 1].multiplyUnsafe(v));
    });
    const out = bn254.pairingBatch([
      { g1: a.negate(), g2: b },
      { g1: VK.alpha, g2: VK.beta },
      { g1: sum, g2: VK.gamma },
      { g1: c, g2: VK.delta },
    ]);
    return bn254.fields.Fp12.eql(out, bn254.fields.Fp12.ONE);
  } catch {
    // Off the curve, in the wrong subgroup, or the point at infinity.
    return false;
  }
}

/** Whether a credit's proof pays for this question, for a pass among those under `root`. */
export function verifyCredit(home: PassHome, root: bigint, question: PrivateQuestion, proof: CreditProof) {
  return verifyGroth16(proof.points, [root, BigInt(proof.nullifier), questionMessage(home, question), creditScope(home, proof.credit)]);
}

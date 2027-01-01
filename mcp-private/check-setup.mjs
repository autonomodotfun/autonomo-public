import { randomBytes } from "node:crypto";
import { pippenger } from "@noble/curves/abstract/curve.js";
import { bn254 } from "@noble/curves/bn254.js";
import { SetupError, TAU_G2 } from "./setup.mjs";

/** Throws unless the file is the powers of the secret in TAU_G2, all of them, in order. */
export async function checkSetup(file, tauG2 = TAU_G2) {
  const { Point } = bn254.G1;
  const { Fp } = bn254.fields;
  const n = file.length / 32;
  const points = Array.from({ length: n }, (_, i) => {
    const v = BigInt(`0x${file.subarray(i * 32, (i + 1) * 32).toString("hex")}`);
    const odd = v >> 255n === 1n;
    const x = v & ((1n << 255n) - 1n);
    if (x >= Fp.ORDER) throw new SetupError(`point ${i} isn't a point`);
    let y = Fp.sqrt(Fp.create(x * x * x + 3n));
    if ((y & 1n) === 1n !== odd) y = Fp.neg(y);
    return Point.fromAffine({ x, y });
  });
  if (!points[0].equals(Point.BASE)) throw new SetupError("the file doesn't start with the generator");
  // Each point times the secret must be the next one. All at once, with a random weight each: one wrong point can't hide.
  const weights = Array.from({ length: n - 1 }, () => BigInt(`0x${randomBytes(16).toString("hex")}`) + 1n);
  const [here, next] = [pippenger(Point, points.slice(0, -1), weights), pippenger(Point, points.slice(1), weights)];
  const c = [0, 1, 2, 3].map((i) => BigInt(`0x${tauG2.slice(i * 64, (i + 1) * 64)}`));
  const tau = bn254.G2.Point.fromAffine({ x: { c0: c[0], c1: c[1] }, y: { c0: c[2], c1: c[3] } });
  tau.assertValidity();
  const one = bn254.pairingBatch([{ g1: next, g2: bn254.G2.Point.BASE }, { g1: here.negate(), g2: tau }]);
  if (!bn254.fields.Fp12.eql(one, bn254.fields.Fp12.ONE)) throw new SetupError("the file isn't the public setup");
}

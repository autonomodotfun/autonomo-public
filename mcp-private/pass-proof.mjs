// Makes a pass's proofs: Semaphore V4's circuit for a tree of depth 16, run by snarkjs. The two files are the ones the
// page at autonomo.fun/private uses, from @zk-kit/semaphore-artifacts 4.13.0, and come with this program, so a proof asks
// nobody for anything. They are checked each time the program starts: a changed file could write the secret into a proof.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

export const FILES = {
  "semaphore-16.wasm": "06df31461d17db86897fc234f0e6e5f5e2f6add1b8c821b5c6ae75030b3e0d7c",
  "semaphore-16.zkey": "948763c7315a337b7722c0344a28af4be66fbbc618474d6dbe9036e799d1a3b5",
};

/** One of the two files, once its fingerprint is the right one. */
export function passFile(name, folder = new URL("./pass/", import.meta.url)) {
  const file = readFileSync(new URL(name, folder));
  if (createHash("sha256").update(file).digest("hex") !== FILES[name]) {
    const e = new Error(`${name} isn't the file this program was made with. Nothing was asked. Install the program again.`);
    e.name = "SetupError";
    throw e;
  }
  return new Uint8Array(file);
}

/** `pack`: turns snarkjs's proof into the numbers a call carries (src/lib/private/pass-client.ts). */
export async function passProofs(pack, folder) {
  const [wasm, zkey] = [passFile("semaphore-16.wasm", folder), passFile("semaphore-16.zkey", folder)];
  const { groth16 } = await import("snarkjs");
  return async (input) => {
    const { proof, publicSignals } = await groth16.fullProve(input, wasm, zkey, undefined, undefined, { singleThread: true });
    return { points: pack(proof), values: publicSignals };
  };
}

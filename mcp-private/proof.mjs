// Makes and checks a holder's proof. The circuit is circuit/src/main.nr, written in Noir; the proof system is Aztec's
// Barretenberg (UltraHonk). Used on the holder's computer to make proofs, and by Autonomo's desk to check them.
//
// Such proofs are built on a public file (setup.mjs). The tool would fetch it by itself, over plain HTTP and without
// checking it, and a false one could make a proof give away the key. So it is fetched here, and must have the fingerprint
// in setup.json.
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { BackendType, Barretenberg } from "@aztec/bb.js";
import { Noir } from "@noir-lang/noir_js";
import { setupFolder } from "./setup.mjs";

const circuit = JSON.parse(readFileSync(new URL("./circuit.json", import.meta.url), "utf8"));
const bytecode = new Uint8Array(gunzipSync(Buffer.from(circuit.bytecode, "base64")));
const WORD = 32;
/** With the hiding on: without it a proof could give away what it was made from. */
const settings = { ipaAccumulation: false, oracleHashType: "keccak", disableZk: false, optimizedSolidityVerifier: false };
const NO_KEY = new Uint8Array(0);

const toWord = (v) => new Uint8Array(Buffer.from(BigInt(v).toString(16).padStart(WORD * 2, "0"), "hex"));
const fromWord = (b) => BigInt(`0x${Buffer.from(b).toString("hex")}`);
const LIMB = (1n << 120n) - 1n;

/** `folder` is where the public file is kept. */
export async function holderProofs(folder) {
  // The tool is a program of its own, and this variable is the only way to tell it where the file is: it ignores the
  // library's `crsPath`, and would use, or fetch, one that nobody checked.
  process.env.CRS_PATH = await setupFolder(folder);
  // Not its other form, in WebAssembly, which fetches more files by itself.
  const options = { backend: BackendType.NativeUnixSocket };
  let starting = null;
  let verificationKey = null;
  const start = () => (starting ??= Barretenberg.new(options));
  /** An answer from the tool, such as "this point is not on the curve", rather than the tool breaking. */
  const answered = (e) => e?.name === "BBApiException" || e?.constructor?.name === "BBApiException";
  /** Runs one thing on the tool. When the tool itself breaks, the next call starts a new one. */
  async function using(work) {
    const mine = start();
    try {
      return await work(await mine);
    } catch (e) {
      if (answered(e)) throw e;
      if (starting === mine) starting = null;
      mine.then((api) => api.destroy()).catch(() => {});
      throw e;
    }
  }
  await start();
  return {
    /**
     * @param a key: the wallet's private key as a number. place: its place in the tree (holder-list.ts). numbers: which of
     * the week's calls to spend. root, week, question: as in holder-rules.ts.
     * @returns the proof, and what it shows, in the circuit's order.
     */
    async prove(a) {
      const { witness } = await new Noir(circuit).execute({
        key: [a.key & LIMB, (a.key >> 120n) & LIMB, a.key >> 240n].map(String),
        calls: a.place.calls,
        numbers: Array.from({ length: 5 }, (_, i) => a.numbers[i] ?? 0),
        path: a.place.path.map(String),
        right: a.place.right,
        root: String(a.place.root),
        week: String(a.week),
        question: String(a.question),
        count: a.numbers.length,
      });
      const { proof, publicInputs } = await using((api) =>
        api.circuitProve({ witness: new Uint8Array(gunzipSync(witness)), circuit: { name: "circuit", bytecode, verificationKey: NO_KEY }, settings }),
      );
      return { proof: Buffer.concat(proof).toString("base64"), values: publicInputs.map(fromWord) };
    },
    /** Whether a proof holds for these values. Throws when the tool broke, which says nothing about the proof. */
    async verify(proof, values) {
      const bytes = new Uint8Array(Buffer.from(proof, "base64"));
      if (!bytes.length || bytes.length % WORD) return false;
      const words = Array.from({ length: bytes.length / WORD }, (_, i) => bytes.slice(i * WORD, (i + 1) * WORD));
      return using(async (api) => {
        verificationKey ??= (await api.circuitComputeVk({ circuit: { name: "circuit", bytecode }, settings })).bytes;
        const read = await api.circuitVerify({ verificationKey, publicInputs: values.map(toWord), proof: words, settings }).catch((e) => {
          // Not a proof at all: numbers too large, or points off the curve.
          if (answered(e)) return null;
          throw e;
        });
        return read?.verified === true;
      });
    },
    close: async () => (await starting)?.destroy(),
  };
}

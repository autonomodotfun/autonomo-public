// Makes a private call's proofs on the visitor's device, off the page's own thread (src/app/private/private-pass.tsx).
// The circuit files are Semaphore V4's for a tree of depth 16, from @zk-kit/semaphore-artifacts 4.13.0, and snarkjs is
// its browser build, 0.8.1. All three are served from this site, so making a proof asks nobody else for anything.
/* global importScripts, snarkjs */
importScripts("/private/snarkjs-0.8.1.min.js");

// Without cookies, except on a preview, whose files are behind the host's login.
const credentials = self.location.search === "?preview" ? "same-origin" : "omit";
const file = async (name) => {
  const res = await fetch(`/private/${name}`, { credentials });
  if (!res.ok) throw new Error("The proof files couldn't be loaded.");
  return new Uint8Array(await res.arrayBuffer());
};
let files;

self.onmessage = async ({ data: { id, input } }) => {
  try {
    files ??= Promise.all([file("semaphore-16.wasm"), file("semaphore-16.zkey")]);
    const [wasm, zkey] = await files.catch((e) => {
      files = undefined;
      throw e;
    });
    const { proof, publicSignals } = await snarkjs.groth16.fullProve(input, wasm, zkey, undefined, undefined, { singleThread: true });
    self.postMessage({ id, proof, values: publicSignals });
  } catch (e) {
    self.postMessage({ id, error: e instanceof Error ? e.message : "The proof couldn't be made." });
  }
};

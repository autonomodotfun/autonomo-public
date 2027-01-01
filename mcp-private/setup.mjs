// The public file the proofs are built on: powers of a secret number nobody knows, from the ceremony Aztec ran in public in
// 2019 and 2020 ("Ignition"). One honest participant among its 176 is enough. Everyone uses the same file.
//
// It is fetched once, over HTTPS, and must have the fingerprint in setup.json. check-setup.mjs, in the
// repository, is how that fingerprint was made: it works out that every point in the file follows from the one below, which
// the proof tool carries too.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const HOSTS = ["https://crs.aztec-cdn.foundation", "https://crs.aztec-labs.com"];
/** As many points as the circuit has room for, 32 bytes each. */
export const POINTS = 131_072;
const BYTES = POINTS * 32;
/** The ceremony's secret times the second group's generator: the one thing a proof is checked against. */
export const TAU_G2 =
  "0118c4d5b837bcc2bc89b5b398b5974e9f5944073b32078b7e231fec938883b0" +
  "260e01b251f6f1c7e7ff4e580791dee8ea51d87a358e038b4efe30fac09383c1" +
  "22febda3c0c0632a56475b4214e5615e11e6dd3f96e6cea2854a87d4dacc5e55" +
  "04fc6369f7110fe3d25156c1bb9a72859cf2a04641f99ba4ee413c80da6a5fe4";

export class SetupError extends Error {
  name = "SetupError";
}
export const fingerprint = (file) => createHash("sha256").update(file).digest("hex");

export async function fetchSetup() {
  for (const host of HOSTS) {
    try {
      const res = await fetch(`${host}/g1_compressed.dat`, { headers: { Range: `bytes=0-${BYTES - 1}` }, signal: AbortSignal.timeout(120_000) });
      // Without the range it would be the whole file, gigabytes of it.
      if (res.status !== 206) throw new Error(`HTTP ${res.status}`);
      const file = Buffer.from(await res.arrayBuffer());
      if (file.length === BYTES) return file;
    } catch {
      // The next one.
    }
  }
  throw new SetupError("The public file proofs are built on (4 MB, from crs.aztec-cdn.foundation) can't be downloaded. Nothing was asked.");
}

/** The folder with the public file, fetched the first time. */
export async function setupFolder(folder = join(homedir(), ".autonomo-private", "setup"), setup = JSON.parse(readFileSync(new URL("./setup.json", import.meta.url), "utf8"))) {
  const { points, sha256 } = setup;
  if (points !== POINTS || !/^[0-9a-f]{64}$/.test(sha256)) throw new SetupError("setup.json isn't filled in: run `npm run setup` in mcp-private.");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const at = join(folder, "bn254_g1_compressed.dat");
  if (!existsSync(at) || fingerprint(readFileSync(at)) !== sha256) {
    const file = await fetchSetup();
    if (fingerprint(file) !== sha256) throw new SetupError("The public file proofs are built on isn't the right one: something on the way may have changed it. It was not used, and nothing was asked.");
    writeFileSync(`${at}.new`, file);
    renameSync(`${at}.new`, at);
    // What the tool made of an earlier one.
    rmSync(join(folder, "bn254_g1.dat"), { force: true });
  }
  writeFileSync(join(folder, "bn254_g2.dat"), Buffer.from(TAU_G2, "hex"));
  return folder;
}

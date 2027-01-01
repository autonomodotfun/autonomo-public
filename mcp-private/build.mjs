// Puts the program together from the site's own code (src/lib/private) and mcp-private/src/main.mjs. The result isn't
// minified, so it can be read.
//
//   npm run build     index.mjs
//   npm run circuit   circuit.json, from circuit/, with Noir 1.0.0's `nargo` on the path
//   npm run setup     setup.json, the public file's fingerprint: fetches it and checks it by calculation, for a minute or two
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const mode = process.argv[2] ?? "build";

if (mode === "circuit") {
  execFileSync("nargo", ["compile"], { cwd: here("./circuit"), stdio: "inherit" });
  // Only what is needed to run it: the rest is for debugging, and most of the file.
  const { noir_version, abi, bytecode } = JSON.parse(readFileSync(here("./circuit/target/autonomo_holder.json"), "utf8"));
  writeFileSync(here("./circuit.json"), `${JSON.stringify({ noir_version, abi, bytecode })}\n`);
} else if (mode === "setup") {
  const { fetchSetup, fingerprint, POINTS } = await import("./setup.mjs");
  const { checkSetup } = await import("./check-setup.mjs");
  const file = await fetchSetup();
  console.log("fetched; checking all of it");
  await checkSetup(file);
  writeFileSync(here("./setup.json"), `${JSON.stringify({ points: POINTS, sha256: fingerprint(file) })}\n`);
  console.log(`it is the public setup. Written to setup.json: ${fingerprint(file)}`);
} else {
  const line = JSON.parse(readFileSync(here("./line.json"), "utf8"));
  if (mode === "publish" && (!/^[0-9a-f]{64}$/.test(line.key) || !line.relays.length)) {
    console.error("Fill in line.json first: the desk's public key and the relays. Without them the program can't reach Autonomo.");
    process.exit(1);
  }
  if (mode === "publish" && !/^0x[0-9a-fA-F]{40}$/.test(line.pass ?? "")) {
    console.error("Fill in `pass` in line.json first: the pass contract's address.");
    process.exit(1);
  }
  if (mode === "publish" && !/^[0-9a-f]{64}$/.test(JSON.parse(readFileSync(here("./setup.json"), "utf8")).sha256)) {
    console.error("Run `npm run setup` first: without the public file's fingerprint the program makes no proofs.");
    process.exit(1);
  }
  // The circuit files of a pass's proofs: the ones the site serves, and no others.
  const { FILES, passFile } = await import("./pass-proof.mjs");
  mkdirSync(here("./pass"), { recursive: true });
  for (const name of Object.keys(FILES)) {
    passFile(name, new URL("../public/private/", import.meta.url));
    copyFileSync(here(`../public/private/${name}`), here(`./pass/${name}`));
  }
  const { build } = await import("esbuild");
  await build({
    entryPoints: [here("./src/main.mjs")],
    outfile: here("./index.mjs"),
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node22",
    packages: "external",
    external: ["./proof.mjs", "./pass-proof.mjs"],
    alias: { "@": here("../src") },
    banner: { js: "#!/usr/bin/env node" },
  });
}

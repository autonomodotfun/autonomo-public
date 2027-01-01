// A private call from the command line, for agents and for trying it out (src/lib/private).
//
//   PRIVATE_PASS_ADDRESS=0x… npx tsx scripts/private-call.ts pass.txt token-risk /risk/0x… 1
//
// pass.txt holds the pass as the page saves it. The credits used are kept next to it, in pass.txt.used.json: use one copy
// of the two files at a time. The last argument is what the call costs in credits; a wrong number is refused, not spent.
//
// With PRIVATE_LINE_KEY and PRIVATE_LINE_RELAYS set (the site's page shows both), the call goes through the relays and
// nothing here ever connects to the site. Without them the site sees your IP address, like in any request: run it behind a
// VPN or Tor if the wallet that bought the pass was used from this connection.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import vm from "node:vm";
import { createPublicClient, http, parseAbi, type Hex } from "viem";
import { TOKEN } from "@/lib/constants";
import { askPrivately, creditsLeft, type PassState } from "@/lib/private/pass-ask";
import { openLine } from "@/lib/private/line-client";
import { readLine } from "@/lib/private/line-rules";
import { packProof, readSecret } from "@/lib/private/pass-client";
import { splitTicket } from "@/lib/private/pass-ticket";

const [file, api, where, cost = "1"] = process.argv.slice(2);
const contract = process.env.PRIVATE_PASS_ADDRESS as Hex | undefined;
const site = process.env.AUTONOMO_URL ?? "https://autonomo.fun";
if (!file || !api || !where?.startsWith("/") || !contract) {
  console.error("Usage: PRIVATE_PASS_ADDRESS=0x… npx tsx scripts/private-call.ts <pass file> <api> </path?query> [credits]");
  process.exit(1);
}
const secret = readSecret(readFileSync(file, "utf8"));
if (!secret) throw new Error("That file holds no pass.");
const usedFile = `${file}.used.json`;
const kept = existsSync(usedFile) ? (JSON.parse(readFileSync(usedFile, "utf8")) as Omit<PassState, "secret">) : { used: [], shown: [] };

(globalThis as { self?: unknown }).self ??= globalThis;
const from = (name: string) => readFileSync(new URL(`../public/private/${name}`, import.meta.url));
vm.runInThisContext(from("snarkjs-0.8.1.min.js").toString("utf8"));
type Groth16 = { fullProve: (...a: unknown[]) => Promise<{ proof: never; publicSignals: string[] }> };
const { groth16 } = (globalThis as unknown as { snarkjs: { groth16: Groth16 } }).snarkjs;
const [wasm, zkey] = [new Uint8Array(from("semaphore-16.wasm")), new Uint8Array(from("semaphore-16.zkey"))];

const client = createPublicClient({ transport: http(process.env.ROBINHOOD_RPC_URL || TOKEN.rpcUrl) });
const at = { address: contract, abi: parseAbi(["function count() view returns (uint256)", "function commitments(uint256 from, uint256 max) view returns (uint256[])"]) } as const;
const total = Number(await client.readContract({ ...at, functionName: "count" }));
const list: bigint[] = [];
while (list.length < total) {
  const page = await client.readContract({ ...at, functionName: "commitments", args: [BigInt(list.length), BigInt(Math.min(1_000, total - list.length))] });
  if (!page.length) throw new Error("The list of passes can't be read.");
  list.push(...page);
}

const route = readLine(process.env.PRIVATE_LINE_KEY, process.env.PRIVATE_LINE_RELAYS);
// The chain's time rather than this computer's, which relays would turn away if it were a minute off.
const ahead = route ? Number((await client.getBlock()).timestamp) * 1000 - Date.now() : 0;
const line = route && (await openLine(route, { now: () => Date.now() + ahead }));

console.error(line ? "Through the relays: the site won't see your IP address." : "Straight to the site, which sees your IP address.");

const cut = where.indexOf("?");
let state: PassState = { ...kept, secret };
const got = await askPrivately({
  home: { chainId: TOKEN.chainId, contract },
  pass: state,
  list,
  question: { api, path: cut < 0 ? where : where.slice(0, cut), query: cut < 0 ? "" : where.slice(cut + 1) },
  cost: Number(cost),
  prove: async (input) => {
    const r = await groth16.fullProve(input, wasm, zkey, undefined, undefined, { singleThread: true });
    return { points: packProof(r.proof), values: r.publicSignals };
  },
  send: (body) => line ? line.send(body) : fetch(`${site}/api/private/call`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  save: (p) => {
    state = p;
    writeFileSync(usedFile, JSON.stringify({ used: p.used, shown: p.shown }));
  },
});
line?.close();
console.log(JSON.stringify(splitTicket(got.body).body, null, 2));
console.error(`${got.status} · ${got.kept ? "credits kept" : `${got.credits} spent`} · ${creditsLeft(state)} left · ${list.length} passes sold · ${line ? "through the relays" : "straight to the site"}`);
process.exit(got.status < 400 ? 0 : 1);

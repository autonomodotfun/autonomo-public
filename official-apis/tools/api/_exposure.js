// Key Exposure's reads and its verdict (api/exposure.js). A wallet's address is a hash of its public key: the key itself
// only becomes public once the wallet signs something that lands on a chain. Three traces show that it has:
//
//   transactions      its nonce isn't zero: it sent a transaction, or signed an EIP-7702 delegation, on that chain. The
//                     nonce doesn't say which, so a delegated wallet's count is said to be either
//   delegation        its code points at a contract (EIP-7702), which takes its signature
//   signed payments   USDG or USDC used an authorization it signed (EIP-3009, how x402 pays), or a permit (EIP-2612).
//                     Someone else sent the transaction, so the nonce stays zero, but the signature is in it
//
// The last one matters most here: an agent that only ever paid by x402 looks unused by its nonce, and isn't.
//
// Every chain is read through Blockscout with the one key the other checks use. BNB Chain, Avalanche and others aren't
// on it, which the answer says.

import { decodeAbiParameters, pad } from "viem";
import { blockscout } from "./_lib.js";

/** The chains read, the ones Autonomo runs on first. `token`: a stablecoin whose permits and
 * signed payments are looked up. `noPayments`: the explorer needs 16 s and more to search them there (Dec 22, 2026). */
export const EXPOSURE_CHAINS = [
  { key: "robinhood", id: 4663, name: "Robinhood Chain", token: { symbol: "USDG", address: "0x5fc5360d0400a0fd4f2af552add042d716f1d168" } },
  { key: "base", id: 8453, name: "Base", token: { symbol: "USDC", address: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913" } },
  { key: "ethereum", id: 1, name: "Ethereum", token: { symbol: "USDC", address: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48" } },
  { key: "arbitrum", id: 42161, name: "Arbitrum One", token: { symbol: "USDC", address: "0xaf88d065e77c8cc2239327c5edb3a432268e5831" } },
  { key: "optimism", id: 10, name: "OP Mainnet", token: { symbol: "USDC", address: "0x0b2c639c533813f4aa9d7837caf62653d097ff85", noPayments: true } },
  { key: "polygon", id: 137, name: "Polygon", token: { symbol: "USDC", address: "0x3c499c542cef5e3811e1192ce70d8cc03d5c3359" } },
  { key: "gnosis", id: 100, name: "Gnosis", token: null },
  { key: "unichain", id: 130, name: "Unichain", token: null },
];
export const AUTHORIZATION_USED = "0x98de503528ee59b575ef0c0a2576a82497bfc029a5685b209e9ec333479b10a5"; // topics: authorizer, nonce
export const MAX_OWNERS = 10;
const NONCES = "0x7ecebe00"; // nonces(address), EIP-2612
const GET_OWNERS = "0xa0e67e2b";
const GET_THRESHOLD = "0xe75235b8";
const SAFE_NONCE = "0xaffed0e0"; // nonce(): how many transactions the Safe has executed
const LAST_MS = 5_000; // past the budget, how long the owner being checked may still take

const HEX = /^0x[0-9a-f]*$/i;
const rpcCall = (id, method, params) => ({ jsonrpc: "2.0", id, method, params });

const onExplorer = (chain) => ({ blockscout: `https://api.blockscout.com/${chain.id}` });

/** The network, so the tests can stand in for it. Both throw when nothing readable came back. */
export const network = {
  /** Up to 5 JSON-RPC calls in one request (Blockscout's limit). A call that was refused is null in its place. */
  async rpc(chain, calls) {
    const res = await blockscout("/json-rpc", {}, onExplorer(chain), { waitMs: 4_000, tries: 2, body: calls.map(([method, params], i) => rpcCall(i, method, params)) });
    if (!Array.isArray(res)) throw new Error("no batch");
    const byId = new Map(res.map((r) => [r?.id, r]));
    return calls.map((_, i) => (HEX.test(byId.get(i)?.result ?? "") ? byId.get(i).result : null));
  },
  /** One payment authorization of `address` on the chain's stablecoin: a transaction hash, or null. */
  async payment(chain, address) {
    const res = await blockscout(
      "/api",
      { module: "logs", action: "getLogs", address: chain.token.address, topic0: AUTHORIZATION_USED, topic1: pad(address, { size: 32 }), topic0_1_opr: "and", fromBlock: 0, toBlock: "latest", page: 1, offset: 1 },
      onExplorer(chain),
      { waitMs: 5_000, tries: 2 },
    );
    if (Array.isArray(res?.result) && res.result.length) return String(res.result[0].transactionHash);
    // "No logs found" is an answer; anything else without a list is a search that failed.
    if (/no (logs|records) found/i.test(String(res?.message ?? ""))) return null;
    throw new Error("no log list");
  },
};

const searched = (chain) => Boolean(chain.token) && !chain.token.noPayments;

/**
 * What one chain shows about a wallet. `complete`: everything looked for there was read; `unread`: not even its nonce.
 * Without `payments` the payment search is left out, and the chain isn't complete unless it has none to search.
 */
export async function chainTraces(chain, address, net, { payments = true } = {}) {
  const calls = [
    ["eth_getTransactionCount", [address, "latest"]],
    ["eth_getCode", [address, "latest"]],
  ];
  if (chain.token) calls.push(["eth_call", [{ to: chain.token.address, data: NONCES + pad(address, { size: 32 }).slice(2) }, "latest"]]);
  const [state, payment] = await Promise.all([
    net.rpc(chain, calls).catch(() => null),
    !searched(chain) ? { tx: null } : payments ? net.payment(chain, address).then((tx) => ({ tx }), () => null) : null,
  ]);
  const [nonce, code, permits] = state ?? [];
  const unread = !nonce || !code;
  const contract = Boolean(code) && code !== "0x" && !code.toLowerCase().startsWith("0xef0100");
  const at = { chain: chain.key };
  const evidence = [];
  // Nothing counts until the code says this is a wallet: a contract's own count starts at 1, and a smart wallet can pay
  // by x402 too (EIP-1271), so either would look like a key's trace.
  if (code && !contract) {
    if (nonce && BigInt(nonce) > 0n) evidence.push({ ...at, how: "sent_transactions", count: Number(BigInt(nonce)), ...(code?.toLowerCase().startsWith("0xef0100") && { orDelegations: true }) });
    if (code?.toLowerCase().startsWith("0xef0100")) evidence.push({ ...at, how: "signed_delegation", to: `0x${code.slice(8, 48).toLowerCase()}` });
    if (payment?.tx) evidence.push({ ...at, how: "signed_payment", token: chain.token.symbol, tx: payment.tx });
    if (permits && permits !== "0x" && BigInt(permits) > 0n) evidence.push({ ...at, how: "signed_permit", token: chain.token.symbol, count: Number(BigInt(permits)) });
  }
  // What a contract signed carries its owners' signatures, not one of its own.
  const signedByOwners = [];
  if (contract && payment?.tx) signedByOwners.push({ ...at, how: "signed_payment", token: chain.token.symbol, tx: payment.tx });
  if (contract && permits && permits !== "0x" && BigInt(permits) > 0n) signedByOwners.push({ ...at, how: "signed_permit", token: chain.token.symbol, count: Number(BigInt(permits)) });
  // A trace found counts even when another read failed; "nothing here" needs every read.
  return { chain, contract, evidence, signedByOwners, codeRead: Boolean(code), complete: !unread && payment !== null && (!chain.token || Boolean(permits)), unread, permitsRead: !chain.token || Boolean(permits) };
}

/** A plain wallet's verdict from its chains. "unknown" when nothing was found but not everything was read. */
export function walletVerdict(traces) {
  if (traces.some((t) => t.evidence.length)) return "visible";
  return traces.every((t) => t.complete) ? "no_trace_found" : "unknown";
}

const uint = (hex) => (hex && hex.length === 66 ? BigInt(hex) : null);
/** A Safe's owners, threshold and how many transactions it has executed (null when that can't be read), or null when the
 * contract doesn't answer like one. */
export async function ownersOf(chain, address, net) {
  const [owners, threshold, executed] = await net.rpc(chain, [
    ["eth_call", [{ to: address, data: GET_OWNERS }, "latest"]],
    ["eth_call", [{ to: address, data: GET_THRESHOLD }, "latest"]],
    ["eth_call", [{ to: address, data: SAFE_NONCE }, "latest"]],
  ]);
  const need = uint(threshold);
  if (!owners || owners === "0x" || need === null) return null;
  try {
    const [list] = decodeAbiParameters([{ type: "address[]" }], owners);
    if (!list.length || need < 1n || need > BigInt(list.length)) return null;
    return { owners: list.map((o) => o.toLowerCase()), threshold: Number(need), executed: uint(executed) === null ? null : Number(uint(executed)) };
  } catch {
    return null;
  }
}

/** One owner of a Safe, stopping at the first trace: the cheap reads on every chain, then the payment searches. */
async function ownerCheck(owner, net, chains) {
  const cheap = await Promise.all(chains.map((c) => chainTraces(c, owner, net, { payments: false })));
  if (cheap.some((t) => t.contract)) return { address: owner, verdict: "not_a_wallet", evidence: [] };
  if (cheap.some((t) => t.evidence.length)) return { address: owner, verdict: "visible", evidence: cheap.flatMap((t) => t.evidence).slice(0, 3) };
  // A chain whose code read failed can't say whether a payment there was a wallet's or a contract's: left out, so unknown.
  const walletOn = cheap.filter((t) => t.codeRead).map((t) => t.chain);
  const paid = await Promise.all(walletOn.filter(searched).map((c) => net.payment(c, owner).then((tx) => ({ c, tx }), () => null)));
  const evidence = paid.filter((p) => p?.tx).map(({ c, tx }) => ({ chain: c.key, how: "signed_payment", token: c.token.symbol, tx }));
  const all = paid.every(Boolean) && cheap.every((t) => !t.unread && t.permitsRead);
  return { address: owner, verdict: evidence.length ? "visible" : all ? "no_trace_found" : "unknown", evidence: evidence.slice(0, 3) };
}

/** The whole check for one address. Throws when neither of the two chains Autonomo runs on could be read. */
export async function exposureOf(address, { net = network, chains = EXPOSURE_CHAINS, now = Date.now, budgetMs = 17_000 } = {}) {
  const until = now() + budgetMs; // the gateway waits 25 s
  const traces = await Promise.all(chains.map((c) => chainTraces(c, address, net)));
  if (traces.slice(0, 2).every((t) => t.unread)) throw new Error("chains unreadable");
  const deployed = traces.filter((t) => t.contract);
  const at = deployed[0];
  // The same address can be another Safe elsewhere, with other owners: only the first chain's is checked, and that is said.
  const alsoOn = deployed.slice(1).map((t) => t.chain.key);
  const found = traces.flatMap((t) => t.evidence);

  if (at) {
    const safe = await ownersOf(at.chain, address, net).catch(() => undefined);
    if (!safe) return { kind: "contract", verdict: "not_a_wallet", chain: at.chain.key, alsoOn, evidence: [], owners: null, traces, ownersUnread: safe === undefined };
    const listed = safe.owners.slice(0, MAX_OWNERS);
    const owners = [];
    const seen = () => owners.filter((o) => o.verdict === "visible").length;
    // One owner at a time, each a round of requests to every chain. Once enough of them to move the money are visible,
    // the others change nothing; past the time budget, they are said to be unchecked.
    for (const owner of listed) {
      const skip = { address: owner, verdict: "not_checked", evidence: [] };
      if (seen() >= safe.threshold || now() > until) owners.push(skip);
      else {
        let timer;
        const late = new Promise((done) => (timer = setTimeout(done, until - now() + LAST_MS, skip)));
        owners.push(await Promise.race([ownerCheck(owner, net, chains), late]));
        clearTimeout(timer);
      }
    }
    const visible = seen();
    const certain = safe.owners.length === owners.length && owners.every((o) => ["visible", "no_trace_found"].includes(o.verdict));
    // Each transaction a Safe executes carries the signatures of the owners who approved it, sent by somebody else as often
    // as not. So does a payment or permit it signed (EIP-1271), which its own count leaves out. They aren't matched to
    // owners here, so once there is one, or the search for one failed, too few visible owners proves nothing.
    const nothingSigned = safe.executed === 0 && at.complete && !at.signedByOwners.length;
    const verdict = visible >= safe.threshold ? "visible" : certain && nothingSigned ? "below_threshold" : "unknown";
    return { kind: "multisig", verdict, chain: at.chain.key, alsoOn, threshold: safe.threshold, executed: safe.executed, ownerCount: safe.owners.length, visibleOwners: visible, evidence: at.signedByOwners, owners, traces };
  }
  const delegated = found.some((e) => e.how === "signed_delegation");
  return { kind: delegated ? "delegated_wallet" : "wallet", verdict: walletVerdict(traces), evidence: found, owners: null, traces };
}

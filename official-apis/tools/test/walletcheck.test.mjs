// Offline tests for Wallet Check (api/_sanctions.js, api/_approvals.js, api/wallet-check.js): no network. The chain is a
// fake that answers JSON-RPC like Robinhood Chain's RPC (including its "query spans … blocks" refusal), and the OFAC list
// is built in the shape of SDN.CSV and SDN_COMMENTS.CSV as OFAC documents them (dat_spec.txt). The addresses of USDG,
// WETH and Permit2 are the real ones; owners, spenders and listed entries are made up for the tests.
// Run from official-apis/tools: node --test test/

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { decodeFunctionData, decodeFunctionResult, encodeAbiParameters, encodeFunctionData, encodeFunctionResult, pad, parseAbi, toEventSelector, toHex } from "viem";
import handler, { exposureFrom, summaryOf } from "../api/wallet-check.js";
import { judgeApprovals, lastApprovals, liveApprovals, liveReadsFor, MAX_PAIRS, revokeFor, spendersByRisk } from "../api/_approvals.js";
import { addressesFromLists, listedAs, parseCsv, setSanctionsForTest } from "../api/_sanctions.js";
import { setStockTokensForTest } from "../api/_stocks.js";
import { USDG, WETH } from "../api/_lib.js";
import { PERMIT2 } from "../api/_preview.js";

const OWNER = "0x1111111111111111111111111111111111111111";
const DRAINER = "0x2222222222222222222222222222222222222222"; // a plain wallet
const ROUTER = "0x3333333333333333333333333333333333333333"; // a contract, no name
const LISTED = "0x4444444444444444444444444444444444444444"; // a contract on the made-up list
const OPERATOR = "0x5555555555555555555555555555555555555555"; // NFT operator, a contract
const NFT = "0x6666666666666666666666666666666666666666";
const OLD_SPENDER = "0x7777777777777777777777777777777777777777";
const NOW = 1_797_000_000; // Dec 2026
const LATEST = 25_000_000n;

// ---------------------------------------------------------------- OFAC's list

const filler = Array.from({ length: 1200 }, (_, i) => `${100 + i},"PERSON ${i}","individual","SDGT","-0-","-0-","-0-","-0-","-0-","-0-","-0-","-0-"`);
const SDN = [
  `36,"AEROCARIBBEAN AIRLINES",-0- ,"CUBA",-0- ,-0- ,-0- ,-0- ,-0- ,-0- ,-0- ,"Havana, Cuba."`,
  `9001,"EXAMPLE MIXER","-0- ","CYBER2] [DPRK3","-0-","-0-","-0-","-0-","-0-","-0-","-0-","Digital Currency Address - ETH ${LISTED}; Digital Currency Address - XBT bc1qexamplexxxxxxxxxxxxxxxxxxxxxxxxxxxxxx; Website example.org."`,
  `9002,"EXAMPLE EXCHANGE, LLC","-0- ","RUSSIA-EO14024","-0-","-0-","-0-","-0-","-0-","-0-","-0-","Digital Currency Address - USDT 0xAbCdEf0000000000000000000000000000000001; a.k.a. ""EXCHANGE"""`,
  ...filler,
].join("\r\n");
// Entry 9002's remarks spill over: these addresses are only in SDN_COMMENTS.CSV.
const COMMENTS = `9002,"Digital Currency Address - ETH 0xabcdef0000000000000000000000000000000002; Digital Currency Address - ARB 0xabcdef0000000000000000000000000000000002; Digital Currency Address - TRX TXexample"`;

test("CSV: quoted commas, doubled quotes and CRLF", () => {
  assert.deepEqual(parseCsv(`a,"b, c","d ""e"""\r\n1,2,3\n`), [["a", "b, c", 'd "e"'], ["1", "2", "3"]]);
});

test("the list: EVM addresses from the remarks and the spill-over file, lowercased, other chains left out", () => {
  const byAddress = addressesFromLists(SDN, COMMENTS);
  assert.equal(byAddress.size, 3);
  assert.deepEqual(byAddress.get(LISTED), [{ entry: 9001, name: "EXAMPLE MIXER", type: "entity", programs: ["CYBER2", "DPRK3"], currencies: ["ETH"] }]);
  assert.deepEqual(byAddress.get("0xabcdef0000000000000000000000000000000001")[0].currencies, ["USDT"]);
  // In the spill-over only, named twice for two currencies: one entry, both currencies.
  assert.deepEqual(byAddress.get("0xabcdef0000000000000000000000000000000002"), [{ entry: 9002, name: "EXAMPLE EXCHANGE, LLC", type: "entity", programs: ["RUSSIA-EO14024"], currencies: ["ARB", "ETH"] }]);
  assert.deepEqual(listedAs({ byAddress }, LISTED.toUpperCase().replace("0X", "0x")), byAddress.get(LISTED));
  assert.deepEqual(listedAs({ byAddress }, OWNER), []);
});

test("the list: remarks cut mid-word at 1,000 characters are joined as they are, so a cut label or address still counts", () => {
  // As OFAC writes them (Dec 2026): entry 29703 is cut inside "Address", 24003 between "alt. " and the label, 31212
  // just before the space between two words of the label.
  const cut = [
    `9101,"CUT IN THE LABEL","-0- ","CYBER4","-0-","-0-","-0-","-0-","-0-","-0-","-0-","alt. Digital Currency Addres"`,
    `9102,"CUT BEFORE THE ADDRESS","-0- ","CYBER4","-0-","-0-","-0-","-0-","-0-","-0-","-0-","Digital Currency Address - ETH "`,
    `9103,"CUT BEFORE A SPACE","-0- ","CYBER4","-0-","-0-","-0-","-0-","-0-","-0-","-0-","alt. Digital"`,
  ];
  const comments = [
    `9101,"s - ETH 0x8576acc5c05d6ce88f4e49bf65bdf0c62f91353c; Linked To: X."`,
    `9102,"0xabcdef0000000000000000000000000000000003; alt. Digital"`,
    `9103," Currency Address - USDC 0xabcdef0000000000000000000000000000000004"`,
  ];
  const byAddress = addressesFromLists([...cut, ...filler].join("\r\n"), comments.join("\r\n"));
  assert.equal(byAddress.get("0x8576acc5c05d6ce88f4e49bf65bdf0c62f91353c")?.[0].entry, 9101);
  assert.deepEqual(byAddress.get("0xabcdef0000000000000000000000000000000003")?.[0].currencies, ["ETH"]);
  assert.deepEqual(byAddress.get("0xabcdef0000000000000000000000000000000004")?.[0].currencies, ["USDC"]);
});

test("a download that isn't the list is refused, never read as 'nobody is listed'", () => {
  assert.throws(() => addressesFromLists("<html>maintenance</html>"), /too few/);
  assert.throws(() => addressesFromLists(filler.join("\n")), /no digital currency/);
});

// ---------------------------------------------------------------- approvals from events

const T = {
  APPROVAL: toEventSelector("Approval(address,address,uint256)"),
  ALL: toEventSelector("ApprovalForAll(address,address,bool)"),
  P2_APPROVAL: toEventSelector("Approval(address,address,address,uint160,uint48)"),
};
const u = (n) => encodeAbiParameters([{ type: "uint256" }], [n]);
let li = 0;
const log = (address, topics, data, block) => ({ address, topics, data, blockNumber: toHex(block), logIndex: toHex(li++), transactionHash: `0x${String(block).padStart(64, "0")}`, blockTimestamp: toHex(NOW - 1000 + Number(block % 1000n)) });
const MAX = 2n ** 256n - 1n;
const LOGS = [
  log(USDG, [T.APPROVAL, pad(OWNER), pad(PERMIT2)], u(MAX), 3_000_000n), // unlimited to Permit2
  log(WETH, [T.APPROVAL, pad(OWNER), pad(DRAINER)], u(5n * 10n ** 18n), 12_000_000n), // to a wallet
  log(WETH, [T.APPROVAL, pad(OWNER), pad(OLD_SPENDER)], u(10n ** 18n), 13_000_000n),
  log(WETH, [T.APPROVAL, pad(OWNER), pad(OLD_SPENDER)], u(0n), 13_500_000n), // revoked later
  log(PERMIT2, [T.P2_APPROVAL, pad(OWNER), pad(USDG), pad(ROUTER)], encodeAbiParameters([{ type: "uint160" }, { type: "uint48" }], [100_000_000n, BigInt(NOW + 86_400)]), 20_000_000n),
  log(PERMIT2, [T.P2_APPROVAL, pad(OWNER), pad(WETH), pad(ROUTER)], encodeAbiParameters([{ type: "uint160" }, { type: "uint48" }], [10n ** 18n, BigInt(NOW - 60)]), 20_100_000n), // expired
  log(NFT, [T.ALL, pad(OWNER), pad(OPERATOR)], u(1n), 21_000_000n),
  log(NFT, [T.APPROVAL, pad(OWNER), pad(DRAINER), pad("0x07")], "0x", 21_100_000n), // one NFT: left out
  log(USDG, [T.APPROVAL, pad(OWNER), pad(LISTED)], u(50_000_000n), 24_000_000n), // to a listed contract
  log(USDG, [T.APPROVAL, pad(DRAINER), pad(OWNER)], u(1n), 24_100_000n), // someone else's approval: not the owner's
];

test("events: the latest word per token and spender, single NFT approvals and other owners left out", () => {
  const pairs = lastApprovals(LOGS, OWNER);
  assert.deepEqual(pairs.map((p) => `${p.kind}:${p.token.slice(0, 6)}:${p.spender.slice(0, 6)}`), [
    "erc20:0x5fc5:0x0000",
    "erc20:0x0bd7:0x2222",
    "erc20:0x0bd7:0x7777",
    "permit2:0x5fc5:0x3333",
    "permit2:0x0bd7:0x3333",
    "nft_all:0x6666:0x5555",
    "erc20:0x5fc5:0x4444",
  ]);
  assert.equal(pairs[2].block, 13_500_000); // the revoke is the latest word
});

// What the contracts answer now: the revoked one is 0, the rest as approved. Balances: 250 USDG, 2 WETH.
const erc20 = parseAbi(["function allowance(address,address) view returns (uint256)", "function balanceOf(address) view returns (uint256)", "function decimals() view returns (uint8)", "function symbol() view returns (string)"]);
const nftAbi = parseAbi(["function isApprovedForAll(address,address) view returns (bool)", "function name() view returns (string)"]);
const p2Abi = parseAbi(["function allowance(address,address,address) view returns (uint160,uint48,uint48)"]);
const lc = (a) => a.toLowerCase();
function contractAnswer(target, data) {
  const to = lc(target);
  if (to === PERMIT2) {
    const { args } = decodeFunctionData({ abi: p2Abi, data });
    const [, token, spender] = args.map(lc);
    const live = { [`${USDG}:${ROUTER}`]: [100_000_000n, NOW + 86_400], [`${WETH}:${ROUTER}`]: [10n ** 18n, NOW - 60] }[`${token}:${spender}`] ?? [0n, 0];
    return encodeFunctionResult({ abi: p2Abi, functionName: "allowance", result: [live[0], live[1], 0] });
  }
  if (to === NFT) {
    const d = decodeFunctionData({ abi: nftAbi, data });
    return d.functionName === "name" ? encodeFunctionResult({ abi: nftAbi, functionName: "name", result: "Made-up Club" }) : encodeFunctionResult({ abi: nftAbi, functionName: "isApprovedForAll", result: true });
  }
  const d = decodeFunctionData({ abi: erc20, data });
  const meta = { [USDG]: ["USDG", 6, 250_000_000n], [WETH]: ["WETH", 18, 2n * 10n ** 18n] }[to];
  if (d.functionName === "symbol") return encodeFunctionResult({ abi: erc20, functionName: "symbol", result: meta[0] });
  if (d.functionName === "decimals") return encodeFunctionResult({ abi: erc20, functionName: "decimals", result: meta[1] });
  if (d.functionName === "balanceOf") return encodeFunctionResult({ abi: erc20, functionName: "balanceOf", result: meta[2] });
  const spender = lc(d.args[1]);
  const allowance = { [`${USDG}:${PERMIT2}`]: MAX, [`${WETH}:${DRAINER}`]: 5n * 10n ** 18n, [`${USDG}:${LISTED}`]: 50_000_000n, [`${WETH}:${PERMIT2}`]: 0n }[`${to}:${spender}`] ?? 0n;
  return encodeFunctionResult({ abi: erc20, functionName: "allowance", result: allowance });
}
const readsFor = (pairs) => {
  const out = new Map();
  for (const c of liveReadsFor(OWNER, pairs)) {
    const data = contractAnswer(c.target, encodeFunctionDataFor(c));
    out.set(c.key, decodeResultFor(c, data));
  }
  return out;
};
const encodeFunctionDataFor = (c) => encodeFunctionData({ abi: c.abi, functionName: c.fn, args: c.args });
const decodeResultFor = (c, data) => decodeFunctionResult({ abi: c.abi, functionName: c.fn, data });

test("live: revoked, expired and empty approvals drop out; what each could take is capped by the balance", () => {
  const pairs = lastApprovals(LOGS, OWNER);
  const live = liveApprovals(pairs, readsFor(pairs), NOW);
  const by = (spender, token) => live.find((a) => a.spender === spender && a.token === token);
  assert.equal(live.length, 5);
  assert.equal(by(OLD_SPENDER, WETH), undefined);
  assert.equal(by(ROUTER, WETH), undefined, "the expired Permit2 allowance");
  assert.deepEqual([by(PERMIT2, USDG).unlimited, by(PERMIT2, USDG).amount, by(PERMIT2, USDG).at_risk], [true, "unlimited", 250]);
  assert.deepEqual([by(DRAINER, WETH).amount, by(DRAINER, WETH).balance, by(DRAINER, WETH).at_risk], [5, 2, 2]);
  // Permit2: 100 USDG allowed, and USDG is approved to Permit2 without limit, so 100 can move.
  assert.deepEqual([by(ROUTER, USDG).amount, by(ROUTER, USDG).at_risk, by(ROUTER, USDG).expires], [100, 100, new Date((NOW + 86_400) * 1000).toISOString()]);
  assert.deepEqual([by(OPERATOR, NFT).amount, by(OPERATOR, NFT).symbol], ["all", "Made-up Club"]);
});

test("flags and order: a wallet or a listed spender first, then unnamed and unlimited; a known spender's no-limit is low", () => {
  const pairs = lastApprovals(LOGS, OWNER);
  const live = liveApprovals(pairs, readsFor(pairs), NOW);
  const spenders = new Map([
    [PERMIT2, { kind: "contract", name: "Permit2", known: true, sanctioned: [] }],
    [DRAINER, { kind: "wallet", name: null, known: false, sanctioned: [] }],
    [ROUTER, { kind: "contract", name: null, known: false, sanctioned: [] }],
    [OPERATOR, { kind: "contract", name: "MarketplaceV2", known: false, sanctioned: [] }],
    [LISTED, { kind: "contract", name: null, known: false, sanctioned: [{ name: "EXAMPLE MIXER" }] }],
  ]);
  const judged = judgeApprovals(live, spenders);
  assert.deepEqual(judged.map((a) => a.spender.address), [LISTED, DRAINER, OPERATOR, ROUTER, PERMIT2]);
  assert.deepEqual(judged[0].flags.map((f) => f.code), ["spender_sanctioned", "unnamed_spender"]);
  assert.deepEqual(judged[1].flags.map((f) => f.code), ["spender_is_wallet"]);
  assert.deepEqual(judged[2].flags.map((f) => [f.code, f.severity]), [["unlimited", "medium"]]);
  assert.deepEqual(judged[4].flags.map((f) => [f.code, f.severity]), [["unlimited", "low"]]);
  assert.equal(judged[1].approved.block, 12_000_000);

  // Two approvals alike in risk: the one that can take something now comes first (Base, Dec 2026: dozens of unlimited
  // router approvals for tokens long sold, ahead of the few with a balance).
  const like = (token, at_risk, unlimited = true) => ({ kind: "erc20", token, spender: ROUTER, symbol: "T", decimals: 18, unlimited, amount: "unlimited", balance: at_risk, at_risk, block: 1, time: null, tx: null });
  const order = judgeApprovals([like(NFT, 0), like(OLD_SPENDER, 5), like(OWNER, null)], new Map([[ROUTER, { kind: "contract", name: "SwapRouter02", known: false, sanctioned: [] }]]));
  assert.deepEqual(order.map((a) => a.token), [OLD_SPENDER, OWNER, NFT]);
});

test("revoke: approve(spender, 0), setApprovalForAll(false), Permit2 lockdown", () => {
  const abi = parseAbi(["function approve(address,uint256)", "function setApprovalForAll(address,bool)", "struct P { address token; address spender; }", "function lockdown(P[])"]);
  const e = revokeFor({ kind: "erc20", token: WETH, spender: DRAINER });
  assert.equal(e.to, WETH);
  assert.equal(lc(decodeFunctionData({ abi, data: e.data }).args[0]), DRAINER);
  assert.equal(decodeFunctionData({ abi, data: e.data }).args[1], 0n);
  const n = decodeFunctionData({ abi, data: revokeFor({ kind: "nft_all", token: NFT, spender: OPERATOR }).data });
  assert.deepEqual([n.functionName, lc(n.args[0]), n.args[1]], ["setApprovalForAll", OPERATOR, false]);
  const p = revokeFor({ kind: "permit2", token: USDG, spender: ROUTER });
  assert.equal(p.to, PERMIT2);
  const d = decodeFunctionData({ abi, data: p.data });
  assert.deepEqual([d.functionName, lc(d.args[0][0].token), lc(d.args[0][0].spender)], ["lockdown", USDG, ROUTER]);
});

// ---------------------------------------------------------------- exposure and the summary

test("exposure: a listed counterparty in either direction, counted once per address", () => {
  const byAddress = addressesFromLists(SDN, COMMENTS);
  const rows = [
    { from: OWNER, to: LISTED, hash: "0xa", timeStamp: String(NOW - 100) },
    { from: LISTED, to: OWNER, hash: "0xb", timeStamp: String(NOW - 50) },
    { from: OWNER, to: ROUTER, hash: "0xc", timeStamp: String(NOW) },
    { from: LISTED, to: DRAINER, hash: "0xd", timeStamp: String(NOW) }, // between two others: not the owner's
  ];
  assert.deepEqual(exposureFrom(OWNER, rows, { byAddress }), [{ address: LISTED, listedAs: ["EXAMPLE MIXER"], sent: 1, received: 1, latestTx: "0xb", latest: new Date((NOW - 50) * 1000).toISOString() }]);
});

test("the summary never calls a wallet clean", () => {
  const s = summaryOf({ listed: false, exposure: { checked: true, listedCounterparties: [] }, approvals: { count: 0, live: [] } });
  assert.equal(s, "Not on OFAC's sanctions list (which isn't exhaustive). No listed address in its recent history. No live approvals found.");
  assert.doesNotMatch(s, /clean|safe/i);
  // A search that ran out of time found nothing yet: the summary says so, never "no live approvals".
  const late = summaryOf({ listed: false, exposure: { checked: true, listedCounterparties: [] }, approvals: { checked: false, reason: "timeout", complete: false, count: 0, live: [] } });
  assert.equal(late, "Not on OFAC's sanctions list (which isn't exhaustive). No listed address in its recent history. Its approvals couldn't be listed in time: ask again in a moment.");
  // More approvals than were read: what was found, or not found, is only about the newest ones.
  const some = (count, live) => summaryOf({ listed: false, exposure: null, approvals: { checked: true, complete: false, pairsSeen: 812, pairsReadLive: 500, count, unlimited: count, risky: 0, live } });
  assert.match(some(0, []), /No live approvals found among the newest 500 of 812 it has given; the older ones weren't read\.$/);
  assert.match(some(2, []), /2 live approvals, 2 unlimited among the newest 500 of 812 it has given; the older ones weren't read\.$/);
  // Risky ones are counted over all of them, not only the ones listed.
  assert.match(summaryOf({ listed: false, exposure: null, approvals: { checked: true, complete: true, count: 40, unlimited: 0, risky: 31, live: [] } }), /40 live approvals, 31 to a risky spender\.$/);
});

test("names are asked for the spenders that could take something first, and one not asked isn't called unnamed", () => {
  const a = (spender, at_risk, unlimited, block) => ({ kind: "erc20", token: WETH, spender, symbol: "WETH", decimals: 18, unlimited, amount: 1, balance: 1, at_risk, block, time: null, tx: null });
  assert.deepEqual(spendersByRisk([a(ROUTER, 0, true, 9), a(OPERATOR, 5, false, 1), a(LISTED, 5, false, 2), a(DRAINER, null, true, 1), a(OPERATOR, 0, true, 9)]), [DRAINER, LISTED, OPERATOR, ROUTER]);
  const flags = (extra) => judgeApprovals([a(ROUTER, 5, false, 1)], new Map([[ROUTER, { kind: "contract", name: null, known: false, sanctioned: [], ...extra }]]))[0].flags.map((f) => f.code);
  assert.deepEqual(flags({}), ["unnamed_spender"]);
  assert.deepEqual(flags({ unasked: true }), []);
});

// ---------------------------------------------------------------- the route, end to end on a fake chain

const CODES = { [DRAINER]: "0x", [OWNER]: "0x", [ROUTER]: "0x6080", [OPERATOR]: "0x6080", [LISTED]: "0x6080", [PERMIT2]: "0x6080" };
const mc = parseAbi(["struct Call3 { address target; bool allowFailure; bytes callData; }", "struct Result { bool success; bytes returnData; }", "function aggregate3(Call3[] calls) payable returns (Result[] returnData)"]);
let rpcCalls = [];
function rpc({ method, params }) {
  rpcCalls.push(method);
  if (method === "eth_blockNumber") return toHex(LATEST);
  if (method === "eth_chainId") return toHex(4663);
  if (method === "eth_getBlockByNumber") return { number: params[0] === "latest" ? toHex(LATEST) : params[0], timestamp: toHex(NOW), hash: `0x${"1".repeat(64)}`, parentHash: `0x${"2".repeat(64)}`, transactions: [] };
  if (method === "eth_getCode") return CODES[lc(params[0])] ?? "0x";
  if (method === "eth_getLogs") {
    const f = params[0];
    const [from, to] = [BigInt(f.fromBlock), BigInt(f.toBlock)];
    // An RPC that caps a search's range, like the public ones: 10M blocks for one event, 100,000 for "this event or that
    // one". (Robinhood Chain's public RPC is stricter still, 30,000 blocks with no contract named, so approvals are only
    // read with an RPC of our own; Alchemy takes any range that holds under 10,000 logs.)
    const cap = Array.isArray(f.topics[0]) && f.topics[0].length > 1 ? 100_000n : 10_000_000n;
    if (to - from + 1n > cap) throw Object.assign(new Error(`query spans ${to - from + 1n} blocks, but only ${cap} are allowed for this request`), { code: -32000 });
    const topic0 = [f.topics[0]].flat();
    return LOGS.filter((l) => {
      const b = BigInt(l.blockNumber);
      return b >= from && b <= to && (!f.address || lc(f.address) === lc(l.address)) && topic0.includes(l.topics[0]) && lc(l.topics[1]) === lc(f.topics[1]);
    });
  }
  if (method === "eth_call") {
    const { args } = decodeFunctionData({ abi: mc, data: params[0].data });
    const result = args[0].map((c) => {
      try {
        return { success: true, returnData: contractAnswer(c.target, c.callData) };
      } catch {
        return { success: false, returnData: "0x" };
      }
    });
    return encodeFunctionResult({ abi: mc, functionName: "aggregate3", result });
  }
  throw new Error(`unexpected ${method}`);
}
const fakeChain = async (url, init) => {
  assert.match(String(url), /robinhood/, "only the chain is asked");
  const body = JSON.parse(init.body);
  const one = (req) => {
    try {
      return { jsonrpc: "2.0", id: req.id, result: rpc(req) };
    } catch (e) {
      return { jsonrpc: "2.0", id: req.id, error: { code: e.code ?? 3, message: e.message } };
    }
  };
  return new Response(JSON.stringify(Array.isArray(body) ? body.map(one) : one(body)), { status: 200, headers: { "content-type": "application/json" } });
};
const call = async (req) => {
  const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  await handler({ headers: {}, ...req }, res);
  return res;
};

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  setSanctionsForTest(null);
});

test("bad input is a 400 and an unreadable list a 503, before the chain is asked", async () => {
  globalThis.fetch = async () => assert.fail("nothing should be fetched");
  delete process.env.TOOLS_API_KEY;
  assert.equal((await call({ query: { address: "0x123" } })).code, 400);
  assert.equal((await call({ query: { address: OWNER, chain: "solana" } })).body.error, "bad_chain");
  setSanctionsForTest(null);
  const r = await call({ query: { address: OWNER } });
  assert.deepEqual([r.code, r.body.error, r.headers["Retry-After"]], [503, "source_unavailable", "60"]);
});

test("end to end: listed spender, wallet spender, the range split by the RPC's cap, no explorer key", async () => {
  delete process.env.BLOCKSCOUT_KEY;
  delete process.env.TOOLS_API_KEY;
  process.env.ROBINHOOD_RPC_URL = "https://rpc.example"; // the fake chain answers every address
  setStockTokensForTest({ assets: [{ tokenSymbol: "AAPL", deployments: [{ chainId: 4663, contractAddress: "0xaf3d76f1834a1d425780943c99ea8a608f8a93f9" }] }] });
  setSanctionsForTest(addressesFromLists(SDN, COMMENTS));
  globalThis.fetch = fakeChain;
  rpcCalls = [];
  const r = await call({ query: { address: OWNER } });
  assert.equal(r.code, 200, JSON.stringify(r.body));
  const b = r.body;
  assert.equal(b.kind, "wallet");
  assert.equal(b.sanctions.listed, false);
  assert.equal(b.sanctions.list.evmAddressesOnList, 3);
  assert.deepEqual(b.exposure, { checked: false, note: "Not set up on this server (needs BLOCKSCOUT_KEY)." });
  assert.equal(b.approvals.count, 5);
  assert.equal(b.approvals.complete, true);
  assert.deepEqual(b.approvals.live.map((a) => a.spender.address), [LISTED, DRAINER, OPERATOR, ROUTER, PERMIT2]);
  assert.equal(b.approvals.live.at(-1).spender.name, "Permit2", "named from Autonomo's own list");
  assert.deepEqual(b.flags.map((f) => f.code), ["risky_approval"]);
  assert.match(b.summary, /^Not on OFAC's sanctions list \(which isn't exhaustive\)\. 5 live approvals, 2 unlimited, 2 to a risky spender\.$/);
  // 5 events, each asked over 25M blocks, refused, then halved twice to fit the 10M cap: 1 + 2 + 4 = 7 requests each.
  // Asked as one "this event or that" search, the 100,000-block cap would have made it hundreds.
  assert.equal(rpcCalls.filter((m) => m === "eth_getLogs").length, 35);

  // The listed address itself.
  const listed = await call({ query: { address: LISTED } });
  assert.equal(listed.body.sanctions.listed, true);
  assert.equal(listed.body.sanctions.entries[0].name, "EXAMPLE MIXER");
  assert.equal(listed.body.flags[0].code, "sanctioned");
  setStockTokensForTest(null);
  delete process.env.ROBINHOOD_RPC_URL;
});

test("a busy wallet: an old approval still live is found behind 73 newer ones, and past the cap the answer says what wasn't read", async () => {
  delete process.env.BLOCKSCOUT_KEY;
  delete process.env.TOOLS_API_KEY;
  process.env.ROBINHOOD_RPC_URL = "https://rpc.example";
  setStockTokensForTest({ assets: [{ tokenSymbol: "AAPL", deployments: [{ chainId: 4663, contractAddress: "0xaf3d76f1834a1d425780943c99ea8a608f8a93f9" }] }] });
  setSanctionsForTest(addressesFromLists(SDN, COMMENTS));
  globalThis.fetch = fakeChain;
  // The oldest approval lets a plain wallet take WETH, and is the only one still live.
  const give = (owner, pairs) => {
    LOGS.push(log(WETH, [T.APPROVAL, pad(owner), pad(DRAINER)], u(5n * 10n ** 18n), 1_000_000n));
    for (let i = 1; i < pairs; i++) LOGS.push(log(WETH, [T.APPROVAL, pad(owner), pad(toHex(0x9000000000n + BigInt(i)))], u(1n), 2_000_000n + BigInt(i)));
  };
  const busy = "0x9999999999999999999999999999999999999901";
  const busier = "0x9999999999999999999999999999999999999902";
  give(busy, 74); // a real wallet on Robinhood Chain, Dec 19, 2026: only 60 of its 74 were read, and "none found" was said
  give(busier, MAX_PAIRS + 5);
  const one = (await call({ query: { address: busy } })).body;
  assert.deepEqual([one.approvals.complete, one.approvals.pairsSeen, one.approvals.pairsReadLive, one.approvals.count], [true, 74, 74, 1]);
  assert.equal(one.approvals.live[0].spender.address, DRAINER);
  assert.match(one.summary, /1 live approval, 1 to a risky spender\.$/);
  const two = (await call({ query: { address: busier } })).body;
  assert.deepEqual([two.approvals.complete, two.approvals.pairsSeen, two.approvals.pairsReadLive, two.approvals.count], [false, MAX_PAIRS + 5, MAX_PAIRS, 0]);
  assert.match(two.summary, /No live approvals found among the newest 500 of 505 it has given; the older ones weren't read\.$/);
  setStockTokensForTest(null);
  delete process.env.ROBINHOOD_RPC_URL;
});

test("without an RPC of our own on Robinhood Chain, approvals aren't searched: the answer says so and isn't kept", async () => {
  delete process.env.BLOCKSCOUT_KEY;
  delete process.env.TOOLS_API_KEY;
  delete process.env.ROBINHOOD_RPC_URL;
  setStockTokensForTest({ assets: [{ tokenSymbol: "AAPL", deployments: [{ chainId: 4663, contractAddress: "0xaf3d76f1834a1d425780943c99ea8a608f8a93f9" }] }] });
  setSanctionsForTest(addressesFromLists(SDN, COMMENTS));
  globalThis.fetch = fakeChain;
  const wallet = "0x8888888888888888888888888888888888888888";
  rpcCalls = [];
  const r = await call({ query: { address: wallet } });
  assert.equal(r.code, 200, JSON.stringify(r.body));
  assert.deepEqual([r.body.approvals.checked, r.body.approvals.reason, r.body.approvals.count], [false, "not_configured", 0]);
  assert.match(r.body.summary, /Its approvals weren't read\.$/);
  assert.doesNotMatch(r.body.summary, /No live approvals/);
  assert.equal(rpcCalls.filter((m) => m === "eth_getLogs").length, 0);
  // Not kept: once the list names this wallet, asking again says so (a kept answer would still say it isn't listed).
  const named = new Map([[wallet, [{ entry: 9999, name: "NEWLY LISTED", type: "entity", programs: ["CYBER4"], currencies: ["ETH"] }]]]);
  setSanctionsForTest(named);
  assert.equal((await call({ query: { address: wallet } })).body.sanctions.listed, true);
  setStockTokensForTest(null);
});

// Official Autonomo API: did a payment really settle on Robinhood Chain, and was it what was asked for?
//
// GET /v1/payment/<transaction hash>?to=<address>&amount=<number>&asset=usdg|autonomo
//   (header: x-api-key: <TOOLS_API_KEY>)
//
// Reads the transaction and reports every USDG and $AUTONOMO payment in it: who paid, who was paid, how much, how it
// was settled (an x402 authorization submitted by someone else, or a plain transfer) and who paid the gas. When the
// payee is one of Autonomo's splitters, it names the wallet behind it and the share that is burned.
//
// With `to`, `amount` or `asset`, it also answers yes or no: does a payment in this transaction match? `to` matches
// the address that was paid or, for a splitter, the wallet behind it. An agent or a seller can use that to check a
// receipt without trusting whoever sent it. Everything is read from the chain.
//
// A splitter is only ever the address one of Autonomo's factories derives for a wallet (splitterOf), never an address
// that says it is one: anyone can deploy a contract that names a seller as its recipient and keep what it is paid.
// The derived address is known before the splitter is deployed, so a payment to a new creator is recognised too.
//
// ?chain=base checks a Base transaction for USDC payments (asset=usdc), the asset x402 uses there. Left out, it's
// Robinhood Chain, or Base when Robinhood Chain has no such transaction (_lib.js checkOnChain).

import { formatUnits, isAddress, parseAbi, parseUnits } from "viem";
import { addr, authorized, AUTONOMO, badChain, chainNotReady, chainReady, chainRequest, CHAINS, checkOnChain, sendJson, tokenMeta, TRANSFER, USDG } from "./_lib.js";

const FACILITATOR = "0x68aa21699247a5f0b90661c50004e426507fe9f8"; // submits Autonomo's gateway payments and pays their gas
const X402_PERMIT2_PROXY = "0x402085c248eea27d92e8b30b2c58ed07f9e20001";
const USDC_BASE = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
// What counts as a payment on each chain, by the name a caller passes as `asset`.
const ASSETS = {
  robinhood: { usdg: { token: USDG, label: "USDG", decimals: 6 }, autonomo: { token: AUTONOMO, label: "$AUTONOMO", decimals: 18 } },
  base: { usdc: { token: USDC_BASE, label: "USDC", decimals: 6 } },
};
const assetOf = (chain, token) => Object.values(ASSETS[chain.key]).find((a) => a.token === token) ?? null;
const assetWords = (chain) => Object.values(ASSETS[chain.key]).map((a) => a.label).join(" or ");
// Autonomo's splitter factories (contracts/README.md). A wallet has one possible splitter address per factory. When a
// new factory is deployed it must be added here, or payments to its splitters aren't recognised.
const FACTORIES = {
  robinhood: [
    "0x8691b73ebe4064fbaaef05ea893cd2e5584b2c37", // BurnSplitterFactoryV2
    "0x70a76f1e4bb8e8ffa2a8451beb93c1900c45bbd8", // BurnSplitterFactory, which older APIs are still paid through
  ],
  base: ["0xd15fe8df1074de6b65fbdb888ced73531c2100d6"], // BaseSplitterFactory
};
const SPLIT_PERCENT = 5; // BURN_BPS on Robinhood Chain and RESERVE_BPS on Base, the same constant in every splitter
const factoryAbi = parseAbi(["function splitterOf(address recipient) view returns (address)"]);
const splitterAbi = parseAbi(["function recipient() view returns (address)"]);
const cache = new Map(); // hash -> what the chain says, which never changes once mined
const derived = new Map(); // chain:wallet -> its splitter addresses, which never change either

/** How the transaction moved the money, from what it called. */
function methodOf(tx) {
  const to = tx.to?.toLowerCase();
  const selector = tx.input.slice(0, 10);
  if (to === X402_PERMIT2_PROXY) return { kind: "x402-permit2", text: "An x402 payment through Permit2: the payer signed, and someone else submitted it" };
  if (selector === "0xe3ee160e" || selector === "0xcf092995") return { kind: "x402-authorization", text: "An x402 payment by signed authorization: the payer signed, and someone else submitted it" };
  if (selector === "0xa9059cbb") return { kind: "transfer", text: "A plain token transfer sent by the payer, not an x402 settlement" };
  return { kind: "other", text: "The payment happened inside a larger transaction" };
}

/** The addresses Autonomo's factories derive for a wallet's splitter on this chain, deployed or not. Throws when a
 * factory can't be read, so a chain hiccup is never taken for "not a splitter". */
async function splittersFor(wallet, chain) {
  const key = `${chain.key}:${wallet}`;
  if (derived.has(key)) return derived.get(key);
  const read = (address) => chain.client.readContract({ address, abi: factoryAbi, functionName: "splitterOf", args: [wallet] });
  const found = (await Promise.all(FACTORIES[chain.key].map(read))).map((a) => a.toLowerCase());
  if (derived.size > 5000) derived.clear();
  derived.set(key, found);
  return found;
}

/** Whether a payee is an Autonomo splitter, and for which wallet. `asked` is the wallet the caller expects to have
 * been paid. Nothing here is taken from the payee's word: what it reports is only a wallet to derive the address for.
 * A "no" is never kept, since a splitter that isn't deployed yet answers nothing today and will tomorrow.
 *   splitter: the wallet behind it and the share burned, or null.
 *   claims:   the wallet a payee names as its recipient when no factory derives that payee for it: a look-alike. */
async function splitterAt(payee, chain, asked) {
  const is = (wallet) => ({ splitter: { recipient: wallet, burnPercent: SPLIT_PERCENT }, claims: null });
  const derivedFor = async (wallet) => (await splittersFor(wallet, chain)).includes(payee);
  if (asked && asked !== payee && (await derivedFor(asked))) return is(asked);
  const said = await chain.client.readContract({ address: payee, abi: splitterAbi, functionName: "recipient" }).catch(() => null);
  const named = said ? said.toLowerCase() : null;
  if (!named || /^0x0{40}$/.test(named)) return { splitter: null, claims: null };
  if (named === asked) return { splitter: null, claims: named }; // already derived above, and it wasn't this payee
  // Describing a payment, not matching one: a factory that can't be read just leaves the payee unnamed for now.
  const real = await derivedFor(named).catch(() => null);
  return real ? is(named) : { splitter: null, claims: real === false ? named : null };
}

async function read(hash, chain) {
  const key = chain === CHAINS.robinhood ? hash : `${chain.key}:${hash}`;
  if (cache.has(key)) return cache.get(key);
  const rh = chain.client;
  const [tx, receipt] = await Promise.all([
    rh.getTransaction({ hash }).catch(() => null),
    rh.getTransactionReceipt({ hash }).catch(() => null),
  ]);
  if (!tx || !receipt) return null;
  const [block, latest] = await Promise.all([rh.getBlock({ blockNumber: receipt.blockNumber }), rh.getBlockNumber()]);

  const payments = [];
  for (const l of receipt.logs) {
    const token = l.address.toLowerCase();
    const asset = assetOf(chain, token);
    if (l.topics[0] !== TRANSFER || l.topics.length !== 3 || !asset) continue;
    const to = addr(l.topics[2]);
    // A mint or a burn moves tokens, but nobody paid anybody.
    if (/^0x0{40}$/.test(addr(l.topics[1])) || /^0x0{40}$/.test(to)) continue;
    const meta = await tokenMeta(token, chain);
    const raw = BigInt(l.data);
    payments.push({
      asset: asset.label,
      token,
      amount: Number(formatUnits(raw, meta.decimals)),
      amountRaw: raw.toString(),
      from: addr(l.topics[1]),
      to,
    });
  }
  const sender = tx.from.toLowerCase();
  const body = {
    hash,
    chain: chain.name,
    status: receipt.status === "success" ? "success" : "failed",
    // paid: USDG or $AUTONOMO changed hands. x402Settlement: it did so as an x402 payment, not a trade or a plain send.
    paid: receipt.status === "success" && payments.length > 0,
    x402Settlement: receipt.status === "success" && payments.length > 0 && methodOf(tx).kind.startsWith("x402"),
    time: new Date(Number(block.timestamp) * 1000).toISOString(),
    block: Number(receipt.blockNumber),
    confirmations: Number(latest - receipt.blockNumber) + 1,
    method: methodOf(tx),
    submittedBy: sender,
    // On Base, x402 payments are submitted by Coinbase's facilitator, so Autonomo's own isn't involved.
    submittedByAutonomo: chain === CHAINS.robinhood ? sender === FACILITATOR : false,
    // Base also charges for posting the transaction to Ethereum (l1Fee).
    feeEth: Number(receipt.gasUsed * (receipt.effectiveGasPrice ?? 0n) + (receipt.l1Fee ?? 0n)) / 1e18,
    payments,
    explorer: `${chain.explorer}/tx/${hash}`,
  };
  cache.set(key, body);
  if (cache.size > 2000) cache.clear();
  return body;
}

/** Does any payment match what the caller expected? Returns null when nothing was asked. */
function match(payments, want, chain) {
  if (!want.to && want.amount === null && !want.token) return null;
  const reasons = [];
  const hit = payments.find((p) => {
    if (want.token && p.token !== want.token) return false;
    // p.splitter is only set for an address a factory derives (splitterAt), so this never trusts the payee's word.
    if (want.to && p.to !== want.to && p.splitter?.recipient !== want.to) return false;
    if (want.amount !== null && parseUnits(want.amount, assetOf(chain, p.token)?.decimals ?? 18) !== BigInt(p.amountRaw)) return false;
    return true;
  });
  if (!hit) {
    if (!payments.length) reasons.push(`No ${assetWords(chain)} moved in this transaction`);
    else {
      if (want.token && !payments.some((p) => p.token === want.token)) reasons.push("No payment in the asset you asked for");
      if (want.to && !payments.some((p) => p.to === want.to || p.splitter?.recipient === want.to)) {
        reasons.push("No payment to the address you asked for");
        const fake = payments.find((p) => p.claims === want.to);
        if (fake) reasons.push(`${fake.to} was paid and names that address as its recipient, but it isn't an Autonomo splitter, so the money didn't go to that address`);
      }
      if (want.amount !== null) reasons.push(`No payment of exactly ${want.amount}${reasons.length ? "" : " to that address in that asset"}`);
    }
  }
  return { matches: Boolean(hit), payment: hit ?? null, reasons };
}

function sentence(body, check, chain) {
  if (body.status === "failed") return "This transaction failed, so nothing was paid.";
  if (!body.payments.length) {
    return chain === CHAINS.robinhood
      ? "This transaction succeeded but moved no USDG or $AUTONOMO, so it isn't a payment in either."
      : `This transaction succeeded but moved no ${assetWords(chain)}, so it isn't a payment in it.`;
  }
  const p = check?.payment ?? body.payments[0];
  const where = !p.splitter
    ? p.to
    : chain === CHAINS.robinhood
      ? `a burn splitter for ${p.splitter.recipient} (${p.splitter.burnPercent}% is burned, the rest goes to that wallet)`
      : `a splitter for ${p.splitter.recipient} (${p.splitter.burnPercent}% goes to Autonomo's reserve, which pays for a burn of the same value on Robinhood Chain; the rest goes to that wallet)`;
  const who = body.submittedByAutonomo ? "Autonomo's facilitator submitted it and paid the gas" : body.submittedBy === p.from ? "the payer sent it and paid the gas" : `${body.submittedBy} submitted it and paid the gas`;
  const verdict = check ? (check.matches ? " It matches what you asked for." : ` It does not match what you asked for: ${check.reasons.join("; ")}.`) : "";
  // Only an x402 settlement is called one; a trade or a plain send that moved the same tokens is named as that.
  const lead = body.method.kind.startsWith("x402") ? "Settled" : body.method.kind === "transfer" ? "A plain transfer, not an x402 settlement" : "Not an x402 settlement, but tokens moved inside a larger transaction";
  return `${lead}: ${p.from} paid ${p.amount} ${p.asset} to ${where}; ${who}.${body.payments.length > 1 ? ` The transaction has ${body.payments.length} payments in all.` : ""}${verdict}`;
}

/** The answer for one chain: a 404 when the chain has no such transaction. */
async function answer(hash, chain, want) {
  const facts = await read(hash, chain);
  if (!facts) return { status: 404, body: { error: "not_found", message: `No such transaction on ${chain.name} (or it isn't mined yet).` } };
  // Which payees are splitters is worked out on every ask and kept out of the cache: see splitterAt.
  const seen = await Promise.all(facts.payments.map(async (p) => ({ ...p, ...(await splitterAt(p.to, chain, want.to || null)) })));
  const body = { ...facts, payments: seen.map(({ claims, ...p }) => p) };
  const assets = ASSETS[chain.key];
  // An asset this chain doesn't have can't match; an amount with no asset is read as the chain's usual x402 price.
  const asked = want.asset ? assets[want.asset] ?? { token: "none" } : want.amount ? Object.values(assets)[0] : null;
  const check = match(seen, { to: want.to || null, amount: want.amount || null, token: asked?.token ?? null }, chain);
  if (check?.payment) check.payment = body.payments[seen.indexOf(check.payment)]; // the same payment, without `claims`
  if (check && want.asset && !assets[want.asset]) check.reasons = [`${want.asset} isn't paid on ${chain.name}: ${Object.keys(assets).join(" or ")} is`];
  return {
    status: 200,
    body: {
      ...body,
      confirmations: Number((await chain.client.getBlockNumber().catch(() => BigInt(body.block))) - BigInt(body.block)) + 1,
      summary: sentence(body, check, chain),
      ...(check ? { check: { asked: { to: want.to || null, amount: want.amount || null, asset: want.asset || (want.amount ? Object.keys(assets)[0] : null) }, matches: check.matches, reasons: check.reasons } } : {}),
    },
  };
}

export default async function handler(req, res) {
  if (!authorized(req)) return sendJson(res, 401, { error: "unauthorized" });
  const hash = String(req.query.hash ?? "").trim().toLowerCase();
  if (!/^0x[0-9a-f]{64}$/.test(hash)) return sendJson(res, 400, { error: "bad_hash", message: "Pass a transaction hash: /v1/payment/0x…" });
  const asked = chainRequest(req.query);
  if (!asked) return sendJson(res, 400, badChain);
  if (!chainReady(asked.chain)) return sendJson(res, 503, chainNotReady);

  const to = String(req.query.to ?? "").trim().toLowerCase();
  const amount = String(req.query.amount ?? "").trim();
  const asset = String(req.query.asset ?? "").trim().toLowerCase().replace(/^\$/, "");
  if (to && !isAddress(to)) return sendJson(res, 400, { error: "bad_to", message: "`to` must be an address." });
  if (amount && !/^\d+(\.\d{1,18})?$/.test(amount)) return sendJson(res, 400, { error: "bad_amount", message: "`amount` must be a plain number, such as 0.01." });
  if (asset && !ASSETS.robinhood[asset] && !ASSETS.base[asset]) return sendJson(res, 400, { error: "bad_asset", message: "`asset` must be usdg or autonomo (Robinhood Chain), or usdc (Base)." });
  if (amount && asset !== "autonomo" && !/^\d+(\.\d{1,6})?$/.test(amount)) return sendJson(res, 400, { error: "bad_amount", message: "A USDG or USDC amount has at most 6 decimals. Add asset=autonomo for an $AUTONOMO amount." });

  try {
    const want = { to, amount, asset };
    const result = await checkOnChain(asked, hash, { robinhood: (h) => answer(h, CHAINS.robinhood, want), base: (h) => answer(h, CHAINS.base, want) }, { exists: hasTx, noun: "transaction" });
    return sendJson(res, result.status, result.body);
  } catch (e) {
    console.error(e.message);
    return sendJson(res, 502, { error: "upstream_error", message: "Couldn't read the chain right now. Try again." });
  }
}

/** Whether Base has this transaction, for the fallback. */
async function hasTx(hash) {
  return Boolean(await CHAINS.base.client.getTransactionReceipt({ hash }).catch(() => null));
}

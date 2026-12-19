// Official Autonomo API: Wallet Check. Before an agent pays a wallet, takes its money or signs for it: is it on OFAC's
// sanctions list, has it dealt with an address that is, and which spending permissions has it left open.
//
// GET /v1/wallet-check/<address>?chain=robinhood|base     (header: x-api-key: <TOOLS_API_KEY>)
//
// - `sanctions`: whether OFAC's Specially Designated Nationals list names the address (api/_sanctions.js). OFAC says its
//   address listings are not likely to be exhaustive, so "not listed" is said as that, never as "clean".
// - `exposure`: listed addresses among the wallet's 1,000 newest transactions and 1,000 newest token transfers, from
//   Blockscout. Null without BLOCKSCOUT_KEY.
// - `approvals`: every spending permission still live (ERC-20, Permit2, whole NFT collections), what each could take
//   now, flags on the spender, and an unsigned transaction that revokes it (api/_approvals.js).
//
// Charged only when it answers: a malformed address or chain is a 400; OFAC's list not readable, or the chain not
// readable, is a 503 with Retry-After. An address that never did anything still gets an answer.

import { addressKinds, authorized, badChain, blockscoutList, chainNotReady, chainOf, chainReady, contractName, fullHistory, hasBlockscout, sendJson } from "./_lib.js";
import { approvalLogs, judgeApprovals, lastApprovals, liveApprovals, liveReadsFor, MAX_LISTED, MAX_NAMED, MAX_PAIRS, runReads, spendersByRisk } from "./_approvals.js";
import { knownName } from "./_profile.js";
import { listedAs, sanctionsList } from "./_sanctions.js";
import { stockTokens } from "./_stocks.js";

const CACHE_MS = 60_000;
const SCAN_MS = 12_000; // the approval log search gives up after this, and the answer says so (the gateway waits 25 s)
const EXPOSURE_ROWS = 1_000;
const cache = new Map();

const SOURCE = {
  name: "OFAC Specially Designated Nationals list (U.S. Treasury)",
  url: "https://sanctionslist.ofac.treas.gov/Home/static/sdn.html",
  note: "OFAC says its digital currency address listings are not likely to be exhaustive. Not listed is not a clearance.",
};

/** Listed counterparties in a wallet's newest history. Rows are Etherscan-style (from, to, hash). Pure. */
export function exposureFrom(address, rows, sanctions) {
  const hits = new Map();
  for (const r of rows) {
    const from = String(r.from ?? "").toLowerCase();
    const to = String(r.to ?? "").toLowerCase();
    const other = from === address ? to : to === address ? from : null;
    if (!other) continue;
    const listed = listedAs(sanctions, other);
    if (!listed.length) continue;
    const hit = hits.get(other) ?? { address: other, listedAs: listed.map((l) => l.name), sent: 0, received: 0, latestTx: null, latestTime: null };
    if (from === address) hit.sent++;
    else hit.received++;
    const t = Number(r.timeStamp ?? 0);
    if (!hit.latestTime || t > hit.latestTime) Object.assign(hit, { latestTx: r.hash ?? null, latestTime: t });
    hits.set(other, hit);
  }
  return [...hits.values()].map(({ latestTime, ...h }) => ({ ...h, latest: latestTime ? new Date(latestTime * 1000).toISOString() : null }));
}

async function exposureOf(address, chain, sanctions) {
  if (!hasBlockscout()) return { checked: false, note: "Not set up on this server (needs BLOCKSCOUT_KEY)." };
  try {
    const newest = { address, sort: "desc", page: 1, offset: EXPOSURE_ROWS };
    const [txs, transfers] = await Promise.all([blockscoutList("txlist", newest, chain), blockscoutList("tokentx", newest, chain)]);
    return {
      checked: true,
      transactionsRead: txs.length,
      tokenTransfersRead: transfers.length,
      complete: txs.length < EXPOSURE_ROWS && transfers.length < EXPOSURE_ROWS,
      listedCounterparties: exposureFrom(address, [...txs, ...transfers], sanctions),
    };
  } catch {
    return { checked: false, note: "The explorer didn't answer in time." };
  }
}

const isRisky = (a) => a.flags.some((f) => f.severity === "high");

async function approvalsOf(address, chain, sanctions) {
  // Robinhood Chain's public RPC searches 30,000 blocks at a time for an event with no contract named (Dec 2026, at block
  // 137 million): thousands of requests for one wallet. Only an RPC of our own (ROBINHOOD_RPC_URL) can list approvals;
  // Base always has one here (chainReady).
  if (chain.key === "robinhood" && !fullHistory())
    return { checked: false, reason: "not_configured", complete: false, note: "Approvals aren't read on this server (it needs an RPC of its own).", live: [], count: 0, unlimited: 0 };
  const client = chain.client;
  const latest = await client.getBlockNumber();
  const block = await client.getBlock({ blockNumber: latest });
  let logs;
  let timer;
  try {
    const late = new Promise((_, no) => (timer = setTimeout(() => no(Object.assign(new Error("scan timeout"), { timeout: true })), SCAN_MS)));
    logs = await Promise.race([approvalLogs(address, chain, latest), late]);
  } catch (e) {
    if (!e.timeout) throw e;
    return { checked: false, reason: "timeout", complete: false, note: "The chain took too long to list this wallet's approvals. Try again in a moment.", live: [], count: 0, unlimited: 0 };
  } finally {
    clearTimeout(timer);
  }
  const all = lastApprovals(logs, address);
  const pairs = all.slice(-MAX_PAIRS); // the newest pairs when there are more than we read live
  const reads = await runReads(liveReadsFor(address, pairs), client);
  const live = liveApprovals(pairs, reads, Number(block.timestamp));

  const spenderAddresses = spendersByRisk(live);
  const [kinds, stocks] = await Promise.all([addressKinds(spenderAddresses, chain), stockTokens()]);
  const spenders = new Map();
  let asked = 0;
  await Promise.all(
    spenderAddresses.map(async (s) => {
      const known = knownName(chain.key, s, stocks);
      const kind = kinds.get(s)?.kind ?? null;
      const unnamed = !known && kind === "contract";
      const unasked = unnamed && ++asked > MAX_NAMED;
      const name = known ?? (unnamed && !unasked ? await contractName(s, chain) : null);
      spenders.set(s, { kind, name, known: Boolean(known), sanctioned: listedAs(sanctions, s), ...(unasked ? { unasked } : {}) });
    }),
  );
  const judged = judgeApprovals(live, spenders);
  return {
    checked: true,
    complete: all.length <= MAX_PAIRS,
    pairsSeen: all.length,
    pairsReadLive: pairs.length,
    block: Number(latest),
    count: judged.length,
    unlimited: judged.filter((a) => a.unlimited).length,
    risky: judged.filter(isRisky).length,
    live: judged.slice(0, MAX_LISTED),
  };
}

/** One sentence on what was found. Never says "safe" or "clean". */
export function summaryOf({ listed, exposure, approvals }) {
  const parts = [listed ? "On OFAC's sanctions list." : "Not on OFAC's sanctions list (which isn't exhaustive)."];
  const hits = exposure?.listedCounterparties?.length ?? 0;
  if (exposure?.checked) parts.push(hits ? `Dealt directly with ${hits} listed address${hits > 1 ? "es" : ""} in its recent history.` : "No listed address in its recent history.");
  // A search that didn't finish found nothing yet: never "no live approvals".
  if (approvals?.checked === false) return [...parts, approvals.reason === "timeout" ? "Its approvals couldn't be listed in time: ask again in a moment." : "Its approvals weren't read."].join(" ");
  const n = approvals?.count ?? 0;
  const high = approvals?.risky ?? (approvals?.live ?? []).filter(isRisky).length; // `live` lists only the first ones
  // More pairs than were read: what was found holds for the newest ones only, and the sentence has to say so.
  const part = approvals?.complete === false ? ` among the newest ${approvals.pairsReadLive} of ${approvals.pairsSeen} it has given; the older ones weren't read` : "";
  parts.push(n ? `${n} live approval${n > 1 ? "s" : ""}${approvals.unlimited ? `, ${approvals.unlimited} unlimited` : ""}${high ? `, ${high} to a risky spender` : ""}${part}.` : `No live approvals found${part}.`);
  return parts.join(" ");
}

export default async function handler(req, res) {
  if (!authorized(req)) return sendJson(res, 401, { error: "unauthorized" });
  const address = String(req.query.address ?? "").trim().toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(address)) return sendJson(res, 400, { error: "bad_address", message: "Pass an address: /v1/wallet-check/0x… (40 hex characters)." });
  const chain = chainOf(req.query);
  if (!chain) return sendJson(res, 400, badChain);
  if (!chainReady(chain)) return sendJson(res, 503, chainNotReady);

  const unavailable = (error, message) => {
    res.setHeader("Retry-After", "60");
    return sendJson(res, 503, { error, message });
  };
  const key = `${chain.key}:${address}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return sendJson(res, 200, hit.body);

  const sanctions = await sanctionsList();
  if (!sanctions) return unavailable("source_unavailable", "Couldn't read OFAC's sanctions list right now. Try again in a minute.");
  try {
    const listed = listedAs(sanctions, address);
    const [kinds, exposure, approvals] = await Promise.all([addressKinds([address], chain), exposureOf(address, chain, sanctions), approvalsOf(address, chain, sanctions)]);
    const flags = [];
    if (listed.length) flags.push({ code: "sanctioned", severity: "high", text: "This address is on OFAC's sanctions list." });
    if (exposure.listedCounterparties?.length) flags.push({ code: "dealt_with_sanctioned", severity: "high", text: "This wallet sent to or received from an address on OFAC's sanctions list." });
    if (approvals.live.some((a) => a.flags.some((f) => f.severity === "high"))) flags.push({ code: "risky_approval", severity: "high", text: "An approval is open to a wallet or a listed address." });
    else if (approvals.unlimited) flags.push({ code: "unlimited_approval", severity: "medium", text: "At least one approval has no limit." });
    const body = {
      address,
      chain: chain.key,
      kind: kinds.get(address)?.kind ?? null,
      summary: summaryOf({ listed: listed.length > 0, exposure, approvals }),
      flags,
      sanctions: {
        listed: listed.length > 0,
        entries: listed,
        list: { source: SOURCE.name, readAt: sanctions.readAt, publishedAt: sanctions.lastModified, stale: sanctions.stale, evmAddressesOnList: sanctions.byAddress.size },
      },
      exposure,
      approvals,
      sources: [SOURCE, { name: `${chain.name}, read directly`, note: "Approvals are read live from the token contracts and Permit2." }],
    };
    // Only a whole answer is kept: one whose approvals or explorer read didn't finish is asked afresh next time.
    if (approvals.checked && (exposure.checked || !hasBlockscout())) {
      if (cache.size > 2000) cache.clear();
      cache.set(key, { at: Date.now(), body });
    }
    return sendJson(res, 200, body);
  } catch (e) {
    // shortMessage leaves out the RPC address, which carries our provider key.
    console.error("wallet check:", e?.shortMessage ?? e?.name ?? "error");
    return unavailable("chain_unavailable", `Couldn't read ${chain.name} right now. Try again in a moment.`);
  }
}

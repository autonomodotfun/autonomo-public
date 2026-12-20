// Upoch (upoch.tech): checkpoints and recovery for agents on Robinhood Chain. Address Profile says when an address is
// the owner or a key of an Upoch agent, and shows that agent's Upoch Verified status and Upoch Score, credited to Upoch.
//
// Which address belongs to which agent comes from the chain, never from what an address or an agent says about
// itself: Upoch's contract (Epoch, verified on the explorer and named on upoch.tech) keeps each agent's owner and its
// keys ("executors"). The two roles don't prove the same thing:
//   owner      the address registered the agent itself, or accepted its transfer. Proven by the address.
//   agent_key  the agent's owner named the address as a key. Named by someone else: it proves nothing about the address
//              until the key submits a checkpoint, which this doesn't read.
//
// The agent's name, Verified and Score come from Upoch's public API (no key): /api/verified/<id> and /api/score/<id>.
// The name is the one the agent's owner gave it, so it is shown in the Upoch block only, never as a label or in the
// summary. Verified is Upoch's own rule (active, a checkpoint in the last 7 days, a guardian); it is not an audit, and
// nothing here words it as safe or trusted.
//
// Never throws and never holds the answer up: the roles are kept 10 minutes (a failed read keeps the last good copy),
// each agent's status 5 minutes, and whatever doesn't arrive in time is "unknown".

import { parseAbi } from "viem";
import { rh } from "./_lib.js";

export const EPOCH = "0x6179d9123c3c1f9e82f948101a4350cb55aa8c27"; // Upoch's contract on Robinhood Chain (upoch.tech, Dec 20, 2026)
const MULTICALL3 = "0xca11bde05977b3631167028862be2a173976ca11"; // has code on Robinhood Chain (checked Dec 20, 2026)
const API = "https://upoch.tech/api";
const UNKNOWN = "unknown";

const ROLES_MS = 10 * 60_000;
const RETRY_MS = 60_000; // after a failed read, wait a minute before asking again
const ROLES_WAIT_MS = 3_000; // how long an answer waits for the roles
const STATUS_MS = 5 * 60_000; // Upoch keeps its own answers about this long
const STATUS_RETRY_MS = 30_000;
const API_TIMEOUT_MS = 4_000;
const STALE_MS = 15 * 60_000; // an answer read longer ago than this is asked for once more
const AGAIN_MS = 1_500; // how long Upoch gets to read a fresh one before the second ask
const API_MAX_BYTES = 200_000;
const MAX_AGENTS = 1_000; // 54 on Dec 20, 2026. Past this, the newest agents are left out until this is raised
const AGENTS_SHOWN = 5; // an owner can have many agents: this many are shown in full, the rest counted

export const ABOUT =
  "Upoch Verified is Upoch's own rule: the agent is active, made a checkpoint in the last 7 days and has at least one guardian who can approve a recovery. " +
  "Verified can change from week to week, so each agent says when it was read (as_of). " +
  "Upoch Score is out of 100, from public facts on the chain. Neither is an audit, a security review or an endorsement. " +
  "An owner registered the agent itself or accepted its transfer; an agent key was named by the agent's owner.";
export const SOURCE = `Upoch (upoch.tech). Roles are read from Upoch's contract on Robinhood Chain (${EPOCH}); the name, Verified and Score from Upoch's public API.`;

const epochAbi = parseAbi([
  "struct Policy { uint8 guardianThreshold; bool ownerApprovalRequired; uint32 ownerFallbackDelay; uint32 timelock; uint32 approvalWindow; uint32 executionWindow; }",
  "struct Workflow { address owner; address pendingOwner; uint8 status; Policy policy; uint64 checkpointCount; uint64 headSequence; bytes32 headHash; uint256 activeProposalId; string metadataURI; }",
  "function workflowCount() view returns (uint256)",
  "function getWorkflow(uint256 workflowId) view returns (Workflow)",
  "function getExecutors(uint256 workflowId) view returns (address[])",
]);

const within = (ms, promise) => {
  let timer;
  return Promise.race([promise, new Promise((r) => (timer = setTimeout(() => r(UNKNOWN), ms)))]).finally(() => clearTimeout(timer));
};
const isAddress = (a) => typeof a === "string" && /^0x[0-9a-fA-F]{40}$/.test(a) && !/^0x0{40}$/.test(a);

/**
 * The roles from the contract's own reads: { byAddress: Map(address -> [{ id, roles }]), agents: Map(id -> { active,
 * checkpoints }) }. `workflows[i]` and `executors[i]` are what getWorkflow and getExecutors gave for agent i + 1, or
 * null when that read failed (the agent is then left out). No network.
 */
export function rolesFromReads(workflows, executors) {
  const byAddress = new Map();
  const agents = new Map();
  const add = (address, id, role) => {
    if (!isAddress(address)) return;
    const key = address.toLowerCase();
    const list = byAddress.get(key) ?? [];
    const entry = list.find((x) => x.id === id);
    if (entry) entry.roles.includes(role) || entry.roles.push(role);
    else list.push({ id, roles: [role] });
    byAddress.set(key, list);
  };
  workflows.forEach((w, i) => {
    const id = i + 1;
    if (!w || !Array.isArray(executors[i])) return;
    agents.set(id, { active: Number(w.status) === 0, checkpoints: Number(w.checkpointCount) });
    add(w.owner, id, "owner");
    for (const key of executors[i]) add(key, id, "agent_key");
  });
  return { byAddress, agents };
}

/** Every agent's owner and keys, in a few calls to the chain. Throws when the chain can't be read. */
export async function loadRoles(client = rh) {
  const count = Number(await client.readContract({ address: EPOCH, abi: epochAbi, functionName: "workflowCount" }));
  if (!Number.isInteger(count) || count < 0) throw new Error("Upoch's contract gave no agent count");
  if (count > MAX_AGENTS) console.error(`upoch: ${count} agents, only the first ${MAX_AGENTS} are read`);
  const ids = Array.from({ length: Math.min(count, MAX_AGENTS) }, (_, i) => BigInt(i + 1));
  const call = (functionName) => (id) => ({ address: EPOCH, abi: epochAbi, functionName, args: [id] });
  const results = ids.length
    ? await client.multicall({ contracts: [...ids.map(call("getWorkflow")), ...ids.map(call("getExecutors"))], multicallAddress: MULTICALL3, allowFailure: true, batchSize: 4_096 })
    : [];
  const value = (r) => (r?.status === "success" ? r.result : null);
  return { at: Date.now(), count, ...rolesFromReads(results.slice(0, ids.length).map(value), results.slice(ids.length).map(value)) };
}

let roles = null; // { at, count, byAddress, agents }
let lastTry = 0;
let pending = null;

/** The roles, read at most every 10 minutes, or null when they have never been read. Never throws. */
export async function upochRoles() {
  const now = Date.now();
  if (roles && now - roles.at < ROLES_MS) return roles;
  if (now - lastTry < RETRY_MS) return roles;
  if (!pending) {
    lastTry = now;
    pending = loadRoles()
      .then((fresh) => (roles = fresh))
      .catch((e) => {
        // shortMessage leaves out the RPC address, which carries our provider key.
        console.error("upoch roles:", e?.shortMessage ?? e?.name ?? "error");
        return roles;
      })
      .finally(() => (pending = null));
  }
  return pending;
}

// The agent's name is its owner's text: one line, no control or direction characters, at most 80 characters.
const cleanName = (name) => {
  if (typeof name !== "string") return null;
  const s = name.normalize("NFKC").replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 80);
  return s || null;
};

/** When Upoch read the chain for an answer, in milliseconds, or null when it doesn't say. */
const readTime = (j) => {
  const t = Number(j?.readAt) * 1000;
  return typeof j?.readAt === "number" && Number.isFinite(t) && t > 0 ? t : null;
};

/**
 * One agent's status from Upoch's two answers (the parsed JSON of /api/verified/<id> and /api/score/<id>, or null for
 * one that didn't arrive). Only what has the expected shape is used; the rest is "unknown". `as_of` is when Upoch read
 * the chain for its answer (its `readAt`), however long ago, or `now`, when we asked, if it gave no time or one ahead
 * of ours. Verified needs a checkpoint in the last 7 days, so it can change from week to week (Upoch's ask, Dec 20,
 * 2026). No network.
 */
export function statusFromApi(id, verified, score, now = Date.now()) {
  const about = (j) => (j && typeof j === "object" && Number(j.workflowId) === id ? j : null);
  const v = about(verified);
  const s = about(score);
  const sc = s?.score;
  const total = Number(sc?.total);
  const max = Number(sc?.max);
  const last = Number(v?.record?.lastCheckpointAt);
  const read = readTime(v ?? s);
  return {
    name: v || s ? cleanName((v ?? s).name) : UNKNOWN,
    verified: v && typeof v.verified === "boolean" ? v.verified : UNKNOWN,
    score:
      sc && Number.isFinite(total) && Number.isFinite(max) && max > 0 && total >= 0 && total <= max
        ? { total, max, grade: typeof sc.grade === "string" && /^[A-F][+-]?$/.test(sc.grade) ? sc.grade : null }
        : UNKNOWN,
    last_checkpoint: !v ? UNKNOWN : Number.isFinite(last) && last > 0 ? new Date(last * 1000).toISOString() : null,
    as_of: !v && !s ? UNKNOWN : new Date(read !== null && read <= now + 60_000 ? read : now).toISOString(),
  };
}

async function apiJson(path) {
  try {
    const res = await fetch(`${API}/${path}`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(API_TIMEOUT_MS) });
    if (!res.ok) return null;
    const text = await res.text();
    return text.length > API_MAX_BYTES ? null : JSON.parse(text);
  } catch {
    return null;
  }
}

const statuses = new Map(); // id -> { until, value }

/** Whether an answer was read too long ago to pass on without asking again. An answer with no read time isn't. */
export const isStale = (j, now = Date.now()) => readTime(j) !== null && now - readTime(j) > STALE_MS;
/** The answer read last, of two for the same agent. One that didn't arrive loses. */
export const newer = (a, b) => (!b ? a : !a ? b : (readTime(b) ?? 0) > (readTime(a) ?? 0) ? b : a);

/**
 * One agent's status from Upoch's API, kept 5 minutes (30 seconds when part of it didn't arrive or is still old). Never
 * throws. Upoch hands out its last stored answer while it reads a fresh one, so the first ask about a quiet agent can be
 * old (44 minutes, seen Dec 20, 2026). An answer older than 15 minutes is asked for once more, 1.5 s later, and the
 * newer of the two is used. `get` and `wait` are replaced in tests.
 */
export async function upochStatus(id, { get = apiJson, wait = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const hit = statuses.get(id);
  if (hit && Date.now() < hit.until) return hit.value;
  const ask = () => Promise.all([get(`verified/${id}`), get(`score/${id}`)]);
  let [verified, score] = await ask();
  if (isStale(verified) || isStale(score)) {
    await wait(AGAIN_MS);
    const again = await ask();
    [verified, score] = [newer(verified, again[0]), newer(score, again[1])];
  }
  const value = statusFromApi(id, verified, score);
  const settled = verified && score && !isStale(verified) && !isStale(score);
  if (statuses.size > 5_000) statuses.clear();
  statuses.set(id, { until: Date.now() + (settled ? STATUS_MS : STATUS_RETRY_MS), value });
  return value;
}

const UNKNOWN_STATUS = { name: UNKNOWN, verified: UNKNOWN, score: UNKNOWN, last_checkpoint: UNKNOWN, as_of: UNKNOWN };

/**
 * The Upoch block of a profile, from an address's roles (`list`, as rolesFromReads keeps them), what the chain says of
 * each agent (`agents`) and each shown agent's status (`statusOf(id)`). Null when the address has no role. `owner_of`
 * and `key_of` count every agent the address has that role in, shown or not. No network.
 */
export function upochBlock(list, agents, statusOf) {
  if (!list?.length) return null;
  const sorted = [...list].sort((a, b) => a.id - b.id);
  const shown = sorted.slice(0, AGENTS_SHOWN).map(({ id, roles: r }) => {
    const chain = agents.get(id);
    return {
      id,
      roles: [...r].sort((a, b) => (a === "owner" ? -1 : b === "owner" ? 1 : 0)),
      active: chain ? chain.active : UNKNOWN,
      checkpoints: chain ? chain.checkpoints : UNKNOWN,
      ...(statusOf(id) ?? UNKNOWN_STATUS),
      page: `https://upoch.tech/verified/${id}`,
    };
  });
  const count = (role) => sorted.filter((x) => x.roles.includes(role)).length;
  return { agents: shown, more: sorted.length - shown.length, owner_of: count("owner"), key_of: count("agent_key"), about: ABOUT, source: SOURCE };
}

/**
 * The Upoch block for an address on Robinhood Chain: null when it's no agent's owner or key, "unknown" when Upoch's
 * contract couldn't be read in time. An agent whose status didn't arrive keeps its role, with "unknown" fields.
 */
export async function upochFor(address, { rolesOf = upochRoles, statusOf = upochStatus } = {}) {
  const index = await within(ROLES_WAIT_MS, rolesOf().catch(() => null));
  if (!index || index === UNKNOWN) return UNKNOWN;
  const list = index.byAddress.get(address);
  if (!list) return null;
  const ids = [...list].sort((a, b) => a.id - b.id).slice(0, AGENTS_SHOWN).map((x) => x.id);
  // Time for one ask, and a second one when the first answer was old.
  const got = new Map(await Promise.all(ids.map(async (id) => [id, await within(API_TIMEOUT_MS + AGAIN_MS, statusOf(id).catch(() => UNKNOWN))])));
  return upochBlock(list, index.agents, (id) => (got.get(id) === UNKNOWN ? null : got.get(id)));
}

/** For tests: replace the roles kept in memory. */
export function setUpochRolesForTest(value) {
  roles = value ? { at: Date.now(), ...value } : null;
  lastTry = 0;
  statuses.clear();
}

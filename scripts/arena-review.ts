// The Arena review (REVIEW in src/lib/arena/arena.ts): the checks behind the fair-play rules, for the desks that can
// take a prize, from the final standings (/api/arena/final) and the explorer (Blockscout PRO, BLOCKSCOUT_KEY). It
// decides nothing. It prints what it found and a REVIEW to start from; a person reads it, checks by hand anything it
// flags, and sets REVIEW.
//
// Usage: BLOCKSCOUT_KEY=… npx tsx scripts/arena-review.ts [--base https://autonomo.fun | --file final.json] [--top 5]
//        [--team 0x…,0x…]   (the team wallets; ARENA_TEAM_WALLETS when not given)
//
// For each desk:
// - Its links: the wallets that sent it its first gas, its first USDG and any Autonomo-token, and the wallets it sent
//   ETH, USDG or Autonomo-tokens to, from the first 100 entries of each explorer list. Contracts (pools, routers, the
//   splitter, the tokens) are left out.
// - Team: the desk or a link in the team list. The prize rules say: not a team wallet, nor linked to one.
// - Clusters: two desks linked directly or through a shared link. A shared link can be an exchange's hot wallet, so its
//   explorer name is printed for a person to judge.
// - Own tokens: for each token with a gain, its creator (the contract's creator and the sender of the creation
//   transaction) and its top 20 holders now, matched against the desk and its links. Liquidity positions aren't read
//   (Uniswap v4 positions sit with the position manager): for a flagged token, check them by hand.

import { readFileSync } from "node:fs";
import { CLUSTER_BLOCK, USDG_ADDRESS, type Review } from "../src/lib/arena/arena";
import { TOKEN } from "../src/lib/constants";

type Line = { token: string; symbol: string | null; pnlUsd: number; countedUsd: number; rule: string | null };
type Row = { place: number; wallet: string; valueUsd: number; prizeRank: number | null; blocks: string[]; lines: Line[] };
type Final = { at: string; reviewed: boolean; rows: Row[] };

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const base = opt("base") ?? "https://autonomo.fun";
const top = Number(opt("top") ?? 5);
const team = new Set((opt("team") ?? process.env.ARENA_TEAM_WALLETS ?? "").split(",").map((a) => a.trim().toLowerCase()).filter((a) => /^0x[0-9a-f]{40}$/.test(a)));
const key = process.env.BLOCKSCOUT_KEY?.trim();
if (!key) throw new Error("Set BLOCKSCOUT_KEY: the explorer's PRO key, as in official-apis/tools/.env.local.");

const EXPLORER = `https://api.blockscout.com/${TOKEN.chainId}`;
const AUTONOMO = TOKEN.address.toLowerCase();
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** One explorer request, retried on a rate limit or a server error. Errors never carry the address (it has the key). */
async function explorer(path: string, query: Record<string, string> = {}): Promise<any> {
  const url = new URL(EXPLORER + path);
  for (const [k, v] of Object.entries({ ...query, apikey: key! })) url.searchParams.set(k, v);
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch(url, { signal: AbortSignal.timeout(20_000) }).catch(() => null);
    if (res?.ok) return res.json();
    if (res && res.status !== 429 && res.status < 500) throw new Error(`the explorer answered ${res.status} for ${path}`);
    await sleep(1500 * (attempt + 1));
  }
  throw new Error(`the explorer didn't answer for ${path}`);
}

type Entry = { from: string; to: string; value: string; contractAddress?: string; isError?: string };
const list = async (action: "txlist" | "txlistinternal" | "tokentx", address: string): Promise<Entry[]> => {
  const d = await explorer("/api", { module: "account", action, address, sort: "asc", page: "1", offset: "100" });
  return Array.isArray(d?.result) ? d.result : [];
};

const info = new Map<string, { contract: boolean; name: string | null }>();
/** Whether an address is a contract, and its name or tag on the explorer, if any. */
async function about(address: string) {
  const a = address.toLowerCase();
  if (!info.has(a)) {
    const d = await explorer(`/api/v2/addresses/${a}`).catch(() => null);
    const tags = Array.isArray(d?.public_tags) ? d.public_tags.map((t: { display_name?: string }) => t.display_name).filter(Boolean) : [];
    info.set(a, { contract: Boolean(d?.is_contract), name: d?.name ?? d?.ens_domain_name ?? (tags.length ? tags.join(", ") : null) });
  }
  return info.get(a)!;
}

/** The wallets a desk is linked to by funding, each with why. Contracts are left out. */
async function linksOf(wallet: string) {
  const w = wallet.toLowerCase();
  const found = new Map<string, string>();
  const add = (a: string, why: string) => {
    const x = a.toLowerCase();
    if (x === w || x === "0x0000000000000000000000000000000000000000") return;
    found.set(x, found.has(x) ? `${found.get(x)}; ${why}` : why);
  };
  const [plain, internal, tokens] = [await list("txlist", w), await list("txlistinternal", w), await list("tokentx", w)];
  const gasIn = [...plain, ...internal].find((t) => t.to?.toLowerCase() === w && BigInt(t.value || "0") > 0n && t.isError !== "1");
  if (gasIn) add(gasIn.from, "sent it its first gas");
  for (const t of plain) if (t.from?.toLowerCase() === w && t.to && BigInt(t.value || "0") > 0n) add(t.to, "it sent ETH to");
  const usdgIn = tokens.find((t) => t.contractAddress?.toLowerCase() === USDG_ADDRESS && t.to?.toLowerCase() === w);
  if (usdgIn) add(usdgIn.from, "sent it its first USDG");
  for (const t of tokens) {
    const token = t.contractAddress?.toLowerCase();
    if (token !== AUTONOMO && token !== USDG_ADDRESS) continue;
    const name = token === AUTONOMO ? "Autonomo-tokens" : "USDG";
    if (token === AUTONOMO && t.to?.toLowerCase() === w) add(t.from, "sent it Autonomo-tokens");
    if (t.from?.toLowerCase() === w) add(t.to, `it sent ${name} to`);
  }
  for (const a of [...found.keys()]) if ((await about(a)).contract) found.delete(a);
  return found;
}

/** A token's creators and its top 20 holders now. */
async function tokenFacts(token: string) {
  const d = await explorer(`/api/v2/addresses/${token}`).catch(() => null);
  const creators = new Set<string>();
  if (d?.creator_address_hash) creators.add(String(d.creator_address_hash).toLowerCase());
  if (d?.creation_transaction_hash) {
    const tx = await explorer(`/api/v2/transactions/${d.creation_transaction_hash}`).catch(() => null);
    if (tx?.from?.hash) creators.add(String(tx.from.hash).toLowerCase());
  }
  const h = await explorer(`/api/v2/tokens/${token}/holders`).catch(() => null);
  const holders: string[] = Array.isArray(h?.items) ? h.items.slice(0, 20).map((i: { address: { hash: string } }) => i.address.hash.toLowerCase()) : [];
  return { creators, holders };
}

const final: Final = opt("file")
  ? JSON.parse(readFileSync(opt("file")!, "utf8"))
  : await fetch(`${base}/api/arena/final`).then(async (r) => {
      if (!r.ok) throw new Error(`${base}/api/arena/final answered ${r.status}: ${(await r.text()).slice(0, 200)}`);
      return r.json();
    });

// The desks that can take a prize once the review is applied: nothing blocks them but the review's own decisions.
const ruleBlocks = (r: Row) => r.blocks.filter((b) => b !== CLUSTER_BLOCK && !b.startsWith("Disqualified: "));
const desks = final.rows.filter((r) => ruleBlocks(r).length === 0).slice(0, top);

const out: string[] = [];
const say = (s = "") => out.push(s);
say(`# Arena review, ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC`);
say();
say(`Final standings read at ${final.at} (${opt("file") ?? `${base}/api/arena/final`}). ${desks.length} of ${final.rows.length} desks can take a prize; checked: ${desks.map((d) => short(d.wallet)).join(", ") || "none"}.`);
say(`Team wallets given: ${team.size}.`);

const linked = new Map<string, Map<string, string>>();
const review: Review = { done: false, ownTokens: {}, clusters: [], disqualified: {} };

for (const d of desks) {
  const w = d.wallet.toLowerCase();
  const links = await linksOf(w);
  linked.set(w, links);
  say();
  say(`## ${d.place}. ${w}: $${d.valueUsd.toFixed(2)}${d.prizeRank ? `, in line for prize ${d.prizeRank}` : ""}`);
  say();
  say(`Links by funding (wallets, not contracts): ${links.size || "none"}`);
  for (const [a, why] of links) say(`- ${a}: ${why}${info.get(a)?.name ? ` (named on the explorer: ${info.get(a)!.name})` : ""}`);
  const teamHits = [w, ...links.keys()].filter((a) => team.has(a));
  say();
  say(teamHits.length ? `**Team:** linked to team wallet ${teamHits.join(", ")}. Suggested: disqualified, "Linked to a team wallet by funding."` : "Team: no link to a team wallet given.");
  if (teamHits.length) review.disqualified[w] = "Linked to a team wallet by funding.";

  const mine = new Set([w, ...links.keys()]);
  const gains = d.lines.filter((l) => l.pnlUsd > 0);
  say();
  say(`Own tokens: ${gains.length} ${gains.length === 1 ? "token" : "tokens"} with a gain to check.`);
  for (const l of gains) {
    const facts = await tokenFacts(l.token);
    const created = [...facts.creators].filter((c) => mine.has(c));
    const held = facts.holders.map((h, i) => [h, i + 1] as const).filter(([h]) => mine.has(h));
    const own = created.length > 0 || held.length > 0;
    const name = l.symbol ?? short(l.token);
    const found = [
      created.length ? `created by ${created.join(", ")}` : null,
      held.length ? `top-20 holder: ${held.map(([h, n]) => `${h} (#${n})`).join(", ")}` : null,
    ].filter(Boolean);
    say(`- ${own ? "**OWN** " : ""}${name} ${l.token}: +$${l.pnlUsd.toFixed(2)} (counted $${l.countedUsd.toFixed(2)}). ${own ? found.join("; ") : `Creators ${[...facts.creators].map(short).join(", ") || "unknown"}; no link among the top ${facts.holders.length} holders.`}`);
    if (own) (review.ownTokens[w] ??= []).push(l.token.toLowerCase());
  }
  if (gains.length) say("  Liquidity positions aren't read here: check them by hand for any token above that matters to the ranking.");
}

// Clusters: desks linked directly or sharing a link.
const parent = new Map(desks.map((d) => [d.wallet.toLowerCase(), d.wallet.toLowerCase()]));
const find = (a: string): string => (parent.get(a) === a ? a : find(parent.get(a)!));
const why: string[] = [];
const ws = [...linked.keys()];
for (let i = 0; i < ws.length; i++) {
  for (let j = i + 1; j < ws.length; j++) {
    const [a, b] = [ws[i], ws[j]];
    const direct = linked.get(a)!.has(b) || linked.get(b)!.has(a);
    const shared = [...linked.get(a)!.keys()].filter((x) => linked.get(b)!.has(x));
    if (!direct && !shared.length) continue;
    parent.set(find(b), find(a));
    why.push(`- ${short(a)} and ${short(b)}: ${direct ? "linked directly" : ""}${direct && shared.length ? "; " : ""}${shared.length ? `shared ${shared.map((x) => `${x}${info.get(x)?.name ? ` (${info.get(x)!.name})` : ""}`).join(", ")}` : ""}`);
  }
}
const groups = new Map<string, string[]>();
for (const w of ws) groups.set(find(w), [...(groups.get(find(w)) ?? []), w]);
review.clusters = [...groups.values()].filter((g) => g.length > 1);
say();
say("## Clusters");
say();
say(why.length ? why.join("\n") : "No two desks checked are linked by funding.");
if (why.length) say("A shared link named as an exchange is no link between people: drop that cluster from REVIEW.");

say();
say("## REVIEW to start from (src/lib/arena/arena.ts)");
say();
say("Nothing here is decided: check every entry, add any disqualification with its reason, then set done: true.");
say();
say("```ts");
say(`export const REVIEW: Review = ${JSON.stringify(review, null, 2)};`);
say("```");
console.log(out.join("\n"));

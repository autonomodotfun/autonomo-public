import { holderList, midnightBlocks, type HolderChain, type HolderList } from "@/lib/private/holder-list";
import { AVERAGE_DAYS, dayAt, dayOpen, HOLDER_LIST, publicValues, weekOpen, type HolderApi, type HolderAsk, type HolderCall, type HolderHome } from "@/lib/private/holder-rules";
import type { DeskAnswer, DeskDeps } from "@/lib/private/line-desk";

// The desk's part in holders' calls: works out each day's list of holders, checks proofs against it, and hands the
// questions to the site. It never learns which holder is asking, and couldn't say.

const said = (status: number, error: string, message: string): DeskAnswer => ({ status, credits: "kept", type: "application/json", text: JSON.stringify({ error, message }) });

export function holderDesk(a: {
  home: HolderHome;
  decimals: number;
  chain: HolderChain;
  /** Every address that can have held the token at or after a block (holder-seek.ts). */
  seek: (fromBlock: number) => Promise<Iterable<string>>;
  verify: (proof: string, values: bigint[]) => Promise<boolean>;
  forward: (ask: HolderAsk) => Promise<DeskAnswer>;
  now?: () => number;
}) {
  const unix = () => Math.floor((a.now?.() ?? Date.now()) / 1000);
  const blocks = new Map<number, number>();
  const lists = new Map<number, HolderList>();
  let apis: HolderApi[] = [];
  let text: string | null = null;

  function write() {
    const day = Math.max(...lists.keys());
    const l = lists.get(day);
    // Not without the APIs: a holder's program keeps what it gets for the whole day.
    if (!l || !apis.length) return;
    const midnights = Array.from({ length: AVERAGE_DAYS }, (_, i) => blocks.get(day - AVERAGE_DAYS + 1 + i));
    text = JSON.stringify({ v: HOLDER_LIST, day, root: String(l.root), midnights, holders: l.enough, apis });
  }

  let working: Promise<boolean> | null = null;
  /** Works out today's list if it isn't there yet. Says whether it made one. */
  function refresh() {
    return (working ??= (async () => {
      const day = dayAt(unix());
      if (lists.has(day)) return false;
      const [first] = await midnightBlocks(a.chain, day, blocks);
      const list = await holderList({ chain: a.chain, day, decimals: a.decimals, candidates: await a.seek(first), blocks });
      lists.set(day, list);
      for (const d of lists.keys()) if (d < day - 1) lists.delete(d);
      for (const d of blocks.keys()) if (d < day - AVERAGE_DAYS) blocks.delete(d);
      write();
      return true;
    })().finally(() => (working = null)));
  }

  const holders: NonNullable<DeskDeps["holders"]> = {
    list: () => text,
    late: (call) => {
      if (!weekOpen(call.week, unix())) return said(409, "week_over", "That week's calls are over. Take one of this week's.");
      if (!dayOpen(call.day, unix()) || !lists.has(call.day)) return said(409, "list_old", "That list of holders is out of date. Read the new one.");
      return null;
    },
    holds: (call) => {
      const list = lists.get(call.day);
      if (!list?.holders.length) return Promise.resolve(false);
      const question = { api: call.api, path: call.path, query: call.query };
      return a.verify(call.proof, publicValues({ home: a.home, root: list.root, week: call.week, question, tags: call.tags }));
    },
    forward: a.forward,
  };
  return {
    holders,
    refresh,
    /** The APIs to tell holders about. */
    offer(list: HolderApi[]) {
      if (!list.length) return;
      apis = list;
      if (lists.size) write();
    },
    latest: () => (lists.size ? lists.get(Math.max(...lists.keys()))! : null),
  };
}

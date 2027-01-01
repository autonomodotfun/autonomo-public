import type { Hex } from "viem";

// Where the desk gets the addresses to look at: Blockscout, with the key the tools already use. Whoever holds some now, and
// whoever moved some since the first midnight: together, everyone who can have held any at one of the seven. It doesn't
// have to be trusted: a list that leaves someone out doesn't add up to the supply (holder-list.ts).

const SITE = "https://api.blockscout.com";
const PAGE = 1_000;
/** Blockscout serves ten pages of transfers for one range. */
const PAGES = 10;
const MAX_READS = 400;

export function holderSeek(a: { key: string; chainId: number; token: Hex; fetch?: typeof fetch; waitMs?: number }) {
  const get = a.fetch ?? fetch;
  // The client name is the one Blockscout's docs are tested with: it turns away some others.
  async function read(path: string, query: Record<string, string>): Promise<Record<string, unknown>> {
    const url = new URL(`${SITE}/${a.chainId}${path}`);
    for (const [k, v] of Object.entries({ ...query, apikey: a.key })) url.searchParams.set(k, v);
    for (let i = 0; ; i++) {
      await new Promise((go) => setTimeout(go, a.waitMs ?? 220));
      const res = await get(url, { headers: { accept: "application/json", "user-agent": "curl/8.5.0" }, signal: AbortSignal.timeout(30_000) }).catch(() => null);
      if (res?.ok) return (await res.json()) as Record<string, unknown>;
      // Never the address itself: the key is in it.
      if (i >= 4) throw new Error(`Blockscout answers ${res?.status ?? "nothing"}`);
      await new Promise((go) => setTimeout(go, (a.waitMs ?? 500) * 2 ** i));
    }
  }

  /** Every address that can have held the token at or after `fromBlock`. */
  return async (fromBlock: number): Promise<Set<string>> => {
    const found = new Set<string>();
    let next: Record<string, string> | null = {};
    for (let i = 0; next; i++) {
      if (i >= MAX_READS) throw new Error("too many holders to read");
      const page = await read(`/api/v2/tokens/${a.token}/holders`, next);
      for (const h of page.items as { address: { hash: string } }[]) found.add(h.address.hash.toLowerCase());
      const more = page.next_page_params as Record<string, unknown> | null;
      next = more ? Object.fromEntries(Object.entries(more).map(([k, v]) => [k, String(v)])) : null;
    }
    let from = fromBlock;
    for (let i = 0; ; i++) {
      if (i >= MAX_READS) throw new Error("too many transfers to read");
      let last = 0;
      let full = false;
      for (let n = 1; n <= PAGES; n++) {
        const r = (await read("/api", { module: "account", action: "tokentx", contractaddress: a.token, startblock: String(from), sort: "asc", page: String(n), offset: String(PAGE) })).result;
        const rows = Array.isArray(r) ? (r as { from: string; to: string; blockNumber: string }[]) : [];
        for (const t of rows) {
          found.add(t.from.toLowerCase()).add(t.to.toLowerCase());
          last = Math.max(last, Number(t.blockNumber));
        }
        full = rows.length === PAGE;
        if (!full) break;
      }
      if (!full) return found;
      // The next range starts in the last block again: its other transfers may be on the next page.
      if (last <= from) throw new Error("one block holds more transfers than can be read");
      from = last;
    }
  };
}

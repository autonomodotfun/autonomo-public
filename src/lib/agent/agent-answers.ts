import { createPublicClient, erc20Abi, formatUnits, http } from "viem";
import { TOKEN } from "@/lib/constants";
import { USDG } from "@/lib/payments/payments";

// What the model reads of each API's answer. The full answers are for programs: they carry every row, id and link, and
// the model pays for all of it on every later turn. So long lists are cut, with a count of what was left out, and what
// matters most comes first, because an answer that is still too long loses its end.

type Row = Record<string, unknown>;
const isRow = (v: unknown): v is Row => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const rows = (v: unknown): Row[] => (Array.isArray(v) ? v.filter(isRow) : []);

/** A copy without the named fields, at any depth. */
function without(v: unknown, fields: Set<string>): unknown {
  if (Array.isArray(v)) return v.map((x) => without(x, fields));
  if (!isRow(v)) return v;
  return Object.fromEntries(Object.entries(v).flatMap(([k, x]) => (fields.has(k) ? [] : [[k, without(x, fields)]])));
}

// A little under where the agent cuts an answer off (8,000 characters, agent-ai.ts).
const FITS = 7_500;

/** A copy with every list, at any depth, cut to `keep` rows and a count of the rest beside it. */
function capped(v: unknown, keep: number): unknown {
  if (Array.isArray(v)) return v.slice(0, keep).map((x) => capped(x, keep));
  if (!isRow(v)) return v;
  const out: Row = {};
  const counts: Row = {};
  for (const [k, x] of Object.entries(v)) {
    out[k] = capped(x, keep);
    if (!Array.isArray(x) || x.length <= keep) continue;
    const before = v[`${k}NotShown`];
    counts[`${k}NotShown`] = x.length - keep + (typeof before === "number" ? before : 0);
  }
  return { ...out, ...counts };
}

/** Cuts the longest lists first, and only as far as the answer needs to fit. */
function fitted(v: unknown): unknown {
  let out = v;
  for (const keep of [10, 6, 4, 3, 2, 1]) {
    if (JSON.stringify(out).length <= FITS) break;
    out = capped(out, keep);
  }
  return out;
}

/**
 * Shortens an answer: `first` names what the model must see even if the rest is cut off, `lists` how many rows each
 * list keeps ("holders.top"), and `drop` the fields it has no use for. An error or a plain text passes through.
 */
export function shorten({ first = [], lists = {}, drop = [] }: { first?: string[]; lists?: Record<string, number>; drop?: string[] }) {
  const fields = new Set(drop);
  return (data: unknown): unknown => {
    if (!isRow(data) || "error" in data) return data;
    const d = without(data, fields) as Row;
    for (const [path, keep] of Object.entries(lists)) {
      const keys = path.split(".");
      const name = keys.pop()!;
      const at = keys.reduce<unknown>((v, k) => (isRow(v) ? v[k] : undefined), d);
      if (!isRow(at) || !Array.isArray(at[name])) continue;
      const list = at[name] as unknown[];
      if (list.length <= keep) continue;
      at[name] = list.slice(0, keep);
      at[`${name}NotShown`] = list.length - keep;
    }
    return fitted({ ...Object.fromEntries(first.flatMap((k) => (k in d ? [[k, d[k]]] : []))), ...d });
  };
}

const CANDLES_SHOWN = 48;
const INDICATOR_VALUES_SHOWN = 12;

/** Candles as plain rows, the newest ones only, with the high, low and change over all that were read. */
export function chartForModel(data: unknown) {
  if (!isRow(data) || !Array.isArray(data.candles)) return data;
  const candles = rows(data.candles);
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const all = (k: string) => candles.flatMap((c) => num(c[k]) ?? []);
  const [open, close] = [num(candles[0]?.open), num(candles.at(-1)?.close)];
  const { candles: _, indicators, ...rest } = data;
  return {
    ...rest,
    over_all_candles: {
      count: candles.length,
      from: candles[0]?.time ?? null,
      to: candles.at(-1)?.time ?? null,
      high: all("high").length ? Math.max(...all("high")) : null,
      low: all("low").length ? Math.min(...all("low")) : null,
      change_pct: open && close !== null ? Number(((close / open - 1) * 100).toFixed(2)) : null,
      volume_usd: Number(all("volume_usd").reduce((a, b) => a + b, 0).toFixed(2)),
    },
    columns: ["time", "open", "high", "low", "close", "volume_usd", "trades"],
    newest_candles: candles.slice(-CANDLES_SHOWN).map((c) => [c.time, c.open, c.high, c.low, c.close, c.volume_usd, c.trades]),
    ...(isRow(indicators)
      ? { indicators_newest_values: Object.fromEntries(Object.entries(indicators).map(([k, v]) => [k, Array.isArray(v) ? v.slice(-INDICATOR_VALUES_SHOWN) : v])) }
      : {}),
  };
}

const STORIES_SHOWN = 8;
const STORY_TEXT_SHOWN = 500;

/** The newest stories, with their long texts cut. The list is wherever the newsroom's answer puts it. */
export function newsForModel(data: unknown) {
  const list = Array.isArray(data) ? data : isRow(data) ? Object.values(data).find((v) => Array.isArray(v) && v.some(isRow)) : null;
  if (!Array.isArray(list)) return data;
  const cut = (v: unknown) => (typeof v === "string" && v.length > STORY_TEXT_SHOWN ? `${v.slice(0, STORY_TEXT_SHOWN)}…` : v);
  return {
    stories: rows(list)
      .slice(0, STORIES_SHOWN)
      .map((s) => Object.fromEntries(Object.entries(s).map(([k, v]) => [k, cut(v)]))),
    storiesNotShown: Math.max(0, list.length - STORIES_SHOWN),
  };
}

const GPU_OFFERS_SHOWN = 6;

/**
 * Latens uses its own default for a model or a setting it doesn't take, without saying so. The agent is told which, or
 * it would give another model's numbers as the answer.
 */
export function gpuSizeForModel(data: unknown, input: Row) {
  if (!isRow(data) || !isRow(data.vram_breakdown)) return data;
  const used = isRow(data.input) ? data.input : {};
  const offers = rows(data.matches);
  const workload = { inference: "inference", lora: "lora_finetune", finetune: "full_finetune" }[String(input.mode)];
  const changed = (
    [
      ["model", input.model, used.presetId],
      ["quantization", input.quant, used.quantization],
      ["workload", workload, used.workload],
      ["context length", input.context, used.contextTokens],
      ["hours", input.hours, used.durationHours],
    ] as const
  ).filter(([, asked, got]) => asked !== undefined && asked !== got);
  return {
    ...(changed.length
      ? { warning: `Latens didn't use everything it was asked for: ${changed.map(([what, asked, got]) => `${what} ${String(asked)} became ${String(got)}`).join(", ")}. The numbers are for what it used, so say so.` }
      : {}),
    sized_for: used,
    vram_breakdown: data.vram_breakdown,
    offers: offers.slice(0, GPU_OFFERS_SHOWN).map((o) => ({
      provider: o.provider_display_name,
      gpu: o.gpu_model,
      gpus: o.required_gpu_count,
      vram_per_gpu_gb: o.vram_per_gpu_gb,
      region: o.region,
      usd_per_hour: o.hourly_compute_usd,
      usd_total: o.usdg_total_usd,
    })),
    offersNotShown: Math.max(0, offers.length - GPU_OFFERS_SHOWN),
    offers_read_at: isRow(data.market_snapshot) ? data.market_snapshot.synced_at : null,
  };
}

// ---------- amounts of any token, for the two swap quotes, which count in a token's smallest unit ----------

/** How swap APIs write ETH as a token. */
export const ETH_AS_TOKEN = "ETH";
const FIXED: Record<string, number> = { [ETH_AS_TOKEN.toLowerCase()]: 18, [USDG.address.toLowerCase()]: USDG.decimals, [TOKEN.address.toLowerCase()]: 18 };
const read = new Map<string, number>();

/** A Robinhood Chain token's decimals, read from the token itself. Throws when they can't be read, so no amount is guessed. */
export async function decimalsOf(token: string): Promise<number> {
  const key = token.toLowerCase();
  const seen = FIXED[key] ?? read.get(key);
  if (seen !== undefined) return seen;
  // Server-side only: a private RPC's address holds its key.
  const pub = createPublicClient({ transport: http(process.env.ROBINHOOD_RPC_URL?.trim() || TOKEN.rpcUrl, { timeout: 5_000, retryCount: 1 }) });
  const decimals = Number(await pub.readContract({ address: key as `0x${string}`, abi: erc20Abi, functionName: "decimals" }));
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 36) throw new Error("decimals out of range");
  if (read.size > 2_000) read.clear();
  read.set(key, decimals);
  return decimals;
}

/** A swap quote with what comes out also written in whole tokens, since the model can't know the token's decimals. */
export const swapForModel = (fields: [from: string, to: string][], decimalsFor: (token: string) => Promise<number> = decimalsOf) => async (data: unknown, input: Row) => {
  const d = shorten({ first: ["verdict", "flags"], drop: ["quote_id", "next", "tx", "transaction", "calldata", "data"] })(data);
  if (!isRow(d) || "error" in d) return d;
  const decimals = await decimalsFor(String(input.token_out)).catch(() => null);
  if (decimals === null) return { amounts_note: "Amounts out are in the token's smallest unit, and its decimals couldn't be read: don't state them as whole tokens.", ...d };
  // The amounts sit at the top or one level down, whichever way the API nests its quote.
  const levels = [d, ...Object.values(d).filter(isRow)];
  const whole = fields.flatMap(([from, to]) => {
    const raw = levels.map((l) => l[from]).find((v) => /^\d+$/.test(String(v ?? "")));
    return raw === undefined ? [] : [[to, formatUnits(BigInt(String(raw)), decimals)]];
  });
  return { ...Object.fromEntries(whole), ...d };
};

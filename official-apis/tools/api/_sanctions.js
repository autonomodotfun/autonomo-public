// OFAC's sanctions list, read for the EVM addresses it names. Used by Wallet Check (api/wallet-check.js).
//
// Source: the U.S. Treasury's Office of Foreign Assets Control (OFAC), Specially Designated Nationals list, downloaded from
// its Sanctions List Service (SLS). OFAC publishes it for public use in several formats, free and without a key. The
// digital currency addresses sit in the remarks of each entry ("Digital Currency Address - ETH 0x…;"), and remarks over
// 1,000 characters spill over into SDN_COMMENTS.CSV, so both files are read and joined by entry number. Lists with many
// addresses (exchanges, laundering services) are the ones that spill over, so reading SDN.CSV alone misses addresses.
//
// An address is the same 20 bytes on every EVM chain, so an address OFAC lists under ETH, USDT, USDC, ARB or BSC is
// checked on Robinhood Chain and Base alike. OFAC says its address listings are not likely to be exhaustive: not listed
// is never "clean".
//
// Read at most every 12 hours. A failed read keeps the last good copy for up to 7 days, marked stale; past that, or when
// it has never been read, sanctionsList() returns null and Wallet Check answers 503.

const BASE_URL = "https://sanctionslistservice.ofac.treas.gov/api/PublicationPreview/exports";
const FRESH_MS = 12 * 3_600_000;
const STALE_MS = 7 * 86_400_000;
const RETRY_MS = 5 * 60_000;
const TIMEOUT_MS = 20_000;

const listUrl = (file) => `${(process.env.OFAC_LIST_BASE_URL || BASE_URL).replace(/\/$/, "")}/${file}`;

/** RFC 4180 CSV: quoted fields may hold commas, newlines and doubled quotes. Returns an array of rows (arrays). */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.length > 1 || (r[0] ?? "").trim() !== "");
}

// OFAC writes "-0-" for an empty field.
const clean = (v) => {
  const s = String(v ?? "").trim();
  return s === "-0-" ? "" : s;
};

// "Digital Currency Address - ETH 0x…" (OFAC's label, then the currency, then the address). Other chains' addresses
// (XBT, TRX, XMR…) aren't 0x-addresses and are left out.
const DIGITAL = /Digital Currency Address\s*-\s*([A-Z0-9.]+)\s+(0x[0-9a-fA-F]{40})(?![0-9a-fA-F])/g;

/**
 * The EVM addresses on the list: Map(address -> [{ entry, name, type, programs, currencies }]). `sdnCsv` is SDN.CSV
 * (ent_num, SDN_Name, SDN_Type, Program, …, Remarks last) and `commentsCsv` is SDN_COMMENTS.CSV (ent_num, the rest of
 * the remarks). Throws when SDN.CSV isn't the list, so a broken download never reads as "nobody is listed".
 */
export function addressesFromLists(sdnCsv, commentsCsv = "") {
  const rows = parseCsv(sdnCsv);
  if (rows.length < 1000) throw new Error(`SDN.CSV has ${rows.length} rows, too few to be the list`);
  // OFAC cuts the remarks at exactly 1,000 characters, mid-word, and the rest goes on in SDN_COMMENTS.CSV: the two parts
  // are joined as they are, with nothing between and nothing trimmed. Entry 29703 (Dec 2026) is cut inside its label,
  // "…Digital Currency Addres" + "s - ETH 0x8576…", and others between a currency and its address.
  const more = new Map();
  for (const r of parseCsv(commentsCsv)) {
    const id = clean(r[0]);
    if (id) more.set(id, (more.get(id) ?? "") + r.slice(1).join(","));
  }
  const byAddress = new Map();
  for (const r of rows) {
    const entry = clean(r[0]);
    if (!/^\d+$/.test(entry)) continue;
    const own = r[r.length - 1] ?? "";
    const remarks = `${clean(own) ? own : ""}${more.get(entry) ?? ""}`;
    const found = new Map(); // address -> currencies named for it in this entry
    for (const m of remarks.matchAll(DIGITAL)) {
      const a = m[2].toLowerCase();
      if (!found.has(a)) found.set(a, new Set());
      found.get(a).add(m[1]);
    }
    for (const [a, currencies] of found) {
      const item = {
        entry: Number(entry),
        name: clean(r[1]),
        type: clean(r[2]) || "entity",
        // OFAC joins programs as "CYBER2] [DPRK3".
        programs: clean(r[3]).replace(/^\[|\]$/g, "").split(/\]\s*\[/).map((p) => p.trim()).filter(Boolean),
        currencies: [...currencies].sort(),
      };
      if (!byAddress.has(a)) byAddress.set(a, []);
      byAddress.get(a).push(item);
    }
  }
  if (!byAddress.size) throw new Error("no digital currency addresses found in the SDN list");
  return byAddress;
}

let list = null; // { at, byAddress, lastModified }
let lastTry = 0;
let pending = null;

async function download(file) {
  const res = await fetch(listUrl(file), { headers: { accept: "text/csv,*/*" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`OFAC answered ${res.status} for ${file}`);
  return { text: await res.text(), lastModified: res.headers.get("last-modified") };
}

async function load() {
  const [sdn, comments] = await Promise.all([download("SDN.CSV"), download("SDN_COMMENTS.CSV")]);
  return { at: Date.now(), byAddress: addressesFromLists(sdn.text, comments.text), lastModified: sdn.lastModified };
}

/**
 * The list as Wallet Check uses it: { byAddress, readAt, lastModified, stale }, or null when there is no usable copy.
 * Never throws.
 */
export async function sanctionsList() {
  const now = Date.now();
  const view = () =>
    list && now - list.at < STALE_MS
      ? { byAddress: list.byAddress, readAt: new Date(list.at).toISOString(), lastModified: list.lastModified, stale: now - list.at >= FRESH_MS }
      : null;
  if (list && now - list.at < FRESH_MS) return view();
  if (now - lastTry < RETRY_MS) return view();
  if (!pending) {
    lastTry = now;
    pending = load()
      .then((fresh) => (list = fresh))
      .catch((e) => console.error("ofac list:", e.message))
      .finally(() => (pending = null));
  }
  await pending;
  return view();
}

/** What the list says about one address: [] when it isn't on it. */
export const listedAs = (sanctions, address) => sanctions?.byAddress.get(String(address).toLowerCase()) ?? [];

/** For tests: put a list in memory, or clear it. */
export function setSanctionsForTest(byAddress, at = Date.now()) {
  list = byAddress ? { at, byAddress, lastModified: null } : null;
  lastTry = byAddress ? 0 : Date.now();
}

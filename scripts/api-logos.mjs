// Collects the logos the directory shows (src/components/api-logo.tsx): each of the most paid APIs' own icon, from its
// public web page, as a small square picture in src/assets/api-logos. An API without a usable one keeps its letter.
//
//     node scripts/api-logos.mjs [how many APIs, 800 as a rule]
//
// It only adds hosts that have no picture yet. LOOK AT EVERY NEW PICTURE before committing it: they are strangers', and
// some are a hosting company's own icon, a plain square or too dark to see. Put the host of a bad one in REFUSED.
import { existsSync, writeFileSync } from "node:fs";
import sharp from "sharp";

const OUT = "src/assets/api-logos";
const REFUSED = new Set([
  "402scrape.vercel.app",
  "agensi.opendata.best",
  "api.bulkemailvalidation.com",
  "api.immuta.app",
  "api.ishob.com",
  "api.node4all.com",
  "api.sirenic.eu",
  "api.vaults.fyi",
  "clinic.sapthumbprint.com",
  "exhibit402.dylan-caponi.workers.dev",
  "gblin-sentinel.vercel.app",
  "insider-radar-agent.insider-radar-agent.workers.dev",
  "kaisha-api.hp-vladic.workers.dev",
  "kronossignals.com",
  "liquidvision.app",
  "nbdkupglrdfzopydimlt.supabase.co",
  "ngockaka-x402.serveousercontent.com",
  "node-starter--maxujon18.replit.app",
  "onchainpulse.theaslangroupllc.com",
  "palmyr.ai",
  "payload402.edgebytenet.workers.dev",
  "pennyregwatch.com",
  "relay.imagiolabs.com",
  "router.mudko.com",
  "rpc.nodeflare.app",
  "sipiteno.com",
  "stablestudio.dev",
  "tiktok.palmyr.ai",
  "uxus.finance",
  "vet402.com",
  "www.402scrape.app",
  "x402.cloudless.sh",
  "x402.jmthomasofficial.com",
  "x402.presenceoperations.com",
]);

const UA = { "user-agent": "Mozilla/5.0 (compatible; icon-check)" };
const SHARED = /\.(vercel\.app|workers\.dev|pages\.dev|up\.railway\.app|onrender\.com|fly\.dev|netlify\.app|herokuapp\.com|run\.app|web\.app|replit\.app|higgsfield\.app|github\.io|azurewebsites\.net|amazonaws\.com|ondigitalocean\.app|deno\.dev|lovable\.app)$/;

async function get(url, max = 700_000) {
  const r = await fetch(url, { headers: UA, redirect: "follow", signal: AbortSignal.timeout(7000) });
  if (!r.ok || !r.url.startsWith("https://")) throw new Error(String(r.status));
  const b = Buffer.from(await r.arrayBuffer());
  if (b.length > max) throw new Error("too big");
  return { url: r.url, type: r.headers.get("content-type") ?? "", b };
}

/** The largest picture inside an .ico: a PNG as it is, or a 32-bit bitmap turned into raw pixels. */
function fromIco(b) {
  const n = b.readUInt16LE(4), all = [];
  for (let i = 0; i < n; i++) {
    const o = 6 + i * 16;
    all.push({ w: b[o] || 256, size: b.readUInt32LE(o + 8), at: b.readUInt32LE(o + 12) });
  }
  all.sort((a, z) => z.w - a.w);
  for (const e of all) {
    const d = b.subarray(e.at, e.at + e.size);
    if (d.readUInt32BE(0) === 0x89504e47) return { input: d };
    if (d.readUInt32LE(0) !== 40 || d.readUInt16LE(14) !== 32) continue;
    const w = d.readInt32LE(4), h = d.readInt32LE(8) / 2, px = Buffer.alloc(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const s = 40 + ((h - 1 - y) * w + x) * 4, t = (y * w + x) * 4;
      px[t] = d[s + 2]; px[t + 1] = d[s + 1]; px[t + 2] = d[s]; px[t + 3] = d[s + 3];
    }
    return { input: px, raw: { width: w, height: h, channels: 4 } };
  }
  throw new Error("no usable picture in the ico");
}

async function picture(url) {
  const { b } = await get(url);
  const svg = b.subarray(0, 800).toString("utf8").includes("<svg");
  const ico = b.readUInt32LE(0) === 0x00010000;
  const src = ico ? fromIco(b) : { input: b };
  const img = () => sharp(src.input, { ...(src.raw && { raw: src.raw }), ...(svg && { density: 300 }), limitInputPixels: 4_000_000 });
  const m = await img().metadata();
  const side = Math.min(m.width, m.height);
  if (!svg && side < 32) throw new Error("smaller than 32 pixels");
  if (Math.max(m.width, m.height) / side > 1.35) throw new Error("not square");
  const webp = await img().resize(96, 96, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } }).webp({ quality: 88 }).toBuffer();
  // An empty or one-colour picture says nothing: the letter is better.
  const s = await sharp(webp).flatten({ background: "#161618" }).stats();
  if (s.channels.every((c) => c.stdev < 4)) throw new Error("one colour");
  return { webp, side };
}

async function collect(host) {
  const parts = host.split("."), roots = [];
  if (parts.length > 2 && !SHARED.test(host)) roots.push(parts.slice(-2).join("."));
  roots.push(host);
  for (const h of roots) {
    const found = [];
    try {
      const p = await get(`https://${h}/`, 3_000_000);
      if (p.type.includes("html")) for (const [l] of p.b.toString("utf8").matchAll(/<link\b[^>]*>/gi)) {
        const rel = l.match(/\brel=["']?([^"'>]+)/i)?.[1].toLowerCase() ?? "", href = l.match(/\bhref=["']?([^"' >]+)/i)?.[1];
        if (!href || !rel.includes("icon") || rel.includes("mask")) continue;
        const size = Number(l.match(/\bsizes=["']?(\d+)/i)?.[1] ?? 0) || (rel.includes("apple") ? 180 : /\.svg/i.test(href) ? 120 : 40);
        if (!href.startsWith("data:")) found.push([Math.min(size, 256), new URL(href.replaceAll("&amp;", "&"), p.url).href]);
      }
    } catch {}
    found.sort((a, z) => z[0] - a[0]);
    for (const [, u] of [...found.slice(0, 4), [0, `https://${h}/favicon.ico`], [0, `https://${h}/favicon.svg`]]) {
      try {
        const { webp } = await picture(u);
        writeFileSync(`${OUT}/${host}.webp`, webp);
        return u;
      } catch {}
    }
  }
  return null;
}

const wanted = Math.min(Number(process.argv[2]) || 800, 5000);
const hosts = new Set();
for (let page = 1; hosts.size < wanted; page++) {
  const r = await fetch(`https://autonomo.fun/api/v1/projects?sort=payers&category=service&limit=100&page=${page}`);
  if (!r.ok) throw new Error(`the directory answered ${r.status}`);
  const { data } = await r.json();
  if (!data.length) break;
  for (const p of data) if (p.host && p.host !== "autonomo.fun" && hosts.size < wanted) hosts.add(p.host);
}
const todo = [...hosts].filter((h) => !REFUSED.has(h) && !existsSync(`${OUT}/${h}.webp`));
console.log(`${hosts.size} APIs, ${todo.length} without a picture yet`);
let added = 0;
const worker = async () => {
  for (let host; (host = todo.shift()); ) {
    const from = await collect(host).catch(() => null);
    if (from) console.log(`${++added}. ${host}  ${from}`);
  }
};
await Promise.all(Array.from({ length: 16 }, worker));
console.log(`${added} new. Look at each before committing.`);
process.exit(0);

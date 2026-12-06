import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { formatUnits } from "viem";
import { TOKEN } from "@/lib/constants";
import { BURN_BPS, BURN_DEAD, baseSplitterFactory, burnEnabled, burnFactory, buybackBurner, getBurns, getMirror, mirrorPot, previousBurnFactory } from "@/lib/payments/burn";
import { baseCoverage } from "@/lib/gateway/gateway";
import { fmtAutonomo, fmtUsdg, shortAddr } from "@/lib/gateway/gateway-format";
import { Fold, HowItWorks, PageHead, SectionHead } from "@/components/page-head";
import { Receipt } from "@/components/receipt";
import { Term } from "@/components/term";

export const metadata: Metadata = {
  title: "Burn",
  description: `Every ${TOKEN.symbol} burn from paid API calls on Autonomo, with an on-chain receipt for each one.`,
};

const KINDS: Record<string, string> = { buyback: "USDG buyback", payment: `${TOKEN.symbol} payment`, other: "Other" };
const PAID_FROM: Record<string, string> = { buyback: "a USDG buyback", payment: `${TOKEN.symbol} payments`, other: "other" };
/** Paper receipts at the top; the rest are in the table under them. */
const RECEIPTS_ON_PAPER = 8;

function fmtDate(iso: string) {
  return new Date(iso).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" });
}

/** Whole tokens with two decimals, for the big numbers. */
function tokens(atomic: string | null | undefined) {
  const n = Number(formatUnits(BigInt(atomic || "0"), TOKEN.decimals));
  if (n > 0 && n < 0.01) return "< 0.01";
  return n.toLocaleString("en", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export default async function BurnPage() {
  if (!burnEnabled()) notFound();
  const [{ totals, receipts }, mirror] = await Promise.all([getBurns(), getMirror()]);
  const total = (kind: string) => totals.find((t) => t.kind === kind);
  const all = totals.reduce((sum, t) => sum + BigInt(t.burned), 0n).toString();
  const count = totals.reduce((n, t) => n + t.count, 0);
  const burn = BURN_BPS / 100;
  const contracts = [
    { label: "Splitter factory", address: burnFactory() },
    { label: "Previous splitter factory", address: previousBurnFactory() },
    { label: "Buyback and burn", address: buybackBurner() },
    { label: "Mirror burn pot (Base payments)", address: mirrorPot() },
    { label: "Splitter factory on Base", address: baseSplitterFactory(), explorer: "https://basescan.org" },
    { label: "Dead address", address: BURN_DEAD },
  ];

  return (
    <div className="mx-auto max-w-6xl px-4 sm:px-6">
      <PageHead
        label="Burn"
        title="Burned for good"
        action={{ href: "#receipts", label: "See the receipts" }}
        link={{ href: "#contracts", label: "Check the contracts" }}
        live={{ kicker: "Since the first burn", value: tokens(all), note: `${TOKEN.symbol} burned, in ${count.toLocaleString("en")} ${count === 1 ? "receipt" : "receipts"}.` }}
      >
        {burn}% of every paid call burns <Term t="token">{TOKEN.symbol}</Term> for good. Every burn leaves a <Term t="receipt">receipt</Term> anyone can
        check.
      </PageHead>

      <section id="receipts" className="scroll-mt-24 pt-4">
        <SectionHead title="Latest receipts">Each one is a transaction on {TOKEN.chainName} that anyone can open. One can cover several paid calls.</SectionHead>
        {receipts.length === 0 ? (
          <p className="mt-6 rounded-lg border border-dashed border-line px-4 py-3 text-muted">
            No burns yet. A splitter is flushed once it reaches 1,000 {TOKEN.symbol} or 0.10 USDG, or once a day if it holds at least 100
            {TOKEN.symbol}. A buyback runs once 0.1 USDG is waiting.
          </p>
        ) : (
          <>
            <div className="reveal -mx-4 mt-8 grid snap-x snap-mandatory auto-cols-[82%] grid-flow-col gap-5 overflow-x-auto px-4 pt-1 pb-5 sm:mx-0 sm:auto-cols-auto sm:grid-flow-row sm:grid-cols-2 sm:overflow-visible sm:px-0 lg:grid-cols-4">
              {receipts.slice(0, RECEIPTS_ON_PAPER).map((r) => (
                <Receipt
                  key={`${r.tx}-${r.logIndex}`}
                  className="snap-start"
                  kind="Burn receipt"
                  date={fmtDate(r.burnedAt)}
                  amount={`${tokens(r.burned)} AUTONOMO`}
                  note={["Burned", "for good"]}
                  lines={[
                    ["Paid from", PAID_FROM[r.kind] ?? r.kind],
                    ["USDG spent", r.usdgIn ? fmtUsdg(r.usdgIn) : "none"],
                    ["Chain", TOKEN.chainName],
                  ]}
                  foot={{ id: shortAddr(r.tx), href: `${TOKEN.explorer}/tx/${r.tx}`, label: "Open on chain" }}
                />
              ))}
            </div>
            <Fold title={`Every receipt, as a table (${receipts.length.toLocaleString("en")}${receipts.length >= 200 ? ", the latest" : ""})`} className="mt-4">
              <div className="overflow-x-auto">
                <table className="w-full text-sm whitespace-nowrap">
                  <thead className="text-left text-muted">
                    <tr>
                      <th className="px-5 py-2 font-medium">Date (UTC)</th>
                      <th className="px-5 py-2 font-medium">Type</th>
                      <th className="px-5 py-2 font-medium">Burned</th>
                      <th className="px-5 py-2 font-medium">USDG spent</th>
                      <th className="px-5 py-2 font-medium">Receipt</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line border-t border-line">
                    {receipts.map((r) => (
                      <tr key={`${r.tx}-${r.logIndex}`}>
                        <td className="px-5 py-2 text-muted">{fmtDate(r.burnedAt)}</td>
                        <td className="px-5 py-2">{KINDS[r.kind] ?? r.kind}</td>
                        <td className="px-5 py-2">{fmtAutonomo(r.burned)}</td>
                        <td className="px-5 py-2 text-muted">{r.usdgIn ? fmtUsdg(r.usdgIn) : "—"}</td>
                        <td className="px-5 py-2">
                          <a href={`${TOKEN.explorer}/tx/${r.tx}`} className="font-mono text-xs underline hover:text-ink">
                            {shortAddr(r.tx)}
                          </a>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {receipts.length >= 200 && <p className="border-t border-line px-5 py-3 text-sm text-muted">Showing the latest 200. The totals cover every burn.</p>}
            </Fold>
          </>
        )}
      </section>

      <section className="mt-20 sm:mt-24">
        <SectionHead title="Where it came from">Paid in USDG, the share buys {TOKEN.symbol} first. Paid in {TOKEN.symbol}, it&apos;s burned as it is.</SectionHead>
        <div className="reveal mt-8 grid gap-px overflow-hidden rounded-lg border border-line bg-line sm:grid-cols-2">
          <Tile label="From USDG buybacks" value={tokens(total("buyback")?.burned)} unit="AUTONOMO" note={`${fmtUsdg(total("buyback")?.usdgIn)} of USDG spent buying ${TOKEN.symbol}`} />
          <Tile label={`From ${TOKEN.symbol} payments`} value={tokens(total("payment")?.burned)} unit="AUTONOMO" note="Burned directly, with no market buy" />
        </div>
        <p className="mt-3 text-sm text-muted">
          The Agent Playground and the Telegram bot pay from Autonomo&apos;s own wallet, so {TOKEN.symbol} payment burns include Autonomo&apos;s own tokens
          and aren&apos;t all outside demand.
        </p>
      </section>

      <section className="mt-20 sm:mt-24">
        <SectionHead title="Where each paid call goes">Every paid call is split the same way.</SectionHead>
        <div className="reveal mt-8 overflow-x-auto rounded-lg border border-line">
          <table className="w-full text-sm">
            <thead className="text-left text-muted">
              <tr>
                <th className="px-4 py-2 font-medium">Share of the payment</th>
                <th className="px-4 py-2 font-medium">Third-party APIs</th>
                <th className="px-4 py-2 font-medium">Official Autonomo APIs</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line border-t border-line">
              <Split label="Burned, directly or through a buyback" third={burn} official={burn} />
              <Split label="API creator" third={100 - burn} official={0} />
              <Split label="Autonomo team" third={0} official={100 - burn} />
              <Split label={`${TOKEN.symbol} holders`} third={0} official={0} />
              <Split label="Total" third={100} official={100} />
            </tbody>
          </table>
        </div>
      </section>

      {mirror && (
        <section className="mt-20 sm:mt-24">
          <SectionHead title="Payments on Base">
            {baseCoverage() === "all" ? "APIs" : "Official APIs"} also take USDC on <Term t="base">Base</Term>, where there&apos;s no {TOKEN.symbol} pool, so the
            same {burn}% is burned through a pot.
          </SectionHead>
          <div className="reveal mt-8 grid gap-px overflow-hidden rounded-lg border border-line bg-line sm:grid-cols-3">
            <Tile label="Paid in USDC on Base" value={fmtUsdg(mirror.paidOnBase)} note={`${burn}% of it is burned`} />
            <Tile label="Sent to the buyback" value={fmtUsdg(mirror.mirrored)} note={`Still owed: ${fmtUsdg(mirror.owed)}`} />
            <Tile label="Left in the pot" value={fmtUsdg(mirror.held)} note="Refilled by Autonomo from its fees" />
          </div>
        </section>
      )}

      <section className="mt-20 sm:mt-24">
        <HowItWorks>
          <p>
            {burn}% of each paid API call through an Autonomo gateway is burned. The rate is fixed in the contract. Burns run in small batches, when an
            API creator&apos;s splitter reaches 1,000 {TOKEN.symbol} or 0.10 USDG and otherwise once a day, so one receipt can cover several calls.
          </p>
          {mirror && (
            <p>
              On Base, once a day, the {burn}% share in USDG goes from a pot Autonomo keeps filled to the buyback contract, which buys {TOKEN.symbol} and
              burns it. Those burns show above as USDG buybacks. If the pot runs short, the rest stays owed and goes out after the next refill.
              {baseCoverage() === "all" &&
                ` A creator's Base payments go to their splitter on Base, which sends them 95% and keeps ${burn}% for the pot, so the burn on Base pays for itself.`}
            </p>
          )}
          <p>
            Autonomo pays the gas separately. Burning only takes a share of incoming payments, so it can&apos;t touch tokens a wallet holds for Verified.
          </p>
        </HowItWorks>
      </section>

      <section id="contracts" className="mt-20 scroll-mt-24 sm:mt-24">
        <SectionHead title="Check it yourself">Every contract involved, on the explorer.</SectionHead>
        <ul className="reveal mt-6 space-y-2 text-sm">
          {contracts.map(
            (c) =>
              c.address && (
                <li key={c.label}>
                  <span className="text-muted">{c.label}: </span>
                  <a href={`${c.explorer ?? TOKEN.explorer}/address/${c.address}`} className="font-mono break-all underline hover:text-ink">
                    {c.address}
                  </a>
                </li>
              ),
          )}
        </ul>
      </section>
    </div>
  );
}

function Tile({ label, value, unit, note }: { label: string; value: string; unit?: string; note: string }) {
  return (
    <div className="bg-surface p-5 sm:p-6">
      <p className="text-sm text-muted">{label}</p>
      <p className="mt-2 flex flex-wrap items-baseline gap-x-2">
        <span className="heading text-4xl leading-none break-all sm:text-5xl">{value}</span>
        {unit && <span className="font-mono text-xs text-muted">{unit}</span>}
      </p>
      <p className="mt-2 text-sm text-muted">{note}</p>
    </div>
  );
}

function Split({ label, third, official }: { label: string; third: number; official: number }) {
  return (
    <tr>
      <td className="px-4 py-2">{label}</td>
      <td className="px-4 py-2 text-muted">{third}%</td>
      <td className="px-4 py-2 text-muted">{official}%</td>
    </tr>
  );
}

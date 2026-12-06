import { MIN_OFFICIAL_SPEND_USD, MIN_PAYER_AGE_DAYS, MIN_VERIFIED_CUSTOMERS, type TrackRecord } from "@/lib/directory/track-record";

const dateFmt = new Intl.DateTimeFormat("en", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

function speed(ms: number) {
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
}

/** Every number of an API's track record, with how each is counted. */
export function TrackRecordFacts({ record: r }: { record: TrackRecord }) {
  const facts: [string, string][] = [];
  // Everyone who paid is the main number. Verified customers is the count a creator can't buy back: see track-record.ts.
  facts.push(["Outside payers", String(r.outsidePayers)]);
  facts.push(["Came back", String(r.repeatPayers)]);
  facts.push(["Verified customers", String(r.verifiedCustomers)]);
  if (r.privateCalls > 0) facts.push(["Private calls", String(r.privateCalls)]);
  facts.push(["Answered", r.successRate === null ? "Not enough verified calls yet" : `${Math.floor(r.successRate * 1000) / 10}%`]);
  if (r.medianMs !== null) facts.push(["Typical speed", speed(r.medianMs)]);
  facts.push(["Live since", dateFmt.format(new Date(r.liveSince))]);

  return (
    <>
      <p className="mb-2 max-w-2xl text-sm text-muted">
        From paid calls through Autonomo in the last {r.windowDays} days. Payments from the API&apos;s own wallets and
        Autonomo&apos;s test wallets aren&apos;t counted as payers. &ldquo;Came back&rdquo; means paid on 2 or more days.
      </p>
      <p className="mb-4 max-w-2xl text-sm text-muted">
        A verified customer is a payer the creator didn&apos;t fund, whose first paid call on Autonomo is at least{" "}
        {MIN_PAYER_AGE_DAYS} days old and that has spent ${MIN_OFFICIAL_SPEND_USD.toFixed(2)} or more on official APIs. Payers
        from before Nov 28, 2026 are kept as verified. &ldquo;Answered&rdquo; counts verified customers&apos; calls only, and a
        record with fewer than {MIN_VERIFIED_CUSTOMERS} of them is marked unverified.
      </p>
      <dl className="grid grid-cols-[repeat(auto-fit,minmax(9rem,1fr))] gap-px overflow-hidden rounded-lg border border-line bg-line">
        {facts.map(([label, value]) => (
          <div key={label} className="bg-bg px-4 py-3">
            <dt className="text-xs text-faint">{label}</dt>
            <dd className="mt-1 font-mono text-sm">{value}</dd>
          </div>
        ))}
      </dl>
    </>
  );
}

/** Shown when fewer than MIN_VERIFIED_CUSTOMERS verified customers paid in the window. */
export function RecordBadge({ record: r }: { record: TrackRecord }) {
  if (!r.isNew) return null;
  return (
    <span
      title={`Fewer than ${MIN_VERIFIED_CUSTOMERS} verified customers in the last ${r.windowDays} days.`}
      className="rounded border border-line px-1.5 py-px text-[11px] font-medium text-muted"
    >
      {r.outsidePayers < MIN_VERIFIED_CUSTOMERS ? "New" : "Unverified record"}
    </span>
  );
}

/** An API's track record on its project page, from its own paid calls through Autonomo. */
export function TrackRecordBlock({ record }: { record: TrackRecord }) {
  return (
    <section className="mt-10">
      <div className="mb-1 flex items-center gap-2">
        <h2 className="heading text-xl">Track record</h2>
        <RecordBadge record={record} />
      </div>
      <TrackRecordFacts record={record} />
    </section>
  );
}

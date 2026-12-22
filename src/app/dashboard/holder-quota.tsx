import { formatUnits } from "viem";
import { getDb } from "@/db";
import { dayName, dayOf } from "@/lib/payments/holder-rules";
import { quotaSummary } from "@/lib/quota/quota-store";

/** On the official APIs' own dashboard: the calls holders made without paying, never added to the paid calls. */
export async function HolderQuota() {
  const quota = await quotaSummary(await getDb(), dayName(dayOf(Date.now() / 1000))).catch((e) => (console.error("quota summary failed", e), null));
  if (!quota) return null;
  return (
    <section aria-labelledby="quota" className="mt-8 rounded-xl border border-line p-4 text-sm md:p-5">
      <h2 id="quota" className="text-base font-medium">
        Holder quota, paid by the project
      </h2>
      <p className="mt-1 text-muted">Calls holders made without paying, which the project pays for once a day. Not part of the paid calls above.</p>
      <dl className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4">
        <Fact label="Today">{quota.todayCalls.toLocaleString("en")} calls</Fact>
        <Fact label="Last 30 days">
          {quota.calls30.toLocaleString("en")} calls · {quota.holders30.toLocaleString("en")} {quota.holders30 === 1 ? "holder" : "holders"}
        </Fact>
        <Fact label="Worth, at holder prices">${formatUnits(quota.value30, 6)}</Fact>
        <Fact label="Paid by the project">
          ${formatUnits(quota.paid30, 6)}
          {quota.open > 0 && <span className="text-muted"> · {quota.open} API-days open</span>}
        </Fact>
      </dl>
    </section>
  );
}

const Fact = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <div>
    <dt className="text-muted">{label}</dt>
    <dd className="mt-0.5 font-mono">{children}</dd>
  </div>
);

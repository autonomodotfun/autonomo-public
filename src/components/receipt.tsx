import type { ReactNode } from "react";

// Proof on the site looks like a paper receipt: burns, paid calls, payouts, the audit. Each one links to where anyone
// can check it without trusting us. The paper and its torn edge are in globals.css.

export type ReceiptLine = [label: ReactNode, value: ReactNode];

export function Receipt({
  kind,
  date,
  amount,
  note,
  lines,
  foot,
  className = "",
}: {
  /** What it is, top left: "Burn receipt", "Paid call". */
  kind: string;
  date: string;
  /** The big line. */
  amount: ReactNode;
  /** One line under the big one. */
  note?: ReceiptLine;
  lines: ReceiptLine[];
  /** Bottom line: a short id on the left, and the link that proves it. */
  foot?: { id?: ReactNode; href: string; label: string };
  className?: string;
}) {
  return (
    <div className={`receipt-shadow min-w-0 ${className}`}>
      <div className="receipt font-mono text-[13px] leading-normal">
        <p className="flex justify-between gap-3 text-[11px] font-semibold tracking-[0.06em] uppercase">
          <span>{kind}</span>
          <span className="font-medium text-paper-muted">{date}</span>
        </p>
        <hr />
        <p className="font-display text-[1.375rem] leading-tight font-semibold tracking-[-0.02em] break-words">{amount}</p>
        {note && (
          <p className="mt-1 flex justify-between gap-3">
            <span className="text-paper-muted">{note[0]}</span>
            <span className="text-right">{note[1]}</span>
          </p>
        )}
        <hr />
        <dl>
          {lines.map((l, i) => (
            <Line key={i} line={l} />
          ))}
        </dl>
        {foot && (
          <>
            <hr />
            <p className="flex items-center justify-between gap-3">
              <span className="min-w-0 truncate text-paper-muted">{foot.id}</span>
              <a
                href={foot.href}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex shrink-0 items-center gap-1.5 border-b-[1.5px] border-paper-ink font-semibold whitespace-nowrap hover:bg-brand"
              >
                {foot.label}
                <span aria-hidden>↗</span>
                <span className="sr-only">(opens in a new tab)</span>
              </a>
            </p>
          </>
        )}
      </div>
    </div>
  );
}

function Line({ line: [label, value] }: { line: ReceiptLine }) {
  return (
    <div className="flex justify-between gap-3">
      <dt className="text-paper-muted">{label}</dt>
      <dd className="text-right">{value}</dd>
    </div>
  );
}

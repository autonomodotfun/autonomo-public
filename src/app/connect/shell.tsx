/** The card a page of /connect sits in: Connected apps, and a link that can't be used. The robot stays off its buttons. */
export const Shell = ({ children }: { children: React.ReactNode }) => (
  <div data-robot-off className="mx-auto max-w-lg px-4 pt-10 pb-24 sm:px-6">
    <div className="rounded-xl border border-line bg-surface px-5 py-7 sm:px-8 sm:py-9">{children}</div>
  </div>
);

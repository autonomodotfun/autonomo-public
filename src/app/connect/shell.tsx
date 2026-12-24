/** The card both pages of /connect sit in. */
export const Shell = ({ children }: { children: React.ReactNode }) => (
  <div className="mx-auto max-w-lg px-4 pt-10 pb-24 sm:px-6">
    <div className="rounded-xl border border-line px-5 py-7 sm:px-8 sm:py-9">{children}</div>
  </div>
);

import { PageLink } from "@/components/page-link";

export default function ReportNotFound() {
  return (
    <div className="mx-auto max-w-xl px-4 pt-24 text-center sm:px-6">
      <h1 className="heading page-title">No report here</h1>
      <p className="mt-3 text-muted">A shared report stays up for 30 days. This one has ended, was taken down or never existed.</p>
      <PageLink href="/playground?mode=research" className="btn-brand mt-8 inline-flex min-h-12 items-center px-6 text-base">
        Run a new report
      </PageLink>
    </div>
  );
}

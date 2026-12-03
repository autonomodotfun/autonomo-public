"use client";

import { useState } from "react";
import { CheckAgain, CheckList, useChecks, VerdictPill, verdictFor, type Checkable } from "../checks";

/**
 * One API's buttons, with "Check it" first: its live checks, run when asked. That it answers, what its 402 asks, who gets
 * paid and where it's listed.
 */
export function ApiChecker({ item, path, children }: { item: Checkable; path: string; children: React.ReactNode }) {
  const { run, resultOf } = useChecks();
  const [open, setOpen] = useState(false);
  const result = resultOf(item);
  return (
    <div className="mt-3">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => {
            setOpen(!open);
            if (!open && !result) run(item, { path });
          }}
          className="cursor-pointer rounded-md border border-line px-2.5 py-1 hover:border-faint"
        >
          {open ? "Hide the checks" : "Check it"}
        </button>
        {children}
        {result && <VerdictPill verdict={verdictFor(result, item.steps)} checking={result.state === "running"} />}
      </div>
      {open && (
        <div className="mt-3 rounded-lg border border-line bg-surface px-4 pt-1 pb-4">
          <CheckList result={result} steps={item.steps} />
          <div className="mt-2">
            <CheckAgain result={result} withPath initialPath={path} onRun={(p) => run(item, { path: p })} />
          </div>
        </div>
      )}
    </div>
  );
}

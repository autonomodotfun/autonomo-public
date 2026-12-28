"use client";

import { CheckAgain, CheckList, useChecks, type Checkable } from "../checks";
import { Sub } from "../panels";

/** One API's live checks, run when asked: that it answers, what its 402 asks, who gets paid and where it's listed. */
export function ApiChecker({ item, path }: { item: Checkable; path: string }) {
  const { run, resultOf } = useChecks();
  const result = resultOf(item);
  return (
    <div className="grid gap-4">
      {result && (
        <>
          <Sub>Its checks</Sub>
          <CheckList result={result} steps={item.steps} />
        </>
      )}
      <CheckAgain result={result} withPath initialPath={path} onRun={(p) => run(item, { path: p })} />
    </div>
  );
}

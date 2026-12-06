import type { ReactNode } from "react";
import { glossary, type TermKey } from "@/lib/terms";
import { TermTip } from "@/components/term-tip";

/** A word with a dotted underline whose one-line meaning opens on hover, focus or tap. */
export function Term({ t, children }: { t: TermKey; children?: ReactNode }) {
  const { title, text } = glossary()[t];
  return (
    <TermTip title={title} text={text}>
      {children ?? title}
    </TermTip>
  );
}

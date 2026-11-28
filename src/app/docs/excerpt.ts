// A piece of an example file, to show beside the step it belongs to. The guides print their examples from the tested
// files next to them, so a step's code is cut from that same file and not typed a second time.

/** Whether `line` is the line a mark names: the whole line, or its start when the mark ends in "…". */
const is = (line: string, mark: string) => (mark.endsWith("…") ? line.startsWith(mark.slice(0, -1)) : line.trimEnd() === mark);

/**
 * The lines of `text` from the line `first` names to the next line `last` names, both included, with their shared
 * indent taken off. A mark is a whole line, or the start of one when it ends in "…". Spaces at the start of a mark
 * count, so `"  }"` ends at that depth. Throws when either line is missing: a page built from a changed file then
 * fails to build, not shows the wrong code.
 */
export function between(text: string, first: string, last: string): string {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const from = lines.findIndex((line) => is(line, first));
  if (from < 0) throw new Error(`excerpt: no line is ${JSON.stringify(first)}`);
  const to = lines.findIndex((line, i) => i > from && is(line, last));
  if (to < 0) throw new Error(`excerpt: no line after ${JSON.stringify(first)} is ${JSON.stringify(last)}`);
  const cut = lines.slice(from, to + 1);
  const indent = Math.min(...cut.filter((line) => line.trim()).map((line) => line.length - line.trimStart().length));
  return cut.map((line) => line.slice(indent).trimEnd()).join("\n");
}

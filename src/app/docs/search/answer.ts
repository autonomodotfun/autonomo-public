// The docs agent's answer as blocks to draw: the small part of markdown the agent is told to use (paragraphs, "- " and
// "1." lists, fenced code). Read line by line, so text between two code blocks stays text, a code block indented
// under a list step still counts, and a block that isn't closed yet (the answer is still coming) shows as code.

export type AnswerBlock =
  | { kind: "p"; lines: string[] }
  | { kind: "ul"; items: string[] }
  /** `start` keeps a step's own number when the agent leaves a blank line or a code block between steps. */
  | { kind: "ol"; start: number; items: string[] }
  | { kind: "code"; lang: string; code: string };

const FENCE = /^(\s*)```([\w.+#-]*)\s*$/;
const CLOSE = /^\s*```\s*$/;

export function answerBlocks(text: string): AnswerBlock[] {
  const out: AnswerBlock[] = [];
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  // The block a following line can join; none after a blank line or a code block.
  let open: AnswerBlock | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = line.match(FENCE);
    if (fence) {
      const indent = fence[1].length;
      const code: string[] = [];
      for (i++; i < lines.length && !CLOSE.test(lines[i]); i++) {
        const own = lines[i].length - lines[i].trimStart().length;
        code.push(lines[i].slice(Math.min(indent, own)));
      }
      out.push({ kind: "code", lang: fence[2] || "text", code: code.join("\n").replace(/\n+$/, "") });
      open = null;
      continue;
    }
    if (!line.trim()) {
      open = null;
      continue;
    }
    const bullet = line.match(/^\s*[-*] (.*)$/);
    const step = line.match(/^\s*(\d+)[.)] (.*)$/);
    if (bullet) {
      if (open?.kind === "ul") open.items.push(bullet[1]);
      else out.push((open = { kind: "ul", items: [bullet[1]] }));
    } else if (step) {
      if (open?.kind === "ol") open.items.push(step[2]);
      else out.push((open = { kind: "ol", start: Number(step[1]), items: [step[2]] }));
    } else if ((open?.kind === "ul" || open?.kind === "ol") && /^\s/.test(line)) {
      // An indented line right under a list item goes on with that item.
      open.items[open.items.length - 1] += " " + line.trim();
    } else if (open?.kind === "p") {
      open.lines.push(line.trim());
    } else {
      out.push((open = { kind: "p", lines: [line.trim()] }));
    }
  }
  return out;
}

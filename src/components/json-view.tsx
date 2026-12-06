/** An example answer as JSON: keys quiet, text in the accent, everything else plain. */
export function JsonView({ text, className = "" }: { text: string; className?: string }) {
  const parts = text.split(/("(?:[^"\\]|\\.)*"(?::)?)/);
  return (
    <pre className={`overflow-auto font-mono text-[13px] leading-relaxed ${className}`}>
      {parts.map((p, i) => (i % 2 === 0 ? p : <span key={i} className={p.endsWith(":") ? "text-muted" : "text-accent"}>{p}</span>))}
    </pre>
  );
}

"use client";

import { useEffect, useState } from "react";

const UNITS: [label: string, ms: number, mod: number][] = [
  ["days", 86_400_000, Infinity],
  ["hours", 3_600_000, 24],
  ["min", 60_000, 60],
  ["sec", 1000, 60],
];

/** The time left until `to`, ticking every second. It starts from the server's clock, so the first render matches. */
export function Countdown({ to, from }: { to: string; from: number }) {
  const target = new Date(to).getTime();
  const [now, setNow] = useState(from);
  useEffect(() => {
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const left = Math.max(0, target - now);
  return (
    <div role="timer" aria-live="off" className="grid grid-cols-4 gap-2">
      {UNITS.map(([label, ms, mod]) => (
        <div key={label} className="rounded-md border border-[#333] px-1 py-3 text-center">
          <span className="heading block text-4xl leading-none tabular-nums sm:text-5xl">{String(Math.floor(left / ms) % mod).padStart(2, "0")}</span>
          <span className="mt-1.5 block font-mono text-[11px] tracking-wide text-[#b4b4ae] uppercase">{label}</span>
        </div>
      ))}
    </div>
  );
}

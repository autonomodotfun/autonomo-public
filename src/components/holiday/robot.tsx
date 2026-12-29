"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";
import { startLife, type RobotLife } from "@/components/holiday/robot-life";
import { stage } from "@/components/holiday/stage";
import type { Gifts } from "@/lib/gifts";

// The robot that lives on the site (robot-life.ts): on every page but the ones where people work with keys, wallets and
// money. Its layer lies over the page and lets every click through but the ones on the robot itself, and a click on the
// robot that is really for a link or a button behind it goes to that. About once a minute, while the page is being looked
// at, it asks /api/gifts whether someone paid for a call to an API just now, and tells the visitor.

const AWAY_FROM = ["/admin", "/dashboard", "/dashboard-start", "/connect", "/mcp/allowance"];
const HEARD_KEY = "autonomo-robot-heard";
const ASK_EVERY_MS = 60_000;
const FRESH_MS = 15 * 60_000;

/** `away`: more pages it stays away from. */
export function HolidayRobot({ away = [] }: { away?: string[] }) {
  const path = usePathname();
  const hidden = [...AWAY_FROM, ...away].some((p) => path === p || path.startsWith(`${p}/`));
  const layer = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const bubble = useRef<HTMLDivElement>(null);
  const handle = useRef<HTMLButtonElement>(null);
  const life = useRef<RobotLife | null>(null);
  const seen = useRef(path);

  useEffect(() => {
    if (hidden || !layer.current || !canvas.current || !bubble.current || !handle.current) return;
    const robot = startLife(layer.current, canvas.current, bubble.current, handle.current);
    life.current = stage.robot = robot;

    let heard = 0;
    try {
      heard = Number(sessionStorage.getItem(HEARD_KEY)) || 0;
    } catch {
      // Storage can be blocked: then it may tell the same news again on another visit.
    }
    const ask = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const res = await fetch("/api/gifts", { cache: "no-store" });
        if (!res.ok) return;
        const { call } = (await res.json()) as Gifts;
        // The answer can have been stored for a while: old news is no news.
        if (!call || call.at <= heard || Date.now() - call.at > FRESH_MS) return;
        heard = call.at;
        try {
          sessionStorage.setItem(HEARD_KEY, String(heard));
        } catch {
          // As above.
        }
        robot.woah(!call.name ? "woah! someone called an API" : call.isNew ? `woah, new API! ${call.name}` : `woah! ${call.name} got a call`);
      } catch {
        // No news.
      }
    };
    const first = window.setTimeout(() => void ask(), 7000);
    const timer = window.setInterval(() => void ask(), ASK_EVERY_MS);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
      robot.stop();
      life.current = stage.robot = null;
    };
  }, [hidden]);

  useEffect(() => {
    if (seen.current === path) return;
    seen.current = path;
    life.current?.page(path);
  }, [path]);

  function tap(e: React.MouseEvent) {
    // From the keyboard there is no place, and it is meant for the robot.
    const under = e.detail ? document.elementsFromPoint(e.clientX, e.clientY).find((el) => el !== handle.current && el.closest("a, button, input, textarea, select, summary, label")) : undefined;
    const target = under?.closest<HTMLElement>("a, button, input, textarea, select, summary, label");
    if (!target) return life.current?.poke();
    target.focus();
    target.click();
  }

  if (hidden) return null;
  return (
    <div ref={layer} className="holiday-robot pointer-events-none absolute top-0 left-0 z-30 w-full overflow-hidden print:hidden">
      <canvas ref={canvas} aria-hidden className="absolute top-0 left-0 max-w-none" />
      <button ref={handle} type="button" aria-label="Say hi to the robot" onClick={tap} className="pointer-events-auto invisible absolute top-0 left-0 cursor-pointer touch-manipulation" />
      <div ref={bubble} aria-hidden className="invisible absolute top-0 left-0 w-max max-w-60 bg-ink px-2.5 py-1.5 font-mono text-xs leading-snug font-medium text-bg" />
    </div>
  );
}

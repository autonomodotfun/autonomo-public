"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { CopyButton } from "@/components/copy-button";
import { BOXES, drawBox, drawGlow, drawShootingStar, drawTree, GOLD, GROUND, TREE_PNG, type BoxPose } from "@/components/holiday/art";
import { clamp, dayText, OPENS_AT, stage, type TreeStage } from "@/components/holiday/stage";
import { GiftRow, GiftWrapping } from "@/components/holiday/wrapping";
import { JsonView } from "@/components/json-view";
import type { Gift, Gifts } from "@/lib/gifts";

// The Christmas tree on the homepage and the gifts under it. Tap one whose day has come and the robot (robot.tsx) comes to
// open it, and a window shows the API inside. What is inside comes from /api/gifts, which says nothing about a gift
// before its day (src/lib/gifts.ts). Each gift is a real button, so it works with a keyboard and a screen reader too.
//
// The tree is a small canvas in its own place, and the snow on the two cards below is another, so nothing on the page
// moves. Both rest while they are off the screen. The gold gift comes down as a shooting star, on a canvas of its own that
// is gone again when it has landed. With motion turned off nothing moves, and a tap opens the window.

const OPENED_KEY = "autonomo-gifts-2026";
/** Kept while the browser tab is open, so the gold gift lands once a visit and not on every page load. */
const LANDED_KEY = "autonomo-gold-landed";
/** How long the shooting star flies. */
const FLIGHT = 1700;
/** How far the drawing goes past the tree's own right side, for the gold gift's light, in the tree's pixels. */
const MARGIN = 8;

export function HolidayTree({ className = "" }: { className?: string }) {
  const [gifts, setGifts] = useState<Gifts | null>(null);
  const [opened, setOpened] = useState<number[]>([]);
  const [shown, setShown] = useState<number | null>(null);
  const [note, setNote] = useState("");
  const [ready, setReady] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const snow = useRef<HTMLCanvasElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const scene = useRef<{ refuse: (i: number) => void } | null>(null);
  const readAt = useRef(0);
  const coming = useRef(false);
  const again = useRef({ timer: 0, tries: 0 });
  // What the drawing reads on every frame, without starting over when it changes.
  const live = useRef({ gifts, opened });
  useEffect(() => {
    live.current = { gifts, opened };
  }, [gifts, opened]);

  const load = useCallback(async () => {
    try {
      // Never from the browser's own cache, where a gift could stay locked after it opened.
      const res = await fetch("/api/gifts", { cache: "no-store" });
      if (!res.ok) return null;
      const data = (await res.json()) as Gifts;
      readAt.current = Date.now();
      setGifts(data);
      // An answer from before a gift opened, stored while nobody was here: the new one is being made now.
      // A few times at most, each a little later, in case that takes long or the visitor's clock is wrong.
      const a = again.current;
      window.clearTimeout(a.timer);
      if (!data.made || Date.now() - data.made < 90_000) a.tries = 0;
      else if (a.tries < 5) a.timer = window.setTimeout(() => void load(), 3000 * ++a.tries);
      return data;
    } catch {
      return null; // The gifts stay closed, and the next tap asks again.
    }
  }, []);

  useEffect(() => {
    void load();
    try {
      const kept: unknown = JSON.parse(localStorage.getItem(OPENED_KEY) ?? "[]");
      if (Array.isArray(kept)) setOpened(kept.filter((i): i is number => typeof i === "number"));
    } catch {
      // Storage can be blocked: then the gifts are closed again on the next visit.
    }
    // A page left open past 3 pm learns about the new gift by itself.
    const fresh = () => document.visibilityState === "visible" && Date.now() - readAt.current > 60_000 && void load();
    const timer = window.setInterval(fresh, 120_000);
    document.addEventListener("visibilitychange", fresh);
    const retry = again.current;
    return () => {
      window.clearInterval(timer);
      window.clearTimeout(retry.timer);
      document.removeEventListener("visibilitychange", fresh);
    };
  }, [load]);

  useEffect(() => {
    if (!box.current || !canvas.current || !snow.current) return;
    const s = startTree(box.current, canvas.current, snow.current, () => live.current, () => setReady(true));
    scene.current = s;
    return () => {
      scene.current = null;
      s.stop();
    };
  }, []);

  useEffect(() => {
    if (shown !== null && dialog.current && !dialog.current.open) dialog.current.showModal();
  }, [shown]);

  function refuse(i: number, text: string) {
    scene.current?.refuse(i);
    setNote("");
    // Set again after a moment, so a screen reader says it on every tap.
    window.setTimeout(() => setNote(text), 60);
    const spot = stage.tree?.spot(i);
    if (spot) stage.robot?.say(text, { x: spot.mid, y: spot.top - 12 });
  }

  async function tap(i: number) {
    let now = gifts;
    const locked = !now || (i === GOLD ? now.gold.state !== "open" : now.gifts[i].state !== "open");
    if (locked && Date.now() - readAt.current > 15_000) now = (await load()) ?? now;
    if (!now) return refuse(i, "One moment. Try again.");
    const gift = i === GOLD ? null : now.gifts[i];
    if (gift?.state === "locked") return refuse(i, `Opens ${dayText(gift.day)}, ${OPENS_AT}`);
    if (gift?.state === "wrapping") return refuse(i, "Still being wrapped. Back soon!");
    if (!gift && now.gold.state !== "open") return refuse(i, "For holders. Any moment now!");
    const show = () => {
      coming.current = false;
      setShown(i);
      setOpened((list) => {
        const next = list.includes(i) ? list : [...list, i];
        try {
          localStorage.setItem(OPENED_KEY, JSON.stringify(next));
        } catch {
          // As above.
        }
        return next;
      });
    };
    // Opened before: no need to wait for the robot again.
    if (opened.includes(i) || !stage.robot) return show();
    if (coming.current) return;
    coming.current = true;
    stage.robot.open(i, show);
  }

  const gold = gifts && gifts.gold.state !== "hidden";
  return (
    <div ref={box} className={`relative aspect-[100/76] ${className}`}>
      {/* Until the canvas is drawing, and without scripts, the still picture it takes the place of. */}
      {!ready && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src="/holiday-tree-still.webp" alt="" width={100} height={76} className="block h-auto w-full [image-rendering:pixelated]" />
      )}
      <canvas ref={snow} aria-hidden className="pointer-events-none absolute max-w-none" />
      <canvas ref={canvas} aria-hidden className="pointer-events-none absolute top-0 left-0 max-w-none" />
      <p role="status" className="sr-only">
        {note}
      </p>
      <div role="group" aria-label="Christmas gifts">
        {BOXES.slice(0, gold ? 6 : 5).map((b, i) => {
          const g = i === GOLD ? null : gifts?.gifts[i];
          const state = i === GOLD ? "The gold gift, for holders" : `Gift ${i + 1} of 5${g ? `, ${g.state === "open" ? (opened.includes(i) ? "opened" : "ready to open") : `opens ${dayText(g.day)}, ${OPENS_AT}`}` : ""}`;
          // Each button reaches halfway to its neighbours, so it is easy to hit with a thumb.
          const left = i ? (BOXES[i - 1].x + BOXES[i - 1].w + b.x) / 2 : b.x - 3;
          const right = i < (gold ? 5 : 4) ? (b.x + b.w + BOXES[i + 1].x) / 2 : b.x + b.w + 3;
          return (
            <button
              key={i}
              type="button"
              aria-label={state}
              onClick={() => void tap(i)}
              style={{ left: `${left}%`, width: `${right - left}%`, top: `${((GROUND - b.h - 8) / 76) * 100}%`, height: `${((b.h + 11) / 76) * 100}%` }}
              className="absolute z-20 cursor-pointer touch-manipulation"
            />
          );
        })}
      </div>

      {/* A sheet from the bottom on phones, a window in the middle on wider screens. The dialog itself can't be seen, so the
          bow, the lights and the robot can stand out over the window's edge. */}
      <dialog
        ref={dialog}
        aria-labelledby="gift-title"
        onClose={() => setShown(null)}
        onClick={(e) => e.target === e.currentTarget && dialog.current?.close()}
        className="gift-sheet fixed inset-x-0 top-auto bottom-0 m-0 max-h-none w-full max-w-none overflow-visible border-0 bg-transparent p-0 text-left text-ink backdrop:bg-black/70 sm:inset-0 sm:m-auto sm:h-fit sm:w-[32rem]"
      >
        {shown !== null && gifts && <Inside i={shown} gifts={gifts} opened={opened} close={() => dialog.current?.close()} />}
      </dialog>
    </div>
  );
}

/** The window: what was in the gift, between what is left of its wrapping. */
function Inside({ i, gifts, opened, close }: { i: number; gifts: Gifts; opened: number[]; close: () => void }) {
  const gift: Gift | null = i === GOLD ? null : gifts.gifts[i];
  const api = gift?.state === "open" ? gift.api : null;
  const next = gifts.gifts.find((g) => g.state === "locked");
  const address = api ? `${location.host}/x/${api.slug}${api.usage}` : "";
  return (
    <div className="relative">
      <GiftWrapping gift={i} />
      {/* What is inside scrolls when it doesn't fit, under the torn paper. Room is kept above for the robot. */}
      <div className="flex max-h-[max(min(20rem,92dvh),calc(100dvh-5.75rem))] flex-col rounded-t-xl border-t border-line bg-surface sm:max-h-[max(min(20rem,92dvh),calc(100dvh-11.5rem))] sm:rounded-xl sm:border">
        <div className="relative z-20 flex h-25 shrink-0 items-start justify-between pt-11 pr-3.5 pl-4 sm:pl-6">
          <p className="-rotate-4 bg-paper py-2 pr-3.5 pl-6.5 font-mono text-xs leading-snug font-medium text-paper-ink [clip-path:polygon(12px_0,100%_0,100%_100%,12px_100%,0_50%)] before:absolute before:top-1/2 before:left-3 before:-mt-[3px] before:h-1.5 before:w-1.5 before:bg-paper-muted">
            {gift ? `Gift ${i + 1} of 5` : "The gold gift"}
            <span className="block text-paper-muted">{gift ? dayText(gift.day) : "For holders"}</span>
          </p>
          <button type="button" onClick={close} aria-label="Close" className="grid h-10 w-10 shrink-0 cursor-pointer place-items-center rounded-md bg-bg/90 text-ink hover:bg-bg">
            <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden>
              <path d="M6 6l12 12M18 6 6 18" />
            </svg>
          </button>
        </div>
        <div className="min-h-0 overflow-y-auto px-5 pt-9 pb-10 sm:px-7 sm:pb-11">
          {api ? (
            <>
              <h2 id="gift-title" className="heading text-[2rem] leading-tight tracking-[-0.03em]">
                {api.name}
              </h2>
              <p className="mt-2 text-muted">{api.line}</p>
              <div className="mt-5 flex h-11 items-center gap-3 rounded-lg border border-line bg-bg pr-2 pl-4">
                <code className="min-w-0 flex-1 overflow-x-auto font-mono text-[13px] whitespace-nowrap [scrollbar-width:none]">
                  <span className="font-medium text-accent">GET</span> {address}
                </code>
                <CopyButton text={`https://${address}`} label={`Copy ${api.name}'s address`} className="shrink-0 cursor-pointer rounded-md border border-line bg-surface px-2.5 py-1 text-xs text-muted hover:text-ink" />
              </div>
              {api.example && (
                <details className="group mt-2 text-sm">
                  <summary className="flex w-fit cursor-pointer list-none items-center gap-2 py-1 text-muted hover:text-ink [&::-webkit-details-marker]:hidden">
                    <svg viewBox="0 0 24 24" className="h-3.5 w-3.5 group-open:rotate-90" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                      <path d="m9 5 7 7-7 7" />
                    </svg>
                    See an example answer
                  </summary>
                  <JsonView text={api.example} className="mt-2 max-h-48 rounded-lg border border-line px-4 py-3" />
                </details>
              )}
              <div className="mt-5 flex flex-wrap items-center justify-between gap-4">
                <p className="font-mono text-[15px] leading-tight font-medium">
                  {api.price} a call
                  {api.tokens && <span className="block text-xs font-normal text-muted">or {api.tokens}</span>}
                </p>
                <div className="flex gap-2">
                  <Link href={api.page} className="flex h-11 items-center rounded-md border border-line px-4 text-sm hover:border-faint">
                    How it works
                  </Link>
                  {api.official && (
                    <Link href="/playground" className="btn-brand flex h-11 items-center px-5 text-sm">
                      Try it
                    </Link>
                  )}
                </div>
              </div>
            </>
          ) : (
            <>
              <h2 id="gift-title" className="heading text-[2rem] leading-tight tracking-[-0.03em]">
                {gift ? "Back in a moment." : "It's open."}
              </h2>
              <p className="mt-3 whitespace-pre-line text-muted">{gift ? "This one is being wrapped again." : gifts.gold.state === "open" ? gifts.gold.note : ""}</p>
              {!gift && gifts.gold.state === "open" && gifts.gold.link && (
                <Link href={gifts.gold.link.href} className="btn-brand mt-5 inline-flex h-11 items-center px-5 text-sm">
                  {gifts.gold.link.text}
                </Link>
              )}
            </>
          )}
          {gift && (
            <div className="mt-5 flex items-center gap-3 border-t border-line pt-4 text-[13px] text-muted sm:gap-4 sm:text-sm">
              <GiftRow gifts={gifts.gifts.map((g, n) => ({ opened: n === i || (opened.includes(n) && g.state !== "locked"), locked: g.state === "locked" }))} />
              {next && (
                <p className="text-balance">
                  Next: {dayText(next.day)}, {OPENS_AT}
                </p>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/** Starts the drawing of the tree, the gifts and the snow on the cards, and tells the robot where they are. */
function startTree(box: HTMLElement, canvas: HTMLCanvasElement, snowCanvas: HTMLCanvasElement, read: () => { gifts: Gifts | null; opened: number[] }, ready: () => void) {
  const ctx = canvas.getContext("2d");
  const still = window.matchMedia("(prefers-reduced-motion: reduce)");
  const tree = new Image();
  let cell = 3;
  let width = 0;
  let beds: { x: number; y: number; h: number[]; full: number[] }[] = []; // from the snow canvas's corner
  let snowAt = { left: 0, top: 0 };
  let snowed = false; // the snow changed since it was drawn
  let job: { i: number; pull: number; pop: number } | null = null;
  let shaking = { i: -1, t0: 0 };
  let onScreen = true;
  // The gold gift's way down: when the star set off, and when it hit the snow.
  let star: { t0: number; hit: number; canvas: HTMLCanvasElement } | null = null;
  let landed = still.matches;
  try {
    landed ||= sessionStorage.getItem(LANDED_KEY) !== null;
  } catch {
    // Storage can be blocked: then it lands on every page load.
  }
  let drawn = 0;
  let frame = 0;

  const waiting = () => {
    const { gifts, opened } = read();
    return gifts ? gifts.gifts.findIndex((g, i) => g.state === "open" && !opened.includes(i)) : -1;
  };

  function measure() {
    const o = box.getBoundingClientRect();
    if (!o.width) return;
    cell = o.width / 100;
    const sharp = Math.min(window.devicePixelRatio || 1, 2);
    // Never past the edge of the page, which would let it scroll sideways.
    width = Math.floor(Math.min(o.width + MARGIN * cell, document.documentElement.clientWidth - o.left));
    canvas.width = Math.round(width * sharp);
    canvas.height = Math.round(o.height * sharp);
    Object.assign(canvas.style, { width: `${width}px`, height: `${o.height}px` });

    const cards = ["list", "connect"].flatMap((id) => {
      const r = document.getElementById(id)?.getBoundingClientRect();
      return r?.width ? [r] : [];
    });
    if (!cards.length) return;
    const [left, top] = [Math.min(...cards.map((r) => r.left)), Math.min(...cards.map((r) => r.top)) - 8 * cell];
    const [right, bottom] = [Math.max(...cards.map((r) => r.right)), Math.max(...cards.map((r) => r.top)) + 2];
    snowAt = { left: left + window.scrollX, top: top + window.scrollY };
    snowCanvas.width = Math.round((right - left) * sharp);
    snowCanvas.height = Math.round((bottom - top) * sharp);
    Object.assign(snowCanvas.style, { left: `${left - o.left}px`, top: `${top - o.top}px`, width: `${right - left}px`, height: `${bottom - top}px` });
    beds = cards.map((r) => {
      const n = Math.floor((r.width - 8) / cell);
      const full = Array.from({ length: n }, (_, i) => (Math.min(i, n - 1 - i) < 2 ? 1 : Math.round(2.6 + 1.1 * Math.sin(i / 7.7) + 0.9 * Math.sin(i / 3 + 1))));
      return { x: r.left - left + 4, y: r.top - top + 1, h: [...full], full };
    });
    snowed = true;
  }

  function drawSnow() {
    const c = snowCanvas.getContext("2d");
    snowed = false;
    if (!c || !snowCanvas.clientWidth) return;
    const sharp = snowCanvas.width / snowCanvas.clientWidth;
    c.setTransform(sharp, 0, 0, sharp, 0, 0);
    c.clearRect(0, 0, snowCanvas.width, snowCanvas.height);
    for (const bed of beds)
      bed.h.forEach((h, i) => {
        if (!h) return;
        c.fillStyle = "#F6F7FA";
        c.fillRect(bed.x + i * cell, bed.y - h * cell, cell + 0.4, h * cell);
        c.fillStyle = "#DDE3EC";
        if (h > 2 && (i * 7) % 4 === 0) c.fillRect(bed.x + i * cell, bed.y - cell, cell + 0.4, cell);
      });
  }

  const dot = (x: number, y: number, w: number, h: number, color: string) => {
    if (!ctx) return;
    const [x0, y0] = [Math.round(x * cell), Math.round(y * cell)];
    ctx.fillStyle = color;
    ctx.fillRect(x0, y0, Math.round((x + w) * cell) - x0, Math.round((y + h) * cell) - y0);
  };

  function poseOf(i: number, now: number): BoxPose {
    if (job?.i === i) {
      if (job.pop) {
        const f = (now - job.pop) / 1000;
        return { open: true, lid: f < 0.95 ? [Math.round(f * 26), Math.round(-85 * f + 95 * f * f)] : null };
      }
      if (job.pull) return { open: true, lid: [Math.round(Math.sin(now / 25)), -Math.round(clamp((now - job.pull) / 450))] };
    }
    const { gifts, opened } = read();
    if (opened.includes(i) && (i === GOLD ? gifts?.gold : gifts?.gifts[i])?.state !== "locked") return { open: true };
    // The landing shakes the whole pile, and squashes the gold one.
    const since = star?.hit ? now - star.hit : 1e9;
    if (i === GOLD && since < 260) return { sq: since < 130 ? 4 : 2 };
    if (i !== GOLD && since < 420) return { dy: -Math.round(Math.sin((since / 420) * Math.PI) * (2 + i)) };
    const shake = now - shaking.t0;
    if (shaking.i === i && shake < 450) return { dx: Math.round(Math.sin(shake / 28) * 1.3 * (1 - shake / 450)) };
    // The gift that is ready hops now and then, so it is clear which one to tap.
    const hop = now % 2400;
    if (waiting() === i && hop < 700 && !still.matches) return { dy: -Math.round(Math.abs(Math.sin((hop / 350) * Math.PI)) * 4), sq: hop > 660 ? 1 : 0 };
    return {};
  }

  function draw(now: number) {
    if (!ctx || !width) return;
    const sharp = canvas.width / width;
    ctx.setTransform(sharp, 0, 0, sharp, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(tree, 0, 0, 100 * cell, 76 * cell);
    const t = still.matches ? 0 : now;
    drawTree(dot, t);
    const gold = read().gifts?.gold.state ?? "hidden";
    const there = gold !== "hidden" && (landed || Boolean(star?.hit));
    if (there) drawGlow(dot, BOXES[GOLD], t);
    BOXES.forEach((b, i) => (i !== GOLD || there) && drawBox(dot, b, poseOf(i, now)));
    if (snowed) drawSnow();
  }

  /** The gold gift's star: over the whole window, from the top corner across the sky to its place under the tree. */
  function fly(now: number) {
    if (!star) {
      if (landed || !onScreen || document.hidden || (read().gifts?.gold.state ?? "hidden") === "hidden") return;
      const sky = document.createElement("canvas");
      sky.setAttribute("aria-hidden", "true");
      sky.className = "pointer-events-none fixed inset-0 z-30 h-full w-full";
      document.body.append(sky);
      star = { t0: now + 900, hit: 0, canvas: sky };
    }
    const sky = star.canvas;
    const c = sky.getContext("2d");
    if (!c) return;
    if (sky.width !== sky.clientWidth || sky.height !== sky.clientHeight) Object.assign(sky, { width: sky.clientWidth, height: sky.clientHeight });
    c.clearRect(0, 0, sky.width, sky.height);
    const b = BOXES[GOLD];
    const o = box.getBoundingClientRect();
    const [x1, y1] = [o.left + (b.x + b.w / 2) * cell, o.top + (GROUND - b.h / 2) * cell];
    // It comes from the left, high up. On a phone that is nearly straight above.
    const [x0, y0] = [Math.min(-60, x1 - 500), Math.min(40, y1 - 420)];
    if (now < star.t0) return;
    const u = (now - star.t0) / FLIGHT;
    if (u < 1) {
      const k = u ** 1.5;
      const [x, y] = [x0 + (x1 - x0) * k, y0 + (y1 - y0) * k ** 1.25];
      drawShootingStar(c, x, y, Math.atan2((y1 - y0) * 1.25 * k ** 0.25, x1 - x0), cell, now);
      return;
    }
    if (!star.hit) {
      star.hit = now;
      stage.robot?.say("whoa. a star?!");
      try {
        sessionStorage.setItem(LANDED_KEY, "1");
      } catch {
        // As above.
      }
    }
    const f = (now - star.hit) / 1000;
    for (let i = 0; i < 46; i++) {
      const away = Math.PI * (0.04 + 0.92 * ((i * 0.618) % 1));
      const speed = (26 + ((i * 37) % 50)) * cell;
      const size = Math.max(1, Math.round((i % 3 ? 2 : 3) * (1 - f))) * cell;
      c.fillStyle = ["#FFF6C8", "#FFCE00", "#fff", "#D99A00"][i % 4];
      if (f < 1) c.fillRect(Math.round(x1 + Math.cos(away) * speed * f), Math.round(o.top + GROUND * cell - Math.sin(away) * speed * f * 1.5 + 70 * cell * f * f), size, size);
    }
    if (f < 1) return;
    sky.remove();
    star = null;
    landed = true;
  }

  function tick(now: number) {
    frame = requestAnimationFrame(tick);
    fly(now);
    // Only a gift that moves needs every frame; the lights blink slowly.
    const moving = job || star || now - shaking.t0 < 500 || now % 2400 < 720;
    if (!onScreen || (!moving && !snowed && now - drawn < 100)) return;
    drawn = now;
    // The snow a slide pushed away comes back a pixel at a time.
    if (Math.random() < 0.3)
      for (const bed of beds) {
        const i = Math.floor(Math.random() * bed.h.length);
        if (bed.h[i] < bed.full[i]) {
          bed.h[i]++;
          snowed = true;
        }
      }
    draw(now);
  }

  const me: TreeStage = {
    mound: () => {
      const o = box.getBoundingClientRect();
      const x = o.left + window.scrollX;
      return { el: box, left: x + 6 * cell, right: x + 94 * cell, y: o.top + window.scrollY + (GROUND + 0.6) * cell };
    },
    home: () => {
      // The gold gift takes the right end once it has come.
      const taken = (read().gifts?.gold.state ?? "hidden") !== "hidden";
      return box.getBoundingClientRect().left + window.scrollX + (taken ? 9 : 87) * cell;
    },
    spot: (i) => {
      const b = BOXES[i];
      const o = box.getBoundingClientRect();
      const [x, y] = [o.left + window.scrollX, o.top + window.scrollY];
      return { left: x + b.x * cell, mid: x + (b.x + b.w / 2) * cell, top: y + (GROUND - b.h) * cell, ground: y + GROUND * cell };
    },
    pull: (i) => (job = { i, pull: performance.now(), pop: 0 }),
    pop: (i) => (job = { i, pull: 0, pop: performance.now() }),
    rest: () => (job = null),
    waiting: () => waiting() >= 0,
    plow: ({ x, y }) => {
      const bed = beds.find((b) => Math.abs(b.y + snowAt.top - y) < 6 && x >= b.x + snowAt.left && x <= b.x + snowAt.left + b.h.length * cell);
      if (!bed) return;
      const at = Math.floor((x - snowAt.left - bed.x) / cell);
      for (let i = -6; i <= 6; i++) if (bed.h[at + i] !== undefined) bed.h[at + i] = 0;
      snowed = true;
    },
  };

  const sizes = new ResizeObserver(() => {
    measure();
    if (tree.complete) draw(performance.now());
  });
  for (const el of [box, document.getElementById("list"), document.getElementById("connect")]) if (el) sizes.observe(el);
  const seen = new IntersectionObserver(([e]) => (onScreen = e.isIntersecting));
  seen.observe(box);
  tree.onload = () => {
    measure();
    draw(performance.now());
    stage.tree = me;
    ready();
    if (!still.matches) frame = requestAnimationFrame(tick);
  };
  tree.src = TREE_PNG;
  // With motion off there are no frames: what changes is drawn now and then.
  const slow = still.matches ? window.setInterval(() => tree.complete && draw(performance.now()), 500) : 0;

  return {
    refuse: (i: number) => (shaking = { i, t0: performance.now() }),
    stop() {
      cancelAnimationFrame(frame);
      window.clearInterval(slow);
      star?.canvas.remove();
      sizes.disconnect();
      seen.disconnect();
      tree.onload = null;
      if (stage.tree === me) stage.tree = null;
    },
  };
}

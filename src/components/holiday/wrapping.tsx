"use client";

import { useEffect, useRef } from "react";
import { BOXES, drawBox, drawRobot, GROUND } from "@/components/holiday/art";

// What decorates the window a gift opens in (tree.tsx): it looks like the gift itself, torn open. Its wrapping paper is
// left at the top and the bottom, with its bow, and there are fairy lights around it and the robot on its edge. GiftRow is
// the line of five small gifts at its bottom. Both are only pictures: they let every click through and say nothing to a
// screen reader. With motion turned off they stand still.

/** How far the drawing goes above the window, and beside it on wide screens: the same as in the canvas's classes below. */
const ABOVE = 90;
/** The moment that is drawn when nothing may move: the robot waves. */
const STILL = 1460;
const FRAME_MS = 45;
/** Red, gold, green and blue, as the bulb and its light. */
const BULBS = [["#FF5A52", "255,90,82"], ["#FFCE00", "255,206,0"], ["#4CC97F", "76,201,127"], ["#6FA8FF", "111,168,255"]];
/** For each gift in BOXES, which bulb has the colour of its paper: that one is white there. */
const LOST = [0, 3, -1, 1, 2, 1];
const WHITE = ["#FFFFFF", "255,255,255"];
/** The size of a square of the paper and the bow, and how round the window's corners are. */
const CELL = 4;
const ROUND = 12;
/** A bow of 33 by 15: r is the ribbon, R its shade, h its light, k and K the knot. */
const BOW = [
  "...rrrrrr...............rrrrrr...",
  ".rrhhhhrrrr...........rrrrhhhrRr.",
  "rrhhrrrrrrrrr.......rrrrrrrrhhrRR",
  "rhhrrRRRRrrrrrr...rrrrrrRRRRrrrRR",
  "rhrrRRRRRRRrrrrkkkrrrrRRRRRRRrrRR",
  "rhrrrRRRRRRRRrkhhkKrRRRRRRRRrrrRR",
  "rrrrrrrRRRRRRrkhkkKrRRRRRRrrrrrRR",
  ".rrrrrrrrrrrrrkkkkKrrrrrrrrrrrRR.",
  "..RRrrrrrrrrrr.KKK.rrrrrrrrrRRR..",
  "....RRRRRRrrr.rr.rr.rrrRRRRRR....",
  "..........rrrrR...Rrrrr..........",
  ".........rrrrR.....Rrrrr.........",
  "........rrrrR.......Rrrrr........",
  ".......rrrrR.........Rrrrr.......",
  ".......rr.RR.........RR.rr.......",
];
/** The light on a bow and the dark of its knot, by the colour of the ribbon. */
const SATIN: Record<string, [string, string]> = { "#F6F7FA": ["#FFFFFF", "#9FB2BE"], "#FFCE00": ["#FFF0A0", "#8F6500"], "#34343B": ["#5A5A64", "#111114"], "#D3222A": ["#F0605A", "#6E0E16"] };
const FLAKE = ["..s..", "s.s.s", ".sss.", "s.s.s", "..s.."];

type Ctx = CanvasRenderingContext2D;
type Dot = (x: number, y: number, w: number, h: number, color: string) => void;
/** A number from 0 to 1 that is always the same for the same i and k. */
const noise = (i: number, k = 1) => Math.abs(Math.sin(i * 12.9898 + k * 78.233) * 43758.5453) % 1;

/** Squares of `cell` pixels counted from x and y, on whole screen pixels so no hairlines show between two of them. */
const dotter = (ctx: Ctx, cell: number, left = 0, top = 0): Dot => (x, y, w, h, color) => {
  const sharp = ctx.getTransform().a;
  const at = (v: number) => Math.round(v * sharp) / sharp;
  const [x0, y0] = [at(left + x * cell), at(top + y * cell)];
  ctx.fillStyle = color;
  ctx.fillRect(x0, y0, at(left + (x + w) * cell) - x0, at(top + (y + h) * cell) - y0);
};

/** A canvas that is drawn again and again while it is there, or only when its size changes if nothing may move. */
function useDrawing(draw: (ctx: Ctx, w: number, h: number, now: number, still: boolean) => void) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const latest = useRef(draw);
  useEffect(() => {
    latest.current = draw;
  });
  useEffect(() => {
    const c = canvas.current;
    const ctx = c?.getContext("2d");
    if (!c || !ctx) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let frame = 0;
    let drawn = 0;
    const paint = (now: number) => {
      const [w, h, sharp] = [c.clientWidth, c.clientHeight, Math.min(window.devicePixelRatio || 1, 2)];
      if (!w || !h) return;
      const [wide, high] = [Math.round(w * sharp), Math.round(h * sharp)];
      if (c.width !== wide || c.height !== high) Object.assign(c, { width: wide, height: high });
      ctx.setTransform(sharp, 0, 0, sharp, 0, 0);
      ctx.clearRect(0, 0, w, h);
      latest.current(ctx, w, h, still ? STILL : now, still);
    };
    const tick = (now: number) => {
      frame = requestAnimationFrame(tick);
      if (now - drawn < FRAME_MS) return;
      drawn = now;
      paint(now);
    };
    // The window grows when its example is opened. Drawn at once, or the lights would be stretched for a moment.
    const sizes = new ResizeObserver(() => paint(performance.now()));
    sizes.observe(c);
    if (!still) frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      sizes.disconnect();
    };
  }, []);
  return canvas;
}

/** `n` columns of wrapping paper with the ribbon down its middle, from `from` to `to`; one of them is where it was torn. */
function drawPaper(dot: Dot, n: number, [body, shade, light, ribbon, ribbonShade]: string[], from: (x: number) => number, to: (x: number) => number, tornAt: "top" | "bottom") {
  const mid = Math.floor(n / 2) - 3;
  for (let x = 0; x < n; x++) {
    const [a, b] = [from(x), to(x)];
    const tied = x >= mid && x < mid + 7;
    dot(x, a, 1, b - a, tied ? (x > mid + 4 ? ribbonShade : ribbon) : body);
    // A tear shows the paper's white back, with a little shade beside it.
    const edge = tornAt === "top" ? a : b - 1;
    if (!tied) dot(x, edge, 1, 1, shade);
    dot(x, tornAt === "top" ? edge - 1 : edge + 1, 1, 1, "#E9E4D6");
  }
  const print = (x: number, y: number) => x >= 0 && x < n && (x < mid || x >= mid + 7) && y > from(x) + (tornAt === "top" ? 1 : -1) && y < to(x) - (tornAt === "bottom" ? 2 : 0) && dot(x, y, 1, 1, light);
  for (let j = 0; j < 4; j++)
    for (let i = -1; i < n / 18; i++) {
      const [x, y] = [i * 18 + (j % 2 ? 9 : 0) + 4, 2 + j * 9];
      FLAKE.forEach((row, b) => [...row].forEach((c, a) => c === "s" && print(x + a, y + b)));
      print(x + 11, y + 6);
    }
}

/** One bulb at x and y, hanging down, or pointing to the left (-1) or the right (1) at a side of the window. */
function drawBulb(ctx: Ctx, x: number, y: number, [color, light]: string[], side: -1 | 0 | 1, on: boolean) {
  if (on) {
    const [cx, cy] = [x + 5 * side, side ? y : y + 5];
    const glow = ctx.createRadialGradient(cx, cy, 1, cx, cy, 19);
    glow.addColorStop(0, `rgba(${light},.42)`);
    glow.addColorStop(1, `rgba(${light},0)`);
    ctx.fillStyle = glow;
    ctx.fillRect(cx - 20, cy - 20, 40, 40);
  }
  /** `across` the wire and `out` from it, whichever way the bulb points. */
  const part = (across: number, out: number, wide: number, long: number, fill: string) => {
    ctx.fillStyle = fill;
    if (side) ctx.fillRect(x + (side > 0 ? out : -out - long), y + across, long, wide);
    else ctx.fillRect(x + across, y + out, wide, long);
  };
  part(-3, 0, 6, 3, "#3A3A42");
  ctx.globalAlpha = on ? 1 : 0.38;
  part(-3, 3, 6, 6, color);
  part(-1.5, 9, 3, 3, color);
  if (on) part(-3, 3, 3, 3, "#fff");
  ctx.globalAlpha = 1;
}

/** Around and over the window; `gift` is the place in BOXES of the gift it was. Its parent is as big as the window. */
export function GiftWrapping({ gift }: { gift: number }) {
  const canvas = useDrawing((ctx, w, _h, now, still) => {
    const own = ctx.canvas.parentElement;
    if (!own) return;
    const [wide, high] = [own.clientWidth, own.clientHeight];
    const left = (w - wide) / 2;
    const right = left + wide;
    const { colors } = BOXES[gift];

    // The paper, in the window's round corners. A phone's window stands on the bottom of the screen.
    const n = Math.ceil(wide / CELL);
    const rows = Math.ceil(high / CELL);
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(left, ABOVE, wide, high, left ? ROUND : [ROUND, ROUND, 0, 0]);
    ctx.clip();
    const paper = dotter(ctx, CELL, left, ABOVE);
    drawPaper(paper, n, colors, () => 0, (x) => 26 + Math.round(3.2 * Math.sin(x / 9 + 1) + 2 * Math.sin(x / 3.1) + noise(x) * 1.6) + (Math.min(x, n - x) < 10 ? 2 : 0), "bottom");
    drawPaper(dotter(ctx, CELL, left, ABOVE + high - rows * CELL), n, colors, (x) => rows - 5 + Math.round(1.8 * Math.sin(x / 8 + 4) + 1.1 * Math.sin(x / 2.7) + noise(x, 2) * 1.2), () => rows, "top");
    ctx.restore();

    // The wire hangs in bows along the top, and runs down both sides where there is room beside the window.
    let bulbs = 0;
    const bulb = (x: number, y: number, side: -1 | 0 | 1) => {
      const i = bulbs++;
      const kind = BULBS[i % BULBS.length];
      // A bulb in the colour of the paper would be lost on it.
      drawBulb(ctx, Math.round(x), Math.round(y), !side && (LOST[gift] === i % BULBS.length) ? WHITE : kind, side, still ? i % 3 !== 1 : Math.floor(now / 520 + i * 1.7) % 3 !== 0);
    };
    const wire = (x: number, y: number, color: string) => {
      ctx.fillStyle = color;
      ctx.fillRect(Math.round(x / 2) * 2, Math.round(y / 2) * 2, 2, 2);
    };
    const bows = wide > 480 ? 4 : 3;
    const one = wide / bows;
    const sag = (t: number) => ABOVE + 5 + 76 * t * (1 - t);
    for (let b = 0; b < bows; b++) {
      for (let t = 0; t <= 1; t += 1 / one) wire(left + (b + t) * one, sag(t), "#12401F");
      for (const t of [0.12, 0.37, 0.63, 0.88]) bulb(left + (b + t) * one, sag(t), 0);
    }
    if (left > 16)
      for (const side of [-1, 1] as const)
        for (let y = 6; y < high; y++) {
          const x = (side < 0 ? left : right) + side * (3 + 3 * Math.sin(y / 21));
          wire(x, ABOVE + y, "#2F9A5C");
          if (y % 44 === 34) bulb(x, ABOVE + y, side);
        }

    // The bow stands out over the edge.
    const [, , , ribbon, ribbonShade] = colors;
    const [light, dark] = SATIN[ribbon] ?? [ribbon, ribbonShade];
    const satin: Record<string, string> = { r: ribbon, R: ribbonShade, h: light, k: ribbon, K: dark };
    BOW.forEach((row, j) => [...row].forEach((c, i) => satin[c] && paper(Math.floor(n / 2) - 16 + i, j - 7, 1, 1, satin[c])));

    // The robot sits on the edge, swings its legs and waves.
    const swing = Math.sin(now / 380) > 0;
    drawRobot(ctx, { x: left + (wide > 480 ? 84 : 60), y: ABOVE + 13, footL: [-2, swing ? 0 : 1], footR: [1, swing ? 1 : 0], armL: [-6, -5], armR: Math.floor(now / 380) % 2 ? [8, -13] : [7, -15], eyes: now % 3600 < 150 ? "blink" : "happy" }, CELL);
  });
  return <canvas ref={canvas} aria-hidden className="pointer-events-none absolute -top-[90px] left-0 z-10 h-[calc(100%+90px)] w-full max-w-none sm:-left-10 sm:h-[calc(100%+100px)] sm:w-[calc(100%+5rem)]" />;
}

/** The five gifts in a row. `opened` by this visitor: its lid is off. Still closed: faint, but for the next one to come. */
export function GiftRow({ gifts }: { gifts: { opened: boolean; locked: boolean }[] }) {
  const next = gifts.findIndex((g) => g.locked);
  const canvas = useDrawing((ctx, _w, _h, now, still) => {
    gifts.forEach(({ opened, locked }, i) => {
      // One that is ready hops now and then, as it does under the tree.
      const beat = (now + i * 160) % 2400;
      const hop = !opened && !locked && !still && beat < 350 ? -Math.round(Math.sin((beat / 350) * Math.PI) * 2) : 0;
      ctx.globalAlpha = locked && i !== next ? 0.45 : 1;
      drawBox(dotter(ctx, 2, 0, (15 - GROUND) * 2), { ...BOXES[i], x: 2 + i * 14, w: 8, h: 7 }, { open: opened, dy: hop });
      ctx.globalAlpha = 1;
    });
  });
  return <canvas ref={canvas} aria-hidden className="h-8 w-36 shrink-0" />;
}

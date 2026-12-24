"use client";

import { useEffect, useRef } from "react";

// Holiday snow over the whole site, in square pixels like the tree and the robot (components/holiday). It falls behind
// the content of the page, so text, cards and buttons stay clear of it, and starts below the header, whose blur would
// otherwise be redrawn on every frame. It is only a decoration: nothing is drawn when the visitor has motion turned off,
// and a browser tab in the background stops drawing by itself.
type Flake = { x: number; y: number; size: number; fall: number; sway: number; phase: number; alpha: number };

const between = (min: number, max: number) => min + Math.random() * (max - min);

// Near flakes are bigger, brighter and faster than far ones. Speeds are in pixels a second.
function flake(w: number, h: number): Flake {
  const near = Math.random() ** 1.6;
  return {
    x: Math.random() * w,
    y: Math.random() * h,
    size: near > 0.8 ? 6 : near > 0.35 ? 4 : 3,
    fall: 34 + near * 62 + between(0, 12),
    sway: between(8, 24),
    phase: between(0, Math.PI * 2),
    alpha: 0.14 + near * 0.22,
  };
}

export function Snowfall() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const still = matchMedia("(prefers-reduced-motion: reduce)");
    let w = 0;
    let h = 0;
    let flakes: Flake[] = [];
    let frame = 0;
    let last = 0;

    const resize = () => {
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      const dpr = Math.min(devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      // A phone's address bar changes the height as the page scrolls: keep the flakes there are, and only add or drop
      // what the new size needs.
      const count = Math.min(220, Math.round((width * height) / 7000));
      flakes = flakes.slice(0, count).map((f) => ({ ...f, x: w ? (f.x / w) * width : f.x }));
      while (flakes.length < count) flakes.push(flake(width, height));
      w = width;
      h = height;
    };

    const paint = (now: number) => {
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = "#fff";
      for (const f of flakes) {
        ctx.globalAlpha = f.alpha;
        ctx.fillRect(f.x + Math.sin(now / 1600 + f.phase) * f.sway, f.y, f.size, f.size);
      }
    };

    const draw = (now: number) => {
      // After a pause (a tab in the background) go on from where the snow was, without a jump.
      const dt = Math.min((now - last) / 1000, 0.05);
      last = now;
      for (const f of flakes) {
        f.y += f.fall * dt;
        if (f.y > h + 6) {
          f.y = -6;
          f.x = Math.random() * w;
        }
      }
      paint(now);
      frame = requestAnimationFrame(draw);
    };

    const start = () => {
      cancelAnimationFrame(frame);
      ctx.clearRect(0, 0, w, h);
      if (still.matches) return;
      last = performance.now();
      frame = requestAnimationFrame(draw);
    };

    // Setting a canvas's size empties it, so draw again at once, or the snow would blink on every resize.
    const ro = new ResizeObserver(() => {
      resize();
      if (!still.matches) paint(performance.now());
    });
    resize();
    ro.observe(canvas);
    start();
    still.addEventListener("change", start);
    return () => {
      cancelAnimationFrame(frame);
      ro.disconnect();
      still.removeEventListener("change", start);
    };
  }, []);

  return (
    <canvas
      ref={ref}
      aria-hidden="true"
      className="pointer-events-none fixed inset-x-0 top-16 -z-10 h-[calc(100%-4rem)] w-full sm:top-18 sm:h-[calc(100%-4.5rem)] print:hidden"
    />
  );
}

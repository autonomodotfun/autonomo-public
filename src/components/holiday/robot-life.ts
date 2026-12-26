import { drawFire, drawRobot, drawSnowman, GOLD, snowballs, type P, type Pose } from "@/components/holiday/art";
import { clamp, stage, type RobotStage, type Spot } from "@/components/holiday/stage";
import { PAGE_THOUGHTS, THOUGHTS } from "@/components/holiday/thoughts";

// The robot's life, on whatever page the visitor is on. It looks for things to stand on that are on the screen now: the
// headlines, the cards and the yellow buttons, and the snow under the tree on the homepage. It climbs up to what is near,
// takes its rocket to what is far up, and comes down under a parachute. When the visitor scrolls away or opens another
// page, it comes after them. When nobody has moved for a while it falls asleep, and it wakes up in its own way for each
// visitor. On the homepage the snow under the tree is its home: it wakes up there, comes back to it, and waves with a
// heart. In between it has whims (see whim()): it builds a snowman, climbs the tree, or plays that it is an astronaut.
// Nothing on the page is moved or changed, except that a button dips when it lands on it.
//
// It is drawn on one small canvas that goes where the robot goes, inside a layer as large as the page (robot.tsx). While
// someone types, it sits still.

/** Something to stand on, in pixels of the page. `y` is its top edge. */
type Surface = { el: Element; kind: "mound" | "text" | "card" | "button"; left: number; right: number; y: number };
type Step = { ms: number; pose: (u: number, t: number) => Partial<Pose>; done?: () => void };
/** Worked out when its turn comes, from where the robot is then: a step, or more plans to do first. */
type Plan = () => Step | Plan[];
/** What it made: a snowman (one ball, two, three, then its face) or a campfire (wood, burning, ashes), `x` along `on`. */
type Thing = { kind: "man" | "fire"; canvas: HTMLCanvasElement; on: Surface; x: number; parts: number; look: number; until: number };
type Bit = { x: number; y: number; vx: number; vy: number; born: number; ms: number; color: string; size: number };

export type RobotLife = RobotStage & { page: (path: string) => void; poke: () => void; woah: (text: string) => void; stop: () => void };

const HELLO_KEY = "autonomo-robot-hello";
/** The canvas: its size, and where the robot's feet are in it. */
const [W, H, FX, FY] = [460, 420, 230, 300];
/** Rises up to this many pixels are climbed; higher ones take the rocket. */
const CLIMB = 190;
/** Nobody has touched the page for this long: it goes to sleep. */
const SLEEP_AFTER_MS = 70_000;
const MOST_SNOWMEN = 3;
/** Parts of the site where it builds nothing. */
const KEEP_CLEAR = "#apis, form, dialog, table";
const FIRE_MS = 50_000;

const mix = (a: number, b: number, u: number) => a + (b - a) * u;
const ease = (u: number) => u * u * (3 - 2 * u);
const between = (a: number, b: number) => a + Math.random() * (b - a);
const pick = <T>(list: T[]) => list[Math.floor(Math.random() * list.length)];

const UP: Partial<Pose> = { armL: [-7, -14], armR: [7, -14] };
/** Two steps a turn: a foot on the ground goes back, and comes forward in the air. */
const stride = (p: number): Partial<Pose> => ({
  footL: [-1 - 2.6 * Math.cos(p), -Math.max(0, Math.sin(p)) * 2.4],
  footR: [1 + 2.6 * Math.cos(p), -Math.max(0, -Math.sin(p)) * 2.4],
  armL: [-5 + 1.8 * Math.cos(p), -4],
  armR: [5 - 1.8 * Math.cos(p), -4],
  by: -Math.abs(Math.sin(p)) * 1.2,
  tilt: Math.sin(p) * 0.8,
});
const blink = (t: number, eyes: Pose["eyes"] = "open") => (t % 2600 < 130 ? "blink" : eyes);
const rest = (t: number, eyes: Pose["eyes"] = "open"): Partial<Pose> => ({ by: Math.sin(t / 330) > 0.55 ? 1 : 0, eyes: blink(t, eyes) });
const CALM: Partial<Pose> = { stick: undefined, canopy: 1, sink: 0, rot: 0, sq: 0, tilt: 0, look: 0, by: 0, up: false, ball: 0, heart: false, ride: null, armL: undefined, armR: undefined, footL: undefined, footR: undefined };

const ASLEEP: Partial<Pose> = { by: 2, eyes: "blink", armL: [-5, -4], armR: [4, -4], footL: [3, 0], footR: [6, 0] };

/** What it says when it follows someone to a page. */
const PAGE_LINES: [string, string[]][] = [
  ["/playground", ["ooh, a playground!", "can I play too?"]],
  ["/docs", ["so many words", "shh, I'm reading"]],
  ["/projects", ["so many APIs!", "let's look!"]],
  ["/partners", ["friends!"]],
  ["/roadmap", ["are we there yet?"]],
  ["/token", ["shiny!"]],
  ["/arena", ["fight fight fight!"]],
  ["/burn", ["hot hot hot!"]],
];

export function startLife(layer: HTMLElement, canvas: HTMLCanvasElement, bubble: HTMLElement, handle: HTMLElement): RobotLife {
  const ctx = canvas.getContext("2d");
  const still = window.matchMedia("(prefers-reduced-motion: reduce)");
  let cell = 3;
  let me: Pose = { x: 0, y: -999 };
  let on: Surface | null = null;
  let plans: Plan[] = [];
  let step: Step | null = null;
  let began = 0;
  let bits: Bit[] = [];
  let ball: { from: P; to: P; t0: number; ms: number } | null = null;
  let said: { until: number; at: Spot | null; w: number; h: number } = { until: 0, at: null, w: 0, h: 0 };
  let busy = false; // opening a gift
  let news = ""; // what to be surprised about, once it stands
  let greeting: string[] = [];
  let away = 0; // how long it has been off the screen
  let nextTry = 0;
  let checked = 0;
  let hinted = 0;
  let lastTurns: string[] = [];
  const had = new Set<string>();
  let pokes: number[] = [];
  let mouse: number | null = null;
  let frame = 0;
  let last = 0;
  let stopped = false;
  let sleeping: "no" | "first" | "idle" = "no";
  let wakeAt = 0;
  let touched = performance.now();
  let arrived = performance.now(); // on this page
  let rolling = 0; // the size of the snowball it pushes
  let zs: { x: number; y: number; born: number }[] = [];
  // Each on a small canvas of its own: they stay where they are while the robot goes on.
  let things: Thing[] = [];
  let painted = 0;

  // ---------- the page around it ----------

  const headerHeight = () => document.querySelector("body > header")?.getBoundingClientRect().height ?? 0;

  function measure(el: Element, kind: Surface["kind"]): Surface | null {
    const [sx, sy] = [window.scrollX, window.scrollY];
    if (kind === "mound") return stage.tree && el.isConnected ? { kind, ...stage.tree.mound() } : null;
    let r = el.getBoundingClientRect();
    let y = r.top;
    let inset = kind === "button" ? 4 * cell : 8 * cell;
    if (kind === "text") {
      // The first line only, and the top of its capitals rather than of its line.
      const range = document.createRange();
      range.selectNodeContents(el);
      const rects = [...range.getClientRects()].filter((x) => x.width > 2);
      if (!rects.length) return null;
      const size = parseFloat(getComputedStyle(el).fontSize);
      const line = rects.filter((x) => Math.abs(x.top - rects[0].top) < size / 2);
      const left = Math.min(...line.map((x) => x.left));
      r = new DOMRect(left, rects[0].top, Math.max(...line.map((x) => x.right)) - left, rects[0].height);
      y = r.top + (r.height - size) / 2 + size * 0.16;
      inset = 4 * cell;
    }
    if (r.width < inset * 2 + 24) return null;
    return { el, kind, left: r.left + sx + inset, right: r.right + sx - inset, y: y + sy - 1 };
  }

  /** What is on the screen to stand on now. */
  function around(): Surface[] {
    const top = headerHeight() + 16 * cell;
    const found: Surface[] = [];
    const see = (el: Element, kind: Surface["kind"]) => {
      // Parts of a page it stays off altogether, like someone's keys and their limits.
      if (el.closest("[data-robot-off]")) return;
      const box = el.getBoundingClientRect();
      if (box.top < top - 20 || box.top > window.innerHeight - 12 || box.width < 60) return;
      const s = measure(el, kind);
      if (!s) return;
      const [x, y] = [(s.left + s.right) / 2 - window.scrollX, s.y - window.scrollY];
      if (y < top || y > window.innerHeight - 8 || s.left < 0 || s.right > document.documentElement.clientWidth) return;
      // Really there, and not under something else or scrolled out of its box.
      if (kind !== "mound" && !document.elementsFromPoint(x, y + (kind === "text" ? 8 : 4)).includes(el)) return;
      if (!found.some((f) => Math.abs(f.y - s.y) < 6 && Math.abs(f.left - s.left) < 6)) found.push(s);
    };
    for (const el of document.querySelectorAll("main h1, main h2, main h3")) see(el, "text");
    for (const el of document.querySelectorAll("main .btn-brand")) see(el, "button");
    for (const el of document.querySelectorAll("footer")) see(el, "card");
    let cards = 0;
    for (const el of document.querySelectorAll('main [class*="rounded"][class*="border"]')) {
      if (cards > 80) break;
      if (el.clientWidth < 200 || el.clientHeight < 80) continue;
      cards++;
      see(el, "card");
    }
    const mound = stage.tree?.mound();
    if (mound) {
      const y = mound.y - window.scrollY;
      if (y > top && y < window.innerHeight - 8) found.push({ kind: "mound", ...mound });
    }
    return found;
  }

  const typing = () => {
    const el = document.activeElement;
    return el instanceof HTMLElement && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
  };
  const covered = () => document.querySelector("dialog[open]") !== null;

  // ---------- small things ----------

  const puff = (x: number, y: number, n = 12, colors = ["#fff", "#fff", "#DDE3EC"], power = 1) => {
    for (let i = 0; i < n; i++) {
      const a = Math.PI * between(0.08, 0.92);
      const v = between(0.05, 0.16) * power;
      bits.push({ x, y, vx: Math.cos(a) * v, vy: -Math.sin(a) * v * 1.4, born: performance.now(), ms: between(450, 800), color: pick(colors), size: pick([1, 1, 1.4]) * cell });
    }
  };
  const smoke = (x: number, y: number) => bits.push({ x: x + between(-4, 4), y, vx: between(-0.02, 0.02), vy: 0.05, born: performance.now(), ms: 600, color: pick(["#DDE3EC", "#A7A9B2", "#6D6F78"]), size: pick([1, 2]) * cell });

  const say = (text: string, at?: Spot, ms = 2400) => {
    bubble.textContent = text;
    bubble.style.visibility = "visible";
    said = { until: performance.now() + ms, at: at ?? null, w: bubble.offsetWidth, h: bubble.offsetHeight };
  };
  /** Which way its eyes turn to follow the mouse. */
  const glance = () => (mouse === null ? 0 : clamp(Math.round((mouse - me.x) / 60), -1, 1) * (me.flip ? -1 : 1));

  // ---------- getting around ----------

  const wait = (ms: number, how: (t: number) => Partial<Pose> = (t) => ({ ...rest(t), look: glance() })): Plan => () => ({ ms, pose: (_, t) => how(t) });
  const lookAround = (): Plan => wait(700, (t) => ({ ...rest(t), look: t < 350 ? -1 : 1 }));

  const walk = (to: (s: Surface) => number, speed = 0.045): Plan => () => {
    if (!on) return [];
    const x0 = me.x;
    const x1 = clamp(to(on), on.left, on.right);
    const far = Math.abs(x1 - x0);
    if (far < 3) return [];
    // One turn of the legs covers what the feet really move, so they don't slip.
    const turn = (Math.PI * 2) / (10.4 * cell);
    return { ms: far / speed + 120, pose: (u, t) => ({ x: mix(x0, x1, mix(u, ease(u), 0.35)), flip: x1 < x0, ...stride(far * mix(u, ease(u), 0.35) * turn), eyes: blink(t) }) };
  };

  const land = (s: Surface, hard = true) => {
    on = s;
    me = { ...me, ...CALM, y: s.y };
    puff(me.x, s.y, hard ? 12 : 6);
    // A button dips under its weight.
    if (s.kind === "button") s.el.animate([{ translate: "0 0" }, { translate: "0 4px" }, { translate: "0 0" }], { duration: 220, easing: "ease-out" });
  };
  const squash = (ms = 240): Plan => () => ({ ms, pose: (u) => ({ sq: 0.28 * (1 - u) * Math.cos(u * 5), eyes: u < 0.5 ? "shut" : "open" }) });

  /** A jump of its own, for something close by. */
  const jump = (s: Surface, tx: number, turns = 0): Plan[] => [
    () => ({ ms: 180, pose: (u) => ({ sq: 0.24 * ease(u), flip: tx < me.x, eyes: "mad", armL: [-7, -3], armR: [7, -3] }) }),
    () => {
      const [x0, y0] = [me.x, me.y];
      const now = measure(s.el, s.kind) ?? s;
      const high = Math.max(12 * cell, y0 - now.y + 9 * cell);
      // Up fast, slower at the top, and down again: from y0 to its top, then to the place it lands.
      const up = Math.sqrt(high);
      const down = Math.sqrt(high - (y0 - now.y));
      const part = up / (up + down);
      return {
        ms: clamp((up + down) * 26, 380, 900),
        pose: (u) => {
          const y = u < part ? y0 - high * (1 - (1 - u / part) ** 2) : y0 - high + (high - y0 + now.y) * ((u - part) / (1 - part)) ** 2;
          return { x: mix(x0, tx, u), y, flip: tx < x0, rot: (tx < x0 ? -1 : 1) * turns * Math.PI * 2 * ease(u), eyes: u < part ? "happy" : "wide", up: u > part, sq: -0.08, footL: [-3, -1], footR: [3, -2], ...UP };
        },
        done: () => land(now),
      };
    },
    squash(),
  ];

  /** Up to an edge by its hands: a leap at it, hand over hand, a slip, and over the top. */
  const climb = (s: Surface, tx: number): Plan[] => {
    const low = () => Math.max(s.y + 14 * cell, Math.min(me.y - 7 * cell, s.y + 40 * cell));
    let from = 0;
    return [
      () => ({ ms: 420, pose: (_, t) => ({ ...rest(t), flip: tx < me.x, armL: [-6, -13], armR: [6, -13], look: 0, tilt: 1 }) }),
      () => ({ ms: 160, pose: (u) => ({ sq: 0.26 * u, eyes: "mad" }) }),
      () => {
        s = measure(s.el, s.kind) ?? s;
        const [x0, y0] = [me.x, me.y];
        from = low();
        return { ms: 340, pose: (u) => ({ x: mix(x0, tx, ease(u)), y: mix(y0, from, 1 - (1 - u) ** 2), sq: -0.1, eyes: "wide", armL: [-5, -15], armR: [5, -15], footL: [-3, 0], footR: [3, -1] }), done: () => (on = null) };
      },
      () => {
        const top = s.y + 14 * cell;
        const holds = Math.max(2, Math.round((from - top) / (5 * cell)));
        return {
          ms: holds * 260 + 500,
          pose: (u, t) => {
            // Up in pulls, and once it slips down a little.
            const k = u * holds;
            const y = mix(from, top, clamp((Math.floor(k) + ease(clamp((k % 1) * 1.6))) / holds));
            const slip = u > 0.55 && u < 0.72 ? Math.sin(((u - 0.55) / 0.17) * Math.PI) : 0;
            const arm = Math.floor(k) % 2 ? 1 : -1;
            return { y: y + slip * 5 * cell, eyes: slip > 0.1 ? "wide" : "mad", tilt: arm, armL: [-5, slip ? -6 + Math.sin(t / 30) * 3 : -14 - arm], armR: [5, -14 + arm - slip * 4], footL: [-3, -1 + arm], footR: [3, -1 - arm] };
          },
        };
      },
      // It hangs there, legs kicking, then pulls itself over.
      wait(450, (t) => ({ eyes: "shut", tilt: 0, armL: [-5, -14], armR: [5, -14], footL: [-2 + Math.sin(t / 60) * 2, 0], footR: [2 + Math.sin(t / 60) * 2, -1] })),
      () => {
        const y0 = s.y + 14 * cell;
        return {
          ms: 520,
          pose: (u) => {
            const y = mix(y0, s.y, ease(u));
            const hand = Math.min(-4, (s.y - y) / cell);
            return { y, eyes: "mad", armL: [-6, hand], armR: [6, hand], footL: [-2, 0], footR: [u > 0.4 ? 5 : 2, u > 0.4 ? -4 * (1 - u) : 0] };
          },
          done: () => land(s, false),
        };
      },
      wait(650, (t) => ({ eyes: "happy", by: -Math.abs(Math.sin(t / 105)) * 2, ...UP })),
    ];
  };

  /**
   * On its rocket: it shakes, lifts off slowly, leans into the way it goes, slows down over the place and sets down on its
   * flame. `quick` leaves out the waiting.
   */
  const rocket = (s: Surface, tx: number, quick = false): Plan[] => {
    let hover: P = [tx, s.y - 9 * cell];
    const seat: Partial<Pose> = { ride: "rocket", armL: [6, -8], armR: [8, -11] };
    return [
      ...(quick || !on
        ? []
        : [
            wait(420, (t) => ({ ...rest(t, "happy"), ...seat })),
            // The engine warms up: smoke along the ground, and everything shakes.
            wait(750, (t) => {
              if (Math.random() < 0.35) puff(me.x + (me.flip ? -9 : 9) * cell, me.y, 1, ["#DDE3EC", "#A7A9B2"], 1.2);
              return { ...seat, eyes: "shut", by: Math.sin(t / 18) > 0 ? 1 : 0, rot: Math.sin(t / 23) * 0.03 };
            }),
          ]),
      () => {
        s = measure(s.el, s.kind) ?? s;
        const from: P = [me.x, me.y];
        hover = [tx, s.y - 9 * cell];
        const top = window.scrollY + headerHeight() + 22 * cell;
        const rise = Math.max(Math.min(from[1], hover[1]) - Math.max(top, Math.min(from[1], hover[1]) - 34 * cell), 6 * cell);
        // A curve that leaves straight up and arrives from right above.
        const mid: [P, P] = [[from[0], Math.min(from[1], hover[1]) - rise], [hover[0], hover[1] - rise]];
        const place = (u: number): P => {
          const v = u * u * (3 - 2 * u) * 0.6 + u ** 1.5 * 0.4;
          const w = 1 - v;
          return [0, 1].map((i) => w ** 3 * from[i] + 3 * w * w * v * mid[0][i] + 3 * w * v * v * mid[1][i] + v ** 3 * hover[i]) as P;
        };
        on = null;
        const ms = clamp((Math.hypot(hover[0] - from[0], hover[1] - from[1]) + rise * 2) * (quick ? 1.7 : 3.2), 800, quick ? 1100 : 3200);
        let puffed = 0;
        return {
          ms,
          pose: (u, t) => {
            const [x, y] = place(u);
            const speed = (place(Math.min(1, u + 0.02))[0] - place(Math.max(0, u - 0.02))[0]) / (0.04 * ms);
            const lean = Math.tanh(speed * 1.8) * 0.6;
            if (t - puffed > 40) {
              puffed = t;
              const side = hover[0] < from[0] ? -9 : 9;
              smoke(x + (side * Math.cos(lean) - 6 * Math.sin(lean)) * cell, y + 3 * cell);
            }
            return { ...seat, x, y: y + Math.sin(t / 70) * 0.8, flip: hover[0] < from[0], rot: lean + Math.sin(t / 45) * 0.02, eyes: u < 0.25 ? "wide" : blink(t, "happy"), footL: [-4 - speed * 3, Math.sin(t / 90)], footR: [0 - speed * 3, 1 - Math.sin(t / 90)] };
          },
        };
      },
      // It hangs over the place on its flame, and comes down slowly.
      () => ({
        ms: quick ? 320 : 950,
        pose: (u, t) => {
          if (Math.random() < 0.3 * u) puff(me.x + (me.flip ? -9 : 9) * cell, s.y, 1, ["#DDE3EC", "#A7A9B2"], 1.3);
          return { ...seat, x: hover[0] + Math.sin(t / 160) * 2 * (1 - u), y: mix(hover[1], s.y, u * u * (3 - 2 * u)) - Math.sin(u * Math.PI) * 1.5 * cell, rot: Math.sin(t / 190) * 0.05 * (1 - u), eyes: "open", look: 0, footL: [-3, 0], footR: [1, 0] };
        },
        done: () => land(s, false),
      }),
      squash(),
    ];
  };

  /**
   * Down under its parachute. It steps off and falls, the parachute opens with a jerk, and it swings below it, less and less,
   * until its feet touch and the parachute comes down beside it. From the edge of the screen it is open already.
   */
  const chute = (s: Surface, tx: number, quick = false): Plan[] => {
    const open = !on;
    return [
      ...(open
        ? []
        : [
            (): Step => {
              const x0 = me.x;
              const y0 = me.y;
              const dir = tx < x0 ? -1 : 1;
              return {
                ms: quick ? 240 : 520,
                pose: (u) => ({ x: x0 + dir * 7 * cell * ease(u), y: y0 - 5 * cell * Math.sin(u * Math.PI * 0.85), flip: dir < 0, sq: u < 0.2 ? 0.15 : 0, eyes: "wide", up: u > 0.6, ...UP }),
                done: () => {
                  on = null;
                },
              };
            },
          ]),
      () => {
        s = measure(s.el, s.kind) ?? s;
        const [x0, y0] = [me.x, me.y];
        on = null;
        const drop = Math.max(20, s.y - y0);
        // Free fall first, then the parachute slows it down to a steady float.
        const free = open ? 0 : drop > 160 ? 300 : 170;
        const pull = 0.0015;
        const steady = quick ? 0.34 : 0.115;
        const fast = open ? steady : pull * free;
        const fell = (t: number) => (t < free ? 0.5 * pull * t * t : 0.5 * pull * free * free + steady * (t - free) + (fast - steady) * 170 * (1 - Math.exp(-(t - free) / 170)));
        let ms = 200;
        while (fell(ms) < drop && ms < 9000) ms += 20;
        const end = fell(ms);
        const wind = between(0.22, 0.36) * pick([-1, 1]);
        return {
          ms,
          pose: (u, t) => {
            const flying = Math.max(0, t - free);
            const opened = open ? 1 : clamp(flying / 260);
            const swing = wind * Math.sin((flying / 1750) * Math.PI * 2) * Math.exp(-flying / 4200) * (1 - u ** 4) * opened;
            // It hangs from the parachute, so its body swings out the other way.
            const x = mix(x0, tx, ease(u)) - Math.sin(swing) * 17 * cell;
            const jerk = opened < 1 && opened > 0 ? -Math.sin(opened * Math.PI) * 2 * cell : 0;
            const legs = Math.sin(flying / 1750 * Math.PI * 2 - 0.9) * 2.4;
            const pose: Partial<Pose> = { x: clamp(x, 12, layer.clientWidth - 12), y: y0 + (fell(t) * drop) / end + jerk, rot: swing, flip: tx < x0, eyes: u > 0.9 || !opened ? "wide" : blink(t, "happy"), up: opened < 0.3, footL: [-2 - legs, 0], footR: [2 - legs, u > 0.9 ? 0 : -1] };
            return opened ? { ...pose, ride: "chute", canopy: 0.25 + 0.75 * ease(opened), armL: [-7, -15], armR: [7, -15] } : { ...pose, ...UP, ride: null, footL: [-3 + Math.sin(t / 40), 0], footR: [3 - Math.sin(t / 40), -1] };
          },
          done: () => land(s, false),
        };
      },
      // The parachute loses its air.
      () => ({ ms: quick ? 200 : 620, pose: (u) => ({ ride: "chute", canopy: 1 - 0.85 * u, sink: u * u * 24, sq: 0.25 * (1 - u) * Math.cos(u * 6), eyes: u < 0.3 ? "shut" : "open", look: 0, armL: [-7, -15 + 9 * u], armR: [7, -15 + 9 * u] }) }),
    ];
  };

  /** The way that suits the place: a hop, a climb, the rocket or the parachute. */
  const go = (s: Surface, to: (s: Surface) => number, quick = false): Plan => () => {
    s = measure(s.el, s.kind) ?? s;
    const tx = clamp(to(s), s.left, s.right);
    if (!on) return me.y < s.y ? chute(s, tx, quick) : rocket(s, tx, quick);
    if (on.el === s.el) return [walk(() => tx, quick ? 0.16 : 0.045)];
    const rise = on.y - s.y;
    const reach = clamp(me.x, s.left, s.right);
    if (Math.abs(rise) < 16 * cell && Math.abs(reach - me.x) < 170) return jump(s, reach + clamp(tx - reach, -40, 40));
    if (rise < 0) {
      // Too far to the side for a parachute.
      if (Math.abs(tx - me.x) > 120 - rise * 1.3) return rocket(s, tx, quick);
      if (quick) return chute(s, tx, true);
      return -rise < 16 * cell ? rocket(s, tx) : [lookAround(), ...chute(s, tx)];
    }
    if (quick || rise > CLIMB) return rocket(s, tx, quick);
    // Near enough to climb once it stands under it.
    const under = clamp(clamp(tx, s.left, s.right), on.left, on.right);
    const x = clamp(under, s.left, s.right);
    return Math.abs(x - under) < 12 * cell ? [walk(() => under), ...climb(s, x)] : rocket(s, tx);
  };

  // ---------- silly things ----------

  const wave = (text = ""): Plan => () => {
    if (text) say(text);
    return { ms: 1700, pose: (_, t) => ({ ...rest(t, "happy"), armR: [7 + 1.6 * Math.sin(t / 77), -13] }) };
  };
  /** A small wave, and a heart over its head. At home it does that at the end of the snow, where no gift is. */
  const heart = (): Plan[] => [
    walk((s) => (s.kind === "mound" ? (stage.tree?.home() ?? me.x) : me.x)),
    () => ({ ms: 2600, pose: (_, t) => ({ ...rest(t), by: 0, flip: false, heart: true, armR: [6, Math.floor(t / 230) % 2 ? -9 : -8] }) }),
  ];
  const hop = (turns = 0): Plan => () => {
    const y = me.y;
    return { ms: 560, pose: (u) => ({ y: y - 4 * 13 * cell * u * (1 - u), rot: (me.flip ? -1 : 1) * turns * Math.PI * 2 * ease(u), eyes: "happy", up: u > 0.5, ...UP }), done: () => on && land(on) };
  };
  /** On the edge of what it stands on, legs hanging over it. */
  const dangle = (): Plan => () => {
    const y = me.y;
    return { ms: between(2600, 4400), pose: (_, t) => ({ y: y + 4 * cell, eyes: blink(t), look: mouse === null ? Math.floor(t / 900) % 2 : glance(), tilt: Math.sin(t / 500) * 0.8, armL: [-7, -4], armR: [7, -4], footL: [-2 + Math.sin(t / 190) * 1.6, 0], footR: [2 - Math.sin(t / 190) * 1.6, 0] }), done: () => (me.y = y) };
  };
  const nap = (): Plan => () => {
    const y = me.y;
    return { ms: between(5000, 9000), pose: (_, t) => { snore(); return { y, ...ASLEEP, tilt: Math.sin(t / 900) > 0 ? 1 : 0 }; } };
  };
  const dance = (): Plan => () => ({
    ms: 2600,
    pose: (_, t) => {
      const beat = Math.floor(t / 220) % 4;
      const side = beat % 2 ? 1 : -1;
      return { flip: beat > 1, eyes: "happy", tilt: side, by: Math.abs(Math.sin((t / 220) * Math.PI)) * 2, armL: [-7, side > 0 ? -13 : -5], armR: [7, side > 0 ? -5 : -13], footL: [-3, side > 0 ? -2 : 0], footR: [3, side > 0 ? 0 : -2] };
    },
  });
  /** Runs, trips over nothing, and lies there for a moment. */
  const trip = (): Plan[] => {
    if (!on) return [];
    const dir = me.x > (on.left + on.right) / 2 ? -1 : 1;
    const y = on.y;
    return [
      walk((s) => clamp(me.x + dir * 70, s.left + 9 * cell, s.right - 9 * cell), 0.14),
      () => ({ ms: 260, pose: (u) => ({ rot: dir * 1.5 * u * u, y: y + 4.5 * cell * u * u - 8 * cell * u * (1 - u), flip: dir < 0, eyes: "wide", up: true, ...UP }), done: () => puff(me.x + dir * 6 * cell, y, 14) }),
      () => {
        say(pick(["oops", "ow", "who put that there", "I meant to do that"]), undefined, 1800);
        return { ms: 1200, pose: (_, t) => ({ rot: dir * 1.5, y: y + 4.5 * cell, eyes: t > 500 ? "dizzy" : "shut", footL: [-2, t > 700 ? Math.sin(t / 60) : 0], ...UP }) };
      },
      () => ({ ms: 380, pose: (u) => ({ rot: dir * 1.5 * (1 - ease(u)), y: mix(y + 4.5 * cell, y, u), eyes: "shut" }), done: () => (me.y = y) }),
      wait(700, (t) => ({ eyes: t < 400 ? "shut" : "open", tilt: Math.sin(t / 40), look: 0 })),
    ];
  };
  /** On its belly along a card, through the snow if there is any. */
  const slide = (): Plan[] => {
    if (!on) return [];
    const dir = me.x > (on.left + on.right) / 2 ? -1 : 1;
    const y = on.y;
    return [
      walk((s) => clamp(me.x + dir * 40, s.left, s.right), 0.13),
      () => {
        const x0 = me.x;
        const x1 = on ? mix(x0, dir < 0 ? on.left : on.right, 0.8) : x0;
        return {
          ms: clamp(Math.abs(x1 - x0) * 4, 500, 1500),
          pose: (u, t) => {
            const x = mix(x0, x1, 1 - (1 - u) ** 2.2);
            stage.tree?.plow({ x, y });
            if (u < 0.8 && Math.random() < 0.4) puff(x + dir * 6 * cell, y, 1);
            return { x, y: y + 4.5 * cell * Math.min(1, u * 9), flip: dir < 0, rot: dir * 1.5 * Math.min(1, u * 9), eyes: "happy", up: true, ...UP, footL: [-2, Math.sin(t / 40) - 1], footR: [2, -Math.sin(t / 40) - 1] };
          },
        };
      },
      () => ({ ms: 340, pose: (u) => ({ y: mix(y + 4.5 * cell, y, u) - 5 * cell * Math.sin(u * Math.PI), rot: dir * 1.5 * (1 - u), eyes: "wide" }), done: () => (me.y = y) }),
      wait(700, (t) => ({ eyes: "happy", ...UP, by: -Math.abs(Math.sin(t / 90)) * 2 })),
    ];
  };
  const snowball = (): Plan[] => [
    wait(1000, (t) => ({ by: 2, eyes: "mad", armL: [-1, -2 + Math.sin(t / 38)], armR: [3, -2 - Math.sin(t / 38)], ball: 1.2 + t / 650 })),
    () => ({
      ms: 220,
      pose: (u) => ({ by: 0, armR: [-2 + 8 * u, -13], armL: [-6, -6], ball: 2.7, eyes: "mad" }),
      done: () => {
        const dir = me.flip ? -1 : 1;
        const to = clamp(me.x + dir * between(70, 170), 12, layer.clientWidth - 12);
        ball = { from: [me.x + dir * 6 * cell, me.y - 15 * cell], to: [to, me.y - between(0, 24)], t0: performance.now(), ms: 640 };
      },
    }),
    wait(1000, (t) => ({ armR: [8, -3], armL: [-6, -8], ball: 0, eyes: "happy", by: t > 600 ? -Math.abs(Math.sin(t / 90)) * 2 : 0 })),
  ];
  /** Up and down on a button like on a bed, higher each time, with a flip. */
  const bounce = (): Plan[] => {
    const s = on;
    if (!s) return [];
    const mid = (s.left + s.right) / 2;
    const up = (n: number, high: number): Plan => () => {
      const x0 = me.x;
      return { ms: 2 * Math.sqrt(high) * 30, pose: (u) => ({ x: mix(x0, mid, u), y: s.y - 4 * high * u * (1 - u), rot: n === 2 ? ease(u) * Math.PI * 2 : 0, sq: u < 0.1 || u > 0.93 ? 0.2 : -0.05, eyes: n === 2 ? "wide" : "happy", up: u > 0.5, ...UP }), done: () => land(s, false) };
    };
    return [up(0, 26), up(1, 44), up(2, 70), up(3, 34), squash(), wave(pick(["", "", "boing!", "so bouncy"]))];
  };

  const snore = () => {
    const now = performance.now();
    if (!zs.length || now - zs[zs.length - 1].born > 1100) zs.push({ x: me.x + (me.flip ? -5 : 5) * cell, y: me.y - 19 * cell, born: now });
  };
  /** Sleeps until someone wakes it. */
  const sleep = (kind: "first" | "idle"): Plan => () => {
    sleeping = kind;
    if (kind === "first") wakeAt = performance.now() + between(2200, 3800);
    return { ms: 1e9, pose: (_, t) => { snore(); return { ...ASLEEP, tilt: Math.sin(t / 900) > 0 ? 1 : 0 }; } };
  };
  const stretch = (ms = 1500): Plan => () => ({ ms, pose: (u) => ({ eyes: "shut", sq: -0.14 * Math.sin(u * Math.PI), armL: [-6 - 2 * Math.sin(u * Math.PI), -14], armR: [6 + 2 * Math.sin(u * Math.PI), -14], tilt: u > 0.5 ? 1 : -1 }) });
  /** Every visitor finds it waking up in another way. */
  function wake(): Plan[] {
    const first = sleeping === "first";
    sleeping = "no";
    zs = [];
    const bye = first ? pick(["hi! I'm new here.", "oh! a visitor!", "hi! I live here.", "you came! hi!", "merry christmas!"]) : pick(["you're back!", "I wasn't sleeping.", "oh, hi again"]);
    const slow = wait(1300, (t) => ({ ...ASLEEP, eyes: Math.floor(t / 260) % 3 ? "blink" : "open" }));
    const how = pick<() => Plan[]>([
      // Slowly, with a long stretch.
      () => [slow, stretch(), lookAround(), wave(bye)],
      // With a fright.
      () => [() => { say("!", undefined, 700); return { ms: 100, pose: () => ({ eyes: "wide" }) }; }, hop(), squash(), lookAround(), wave(bye)],
      // Not yet.
      () => [slow, () => { say("five more minutes..."); return { ms: 2400, pose: () => ASLEEP }; }, stretch(1200), wave(bye)],
      // Up on its feet, and over.
      () => [slow, stretch(900), ...trip(), wave(bye)],
      // In a very good mood.
      () => [slow, () => ({ ms: 300, pose: () => ({ eyes: "wide" }) }), hop(1), squash(), dance(), wave(bye)],
    ])();
    return [...how, ...heart()];
  }

  // ---------- whims: longer things it makes up ----------

  /** Has an idea first: eyes up, a finger on its chin. */
  const idea = (text: string): Plan => () => {
    say(text, undefined, 2200);
    return { ms: 1900, pose: (_, t) => ({ ...rest(t), look: 1, tilt: 1, armR: [3, -9] }) };
  };

  const place = (o: Thing) => (o.canvas.style.transform = `translate(${Math.round(o.on.left + o.x - 12 * cell)}px, ${Math.round(o.on.y - 34 * cell)}px)`);
  function paint(o: Thing) {
    const c = o.canvas.getContext("2d");
    if (!c) return;
    if (o.kind === "man") drawSnowman(c, o.parts, o.look);
    else drawFire(c, o.parts, performance.now());
  }
  function make(kind: Thing["kind"], s: Surface, x: number): Thing {
    const c = document.createElement("canvas");
    c.width = 24;
    c.height = 36;
    c.className = "absolute top-0 left-0 max-w-none [image-rendering:pixelated]";
    c.setAttribute("aria-hidden", "true");
    Object.assign(c.style, { width: `${24 * cell}px`, height: `${36 * cell}px` });
    layer.prepend(c);
    const o: Thing = { kind, canvas: c, on: s, x: x - s.left, parts: 1, look: 0, until: Infinity };
    things.push(o);
    place(o);
    paint(o);
    return o;
  }
  const drop = (gone: (o: Thing) => boolean) => {
    for (const o of things) if (gone(o)) o.canvas.remove();
    things = things.filter((o) => !gone(o));
  };
  /** It is called away from what it was making: the ball in its hands is gone, and so is what isn't finished. */
  const halt = () => {
    rolling = 0;
    drop((o) => o.parts < (o.kind === "man" ? 4 : 2));
  };
  const men = () => things.filter((o) => o.kind === "man" && o.parts === 4);
  /** Whether there are words right there: a paragraph is often wider than its words. */
  const words = (el: Element, x: number, y: number) => {
    if (!/^(P|H[1-6]|LI|SPAN|CODE|PRE|TD|DT|DD)$/.test(el.tagName)) return false;
    const range = document.createRange();
    range.selectNodeContents(el);
    return [...range.getClientRects()].some((r) => x > r.left - 6 && x < r.right + 6 && y > r.top - 4 && y < r.bottom + 4);
  };
  /**
   * Room for something new on what it stands on, not too far off and clear of what is there. What it builds stays for a
   * while, so it is never in the list of APIs, in front of the gifts, or over words, a card, a link or a button.
   */
  function room(s: Surface) {
    if (s.el.closest(KEEP_CLEAR)) return null;
    const taken = things.filter((o) => o.on.el === s.el).map((o) => s.left + o.x);
    const tree = stage.tree?.mound();
    const hides = (x: number) => tree !== undefined && Math.abs(tree.y - s.y) < 40 * cell && x > tree.left - 16 * cell && x < tree.right + 16 * cell;
    const covers = (x: number) =>
      [-11, -6, 0, 6, 11].some((dx) =>
        [3, 9, 16, 23, 30].some((up) => {
          const [px, py] = [x + dx * cell - window.scrollX, s.y - up * cell - window.scrollY];
          return document.elementsFromPoint(px, py).some((el) => !layer.contains(el) && (el.closest('a, button, input, textarea, header, [class*="rounded"][class*="border"]') || words(el, px, py)));
        }),
      );
    for (let i = 0; i < 20; i++) {
      const x = between(s.left + 14 * cell, s.right - 14 * cell);
      if (Math.abs(x - me.x) > 60 && Math.abs(x - me.x) < 260 && !hides(x) && taken.every((other) => Math.abs(other - x) > 26 * cell) && !covers(x)) return x;
    }
    return null;
  }

  /** Rolls three balls of snow, each smaller, puts them on top of each other and gives them a face. */
  const snowman = (): Plan[] => {
    if (!on) return [];
    const s = on;
    drop((o) => o.kind === "man" && o.parts < 4);
    const all = men();
    if (all.length >= MOST_SNOWMEN) drop((o) => o === all[0]);
    const x = room(s);
    if (x === null) return [];
    let man: Thing | null = null;
    const look = Math.floor(Math.random() * 1e6);
    const sizes = snowballs(look);
    const right = me.x < x;
    const side = right ? -1 : 1;
    const roll = (n: number, size: number): Plan[] => [
      walk(() => x + side * between(26, 36) * cell),
      wait(500, (t) => ({ by: 2, eyes: "mad", armL: [0, -2 + Math.sin(t / 45)], armR: [5, -2 - Math.sin(t / 45)] })),
      () => {
        const x0 = me.x;
        const x1 = x + side * (size + 7) * cell;
        const far = Math.abs(x1 - x0);
        return {
          ms: far / 0.026 + 200,
          pose: (u) => {
            const px = mix(x0, x1, u);
            rolling = Math.max(1.5, size * (0.35 + 0.65 * u));
            stage.tree?.plow({ x: px, y: s.y });
            return { x: px, flip: side > 0, ...stride((far * u * Math.PI * 2) / (10.4 * cell)), rot: -side * 0.12, armL: [5, -5], armR: [7, -7], eyes: "mad" };
          },
        };
      },
      ...(n ? [() => ({ ms: 620, pose: (u: number) => { rolling = size; return { rot: 0, armL: [4, -7 - 7 * u] as P, armR: [8, -8 - 7 * u] as P, eyes: "shut" as const, by: u < 0.4 ? 1 : 0 }; } })] : []),
      () => {
        rolling = 0;
        // Gone if the page changed under it.
        if (man && !things.includes(man)) return [];
        man ??= make("man", s, x);
        man.look = look;
        man.parts = n + 1;
        paint(man);
        puff(x, s.y - n * 9 * cell, 6);
        return { ms: 350, pose: (_, t) => rest(t, "happy") };
      },
    ];
    return [
      idea(pick(all.length ? ["Bob looks lonely", "one more!", "a whole family..."] : ["I need a friend...", "a snowman?", "this snow is perfect"])),
      ...roll(0, sizes[0]),
      ...roll(1, sizes[1]),
      ...roll(2, sizes[2]),
      // The face goes on, and it steps back to look at him.
      wait(700, (t) => ({ flip: !right, armR: [8, -13 + Math.sin(t / 60)], eyes: "happy" })),
      walk(() => x + side * 20 * cell),
      () => {
        if (!man || !things.includes(man)) return [];
        man.parts = 4;
        paint(man);
        say(pick(all.length ? ["Bob's cousin", "now you can talk", "team meeting!", "meet Bobette"] : ["this is Bob.", "my new friend!", "ta-daa!", "he looks like me"]));
        return { ms: 1600, pose: (_, t) => ({ flip: !right, eyes: "happy", ...UP, by: -Math.abs(Math.sin(t / 110)) * 2 }) };
      },
      lookAround(),
    ];
  };

  /** Wood, two sticks rubbed together, and then it sits by the fire and roasts something. */
  const campfire = (): Plan[] => {
    if (!on) return [];
    const s = on;
    const x = room(s);
    if (x === null) return [];
    const side = me.x < x ? -1 : 1;
    let fire: Thing | null = null;
    const there = () => fire !== null && things.includes(fire);
    const sit: Partial<Pose> = { by: 2, footL: [3, 0], footR: [6, 0], armL: [4, -5], flip: side > 0 };
    return [
      idea(pick(["brrr. campfire?", "so cold", "small fire?"])),
      walk(() => x + side * 13 * cell),
      wait(900, (t) => ({ flip: side > 0, by: 2, eyes: "mad", armL: [4, -2], armR: [8, -2 + (t > 450 ? 1 : 0)] })),
      () => {
        fire = make("fire", s, x);
        return { ms: 500, pose: (_, t) => ({ ...rest(t), flip: side > 0 }) };
      },
      // It takes a while to catch.
      wait(2000, (t) => {
        if (Math.random() < 0.12) puff(x, s.y - 3 * cell, 1, ["#FFCE00", "#E8641B"]);
        return { flip: side > 0, by: 2, eyes: t > 1500 ? "shut" : "mad", armL: [6 + Math.sin(t / 26) * 2, -4], armR: [8 - Math.sin(t / 26) * 2, -5] };
      }),
      () => {
        if (!fire || !there()) return [];
        fire.parts = 2;
        fire.until = performance.now() + FIRE_MS;
        puff(x, s.y - 4 * cell, 14, ["#FFCE00", "#E8641B", "#FFF6C8"], 1.2);
        say(pick(["fire! I made fire!", "warm.", "it works!"]));
        return { ms: 1500, pose: (_, t) => ({ flip: side > 0, eyes: "happy", ...UP, by: -Math.abs(Math.sin(t / 105)) * 2 }) };
      },
      wait(between(3000, 5000), (t) => ({ ...sit, eyes: blink(t, "happy"), armR: [8, -6 + Math.round(Math.sin(t / 300))] })),
      () => (there() ? { ms: 4500, pose: (u, t) => ({ ...sit, eyes: blink(t), look: 1, armR: [8, -7], stick: u }) } : []),
      () => {
        if (!there()) return [];
        say(pick(["crunchy", "I burnt it.", "mmm, marshmallow", "want one?"]));
        return { ms: 1800, pose: (_, t) => ({ ...sit, eyes: "happy", armR: [3, -9 + Math.round(Math.sin(t / 90))] }) };
      },
      ...(Math.random() < 0.5 ? [think(), wait(between(2500, 5000), (t) => ({ ...sit, eyes: t % 1700 < 500 ? "blink" : "open", tilt: Math.sin(t / 900), armR: [8, -6] }))] : []),
    ];
  };

  /** Up the front of the tree, branch by branch, to the star. It may stay up there for a nap. */
  const treetop = (): Plan[] => {
    if (!on || on.kind !== "mound") return [];
    const s = on;
    const one = (s.right - s.left) / 88; // a pixel of the tree
    const mid = s.left + 44 * one;
    const high = 54 * one;
    const y0 = () => on?.y ?? s.y;
    let ground = s.y;
    const branches = 9;
    return [
      idea(pick(["the star is crooked", "nice view up there?", "one light is out..."])),
      walk(() => mid),
      () => {
        ground = y0();
        return {
          ms: branches * 620,
          pose: (u, t) => {
            const k = u * branches;
            const arm = Math.floor(k) % 2 ? 1 : -1;
            const part = clamp((Math.floor(k) + ease(clamp((k % 1) * 1.8))) / branches);
            return { x: mid + arm * 2 * one * (1 - part), y: ground - high * part, eyes: blink(t), tilt: arm, armL: [-5, -12 - arm * 2], armR: [5, -12 + arm * 2], footL: [-3, -1 + arm], footR: [3, -1 - arm] };
          },
        };
      },
      () => ({ ms: 1600, pose: (_, t) => ({ eyes: "mad", armL: [-3, -14 + Math.sin(t / 70)], armR: [3, -14 - Math.sin(t / 70)], tilt: Math.sin(t / 200) }), done: () => puff(mid, ground - high - 17 * cell, 14, ["#FFCE00", "#FFF6C8", "#fff"]) }),
      ...pick<() => Plan[]>([
        () => [() => { say(pick(["perfect.", "I'm the star now", "hello down there!"])); return { ms: 2400, pose: (_, t) => ({ ...rest(t, "happy"), armR: [7 + 1.6 * Math.sin(t / 77), -13] as P }) }; }],
        () => [() => { say("just resting..."); return { ms: 1500, pose: () => ({ eyes: "blink", tilt: 1 }) }; }, () => ({ ms: between(5000, 8000), pose: (_, t) => { snore(); return { eyes: "blink", armL: [-5, -4], armR: [5, -4], tilt: Math.sin(t / 900) > 0 ? 1 : 0 }; } }), stretch(1100)],
      ])(),
      () => {
        on = null;
        return chute({ ...s, y: ground }, clamp(mid + pick([-34, 30]) * one, s.left, s.right));
      },
    ];
  };

  /** Arms out along a headline or a card, as if it were a rope over a deep valley. */
  const rope = (): Plan[] => {
    if (!on) return [];
    const from = me.x;
    const to = from > (on.left + on.right) / 2 ? on.left : on.right;
    return [
      idea(pick(["don't look down...", "watch this..."])),
      () => ({ ms: Math.max(900, Math.abs(to - from) / 0.026), pose: (u, t) => {
        const wobble = Math.sin(t / 260) + Math.sin(t / 110) * 0.4;
        return { x: mix(from, to, u), flip: to < from, rot: wobble * 0.13, ...stride((Math.abs(to - from) * u * Math.PI * 2) / (7 * cell)), armL: [-9, -8 + wobble * 2.5], armR: [9, -8 - wobble * 2.5], eyes: Math.abs(wobble) > 1.1 ? "wide" : "open", by: 0 };
      } }),
      wait(1400, (t) => ({ rot: 0, eyes: "happy", armL: [-3, -6], armR: [5, -6], by: t > 300 && t < 900 ? 2 : 0 })),
    ];
  };

  /** Three, two, one: to anywhere else on the screen. */
  const astronaut = (to: Surface): Plan[] => [
    idea(pick(["to space?", "captain robot, ready"])),
    ...["3", "2", "1"].map((n): Plan => () => { say(n, undefined, 640); return { ms: 650, pose: (_, t) => ({ ride: "rocket", eyes: n === "1" ? "shut" : "open", by: Math.sin(t / 25) > 0 ? 1 : 0, armR: [7, -9] }) }; }),
    () => rocket(to, between(to.left, to.right), true),
    () => { say(pick(["one small step...", "space is cold", "hi, moon"])); return { ms: 1800, pose: (_, t) => ({ ...rest(t, "happy"), armR: [5, -13] }) }; },
  ];

  /** Lies on its back and looks at the snow coming down. */
  const gaze = (): Plan[] => {
    if (!on) return [];
    const y = on.y;
    return [
      () => ({ ms: 700, pose: (u) => ({ rot: -1.5 * ease(u), y: y + 4.5 * cell * ease(u), flip: false, eyes: "open" }) }),
      () => { say(pick(["pretty flakes", "do APIs dream?", "so quiet here"]), undefined, 3200); return { ms: between(4000, 6000), pose: (_, t) => ({ rot: -1.5, y: y + 4.5 * cell, eyes: blink(t), look: Math.sin(t / 900) > 0 ? 1 : 0, footR: [2, Math.sin(t / 400) > 0 ? -1 : 0], armL: [-5, -13], armR: [5, -10] }) }; },
      () => ({ ms: 600, pose: (u) => ({ rot: -1.5 * (1 - ease(u)), y: mix(y + 4.5 * cell, y, u) }), done: () => (me.y = y) }),
    ];
  };

  /** More of the small things it does with itself. */
  const sneeze = (): Plan[] => [
    wait(900, (t) => ({ eyes: t > 500 ? "shut" : "open", tilt: -Math.min(2, t / 350), by: 0, armR: [3, -9] })),
    () => {
      say("achoo!", undefined, 900);
      puff(me.x + (me.flip ? -7 : 7) * cell, me.y - 9 * cell, 14);
      const x0 = me.x;
      const back = me.flip ? 1 : -1;
      return { ms: 420, pose: (u) => ({ x: on ? clamp(x0 + back * 16 * ease(u), on.left, on.right) : x0, eyes: "shut", tilt: 2, up: true, sq: 0.15 * (1 - u), footL: [-3, 0], footR: [3, 0] }) };
    },
    wait(900, (t) => ({ eyes: t < 300 ? "wide" : "open", tilt: 0, look: t > 500 ? -1 : 0 })),
  ];
  const headstand = (): Plan[] => {
    const y = me.y;
    return [
      () => ({ ms: 650, pose: (u) => ({ rot: Math.PI * ease(u), y: y - 5 * cell * Math.sin(u * Math.PI), eyes: "mad" }) }),
      () => ({ ms: 2300, pose: (_, t) => ({ rot: Math.PI + Math.sin(t / 240) * 0.09, y: y + 1 * cell, eyes: blink(t, "happy"), armL: [-8, -17], armR: [8, -17], footL: [-2 + Math.sin(t / 200) * 2, 0], footR: [2 + Math.sin(t / 200) * 2, 0] }) }),
      () => ({ ms: 550, pose: (u) => ({ rot: Math.PI * (1 + ease(u)), y: y - 6 * cell * Math.sin(u * Math.PI), eyes: "wide" }), done: () => (me = { ...me, y, rot: 0 }) }),
      squash(),
    ];
  };
  const workout = (): Plan[] => [
    wait(2700, (t) => {
      const wide = Math.floor(t / 300) % 2;
      return { eyes: "mad", by: 0, sq: 0, armL: wide ? [-7, -14] : [-5, -4], armR: wide ? [7, -14] : [5, -4], footL: [wide ? -5 : -2, 0], footR: [wide ? 5 : 2, 0], up: wide === 1 };
    }),
    wait(1100, (t) => ({ eyes: "shut", by: Math.sin(t / 110) > 0 ? 1 : 0, armL: [-4, -3], armR: [4, -3] })),
  ];
  /** Backwards, with its feet sliding the wrong way. */
  const moonwalk = (): Plan => () => {
    if (!on) return [];
    const x0 = me.x;
    const x1 = x0 > (on.left + on.right) / 2 ? Math.max(on.left, x0 - 110) : Math.min(on.right, x0 + 110);
    return { ms: Math.max(400, Math.abs(x1 - x0) / 0.04), pose: (u) => ({ x: mix(x0, x1, u), flip: x1 > x0, ...stride(-u * Math.abs(x1 - x0) * 0.2), eyes: "happy", tilt: 1 }) };
  };
  /** Leans over the edge to see what is below. */
  const peek = (): Plan[] => {
    const right = on ? me.x > (on.left + on.right) / 2 : true;
    return [
      walk((s) => (right ? s.right : s.left)),
      wait(1900, (t) => ({ flip: !right, rot: (right ? 1 : -1) * 0.32 * clamp(t / 400), look: 1, eyes: "open", armL: [-8, -10 + Math.sin(t / 70)], armR: [3, -4] })),
      wait(500, () => ({ rot: 0, eyes: "wide" })),
    ];
  };
  /** Over to the snowman, for a hug or a chat. */
  const friend = (): Plan[] => {
    const s = on;
    const near = men().filter((o) => o.on.el === s?.el);
    if (!s || !near.length) return [];
    const x = s.left + pick(near).x;
    const side = me.x < x ? -1 : 1;
    return [
      walk(() => x + side * 19 * cell),
      () => {
        say(pick(["so quiet", "are you cold?", "best friends!", "do you have an API?", "don't melt, ok?", "blink?"]));
        return { ms: 2300, pose: (_, t) => ({ ...rest(t, "happy"), flip: side > 0, armL: [6, -7], armR: [9, -9], rot: -side * 0.08 }) };
      },
    ];
  };

  /** The next thought: its own list for the page it is on comes first now and then. */
  function thought() {
    const here = PAGE_THOUGHTS.find(([start]) => location.pathname === start || location.pathname.startsWith(`${start}/`))?.[1] ?? [];
    const own = here.filter((x) => !had.has(x));
    let list = own.length && Math.random() < 0.4 ? own : THOUGHTS.filter((x) => !had.has(x));
    if (!list.length) {
      had.clear();
      list = THOUGHTS;
    }
    const line = pick(list);
    had.add(line);
    return line;
  }
  const think = (): Plan => () => {
    say(thought(), undefined, 2600);
    const how = pick([0, 1, 2]);
    return {
      ms: 3500,
      pose: (_, t) =>
        how === 0
          ? { ...rest(t), look: 1, tilt: 1, armR: [3, -9] }
          : how === 1
            ? { ...rest(t), look: Math.floor(t / 700) % 2 ? 1 : -1, armL: [-7, -8], armR: [7, -8] }
            : { ...rest(t), look: glance(), tilt: Math.sin(t / 400), armR: [6 + Math.sin(t / 160), -7] },
    };
  };

  /** Something new to do, and never the same thing twice in a row. */
  function wander(): Plan[] {
    if (!on) return [];
    if (covered()) return [wait(500)];
    if (typing()) return [dangle()];
    const here = on;
    const others = around().filter((s) => s.el !== here.el);
    const wide = here.right - here.left;
    const anywhere = (s: Surface) => between(s.left, s.right);
    const tree = others.find((s) => s.kind === "mound");
    // Home again, more often than not, after a trip over the rest of the homepage.
    if (tree && Math.random() < 0.6) return [go(tree, () => stage.tree?.home() ?? tree.left), ...heart()];
    if (here.kind === "mound" && !lastTurns.slice(0, 2).includes("heart") && Math.random() < 0.45) {
      lastTurns = ["heart", ...lastTurns].slice(0, 6);
      return heart();
    }
    // And at home it stays for a while.
    const leave = here.kind === "mound" ? 0.15 : 1;
    const calm = wait(between(900, 3200), (t) => ({ ...rest(t), look: Math.floor(t / 1100) % 3 === 1 ? 1 : glance() }));
    const snowy = here.el.id === "list" || here.el.id === "connect";
    // From home it goes over to the snow on the two cards now and then, to build a snowman there.
    const snowyCards = others.filter((s) => s.el.id === "list" || s.el.id === "connect");
    const ideas: [string, number, () => Plan[]][] = [
      ["snowman", here.kind === "card" && wide > 220 ? (snowy ? 2.5 : 1) / (1 + men().length) : 0, snowman],
      ["builder", here.kind === "mound" && snowyCards.length && men().length < MOST_SNOWMEN ? 3 : 0, () => [go(pick(snowyCards), (s) => between(s.left, (s.left + s.right) / 2)), () => snowman()]],
      ["campfire", here.kind === "card" && wide > 220 && !things.some((o) => o.kind === "fire") ? 1.6 : 0, campfire],
      ["treetop", here.kind === "mound" ? 4 : 0, treetop],
      ["rope", here.kind !== "mound" && wide > 150 ? 2 : 0, rope],
      ["heart", here.kind === "mound" ? 0 : 1, heart],
      ["astronaut", others.length ? 1.2 * leave : 0, () => astronaut(pick(others))],
      ["gaze", wide > 80 ? 1.2 : 0, gaze],
      ["think", 4, () => [think()]],
      ["sneeze", 1, sneeze],
      ["headstand", 0.8, headstand],
      ["workout", 0.8, workout],
      ["moonwalk", wide > 120 ? 1 : 0, () => [moonwalk()]],
      ["peek", here.kind !== "mound" ? 1.2 : 0, peek],
      ["friend", men().some((o) => o.on.el === here.el) ? 2.5 : 0, friend],
      ["stroll", wide > 60 ? 3 : 0, () => [walk(anywhere), lookAround(), wait(between(300, 900))]],
      ["wave", 1, () => [wave()]],
      ["dangle", here.kind === "mound" ? 0 : 2, () => [dangle()]],
      ["dance", 1, () => [dance()]],
      ["trip", wide > 150 ? 1 : 0, trip],
      ["snowball", 1.5, snowball],
      ["nap", here.kind === "mound" ? 1.5 : 0.4, () => [nap()]],
      ["flip", 1, () => [hop(1), squash()]],
      ["slide", (here.kind === "card" || here.kind === "mound") && wide > 160 ? 3 : 0, slide],
      ["bounce", here.kind === "button" ? 8 : 0, bounce],
      ["go", others.length ? 4 * leave : 0, () => [go(pick(others), anywhere), wait(between(300, 900))]],
      ["button", others.some((s) => s.kind === "button") ? 2 * leave : 0, () => [go(pick(others.filter((s) => s.kind === "button")), (s) => (s.left + s.right) / 2), () => bounce()]],
      ["headline", others.some((s) => s.kind === "text" && s.y < here.y) ? 3 * leave : 0, () => [go(pick(others.filter((s) => s.kind === "text" && s.y < here.y)), anywhere), dangle()]],
    ];
    const fresh = ideas.filter(([name, weight]) => weight > 0 && !lastTurns.includes(name));
    let at = Math.random() * fresh.reduce((sum, [, weight]) => sum + weight, 0);
    const [name, , make] = fresh.find(([, weight]) => (at -= weight) < 0) ?? fresh[0];
    lastTurns = [name, ...lastTurns].slice(0, 6);
    if (here.kind === "mound" && stage.tree?.waiting() && performance.now() - hinted > 15_000) {
      hinted = performance.now();
      return [wave("psst. open a gift!"), calm, ...make()];
    }
    return [calm, ...make()];
  }

  /** Comes to where the visitor is: down from the top of the screen, or up from the bottom on its rocket. */
  function enter(from: "top" | "bottom") {
    // The tree is still on its way: a moment more, so that it is found at home.
    if (!stage.tree && performance.now() - arrived < 3000 && document.querySelector('[aria-label="Christmas gifts"]')) return false;
    const places = around();
    if (!places.length || covered()) return false;
    const tree = places.find((s) => s.kind === "mound");
    const best = tree ?? places.find((s) => s.el.tagName === "H1") ?? places.find((s) => s.kind === "text") ?? pick(places);
    const s = tree ?? (greeting.length ? best : pick(places));
    const x = tree ? (stage.tree?.home() ?? tree.left) : between(s.left, s.right);
    halt();
    on = null;
    step = null;
    away = 0;
    me = { ...CALM, x: clamp(x + between(-120, 120), 30, layer.clientWidth - 30), y: from === "top" ? window.scrollY + headerHeight() - 4 * cell : window.scrollY + window.innerHeight + 20 * cell } as Pose;
    if (sleeping === "first") {
      // Someone just opened the site: there it is, asleep by the tree, or somewhere else for each visitor where there is none.
      const bed = tree ?? pick(places);
      me = { ...CALM, x: tree ? x : between(bed.left, bed.right), y: bed.y, flip: Math.random() < 0.5 } as Pose;
      on = bed;
      plans = [sleep("first")];
      return true;
    }
    const lines = greeting;
    greeting = [];
    plans = [...(from === "top" ? chute(s, x) : rocket(s, x)), ...lines.map((line) => wave(line))];
    return true;
  }

  /** The first page of a visit. */
  function hello() {
    try {
      if (sessionStorage.getItem(HELLO_KEY)) return;
      sessionStorage.setItem(HELLO_KEY, "1");
    } catch {
      return; // Storage can be blocked: then it comes without a word.
    }
    sleeping = "first";
  }

  /** Someone tapped it. */
  function answer(): Plan[] {
    const now = performance.now();
    pokes = [...pokes.filter((t) => now - t < 3500), now];
    if (pokes.length >= 5) {
      pokes = [];
      say("so... dizzy");
      return [wait(2400, (t) => ({ eyes: "dizzy", tilt: Math.sin(t / 110) * 1.6, by: Math.sin(t / 200) > 0 ? 1 : 0 })), ...trip()];
    }
    const lines = ["hehe, that tickles", "nice to meet you", "I live here now.", "watch this", "beep boop", thought(), stage.tree?.waiting() ? "seen the gift?" : "come back soon!"];
    const line = pick(lines.filter((l) => l !== bubble.textContent));
    say(line);
    if (line === "watch this") return pick([() => [hop(1), squash()], snowball, trip])();
    return pick([() => [wave()], () => [hop(), hop(), squash()], () => [hop(1), squash()], () => [dance()]])();
  }

  // ---------- drawing ----------

  function draw(now: number) {
    if (!ctx) return;
    const left = Math.round(me.x - FX);
    const top = Math.round(me.y - FY);
    const sharp = canvas.width / W;
    canvas.style.transform = `translate(${left}px, ${top}px)`;
    ctx.setTransform(sharp, 0, 0, sharp, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.translate(-left, -top);
    bits = bits.filter((b) => now - b.born < b.ms);
    for (const b of bits) {
      const t = now - b.born;
      const size = b.size * (1 - (t / b.ms) * 0.5);
      ctx.fillStyle = b.color;
      ctx.fillRect(b.x + b.vx * t - size / 2, b.y + b.vy * t + 0.00025 * t * t - size / 2, size, size);
    }
    // Its words go where the heart is.
    drawRobot(ctx, me.heart && said.until ? { ...me, heart: false } : me, cell);
    if (rolling) {
      const dir = me.flip ? -1 : 1;
      const lift = me.armR && me.armR[1] < -8 && step ? (-8 - me.armR[1]) * cell : 0;
      const [bx, by] = [me.x + dir * (rolling + 7) * cell, me.y - rolling * cell - lift];
      const r = Math.ceil(rolling);
      for (let y = -r; y <= r; y++)
        for (let x = -r; x <= r; x++) {
          if (x * x + y * y > rolling * rolling) continue;
          ctx.fillStyle = x + y > rolling * 0.6 || (x * 3 + y * 5 + Math.round(bx / 9)) % 11 === 0 ? "#C7D6DE" : "#F6F7FA";
          ctx.fillRect(Math.round(bx + (x - 0.5) * cell), Math.round(by + (y - 0.5) * cell), cell + 0.5, cell + 0.5);
        }
    }
    zs = zs.filter((z) => now - z.born < 2600);
    for (const z of zs) {
      const u = (now - z.born) / 2600;
      const c = cell * (0.6 + u * 0.7);
      ctx.fillStyle = u < 0.75 ? "#E8E6E1" : "#8E8C86";
      ["####", "..#.", ".#..", "####"].forEach((row, j) => [...row].forEach((b, i) => b === "#" && ctx.fillRect(z.x + Math.sin(u * 7) * 4 + i * c, z.y - u * 34 + j * c, c + 0.4, c + 0.4)));
    }
    if (ball) {
      const u = (now - ball.t0) / ball.ms;
      const [x, y] = [mix(ball.from[0], ball.to[0], u), mix(ball.from[1], ball.to[1], u) - 26 * cell * u * (1 - u)];
      if (u >= 1) {
        puff(ball.to[0], ball.to[1], 14);
        ball = null;
      } else {
        ctx.fillStyle = "#fff";
        ctx.fillRect(x - 2.5 * cell, y - 1.5 * cell, 5 * cell, 3 * cell);
        ctx.fillRect(x - 1.5 * cell, y - 2.5 * cell, 3 * cell, 5 * cell);
      }
    }
    // Its button, a little bigger than it is.
    handle.style.transform = `translate(${Math.round(me.x - 8 * cell)}px, ${Math.round(me.y - 20 * cell)}px)`;
    handle.style.width = `${16 * cell}px`;
    handle.style.height = `${21 * cell}px`;
    handle.style.visibility = on && !busy ? "visible" : "hidden";
    if (!said.until) return;
    if (now > said.until) {
      said.until = 0;
      bubble.style.visibility = "hidden";
      return;
    }
    const { x, y } = said.at ?? { x: me.x, y: me.y - 21 * cell };
    const over = y - said.h - 4;
    // Beside its feet when there is no room over its head.
    const low = over < window.scrollY + headerHeight() + 4;
    bubble.style.transform = `translate(${Math.round(clamp(x - said.w / 2, 6, layer.clientWidth - said.w - 6))}px, ${Math.round(low ? me.y + 8 : over)}px)`;
  }

  function tick(now: number) {
    if (stopped) return;
    frame = requestAnimationFrame(tick);
    // After a rest in another tab it goes on from where it was, instead of jumping ahead.
    if (now - last > 400) began += now - last - 16;
    const passed = Math.min(50, now - last);
    last = now;

    // What it stands on may have moved, or gone.
    const check = now - checked > 200;
    if (check) checked = now;
    if (on && check) {
      const s = measure(on.el, on.kind);
      if (!s || !on.el.isConnected) {
        halt();
        on = null;
        step = null;
        plans = [];
        away = 10_000;
      } else {
        const [dx, dy] = [s.left - on.left, s.y - on.y];
        if (Math.abs(dy) > 1 || Math.abs(dx) > 1) {
          me = { ...me, x: clamp(me.x + dx, s.left, s.right), y: s.y };
          step = null;
          halt();
          if (!busy) plans = [];
        }
        on = s;
      }
    }

    const y = me.y - window.scrollY;
    const inView = y > headerHeight() + 2 * cell && y < window.innerHeight + 14 * cell;
    away = inView ? 0 : away + passed;
    if (check && things.length) {
      drop((o) => {
        const s = o.on.el.isConnected ? measure(o.on.el, o.on.kind) : null;
        if (!s || s.right - s.left < o.x) return true;
        o.on = s;
        place(o);
        if (now < o.until) return false;
        // The fire burns down, and its ashes stay for a while.
        if (o.parts === 3) return true;
        o.parts = 3;
        o.until = now + 12_000;
        paint(o);
        return false;
      });
    }
    if (now - painted > 110) {
      painted = now;
      for (const o of things) if (o.kind === "fire" && o.parts === 2) paint(o);
    }
    if (!busy && (away > 900 || (!on && !step && !plans.length)) && now > nextTry) {
      nextTry = now + 500;
      enter(y > window.innerHeight / 2 ? "bottom" : "top");
    }

    // Asleep once nobody has touched the page for a while, and awake when they are back.
    if (sleeping === "no" && on && !step && !plans.length && !busy && now - touched > SLEEP_AFTER_MS) plans = [sleep("idle")];
    if (step && ((sleeping === "first" && now > wakeAt) || (sleeping === "idle" && now - touched < 400))) {
      step = null;
      plans = wake();
    }

    if (!step) {
      // Not halfway up the tree: it waits until it stands again.
      if (on && news && !busy && !covered() && sleeping === "no" && Math.abs(me.y - on.y) < 2) {
        halt();
        say(news, undefined, 3600);
        news = "";
        plans = [hop(), hop(), wait(1500, (t) => ({ eyes: t < 700 ? "wide" : "happy", ...UP, by: -Math.abs(Math.sin(t / 95)) * 3 }))];
      }
      if (!plans.length && !busy) plans = wander();
      // A plan can turn into others: those come first.
      for (let i = 0; i < 12 && plans.length && !step; i++) {
        const next = plans.shift()?.();
        if (Array.isArray(next)) plans = [...next, ...plans];
        else if (next) {
          step = next;
          began = now;
          me = { ...CALM, x: me.x, y: me.y, flip: me.flip } as Pose;
        }
      }
    }
    if (step) {
      const t = Math.max(0, now - began);
      const u = clamp(t / step.ms);
      me = { ...me, ...step.pose(u, t) };
      if (u >= 1) {
        const { done } = step;
        step = null;
        done?.();
      }
    }
    draw(now);
  }

  /** With motion turned off it stands by the tree, if there is one, and nothing moves. */
  function stand() {
    const mound = stage.tree?.mound();
    on = mound ? { kind: "mound", ...mound } : null;
    me = mound ? { x: stage.tree?.home() ?? mound.left, y: mound.y } : { x: 0, y: -999 };
    draw(performance.now());
  }

  function size() {
    cell = window.innerWidth < 640 ? 2.6 : 3;
    // As tall as the page, so the robot can be anywhere on it and never makes it longer.
    layer.style.height = `${document.body.offsetHeight}px`;
    const sharp = Math.min(window.devicePixelRatio || 1, 2);
    if (canvas.width === W * sharp) return;
    canvas.width = W * sharp;
    canvas.height = H * sharp;
  }

  const follow = (e: PointerEvent) => {
    mouse = e.pointerType === "mouse" ? e.pageX : null;
    touch();
  };
  const touch = () => (touched = performance.now());
  const signs = ["scroll", "keydown", "pointerdown", "focus"] as const;
  for (const name of signs) window.addEventListener(name, touch, { passive: true });
  window.addEventListener("pointermove", follow, { passive: true });
  const sizes = new ResizeObserver(size);
  sizes.observe(document.body);
  Object.assign(canvas.style, { width: `${W}px`, height: `${H}px` });
  size();
  let slow = 0;
  if (still.matches) slow = window.setInterval(stand, 700);
  else {
    hello();
    nextTry = performance.now() + 500;
    last = performance.now();
    frame = requestAnimationFrame(tick);
  }

  return {
    say,
    page(path) {
      if (still.matches) return stand();
      const lines = PAGE_LINES.find(([start]) => path === start || path.startsWith(`${start}/`))?.[1];
      greeting = [pick([...(lines ?? ["wait for me!", "ooh, new page", "found you!"])])];
      busy = false;
      stage.tree?.rest();
      sleeping = "no";
      rolling = 0;
      zs = [];
      drop(() => true);
      touch();
      on = null;
      step = null;
      plans = [];
      said.until = 1;
      me = { x: me.x, y: -999 };
      away = 0;
      arrived = performance.now();
      // The new page needs a moment to be there.
      nextTry = performance.now() + 450;
    },
    woah(text) {
      if (!still.matches) news = text;
    },
    poke() {
      if (busy) return;
      if (still.matches) {
        say("hi! merry christmas");
        return draw(performance.now());
      }
      if (!on) return;
      if (sleeping !== "no") {
        step = null;
        plans = wake();
        return;
      }
      // Up in the tree or in the middle of a jump, it only laughs.
      if (Math.abs(me.y - on.y) > 6 * cell) return say(pick(["wheeee", "busy!", "hehe"]), undefined, 1200);
      step = null;
      halt();
      me = { ...CALM, x: me.x, y: on.y, flip: me.flip } as Pose;
      plans = answer();
    },
    open(i, done) {
      const tree = stage.tree;
      if (still.matches || busy || !tree) return done();
      busy = true;
      sleeping = "no";
      halt();
      zs = [];
      news = "";
      if (on && Math.abs(me.y - on.y) > 6 * cell) on = null;
      // Off the screen: it comes in from the top.
      if (!on && (me.y < window.scrollY || me.y > window.scrollY + window.innerHeight)) me = { ...CALM, x: window.innerWidth / 2, y: window.scrollY + headerHeight() } as Pose;
      let told = false;
      const tell = () => {
        if (told) return;
        told = true;
        done();
      };
      const spot = tree.spot(i);
      const beside = spot.left - 5 * cell;
      const mound: Surface = { kind: "mound", ...tree.mound() };
      step = null;
      if (on) me = { ...CALM, x: me.x, y: on.y, flip: me.flip } as Pose;
      plans = [
        go(mound, () => beside, true),
        () => {
          tree.pull(i);
          const x = me.x;
          return { ms: 560, pose: (u, t) => ({ x: x - u * 2, flip: false, rot: -0.12 - 0.1 * u, armL: [6, -9], armR: [8, -10], eyes: "mad", footL: [-3, 0], footR: [4, 0], by: Math.sin(t / 33) > 0 ? 1 : 0 }) };
        },
        () => {
          tree.pop(i);
          puff(spot.mid, spot.top, 36, ["#FFCE00", "#fff", "#D3222A", "#6FA8FF"], 1.8);
          const [x0, y0] = [me.x, me.y];
          const x1 = clamp(x0 - 14 * cell, mound.left, mound.right);
          return { ms: 600, pose: (u) => ({ x: mix(x0, x1, u), y: y0 - 34 * cell * u * (1 - u), rot: -u * Math.PI * 2, eyes: "wide", up: true, ...UP }), done: () => { land(mound); tell(); } };
        },
        () => {
          say(i === GOLD ? "woah, it's open!" : "woah, new API!", undefined, 2000);
          return { ms: 1500, pose: (_, t) => ({ rot: 0, eyes: "happy", ...UP, by: -Math.abs(Math.sin(t / 95)) * 3 }), done: () => { busy = false; tree.rest(); } };
        },
      ];
      // Whatever happens to the robot, the gift opens.
      window.setTimeout(() => {
        tell();
        if (busy && !plans.length && !step) {
          busy = false;
          tree.rest();
        }
      }, 5000);
    },
    stop() {
      stopped = true;
      cancelAnimationFrame(frame);
      window.clearInterval(slow);
      window.removeEventListener("pointermove", follow);
      for (const name of signs) window.removeEventListener(name, touch);
      drop(() => true);
      sizes.disconnect();
    },
  };
}

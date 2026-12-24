// The drawings of the homepage's Christmas scene, all in square pixels: the tree, the gifts and Autonomo's robot, whose
// arms and legs bend to wherever they are told, with its rocket and its parachute. tree.tsx draws the tree and the
// gifts, and robot-life.ts decides what the robot does.

type Ctx = CanvasRenderingContext2D;
export type P = [number, number];

/** The tree and its snow, 100 x 76 pixels. */
export const TREE_PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAGQAAABMCAMAAACsw+I9AAAAUVBMVEUAAAD/zgDgmgD/87CNt2X29/pcmkwvekXH1t4bXD0NRDMFLiT///9vqP8vb+AbR5z/5oDJjzzwYFrTIiqPFCDJjwB6SipaMxw7IBLd4+y5w9NxxPa0AAAAAXRSTlMAQObYZgAAA2FJREFUeNrFmIFu4yAQRHHPu+tZbBfiNm3v/z/0tIAdp61OFxt6m8qJoognYGYZ6tzD1bkfqJ+AdN1Tc0L3q+uenp4aUxKk/VyaM1z7xUqMvjmlcz0RN4b0fc8sjZfL5kEkItJwHkQDC1HTiRANIjKgJYbZGCIYtB1EBFbqvffNGE4IouqlHcP14zSLqAj7hvs+TbPANoUIaCWteX7OuwIhUm1iwyStAhnaqJgLQ42BNipmrPK1Pw3RtxAyAFb2ntmzxkZWQSA2AItIEO+ayLjv+xiiMNvTdqeJgPueRUIMkquBvKzHs9wKqkSobhLeIONlAVQrd3xmvjGAy2WBqppXKpqlTCB0ZkTVZXlJ3b66intwCJ2ovawEMEJNChOxdN1rmpGK96mHhdppYq8sSYwQpbaA7yC2/RF1rUJUAsStYkASWjVM8khyOrKEJYakYAD1jpWBxUwSw/pKPT9jhjquRym9L2+nimoVt6TAADBrb+5I47PZZJxmqK/nFDIIs5pHVO2TCqZphveo2rty6xovi72b3+f52RaxmrjGac4Qa41rl0SOFHVETDRM08wizIxleQE2ShJYPE9hS1uW6QyyZq51IlZBB3cWwzJI3g6WO0bWcYj2POsVyUlu7xSsNvEle1kQO3dZMP2Esjycrg3pNBFDACbhCnY0iORGwiwKyZBoiFw13Fgau/Us0xfg7fO2hGmKZ/Xr1ubOqRPHNXfl4VNugZ6SV7ktFEbW186M0MtlSTI4QdkxwKOZPWttDF2BWG5JIj7ule08tE23jlL0HApka/s4eF355GykjlLOkK579XcVw3EVQ5wbQ5d6u7JRIeYT84tFlh3iRAQjciF01tuVGSWwrJCciX0M552SEh0rb1E4n11rJs42xSmTmAGLfvlr8jJtJbdM81F1mYCLAW+M9D+JdBWKYQ0sdhLrscNrb8RbGJqmOeTr3JaKVOf5WXHotsL7m1WeCNLJvvl9xaxmefxYEdwGK6uCzXm77HVfR44SODio2hNwaq8r9O3dAPabPHAe3d6P5jqXG/m6Etervu0grgx/1ij3Pel6fTPI9m2d/Ej3lSHvn749N+aX+h7ypY4O/xDkOxT9cz0E2YOobWXIB318ULvHtl7NKJ93/nft+ouI245+Hub+Z/0BA4RjxY97O6UAAAAASUVORK5CYII=";
/** The lights on the tree: x, y and which of three blinks it follows. */
const LAMPS = [
  43, 23, 0, 45, 24, 1, 46, 24, 2, 47, 24, 3, 48, 25, 4, 49, 25, 5, 50, 25, 6, 51, 24, 7, 52, 24, 8, 53, 24, 9, 54, 23, 10, 55, 22, 11, 56, 21, 12, 57, 21,
  13, 40, 35, 0, 41, 35, 1, 42, 35, 2, 43, 36, 3, 44, 36, 4, 45, 36, 5, 46, 36, 6, 47, 36, 7, 48, 36, 8, 49, 36, 9, 50, 36, 10, 51, 36, 11, 52, 36, 12, 53,
  35, 13, 54, 35, 14, 55, 34, 15, 56, 34, 16, 57, 33, 17, 58, 32, 18, 59, 32, 19, 60, 31, 20, 36, 46, 0, 37, 47, 1, 38, 47, 2, 39, 48, 3, 40, 48, 4, 41,
  48, 5, 42, 48, 6, 43, 48, 7, 44, 49, 8, 45, 49, 9, 46, 49, 10, 47, 49, 11, 48, 49, 12, 49, 49, 13, 50, 49, 14, 51, 48, 15, 52, 48, 16, 53, 48, 17, 54,
  48, 18, 55, 47, 19, 56, 47, 20, 57, 47, 21, 58, 46, 22, 59, 46, 23, 60, 45, 24, 61, 45, 25, 62, 44, 26, 63, 44, 27, 64, 43, 28, 65, 42, 29, 30, 57, 0,
  31, 57, 1, 32, 58, 2, 33, 58, 3, 34, 58, 4, 35, 58, 5, 36, 58, 6, 37, 59, 7, 38, 59, 8, 39, 59, 9, 40, 59, 10, 41, 59, 11, 42, 59, 12, 43, 59, 13, 44,
  59, 14, 45, 59, 15, 46, 59, 16, 47, 59, 17, 48, 59, 18, 49, 59, 19, 50, 59, 20, 51, 59, 21, 52, 59, 22, 53, 59, 23, 54, 58, 24, 55, 58, 25, 56, 58, 26,
  57, 58, 27, 58, 58, 28, 59, 57, 29, 60, 57, 30, 61, 57, 31, 62, 56, 32, 63, 56, 33, 64, 56, 34, 65, 55, 35, 66, 55, 36, 67, 54, 37, 68, 54, 38, 69, 53,
  39, 70, 53, 40,
];
const BALLS = [
  45, 16, 52, 27, 43, 29, 57, 38, 46, 40, 36, 41, 62, 49, 52, 51, 41, 51, 32, 54, 68, 57, 60, 55, 47, 58,
];

const C: Record<string, string> = { r: "#D3222A", R: "#9C1520", w: "#F6F7FA", W: "#C7D6DE", y: "#FFCE00", o: "#D09A00", k: "#111111", e: "#FFF6C8", g: "#3A3A42", G: "#232328", b: "#6FA8FF", B: "#2F6FE0" };
const HAT = ["....rrrr.....", "..rrrrrrRR...", "..rrrrrrRRRR.", "..rrrrrrRR.ww", ".wwwwwwwwwWww"];
const HAT_UP = ["...........ww", "....rrrrrRRww", "..rrrrrrRRR..", "..rrrrrrRR...", ".wwwwwwwwwWw."];
const FACE = [".yyyyyyyyyyo.", ".ykkkkkkkkko.", ".ykkkkkkkkko.", ".ykkkkkkkkko.", ".ykkkkkkkkko.", ".yyyyyyyyyoo."];
const BODY = ["...yyykyyo...", "...yykkkyo...", "...ykkykko...", "...yyyyyyo...", "...ykkkkko..."];
/** Eyes, as x, y, width and height on the face. */
const EYES = {
  open: [[4, 2, 2, 2], [8, 2, 2, 2]],
  blink: [[4, 3, 2, 1], [8, 3, 2, 1]],
  wide: [[3, 1, 3, 3], [7, 1, 3, 3]],
  happy: [[3, 2, 3, 1], [3, 3, 1, 1], [5, 3, 1, 1], [7, 2, 3, 1], [7, 3, 1, 1], [9, 3, 1, 1]],
  mad: [[4, 2, 1, 2], [5, 3, 1, 1], [9, 2, 1, 2], [8, 3, 1, 1]],
  shut: [[4, 2, 1, 1], [5, 3, 1, 1], [4, 4, 1, 1], [9, 2, 1, 1], [8, 3, 1, 1], [9, 4, 1, 1]],
  dizzy: [[3, 1, 1, 1], [5, 1, 1, 1], [4, 2, 1, 1], [3, 3, 1, 1], [5, 3, 1, 1], [7, 1, 1, 1], [9, 1, 1, 1], [8, 2, 1, 1], [7, 3, 1, 1], [9, 3, 1, 1]],
};

/** How the robot stands. x and y are its feet on the page; everything else is in its own pixels. */
export type Pose = {
  x: number;
  y: number;
  rot?: number;
  flip?: boolean;
  eyes?: keyof typeof EYES;
  look?: number;
  armL?: P;
  armR?: P;
  footL?: P;
  footR?: P;
  /** The body moved down, and squashed (above 0) or stretched (below 0). */
  by?: number;
  sq?: number;
  tilt?: number;
  /** The hat's tail flies up. */
  up?: boolean;
  /** The size of a snowball in its hand, if it holds one. */
  ball?: number;
  /** A heart over its head. */
  heart?: boolean;
  /** A marshmallow on a stick in its hand: how well done it is, 0 to 1. */
  stick?: number;
  /** What it flies with: up on a rocket, down under a parachute. */
  ride?: "rocket" | "chute" | null;
  /** How far the parachute is open, and how many pixels it has sunk after a landing. */
  canopy?: number;
  sink?: number;
};

const ROCKET = ["....r....", "...rrr...", "..rrrRR..", "..wwwWW..", ".wwwwwWW.", ".wwgggWW.", ".wgbbbgW.", ".wgbBbgW.", ".wgbbbgW.", ".wwgggWW.", ".wwwwwWW.", ".wwwwwWW.", "rwwwwwWWR", "rrwwwWWRR", "rr.ggg.RR", "r..ggg..R"];
/** Half the width of each row of the parachute, from the top. */
const CANOPY = [4, 7, 9, 11, 12, 13, 13];

const HEART = ["##.##", "#####", ".###.", "..#.."];

let sprite: HTMLCanvasElement | null = null;

export function drawRobot(ctx: Ctx, o: Pose, cell: number) {
  sprite ??= Object.assign(document.createElement("canvas"), { width: 80, height: 80 });
  const s = sprite.getContext("2d");
  if (!s) return;
  const { rot = 0, eyes = "open", look = 0, armL = [-5, -4], armR = [5, -4], footL = [-2, 0], footR = [1, 0], tilt = 0, sq = 0 } = o;
  const b = Math.round(o.by ?? 0);
  s.clearRect(0, 0, 80, 80);
  const dot = (x: number, y: number, color: string, w = 1, h = 1) => {
    s.fillStyle = color;
    s.fillRect(40 + Math.round(x), 60 + Math.round(y), w, h);
  };
  const line = (x0: number, y0: number, [x1, y1]: P, color: string, w = 1) => {
    const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
    for (let i = 0; i <= n; i++) dot(x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * i) / n, color, w);
  };
  /** An arm without gaps. Raised or held out it ends in a small hand. */
  const limb = (from: number, [x, y]: P) => {
    const n = Math.max(Math.abs(x - from), Math.abs(y + 7), 1);
    dot(from, b - 7, C.o);
    for (let i = 1; i <= n; i++) dot(from + ((x - from) * i) / n, b - 7 + ((y + 7) * i) / n - (y > -7 ? 1 : 0), C.o, 1, 2);
    if (y < -6 || Math.abs(x) > 6) dot(x - (from < 0 ? 1 : 0), y + b - 1, C.y, 2, 2);
  };
  const now = performance.now();
  if (o.ride === "chute") {
    const open = o.canopy ?? 1;
    const top = Math.round(-40 + (o.sink ?? 0) + (1 - open) * 6);
    CANOPY.forEach((full, j) => {
      const half = Math.max(1, Math.round(full * open));
      for (let x = -half; x < half; x++) dot(x, top + j, Math.floor((x / open + 13) / 5.2) % 2 ? (j > 4 ? C.W : C.w) : j > 4 ? C.R : C.r);
    });
    const edge = 13 * open;
    for (const [side, hand] of [[-edge, armL], [edge - 1, armR]] as [number, P][]) {
      line(Math.round(side), top + 7, [hand[0], hand[1] + b], "#8E8C86");
      line(Math.round(side / 2.6), top + 7, [hand[0], hand[1] + b], "#8E8C86");
    }
  }
  const put = (rows: string[], y: number, dx = 0) => rows.forEach((row, j) => [...row].forEach((c, i) => C[c] && dot(i - 6 + dx, y + j, C[c])));
  for (const [hip, [fx, fy]] of [[-2, footL], [1, footR]] as [number, P][]) {
    line(hip, -4 + b, [fx, fy - 2], C.g, 2);
    dot(fx - 0.5, fy - 1, C.G, 3);
  }
  put(BODY, b - 8);
  const t = Math.round(tilt);
  put(FACE, b - 14, t);
  for (const [x, y, w, h] of EYES[eyes]) dot(x - 6 + t + Math.round(look), y - 14 + b, C.e, w, h);
  put(o.up ? HAT_UP : HAT, b - 19, t);
  if (o.heart) {
    // The small wave it had when it only walked around the tree: one arm down, the other just off its side.
    const high = armR[1] < -8;
    dot(-4, b - 7, C.o, 1, 3);
    dot(-5, b - 5, C.o);
    dot(4, b - 7, C.o);
    dot(4, b - 8, C.o, high ? 2 : 3);
    if (high) dot(5, b - 9, C.o, 2);
  } else {
    limb(-4, armL);
    limb(4, armR);
  }
  if (o.stick !== undefined) {
    line(armR[0], armR[1] + b, [14, -8], "#7A5230");
    dot(14, -9, o.stick < 0.4 ? "#F6F7FA" : o.stick < 0.75 ? "#E0B070" : "#8A5A2B", 3, 2);
  }
  if (o.ride === "rocket") {
    ROCKET.forEach((row, j) => [...row].forEach((c, i) => C[c] && dot(i + 5, j - 20, C[c])));
    const long = 4 + (Math.floor(now / 60) % 3) * 2;
    for (let j = 0; j < long; j++) {
      const half = Math.max(0, 2 - Math.floor((j * 3) / long));
      dot(9 - half, j - 4, j < long * 0.4 ? "#FFF6C8" : j < long * 0.75 ? "#FFCE00" : "#E8641B", half * 2 + 1);
    }
    dot(5, -10, C.o, 3);
    dot(5, -6, C.o, 2);
  }
  if (o.heart) HEART.forEach((row, j) => [...row].forEach((c, i) => c === "#" && dot(i - 2, j - (Math.floor(now / 700) % 2 ? 28 : 27), "#EE5E5A")));
  if (o.ball) for (let y = -3; y <= 3; y++) for (let x = -3; x <= 3; x++) if (x * x + y * y < o.ball * o.ball) dot(armR[0] + x, armR[1] + b - 2 + y, x + y > 1 ? "#DDE3EC" : "#fff");
  ctx.save();
  ctx.translate(o.x, o.y - 9 * cell);
  ctx.rotate(rot);
  ctx.translate(0, 9 * cell);
  ctx.scale((o.flip ? -1 : 1) * (1 + sq * 0.5) * cell, (1 - sq) * cell);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(sprite, -40.5, -60);
  ctx.restore();
}

/** Four builds of snowman, each ball as its width and height: from the ground up, with a big head on top. */
const SNOWMEN: [number, number][][] = [
  [[17, 9], [11, 5], [13, 9]],
  [[15, 8], [11, 5], [13, 9]],
  [[19, 10], [13, 5], [13, 9]],
  [[17, 9], [11, 5], [15, 10]],
];
/** One of a list, always the same for the same snowman. Each `place` picks on its own. */
const chosen = <T>(list: T[], look: number, place: number) => list[Math.floor(Math.abs(Math.sin(look * 12.9898 + place * 78.233) * 43758.5453) % list.length)];
/** How big each ball is while the robot rolls it: half its width. */
export const snowballs = (look: number) => chosen(SNOWMEN, look, 0).map(([w]) => w * 0.4);
/** What a snowman wears: each colour with its shade. */
const CLOTH: [string, string][] = [["#D3222A", "#9C1520"], ["#2F6FE0", "#1B479C"], ["#2F9A5C", "#1B6A3D"], ["#FFCE00", "#D09A00"], ["#8A4FD0", "#5E2F99"], ["#F07A2B", "#B9531A"], ["#EE7FA8", "#C2557F"]];
/** Something small in its own colours, as rows of letters like the robot. */
type Colors = Record<string, string>;

/**
 * A snowman, on a canvas of 24 by 36 of its pixels: one ball, two, three, and with 4 also its face and what it wears.
 * `look` is any number, and hardly two of them look the same.
 */
export function drawSnowman(ctx: Ctx, parts: number, look: number) {
  const dot = (x: number, y: number, color: string, w = 1, h = 1) => {
    ctx.fillStyle = color;
    ctx.fillRect(x, y, w, h);
  };
  /** Rows of letters around the middle, their first row at `y`. */
  const put = (rows: string[], y: number, colors: Colors) => rows.forEach((row, j) => [...row].forEach((c, i) => colors[c] && dot(12 - (row.length - 1) / 2 + i, y + j, colors[c])));
  /** Round corners, light from the left, and shade on the right and below. */
  const ball = (top: number, w: number, h: number) => {
    for (let j = 0; j < h; j++) {
      const cut = j === 0 ? 3 : j === 1 || j === h - 1 ? 1 : 0;
      const [left, wide] = [12 - (w - 1) / 2 + cut, w - cut * 2];
      dot(left, top + j, "#F6F7FA", wide);
      dot(left + wide - 3, top + j, "#DFE7EF", 3);
      dot(left + wide - 1, top + j, "#BCCBD9");
      if (j === h - 2) dot(left + 2, top + j, "#DFE7EF", wide - 3);
      if (j === h - 1) dot(left, top + j, "#BCCBD9", wide);
    }
  };
  ctx.clearRect(0, 0, 24, 36);
  const [low, middle, head] = chosen(SNOWMEN, look, 0);
  const y1 = 34 - low[1];
  const y2 = y1 - middle[1] + 1;
  const y3 = y2 - head[1] + 2;
  ball(y1, ...(low as [number, number]));
  if (parts > 1) ball(y2, ...(middle as [number, number]));

  const [scarf, scarfShade] = chosen(CLOTH, look, 1);
  const [hat, hatShade] = chosen(CLOTH.filter(([c]) => c !== scarf), look, 2);
  const kind = chosen(["tall", "santa", "beanie", "elf", "crown", "phones"], look, 9);
  if (parts > 3) {
    // Twigs for arms, up or down, with a mitten on each, in the colour of the hat. Beside headphones they would look like one thing.
    const [mitten, mittenShade] = kind === "phones" ? [scarf, scarfShade] : [hat, hatShade];
    const [left, right] = chosen([[1, -1], [-1, 1], [1, 1], [-1, -1], [1, -1]], look, 8);
    const side = (middle[0] - 1) / 2;
    for (const [dir, up] of [[-1, left], [1, right]]) {
      const hand = 12 + dir * (side + 4);
      const y = y2 + 2;
      dot(12 + dir * (side + 1), y, "#7A5230");
      dot(12 + dir * (side + 2), y - (up > 0 ? 1 : 0), "#7A5230", 1, 2);
      const top = up > 0 ? y - 4 : y + 1;
      dot(hand - 1, top, mitten, 3, 3);
      dot(hand + 1, top, mittenShade, 1, 3);
      dot(hand - dir * 2, top + 1, mittenShade);
    }
    for (let i = 0; i < 2; i++) dot(12, y1 + 3 + i * 3, C.g);
  }
  if (parts > 2) ball(y3, ...(head as [number, number]));
  if (parts < 4) return;

  // Its face: big eyes, rosy cheeks, a carrot and a smile.
  const eye = y3 + head[1] - 6;
  const eyes = chosen(["open", "happy", "open", "wink", "shades"], look, 3);
  const arch = (x: number) => {
    dot(x, eye + 1, C.G, 3);
    dot(x, eye + 2, C.G);
    dot(x + 2, eye + 2, C.G);
  };
  const open = (x: number) => dot(x, eye, C.G, 2, 3);
  if (eyes === "open") [8, 15].forEach(open);
  if (eyes === "happy") [7, 15].forEach(arch);
  if (eyes === "wink") {
    open(8);
    arch(15);
  }
  if (eyes === "shades") {
    dot(7, eye, C.G, 11);
    for (const x of [7, 14]) {
      dot(x, eye + 1, C.G, 4, 2);
      dot(x + 1, eye + 1, C.b);
    }
  }
  dot(7, eye + 3, "#F4A9B0", 2);
  dot(16, eye + 3, "#F4A9B0", 2);
  dot(11, eye + 2, "#F08A1C", 3);
  dot(13, eye + 2, "#D9701A");
  dot(10, eye + 3, C.g);
  dot(11, eye + 4, C.g, 3);
  dot(14, eye + 3, C.g);

  // A scarf with one end hanging down, or a bow tie.
  const neck = y3 + head[1];
  if (chosen(["scarf", "scarf", "tie"], look, 5) === "scarf") {
    const end = chosen([7, 14], look, 6);
    dot(7, neck, scarf, 11, 2);
    dot(7, neck + 1, scarfShade, 11);
    dot(end, neck + 1, scarf, 3, 4);
    dot(end + 2, neck + 1, scarfShade, 1, 4);
    dot(end, neck + 4, "#F6F7FA", 3);
  } else put(["ss...ss", "sssSsss", "ss.S.ss"], neck, { s: scarf, S: scarfShade });

  // A hat, with its shade on the head: a white brim would be lost on it otherwise.
  const half = (head[0] - 1) / 2;
  if (kind !== "phones") dot(12 - half + 1, y3 + 2, "#BCCBD9", head[0] - 2);
  if (kind === "tall") put(["..gggggkk..", "..gmgggkk..", "..gmgggkk..", "..hhhhhHH..", "..hhhhhHH..", "ggggggggkkk"], y3 - 4, { g: "#4A4A55", m: "#6D6F7A", k: "#2C2C33", h: hat, H: hatShade });
  if (kind === "santa") put(["......rrrrr........", "....rrrrrrrRRR.....", "....rrrrrrrRRRRR...", "....rrrrrrrRRR.RRR.", "...wwwwwwwwwwwWwww.", "...wwwwwwwwwwwWwww.", "...............wwW."], y3 - 4, { r: C.r, R: C.R, w: C.w, W: "#BCCBD9" });
  if (kind === "beanie") put([".....www.....", ".....wwW.....", "...hhhhhhH...", "..hhhhhhhHH..", ".hHhHhHhHhHh.", ".hHhHhHhHhHh."], y3 - 4, { h: hat, H: hatShade, w: C.w, W: "#BCCBD9" });
  if (kind === "elf") put(["..........yy...", "........gGyy...", ".....ggggG.....", "...ggggggGG....", "...gggggggGG...", "..rRrRrRrRrRr.."], y3 - 4, { g: "#2F9A5C", G: "#1B6A3D", y: C.y, r: C.r, R: C.R });
  if (kind === "crown") put(["y...e...o", "yy.yyy.oo", "yyyyyyyyo", "yryybyyro", "ooooooooo"], y3 - 3, { y: C.y, o: C.o, r: C.r, b: C.B, e: "#FFE680" });
  if (kind === "phones") {
    dot(12 - half + 2, y3 - 1, "#8E909C", head[0] - 4);
    dot(12 - half + 2, y3 - 1, "#C9CBD4", 4);
    for (const dir of [-1, 1]) {
      const x = 12 + dir * (half + 1) - 1;
      dot(12 + dir * (half - 1), y3, "#8E909C");
      dot(12 + dir * half, y3 + 1, "#8E909C", 1, 2);
      dot(x, eye - 1, hat, 3, 5);
      dot(x + 2, eye - 1, hatShade, 1, 5);
    }
  }
}

/** A campfire on a canvas like the snowman's: 1 is only the wood, 2 burns, 3 is what is left of it. */
export function drawFire(ctx: Ctx, parts: number, now: number) {
  const dot = (x: number, y: number, color: string, w = 1, h = 1) => {
    ctx.fillStyle = color;
    ctx.fillRect(x, y, w, h);
  };
  ctx.clearRect(0, 0, 24, 36);
  if (parts === 2) {
    const beat = Math.floor(now / 110);
    for (let x = -4; x <= 4; x++) {
      const high = Math.round((11 - x * x * 0.55) * (0.7 + 0.3 * Math.sin(beat * 1.9 + x * 2.3)) + ((beat + x * 3) % 3));
      for (let y = 0; y < high; y++) {
        const hot = 1 - y / high - Math.abs(x) / 7;
        dot(12 + x, 31 - y, hot > 0.6 ? "#FFF6C8" : hot > 0.3 ? "#FFCE00" : hot > 0.02 ? "#F08A1C" : "#D3422A");
      }
    }
    dot(9 + (beat * 5) % 8, 19 - (beat * 2) % 9, "#FFCE00");
  }
  const [bark, end] = parts === 3 ? ["#3A3A42", "#6D6F78"] : ["#6B4526", "#A9794A"];
  dot(6, 32, bark, 12, 2);
  dot(6, 32, end, 1, 2);
  dot(17, 32, end, 1, 2);
  dot(8, 30, bark, 3, 2);
  dot(13, 30, bark, 3, 2);
  if (parts === 3) for (const x of [9, 12, 15]) dot(x, 31, Math.floor(now / 700) % 2 ? "#D3422A" : "#8E8C86");
}

// ---------- the scene under the tree, drawn in the tree's own pixels from its top left corner ----------

export type GiftBox = { x: number; w: number; h: number; colors: [string, string, string, string, string] };
/** The five daily gifts from left to right, then the gold one: box, its shade, its edge, ribbon and ribbon's shade. */
export const BOXES: GiftBox[] = [
  { x: 18, w: 9, h: 8, colors: ["#D3222A", "#9C1520", "#F0605A", "#F6F7FA", "#C7D6DE"] },
  { x: 30, w: 7, h: 6, colors: ["#2F6FE0", "#1B479C", "#6FA8FF", "#F6F7FA", "#C7D6DE"] },
  { x: 40, w: 8, h: 8, colors: ["#34343B", "#232328", "#4A4A52", "#FFCE00", "#C98F00"] },
  { x: 57, w: 9, h: 7, colors: ["#FFCE00", "#D09A00", "#FFE680", "#34343B", "#232328"] },
  { x: 69, w: 8, h: 8, colors: ["#2F9A5C", "#1B6A3D", "#63C488", "#F6F7FA", "#C7D6DE"] },
  { x: 80, w: 14, h: 12, colors: ["#FFCE00", "#D99A00", "#FFF0A0", "#D3222A", "#9C1520"] },
];
export const GOLD = 5;
/** The row the gifts stand on. */
export const GROUND = 73;

export type BoxPose = { dx?: number; dy?: number; sq?: number; open?: boolean; lid?: P | null };

type Dot = (x: number, y: number, w: number, h: number, color: string) => void;

export function drawTree(dot: Dot, now: number) {
  const beat = Math.floor(now / 450);
  for (let i = 0; i < LAMPS.length; i += 3) dot(LAMPS[i], LAMPS[i + 1], 1, 1, ["#FFF6C8", "#FFE680", "#D9A24A"][(beat + LAMPS[i + 2]) % 3]);
  for (let i = 0; i < BALLS.length; i += 2) if ((Math.floor(now / 350) + i) % 8 === 0) dot(BALLS[i], BALLS[i + 1], 2, 1, "#fff");
  if (Math.floor(now / 400) % 5 === 0) {
    dot(49, 2, 3, 1, "#fff");
    dot(50, 1, 1, 3, "#fff");
  }
}

export function drawBox(dot: Dot, { x: left, w, h, colors: [body, shade, edge, ribbon, ribbonShade] }: GiftBox, { dx = 0, dy = 0, sq = 0, open = false, lid = null }: BoxPose) {
  const x = left + dx;
  const top = GROUND + dy - h + sq;
  const mid = x + Math.floor(w / 2) - 1;
  dot(left - 1, GROUND, w + 2, 1, "rgba(120,135,160,.4)");
  dot(x, top, w, h - sq, body);
  dot(x + w - 2, top, 2, h - sq, shade);
  dot(mid, top, 2, h - sq, ribbon);
  if (open) {
    dot(x, top - 1, w, 1, "#1a1206");
    dot(x, top - 1, 1, 1, shade);
    dot(x + w - 1, top - 1, 1, 1, shade);
  }
  if (open && !lid) {
    // Opened: the lid stands up behind the box, and it is dark inside.
    dot(x, top - 2, w, 1, "#1a1206");
    dot(x - 1, top - 5, w + 2, 3, shade);
    dot(x - 1, top - 5, w + 2, 1, edge);
    dot(mid, top - 5, 2, 3, ribbonShade);
    return;
  }
  const [lx, ly] = lid ?? [0, 0];
  const y = top - 2 + ly;
  dot(x - 1 + lx, y, w + 2, 2, body);
  dot(x - 1 + lx + w, y, 2, 2, shade);
  dot(x - 1 + lx, y + 2, w + 2, 1, edge);
  dot(mid + lx, y, 2, 3, ribbon);
  dot(mid + lx + 1, y + 2, 1, 1, ribbonShade);
  ["rr..rr", "r.rr.r", ".rrrr."].forEach((row, j) => [...row].forEach((c, i) => c === "r" && dot(mid + lx - 2 + i, y - 3 + j, 1, 1, ribbon)));
}

/** The gold gift's light, in dots that thin out, and the sparks that rise from it. */
export function drawGlow(dot: Dot, { x, w, h }: GiftBox, now: number) {
  const cx = Math.floor(x + w / 2);
  const cy = Math.floor(GROUND - h / 2);
  const reach = 16 + (Math.floor(now / 250) % 2) * 2;
  for (let j = -17; j <= 6; j++)
    for (let i = -20; i <= 19; i++) {
      const near = 1 - Math.hypot(i, j * 1.15) / reach;
      const grain = ((i & 1) * 2 + ((i ^ j) & 1) * 3 + (j & 1)) / 6;
      if (near > grain * 0.75 + 0.08) dot(cx + i, cy + j, 1, 1, near > 0.55 ? "rgba(255,214,60,.5)" : "rgba(255,190,20,.28)");
    }
  for (let i = 0; i < 7; i++) {
    const rise = (now / 2000 + i * 0.37) % 1;
    dot(Math.floor(cx - 11 + ((i * 7.3) % 22)), Math.floor(GROUND - 3 - rise * 26), 1, 1, rise < 0.7 ? "#FFF0A0" : "#D99A00");
  }
}

/** The star that brings the gold gift: its middle at x and y on the canvas, `heading` the way it flies, with a long tail. */
export function drawShootingStar(ctx: Ctx, x: number, y: number, heading: number, cell: number, now: number) {
  const put = (px: number, py: number, color: string, w = 1, h = 1) => {
    ctx.fillStyle = color;
    ctx.fillRect(Math.round(px / cell) * cell, Math.round(py / cell) * cell, w * cell, h * cell);
  };
  const [dx, dy] = [Math.cos(heading), Math.sin(heading)];
  const beat = Math.floor(now / 50);
  for (let i = 64; i > 2; i--) {
    const wide = Math.max(1, Math.round(5 * (1 - i / 64)));
    for (let j = 0; j < wide; j++) {
      // The tail thins out: the further back, the more of it is missing.
      if (Math.abs(Math.sin(i * 12.99 + j * 78.2 + beat)) < i / 70) continue;
      const side = j - (wide - 1) / 2;
      put(x - dx * i * cell - dy * side * cell, y - dy * i * cell + dx * side * cell, i < 14 ? "#FFF6C8" : i < 34 ? "#FFCE00" : i < 50 ? "#D99A00" : "#7A5A10");
    }
  }
  ["....y....", "....y....", "...yey...", "yyyeeeyyy", ".yyeeeyy.", "..yeeey..", "..yyyyy..", ".yy...yy.", ".y.....y."].forEach((row, j) => [...row].forEach((c, i) => C[c] && put(x + (i - 4) * cell, y + (j - 4) * cell, c === "e" ? "#FFF6C8" : C[c])));
}

// What the homepage's tree (tree.tsx) and the robot that lives on every page (robot-life.ts) know about each other. Both
// are drawn on their own and either can be missing: without the robot a gift simply opens. Places are in pixels from the
// top left corner of the page, not of the screen.

export type Spot = { x: number; y: number };
/** Where a gift is: its middle, the ground it stands on, its top and its left side. */
export type BoxSpot = { mid: number; ground: number; top: number; left: number };

export type TreeStage = {
  /** The snow under the tree, for the robot to stand on. */
  mound: () => { el: Element; left: number; right: number; y: number };
  /** The end of that snow with no gift on it, where the robot feels at home. */
  home: () => number;
  spot: (i: number) => BoxSpot;
  /** The robot has its hands on the gift, then the lid flies off, then it is done. */
  pull: (i: number) => void;
  pop: (i: number) => void;
  rest: () => void;
  /** Whether a gift is ready that this visitor hasn't opened. */
  waiting: () => boolean;
  /** Pushes the snow on a card away around a place. */
  plow: (at: Spot) => void;
};
export type RobotStage = {
  /** Sends the robot to open a gift. `done` is called once, however it goes. */
  open: (i: number, done: () => void) => void;
  say: (text: string, at?: Spot) => void;
};

export const stage: { tree: TreeStage | null; robot: RobotStage | null } = { tree: null, robot: null };

export const clamp = (v: number, a = 0, b = 1) => Math.max(a, Math.min(b, v));
/** The time of day the gifts open, as visitors read it (GIFT_HOUR in src/lib/gifts.ts). */
export const OPENS_AT = "3 pm UTC";
/** "26 December". */
export const dayText = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" });

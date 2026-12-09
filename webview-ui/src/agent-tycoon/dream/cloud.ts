/**
 * T-255: the dream bubble's pixel cloud (the mockup's dot cloud, dream3-pixel.png): one silhouette
 * (a round body, three lobes on top, two on the sides, three under the caption) on cells of
 * DREAM_CELL_PX, each with its ring (cells to the outside). Ring 0 is the outline in a drifting
 * colour band, the scene shows through rings 1 and 2 dithered and fully from DREAM_SOLID_RING.
 * Pure: the drawing helpers take a context, the component makes the canvases.
 */
import {
  DREAM_BAND_STEPS,
  DREAM_BAND_TURNS_PER_SEC,
  DREAM_CAP_H,
  DREAM_CAP_RING,
  DREAM_CELL_PX,
  DREAM_COLORS,
  DREAM_EDGE_PX,
  DREAM_FEET_ROOM_PX,
  DREAM_GLINT,
  DREAM_LOOK_UP_PX,
  DREAM_MOTION,
  DREAM_POP,
  DREAM_SEC,
  DREAM_SHADE_SHARE,
  DREAM_SOLID_RING,
  DREAM_STEP_FPS,
  DREAM_TITLE_CROWN_PX,
  DREAM_TRAIL,
  DREAM_TRAIL_GAP_PX,
} from '../../constants.js';
import type { DreamPhase } from './queue.js';

export interface DreamSize {
  w: number;
  h: number;
  capB: number;
  picY: number;
}

type Prim = [cx: number, cy: number, r: number] | [x: number, y: number, w: number, h: number, r: number];

/** The silhouette (CSS px), the mockup's `prims()` for its cloud. */
function prims(W: number, H: number): Prim[] {
  return [
    [14, H * 0.133, W - 28, H * 0.756, H * 0.2],
    [W * 0.25, H * 0.222, H * 0.161],
    [W * 0.5, H * 0.206, H * 0.2],
    [W * 0.75, H * 0.222, H * 0.161],
    [W * 0.1, H * 0.5, H * 0.117],
    [W * 0.9, H * 0.5, H * 0.117],
    [W * 0.26, H * 0.833, H * 0.133],
    [W * 0.52, H * 0.856, H * 0.139],
    [W * 0.78, H * 0.833, H * 0.128],
  ];
}

function inside(list: Prim[], x: number, y: number): boolean {
  for (const p of list) {
    if (p.length === 3) {
      if ((x - p[0]) ** 2 + (y - p[1]) ** 2 <= p[2] ** 2) return true;
      continue;
    }
    const [rx, ry, w, h, r] = p;
    if (x < rx || x > rx + w || y < ry || y > ry + h) continue;
    const qx = Math.max(rx + r - x, 0, x - (rx + w - r));
    const qy = Math.max(ry + r - y, 0, y - (ry + h - r));
    if (qx * qx + qy * qy <= r * r) return true;
  }
  return false;
}

export interface DreamCells {
  cols: number;
  rows: number;
  /** Per cell (j * cols + i): its ring, -1 outside. */
  ring: Int8Array;
  /** Per cell: its band (0..DREAM_BAND_STEPS) at time 0, from its angle round the middle. */
  turn: Float32Array;
  /** The glint's cells: [i, j, alpha]. */
  glint: Array<[number, number, number]>;
  /** Per cell: its distance from the middle (about 1 at the corners), the order it grows in. */
  sweep: Float32Array;
}

/** The deepest ring counted: past the solid ring nothing differs. */
const RING_MAX = 6;
const memo = new Map<string, DreamCells>();

/** The cloud on its cells for a bubble of `size` (made once per size). */
export function dreamCells(size: DreamSize): DreamCells {
  const key = `${size.w}x${size.h}`;
  const kept = memo.get(key);
  if (kept) return kept;
  const C = DREAM_CELL_PX;
  const cols = Math.floor(size.w / C);
  const rows = Math.floor(size.h / C);
  const list = prims(size.w, size.h);
  const isIn = new Uint8Array(cols * rows);
  for (let j = 0; j < rows; j++)
    for (let i = 0; i < cols; i++) isIn[j * cols + i] = inside(list, (i + 0.5) * C, (j + 0.5) * C) ? 1 : 0;
  const cell = (i: number, j: number) => i >= 0 && j >= 0 && i < cols && j < rows && isIn[j * cols + i] === 1;
  const ring = new Int8Array(cols * rows).fill(-1);
  const turn = new Float32Array(cols * rows);
  const sweep = new Float32Array(cols * rows);
  const glint: Array<[number, number, number]> = [];
  const [lx, ly, lr] = [size.w * 0.25, size.h * 0.222, size.h * 0.161]; // the upper-left lobe
  for (let j = 0; j < rows; j++)
    for (let i = 0; i < cols; i++) {
      if (!cell(i, j)) continue;
      let d = 0;
      // the distance (square rings) to the nearest cell outside, less one
      for (; d < RING_MAX; d++) {
        let out = false;
        for (let a = -d - 1; a <= d + 1 && !out; a++)
          for (let b = -d - 1; b <= d + 1 && !out; b++)
            if (Math.max(Math.abs(a), Math.abs(b)) === d + 1 && !cell(i + a, j + b)) out = true;
        if (out) break;
      }
      ring[j * cols + i] = d;
      const ang = Math.atan2(j - rows / 2, i - cols / 2) / (2 * Math.PI);
      turn[j * cols + i] = (ang + 1) * DREAM_BAND_STEPS;
      sweep[j * cols + i] = Math.hypot((i - cols / 2) / cols, (j - rows / 2) / rows) / Math.SQRT1_2;
      const x = i * C + C / 2;
      const y = j * C + C / 2;
      const rr = Math.hypot(x - lx, y - ly);
      const deg = (Math.atan2(y - ly, x - lx) * 180) / Math.PI + 360;
      if (rr > lr - DREAM_GLINT.inner && rr < lr - DREAM_GLINT.outer && deg > DREAM_GLINT.from && deg < DREAM_GLINT.to)
        glint.push([
          i,
          j,
          deg > DREAM_GLINT.midFrom && deg < DREAM_GLINT.midTo ? DREAM_COLORS.glintAlpha : DREAM_COLORS.glintSoftAlpha,
        ]);
    }
  const out = { cols, rows, ring, turn, glint, sweep };
  memo.set(key, out);
  return out;
}

/** The widest caption (CSS px), centred with its bottom at `capB`, that lies only on cells of
 *  ring DREAM_CAP_RING or deeper (clear of the outline and its dither). */
export function captionRoom(size: DreamSize): number {
  const { cols, ring } = dreamCells(size);
  const C = DREAM_CELL_PX;
  const fits = (w: number) => {
    const x0 = (size.w - w) / 2;
    for (let j = Math.floor((size.capB - DREAM_CAP_H) / C); j <= Math.floor((size.capB - 1) / C); j++)
      for (let i = Math.floor(x0 / C); i <= Math.floor((x0 + w - 1) / C); i++)
        if (ring[j * cols + i] < DREAM_CAP_RING) return false;
    return true;
  };
  let w = size.w;
  while (w > 0 && !fits(w)) w -= 2;
  return w;
}

/** The highest y (CSS px) from which the cloud is solid (ring >= DREAM_SOLID_RING) across its
 *  crown, DREAM_TITLE_CROWN_PX either side of the middle: where a title's top may lie. */
export function titleTop(size: DreamSize): number {
  const { cols, rows, ring } = dreamCells(size);
  const C = DREAM_CELL_PX;
  const [i0, i1] = [Math.floor((size.w / 2 - DREAM_TITLE_CROWN_PX) / C), Math.floor((size.w / 2 + DREAM_TITLE_CROWN_PX - 1) / C)];
  for (let j = 0; j < rows; j++) {
    let solid = true;
    for (let i = i0; i <= i1 && solid; i++) solid = ring[j * cols + i] >= DREAM_SOLID_RING;
    if (solid) return j * C;
  }
  return size.picY;
}

/**
 * Where the character's feet land in the bubble (CSS px from its top), `z` CSS px a world px, the
 * highest title `reach` world px over the feet (titleReach): the mockup's look-up point, lower by
 * just enough that the title's top is on solid cells, never so low that the feet and their rings
 * meet the caption.
 */
export function dreamFeetY(size: DreamSize, z: number, reach: number): number {
  const mockup = size.picY + DREAM_LOOK_UP_PX * z;
  // ponytail: the caption wins over the title: a figure well over the classic one at z 2 (dpr 1,
  // desktop) has its title's top cut by the cloud; a whole zoom a step smaller is the way out
  return Math.min(Math.max(mockup, titleTop(size) + reach * z), size.capB - DREAM_CAP_H - DREAM_FEET_ROOM_PX * z);
}

/** The band step showing at time `t` (s): the cloud is drawn again only when it changes. */
export const bandStep = (t: number): number =>
  Math.floor(t * DREAM_BAND_TURNS_PER_SEC * DREAM_BAND_STEPS);

/** Cell `i` from the bubble's left edge, in device px (whole, whatever the ratio). */
const edge = (i: number, dpr: number) => Math.round(i * DREAM_CELL_PX * dpr);

/** Which cells show: all (null), or those set in `on` (1 per cell). */
export type DreamOn = Uint8Array | null;

const shownAt = (cells: DreamCells, on: DreamOn, i: number, j: number) =>
  i >= 0 &&
  j >= 0 &&
  i < cells.cols &&
  j < cells.rows &&
  cells.ring[j * cells.cols + i] >= 0 &&
  (!on || on[j * cells.cols + i] === 1);
/** A shown cell with a cell not shown beside it. */
const atEdge = (cells: DreamCells, on: DreamOn, i: number, j: number) =>
  !shownAt(cells, on, i - 1, j) ||
  !shownAt(cells, on, i + 1, j) ||
  !shownAt(cells, on, i, j - 1) ||
  !shownAt(cells, on, i, j + 1);

/** The cloud (drawCells): a hard drop one cell down-right, the fill, a shade along the top inside,
 *  the outline in the band (`step` from bandStep); only the cells `on`, the edge of what shows a
 *  line too when `edgeAll` (it grows or tears); `squash`: pressed one cell (out at the sides, in at
 *  top and bottom). `ctx`'s canvas is one cell bigger than the bubble. */
export function drawCloud(
  ctx: CanvasRenderingContext2D,
  cells: DreamCells,
  dpr: number,
  step: number,
  on: DreamOn = null,
  edgeAll = false,
  squash = false,
): void {
  const { cols, rows, ring, turn } = cells;
  const band = DREAM_COLORS.band;
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  const put = (i: number, j: number) =>
    ctx.fillRect(edge(i, dpr), edge(j, dpr), edge(i + 1, dpr) - edge(i, dpr), edge(j + 1, dpr) - edge(j, dpr));
  for (const pass of [0, 1])
    for (let j = 0; j < rows; j++)
      for (let i = 0; i < cols; i++) {
        if (!shownAt(cells, on, i, j)) continue;
        const r = ring[j * cols + i];
        if (pass === 0) ctx.fillStyle = DREAM_COLORS.drop;
        else if (r === 0) ctx.fillStyle = band[Math.floor(turn[j * cols + i] + step) % band.length];
        else if (edgeAll && atEdge(cells, on, i, j)) ctx.fillStyle = DREAM_COLORS.edge;
        else ctx.fillStyle = r === 1 && j < rows * DREAM_SHADE_SHARE ? DREAM_COLORS.shade : DREAM_COLORS.fill;
        const o = pass === 0 ? 1 : 0;
        if (!squash) put(i + o, j + o);
        else {
          // the left and right halves drawn twice, so no gap opens in the middle
          const dy = j < rows / 2 ? 1 : -1;
          put(i + o, j + dy + o);
          put(i + (i < cols / 2 ? -1 : 1) + o, j + dy + o);
        }
      }
}

/** The scene's mask (white = scene) over the film (shown cells with all four beside them shown):
 *  solid from DREAM_SOLID_RING, half the dots on the ring inside that, a quarter on ring 1, none on
 *  the outline. A dot is one CSS px. */
export function drawMask(ctx: CanvasRenderingContext2D, cells: DreamCells, dpr: number, on: DreamOn = null): void {
  const { cols, rows, ring } = cells;
  const dot = Math.max(1, Math.round(dpr));
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.fillStyle = DREAM_COLORS.mask;
  for (let j = 0; j < rows; j++)
    for (let i = 0; i < cols; i++) {
      const r = ring[j * cols + i];
      if (r < 1 || !shownAt(cells, on, i, j) || (on && atEdge(cells, on, i, j))) continue;
      const x0 = edge(i, dpr);
      const y0 = edge(j, dpr);
      const x1 = edge(i + 1, dpr);
      const y1 = edge(j + 1, dpr);
      if (r >= DREAM_SOLID_RING) {
        ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
        continue;
      }
      for (let y = y0; y < y1; y += dot)
        for (let x = x0; x < x1; x += dot) {
          const a = Math.floor(x / dot);
          const b = Math.floor(y / dot);
          if (r === 2 ? (a + b) % 2 === 0 : a % 2 === 0 && b % 2 === 0) ctx.fillRect(x, y, dot, dot);
        }
    }
}

/** The glint's white cells on the upper-left lobe (over the scene), on the cells shown. */
export function drawGlint(ctx: CanvasRenderingContext2D, cells: DreamCells, dpr: number, on: DreamOn = null): void {
  ctx.fillStyle = DREAM_COLORS.glint;
  for (const [i, j, a] of cells.glint) {
    if (on && !on[j * cells.cols + i]) continue;
    ctx.globalAlpha = a;
    ctx.fillRect(edge(i, dpr), edge(j, dpr), edge(i + 1, dpr) - edge(i, dpr), edge(j + 1, dpr) - edge(j, dpr));
  }
  ctx.globalAlpha = 1;
}

/** The cells grown at share `g` of the growth (from the middle out). */
export function grownCells(cells: DreamCells, g: number): Uint8Array {
  const on = new Uint8Array(cells.cols * cells.rows);
  if (g > 0)
    for (let k = 0; k < on.length; k++)
      on[k] = cells.ring[k] >= 0 && cells.sweep[k] <= g * DREAM_MOTION.growSlack + 1e-6 ? 1 : 0;
  return on;
}

/** One trail square now: how far from the card to its place (0..1), its bob (CSS px up), and, while
 *  it pops, its cross's reach in cells (0: a square). */
export interface DreamTrailPose {
  mv: number;
  lift: number;
  cross: number;
}

export interface DreamPose {
  /** The bubble's offset from its place (CSS px, whole cells). */
  dx: number;
  dy: number;
  /** Enter: the share of the cloud grown; null: all of it. */
  grow: number | null;
  /** Exit: the pop's time (s, on its steps); null: no pop. */
  pop: number | null;
  /** The step before the tear: pressed. */
  squash: boolean;
  /** The caption shows (in the pop the pop decides). */
  cap: boolean;
  trail: Array<DreamTrailPose | null>;
  ring: boolean;
  /** Without motion, the exit: nothing shows. */
  hidden: boolean;
}

/** Time `t` (s) on the steps of DREAM_STEP_FPS. */
export const onStep = (t: number): number => Math.floor(t * DREAM_STEP_FPS + 1e-6) / DREAM_STEP_FPS;
/** `v` CSS px on the cell grid. */
export const toCell = (v: number): number => Math.round(v / DREAM_CELL_PX) * DREAM_CELL_PX;
export const easeOut = (k: number): number => 1 - (1 - Math.min(1, Math.max(0, k))) ** 3;
const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const TAU = 2 * Math.PI;
const sway = (t: number): [number, number] => [
  toCell(DREAM_CELL_PX * Math.sin((onStep(t) * TAU) / DREAM_MOTION.swaySec[0])),
  toCell(DREAM_CELL_PX * Math.sin((onStep(t) * TAU) / DREAM_MOTION.swaySec[1] + DREAM_MOTION.swayPhase)),
];
const bob = (i: number, t: number) =>
  toCell(DREAM_CELL_PX * Math.sin((onStep(t) * TAU) / DREAM_MOTION.bobSec + i * DREAM_MOTION.bobPhase));
/** When the tear comes in the pop (s). */
export const TEAR_SEC = DREAM_POP.tearSteps / DREAM_STEP_FPS;

/**
 * The mockup's pixelPose: where the bubble is `t` s into `phase`, `age` s after it opened.
 * Enter: it rises from `toCard` (CSS px from its middle to the card's point, or straight below)
 * in grid steps while its cells grow from the middle, the trail squares leaving the card one by
 * one. Shown: it sways one cell, the squares bob one cell. Exit: the pop (pop.ts), where its sway
 * left it; the trail squares pop one by one from the cloud's side, the ring goes after them.
 * `motion` false (게임 효과 off, reduced motion): it is there, then not; nothing moves.
 */
export function dreamPose(
  phase: DreamPhase,
  t: number,
  age: number,
  motion: boolean,
  toCard: readonly [number, number],
): DreamPose {
  const still = { mv: 1, lift: 0, cross: 0 };
  if (!motion)
    return {
      dx: 0,
      dy: 0,
      grow: null,
      pop: null,
      squash: false,
      cap: true,
      trail: [still, still, still],
      ring: true,
      hidden: phase === 'exit',
    };
  const STEP = 1 / DREAM_STEP_FPS;
  if (phase === 'enter') {
    const M = DREAM_MOTION;
    const e = onStep(t) / DREAM_SEC.enter;
    const q = easeOut((e - M.riseFrom) / M.riseShare);
    const sw = sway(age);
    return {
      dx: toCell(toCard[0] * (1 - q) + sw[0] * q),
      dy: toCell(toCard[1] * (1 - q) + sw[1] * q),
      grow: clamp01((e - M.riseFrom) / M.growShare),
      pop: null,
      squash: false,
      cap: e > M.capFrom,
      trail: M.trail.map(([a, b], i) => {
        const x = clamp01((e - a) / (b - a));
        return x > 0
          ? { mv: Math.round(easeOut(x) * M.trailSteps) / M.trailSteps, lift: x >= 1 ? bob(i, age) : 0, cross: 0 }
          : null;
      }),
      ring: e > M.ringFrom,
      hidden: false,
    };
  }
  if (phase !== 'exit') {
    const sw = sway(age);
    return {
      dx: sw[0],
      dy: sw[1],
      grow: null,
      pop: null,
      squash: false,
      cap: true,
      trail: [0, 1, 2].map((i) => ({ mv: 1, lift: bob(i, age), cross: 0 })),
      ring: true,
      hidden: false,
    };
  }
  const p = onStep(t);
  const t0 = age - t;
  const sw = sway(t0);
  return {
    dx: sw[0],
    dy: sw[1],
    grow: null,
    pop: p,
    squash: p < TEAR_SEC - 1e-6 && p >= TEAR_SEC - STEP - 1e-6,
    cap: true,
    trail: [0, 1, 2].map((i) => {
      const a = Math.round((p - (TEAR_SEC + (i + 1) * STEP)) * DREAM_STEP_FPS);
      return a < 0 ? { mv: 1, lift: bob(i, t0), cross: 0 } : a < 2 ? { mv: 1, lift: bob(i, t0), cross: a + 1 } : null;
    }),
    ring: p < TEAR_SEC + 4 * STEP - 1e-6,
    hidden: false,
  };
}

/** The trail's geometry (trailHtml), page CSS px: the bubble at rest at (`bx`, `by`), the card. */
export function trailSquares(
  bx: number,
  by: number,
  size: { w: number; h: number },
  card: { x: number; y: number; w: number; h: number },
): { from: [number, number]; at: Array<[number, number, number]> } {
  const T = DREAM_TRAIL;
  const [ex, ey] = [bx + size.w - T.fromRight, by + size.h - T.fromBottom];
  const from: [number, number] = [card.x - T.toCard, card.y + card.h / 2];
  return {
    from,
    at: T.at.map((k, i) => [
      ex + (from[0] - ex) * k,
      ey + (from[1] - ey) * k,
      Math.ceil((T.r[i] * T.side) / DREAM_CELL_PX) * DREAM_CELL_PX,
    ]),
  };
}

/**
 * Where the trail goes when the character's party card is not seen (a zero-size box standing where a
 * card would be, for `trailSquares`), or null for no trail. `view.w` is the viewport's width and
 * `view.limit` the lowest y the trail may reach (above the bottom bar and the composer typed in).
 * Desktop: the point `DREAM_TRAIL_GAP_PX` right of the bubble's lower corner, as with a card, kept
 * `DREAM_TRAIL.room` inside the viewport. Phone: down from the cloud's lower right, leaning right.
 * ponytail: with the party list on screen and the card merely scrolled out, the anchor is still
 * this default point, not the list's edge.
 */
export function trailAnchor(
  bx: number,
  by: number,
  size: { w: number; h: number },
  phone: boolean,
  view: { w: number; limit: number },
): { x: number; y: number; w: 0; h: 0 } | null {
  const T = DREAM_TRAIL;
  const maxX = view.w - DREAM_EDGE_PX - T.room;
  const bottom = by + size.h;
  if (!phone) return { x: Math.min(bx + size.w + DREAM_TRAIL_GAP_PX - T.toCard, maxX) + T.toCard, y: bottom, w: 0, h: 0 };
  const fy = Math.min(bottom + T.phone.drop, view.limit - T.room);
  if (fy - (bottom - T.fromBottom) < T.phone.minRun) return null;
  const fx = Math.min(bx + size.w - T.fromRight + T.phone.lean, maxX);
  return { x: fx + T.toCard, y: fy, w: 0, h: 0 };
}

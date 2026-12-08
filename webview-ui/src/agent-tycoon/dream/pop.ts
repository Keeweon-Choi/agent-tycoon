/**
 * T-255: the dream bubble's pop, recipe B of the fourth mockup round (톡 + 링 + 아기 방울;
 * dream4-build.mjs RECIPES.B, its set-up and paintPop, dream4-notes.md). One art pixel is one cloud
 * cell; time moves in steps of DREAM_STEP_FPS; nothing fades with alpha; only the outline's five
 * colours, white and the drop's ink. A tear at one point with a white cross; a hole spreads from it
 * over the film and crosses the cloud in DREAM_POP.crossSec (the cloud's cells and the scene go
 * with it: popCells); shards in their outline cell's colour fly along the outline away from the
 * tear and a little out, shrink, trail one cell and blink out; a one-dot shock ring; four baby
 * bubbles by the tear that pop in turn as four-dot crosses; two steps of after-mist; the caption
 * goes before the hole comes near it.
 *
 * Pure in time: the same step draws the same picture (index-hashed chance, never Math.random).
 */
import { DREAM_CELL_PX, DREAM_COLORS, DREAM_POP, DREAM_STEP_FPS } from '../../constants.js';
import { type DreamCells, easeOut, onStep, TEAR_SEC } from './cloud.js';

const U = DREAM_CELL_PX;
const STEP = 1 / DREAM_STEP_FPS;
const EPS = 1e-6;
const { band: BAND, white: WHITE } = DREAM_COLORS;

/** A stable 0..1 per index (the mockup's hash). */
const hash = (i: number) => {
  const x = Math.sin(i * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
};
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
/** Steps from `t` to `t0`, whole. */
const stepsSince = (t: number, t0: number) => Math.round((t - t0) * DREAM_STEP_FPS);

interface Cell {
  k: number;
  i: number;
  j: number;
  /** Its angle round the middle (rad), its middle (CSS px), outward from the bubble's middle. */
  a: number;
  p: [number, number];
  rn: [number, number];
}
interface Shard {
  c: Cell;
  t0: number;
  life: number;
  dir: [number, number];
  dist: number;
  k: number;
}
interface Baby {
  base: [number, number];
  dir: [number, number];
  t0: number;
  tp: number;
  col: string;
}

export interface PopPlan {
  /** Per cell: the step (s) the hole reaches it; it shows before. */
  tq: Float32Array;
  tear: Cell;
  shards: Shard[];
  babies: Baby[];
  ringDots: Cell[];
  holeEnd: number;
  /** The caption goes at this step (s). */
  capGone: number;
}

/** The pop of a bubble of `size` (CSS px) whose caption is the box `cap` (CSS px of the bubble). */
export function popPlan(
  cells: DreamCells,
  size: { w: number; h: number },
  cap: { x: number; y: number; w: number; h: number },
): PopPlan {
  const P = DREAM_POP;
  const { cols, rows, ring } = cells;
  const mid = [size.w / 2, size.h / 2];
  const all: Cell[] = [];
  for (let j = 0; j < rows; j++)
    for (let i = 0; i < cols; i++) {
      const k = j * cols + i;
      if (ring[k] < 0) continue;
      const p: [number, number] = [i * U + U / 2, j * U + U / 2];
      const r = Math.hypot(p[0] - mid[0], p[1] - mid[1]) || 1;
      all.push({
        k,
        i,
        j,
        a: Math.atan2(j - rows / 2, i - cols / 2),
        p,
        rn: [(p[0] - mid[0]) / r, (p[1] - mid[1]) / r],
      });
    }
  const outline = all.filter((c) => ring[c.k] === 0);
  // the tear: the outline cell nearest the recipe's angle; the hole opens from it at one speed
  const tear = outline.reduce(
    (b, x) => (Math.abs(wrap(x.a - P.tearAngle)) < Math.abs(wrap(b.a - P.tearAngle)) ? x : b),
    outline[0],
  );
  const dist = (c: Cell) => Math.hypot(c.p[0] - tear.p[0], c.p[1] - tear.p[1]);
  const v = Math.max(...all.map(dist)) / P.crossSec;
  const tc = new Float32Array(cols * rows);
  const tq = new Float32Array(cols * rows);
  let holeEnd = 0;
  for (const c of all) {
    tc[c.k] = TEAR_SEC + dist(c) / v;
    tq[c.k] = Math.ceil(tc[c.k] * DREAM_STEP_FPS - EPS) / DREAM_STEP_FPS;
    holeEnd = Math.max(holeEnd, tq[c.k]);
  }
  // the shards: outline cells evenly spread along the hole's way round, each flung along the outline
  // (away from the tear) and a little out
  const byT = [...outline].sort((a, b) => tc[a.k] - tc[b.k]);
  const shards: Shard[] = [];
  for (let k = 0; k < P.shards; k++) {
    const c = byT[Math.floor(((k + 0.5) / P.shards) * byT.length)];
    const side = Math.sign(wrap(c.a - tear.a)) || 1;
    const d = [
      P.along * -c.rn[1] * side + P.out * c.rn[0],
      P.along * c.rn[0] * side + P.out * c.rn[1],
    ];
    const n = Math.hypot(d[0], d[1]);
    shards.push({
      c,
      t0: tq[c.k],
      life: Math.max(STEP * 2, Math.min(P.shardSec, P.recipeSec - STEP - tq[c.k])),
      dir: [d[0] / n, d[1] / n],
      dist: (P.reach - P.reachLess * hash(k)) * U,
      k,
    });
  }
  // baby bubbles: born by the tear, drifting out one cell every other step, popping as crosses
  const babies: Baby[] = [];
  for (let k = 0; k < P.babies; k++) {
    const a = tear.a + (k / Math.max(1, P.babies - 1) - 0.5) * P.babySpread;
    babies.push({
      base: [tear.p[0] + Math.cos(a) * P.babyFrom * U, tear.p[1] + Math.sin(a) * P.babyFrom * U],
      dir: [Math.cos(a), Math.sin(a)],
      t0: onStep(TEAR_SEC) + STEP,
      tp: Math.ceil((TEAR_SEC + P.babyAt + k * P.babyGap) * DREAM_STEP_FPS - EPS) / DREAM_STEP_FPS,
      col: BAND[k % BAND.length],
    });
  }
  // the caption goes once the hole is within capClear px of it
  const gap = Math.hypot(
    Math.max(cap.x - tear.p[0], 0, tear.p[0] - (cap.x + cap.w)),
    Math.max(cap.y - tear.p[1], 0, tear.p[1] - (cap.y + cap.h)),
  );
  const capGone = onStep(TEAR_SEC + Math.max(0, gap - P.capClear) / v);
  return {
    tq,
    tear,
    shards,
    babies,
    ringDots: outline.filter((_, k) => k % P.ringEvery === 0),
    holeEnd,
    capGone,
  };
}

/** The cloud's cells still there at pop time `t` (s). */
export function popCells(plan: PopPlan, cells: DreamCells, t: number): Uint8Array {
  const on = new Uint8Array(cells.cols * cells.rows);
  for (let k = 0; k < on.length; k++)
    on[k] = cells.ring[k] >= 0 && onStep(t) < plan.tq[k] - EPS ? 1 : 0;
  return on;
}

/** The caption still shows at pop time `t`. */
export const popCaption = (plan: PopPlan, t: number): boolean => onStep(t) < plan.capGone - EPS;

/** The effect canvas's size (CSS px): the bubble and DREAM_POP.pad round it. */
export const popCanvasSize = (size: { w: number; h: number }) => ({
  w: size.w + 2 * DREAM_POP.pad,
  h: size.h + 2 * DREAM_POP.pad,
});

/**
 * Draws the pop at time `t` (s) into `ctx` (the effect canvas, popCanvasSize at `dpr`; cleared
 * first). `step`: the outline band's step (bandStep), so shards keep their cell's colour. `seen`
 * collects the shards drawn (tests).
 */
export function paintPop(
  ctx: CanvasRenderingContext2D,
  plan: PopPlan,
  cells: DreamCells,
  t: number,
  dpr: number,
  step: number,
  seen?: Set<number>,
): void {
  const P = DREAM_POP;
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  const now = onStep(t);
  const k12 = Math.round(now * DREAM_STEP_FPS);
  const px = (v: number) => Math.round(v * dpr);
  const snap = (v: number) => Math.round(v / U) * U;
  // a block w x h cells whose middle is at (x, y) CSS px of the bubble, on the grid
  const B = (x: number, y: number, col: string, w = 1, h = w) => {
    const x0 = P.pad + snap(x - (w * U) / 2);
    const y0 = P.pad + snap(y - (h * U) / 2);
    ctx.fillStyle = col;
    ctx.fillRect(px(x0), px(y0), px(x0 + w * U) - px(x0), px(y0 + h * U) - px(y0));
  };
  const star = (x: number, y: number, r: number, col: string) => {
    for (let i = -r; i <= r; i++) {
      B(x + i * U, y, col);
      B(x, y + i * U, col);
    }
    B(x, y, WHITE);
  };
  const bandOf = (c: Cell) => BAND[Math.floor(cells.turn[c.k] + step) % BAND.length];
  const bayer = (x: number, y: number, lvl: number) =>
    [
      [0, 2],
      [3, 1],
    ][((Math.round(y / U) % 2) + 2) % 2][((Math.round(x / U) % 2) + 2) % 2] < lvl;
  const { tear } = plan;
  // the tear's sparkle: a white-hearted cross, then a smaller one
  const ta = now - onStep(TEAR_SEC);
  if (ta >= 0 && ta < 2 * STEP - EPS)
    star(tear.p[0] + tear.rn[0] * U, tear.p[1] + tear.rn[1] * U, ta < STEP - EPS ? 2 : 1, BAND[0]);
  // the shock ring: white, colour, then thinner in the 2x2 Bayer pattern
  const ra = stepsSince(now, onStep(TEAR_SEC));
  if (ra >= 0 && ra < P.ringSteps)
    for (const c of plan.ringDots) {
      const off = P.ringOff[ra] * U;
      const X = c.p[0] + c.rn[0] * off;
      const Y = c.p[1] + c.rn[1] * off;
      if (ra >= 2 && !bayer(X, Y, ra === 2 ? 2 : 1)) continue;
      B(X, Y, ra === 0 ? WHITE : bandOf(c));
    }
  // the shards
  for (const sh of plan.shards) {
    const a = now - sh.t0;
    if (a < 0 || a >= sh.life - EPS) continue;
    const k = a / sh.life;
    const d = sh.dist * easeOut(k);
    const x = sh.c.p[0] + sh.dir[0] * d;
    const y = sh.c.p[1] + sh.dir[1] * d + U * k * k;
    if (k > 0.6 && k12 % 2 === 1) continue; // blinking out
    seen?.add(sh.k);
    const col = bandOf(sh.c);
    if (k < 0.45) B(x - sh.dir[0] * U * P.tail, y - sh.dir[1] * U * P.tail, col); // a one-cell tail
    B(x, y, col, k < 0.4 ? 2 : 1);
  }
  // baby bubbles: a 4x4-cell ring with a white glint, then a four-dot cross two cells out, then three
  for (const bb of plan.babies) {
    if (now < bb.t0 - EPS) continue;
    const drift = Math.min(2, Math.floor(stepsSince(now, bb.t0) / 2)) * U;
    const x = bb.base[0] + bb.dir[0] * drift;
    const y = bb.base[1] + bb.dir[1] * drift - drift / 2;
    const a = stepsSince(now, bb.tp);
    if (a < 0) {
      for (const [i, j] of BABY_RING) B(x + (i - 1.5) * U, y + (j - 1.5) * U, bb.col);
      B(x - 0.5 * U, y - 0.5 * U, WHITE);
    } else if (a < 2)
      for (const [i, j] of CROSS) B(x + i * (a + 2) * U, y + j * (a + 2) * U, bb.col);
  }
  // the after-mist: a fine scatter inside the old outline for two steps once the hole has crossed
  const ma = stepsSince(now, plan.holeEnd);
  if (ma >= 0 && ma < P.mist.length)
    for (let j = 0; j < cells.rows; j++)
      for (let i = 0; i < cells.cols; i++) {
        if (cells.ring[j * cells.cols + i] < 1 || hash(i * 131 + j * 7) >= P.mist[ma]) continue;
        B(i * U + U / 2, j * U + U / 2, BAND[1]);
      }
}

const BABY_RING = [
  [1, 0],
  [2, 0],
  [0, 1],
  [3, 1],
  [0, 2],
  [3, 2],
  [1, 3],
  [2, 3],
] as const;
const CROSS = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
] as const;

import { describe, expect, it } from 'vitest';

import {
  DREAM_CELL_PX,
  DREAM_POP_STEPS,
  DREAM_SEC,
  DREAM_SIZE,
  DREAM_STEP_FPS,
} from '../../constants.js';
import { dreamCells, dreamPose } from './cloud.js';
import { paintPop, popCanvasSize, popCaption, popCells, popPlan } from './pop.js';

type Rect = [x: number, y: number, w: number, h: number];

/** A context that records its rectangles (at dpr 1 a device px is a CSS px). */
function recorder(w: number, h: number) {
  const rects: Rect[] = [];
  const ctx = {
    canvas: { width: w, height: h },
    fillStyle: '',
    clearRect: () => void rects.splice(0),
    fillRect: (x: number, y: number, rw: number, rh: number) => void rects.push([x, y, rw, rh]),
  } as unknown as CanvasRenderingContext2D;
  return { ctx, rects };
}

const size = DREAM_SIZE.desktop;
const cells = dreamCells(size);
// the caption as the bubble lays it (centred, its bottom at capB)
const cap = { x: 100, y: size.capB - 38, w: 184, h: 38 };
const plan = popPlan(cells, size, cap);
const box = popCanvasSize(size);
const at = (n: number) => n / DREAM_STEP_FPS;

describe('the dream bubble pop, recipe B (T-255)', () => {
  it('lasts exactly the exit: eight steps, the last of them still drawing, nothing after', () => {
    expect(DREAM_SEC.exit).toBeCloseTo(DREAM_POP_STEPS / DREAM_STEP_FPS);
    const drawn = (t: number) => {
      const { ctx, rects } = recorder(box.w, box.h);
      paintPop(ctx, plan, cells, t, 1, 0);
      const pose = dreamPose('exit', t, 10 + t, true, [0, 150]);
      return (
        rects.length +
        popCells(plan, cells, t).reduce((a, b) => a + b, 0) +
        pose.trail.filter(Boolean).length
      );
    };
    for (let n = 0; n < DREAM_POP_STEPS; n++) expect(drawn(at(n))).toBeGreaterThan(0);
    expect(drawn(at(DREAM_POP_STEPS))).toBe(0);
    expect(popCaption(plan, at(DREAM_POP_STEPS))).toBe(false);
  });

  it('draws on the cell grid, inside its canvas, and the same picture for the same step', () => {
    for (let n = 0; n <= DREAM_POP_STEPS; n++) {
      const { ctx, rects } = recorder(box.w, box.h);
      // anywhere in the step: the same rectangles
      paintPop(ctx, plan, cells, at(n) + 0.01, 1, 3);
      const again = recorder(box.w, box.h);
      paintPop(again.ctx, plan, cells, at(n) + 0.07, 1, 3);
      expect(again.rects).toEqual(rects);
      for (const [x, y, w, h] of rects) {
        for (const v of [x, y, w, h]) expect(v % DREAM_CELL_PX).toBe(0);
        expect(x).toBeGreaterThanOrEqual(0);
        expect(y).toBeGreaterThanOrEqual(0);
        expect(x + w).toBeLessThanOrEqual(box.w);
        expect(y + h).toBeLessThanOrEqual(box.h);
      }
    }
  });

  it('flings 20 shards in all', () => {
    const seen = new Set<number>();
    for (let n = 0; n < DREAM_POP_STEPS; n++)
      paintPop(recorder(box.w, box.h).ctx, plan, cells, at(n), 1, 0, seen);
    expect(seen.size).toBe(20);
  });

  it('takes the cloud away with the hole, from the tear, and the caption before the hole reaches it', () => {
    const count = (t: number) => popCells(plan, cells, t).reduce((a, b) => a + b, 0);
    expect(count(0)).toBe(cells.ring.filter((r) => r >= 0).length);
    for (let n = 1; n <= DREAM_POP_STEPS; n++)
      expect(count(at(n))).toBeLessThanOrEqual(count(at(n - 1)));
    expect(popCaption(plan, 0)).toBe(true);
    // when it goes, no caption cell is gone yet
    const gone = plan.capGone;
    const left = popCells(plan, cells, gone - 1e-3);
    for (let y = cap.y; y < cap.y + cap.h; y += DREAM_CELL_PX)
      for (let x = cap.x; x < cap.x + cap.w; x += DREAM_CELL_PX)
        expect(
          left[Math.floor(y / DREAM_CELL_PX) * cells.cols + Math.floor(x / DREAM_CELL_PX)],
        ).toBe(1);
  });
});

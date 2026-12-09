import { describe, expect, it } from 'vitest';

import {
  DREAM_CAP_H,
  DREAM_CAP_RING,
  DREAM_CELL_PX,
  DREAM_EDGE_PX,
  DREAM_FEET_ROOM_PX,
  DREAM_LOOK_UP_PX,
  DREAM_SEC,
  DREAM_SIZE,
  DREAM_SOLID_RING,
  DREAM_STEP_FPS,
  DREAM_TITLE_CROWN_PX,
  DREAM_TRAIL,
  DREAM_TRAIL_GAP_PX,
  DREAM_ZOOM_PER_DPR,
  LOUNGE_FIGURE_PX,
} from '../../constants.js';
import { titleReach } from '../director/actions.js';
import { captionRoom, dreamCells, dreamFeetY, dreamPose, grownCells, titleTop, trailAnchor, trailSquares } from './cloud.js';

/** The mockup's widest caption (the phone's rebirth with its 5th fresh start, dream2-notes.md). */
const MOCKUP_WIDEST_CAPTION_PX = 215;

describe('the dream cloud (T-255)', () => {
  for (const [name, size] of Object.entries(DREAM_SIZE))
    it(`${name}: the caption has room for the mockup's widest, on cells clear of the outline and its dither`, () => {
      const room = captionRoom(size);
      expect(room).toBeGreaterThanOrEqual(MOCKUP_WIDEST_CAPTION_PX);
      const { cols, ring } = dreamCells(size);
      const x0 = (size.w - room) / 2;
      for (let y = size.capB - DREAM_CAP_H; y < size.capB; y++)
        for (let x = x0; x < x0 + room; x++)
          expect(ring[Math.floor(y / DREAM_CELL_PX) * cols + Math.floor(x / DREAM_CELL_PX)]).toBeGreaterThanOrEqual(
            DREAM_CAP_RING,
          );
    });

  it('has one outline all round: its middle shows the scene fully, its corners are outside', () => {
    const size = DREAM_SIZE.desktop;
    const { cols, rows, ring, glint } = dreamCells(size);
    expect(ring[0]).toBe(-1);
    expect(ring[rows * cols - 1]).toBe(-1);
    const mid = Math.floor(size.picY / DREAM_CELL_PX) * cols + cols / 2;
    expect(ring[mid]).toBeGreaterThanOrEqual(DREAM_SOLID_RING);
    // every inside cell next to an outside one is the outline
    for (let j = 1; j < rows - 1; j++)
      for (let i = 1; i < cols - 1; i++) {
        const r = ring[j * cols + i];
        const outNext = [ring[j * cols + i - 1], ring[j * cols + i + 1], ring[(j - 1) * cols + i], ring[(j + 1) * cols + i]].includes(-1);
        if (r >= 0 && outNext) expect(r).toBe(0);
      }
    expect(glint.length).toBeGreaterThan(0);
  });

  it('rises from the card point on the cell grid, grows from the middle, in pixel-art steps', () => {
    const toCard = [230, 260] as const;
    const first = dreamPose('enter', 0, 0, true, toCard);
    expect([first.dx, first.dy]).toEqual([232, 260]); // the card point, on the grid
    expect(first.grow).toBe(0);
    expect(first.cap).toBe(false);
    for (let t = 0; t <= DREAM_SEC.enter; t += 0.01) {
      const p = dreamPose('enter', t, t, true, toCard);
      expect(Math.abs(p.dx % DREAM_CELL_PX)).toBe(0);
      expect(Math.abs(p.dy % DREAM_CELL_PX)).toBe(0);
      // within one step (1/DREAM_STEP_FPS s) nothing changes
      const s = Math.floor(t * DREAM_STEP_FPS) / DREAM_STEP_FPS;
      expect(dreamPose('enter', s + 0.2 / DREAM_STEP_FPS, s + 0.2 / DREAM_STEP_FPS, true, toCard)).toEqual(
        dreamPose('enter', s + 0.8 / DREAM_STEP_FPS, s + 0.8 / DREAM_STEP_FPS, true, toCard),
      );
    }
    const done = dreamPose('enter', DREAM_SEC.enter - 0.01, DREAM_SEC.enter, true, toCard);
    expect(done.grow).toBe(1);
    expect(done.cap).toBe(true);
    expect(done.trail.every((x) => x && x.mv === 1)).toBe(true);
    // the cells grow from the middle out
    const half = grownCells(dreamCells(DREAM_SIZE.desktop), 0.5);
    const { cols, rows } = dreamCells(DREAM_SIZE.desktop);
    expect(half[Math.floor(rows / 2) * cols + cols / 2]).toBe(1);
    expect(half[Math.floor(rows / 2) * cols + 2]).toBe(0);
  });

  it('sways and bobs at most one cell while it shows', () => {
    for (let age = 1; age < 20; age += 0.05) {
      const p = dreamPose('play', 0, age, true, [0, 150]);
      for (const v of [p.dx, p.dy, ...p.trail.map((x) => x!.lift)]) {
        expect(Math.abs(v)).toBeLessThanOrEqual(DREAM_CELL_PX);
        expect(Math.abs(v % DREAM_CELL_PX)).toBe(0);
      }
    }
  });

  it('pops where its sway left it; the trail pops from the cloud side, the ring after', () => {
    const age = 7.3;
    const shown = dreamPose('hold', 0.4, age, true, [0, 150]);
    const p0 = dreamPose('exit', 0, age + 0, true, [0, 150]);
    expect([p0.dx, p0.dy]).toEqual([shown.dx, shown.dy]);
    expect(p0.squash).toBe(true);
    const crossAt = (i: number) => {
      for (let n = 0; n < 8; n++) if (dreamPose('exit', n / DREAM_STEP_FPS, age + n / DREAM_STEP_FPS, true, [0, 150]).trail[i]?.cross) return n;
      return -1;
    };
    expect(crossAt(0)).toBeLessThan(crossAt(1));
    expect(crossAt(1)).toBeLessThan(crossAt(2));
    expect(dreamPose('exit', 7 / DREAM_STEP_FPS, age, true, [0, 150]).ring).toBe(false);
  });

  it('without game motion it is there or not: nothing moves', () => {
    for (const ph of ['enter', 'play'] as const)
      for (const t of [0, 0.3, 1]) {
        const p = dreamPose(ph, t, t, false, [200, 200]);
        expect([p.dx, p.dy, p.grow, p.hidden, p.cap]).toEqual([0, 0, null, false, true]);
        expect(p.trail.every((x) => x && x.lift === 0 && x.cross === 0)).toBe(true);
      }
    expect(dreamPose('exit', 0, 5, false, [0, 150]).hidden).toBe(true);
    expect(dreamPose('exit', 0, 5, false, [0, 150]).pop).toBeNull();
  });

  describe('framed by what must show: the highest title in the cloud, the feet over the caption', () => {
    /** Feet and title top (CSS px in the bubble) for a figure `h` tall at device pixel ratio `dpr`. */
    const frame = (shell: 'desktop' | 'phone', h: number, dpr: number) => {
      const size = DREAM_SIZE[shell];
      const zoom = Math.max(1, Math.round(DREAM_ZOOM_PER_DPR[shell] * dpr));
      const z = zoom / dpr;
      const reach = titleReach(h, zoom, dpr);
      const feet = dreamFeetY(size, z, reach);
      return { size, z, feet, title: feet - reach * z, capTop: size.capB - DREAM_CAP_H };
    };

    it('the clear line is solid cells across the crown, under the top lobe', () => {
      for (const size of Object.values(DREAM_SIZE)) {
        const top = titleTop(size);
        const { cols, ring } = dreamCells(size);
        for (let x = size.w / 2 - DREAM_TITLE_CROWN_PX; x < size.w / 2 + DREAM_TITLE_CROWN_PX; x++)
          expect(ring[Math.floor(top / DREAM_CELL_PX) * cols + Math.floor(x / DREAM_CELL_PX)]).toBeGreaterThanOrEqual(
            DREAM_SOLID_RING,
          );
        expect(top).toBeLessThan(size.picY);
      }
    });

    it('dpr 1 (zoom 2): a classic figure has its title inside and its feet over the caption', () => {
      const f = frame('desktop', LOUNGE_FIGURE_PX, 1);
      expect(f.title).toBeGreaterThanOrEqual(titleTop(f.size));
      expect(f.feet + DREAM_FEET_ROOM_PX * f.z).toBeLessThanOrEqual(f.capTop);
      // lower than the mockup's look-up point: there its title was cut
      expect(f.feet).toBeGreaterThan(f.size.picY + DREAM_LOOK_UP_PX * f.z);
    });

    it('dpr 1 (zoom 2): a 32 px figure keeps its feet over the caption, its title as high as that allows', () => {
      const f = frame('desktop', 32, 1);
      expect(f.feet + DREAM_FEET_ROOM_PX * f.z).toBe(f.capTop);
      // the ceiling (ponytail in dreamFeetY): the caption wins, the title's top is cut this much
      expect(titleTop(f.size) - f.title).toBeGreaterThan(0);
      expect(titleTop(f.size) - f.title).toBeLessThan(2 * DREAM_CELL_PX);
    });

    it('dpr 1.25 (zoom 2): classic and 32 px figures both fit', () => {
      for (const h of [LOUNGE_FIGURE_PX, 32]) {
        const f = frame('desktop', h, 1.25);
        expect(f.title).toBeGreaterThanOrEqual(titleTop(f.size));
        expect(f.feet + DREAM_FEET_ROOM_PX * f.z).toBeLessThanOrEqual(f.capTop);
      }
    });

    it("dpr 2 (zoom 3): the mockup's look-up point, unchanged", () => {
      const f = frame('desktop', LOUNGE_FIGURE_PX, 2);
      expect(f.feet).toBe(f.size.picY + DREAM_LOOK_UP_PX * f.z);
    });

    it('phone (z 1): the title inside, the feet over the caption, at most a few px under the mockup', () => {
      for (const dpr of [1, 2, 3]) {
        const f = frame('phone', LOUNGE_FIGURE_PX, dpr);
        expect(f.z).toBe(1);
        expect(f.title).toBeGreaterThanOrEqual(titleTop(f.size));
        expect(f.feet + DREAM_FEET_ROOM_PX).toBeLessThanOrEqual(f.capTop);
        expect(f.feet - (f.size.picY + DREAM_LOOK_UP_PX)).toBeLessThanOrEqual(2 * DREAM_CELL_PX);
      }
    });
  });

  describe('the trail without a card (T-257)', () => {
    const view = { w: 1280, limit: 700 };
    it('desktop: the card-seen picture minus the card, the end where a card would be', () => {
      const size = DREAM_SIZE.desktop;
      const card = { x: 1100, y: 300, w: 80, h: 50 };
      const [bx, by] = [card.x - DREAM_TRAIL_GAP_PX - size.w, card.y + card.h / 2 - size.h];
      const a = trailAnchor(bx, by, size, false, view)!;
      expect(a).toMatchObject({ x: card.x, y: by + size.h, w: 0, h: 0 });
      const [withCard, without] = [trailSquares(bx, by, size, card), trailSquares(bx, by, size, a)];
      expect(without.from[0]).toBe(withCard.from[0]);
      expect(without.from[1]).toBe(card.y + card.h / 2);
      expect(without.at.map((q) => q[2])).toEqual(withCard.at.map((q) => q[2]));
    });

    it('desktop: every square stays inside the viewport, the anchor moves in at the edge', () => {
      const size = DREAM_SIZE.desktop;
      const bx = view.w - size.w - DREAM_EDGE_PX;
      const a = trailAnchor(bx, 200, size, false, view)!;
      const t = trailSquares(bx, 200, size, a);
      for (const [x, , q] of t.at) expect(x + q / 2).toBeLessThanOrEqual(view.w - DREAM_EDGE_PX);
    });

    it('phone: down from the cloud leaning right, clear of the bottom limit; none without room', () => {
      const size = DREAM_SIZE.phone;
      const v = { w: 390, limit: 700 };
      const bx = (v.w - size.w) / 2;
      const a = trailAnchor(bx, 180, size, true, v)!;
      expect(a.y).toBeGreaterThan(180 + size.h);
      expect(a.y).toBeLessThanOrEqual(v.limit - DREAM_TRAIL.room);
      expect(a.x - DREAM_TRAIL.toCard).toBeGreaterThan(bx + size.w - DREAM_TRAIL.fromRight);
      expect(a.x - DREAM_TRAIL.toCard).toBeLessThanOrEqual(v.w - DREAM_EDGE_PX - DREAM_TRAIL.room);
      for (const [x, y, q] of trailSquares(bx, 180, size, a).at) {
        expect(x + q / 2).toBeLessThan(v.w - DREAM_EDGE_PX);
        expect(y + q / 2).toBeLessThan(v.limit);
      }
      expect(trailAnchor(bx, 180, size, true, { w: 390, limit: 180 + size.h })).toBeNull();
    });
  });
});

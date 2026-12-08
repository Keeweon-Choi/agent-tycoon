import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { OfficeState } from '../../office/engine/officeState.js';
import { setCharacterTemplates } from '../../office/sprites/spriteData.js';
import { type OfficeLayout, TileType } from '../../office/types.js';

// no pictures (Node has no decoder): every piece is missing, the hit list is still made
vi.mock('./art.js', async (load) => ({
  ...(await load<typeof import('./art.js')>()),
  isoImages: () => new Map(),
}));
const { isoCharacterBox, isoPick, isoStats, renderIso } = await import('./render.js');

/** A 2D context (and canvas) that draws nothing. */
const fake = (): CanvasRenderingContext2D => {
  const ctx: Record<string | symbol, unknown> = {};
  return new Proxy(ctx, {
    get: (o, k) => (k in o ? o[k] : k === 'canvas' ? canvas() : () => fake()),
    set: (o, k, v) => ((o[k] = v), true),
  }) as unknown as CanvasRenderingContext2D;
};
const canvas = () => ({ width: 0, height: 0, getContext: () => fake() });

const layout = (): OfficeLayout => ({
  version: 1,
  cols: 6,
  rows: 6,
  tiles: new Array(36).fill(TileType.FLOOR_1),
  furniture: [],
});

describe('T-255: the iso second view (the dream bubble)', () => {
  beforeAll(() => {
    vi.stubGlobal('document', { createElement: canvas });
    // one solid 16x32 person (any non-empty pixel), so its pixels can be picked
    const solid = Array.from({ length: 32 }, () => new Array<string>(16).fill('solid'));
    const row = () => new Array(7).fill(solid);
    setCharacterTemplates([{ down: row(), up: row(), right: row() }]);
  });
  afterAll(() => vi.unstubAllGlobals());

  it("records nothing: the office's picking answers as after its own last frame", () => {
    const os = new OfficeState(layout());
    os.addAgent(1, 0, 0, undefined, true);
    const sel = { selected: null, hovered: null, follow: null };
    expect(renderIso(fake(), 800, 600, os, 4, { x: 0, y: 0 }, { x: 0, y: 0 }, 'f1', sel)).toBe(
      true,
    );
    const box = isoCharacterBox(1);
    expect(box).not.toBeNull();
    // a point of the character's own pixels
    let at = { x: 0, y: 0 };
    for (let y = box!.y; y < box!.y + box!.h; y++)
      for (let x = box!.x; x < box!.x + box!.w; x++)
        if (isoPick(x, y)?.kind === 'character') at = { x, y };
    const picked = isoPick(at.x, at.y);
    expect(picked).toEqual({ kind: 'character', id: 1 });
    const frames = isoStats.frames;
    // the bubble: another size, zoom and pan, the same character
    renderIso(fake(), 384, 360, os, 3, { x: -500, y: 300 }, { x: 0, y: 0 }, 'f1', sel, null, true);
    expect(isoCharacterBox(1)).toEqual(box);
    expect(isoPick(at.x, at.y)).toEqual(picked);
    expect(isoStats.frames).toBe(frames);
  });
});

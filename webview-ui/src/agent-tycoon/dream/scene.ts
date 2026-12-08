/**
 * T-255: the dream bubble's scene, a small live view of the office centred on one character: the
 * same OfficeState drawn by the office's own renderFrame with a camera of its own (re-centred every
 * frame, no follow lag, no map-edge clamp), on that character's floor only, then the moments' front
 * layer (director.drawFront), so a rebirth's dim and flash stay inside this canvas.
 *
 * Safe beside the office canvas: each canvas draws its whole frame (renderFrame, then drawFront,
 * which clears the director's spots) in its own animation-frame callback, so the spots never mix;
 * no selection is passed (no outline, no seat marks), and nothing here writes what the office's
 * picking reads. With the iso view on it is the building as that view draws it, the character's
 * floor in focus, through renderIso's second view (records nothing, caches of its own).
 */
import { DREAM_LOOK_UP_PX } from '../../constants.js';
import type { OfficeState } from '../../office/engine/officeState.js';
import { renderFrame } from '../../office/engine/renderer.js';
import { pictureFrame } from '../../office/sprites/pictureBudget.js';
import type { Character } from '../../office/types.js';
import { TILE_SIZE, TileType } from '../../office/types.js';
import { director } from '../director/actions.js';
import { currentRect, floorClip, floorIndexAt, floorRects, floorView } from '../floors.js';
import { isoOn } from '../iso/isoView.js';
import { floorOf, isoFeet, isoScene, renderIso } from '../iso/render.js';

/** Draws `ch` and its surroundings into `ctx` (device px) at `zoom`, its look-up point at
 *  (`x`, `y`) device px. `budget`: start a picture frame (the office canvas does not draw now). */
export function drawDreamScene(
  ctx: CanvasRenderingContext2D,
  os: OfficeState,
  ch: Character,
  zoom: number,
  x: number,
  y: number,
  budget: boolean,
): void {
  const { width: w, height: h } = ctx.canvas;
  if (budget) pictureFrame();
  if (isoOn()) {
    const { stack } = isoScene(os);
    const floor = floorOf(stack, ch);
    const feet = isoFeet(stack, ch);
    ctx.imageSmoothingEnabled = false;
    if (!floor || !feet) {
      ctx.clearRect(0, 0, w, h);
      return;
    }
    // the pan that puts iso point (feet.x, feet.y - look up) on (x, y), about iso (0, 0)
    const pan = {
      x: Math.round(x - Math.floor(w / 2) - feet.x * zoom),
      y: Math.round(y - Math.floor(h / 2) - (feet.y - DREAM_LOOK_UP_PX) * zoom),
    };
    const none = { selected: null, hovered: null, follow: null };
    renderIso(ctx, w, h, os, zoom, pan, { x: 0, y: 0 }, floor.id, none, null, true);
    director.drawFront(ctx);
    return;
  }
  const layout = os.getLayout();
  // the pan that puts the world point (ch.x, ch.y - look up) on (x, y): renderFrame's mapOffset
  const mapW = layout.cols * TILE_SIZE * zoom;
  const mapH = layout.rows * TILE_SIZE * zoom;
  const pan = {
    x: Math.round(x - ch.x * zoom - Math.floor((w - mapW) / 2)),
    y: Math.round(y - (ch.y - DREAM_LOOK_UP_PX) * zoom - Math.floor((h - mapH) / 2)),
  };
  const rects = floorRects(layout);
  const floor = (rects && rects[floorIndexAt(rects, ch.tileRow)]) ?? currentRect(layout);
  const shown = floorView(os.tileMap, layout.areaTiles, floor, TileType.VOID);
  const clip = floorClip(floor, layout, { w, h }, zoom, pan);
  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, w, h);
  if (clip) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(clip.x, clip.y, clip.w, clip.h);
    ctx.clip();
  }
  renderFrame(
    ctx,
    w,
    h,
    shown.tileMap,
    os.furniture,
    os.getCharacters(),
    zoom,
    pan.x,
    pan.y,
    undefined,
    undefined,
    layout.tileColors,
    layout.cols,
    layout.rows,
    layout.carpetTiles,
    layout.areas,
    shown.areaTiles,
    false,
    null,
    os.pets,
  );
  if (clip) ctx.restore();
  director.drawFront(ctx);
}

/**
 * T-366 (owner 12-18 17:20, iPhone; the PC "sometimes"): a canvas painted once and kept (a
 * background piece, the fog, a floor cache, a portrait) can lose its pixels behind our back: a
 * Chromium/Edge GPU reset clears every accelerated canvas and fires `contextrestored` on it, and
 * WebKit has no such event. Kept, the blank copy showed as a flat fog-coloured rectangle round the
 * building and an empty party portrait. Each such cache keys itself on `canvasGeneration()`, which
 * moves when a canvas on the page reports a restore or the page is shown again, and so paints again.
 */
let generation = 0;
const listeners = new Set<() => void>();

/** Moves whenever kept canvases may have lost their pixels. */
export const canvasGeneration = (): number => generation;

/** For useSyncExternalStore: `fn` runs after each move. */
export function onCanvasGeneration(fn: () => void): () => void {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

function bump(): void {
  generation++;
  for (const fn of listeners) fn();
}

if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
  // contextrestored does not bubble: the capture phase sees it on every canvas in the page
  document.addEventListener('contextrestored', bump, true);
  // ponytail: WebKit (every iPhone browser) tells nothing; a page shown again repaints its kept
  // canvases (a few background pieces). A canvas emptied while the page stays shown stays empty there,
  // and a decoded character sheet (smoothSprite's masters) is not decoded again: only a reload does.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') bump();
  });
}

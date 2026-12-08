import type { Locator } from '@playwright/test';
import { expect } from '@playwright/test';

/**
 * T-142: what a caller lays over a terminal pane (the step-up overlay's buttons) sat under the
 * WebGL addon's transparent link-layer canvas (z-index 2 inside `.xterm-screen`), so a tap went to
 * the terminal. The suite pins the DOM renderer, which has no such layer: this gives the pane one.
 * Under WebGL it is the addon's own; otherwise a stand-in canvas shaped like it. Returns which.
 */
export async function layerInPane(pane: Locator): Promise<'webgl' | 'layer'> {
  const host = pane.locator('[data-renderer]');
  await expect(host).toHaveAttribute('data-renderer', /.+/, { timeout: 15_000 });
  if ((await host.getAttribute('data-renderer')) === 'webgl') {
    await expect(pane.locator('.xterm-screen canvas.xterm-link-layer')).toHaveCount(1);
    return 'webgl';
  }
  await pane.locator('.xterm-screen').evaluate((screen) => {
    const layer = document.createElement('canvas');
    layer.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;z-index:2';
    screen.appendChild(layer);
  });
  return 'layer';
}

/** The element at the centre of `button` is the button (or inside it): a press there reaches it. */
export async function expectOnTop(button: Locator): Promise<void> {
  const box = await button.boundingBox();
  expect(box).not.toBeNull();
  const top = await button.evaluate(
    (el, [x, y]) => {
      const hit = document.elementFromPoint(x, y);
      return el.contains(hit)
        ? 'button'
        : `${hit?.tagName.toLowerCase() ?? 'null'}.${String(hit?.className)}`;
    },
    [box!.x + box!.width / 2, box!.y + box!.height / 2],
  );
  expect(top, 'the element at the button centre').toBe('button');
}

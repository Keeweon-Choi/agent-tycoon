/**
 * T-142: on a phone, the agent terminal's "Face ID로 확인" (the remote attach step-up, T-127) did
 * nothing. iOS opens the passkey sheet only from the tap itself, and the tap first awaited the
 * options fetch. Here the page is a remote session's: the attach socket closes 4001 'proof' and the
 * device key cannot prove (/api/auth/me keyStepUp false), so the overlay asks for Face ID. The tap
 * must reach navigator.credentials.get inside the tap's own task (a stub records it), and a refused
 * sheet must show on the overlay, in both screen styles.
 *
 * Second round (12-08): the tap still focused the terminal behind the overlay and raised the iOS
 * keyboard. The WebGL renderer's transparent link-layer canvas (z-index 2) painted above the overlay;
 * the suite pins the DOM renderer, so this page un-pins it and the press runs over that layer (or a
 * stand-in where WebGL2 is missing, see helpers/terminal.ts).
 */

import type { Page } from '@playwright/test';

import { expect, PHONE, test } from '../../fixtures/standalone';
import { openConversation } from '../../helpers/messenger';
import { ringOf } from '../../helpers/office';
import { expectOnTop, layerInPane } from '../../helpers/terminal';

// Shots go to this test's own output folder (test-results, git-ignored): the deploy gate runs this
// spec in the main checkout, and writing agent-tycoon/artifacts there left tracked files changed.
const shot = (name: string) => test.info().outputPath(name);

test.use({ ...PHONE, standaloneOptions: { agents: [{ name: 'alpha' }] } });

/** Every passkey sheet the page opened, and whether it opened inside the tap's own task. */
const sheets = (page: Page) =>
  page.evaluate(() => (window as unknown as { sheets: boolean[] }).sheets);

test('the terminal Face ID tap opens the passkey sheet at once and shows its refusal @area:terminal', async ({
  page,
  standalone,
}) => {
  expect(standalone.port).not.toBe(18240);

  // A remote session: the server refuses the attach for a missing step-up, the key cannot give one.
  await page.routeWebSocket(/\/agty\/attach\//, (ws) => ws.close({ code: 4001, reason: 'proof' }));
  await page.route('**/api/auth/me', async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...(await res.json()), keyStepUp: false } });
  });
  let primed = 0;
  await page.route('**/api/auth/passkeys/verify/options', (route) => {
    primed++;
    return route.fulfill({
      json: {
        ceremony: `c${String(primed)}`,
        options: { challenge: 'AAAA', rpId: 'localhost', allowCredentials: [], timeout: 60_000 },
      },
    });
  });
  // The product's renderer: any value but 'dom' before the reload, so the suite's pin leaves it.
  await page.evaluate(() => localStorage.setItem('agty.terminal-renderer', 'webgl'));
  // Routed sockets are the ones a page made after routing: load it again (the login cookie stays).
  await page.reload();
  const ring = await ringOf(page, 'alpha');
  await expect(ring).toHaveAttribute('data-ring', 'idle', { timeout: 30_000 });
  // The sheet: records whether it was asked for before the tap's task ended, then the person cancels.
  await page.evaluate(() => {
    const w = window as unknown as { sheets: boolean[]; inTap: boolean };
    w.sheets = [];
    w.inTap = false;
    document.addEventListener(
      'click',
      () => {
        w.inTap = true;
        setTimeout(() => (w.inTap = false), 0);
      },
      true,
    );
    Object.defineProperty(navigator.credentials, 'get', {
      value: () => {
        w.sheets.push(w.inTap);
        return Promise.reject(new DOMException('The user cancelled.', 'NotAllowedError'));
      },
    });
  });

  const conv = await openConversation(page, 'alpha');
  await conv.getByRole('button', { name: '터미널로 보기' }).tap();

  const overlay = page.getByTestId('terminal-overlay');
  await expect(overlay).toContainText('이 기기를 확인해야 다시 연결할 수 있어요', {
    timeout: 15_000,
  });
  await expect.poll(() => primed).toBeGreaterThan(0); // options ready before the tap
  const layer = await layerInPane(page.getByTestId('terminal-pane').filter({ has: overlay }));
  await page.screenshot({ path: shot(`phone-${layer}-overlay-modern.png`) });

  const face = overlay.getByRole('button', { name: 'Face ID로 확인' });
  const reprimed = page.waitForResponse('**/api/auth/passkeys/verify/options');
  await expectOnTop(face);
  await face.tap();
  await expect.poll(() => sheets(page)).toEqual([true]);
  // The tap stayed on the button: the terminal did not take the focus (that is the iOS keyboard).
  expect(
    await page.evaluate(() => document.activeElement?.classList.contains('xterm-helper-textarea')),
  ).toBe(false);
  await expect(overlay).toContainText('패스키를 취소했어요');
  await page.screenshot({ path: shot(`phone-${layer}-refused-modern.png`) });

  // 픽셀 감성: the same tap, on the options fetched again after the refusal.
  await reprimed;
  await page.evaluate(() => document.documentElement.setAttribute('data-ui-theme', 'pixel'));
  await expect(face).toBeEnabled();
  await expectOnTop(face);
  await face.tap();
  await expect.poll(() => sheets(page)).toEqual([true, true]);
  await expect(overlay).toContainText('패스키를 취소했어요');
  await page.screenshot({ path: shot(`phone-${layer}-refused-pixel.png`) });
  // The daemon stops before the page closes: the page asks /api/auth/me again and the route above would
  // fail the finished test (ECONNREFUSED).
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

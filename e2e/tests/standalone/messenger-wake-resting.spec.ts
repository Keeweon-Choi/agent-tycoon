/**
 * T-210: a Lead whose conversation Claude retired for idleness (seeded as the engine leaves it: wanted
 * running, marked idleRetired, its transcript on disk) shows 꺼짐 and 깨우기 beside it in the conversation
 * head. Opening the conversation wakes nothing; one tap shows 깨우는 중…, then the button is gone and the
 * head says 쉼 (up and idle), with the composer still empty and no new line in the conversation. That
 * nothing is typed into the session is proved by the server test (chatWake.test.ts); this spec asserts
 * only what the page shows. On a phone the button is a 44 px target. T-216: a wake that fails says why
 * in a toast drawn over the messenger window (here its folder, removed before the tap), in both screen
 * styles and on a phone, and the button comes back.
 */
import fs from 'node:fs';
import path from 'node:path';

import type { Page } from '@playwright/test';

import { expect, PHONE, test } from '../../fixtures/standalone';
import { openConversation } from '../../helpers/messenger';
import type { LaunchStandaloneOptions } from '../../helpers/standalone';
import { buildAssistantTextRecord } from '../../helpers/team';

const SESSION = '5e5510aa-7a1e-4c0d-9d2b-3f1d2c4b5a69';
const EARLIER: [string, string] = ['로그 정리 끝났어?', '네, 어제 것까지 다 정리했어요.'];
/** alpha as the engine leaves a conversation Claude retired: wanted running, marked, its transcript
 *  (one earlier exchange, two hours old) where Claude Code keeps it. */
const RESTING: LaunchStandaloneOptions = {
  agents: [{ name: 'alpha', sessionId: SESSION, idleRetired: true }],
  seed: (home) => {
    const folder = path.join(home, 'work', 'alpha');
    const file = path.join(home, '.claude', 'projects', folder.replace(/[^a-zA-Z0-9-]/g, '-'), `${SESSION}.jsonl`);
    const timestamp = new Date(Date.now() - 2 * 60 * 60_000).toISOString();
    const question = { type: 'user', message: { role: 'user', content: [{ type: 'text', text: EARLIER[0] }] } };
    // Distinct uuids: a line's id is its time and the first 8 characters of its uuid.
    const lines = [question, buildAssistantTextRecord(EARLIER[1])].map((r, i) =>
      JSON.stringify({ ...r, sessionId: SESSION, timestamp, uuid: `${i}-earlier-${SESSION}` }),
    );
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${lines.join('\n')}\n`);
  },
};
const HINT = '깨우기: 쉬고 있는 대화를 미리 켜 둬요. 메시지는 보내지 않아요';
const shot = (name: string) => test.info().outputPath(name);

test.describe('desktop', () => {
  test.use({ viewport: { width: 1280, height: 800 }, standaloneOptions: RESTING });

  test('a resting conversation wakes with one tap and is sent nothing @area:messenger', async ({ page, standalone }) => {
    expect(standalone.port).not.toBe(18240); // the fixture starts the daemon only when asked for
    const conv = await openConversation(page, 'alpha');
    const head = conv.locator('.msg-head-state');
    const state = conv.getByTestId('lead-state');
    const wake = conv.getByTestId('messenger-wake');
    /** Every line of the conversation: its bubbles (and a pending one) and its notices. */
    const lines = conv.locator('[data-side], [data-from="system"]');
    // Open, its history read: it still rests (꺼짐) and offers the button; only the earlier exchange shows.
    await expect(conv.getByText(EARLIER[1]).first()).toBeVisible({ timeout: 15_000 });
    await expect(state).toHaveAttribute('data-state', 'off');
    await expect(head).toContainText('꺼짐');
    await expect(wake).toHaveText('깨우기');
    await expect(wake).toHaveAccessibleName(HINT);
    await expect(wake).toHaveAttribute('title', HINT);
    await expect(lines).toHaveCount(2);
    await page.screenshot({ path: shot('wake-desktop.png') });

    await wake.click();
    await expect(wake).toHaveText('깨우는 중…');
    await expect(wake).toBeDisabled();
    await page.screenshot({ path: shot('waking-desktop.png') });

    // Up: the button is gone and the head says 쉼 (on, idle).
    await expect(wake).toHaveCount(0, { timeout: 30_000 });
    await expect(state).toHaveAttribute('data-state', 'resting');
    await expect(head).toContainText('쉼');
    // Nothing was sent: the composer is empty and the conversation has no new line.
    await expect(conv.getByRole('textbox', { name: '보낼 글' })).toHaveValue('');
    await expect(lines).toHaveCount(2);
  });

  test('a wake that fails says why in a toast over the messenger, in both styles @area:messenger', async ({ page, standalone }) => {
    expect(standalone.port).not.toBe(18240);
    // The project's folder goes away (inside this test's own temp HOME) while it rests.
    fs.rmSync(path.join(standalone.tmpHome, 'work', 'alpha'), { recursive: true, force: true });
    await failedWake(page, 'wake-failed-desktop.png');
    // The same in 픽셀 감성 (kept per browser, read when the page loads).
    await page.evaluate(() => localStorage.setItem('agty.ui-theme', 'pixel'));
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-ui-theme', 'pixel');
    await failedWake(page, 'wake-failed-desktop-pixel.png');
  });
});

/** Tap 깨우기 on alpha, whose folder is gone: the toast says why, on top (the element at its centre is
 *  the toast's own: `toBeVisible` passes for a covered one), and the button is offered again. */
async function failedWake(page: Page, picture: string): Promise<void> {
  const conv = await openConversation(page, 'alpha');
  const wake = conv.getByTestId('messenger-wake');
  await expect(wake).toHaveText('깨우기', { timeout: 15_000 });
  // On the phone (its Dock is there) a press is a tap, as the messenger helpers do.
  await ((await page.locator('[data-dock="messenger"]').count()) > 0 ? wake.tap() : wake.click());
  const words = page.getByText('폴더가 없어요');
  await expect(words).toBeVisible({ timeout: 15_000 });
  const box = (await words.boundingBox())!;
  const onTop = await words.evaluate(
    (el, [x, y]) => {
      const hit = document.elementFromPoint(x, y);
      return !!hit && (el.closest('.floating-toast-frame')?.contains(hit) ?? false);
    },
    [box.x + box.width / 2, box.y + box.height / 2],
  );
  expect(onTop).toBe(true);
  await page.screenshot({ path: shot(picture) });
  await expect(page.getByText('데몬 기록에 이유가 있어요')).toHaveCount(0); // not the fallback
  await expect(wake).toHaveText('깨우기');
  await expect(wake).toBeEnabled();
  await expect(conv.getByTestId('lead-state')).toHaveAttribute('data-state', 'off');
}

test.describe('phone', () => {
  test.use({ ...PHONE, standaloneOptions: RESTING });

  test('on a phone the wake button sits beside the state as a 44 px target @area:messenger', async ({ page, standalone }) => {
    expect(standalone.port).not.toBe(18240);
    const conv = await openConversation(page, 'alpha');
    const wake = conv.getByTestId('messenger-wake');
    await expect(wake).toHaveText('깨우기', { timeout: 15_000 });
    const box = await wake.boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: shot('wake-phone.png') });
  });

  test('on a phone a failed wake says why in a toast on top @area:messenger', async ({ page, standalone }) => {
    expect(standalone.port).not.toBe(18240);
    fs.rmSync(path.join(standalone.tmpHome, 'work', 'alpha'), { recursive: true, force: true });
    await failedWake(page, 'wake-failed-phone.png');
  });
});

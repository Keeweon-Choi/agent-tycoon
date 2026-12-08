/**
 * T-245: an agent's terminal tab follows its agent. The owner's 터미널 kept a tab on a session the
 * engine had replaced: the daemon refused it and 다시 연결 tried the same dead id again, refused
 * within a few milliseconds, so the overlay came back the same and the press looked ignored. Here the
 * engine replaces alpha's session (재시작, 끄기 then 켜기) and a saved workspace names an old one: the
 * tab moves to the session the office shows and connects by itself; a refused tab's 다시 연결 says
 * 연결하는 중… at once and reaches the daemon; with alpha off the pane says so and offers no button.
 * Shots go to this test's own output folder (test-results), as in terminal-stepup-tap.spec.ts.
 */
import type { Locator, Page } from '@playwright/test';

import { engineButton } from '../../../agent-tycoon/test/engineRow';
import { openOfficeWindow } from '../../../server/src/agent-tycoon/testHome';
import { expect, test } from '../../fixtures/standalone';
import { openConversation } from '../../helpers/messenger';
import { ringOf } from '../../helpers/office';
import { expectOnTop, layerInPane } from '../../helpers/terminal';

test.use({ standaloneOptions: { agents: [{ name: 'alpha' }] } });

const shot = (name: string) => test.info().outputPath(name);
const WORKSPACE_KEY = 'agty.terminal-workspace.v1';

/** An engine action on alpha's member card, through its confirmation. */
async function act(page: Page, label: string): Promise<void> {
  await openOfficeWindow(page);
  await (await engineButton(page, 'alpha', label)).click();
  await page.getByRole('alertdialog').getByRole('button', { name: label, exact: true }).click();
}

/** alpha's terminal, opened from its conversation; returns the window and its pane. */
async function openTerminal(page: Page): Promise<{ terminal: Locator; pane: Locator }> {
  await expect(await ringOf(page, 'alpha')).toHaveAttribute('data-ring', 'idle', {
    timeout: 30_000,
  });
  const conv = await openConversation(page, 'alpha');
  await conv.getByRole('button', { name: '터미널로 보기' }).click();
  const terminal = page.locator('[data-hud-window="terminal"]');
  await expect(terminal.locator('.xterm-rows')).toContainText('fake Claude Code (pty) · alpha', {
    timeout: 15_000,
  });
  await page.getByRole('button', { name: '메신저 닫기', exact: true }).click(); // it lies over the card
  return { terminal, pane: terminal.getByTestId('terminal-pane') };
}

/** Attach sockets the page opened, by session id. */
function attaches(page: Page): string[] {
  const ids: string[] = [];
  page.on('websocket', (ws) => {
    const m = /\/agty\/attach\/([^/?]+)/.exec(ws.url());
    if (m) ids.push(m[1]);
  });
  return ids;
}

test('an agent tab follows its agent to a new session and a press of 다시 연결 is a visible new try @area:terminal', async ({
  page,
  standalone,
}) => {
  expect(standalone.port).not.toBe(18240);
  const opened = attaches(page);
  const { terminal, pane } = await openTerminal(page);
  const first = await pane.getAttribute('data-tab');
  expect(first).toMatch(/^agent:/);

  // 재시작: a new session. The tab moves to it and connects, no press needed.
  await act(page, '재시작');
  await expect(pane).not.toHaveAttribute('data-tab', first!, { timeout: 30_000 });
  const second = (await pane.getAttribute('data-tab'))!;
  const id = second.slice('agent:'.length);
  await expect.poll(() => opened.includes(id), { timeout: 15_000 }).toBe(true);
  await expect(terminal.getByTestId('terminal-overlay')).toHaveCount(0);
  await expect(terminal.getByRole('tab', { name: /alpha/ })).toHaveCount(1);

  // The owner's page: a saved workspace still naming the replaced session. It loads on alpha's
  // session now, connected, with one tab.
  await page.evaluate(
    ([key, from, to]) => {
      localStorage.setItem(key, (localStorage.getItem(key) ?? '').replaceAll(to, from));
    },
    [WORKSPACE_KEY, first!.slice('agent:'.length), id],
  );
  await page.reload();
  await expect(pane).toHaveAttribute('data-tab', second, { timeout: 30_000 });
  await expect(terminal.locator('.xterm-rows')).toContainText('fake Claude Code (pty) · alpha', {
    timeout: 15_000,
  });
  await expect(terminal.getByTestId('terminal-overlay')).toHaveCount(0);
  await expect(terminal.getByRole('tab', { name: /alpha/ })).toHaveCount(1);
  await page.screenshot({ path: shot('followed-after-reload.png') });

  // A refusal on the live session (the daemon says no once): 다시 연결, pressed with the mouse,
  // shows 연결하는 중… at once and opens a new socket that the daemon takes.
  let refusals = 0;
  let passed = 0;
  await page.routeWebSocket(/\/agty\/attach\//, (ws) => {
    if (refusals === 0) {
      refusals++;
      ws.close({ code: 4004, reason: 'refused' });
    } else {
      passed++;
      ws.connectToServer();
    }
  });
  await page.reload(); // routed sockets are the ones a page made after routing
  const overlay = terminal.getByTestId('terminal-overlay');
  const again = overlay.getByRole('button', { name: '다시 연결', exact: true });
  await expect(again).toBeVisible({ timeout: 30_000 });
  await page.screenshot({ path: shot('refused-modern.png') });
  // T-142: the press lands over a layer inside the pane (this spec keeps the DOM pin for .xterm-rows).
  await layerInPane(pane);
  await expectOnTop(again);
  const joinsBefore = (standalone.getHostLogs().match(new RegExp(`join ${id} `, 'g')) ?? []).length;
  const box = (await again.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(overlay).toContainText('연결하는 중…', { timeout: 1_000 });
  await expect(overlay).toHaveCount(0, { timeout: 15_000 });
  expect(passed).toBe(1);
  await expect
    .poll(() => (standalone.getHostLogs().match(new RegExp(`join ${id} `, 'g')) ?? []).length)
    .toBeGreaterThan(joinsBefore);
  await page.screenshot({ path: shot('reconnected.png') });
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

test('with its agent off the pane says so without a button, and 켜기 brings the tab back by itself @area:terminal', async ({
  page,
  standalone,
}) => {
  expect(standalone.port).not.toBe(18240);
  const { terminal, pane } = await openTerminal(page);
  const first = (await pane.getAttribute('data-tab'))!;

  await act(page, '끄기');
  const overlay = terminal.getByTestId('terminal-overlay');
  await expect(overlay).toContainText('alpha가 꺼져 있어요', { timeout: 30_000 });
  await expect(overlay.getByRole('button')).toHaveCount(0);
  await page.screenshot({ path: shot('agent-off-modern.png') });
  await page.evaluate(() => document.documentElement.setAttribute('data-ui-theme', 'pixel'));
  await page.screenshot({ path: shot('agent-off-pixel.png') });
  await page.evaluate(() => document.documentElement.setAttribute('data-ui-theme', 'modern'));

  await act(page, '켜기');
  await expect(pane).not.toHaveAttribute('data-tab', first, { timeout: 30_000 });
  await expect(overlay).toHaveCount(0, { timeout: 15_000 });
  await expect(terminal.getByRole('tab', { name: /alpha/ })).toHaveCount(1);
  await page.screenshot({ path: shot('agent-on-again.png') });
});

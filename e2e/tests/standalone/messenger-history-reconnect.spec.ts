/**
 * T-259: scrolling up a long conversation goes on to its start after the page reconnects, without a press.
 * long's stopped session has 600 messages with 60 kB beside each (36 MB). The owner scrolls up past 16 MB
 * from the end, the daemon restarts (the page reconnects on a new socket, which has no history cursor),
 * and he scrolls up again: the older messages arrive by themselves, each once, down to 대화의 처음, and
 * 다시 불러오기 · 이 부분은 너무 커서 불러오지 못했어요 never shows.
 */
import fs from 'node:fs';
import path from 'node:path';

import type { Locator } from '@playwright/test';

import { expect, test } from '../../fixtures/standalone';
import { openConversation } from '../../helpers/messenger';
import { buildAssistantTextRecord } from '../../helpers/team';

const SESSION = '5c011ff0-4c0d-4d2b-9d2b-3f1d2c4b5a69';
const COUNT = 600;
const FILLER = 60 * 1024;
const BADGE = /Reconnecting|Disconnected/;
const RECONNECT_MS = 15_000;
const BADGE_POLL_MS = 10;
const LOAD_MS = 60_000;
const text = (n: number) => `old message ${String(n).padStart(4, '0')}`;

const claudeFolder = (home: string, folder: string) =>
  path.join(home, '.claude', 'projects', folder.replace(/[^a-zA-Z0-9-]/g, '-'));

/** long's session before the daemon starts: setup, as the neighbour T-229 spec seeds one. */
function seedLong(home: string): void {
  const file = path.join(claudeFolder(home, path.join(home, 'work', 'long')), `${SESSION}.jsonl`);
  const start = Date.now() - 3 * 60 * 60_000;
  const filler = `${JSON.stringify({ type: 'progress', data: 'x'.repeat(FILLER) })}\n`;
  const rows = Array.from({ length: COUNT }, (_, n) => {
    const record =
      n % 2 ? buildAssistantTextRecord(text(n)) : { type: 'user', message: { role: 'user', content: text(n) } };
    const at = new Date(start + n * 1000).toISOString();
    return `${JSON.stringify({ ...record, sessionId: SESSION, timestamp: at, uuid: `${String(n).padStart(8, '0')}-long` })}\n${filler}`;
  });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, rows.join(''));
}

/** Scrolls the conversation to its top until `n` has arrived (the top sentinel fetches each older page). */
async function scrollUpTo(conv: Locator, n: number): Promise<void> {
  const list = conv.getByTestId('chat-scroll');
  const target = conv.getByText(text(n), { exact: true });
  await expect
    .poll(
      async () => {
        await list.evaluate((el) => {
          el.scrollTop = 0;
        });
        return target.count();
      },
      { timeout: LOAD_MS, intervals: [300] },
    )
    .toBeGreaterThan(0);
}

test.use({
  viewport: { width: 1280, height: 800 },
  standaloneOptions: {
    agents: [{ name: 'long', running: false, sessionId: SESSION }],
    seed: seedLong,
  },
});

test('after a reconnect deep in a long conversation, scrolling up still reaches its start @area:messenger', async ({
  page,
  standalone,
}) => {
  expect(standalone.port).not.toBe(18240); // a daemon of our own, never the real one
  const conv = await openConversation(page, 'long');
  await expect(conv.getByText(text(COUNT - 1), { exact: true })).toBeVisible({ timeout: 30_000 });
  // 320 messages held: the oldest lies 19 MB from the end, past one page's 16 MB.
  await scrollUpTo(conv, COUNT - 320);
  // Back at the bottom, no page on its way (one more may land: 200 older are still left), as a request the
  // restart cut off would be a real failure with its retry row.
  await conv.getByTestId('chat-scroll').evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(conv.getByText('불러오는 중…')).toHaveCount(0, { timeout: LOAD_MS });

  await standalone.stopHost();
  await expect(page.getByText(BADGE)).toBeVisible({ timeout: RECONNECT_MS });
  await standalone.startHost();
  // T-270: up again the moment the page is back, as the owner does: before the reconnect's full transcript lands, so
  // a page asked against what was held (200 older) crosses it. A locator wait notices the reconnect only on its
  // backoff (up to 1 s), after that transcript, and missed this.
  await expect
    .poll(() => page.getByText(BADGE).count(), { timeout: RECONNECT_MS, intervals: [BADGE_POLL_MS] })
    .toBe(0);

  await scrollUpTo(conv, 0);
  await expect(conv.getByText('대화의 처음')).toBeVisible({ timeout: LOAD_MS });
  await expect(conv.getByText(/다시 불러오기/)).toHaveCount(0);
  // Every message once: nothing the page already held came again.
  await expect(conv.locator('[data-chat-id]')).toHaveCount(COUNT);
  await page.screenshot({ path: path.join(__dirname, '../../../agent-tycoon/artifacts/t259/start-after-reconnect.png') });
});

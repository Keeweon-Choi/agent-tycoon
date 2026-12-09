/**
 * T-267: a window opened from inside a maximized one (WINDOW-LAYERS: what was pressed last is in front) is seen.
 * The 현황판 maximized, 타임라인 > the boss's message card: 대화 보기 and the time buttons open the 메신저 in front
 * of the board, at that message; closing the 메신저 leaves the board maximized. Pictures for
 * agent-tycoon/artifacts/t267/: on the owner's screen (125 %) and at scale 1, over the maximized board.
 */
import type { Locator, Page } from '@playwright/test';
import * as path from 'path';

import { openOfficeWindow } from '../../../server/src/agent-tycoon/testHome';
import { expect, test } from '../../fixtures/standalone';
import { openConversation, sendMessage } from '../../helpers/messenger';
import { claudeScenario } from '../../helpers/mock-claude';
import { ringOf } from '../../helpers/office';
import { buildAssistantToolUseRecord, buildTurnDurationRecord, buildUserToolResultRecord } from '../../helpers/team';

const ARTIFACTS = path.join(__dirname, '../../../agent-tycoon/artifacts/t267');
const ASK = '로그 정리 확인 부탁해요';
const OWNER_MARK = '[data-testid="timeline-row"][data-row="owner"] [data-testid="timeline-bar"][data-state="mark"]';

test.use({
  viewport: { width: 1536, height: 864 },
  deviceScaleFactor: 1.25,
  standaloneOptions: {
    agents: [{ name: 'alpha' }],
    scenarios: [
      claudeScenario('the boss asks once')
        .forAgent('alpha')
        .onPrompt('정리')
        .at(300)
        .appendJsonl(buildAssistantToolUseRecord('tu-0', 'Bash', { command: 'ls' }))
        .at(1_200)
        .appendJsonl(buildUserToolResultRecord('tu-0', 'ok'))
        .at(2_000)
        .appendJsonl(buildTurnDurationRecord())
        .build(),
    ],
  },
});

/** Seen, not only laid out: the element at the centre of `el` is `el` or inside it. */
async function seen(el: Locator): Promise<boolean> {
  return el.evaluate((node) => {
    const r = node.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + Math.min(r.height / 2, 10));
    return !!hit && node.contains(hit);
  });
}

/** The 현황판 on 타임라인, maximized, with the boss's message card open. */
async function maximizedCard(page: Page): Promise<{ board: Locator; card: Locator }> {
  await openOfficeWindow(page);
  const board = page.locator('[data-hud-window="office"]');
  await board.getByRole('button', { name: '타임라인', exact: true }).click();
  const tl = board.getByTestId('timeline');
  await tl.getByRole('combobox', { name: '실행을 볼 프로젝트' }).selectOption('alpha');
  await tl.locator(OWNER_MARK).click();
  const card = tl.getByTestId('timeline-card');
  await expect(card).toBeVisible();
  const max = board.getByRole('button', { name: '최대화' });
  if (await max.isVisible()) await max.click();
  await expect(board.getByRole('button', { name: '원래 크기' })).toHaveAttribute('aria-pressed', 'true');
  return { board, card };
}

/** The messenger is in front and at the marked message; closing it leaves the board maximized. */
async function messengerInFront(page: Page, board: Locator, tag: string): Promise<void> {
  const conv = page.getByRole('region', { name: '메신저', exact: true }).getByRole('region', { name: 'alpha 대화' });
  const marked = conv.locator('[data-chat-id][data-focused="true"]');
  await expect(marked).toContainText(ASK, { timeout: 15_000 });
  const messenger = page.locator('[data-hud-window="messenger"]');
  await expect(messenger).toBeVisible();
  await expect(marked).toBeInViewport();
  await page.mouse.move(1, 1);
  await page.screenshot({ path: path.join(ARTIFACTS, `${tag}.png`) }); // the base build: the messenger behind the board
  expect(await seen(marked), 'nothing covers the marked message').toBe(true);
  expect(await seen(messenger), 'the messenger is over the board').toBe(true);
  // Usable: the composer takes a click.
  await conv.getByRole('textbox').click();
  await page.getByRole('button', { name: '메신저 닫기' }).click();
  await expect(messenger).toBeHidden();
  await expect(board.getByRole('button', { name: '원래 크기' })).toHaveAttribute('aria-pressed', 'true');
  expect(await seen(board.getByTestId('timeline')), 'the board shows again').toBe(true);
}

function scenes(tag: string, title: string): void {
  for (const door of ['door', 'time'] as const) {
    test(`from the maximized 현황판, the boss's message card opens the 메신저 in front (${door})${title} @area:jobs`, async ({ page, standalone }) => {
      expect(standalone.port).not.toBe(18240); // never the real daemon
      const ring = await ringOf(page, 'alpha');
      await expect(ring).toHaveAttribute('data-ring', 'idle', { timeout: 30_000 });
      await openConversation(page, 'alpha');
      await sendMessage(page, 'alpha', ASK);
      await expect(ring).toHaveAttribute('data-ring', 'working', { timeout: 30_000 });
      await expect(ring).toHaveAttribute('data-ring', 'idle', { timeout: 30_000 });
      await page.getByRole('button', { name: '메신저 닫기' }).click();
      await page.reload();

      const { board, card } = await maximizedCard(page);
      if (door === 'door') await card.getByTestId('timeline-open-runs').click();
      else await card.getByTestId('timeline-card-time').click();
      await messengerInFront(page, board, `${tag}-${door}`);
    });
  }
}

scenes('pc125', ' (125 %)');
test.describe('at scale 1', () => {
  test.use({ deviceScaleFactor: 1 });
  scenes('pc', ' (scale 1)');
});

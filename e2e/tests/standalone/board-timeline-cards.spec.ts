/**
 * T-261: two of the 타임라인's cards (현황판). The boss's message mark: 대화 보기 opens the conversation at that
 * very message, marked, even when it is above the part the conversation loaded (after a long tool run).
 * A sub-agent's bar: its card says what it was given (맡긴 일, its first lines, 더 보기 for the rest), and the
 * Lead's spawn mark opens that card from its run's line. Pictures for agent-tycoon/artifacts/t261/: each card
 * on a PC (device scale 1, and 1.25 as the owner's screen), on a phone, and the conversation after the jump.
 */
import type { Locator, Page } from '@playwright/test';
import * as path from 'path';

import { openOfficeWindow } from '../../../server/src/agent-tycoon/testHome';
import { expect, test } from '../../fixtures/standalone';
import { openConversation, sendMessage } from '../../helpers/messenger';
import { claudeScenario } from '../../helpers/mock-claude';
import { ringOf } from '../../helpers/office';
import { buildAssistantToolUseRecord, buildTurnDurationRecord, buildUserToolResultRecord } from '../../helpers/team';

const ARTIFACTS = path.join(__dirname, '../../../agent-tycoon/artifacts/t261');
const ASK = '로그 정리 확인 부탁해요';
/** More tool lines than a conversation loads (80 items): the boss's message is above the loaded part. */
const TOOLS = 90;
const OWNER_MARK = '[data-testid="timeline-row"][data-row="owner"] [data-testid="timeline-bar"][data-state="mark"]';
const SUB = '단위 테스트 돌리기';
const SUB_BAR = `[data-testid="timeline-row"][data-row="subagent"] [data-testid="timeline-bar"][title="${SUB}"]`;
const TASK = ['단위 테스트를 돌려 줘.', '실패하면 첫 실패만 알려 줘.', '고치지는 말고', '로그는 /tmp/unit.log 에 남겨 줘', '끝나면 몇 개 통과했는지', '마지막 줄: 시간 재기'];

test.use({
  viewport: { width: 1600, height: 1000 },
  standaloneOptions: {
    agents: [{ name: 'alpha' }],
    scenarios: [
      (() => {
        // One scenario for alpha, a turn per prompt: a long tool run after the boss asks, and a sub-agent's run.
        let s = claudeScenario('the boss asks; a sub-agent is handed work').forAgent('alpha').onPrompt('정리');
        for (let i = 0; i < TOOLS; i++)
          s = s
            .at(200 + i * 20)
            .appendJsonl(buildAssistantToolUseRecord(`tu-${i}`, 'Bash', { command: `ls ${i}` }))
            .at(210 + i * 20)
            .appendJsonl(buildUserToolResultRecord(`tu-${i}`, 'ok'));
        return s
          .at(200 + TOOLS * 20 + 100)
          .appendJsonl(buildTurnDurationRecord())
          .onPrompt('검사')
          .at(300)
          .appendJsonl(buildAssistantToolUseRecord('tu-sub', 'Task', { description: SUB, prompt: TASK.join('\n') }))
          .at(1_500)
          .appendJsonl(buildUserToolResultRecord('tu-sub', 'tests pass'))
          .at(1_700)
          .appendJsonl(buildTurnDurationRecord())
          .build();
      })(),
    ],
  },
});

/** The office window's 타임라인 tab, on alpha. */
async function timeline(page: Page): Promise<Locator> {
  await openOfficeWindow(page);
  const win = page.locator('[data-hud-window="office"]');
  const max = win.getByRole('button', { name: '최대화' });
  if (await max.isVisible()) await max.click();
  await win.getByRole('button', { name: '타임라인', exact: true }).click();
  const tl = win.getByTestId('timeline');
  await tl.getByRole('combobox', { name: '실행을 볼 프로젝트' }).selectOption('alpha');
  return tl;
}

/** A picture of the page with the card in view. */
async function picture(page: Page, card: Locator, name: string): Promise<void> {
  await page.mouse.move(1, 1);
  await card.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(ARTIFACTS, `${name}.png`) });
}

/** The same card on a phone (the phone shell lays the 타임라인 out anew: the bar is pressed again there). */
async function phonePicture(page: Page, bar: (tl: Locator) => Locator, name: string): Promise<void> {
  await page.setViewportSize({ width: 390, height: 844 });
  const tl = page.getByTestId('timeline');
  if (!(await tl.isVisible())) {
    await page.getByRole('navigation', { name: '화면' }).getByRole('button', { name: '현황판' }).click();
    await page.getByRole('button', { name: '타임라인', exact: true }).click();
  }
  await bar(tl).click();
  const card = tl.getByTestId('timeline-card');
  await expect(card).toBeVisible();
  await card.scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(ARTIFACTS, `${name}-phone.png`) });
}

/** Both scenes on a PC; again on the owner's screen (125 %: 1536 CSS pixels wide), pictures only differing. */
function scenes(tag: 'pc' | 'pc125', title: string): void {
  test(`the boss's message mark opens the conversation at that message, above the loaded part${title} @area:jobs`, async ({ page, standalone }) => {
    expect(standalone.port).not.toBe(18240); // never the real daemon
    const ring = await ringOf(page, 'alpha');
    await expect(ring).toHaveAttribute('data-ring', 'idle', { timeout: 30_000 });
    await openConversation(page, 'alpha');
    await sendMessage(page, 'alpha', ASK);
    await expect(ring).toHaveAttribute('data-ring', 'working', { timeout: 30_000 });
    await expect(ring).toHaveAttribute('data-ring', 'idle', { timeout: 30_000 });

    // A fresh page: the conversation will load only its last 80 items, all tool lines.
    const asked: string[] = [];
    page.on('websocket', (ws) => ws.on('framesent', (f) => typeof f.payload === 'string' && f.payload.includes('"chatHistory"') && asked.push(f.payload)));
    await page.reload();
    const tl = await timeline(page);
    const mark = tl.locator(OWNER_MARK);
    await expect(mark).toContainText('메시지 1개', { timeout: 15_000 });
    await mark.click();
    const card = tl.getByTestId('timeline-card');
    const time = card.getByTestId('timeline-card-time');
    await expect(time).toHaveCount(1);
    await expect(time).toHaveAccessibleName(/^\d\d:\d\d에 보낸 메시지로 가기$/);
    await picture(page, card, `owner-card-${tag}`);

    // A maximized window stays over every other one (WINDOW-LAYERS): back to its size, the messenger opens in front.
    await page.locator('[data-hud-window="office"]').getByRole('button', { name: '원래 크기' }).click();
    await card.getByTestId('timeline-open-runs').click();
    const conv = page.getByRole('region', { name: '메신저', exact: true }).getByRole('region', { name: 'alpha 대화' });
    const marked = conv.locator('[data-chat-id][data-focused="true"]');
    await expect(marked).toContainText(ASK, { timeout: 15_000 });
    await expect(page.locator('[data-hud-window="messenger"]')).toBeVisible();
    await expect(marked).toBeInViewport();
    // Seen, not only laid out: nothing covers the marked message.
    const seen = await marked.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + Math.min(r.height / 2, 10));
      return !!hit && el.contains(hit);
    });
    expect(seen).toBe(true);
    // It was above what the conversation loaded (TOOLS > its 80 items): a page back was asked for. Which page
    // brings it is timing: the jump's own (`until`), or the top sentinel's when the list showed before the jump.
    expect(asked.filter((p) => p.includes('"before"')), JSON.stringify(asked)).not.toHaveLength(0);
    await page.mouse.move(1, 1);
    await page.screenshot({ path: path.join(ARTIFACTS, `owner-jump-conversation-${tag}.png`) });
    if (tag === 'pc') await phonePicture(page, (t) => t.locator(OWNER_MARK), 'owner-card');
  });

  test(`a sub-agent's card says what it was given, its first lines and 더 보기 for the rest${title} @area:jobs`, async ({ page, standalone }) => {
    expect(standalone.port).not.toBe(18240);
    const ring = await ringOf(page, 'alpha');
    await expect(ring).toHaveAttribute('data-ring', 'idle', { timeout: 30_000 });
    await openConversation(page, 'alpha');
    await sendMessage(page, 'alpha', '검사 돌려 줘');
    await expect(ring).toHaveAttribute('data-ring', 'working', { timeout: 30_000 });
    await expect(ring).toHaveAttribute('data-ring', 'idle', { timeout: 30_000 });
    await page.getByRole('button', { name: '메신저 닫기' }).click();

    const tl = await timeline(page);
    const bar = tl.locator(SUB_BAR);
    await expect(bar).toHaveAttribute('data-state', 'done', { timeout: 15_000 });
    // The Lead's spawn mark lists its run; the line opens that run's own card.
    await tl.locator('[data-testid="timeline-row"][data-row="lead"] [data-testid="timeline-bar"]').click();
    const card = tl.getByTestId('timeline-card');
    await card.getByTestId('timeline-card-run').click();
    await expect(card.getByTestId('timeline-card-title')).toHaveText(SUB);

    const text = card.getByTestId('timeline-card-task-text');
    await expect(card.getByTestId('timeline-card-task')).toContainText('맡긴 일');
    await expect(text).toContainText(TASK[0]);
    await expect(text).not.toHaveAttribute('data-open', /.*/);
    // Folded to its first lines: the last one is cut off from view.
    const folded = await text.evaluate((el) => el.scrollHeight > el.clientHeight);
    expect(folded).toBe(true);
    await picture(page, card, `subagent-card-${tag}`);
    await card.getByTestId('timeline-card-task-more').click();
    await expect(text).toHaveAttribute('data-open', 'true');
    await expect(text).toHaveText(TASK.join('\n'));
    await page.mouse.move(1, 1);
    await page.screenshot({ path: path.join(ARTIFACTS, `subagent-card-more-${tag}.png`) });
    if (tag === 'pc') await phonePicture(page, (t) => t.locator(SUB_BAR), 'subagent-card');
  });
}

scenes('pc', '');
test.describe('on the owner\'s 125 % screen', () => {
  test.use({ viewport: { width: 1536, height: 864 }, deviceScaleFactor: 1.25 });
  scenes('pc125', ' (125 %)');
});

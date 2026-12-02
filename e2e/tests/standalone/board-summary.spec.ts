/**
 * T-212: the 현황판's 요약 answers "how is the office, and is there something for me to do?". Five projects
 * (engine agents run by the engine fake): alpha ends its 자동 복구 turn on a question, beta works on two
 * issues with a job running and one that failed, gamma works with a sub-agent, delta rests with a blocked
 * issue, echo is switched off. Two issues wait in 검토 and one ended today. The jobs are started from beta's
 * folder with the fixture's `agty()`, as its own shell would; the issues are filed the same way. The tab
 * says the owner is waited for, lists the projects in order with their facts, and each click lands where it
 * says; once the question is answered the sentence moves to the blocked issue. A second, quiet office says
 * everyone rests.
 */
import fs from 'node:fs';
import path from 'node:path';

import type { Locator, Page } from '@playwright/test';

import { expect, test } from '../../fixtures/standalone';
import { busyAgents, busyScenarios, fileTheWork, openBoardTab, QUESTION } from '../../helpers/boardOffice';
import { sendMessage } from '../../helpers/messenger';
import { ringOf } from '../../helpers/office';

const ARTIFACTS = path.join(__dirname, '../../../agent-tycoon/artifacts/t212');
const shot = (name: string) => test.info().outputPath(name);

async function openSummary(page: Page): Promise<{ win: Locator; summary: Locator }> {
  const win = await openBoardTab(page, '요약');
  return { win, summary: win.getByTestId('summary') };
}

const copyShots = (names: string[]) => {
  fs.mkdirSync(ARTIFACTS, { recursive: true });
  for (const name of names) fs.copyFileSync(shot(name), path.join(ARTIFACTS, name));
};

test.describe('a busy office', () => {
  test.use({
    viewport: { width: 1440, height: 900 },
    standaloneOptions: {
      agents: busyAgents,
      scenarios: busyScenarios,
    },
  });

  test('the sentence, the to-do card and one row per project, each click where it says @area:board', async ({ page, standalone }) => {
    test.slow();
    expect(standalone.port).not.toBe(18240); // never the real daemon
    await fileTheWork(standalone);
    await expect(await ringOf(page, 'alpha')).toHaveAttribute('data-ring', 'waiting', { timeout: 45_000 });
    await expect(await ringOf(page, 'beta')).toHaveAttribute('data-ring', 'working', { timeout: 45_000 });
    await expect(await ringOf(page, 'delta')).toHaveAttribute('data-ring', 'idle', { timeout: 45_000 });
    let { win, summary } = await openSummary(page);

    // The sentence: the owner is waited for, once; what goes on now after it.
    const say = summary.getByTestId('summary-say');
    await expect(say).toHaveAttribute('data-rank', 'owner', { timeout: 30_000 });
    await expect(say).toHaveText('사장님 답을 기다리는 것이 1개 있어요.');
    const chip = (id: string) => summary.locator(`[data-testid="board-kpi"][data-kpi="${id}"]`);
    await expect(chip('blocked')).toHaveAttribute('data-count', '1');
    await expect(chip('doneToday')).toHaveAttribute('data-count', '1');
    // The sentence says who works and what runs, the to-do card what waits: no chip says them again.
    for (const id of ['working', 'jobs', 'waiting']) await expect(chip(id)).toHaveCount(0);

    // The rows: the waited-for, the working, the resting, the off; each with its own facts.
    const row = (name: string) => summary.locator(`[data-testid="summary-row"][data-project="${name}"]`);
    await expect
      .poll(() => summary.getByTestId('summary-row').evaluateAll((els) => els.map((e) => `${e.getAttribute('data-project')}:${e.getAttribute('data-state')}`)))
      .toEqual(['alpha:question', 'beta:working', 'gamma:working', 'delta:idle', 'echo:off']);
    await expect(row('alpha').getByTestId('summary-row-state')).toHaveText('답 기다림');
    await expect(row('beta').getByTestId('summary-issue')).toHaveAttribute('data-task', 'T-2');
    await expect(row('beta')).toContainText('외 1');
    await expect(row('beta').getByTestId('summary-moving')).toHaveText('작업1');
    await expect(row('gamma').getByTestId('summary-issue')).toHaveAttribute('data-task', 'T-3');
    await expect(row('gamma').getByTestId('summary-moving')).toHaveText('서브에이전트1', { timeout: 15_000 });
    // One 실행 중 for the app: beta's job and gamma's sub-agent, as the 실행 tab counts them.
    await expect(summary.getByTestId('summary-say-now')).toHaveText('에이전트 2명이 일하고 있어요. 실행 2개가 돌고 있어요.');
    await expect(row('delta').getByTestId('summary-row-state')).toHaveText('쉬는 중');
    await expect(row('delta').getByTestId('summary-blocked')).toHaveText('막힘 1');
    await expect(row('echo').getByTestId('summary-row-state')).toHaveText('꺼짐');
    await expect(row('alpha').getByTestId('summary-moving')).toHaveCount(0);

    // 사장님이 할 일: the question as written, and the two issues waiting in 검토.
    const todo = summary.getByTestId('todo');
    await expect(todo.getByTestId('todo-card')).toContainText(QUESTION);
    await expect(todo).toHaveAttribute('data-warm', 'true');
    await expect(todo.getByTestId('todo-count')).toHaveText('1');
    await expect(todo.getByTestId('confirm-entry')).toHaveAttribute('data-count', '2');

    await page.screenshot({ path: shot('summary-desktop.png') });
    await page.setViewportSize({ width: 1024, height: 700 });
    await page.screenshot({ path: shot('summary-1024.png') });
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByTestId('summary')).toBeVisible();
    await page.screenshot({ path: shot('summary-phone.png') });
    await page.setViewportSize({ width: 1440, height: 900 });
    // The same screen in 픽셀 감성 (the style is kept per browser; the page reads it when it loads), then back.
    await page.evaluate(() => localStorage.setItem('agty.ui-theme', 'pixel'));
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-ui-theme', 'pixel');
    ({ win, summary } = await openSummary(page));
    await expect(row('beta').getByTestId('summary-issue')).toBeVisible();
    await page.screenshot({ path: shot('summary-pixel.png') });
    await page.evaluate(() => localStorage.setItem('agty.ui-theme', 'modern'));
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-ui-theme', 'modern');
    ({ win, summary } = await openSummary(page));

    // The same to-do card on the 타임라인, in its narrower column.
    await win.getByRole('button', { name: '타임라인', exact: true }).click();
    await expect(win.getByTestId('timeline').getByTestId('todo')).toBeVisible();
    await page.screenshot({ path: shot('timeline-todo.png') });
    await win.getByRole('button', { name: '요약', exact: true }).click();

    // A row opens its project; its issue chip that issue; its run chips the 실행 tab on that project.
    const body = win.getByTestId('workbench-body');
    await row('beta').getByTestId('summary-row-open').click({ position: { x: 24, y: 24 } });
    // The 프로젝트 tab, its list beside a wide window's project, shows beta (T-213: the picker only on a narrow one).
    await expect(win.getByTestId('project-head')).toHaveAttribute('data-project', 'beta');
    await win.getByRole('button', { name: '요약', exact: true }).click();
    await row('gamma').getByTestId('summary-issue').click();
    await expect(body).toHaveAttribute('data-tab', 'tasks');
    await expect(body.locator('[data-testid="task-card"][data-task-id="T-3"] button[aria-expanded="true"]')).toBeVisible();
    await win.getByRole('button', { name: '요약', exact: true }).click();
    await row('beta').getByTestId('summary-moving').click();
    await expect(win.getByTestId('runs-panel')).toBeVisible();
    await expect(win.getByRole('combobox', { name: '실행을 볼 프로젝트' })).toHaveValue('beta');
    await win.getByRole('button', { name: '요약', exact: true }).click();

    // The 검토 row starts 차례대로 확인하기 on the two issues; back to the 요약.
    await summary.getByTestId('confirm-start').click();
    const flow = win.getByTestId('confirm-flow');
    await expect(flow.getByTestId('confirm-count')).toHaveText('확인 1 / 2');
    await flow.getByTestId('confirm-back').click();
    await expect(say).toBeVisible();

    // The question is answered: the sentence moves to the next rank, the blocked issue.
    await win.getByRole('button', { name: '현황판 닫기' }).click();
    await sendMessage(page, 'alpha', '네, 배포해 주세요');
    await page.getByRole('button', { name: '메신저 닫기' }).click();
    ({ win, summary } = await openSummary(page));
    await expect.poll(() => summary.getByTestId('summary-say').getAttribute('data-rank'), { timeout: 30_000 }).toBe('blocked');
    await expect(summary.getByTestId('summary-say')).toHaveText('막힌 이슈가 1개 있어요.');
    await expect(summary.getByTestId('todo').getByTestId('todo-card')).toHaveCount(0);

    copyShots(['summary-desktop.png', 'summary-1024.png', 'summary-phone.png', 'summary-pixel.png', 'timeline-todo.png']);
  });
});

test.describe('a quiet office', () => {
  test.use({ viewport: { width: 1440, height: 900 }, standaloneOptions: { agents: [{ name: 'alpha' }, { name: 'beta', running: false }] } });

  test('everyone rests and nothing waits on the owner @area:board', async ({ page, standalone }) => {
    expect(standalone.port).not.toBe(18240);
    await expect(await ringOf(page, 'alpha')).toHaveAttribute('data-ring', 'idle', { timeout: 45_000 });
    const { summary } = await openSummary(page);
    await expect(summary.getByTestId('summary-say')).toHaveAttribute('data-rank', 'rest');
    await expect(summary.getByTestId('summary-say')).toHaveText('모두 쉬고 있어요.');
    await expect(summary.getByTestId('todo')).toContainText('지금 기다리는 질문이나 허락이 없어요.');
    // Nothing to answer: the card is not warm and has no count.
    await expect(summary.getByTestId('todo')).not.toHaveAttribute('data-warm');
    await expect(summary.getByTestId('todo-count')).toHaveCount(0);
    await expect(summary.getByTestId('summary-row')).toHaveCount(2);
    await page.screenshot({ path: shot('summary-quiet.png') });
    copyShots(['summary-quiet.png']);
  });
});

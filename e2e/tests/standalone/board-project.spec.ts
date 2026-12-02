/**
 * T-213: the 현황판's 프로젝트 tab answers "how is this project, and what moves?", one project at a time, on
 * the 요약 spec's busy office (helpers/boardOffice.ts). A wide window lists the projects in the 요약's order;
 * picking a row changes the head, the five lines and the counts; a count opens the 이슈 sub-tab at its
 * column (a zero is no button); a running run's row opens the 실행 tab with that run picked; the waited-for
 * project's head says what is asked and its 답하기 opens the conversation. On a phone the picker is there and the list is not.
 */
import fs from 'node:fs';
import path from 'node:path';

import type { Locator, Page } from '@playwright/test';

import { expect, test } from '../../fixtures/standalone';
import { busyAgents, busyScenarios, fileTheWork, openBoardTab, QUESTION } from '../../helpers/boardOffice';
import { ringOf } from '../../helpers/office';

const ARTIFACTS = path.join(__dirname, '../../../agent-tycoon/artifacts/t213');
const shot = (name: string) => test.info().outputPath(name);
const SHOTS = ['project-desktop.png', 'project-head.png', 'project-waiting.png', 'project-1024.png', 'project-phone.png', 'project-pixel.png', 'project-quiet.png'];

async function openProjects(page: Page): Promise<Locator> {
  const win = await openBoardTab(page, '프로젝트');
  await win.getByRole('button', { name: '지금 상황', exact: true }).click();
  return win;
}

test.use({ viewport: { width: 1440, height: 900 }, standaloneOptions: { agents: busyAgents, scenarios: busyScenarios } });

test('the list, the picked project and where each number goes @area:board', async ({ page, standalone }) => {
  test.slow();
  expect(standalone.port).not.toBe(18240); // never the real daemon
  await fileTheWork(standalone);
  await expect(await ringOf(page, 'alpha')).toHaveAttribute('data-ring', 'waiting', { timeout: 45_000 });
  await expect(await ringOf(page, 'beta')).toHaveAttribute('data-ring', 'working', { timeout: 45_000 });
  await expect(await ringOf(page, 'delta')).toHaveAttribute('data-ring', 'idle', { timeout: 45_000 });
  let win = await openProjects(page);

  // The list: the 요약's rows in its order, each in its state; the picker is not drawn beside it.
  const list = win.getByTestId('project-list');
  const row = (name: string) => list.locator(`[data-testid="summary-row"][data-project="${name}"]`);
  await expect
    .poll(() => list.getByTestId('summary-row').evaluateAll((els) => els.map((e) => `${e.getAttribute('data-project')}:${e.getAttribute('data-state')}`)))
    .toEqual(['alpha:question', 'beta:working', 'gamma:working', 'delta:idle', 'echo:off']);
  await expect(row('delta').getByTestId('summary-blocked')).toHaveText('막힘 1');
  await expect(list.getByTestId('summary-issue')).toHaveCount(0); // the issue line is the right side's
  await expect(win.getByRole('combobox', { name: '개발 프로젝트' })).toBeHidden();

  // beta: working, its job, its issues; the head, the five lines and the counts say so.
  const head = win.getByTestId('project-head');
  const pick = async (name: string) => {
    await row(name).getByTestId('summary-row-open').click({ position: { x: 24, y: 20 } });
    await expect(head).toHaveAttribute('data-project', name);
    await expect(row(name).getByTestId('summary-row-open')).toHaveAttribute('aria-pressed', 'true');
  };
  const body = win.getByTestId('workbench-body');
  const line = (key: string) => body.locator(`[data-testid="brs-line"][data-key="${key}"]`);
  const count = (status: string) => body.locator(`[data-testid="project-count"][data-status="${status}"]`);
  const moving = body.getByTestId('project-moving');
  await pick('beta');
  await expect(head.getByTestId('summary-row-state')).toHaveText('일하는 중');
  await expect(head.getByTestId('summary-moving')).toHaveText('작업1');
  await expect(head.getByTestId('project-waits')).toHaveCount(0);
  // Its Lead's model (seeded in the registry) and its context, as its transcript reports it.
  await expect(head.getByTestId('project-model')).toHaveText('Opus-4.5');
  await expect(head.getByTestId('fatigue')).toBeVisible({ timeout: 15_000 });
  await expect(line('now')).toContainText('T-2');
  await expect(body.getByTestId('project-open')).toHaveText('3');
  await expect(count('doing')).toHaveAttribute('data-count', '2');
  await expect(count('review')).toHaveAttribute('data-count', '1');
  // A zero is quiet text, not a button: the board draws no empty column to land on.
  await expect(count('todo')).toHaveAttribute('data-count', '0');
  await expect(body.locator('button[data-testid="project-count"][data-status="todo"]')).toHaveCount(0);
  await expect(moving.getByTestId('run-title')).toHaveText(['e2e 묶음'], { timeout: 15_000 });
  await expect(moving.locator('.run-pj')).toHaveCount(0); // every row here is beta's: no project chip
  await expect(body.getByTestId('project-done-week')).toHaveCount(0); // nothing done in 7 days: no +0 line
  await expect(body.getByTestId('project-fold')).not.toHaveAttribute('open');
  await page.screenshot({ path: shot('project-desktop.png') });
  await page.screenshot({ path: shot('project-head.png') });

  // gamma: another project, other lines and counts; its sub-agent moves.
  await pick('gamma');
  await expect(line('now')).toContainText('T-3');
  await expect(body.getByTestId('project-open')).toHaveText('2');
  await expect(body.getByTestId('project-done-week')).toHaveAttribute('data-count', '1');
  await expect(moving.locator('[data-testid="run-row"][data-kind="subagent"]')).toHaveCount(1, { timeout: 15_000 });

  // delta rests with no handoff: one blocked issue, nothing moves.
  await pick('delta');
  await expect(body.getByTestId('project-open')).toHaveText('1');
  await expect(count('blocked')).toHaveAttribute('data-count', '1');
  await expect(moving).toHaveAttribute('data-count', '0');
  await expect(moving).toContainText('지금 돌고 있는 실행은 없어요.');
  await expect(moving.locator('.run-cnt')).toHaveCount(0); // the sentence says it: no 0 badge
  // No handoff on record: said once, in the five lines' head, not on each line.
  await expect(line('done')).toHaveAttribute('data-note', 'noHandoff');
  await expect(body.getByTestId('brain-resume').getByText('인수인계 없음')).toHaveCount(1);
  await expect(body.getByTestId('brs-note')).toHaveText('인수인계 없음');
  await page.screenshot({ path: shot('project-quiet.png') });

  // A count opens the 이슈 sub-tab at its column.
  await pick('beta');
  await count('doing').click();
  await expect(body).toHaveAttribute('data-tab', 'tasks');
  await expect(body.locator('[data-testid="task-group"][data-status="doing"]')).toBeVisible();
  await win.getByRole('button', { name: '지금 상황', exact: true }).click();

  // A running run's row opens the 실행 tab on this project with that run picked.
  await moving.getByTestId('run-row').first().click();
  await expect(win.getByTestId('runs-panel')).toBeVisible();
  await expect(win.getByTestId('run-detail-title')).toHaveText('e2e 묶음');
  await expect(win.getByRole('combobox', { name: '실행을 볼 프로젝트' })).toHaveValue('beta');

  // The waited-for project: 답하기 opens its conversation.
  win = await openProjects(page);
  await pick('alpha');
  await expect(head.getByTestId('summary-row-state')).toHaveText('답 기다림');
  // The head says what is asked, as the to-do card does, with its 답하기.
  const ask = head.getByTestId('project-waits').getByTestId('todo-card');
  await expect(ask).toHaveCount(1);
  await expect(ask).toContainText(QUESTION);
  await expect(ask).toContainText('alpha가 물었어요');
  await page.screenshot({ path: shot('project-waiting.png') });
  await ask.getByRole('button', { name: '답하기' }).click();
  await expect(page.getByRole('region', { name: '메신저', exact: true }).getByRole('region', { name: 'alpha 대화' })).toBeVisible();

  // A narrower window: the picker instead of the list (the 현황판 brought back over the messenger).
  win = await openProjects(page);
  await pick('beta');
  await page.setViewportSize({ width: 1024, height: 700 });
  await expect(win.getByRole('combobox', { name: '개발 프로젝트' })).toHaveValue('beta');
  await expect(list).toBeHidden();
  await page.screenshot({ path: shot('project-1024.png') });

  // A phone: the picker, no list; the head and the blocks stacked.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('combobox', { name: '개발 프로젝트' })).toHaveValue('beta');
  await expect(page.getByTestId('project-list')).toHaveCount(0);
  await expect(page.getByTestId('project-head')).toBeVisible();
  await page.screenshot({ path: shot('project-phone.png') });
  await page.setViewportSize({ width: 1440, height: 900 });

  // The same screen in 픽셀 감성 (kept per browser, read when the page loads), then back.
  await page.evaluate(() => localStorage.setItem('agty.ui-theme', 'pixel'));
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-ui-theme', 'pixel');
  win = await openProjects(page);
  await expect(win.getByTestId('project-head')).toHaveAttribute('data-project', 'beta');
  await expect(win.getByTestId('project-moving').getByTestId('run-row')).toHaveCount(1, { timeout: 15_000 });
  await page.screenshot({ path: shot('project-pixel.png') });
  await page.evaluate(() => localStorage.setItem('agty.ui-theme', 'modern'));

  fs.mkdirSync(ARTIFACTS, { recursive: true });
  for (const name of SHOTS) fs.copyFileSync(shot(name), path.join(ARTIFACTS, name));
});

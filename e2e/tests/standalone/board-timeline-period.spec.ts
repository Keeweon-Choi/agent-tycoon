/**
 * T-228: the 타임라인's 7일 and 30일. A month of job, Codex and sub-agent records is written into the temp
 * HOME before the daemon starts (helpers/timelineScenes.ts monthScene), failures on days at least two days
 * back: the pushed 24 hours never hold them, so the page can show them only through its runHistory
 * request. 7일 lists its seven host days with their counts, a quiet day says 실행 없음, a past day opens as
 * the chart (its date in the head, no now line), ← goes back, a reload keeps 7일, 30일 lists thirty days.
 */
import fs from 'node:fs';
import path from 'node:path';

import type { Locator } from '@playwright/test';

import { openOfficeWindow } from '../../../server/src/agent-tycoon/testHome';
import { expect, test } from '../../fixtures/standalone';
import { ringOf } from '../../helpers/office';
import { hostToday, monthScene, seedScene, stopSeeded } from '../../helpers/timelineScenes';

const SESSION = '0b7c2f4e-6a1d-4c3b-9e8f-1a2b3c4d5e6f';
const ARTIFACTS = path.join(__dirname, '../../../agent-tycoon/artifacts/t228');
const DAY = 24 * 60 * 60_000;
const WEEKDAY = ['일', '월', '화', '수', '목', '금', '토'];

const shot = (name: string) => test.info().outputPath(name);

test.use({
  viewport: { width: 1440, height: 900 },
  standaloneOptions: {
    agents: [{ name: 'alpha' }],
    seed: (home: string) => seedScene(home, monthScene(), { lead: 'alpha', folder: `${home}/work/alpha`, sessionId: SESSION }),
  },
});
test.afterEach(() => stopSeeded());

/** What the scene holds for the day `back` days before today: its runs (the chart's rule: on the day when
 *  they overlap it, its ends included) and how many of them failed. */
function expected(back: number) {
  const now = Date.now();
  const from = hostToday(now) - back * DAY;
  const to = from + DAY;
  const runs = monthScene(now).runs.map((r) => ({ start: now - r.ago, end: now - r.ago + (r.took ?? 0), failed: r.kind !== 'subagent' && !!r.exit }));
  const mine = runs.filter((r) => r.start <= to && r.end >= from);
  return { runs: mine.length, failed: mine.filter((r) => r.failed).length, from };
}
const dateWords = (at: number) => {
  const d = new Date(at);
  return `${d.getMonth() + 1}월 ${d.getDate()}일 (${WEEKDAY[d.getDay()]})`;
};

async function openTimeline(page: import('@playwright/test').Page): Promise<Locator> {
  const ring = await ringOf(page, 'alpha');
  await expect(ring).not.toHaveAttribute('data-ring', 'working', { timeout: 30_000 });
  await openOfficeWindow(page);
  const win = page.locator('[data-hud-window="office"]');
  await win.getByRole('button', { name: '최대화' }).click();
  await win.getByRole('button', { name: '타임라인', exact: true }).click();
  // The page's own: on a phone the 현황판 is a page, not a window.
  return page.getByTestId('timeline');
}

/** The marks row says 0시 12시 24시, centred on the first strip's left end, middle and right end. */
async function expectMarksOnStrips(timeline: Locator) {
  const marks = timeline.getByTestId('timeline-day-marks').locator('.tl-tick');
  await expect(marks).toHaveText(['0시', '12시', '24시']);
  const strip = (await timeline.getByTestId('timeline-day').first().locator('.tl-day-strip').boundingBox())!;
  const at = [strip.x, strip.x + strip.width / 2, strip.x + strip.width];
  for (const [i, x] of at.entries()) {
    const b = (await marks.nth(i).boundingBox())!;
    expect(Math.abs(b.x + b.width / 2 - x)).toBeLessThan(2);
  }
}

test('7일 and 30일 list the days from the kept records, a past day opens as its chart @area:jobs', async ({ page, standalone }) => {
  expect(standalone.port).not.toBe(18240); // never the real daemon
  const timeline = await openTimeline(page);
  await timeline.getByRole('button', { name: '7일', exact: true }).click();
  await expect(timeline).toHaveAttribute('data-span', 'week');

  // Seven host days, newest first, today on top; each one's counts, failures only where there were some.
  const days = timeline.getByTestId('timeline-day');
  await expect(days).toHaveCount(7, { timeout: 15_000 });
  await expect(days.nth(0).locator('.tl-day-date')).toHaveText('오늘');
  for (const back of [2, 3, 5]) {
    const e = expected(back);
    expect(e.failed).toBeGreaterThan(0); // the scene's failing days
    await expect(days.nth(back).locator('.tl-day-date')).toHaveText(dateWords(e.from));
    await expect(days.nth(back).getByTestId('timeline-day-words')).toHaveText(`실행 ${e.runs}개 · 실패 ${e.failed}개`);
  }
  await expect(days.nth(6).getByTestId('timeline-day-words')).toHaveText(`실행 ${expected(6).runs}개`); // no failure: not written
  await expect(days.nth(4).getByTestId('timeline-day-words')).toHaveText('실행 없음'); // the quiet day
  // One row of hours over the strips, on the strips' ends and middle.
  await expectMarksOnStrips(timeline);
  const week = [0, 1, 2, 3, 4, 5, 6].map(expected);
  // The sentence counts each run once: the one across a midnight is on two days' rows.
  const total = week.reduce((n, d) => n + d.runs, 0) - 1;
  const failed = week.reduce((n, d) => n + d.failed, 0);
  await expect(timeline.getByTestId('timeline-say')).toHaveText(`지난 7일 실행 ${total}개가 있었고 그중 ${failed}개가 실패했어요.`);
  await page.screenshot({ path: shot('period-7d-desktop.png') });

  // A seeded day opens as its chart: its date in the head, its bars, no now line, no door to 실행 (it holds 24 hours).
  const two = expected(2);
  await days.nth(2).click();
  await expect(timeline).toHaveAttribute('data-past', 'true');
  await expect(timeline.getByRole('heading', { name: dateWords(two.from) })).toBeVisible();
  await expect(timeline.getByRole('button', { name: '7일', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(timeline.getByTestId('timeline-now')).toHaveCount(0);
  await expect(timeline.locator('.tl-now')).toHaveCount(0);
  await expect(timeline.locator('[data-testid="timeline-row"][data-row="owner"]')).toHaveCount(0);
  await expect(timeline.locator('[data-testid="timeline-bar"][data-state="failed"]')).toHaveCount(two.failed);
  await expect(timeline.getByTestId('timeline-say')).toHaveText(`이날 실행 ${two.runs}개가 있었고 그중 ${two.failed}개가 실패했어요.`);
  // The run from the night before: its card gives the start with its date.
  await timeline.locator('[data-testid="timeline-bar"][title="밤샘 학습"]').click();
  const card = timeline.getByTestId('timeline-card');
  await expect(card.getByTestId('timeline-card-when')).toHaveText(/^\d+월 \d+일 23:20 – 00:50 · 1시간 30분$/);
  // The time is said once, in the head: the facts carry the outcome only.
  await expect(card.getByTestId('timeline-card-fact').first()).not.toContainText('1시간 30분');
  await expect(card.getByTestId('timeline-open-runs')).toHaveCount(0);
  await page.screenshot({ path: shot('day-desktop.png') });

  // Back to the list it came from.
  await timeline.getByTestId('timeline-back').click();
  await expect(days).toHaveCount(7);

  // 픽셀 감성, and a reload: the period is kept (the opened day is not).
  await page.evaluate(() => localStorage.setItem('agty.ui-theme', 'pixel'));
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-ui-theme', 'pixel');
  const win = page.locator('[data-hud-window="office"]');
  await expect(win).toBeVisible({ timeout: 15_000 });
  await win.getByRole('button', { name: '타임라인', exact: true }).click();
  await expect(timeline).toHaveAttribute('data-span', 'week');
  await expect(days).toHaveCount(7, { timeout: 15_000 });
  await page.screenshot({ path: shot('period-7d-pixel.png') });
  await page.evaluate(() => localStorage.setItem('agty.ui-theme', 'modern'));
  await page.reload();
  await expect(win).toBeVisible({ timeout: 15_000 });
  await win.getByRole('button', { name: '타임라인', exact: true }).click();
  await expect(days).toHaveCount(7, { timeout: 15_000 });

  // A phone: the days as a plain list, a past day as the chart that scrolls sideways.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(days).toHaveCount(7);
  await expectMarksOnStrips(timeline);
  await page.screenshot({ path: shot('period-7d-phone.png') });
  await days.nth(2).click();
  await expect(timeline.getByRole('heading', { name: dateWords(two.from) })).toBeVisible();
  await page.screenshot({ path: shot('day-phone.png') });
  await timeline.getByTestId('timeline-back').click();
  await page.setViewportSize({ width: 1440, height: 900 });

  // 30일: thirty days, the oldest 29 days back.
  await timeline.getByRole('button', { name: '30일', exact: true }).click();
  await expect(timeline).toHaveAttribute('data-span', 'month');
  await expect(days).toHaveCount(30, { timeout: 15_000 });
  await expect(days.nth(29).locator('.tl-day-date')).toHaveText(dateWords(expected(29).from));
  await page.screenshot({ path: shot('period-30d-desktop.png') });

  // Today's row is 오늘.
  await days.nth(0).click();
  await expect(timeline).toHaveAttribute('data-span', 'today');

  fs.mkdirSync(ARTIFACTS, { recursive: true });
  for (const name of ['period-7d-desktop.png', 'period-30d-desktop.png', 'day-desktop.png', 'period-7d-phone.png', 'day-phone.png', 'period-7d-pixel.png'])
    fs.copyFileSync(shot(name), path.join(ARTIFACTS, name));
});

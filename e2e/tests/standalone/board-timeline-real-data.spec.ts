/**
 * T-204: the 타임라인 with a history that looks like a real hour, a real day and a fresh office. Each
 * scene is written into the temp HOME before the daemon starts, in the daemon's own formats
 * (helpers/timelineScenes.ts); the page shows what that daemon sends. The Lead's open question is
 * played live (its 자동 복구 turn ends asking), since a question asked before the start would not
 * survive it.
 */
import type { Locator, Page } from '@playwright/test';

import { openOfficeWindow } from '../../../server/src/agent-tycoon/testHome';
import { expect, test } from '../../fixtures/standalone';
import { claudeScenario } from '../../helpers/mock-claude';
import { ringOf } from '../../helpers/office';
import { buildAssistantTextRecord, buildTurnDurationRecord } from '../../helpers/team';
import { HOUR, type Scene, seedScene, stopSeeded, todayScene } from '../../helpers/timelineScenes';

const SESSION = '0b7c2f4e-6a1d-4c3b-9e8f-1a2b3c4d5e6f';
const QUESTION = '검사는 다시 도는 중이에요. 끝나면 배포할까요?';
const SHOTS = process.env['AGTY_T204_SHOTS'];

const shot = (name: string) => test.info().outputPath(name);

function options(scene: Scene | null, question: boolean) {
  return {
    viewport: { width: 1440, height: 900 },
    standaloneOptions: {
      agents: [{ name: 'alpha', ...(scene?.owner?.length && { sessionId: SESSION }) }],
      scenarios: question
        ? [
            claudeScenario('the Lead asks once it is back')
              .forAgent('alpha')
              .onPrompt('자동 복구')
              .at(300)
              .appendJsonl(buildAssistantTextRecord(QUESTION))
              .at(400)
              .appendJsonl(buildTurnDurationRecord())
              .build(),
          ]
        : [],
      seed: (home: string) => seedScene(home, scene ?? { runs: [] }, { lead: 'alpha', folder: `${home}/work/alpha`, sessionId: SESSION }),
    },
  };
}

test.afterEach(() => stopSeeded());

async function openTimeline(page: Page) {
  const ring = await ringOf(page, 'alpha');
  await expect(ring).not.toHaveAttribute('data-ring', 'working', { timeout: 30_000 });
  await openOfficeWindow(page);
  const win = page.locator('[data-hud-window="office"]');
  await win.getByRole('button', { name: '최대화' }).click();
  await win.getByRole('button', { name: '타임라인', exact: true }).click();
  return win.getByTestId('timeline');
}

interface Box {
  key: string;
  l: number;
  r: number;
  t: number;
  b: number;
}
const touch = (a: Box, b: Box, gap = 0) => a.l < b.r + gap && b.l < a.r + gap && a.t < b.b && b.t < a.b;
/** The axis' times keep at least this much apart (a row of times run together reads as one string). */
const AXIS_GAP = 4;

/** The drawn labels (a run's words, a mark's pill, the wait's words), the bars, and the axis' words, page px. */
async function boxes(timeline: Locator): Promise<{ labels: Box[]; bars: Box[]; axis: Box[] }> {
  return timeline.evaluate((root) => {
    const box = (key: string, els: Element[]) => {
      const rs = els.map((e) => e.getBoundingClientRect()).filter((x) => x.width > 0 && x.height > 0);
      return rs.length
        ? { key, l: Math.min(...rs.map((x) => x.left)), r: Math.max(...rs.map((x) => x.right)), t: Math.min(...rs.map((x) => x.top)), b: Math.max(...rs.map((x) => x.bottom)) }
        : null;
    };
    const runs = Array.from(root.querySelectorAll('[data-testid="timeline-bar"]'));
    const some = <T>(xs: (T | null)[]) => xs.filter((x): x is T => x !== null);
    return {
      labels: some(
        runs
          .filter((e) => !e.hasAttribute('data-bare'))
          .map((e) => box(e.getAttribute('data-key')!, e.classList.contains('tl-pin') ? [e] : Array.from(e.querySelectorAll('.tl-label > *, .tl-wait-label')))),
      ),
      bars: some(runs.map((e) => box(e.getAttribute('data-key')!, Array.from(e.querySelectorAll('.tl-bar, .tl-wait-line, .tl-pin-dot'))))),
      axis: some(Array.from(root.querySelectorAll('[data-testid="timeline-tick"], [data-testid="timeline-now"]')).map((e) => box(e.textContent ?? '', [e]))),
    };
  });
}

/**
 * What the layout rules promise: no label touches another label or another run's bar, no axis word touches
 * another. Retried briefly: right after a resize the browser lays the axis out one frame before the chart's
 * new width reaches the layout.
 */
async function expectApart(timeline: Locator) {
  await expect(async () => expectApartNow(timeline)).toPass({ timeout: 5_000 });
}
async function expectApartNow(timeline: Locator) {
  const { labels, bars, axis } = await boxes(timeline);
  expect(labels.length).toBeGreaterThan(0);
  const clashes = [
    ...labels.flatMap((a, i) => labels.slice(i + 1).filter((b) => touch(a, b)).map((b) => `label ${a.key} / label ${b.key}`)),
    ...labels.flatMap((a) => bars.filter((b) => b.key !== a.key && touch(a, b)).map((b) => `label ${a.key} / bar ${b.key}`)),
    ...axis.flatMap((a, i) => axis.slice(i + 1).filter((b) => touch(a, b, AXIS_GAP)).map((b) => `axis ${a.key} [${Math.round(a.l)}-${Math.round(a.r)}] / ${b.key} [${Math.round(b.l)}-${Math.round(b.r)}]`)),
  ];
  expect(clashes).toEqual([]);
}

/** Back to the chart's top: a card opened before scrolls it (and the window) to itself. */
async function fromTop(timeline: Locator) {
  await timeline.evaluate((root) => {
    for (let e: Element | null = root; e; e = e.parentElement) e.scrollTop = 0;
    root.querySelector('.tl-scroll')!.scrollTop = 0;
  });
}

/** Pictures of every range at both desktop sizes (AGTY_T204_SHOTS=1). */
async function pictures(page: Page, timeline: Locator, scene: string) {
  for (const [w, h] of [
    [1440, 900],
    [1024, 700],
  ]) {
    await page.setViewportSize({ width: w, height: h });
    for (const span of ['1시간', '오늘']) {
      await timeline.getByRole('button', { name: span, exact: true }).click();
      await fromTop(timeline);
      await page.screenshot({ path: shot(`${scene}-${span === '1시간' ? 'hour' : 'today'}-${w}.png`) });
    }
  }
  await timeline.getByRole('button', { name: '1시간', exact: true }).click();
  await page.setViewportSize({ width: 1440, height: 900 });
}

test.describe('an hour', () => {
  test.use(options(HOUR, true));
  test('an hour of work reads apart, every run opens its card @area:jobs', async ({ page, standalone }) => {
    expect(standalone.port).not.toBe(18240);
    const timeline = await openTimeline(page);
    await expect(timeline.getByTestId('timeline-todo-card')).toContainText(QUESTION, { timeout: 30_000 });
    await expect(timeline.locator('[data-testid="timeline-bar"][data-state="running"]')).toHaveCount(2, { timeout: 15_000 });
    // Twelve runs, two still going, on five rows.
    await expect(timeline.getByTestId('timeline-say')).toContainText('12');
    expect(await timeline.getByTestId('timeline-row').evaluateAll((els) => els.map((e) => e.getAttribute('data-row')))).toEqual([
      'owner',
      'lead',
      'subagent',
      'codex',
      'job',
    ]);
    for (const [w, h] of [
      [1440, 900],
      [1024, 700],
    ]) {
      await page.setViewportSize({ width: w, height: h });
      await expectApart(timeline);
      // Every seeded run has its own element that takes the click (nothing drawn over it) and opens its card.
      const card = timeline.getByTestId('timeline-card');
      for (const run of HOUR.runs) {
        const bar = timeline.locator(`[data-testid="timeline-bar"][title="${run.label}"]`);
        await expect(bar).toHaveCount(1);
        await bar.click();
        await expect(card.getByTestId('timeline-card-title')).toHaveText(run.label);
        await card.getByRole('button', { name: '닫기' }).click();
        await expect(card).toHaveCount(0);
      }
    }
    await page.setViewportSize({ width: 1024, height: 700 });
    await fromTop(timeline);
    await page.screenshot({ path: shot('timeline-hour-1024.png') });
    await page.setViewportSize({ width: 1440, height: 900 });
    await fromTop(timeline);
    await page.screenshot({ path: shot('timeline-hour.png') });
    if (SHOTS) {
      await pictures(page, timeline, 'hour');
      await page.setViewportSize({ width: 390, height: 844 });
      await page.screenshot({ path: shot('hour-phone.png') });
      await page.setViewportSize({ width: 1440, height: 900 });
    }
    // The mock-up's second look: the failed check picked, its card under its row.
    await timeline.locator('[data-testid="timeline-bar"][title="배포 전 검사 1차"]').click();
    await expect(timeline.getByTestId('timeline-card')).toContainText('exit 3');
    await page.screenshot({ path: shot('timeline-hour-card.png') });
  });
});

test.describe('a day', () => {
  test.use(options(todayScene(), false));
  test('a day of work on the 오늘 range @area:jobs', async ({ page, standalone }) => {
    expect(standalone.port).not.toBe(18240);
    const timeline = await openTimeline(page);
    await timeline.getByRole('button', { name: '오늘', exact: true }).click();
    await expect(timeline.locator('[data-testid="timeline-bar"]').first()).toBeVisible({ timeout: 15_000 });
    await expectApart(timeline);
    await timeline.getByRole('button', { name: '1시간', exact: true }).click();
    await expectApart(timeline);
    if (SHOTS) await pictures(page, timeline, 'today');
    await timeline.getByRole('button', { name: '오늘', exact: true }).click();
    await page.screenshot({ path: shot('timeline-today.png') });
  });
});

test.describe('a fresh office', () => {
  test.use(options(null, false));
  test('nothing yet says so @area:jobs', async ({ page, standalone }) => {
    expect(standalone.port).not.toBe(18240);
    const timeline = await openTimeline(page);
    await expect(timeline.getByTestId('timeline-empty')).toBeVisible();
    if (SHOTS) await pictures(page, timeline, 'empty');
    await page.screenshot({ path: shot('timeline-empty.png') });
  });
});

/**
 * T-264: the 현황판 › 프로젝트 › 이슈 tab groups the issues by version or by calendar week (the owner's pick from
 * the T-262 mockups). The project's folder is a git repository with five version tags made at known times and
 * issues whose history places them (written as the HOME's tasks file before the daemon starts, so the history
 * survives): the picker's rows say in words what is left in each group, a press on a row shows that group's
 * cards, 버전 | 주 switches the way and the choice survives a reload. One issue's branch is inside an old release
 * although its review came later (the observed version wins over the estimate), another's branch is in no
 * release (다음 버전), and the open child of a done parent shows in its own status group. On a phone the same
 * picker is a list above the board.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import type { Locator, Page } from '@playwright/test';

import { configDirectory } from '../../../server/src/agent-tycoon/configPath';
import { findGit, gitEnv } from '../../../server/src/agent-tycoon/engine/git/gitRun';
import { EMPTY_GITCONFIG } from '../../../server/src/agent-tycoon/engine/git/testRepo';
import { DEV_WINDOW, openOfficeWindow } from '../../../server/src/agent-tycoon/testHome';
import { expect, PHONE, test } from '../../fixtures/standalone';

const OUT = path.join(__dirname, '../../../agent-tycoon/artifacts/t264');
const DAY = 86_400_000;
const NOW = Date.now();
/** This week's Monday, 00:00 local time (the browser runs on this machine's zone). */
const MONDAY = (() => {
  const d = new Date(NOW);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7)).getTime();
})();
const at = (ms: number) => new Date(ms).toISOString();

/** The releases: five tags, each `days` before this Monday. */
const RELEASES: Array<[string, number]> = [
  ['v0.1.0', 40],
  ['v0.2.0', 30],
  ['v0.3.0', 20],
  ['v0.4.0', 9],
  ['v0.5.0', 2],
];

interface Issue {
  id: string;
  title: string;
  status: 'todo' | 'doing' | 'blocked' | 'review' | 'done';
  /** When it moved to its status (review or done). */
  moved?: number;
  branch?: string;
  parentId?: string;
}
const ISSUES: Issue[] = [
  { id: 'T-1', title: 'Pricing page draft', status: 'todo' },
  { id: 'T-2', title: 'Checkout button', status: 'doing' },
  { id: 'T-3', title: 'Waiting for the deploy key', status: 'blocked' },
  // Its branch is in no release: 다음 버전, though its moment would estimate 0.5.0.
  {
    id: 'T-4',
    title: 'Receipt e-mail',
    status: 'review',
    moved: MONDAY - 5 * DAY,
    branch: 'feat/receipt',
  },
  // Its branch is inside 0.2.0, though its moment would estimate 0.5.0.
  {
    id: 'T-5',
    title: 'Cart badge',
    status: 'done',
    moved: MONDAY - 3 * DAY,
    branch: 'feat/cart-badge',
  },
  { id: 'T-6', title: 'Footer links', status: 'done', moved: MONDAY - 4 * DAY },
  { id: 'T-7', title: 'Search box', status: 'review', moved: MONDAY - 12 * DAY },
  { id: 'T-8', title: 'Login form', status: 'done', moved: MONDAY - 25 * DAY },
  { id: 'T-9', title: 'Project setup', status: 'done', moved: MONDAY - 45 * DAY },
  { id: 'T-12', title: 'Order history', status: 'done', moved: Math.max(MONDAY, NOW - 60_000) },
  // The open child of a done parent: shown in its own group (진행 중), not folded away under 끝남.
  { id: 'T-13', title: 'Order history paging', status: 'doing', parentId: 'T-12' },
];

/** The project's repository (identity in its own config, tags dated with GIT_COMMITTER_DATE) and its tasks file. */
function seed(home: string): void {
  const folder = path.join(home, 'work', 'shop');
  const git = (args: string[], ms?: number) =>
    execFileSync(findGit()!, args, {
      cwd: folder,
      env: gitEnv({
        ...process.env,
        HOME: home,
        GIT_CONFIG_GLOBAL: EMPTY_GITCONFIG,
        GIT_CONFIG_NOSYSTEM: '1',
        ...(ms !== undefined && { GIT_COMMITTER_DATE: at(ms) }),
      }),
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.name', 'Shop Test']);
  git(['config', 'user.email', 'shop-test@localhost']);
  for (const [tag, days] of RELEASES) {
    const when = MONDAY - days * DAY;
    git(['commit', '-q', '--allow-empty', '-m', `work before ${tag}`], when - 3_600_000);
    if (tag === 'v0.2.0') git(['branch', 'feat/cart-badge']);
    git(['tag', '-a', '-m', tag, tag], when);
  }
  git(['checkout', '-q', '-b', 'feat/receipt']);
  git(['commit', '-q', '--allow-empty', '-m', 'receipt'], MONDAY - 5 * DAY);
  git(['checkout', '-q', 'main']);
  const created = at(MONDAY - 60 * DAY);
  const tasks = ISSUES.map((i) => ({
    id: i.id,
    project: 'shop',
    title: i.title,
    status: i.status,
    source: 'reported',
    createdAt: created,
    updatedAt: at(i.moved ?? NOW - 3_600_000),
    history: [
      { at: created, by: 'cli', change: 'add' },
      ...(i.moved
        ? [{ at: at(i.moved), by: 'lead', change: `status doing → ${i.status}, note` }]
        : []),
    ],
    ...(i.branch && { branch: i.branch }),
    ...(i.parentId && { parentId: i.parentId }),
  }));
  fs.writeFileSync(path.join(configDirectory(home), 'tasks.json'), JSON.stringify({ v: 2, tasks }));
}

const shotAs = async (page: Page, name: string, clip?: Locator) => {
  fs.mkdirSync(OUT, { recursive: true });
  if (clip) await clip.screenshot({ path: path.join(OUT, name) });
  else await page.screenshot({ path: path.join(OUT, name) });
};

/** The rows' keys in order, and one row by key. */
const rowKeys = (picker: Locator) =>
  picker
    .getByTestId('issue-group')
    .evaluateAll((els) => els.map((e) => e.getAttribute('data-group')));
const row = (picker: Locator, key: string) =>
  picker.locator(`[data-testid="issue-group"][data-group="${key}"]`);
const card = (scope: Locator, id: string) =>
  scope.locator(`[data-testid="task-card"][data-task-id="${id}"]`);
const cardIds = (scope: Locator) =>
  scope
    .getByTestId('task-card')
    .evaluateAll((els) => els.map((e) => e.getAttribute('data-task-id')).sort());

/** 현황판 › 프로젝트 › 이슈 in the window at its usual size (or maximized). */
async function openIssues(page: Page, max = false): Promise<Locator> {
  const win = page.locator(DEV_WINDOW).first();
  // A reload restores the window as it was (maximized, the icon hidden behind it); otherwise open it.
  await win.or(page.locator('[data-hud-id="icon:office"] button')).first().waitFor();
  if (!(await win.isVisible())) await openOfficeWindow(page);
  const toggle = win.getByRole('button', { name: max ? '최대화' : '원래 크기', exact: true });
  if (await toggle.isVisible()) await toggle.click();
  const dev = win.getByRole('button', { name: '프로젝트', exact: true });
  if ((await dev.getAttribute('aria-pressed')) !== 'true') await dev.click();
  await win.getByRole('button', { name: '이슈', exact: true }).click();
  await expect(win.getByTestId('issue-groups')).toHaveAttribute('aria-busy', 'false', {
    timeout: 20_000,
  });
  return win;
}

// The same steps at device scale 1 and 1.25 (the owner's PC); the pictures of 1.25 end in -125.
for (const scale of [1, 1.25])
  test.describe(`desktop at scale ${scale}`, () => {
    test.use({
      viewport: { width: 1536, height: 864 },
      deviceScaleFactor: scale,
      standaloneOptions: { agents: [{ name: 'shop', running: false }], seed },
    });
    const shot = (page: Page, name: string) =>
      shotAs(page, scale === 1 ? name : name.replace('.png', '-125.png'));

    test(`the issues by version and by week: words per group, a press shows its cards, the way survives a reload (scale ${scale}) @area:board`, async ({
      page,
      standalone,
    }) => {
      test.slow();
      expect(standalone.port).not.toBe(18240);
      let win = await openIssues(page);
      const picker = win.getByTestId('issue-groups');
      const board = win.getByTestId('task-board');

      // Releases exist: the version view first, its switch on 버전, 다음 버전 picked.
      await expect(picker).toHaveAttribute('data-way', 'version');
      const way = picker.getByTestId('issue-groups-way');
      await expect(way.getByRole('button', { name: '버전', exact: true })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      expect(await rowKeys(picker)).toEqual([
        'next',
        'v:0.5.0',
        'v:0.4.0',
        'v:0.3.0',
        'older',
        'backlog',
      ]);
      await expect(row(picker, 'next')).toHaveAttribute('aria-pressed', 'true');
      await expect(row(picker, 'next').getByTestId('issue-group-words')).toHaveText(
        '확인 대기 1개 · 막힘 1개 · 하는 중 2개',
      );
      await expect(row(picker, 'v:0.5.0').getByTestId('issue-group-words')).toHaveText(
        '모두 확인했어요',
      );
      await expect(row(picker, 'v:0.4.0').getByTestId('issue-group-words')).toHaveText(
        '확인 대기 1개',
      );
      await expect(row(picker, 'older')).toContainText('이전 버전 2개');
      await expect(row(picker, 'older')).toContainText('0.2.0까지');
      await expect(row(picker, 'backlog')).toContainText('할 일 1개');
      // The open child of a done parent is in its own group (진행 중), the parent folded in 끝남.
      await expect(
        board
          .locator('[data-testid="task-group"][data-status="doing"]')
          .locator('[data-task-id="T-13"]'),
      ).toBeVisible();
      await expect(card(board, 'T-4')).toBeVisible(); // its branch is in no release
      expect(await cardIds(board)).toEqual(['T-13', 'T-2', 'T-3', 'T-4']); // 끝남 folded in a narrow window
      await shot(page, 'narrow-version.png');

      // A press on a row shows that group's cards.
      await row(picker, 'v:0.4.0').click();
      await expect(row(picker, 'v:0.4.0')).toHaveAttribute('aria-pressed', 'true');
      expect(await cardIds(board)).toEqual(['T-7']);
      await row(picker, 'older').click();
      await board.locator('[data-testid="task-group"][data-status="done"] button').first().click();
      await expect(card(board, 'T-5')).toBeVisible(); // its branch is inside 0.2.0
      expect(await cardIds(board)).toEqual(['T-5', 'T-9']);

      // 주: the week view, this week picked.
      await way.getByRole('button', { name: '주', exact: true }).click();
      await expect(picker).toHaveAttribute('data-way', 'week');
      expect(await rowKeys(picker)).toEqual(['w0', 'w1', 'w2', 'older', 'backlog']);
      await expect(row(picker, 'w0')).toHaveAttribute('aria-pressed', 'true');
      await expect(row(picker, 'w0')).toContainText('이번 주');
      await expect(row(picker, 'w0').getByTestId('issue-group-words')).toHaveText(
        '막힘 1개 · 하는 중 2개',
      );
      await expect(row(picker, 'w1')).toContainText('지난주');
      await expect(row(picker, 'w1').getByTestId('issue-group-words')).toHaveText('확인 대기 1개');
      await expect(row(picker, 'older')).toContainText('이전 2주');
      await expect(card(board, 'T-13')).toBeVisible();
      await shot(page, 'narrow-week.png');
      await row(picker, 'w1').click();
      await expect(card(board, 'T-4')).toBeVisible();

      // The way is remembered on this device; the rows start at this week again.
      await page.reload();
      win = await openIssues(page);
      await expect(win.getByTestId('issue-groups')).toHaveAttribute('data-way', 'week');
      await expect(row(win.getByTestId('issue-groups'), 'w0')).toHaveAttribute(
        'aria-pressed',
        'true',
      );

      // A wide window: one row of cards; both views.
      win = await openIssues(page, true);
      await expect(win.getByTestId('task-board')).toHaveAttribute('data-layout', /cols|side/);
      await shot(page, 'wide-week.png');
      await win
        .getByTestId('issue-groups-way')
        .getByRole('button', { name: '버전', exact: true })
        .click();
      await expect(win.getByTestId('issue-groups')).toHaveAttribute('data-way', 'version');
      await expect(card(win, 'T-13')).toBeVisible();
      await shot(page, 'wide-version.png');

      // 픽셀 감성, the narrow window.
      await page.evaluate(() => localStorage.setItem('agty.ui-theme', 'pixel'));
      await page.reload();
      await expect(page.locator('html')).toHaveAttribute('data-ui-theme', 'pixel');
      win = await openIssues(page, false);
      await expect(win.getByTestId('issue-groups')).toHaveAttribute('data-way', 'version');
      if (scale === 1) await shotAs(page, 'narrow-version-pixel.png');
    });
  });

test.describe('phone', () => {
  test.use({
    ...PHONE,
    deviceScaleFactor: 2,
    standaloneOptions: { agents: [{ name: 'shop', running: false }], seed },
  });

  test('the picker is a list above the board on a phone; a tap shows that group @area:mobile', async ({
    page,
    standalone,
  }) => {
    expect(standalone.port).not.toBe(18240);
    await page.locator('[data-dock="board"]').tap();
    await page.getByRole('button', { name: '프로젝트', exact: true }).first().tap();
    await page.getByRole('button', { name: '이슈', exact: true }).first().tap();
    const picker = page.getByTestId('issue-groups');
    await expect(picker).toHaveAttribute('data-way', 'version', { timeout: 20_000 });
    await expect(row(picker, 'next')).toHaveAttribute('aria-pressed', 'true');
    await expect(card(page.getByTestId('task-board'), 'T-13')).toBeVisible();
    await shotAs(page, 'phone-version.png');
    await row(picker, 'v:0.4.0').tap();
    expect(await cardIds(page.getByTestId('task-board'))).toEqual(['T-7']);
    await picker
      .getByTestId('issue-groups-way')
      .getByRole('button', { name: '주', exact: true })
      .tap();
    await expect(picker).toHaveAttribute('data-way', 'week');
    await expect(row(picker, 'w0')).toHaveAttribute('aria-pressed', 'true');
    await shotAs(page, 'phone-week.png');
  });
});

/**
 * T-182: the 현황판's 차례대로 확인하기. Two issues wait in 검토 (state made with `agty` and git before the
 * page looks): the first has a written check (device, steps, expected result, what was wrong and what
 * changed, two pictures) and a worktree branch git does not see merged, so its card says confirming also
 * merges it; it is confirmed and leaves the queue as done. The second has nothing written: its slots show
 * their quiet fallbacks and no merge sentence; 아직 이상해요 with one line puts it back to doing with that
 * line as its note and sends the project's Lead a message from the owner. On a phone the answers stay in a
 * bar above the dock while the card and the queue scroll. T-250: 아직 이상해요 can carry a picture: it goes up
 * with the answer (a failed upload sends and changes nothing and says why on its chip), rides the issue's note and
 * the Lead's message as `[첨부]` lines, and the card shows it back as a chip, never as a raw path. T-256: any row of
 * the list opens its issue (the card moves on from where it is), what he typed under 아직 이상해요 survives a look at
 * another issue, a row put off with 나중에 comes back, and on a phone the card's top is brought into view. T-260: a
 * picture under 고쳐졌다면 이렇게 보여요 is a button that opens the messenger's viewer on it (before and after one step
 * apart, the title says which), Esc closes it with the card untouched and the focus back on the picture, and on a phone
 * a tap opens it.
 */
import fs from 'node:fs';
import path from 'node:path';

import type { Locator, Page } from '@playwright/test';

import { makeTempRepo } from '../../../server/src/agent-tycoon/engine/git/testRepo';
import { REPO_ROOT } from '../../../server/src/agent-tycoon/testHome';
import { expect, PHONE, test } from '../../fixtures/standalone';
import { openConversation } from '../../helpers/messenger';
import { ringOf } from '../../helpers/office';
import type { StandaloneSession } from '../../helpers/standalone';

const FIRST = '설정의 모델 목록';
const SECOND = '긴 답이 4000자에서 잘림';
const THIRD = '공지를 누가 받았는지';
const BLOCKED = '배포 열쇠를 기다려요';
const ONGOING = '설정 저장 버튼';
const LINE = '아직도 3999자에서 끊겨요';
const shot = (name: string) => test.info().outputPath(name);
/** A press on a card in its first moment is ignored on purpose (CONFIRM_PRESS_GUARD_MS, 600): wait past it. */
const GUARD_MS = 700;
/** Two pictures for the check, as a lead would leave them in the project (any two PNGs of the repository). */
const PICTURES = ['agent-tycoon/artifacts/art-floor/05-floors-phone.png', 'agent-tycoon/artifacts/art-floor/04-floors-phone-open.png'];

const ARTIFACTS = path.join(__dirname, '../../../agent-tycoon/artifacts/t250');
const ARTIFACTS_PICK = path.join(__dirname, '../../../agent-tycoon/artifacts/t256');
const ARTIFACTS_ZOOM = path.join(__dirname, '../../../agent-tycoon/artifacts/t260');
const copyShots = (names: string[], dir = ARTIFACTS) => {
  fs.mkdirSync(dir, { recursive: true });
  for (const name of names) fs.copyFileSync(shot(name), path.join(dir, name));
};
const PICTURE = { name: 'screen.png', mimeType: 'image/png', buffer: () => fs.readFileSync(path.join(REPO_ROOT, PICTURES[0])) };
const EARLIER = '잘리던 곳을 고쳤어요';
/** His line, then the file line (path, type, size) the messenger writes, then the older note. */
const NOTE_WITH_FILE = new RegExp(`^\\[사장님 확인 · [^\\]]+\\] ${LINE}\n\\[첨부\\] /\\S+screen\\.png \\(image/png, \\d+ KB\\)\n\n${EARLIER}$`);

/** The 현황판's 차례대로 확인하기 from the HUD (the window may be closed or showing another tab). */
async function startConfirm(page: Page, count: number): Promise<{ win: Locator; flow: Locator; card: Locator }> {
  const win = page.locator('[data-hud-window="office"]');
  // After a reload the window may already be open and maximized (the HUD keeps both).
  await win.waitFor({ state: 'visible', timeout: 5_000 }).catch(() => undefined);
  if (!(await win.isVisible())) await page.locator('[data-hud-id="icon:office"]').getByRole('button').click();
  await expect(win).toBeVisible();
  const maximize = win.getByRole('button', { name: '최대화', exact: true });
  if (await maximize.count()) await maximize.click();
  await win.getByRole('button', { name: '요약', exact: true }).click();
  const entry = win.getByTestId('confirm-entry');
  await expect(entry).toHaveAttribute('data-count', String(count), { timeout: 15_000 });
  await entry.getByTestId('confirm-start').click();
  const flow = win.getByTestId('confirm-flow');
  return { win, flow, card: flow.getByTestId('confirm-card') };
}

async function agty(standalone: StandaloneSession, args: string[]) {
  const r = await standalone.agty(args);
  expect(r.code, `agty ${args.join(' ')}: ${r.stdout}${r.stderr}`).toBe(0);
  return r.json as Record<string, any>;
}

/** The pictures under `<folder>/shots/` (before, after). */
function leavePictures(folder: string): void {
  fs.mkdirSync(path.join(folder, 'shots'), { recursive: true });
  fs.copyFileSync(path.join(REPO_ROOT, PICTURES[0]), path.join(folder, 'shots/before.png'));
  fs.copyFileSync(path.join(REPO_ROOT, PICTURES[1]), path.join(folder, 'shots/after.png'));
}

/** An issue in review with a written check and its two pictures (T-260), and the card on screen at it. */
async function startPictureCard(standalone: StandaloneSession) {
  leavePictures(standalone.agentFolder('shop'));
  await agty(standalone, ['task', 'add', FIRST, '--project', 'shop', '--status', 'doing']);
  await agty(standalone, [
    'task', 'update', 'T-1',
    '--status', 'review',
    '--check-device', 'pc',
    '--check-step', '설정을 열어요',
    '--check-expect', '모델 목록이 보이면 고쳐진 거예요',
    '--check-problem', '설정에서 고를 수 있는 모델이 보이지 않았어요.',
    '--check-change', '설정 화면이 엔진에게 모델 목록을 받아 보여 줘요.',
    '--check-before', 'shots/before.png',
    '--check-after', 'shots/after.png',
  ]);
}

/** Both pictures loaded in the card (a picture is a button only once its URL has come). */
async function pictureButtons(card: Locator) {
  const look = card.getByTestId('confirm-look');
  await expect(look.locator('button img')).toHaveCount(2, { timeout: 15_000 });
  await expect
    .poll(() => look.locator('img').evaluateAll((imgs) => imgs.every((i) => (i as HTMLImageElement).naturalWidth > 0)))
    .toBe(true);
  return { before: look.getByTestId('confirm-zoom-before'), after: look.getByTestId('confirm-zoom-after') };
}

test.describe('desktop', () => {
  test.use({ viewport: { width: 1440, height: 900 }, standaloneOptions: { agents: [{ name: 'shop' }] } });

  test('issues in review are confirmed one at a time; still wrong goes back to the lead @area:board', async ({
    page,
    standalone,
  }) => {
    test.slow();
    const repo = makeTempRepo();
    try {
      // The Lead's folder as a repository with one commit on main.
      const folder = standalone.agentFolder('shop');
      repo.git(['init', '-q', '-b', 'main'], folder);
      repo.git(['commit', '-q', '--allow-empty', '-m', 'init'], folder);
      repo.git(['branch', 'dev'], folder); // not protected: a Task worktree on it merges by itself when done
      leavePictures(folder);
      /** Task `id`'s worktree (from `base`) with one commit of `file`. */
      const worktreeWithCommit = async (id: string, file: string, base?: string) => {
        const made = await agty(standalone, ['worktree', 'new', '--task', id, ...(base ? ['--base', base] : [])]);
        expect(made.path, 'the worktree folder').toBeTruthy();
        fs.writeFileSync(path.join(made.path, file), `${id}\n`);
        repo.git(['add', '-A'], made.path);
        repo.git(['commit', '-q', '-m', `feat: ${id}`], made.path);
      };

      await agty(standalone, ['task', 'add', FIRST, '--project', 'shop', '--status', 'doing', '--detail', '설정 화면에 모델 목록을 넣었어요']);
      await agty(standalone, [
        'task', 'update', 'T-1',
        '--check-device', 'pc',
        '--check-step', '설정을 열어요',
        '--check-step', '모델 칸을 눌러요',
        '--check-expect', '모델 목록이 보이면 고쳐진 거예요',
        '--check-minutes', '1',
        '--check-problem', '설정에서 고를 수 있는 모델이 보이지 않았어요.',
        '--check-change', '설정 화면이 엔진에게 모델 목록을 받아 보여 줘요.',
        '--check-before', 'shots/before.png',
        '--check-after', 'shots/after.png',
      ]);
      // T-1's worktree is on main (protected): confirming does not merge it.
      await worktreeWithCommit('T-1', 'models.ts');
      await agty(standalone, ['task', 'update', 'T-1', '--status', 'review', '--tests-passed', 'yes']);
      await agty(standalone, ['task', 'add', SECOND, '--project', 'shop', '--status', 'doing']);
      await agty(standalone, ['task', 'update', 'T-2', '--status', 'review', '--note', '잘리던 곳을 고쳤어요']);
      // T-3's worktree is on dev: confirming merges it.
      await agty(standalone, ['task', 'add', THIRD, '--project', 'shop', '--status', 'doing', '--check-device', 'pc']);
      await worktreeWithCommit('T-3', 'notice.ts', 'dev');
      await agty(standalone, ['task', 'update', 'T-3', '--status', 'review']);
      await agty(standalone, ['task', 'add', BLOCKED, '--project', 'shop', '--status', 'blocked']);
      await agty(standalone, ['task', 'add', ONGOING, '--project', 'shop', '--status', 'doing']);

      // The 자동 복구 turn first: a message sent before idle only queues.
      await expect(await ringOf(page, 'shop')).toHaveAttribute('data-ring', 'idle', { timeout: 45_000 });

      await page.locator('[data-hud-id="icon:office"]').getByRole('button').click();
      const win = page.locator('[data-hud-window="office"]');
      await win.getByRole('button', { name: '최대화', exact: true }).click();
      await win.getByRole('button', { name: '요약', exact: true }).click();
      const entry = win.getByTestId('confirm-entry');
      await expect(entry).toHaveAttribute('data-count', '3', { timeout: 15_000 });

      // T-208 (T-212: the project row's issue chip): an issue in progress opens that issue's card, and 막힌 이슈
      // the board at its blocked column.
      const body = win.getByTestId('workbench-body');
      await win.locator('[data-testid="summary-issue"][data-task="T-5"]').click();
      await expect(body).toHaveAttribute('data-tab', 'tasks');
      await expect(body.locator('[data-testid="task-card"][data-task-id="T-5"] button[aria-expanded="true"]')).toBeVisible();
      await win.getByRole('button', { name: '요약', exact: true }).click();
      await win.locator('[data-testid="board-kpi"][data-kpi="blocked"]').click();
      await expect(body.locator('[data-testid="task-group"][data-status="blocked"]')).toContainText(BLOCKED);
      await win.getByRole('button', { name: '요약', exact: true }).click();

      await entry.getByTestId('confirm-start').click();

      // The first card: what was written, the facts with their source, and that confirming will not merge.
      const flow = win.getByTestId('confirm-flow');
      const card = flow.getByTestId('confirm-card');
      await expect(card).toHaveAttribute('data-task', 'T-1');
      await expect(flow.getByTestId('confirm-count')).toHaveText('확인 1 / 3');
      await expect(card.getByTestId('confirm-problem')).toContainText('보이지 않았어요');
      await expect(card.getByTestId('confirm-change')).toContainText('목록을 받아');
      await expect(card.getByTestId('confirm-steps')).toContainText('모델 칸을 눌러요');
      await expect(card.getByTestId('confirm-expect')).toContainText('모델 목록이 보이면');
      await expect(card.getByTestId('confirm-look')).toHaveAttribute('data-pictures', '2');
      await expect(card.getByTestId('confirm-look').locator('img')).toHaveCount(2, { timeout: 15_000 });
      await expect(card.getByTestId('confirm-tests')).toContainText('통과');
      await expect(card.getByTestId('confirm-branch')).toHaveAttribute('data-merged', 'false', { timeout: 30_000 });
      await expect(card.getByTestId('confirm-merge')).toHaveAttribute('data-merge', 'manual');
      await expect(card.getByTestId('confirm-merge')).toContainText('머지되지 않아요');
      await expect(card.getByTestId('confirm-yes')).toHaveText('확인했어요');
      await expect(flow.getByTestId('confirm-queue-row')).toHaveCount(3);
      // The pictures have loaded before the picture is taken.
      await expect
        .poll(() => card.getByTestId('confirm-look').locator('img').evaluateAll((imgs) => imgs.every((i) => (i as HTMLImageElement).naturalWidth > 0)))
        .toBe(true);
      await page.screenshot({ path: shot('confirm-desktop.png') });

      // A double click confirms the issue on screen only: the next card (T-3, with a worktree) stays in review.
      // The guard reads the page's Date.now(), so the page's clock is held still across the presses: T-1's
      // card is then well past its first moment, T-3's appears at that same instant and stays in it however
      // long this machine takes in between (real time and the timers keep running; only Date.now() stops).
      const mainBefore = repo.git(['rev-parse', 'main'], folder).trim();
      const still = Date.now() + 2 * GUARD_MS;
      await page.clock.setFixedTime(still);
      await card.getByTestId('confirm-yes').dblclick();
      await expect(card).toHaveAttribute('data-task', 'T-3');
      await expect.poll(async () => (await agty(standalone, ['task', 'show', 'T-1'])).task?.status).toBe('done');
      // A slower double tap: the second press lands on the new card in its first moment and is ignored.
      await card.getByTestId('confirm-yes').click();
      await expect(flow.getByTestId('confirm-count')).toHaveText('확인 2 / 3');
      expect((await agty(standalone, ['task', 'show', 'T-3'])).task?.status).toBe('review');
      expect(repo.git(['rev-parse', 'main'], folder).trim()).toBe(mainBefore);
      // Time runs again (setSystemTime clears the fixed time), from no earlier than the held instant.
      await page.clock.setSystemTime(Math.max(Date.now(), still));

      // T-3: its branch merges by itself when done, and the card and the button say so.
      await expect(card.getByTestId('confirm-merge')).toHaveAttribute('data-merge', 'auto', { timeout: 30_000 });
      await expect(card.getByTestId('confirm-merge')).toContainText('dev에 머지해요');
      await expect(card.getByTestId('confirm-yes')).toHaveText(/머지도 해요/);
      await page.waitForTimeout(GUARD_MS);
      await card.getByTestId('confirm-yes').click();
      await expect.poll(() => repo.git(['ls-tree', '--name-only', 'dev'], folder), { timeout: 30_000 }).toContain('notice.ts');

      // The last card: nothing written, so each slot says so; no worktree, so no merge sentence.
      await expect(card).toHaveAttribute('data-task', 'T-2');
      await expect(flow.getByTestId('confirm-count')).toHaveText('확인 3 / 3');
      await expect(flow.locator('[data-testid="confirm-queue-row"][data-task="T-1"]')).toHaveAttribute('data-mark', 'done');
      await expect(card.getByTestId('confirm-branch')).toHaveAttribute('data-merged', 'none', { timeout: 30_000 });
      await expect(card.getByTestId('confirm-merge')).toHaveCount(0);
      await expect(card.getByTestId('confirm-yes')).toHaveText('확인했어요');
      await expect(card.getByTestId('confirm-problem')).toHaveAttribute('data-written', 'no');
      await expect(card.getByTestId('confirm-steps')).toHaveAttribute('data-written', 'no');
      await expect(card.getByTestId('confirm-look')).toHaveAttribute('data-pictures', '0');
      await expect(card.getByTestId('confirm-note')).toContainText('잘리던 곳을 고쳤어요');

      await card.getByTestId('confirm-no').click();
      await card.getByRole('textbox', { name: '무엇이 이상한가요' }).fill(LINE);
      await page.waitForTimeout(GUARD_MS);
      await card.getByRole('button', { name: '보내기', exact: true }).click();
      await expect(flow.getByTestId('confirm-finished')).toBeVisible();
      await expect
        .poll(async () => {
          const t = (await agty(standalone, ['task', 'show', 'T-2'])).task;
          return [t?.status, String(t?.history?.at(-1)?.by).startsWith('gui:')];
        })
        .toEqual(['doing', true]);
      // His line, stamped, in front of the lead's earlier note, which is still there.
      const note = String((await agty(standalone, ['task', 'show', 'T-2'])).task?.note);
      expect(note).toMatch(new RegExp(`^\\[사장님 확인 · [^\\]]+\\] ${LINE}\\n\\n잘리던 곳을 고쳤어요$`));

      // The Lead got it as the owner's own message, naming the issue (the maximized 현황판 covers the dock).
      await win.getByRole('button', { name: '현황판 닫기' }).click();
      const conv = await openConversation(page, 'shop');
      const sent = conv.locator('[data-from="boss"]', { hasText: LINE }).first();
      await expect(sent).toBeVisible({ timeout: 15_000 });
      await expect(sent).toContainText('T-2');
      // Only his words and the id: the title an agent wrote does not travel as the owner's message.
      await expect(sent).not.toContainText(SECOND);
    } finally {
      repo.cleanup();
    }
  });

  test('a row of the list opens its issue: the card moves on from there, his line survives, a put-off row comes back @area:board', async ({
    page,
    standalone,
  }) => {
    test.slow();
    // Five issues for the phone and one for the PC: the phone group holds the card, so it shows all five rows.
    for (let i = 1; i <= 6; i++) {
      // Through doing, as a Lead does: the move into review is what the list's order is read from.
      await agty(standalone, ['task', 'add', `확인할 일 ${i}`, '--project', 'shop', '--status', 'doing', '--check-device', i <= 5 ? 'phone' : 'pc']);
      await agty(standalone, ['task', 'update', `T-${i}`, '--status', 'review']);
    }
    await expect(await ringOf(page, 'shop')).toHaveAttribute('data-ring', 'idle', { timeout: 45_000 });
    const { flow, card } = await startConfirm(page, 6);
    const row = (id: string) => flow.locator(`[data-testid="confirm-queue-row"][data-task="${id}"]`);
    const phoneRows = flow.locator('[data-testid="confirm-queue"] section[data-device="phone"] [data-testid="confirm-queue-row"]');
    await expect(card).toHaveAttribute('data-task', 'T-1');
    await expect(row('T-1')).toHaveAttribute('aria-current', 'true');
    await expect(phoneRows).toHaveCount(5);

    // A row further down opens its issue; the head reads its place; the first row waits again.
    await row('T-4').click();
    await expect(card).toHaveAttribute('data-task', 'T-4');
    await expect(flow.getByTestId('confirm-count')).toHaveText('확인 4 / 6');
    await expect(row('T-4')).toHaveAttribute('data-mark', 'now');
    await expect(row('T-4')).toHaveAttribute('aria-current', 'true');
    await expect(row('T-1')).toHaveAttribute('data-mark', 'waiting');
    await expect(row('T-1')).not.toHaveAttribute('aria-current', 'true');
    await expect(phoneRows).toHaveCount(5);

    // His line and a file under 아직 이상해요 are still there when he comes back, with the line unfolded.
    await card.getByTestId('confirm-no').click();
    await card.getByRole('textbox', { name: '무엇이 이상한가요' }).fill(LINE);
    await card.getByTestId('confirm-file').setInputFiles({ ...PICTURE, buffer: PICTURE.buffer() });
    await expect(card.getByTestId('confirm-chips')).toContainText('screen.png');
    await row('T-6').click();
    await expect(card).toHaveAttribute('data-task', 'T-6');
    await expect(card.getByRole('textbox', { name: '무엇이 이상한가요' })).toHaveCount(0);
    await expect(phoneRows).toHaveCount(5);
    await row('T-4').click();
    await expect(card).toHaveAttribute('data-task', 'T-4');
    await expect(card.getByRole('textbox', { name: '무엇이 이상한가요' })).toHaveValue(LINE);
    await expect(card.getByTestId('confirm-chips')).toContainText('screen.png');

    // Confirming it moves the card to the next waiting issue after it.
    await page.waitForTimeout(GUARD_MS);
    await card.getByTestId('confirm-yes').click();
    await expect(card).toHaveAttribute('data-task', 'T-5');
    await expect(flow.getByTestId('confirm-count')).toHaveText('확인 5 / 6');
    await expect.poll(async () => (await agty(standalone, ['task', 'show', 'T-4'])).task?.status).toBe('done');
    await expect(row('T-4')).toHaveAttribute('data-mark', 'done');
    expect(await row('T-4').evaluate((el) => el.tagName)).not.toBe('BUTTON');

    // Put off with 나중에: the card goes on (wrapping round to the top), the row is marked, and pressing it brings the issue back.
    await page.waitForTimeout(GUARD_MS);
    await card.getByTestId('confirm-later').click();
    await expect(card).toHaveAttribute('data-task', 'T-6');
    await expect(row('T-5')).toHaveAttribute('data-mark', 'later');
    await row('T-5').click();
    await expect(card).toHaveAttribute('data-task', 'T-5');
    await expect(row('T-5')).toHaveAttribute('data-mark', 'now');
    await page.waitForTimeout(GUARD_MS);
    await card.getByTestId('confirm-yes').click();
    await expect.poll(async () => (await agty(standalone, ['task', 'show', 'T-5'])).task?.status).toBe('done');
    await expect(card).toHaveAttribute('data-task', 'T-6');

    // A double click on a row ends on that row's issue; the list did not move under the pointer.
    await row('T-2').dblclick();
    await expect(card).toHaveAttribute('data-task', 'T-2');
    await expect(row('T-2')).toHaveAttribute('data-mark', 'now');
    await expect(phoneRows).toHaveCount(5);
    await flow.getByTestId('confirm-queue').scrollIntoViewIfNeeded();
    await page.screenshot({ path: shot('desktop-picked.png') });
    copyShots(['desktop-picked.png'], ARTIFACTS_PICK);
  });

  test('a pick in a list taller than the window keeps his place: the list scrolls on its own beside the card @area:board', async ({
    page,
    standalone,
  }) => {
    test.slow();
    for (let i = 1; i <= 16; i++) {
      await agty(standalone, ['task', 'add', `긴 목록의 일 ${i}`, '--project', 'shop', '--status', 'doing', '--check-device', 'phone']);
      await agty(standalone, ['task', 'update', `T-${i}`, '--status', 'review']);
    }
    await page.setViewportSize({ width: 1440, height: 640 });
    const { win, flow, card } = await startConfirm(page, 16);
    await expect(card).toHaveAttribute('data-task', 'T-1');
    const queue = flow.getByTestId('confirm-queue');
    const rows = queue.locator('.cf-qb');
    const row = (id: string) => flow.locator(`[data-testid="confirm-queue-row"][data-task="${id}"]`);
    // The list is taller than the window: it scrolls inside itself.
    expect(await rows.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
    // The body scrolls too (the card is taller than what is left of the window): the list stays in view while it does.
    const scrolled = await flow.evaluate((el) => {
      for (let up = el.parentElement; up; up = up.parentElement)
        if (/auto|scroll/.test(getComputedStyle(up).overflowY)) {
          up.scrollTop = up.scrollHeight;
          return up.scrollTop;
        }
      return 0;
    });
    expect(scrolled).toBeGreaterThan(0);
    await expect(queue).toBeInViewport({ ratio: 0.98 });
    await rows.evaluate((el) => (el.scrollTop = el.scrollHeight));
    const place = async (id: string) => (await row(id).boundingBox())!.y;

    // The last row: it opens its issue where it stands, and the card shows from its top.
    const before = await place('T-16');
    await row('T-16').click();
    await expect(card).toHaveAttribute('data-task', 'T-16');
    await expect(row('T-16')).toHaveAttribute('data-mark', 'now');
    await expect(row('T-16')).toBeInViewport();
    expect(Math.abs((await place('T-16')) - before)).toBeLessThanOrEqual(1);
    await expect(card.locator('h2')).toBeInViewport();
    await expect(queue.locator('.cf-ph')).toBeInViewport();

    // Another row near it, without scrolling again.
    const near = await place('T-15');
    await row('T-15').click();
    await expect(card).toHaveAttribute('data-task', 'T-15');
    expect(Math.abs((await place('T-15')) - near)).toBeLessThanOrEqual(1);
    await expect(card.locator('h2')).toBeInViewport();
    await expect(win).toBeVisible();
    await page.screenshot({ path: shot('desktop-long-list.png') });
    copyShots(['desktop-long-list.png'], ARTIFACTS_PICK);
  });

  test('still wrong with a picture: it goes up with the answer, rides the note and the lead, and reads back as a chip @area:board', async ({
    page,
    standalone,
  }) => {
    test.slow();
    await agty(standalone, ['task', 'add', FIRST, '--project', 'shop', '--status', 'doing']);
    await agty(standalone, ['task', 'update', 'T-1', '--status', 'review', '--note', EARLIER]);
    await expect(await ringOf(page, 'shop')).toHaveAttribute('data-ring', 'idle', { timeout: 45_000 });
    const { win, flow, card } = await startConfirm(page, 1);
    await expect(card).toHaveAttribute('data-task', 'T-1');

    await card.getByTestId('confirm-no').click();
    const input = card.getByRole('textbox', { name: '무엇이 이상한가요' });
    await input.fill(LINE);
    const chips = card.getByTestId('confirm-chips');
    // A picture pasted into the line (as a browser delivers it) becomes a chip under the composer's pasted-image name
    // and types nothing; its ✕ takes it away again.
    await input.evaluate((el) => {
      const data = new DataTransfer();
      data.items.add(new File(['x'], 'image.png', { type: 'image/png' }));
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    });
    await expect(chips.locator('.msg-chip')).toHaveCount(1);
    await expect(chips).toContainText(/붙여넣은-이미지-\d+\.png/);
    await expect(input).toHaveValue(LINE);
    await chips.getByRole('button', { name: /첨부 제거$/ }).click();
    await expect(chips).toHaveCount(0);
    await card.getByTestId('confirm-file').setInputFiles({ ...PICTURE, buffer: PICTURE.buffer() });
    await expect(chips).toContainText('screen.png');
    await expect(chips.locator('img')).toBeVisible();
    await page.screenshot({ path: shot('t250-form-desktop.png') });

    // The upload fails: nothing is sent or changed, and the chip says why.
    await page.route('**/agty/attach/**', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{}' }));
    await page.waitForTimeout(GUARD_MS);
    await card.getByTestId('confirm-send').click();
    await expect(chips.getByRole('alert')).toContainText('500');
    await expect(card.getByTestId('confirm-send')).toBeEnabled();
    await expect(flow.getByTestId('confirm-finished')).toHaveCount(0);
    const held = (await agty(standalone, ['task', 'show', 'T-1'])).task;
    expect([held?.status, held?.note]).toEqual(['review', EARLIER]);
    await page.screenshot({ path: shot('t250-form-failed-desktop.png') });

    // Try again with the daemon reachable: one answer, with the file.
    await page.unroute('**/agty/attach/**');
    await card.getByTestId('confirm-send').click();
    await expect(flow.getByTestId('confirm-finished')).toBeVisible({ timeout: 30_000 });
    await expect
      .poll(async () => {
        const t = (await agty(standalone, ['task', 'show', 'T-1'])).task;
        return [t?.status, NOTE_WITH_FILE.test(String(t?.note))];
      })
      .toEqual(['doing', true]);

    // The Lead got his words and the picture as an attachment, and nothing an agent wrote.
    await win.getByRole('button', { name: '현황판 닫기' }).click();
    const conv = await openConversation(page, 'shop');
    const sent = conv.locator('[data-from="boss"]', { hasText: LINE }).first();
    await expect(sent).toBeVisible({ timeout: 15_000 });
    await expect(sent).toContainText('T-1');
    await expect(sent.locator('img')).toHaveCount(1, { timeout: 15_000 });
    await expect(sent).not.toContainText('agty-inbox');
    await expect(sent).not.toContainText(FIRST);

    // The issue is waiting again: its card shows the note with the picture as a chip, never as a path.
    await agty(standalone, ['task', 'update', 'T-1', '--status', 'review']);
    await page.reload();
    const again = await startConfirm(page, 1);
    const noteSlot = again.card.getByTestId('confirm-note');
    await expect(noteSlot).toContainText(EARLIER);
    await expect(noteSlot.locator('img')).toHaveCount(1);
    await expect.poll(() => noteSlot.locator('img').evaluate((i) => (i as HTMLImageElement).naturalWidth > 0)).toBe(true);
    await expect(noteSlot).not.toContainText('agty-inbox');
    await expect(noteSlot).not.toContainText('첨부');
    await again.card.scrollIntoViewIfNeeded();
    await page.screenshot({ path: shot('t250-note-desktop.png') });

    // The same in 픽셀 감성.
    await page.evaluate(() => localStorage.setItem('agty.ui-theme', 'pixel'));
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-ui-theme', 'pixel');
    const pixel = await startConfirm(page, 1);
    await pixel.card.getByTestId('confirm-no').click();
    await pixel.card.getByTestId('confirm-file').setInputFiles({ ...PICTURE, buffer: PICTURE.buffer() });
    await expect(pixel.card.getByTestId('confirm-chips')).toContainText('screen.png');
    await expect(pixel.card.getByTestId('confirm-note').locator('img')).toHaveCount(1);
    await pixel.card.getByTestId('confirm-chips').scrollIntoViewIfNeeded();
    await page.screenshot({ path: shot('t250-form-pixel.png') });
    await page.evaluate(() => localStorage.setItem('agty.ui-theme', 'modern'));
    copyShots(['t250-form-desktop.png', 't250-form-failed-desktop.png', 't250-note-desktop.png', 't250-form-pixel.png']);
  });
  test('a picture of the check opens large in the viewer: before and after a step apart, Esc gives the card back @area:board', async ({ page, standalone }) => {
    await startPictureCard(standalone);
    const { card } = await startConfirm(page, 1);
    const { before, after } = await pictureButtons(card);
    await expect(after).toHaveAccessibleName('고친 뒤 그림 크게 보기');
    await expect(after).toHaveCSS('cursor', 'zoom-in');
    await page.screenshot({ path: shot('desktop-card.png') });

    // Keyboard first: Tab reaches the picture, Enter opens it.
    await before.focus();
    await page.keyboard.press('Enter');
    const viewer = page.getByTestId('attach-viewer');
    await expect(viewer).toBeVisible();
    await expect(viewer.locator('.attach-title-name')).toContainText('고치기 전 · before.png');
    await page.keyboard.press('Escape');
    await expect(viewer).toHaveCount(0);
    await expect(before).toBeFocused();

    // A press on the after picture shows it; next is the other one; Esc closes and the card is still there.
    await after.click();
    await expect(viewer).toBeVisible();
    await expect(viewer.locator('.attach-title-name')).toContainText('고친 뒤 · after.png');
    // The card's pictures have no known size: the title says only where it is in the pair.
    await expect(viewer.locator('.attach-title-meta')).toHaveText('2 / 2');
    await expect(viewer.getByTestId('attach-img')).toHaveAttribute('src', /.+/);
    await expect.poll(() => viewer.getByTestId('attach-img').evaluate((i) => (i as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    await viewer.getByTestId('attach-zoom-in').click();
    await expect(viewer.getByTestId('attach-zoom')).not.toHaveText('100%');
    await page.screenshot({ path: shot('desktop-viewer.png') });
    await viewer.getByTestId('attach-prev').click();
    await expect(viewer.locator('.attach-title-name')).toContainText('고치기 전 · before.png');
    await viewer.getByTestId('attach-next').click();
    await expect(viewer.locator('.attach-title-name')).toContainText('고친 뒤 · after.png');
    // The card's own buttons are behind the viewer: Enter does not answer the issue.
    await page.keyboard.press('Escape');
    await expect(viewer).toHaveCount(0);
    await expect(card).toHaveAttribute('data-task', 'T-1');
    await expect(after).toBeFocused();
    expect((await agty(standalone, ['task', 'show', 'T-1'])).task?.status).toBe('review');
    copyShots(['desktop-card.png', 'desktop-viewer.png'], ARTIFACTS_ZOOM);
  });
});

test.describe('desktop at 125%', () => {
  test.use({ viewport: { width: 1152, height: 720 }, deviceScaleFactor: 1.25, standaloneOptions: { agents: [{ name: 'shop', running: false }] } });

  test('the viewer on the owner\'s scaled screen @area:board', async ({ page, standalone }) => {
    await startPictureCard(standalone);
    const { card } = await startConfirm(page, 1);
    const { after } = await pictureButtons(card);
    await after.click();
    const viewer = page.getByTestId('attach-viewer');
    await expect(viewer).toBeVisible();
    await expect.poll(() => viewer.getByTestId('attach-img').evaluate((i) => (i as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    await page.screenshot({ path: shot('desktop-viewer-125.png') });
    copyShots(['desktop-viewer-125.png'], ARTIFACTS_ZOOM);
  });
});

test.describe('phone', () => {
  test.use({ ...PHONE, standaloneOptions: { agents: [{ name: 'shop', running: false }] } });

  test('on a phone the answers stay above the dock while the card and the queue scroll @area:board', async ({ page, standalone }) => {
    leavePictures(standalone.agentFolder('shop'));
    await agty(standalone, ['task', 'add', '폰 터미널의 Face ID 단추', '--project', 'shop', '--status', 'doing']);
    await agty(standalone, [
      'task', 'update', 'T-1',
      '--status', 'review',
      '--tests-passed', 'yes',
      '--check-device', 'phone',
      '--check-step', '폰에서 메신저의 터미널을 열어요',
      '--check-step', "'Face ID로 확인'을 눌러요",
      '--check-expect', '패스키 창이 바로 뜨면 고쳐진 거예요',
      '--check-minutes', '1',
      '--check-problem', "'Face ID로 확인'을 눌러도 패스키 창이 뜨지 않았어요.",
      '--check-change', '단추를 누르면 그 자리에서 바로 패스키 창을 열게 했어요.',
      '--check-before', 'shots/before.png',
      '--check-after', 'shots/after.png',
    ]);
    await agty(standalone, ['task', 'add', '긴 답이 4000자에서 잘림', '--project', 'shop', '--status', 'review', '--check-device', 'phone']);
    await agty(standalone, ['task', 'add', '설정의 모델 목록', '--project', 'shop', '--status', 'review', '--check-device', 'pc']);
    await page.locator('[data-dock="board"]').tap();
    const entry = page.getByTestId('confirm-entry');
    await expect(entry).toHaveAttribute('data-count', '3', { timeout: 15_000 });
    await entry.getByTestId('confirm-start').tap();
    const card = page.getByTestId('confirm-card');
    await expect(card).toHaveAttribute('data-task', 'T-1');
    const bar = page.getByTestId('confirm-answers-bar');
    await expect(bar).toBeInViewport();
    await expect(card.getByTestId('confirm-answers-card')).toBeHidden();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await expect
      .poll(() => card.getByTestId('confirm-look').locator('img').evaluateAll((imgs) => imgs.length === 2 && imgs.every((i) => (i as HTMLImageElement).naturalWidth > 0)))
      .toBe(true);
    await page.screenshot({ path: shot('confirm-phone.png') });
    // The queue under the card; the answers are still at the thumb.
    await page.getByTestId('confirm-queue').scrollIntoViewIfNeeded();
    await expect(bar).toBeInViewport();
    await page.screenshot({ path: shot('confirm-phone-queue.png') });
  });

  test('on a phone a tap on a picture opens the viewer @area:board', async ({ page, standalone }) => {
    await startPictureCard(standalone);
    await agty(standalone, ['task', 'update', 'T-1', '--check-device', 'phone']);
    await page.locator('[data-dock="board"]').tap();
    const entry = page.getByTestId('confirm-entry');
    await expect(entry).toHaveAttribute('data-count', '1', { timeout: 15_000 });
    await entry.getByTestId('confirm-start').tap();
    const card = page.getByTestId('confirm-card');
    const { before } = await pictureButtons(card);
    await before.tap();
    const viewer = page.getByTestId('attach-viewer');
    await expect(viewer).toBeVisible();
    await expect(viewer.locator('.attach-title-name')).toContainText('고치기 전 · before.png');
    await expect.poll(() => viewer.getByTestId('attach-img').evaluate((i) => (i as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    await page.screenshot({ path: shot('phone-viewer.png') });
    copyShots(['phone-viewer.png'], ARTIFACTS_ZOOM);
    await viewer.getByTestId('attach-close').tap();
    await expect(viewer).toHaveCount(0);
    await expect(card).toHaveAttribute('data-task', 'T-1');
  });

  test('on a phone a pick brings the top of the card into view @area:board', async ({ page, standalone }) => {
    for (let i = 1; i <= 4; i++) await agty(standalone, ['task', 'add', `폰에서 볼 일 ${i}`, '--project', 'shop', '--status', 'review', '--check-device', 'phone']);
    await page.locator('[data-dock="board"]').tap();
    const entry = page.getByTestId('confirm-entry');
    await expect(entry).toHaveAttribute('data-count', '4', { timeout: 15_000 });
    await entry.getByTestId('confirm-start').tap();
    const card = page.getByTestId('confirm-card');
    await expect(card).toHaveAttribute('data-task', 'T-1');
    // The list is under the card: scrolled to it, the card's title is out of sight.
    await page.getByTestId('confirm-queue').scrollIntoViewIfNeeded();
    await page.evaluate(() => document.querySelector('[data-testid="confirm-queue"]')?.scrollIntoView({ block: 'end' }));
    await expect(card.locator('h2')).not.toBeInViewport();
    await page.locator('[data-testid="confirm-queue-row"][data-task="T-3"]').tap();
    await expect(card).toHaveAttribute('data-task', 'T-3');
    await expect(card.locator('h2')).toBeInViewport();
    await expect(page.getByTestId('confirm-answers-bar')).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: shot('phone-picked.png') });
    copyShots(['phone-picked.png'], ARTIFACTS_PICK);
  });

  test('on a phone a picture chip sits under the line and the answer stays on screen @area:board', async ({ page, standalone }) => {
    test.slow();
    await agty(standalone, ['task', 'add', FIRST, '--project', 'shop', '--status', 'doing']);
    await agty(standalone, ['task', 'update', 'T-1', '--status', 'review', '--note', EARLIER]);
    const open = async () => {
      await page.locator('[data-dock="board"]').tap();
      await page.getByTestId('confirm-entry').getByTestId('confirm-start').tap();
      return page.getByTestId('confirm-card');
    };
    const card = await open();
    await page.getByTestId('confirm-answers-bar').getByTestId('confirm-no').tap();
    await card.getByRole('textbox', { name: '무엇이 이상한가요' }).fill(LINE);
    await card.getByTestId('confirm-file').setInputFiles({ ...PICTURE, buffer: PICTURE.buffer() });
    await expect(card.getByTestId('confirm-chips')).toContainText('screen.png');
    await expect(card.getByTestId('confirm-send')).toBeInViewport();
    await expect(card.getByTestId('confirm-attach')).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: shot('t250-form-phone.png') });
    await page.waitForTimeout(GUARD_MS);
    await card.getByTestId('confirm-send').tap();
    await expect(page.getByTestId('confirm-finished')).toBeVisible({ timeout: 30_000 });
    await expect
      .poll(async () => NOTE_WITH_FILE.test(String((await agty(standalone, ['task', 'show', 'T-1'])).task?.note)))
      .toBe(true);

    await agty(standalone, ['task', 'update', 'T-1', '--status', 'review']);
    await page.reload();
    const again = await open();
    const noteSlot = again.getByTestId('confirm-note');
    await expect(noteSlot.locator('img')).toHaveCount(1);
    await expect(noteSlot).not.toContainText('agty-inbox');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await noteSlot.scrollIntoViewIfNeeded();
    await page.screenshot({ path: shot('t250-note-phone.png') });
    copyShots(['t250-form-phone.png', 't250-note-phone.png']);
  });
});

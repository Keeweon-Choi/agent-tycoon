/**
 * T-99 flow 9: a job an agent started from its folder shows on the 현황판, reads its log and
 * stops on the user's word; the 알림 window's bottom line counts the ended jobs (T-242). The jobs are started with the fixture's `agty()` in alpha's folder,
 * as the agent's own shell would (lead decision 2: no `.run` verb in the mock).
 */
import { openOfficeWindow } from '../../../server/src/agent-tycoon/testHome';
import { expect, test } from '../../fixtures/standalone';

const DESC = '모델 학습';
/** 60 s of tqdm-style progress lines, each redrawn in place with \r. */
const TRAIN = `for i in $(seq 1 300); do printf '\\rtrain:  %d%%|█▌ | %d/300 [00:0%d<00:30, 9.5it/s]' $((i/3)) $i $((i%10)); sleep 0.2; done; echo; echo finished`;

test.use({ standaloneOptions: { agents: [{ name: 'alpha', running: false }] } });

test('a job an agent started shows its progress and log, and stops when asked @area:jobs', async ({
  page,
  standalone,
}) => {
  const cwd = standalone.agentFolder('alpha');
  const long = await standalone.agty(['job', '-d', DESC, TRAIN], { cwd });
  expect(long.code, long.stderr).toBe(0);
  const short = await standalone.agty(['job', 'echo hello; exit 3'], { cwd });
  expect(short.code, short.stderr).toBe(0);

  // The 현황판's 실행 tab lists every job, narrowed here to alpha's.
  await openOfficeWindow(page);
  const win = page.locator('[data-hud-window="office"]');
  await win.getByRole('button', { name: '실행', exact: true }).click();
  await win.getByRole('combobox', { name: '실행을 볼 프로젝트' }).selectOption('alpha');

  // T-207: one row per run; the picked run's detail has its log and 멈추기.
  const row = win.getByTestId('run-row').filter({ hasText: DESC });
  await expect(row.getByTestId('run-title')).toHaveText(DESC);
  await expect(row).toContainText('alpha');
  await row.click();
  const detail = win.getByTestId('run-detail');
  await expect(detail.getByTestId('run-detail-title')).toHaveText(DESC);
  await expect(detail).not.toContainText('seq 1 300'); // named by -d, not by its command
  await expect(detail).not.toContainText(String((long.json as { pid?: number }).pid));
  // The live look reads the bar from the log: its count and its rate, as tqdm printed them.
  await expect(row.getByTestId('run-line')).toContainText(/train \d+\/300 · .* · 9\.5it\/s/, { timeout: 25_000 });
  await expect(detail.getByTestId('run-main-pct')).toHaveText(/^[1-9]\d* %$/);

  const raw = detail.getByTestId('job-raw');
  await expect(raw).toContainText('train:');
  const trainLines = async () =>
    ((await raw.textContent()) ?? '').split('\n').filter((l) => l.includes('train:')).length;
  expect(await trainLines()).toBe(1); // each \r-redrawn line once
  await detail.getByRole('button', { name: '읽기 쉬운 로그' }).click();
  await expect(detail.getByTestId('job-digest')).toBeVisible();
  await detail.getByRole('button', { name: '원본 로그' }).click();

  await detail.getByRole('button', { name: '멈추기', exact: true }).click();
  const ask = detail.getByRole('alertdialog');
  await expect(ask).toContainText('작업을 멈출까요?');
  await ask.getByRole('button', { name: '멈추기', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: '작업을 멈췄어요' })).toBeVisible();
  await expect(row).toContainText('멈춤(사용자가 멈춤)');

  const failed = win.getByTestId('run-row').filter({ hasText: 'echo 작업' });
  // Its state in words (실패) with its exit code; never the old "종료 코드" wording.
  await expect(failed).toContainText(/실패 · /);
  await expect(failed).not.toContainText('종료 코드');

  // T-242: nobody waits, and the 알림 window's bottom line counts both ended jobs, the failed one named
  // (the stop came inside the notice cooldown: it alerts nothing, but it is counted).
  await page.locator('[data-testid="notice-bell"], [data-testid="cc-seg-notices"]').first().click();
  await expect(page.getByTestId('notice-who-empty')).toHaveText('기다리는 사람이 없어요');
  const ended = page.getByTestId('notice-who-ended');
  await expect(ended).toContainText(/끝난 작업\s*2/);
  await expect(ended).toContainText(/실패\s*1\s*echo 작업/);
  // Pressing it opens the 현황판 and reads them: the line goes.
  await ended.click();
  await page.locator('[data-testid="notice-bell"], [data-testid="cc-seg-notices"]').first().click();
  await expect(page.getByTestId('notice-who-empty')).toBeVisible();
  await expect(ended).toHaveCount(0);
});

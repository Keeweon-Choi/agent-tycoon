/**
 * T-207: the 현황판's 실행 tab is one list of every run, and the picked run's tqdm bars move live. Jobs are
 * tiny shell scripts started from alpha's folder with the fixture's `agty()`, as the agent's own shell would:
 * a training run that prints a `train` tqdm bar a second apart and then a `val` bar, one that prints plain
 * lines, one that prints a look-alike of a bar, one that fails and one that ends well. Only the tqdm one
 * fills; the others are the stripe under one sentence; the failed run is first under 오늘 끝남 with its stop
 * line. On a phone the list is the page and a tap opens the run.
 */
import fs from 'node:fs';
import path from 'node:path';

import { openOfficeWindow } from '../../../server/src/agent-tycoon/testHome';
import { expect, test } from '../../fixtures/standalone';

const TRAIN = '모델 학습';
const PLAIN = '빌드 로그';
const LOOK = '흉내 진행';
const FAIL = '배포 검사';
const OK = '빌드 확인';
/** A training script: a `train` bar redrawn in place (\r) once a second, then a `val` bar the same way. */
const TRAIN_CMD = [
  'echo "resume from ckpt/epoch_002.pt"; echo "Epoch 3/20"',
  `for i in $(seq 1 8); do printf '\\rtrain:  %d%%|##   | %d/40 [00:%02d<00:30, 1.97it/s, loss=0.4%02d]' $((i*100/40)) $i $i $((50-i)); sleep 1; done; echo`,
  `for i in $(seq 1 90); do printf '\\rval:  %d%%|#   | %d/100 [00:%02d<01:30, 1.10it/s]' $i $i $((i%60)); sleep 1; done; echo; echo finished`,
].join('; ');
const PLAIN_CMD = 'for i in $(seq 1 120); do echo "step $i"; sleep 1; done';
const LOOK_CMD = "echo 'progress 37% (1480/4000)'; sleep 120";
const FAIL_CMD = "echo 'checking README'; echo 'Error: drift-e2e line 12 differs'; exit 1";

const ARTIFACTS = path.join(__dirname, '../../../agent-tycoon/artifacts/t207');
const shot = (name: string) => test.info().outputPath(name);

test.use({ viewport: { width: 1440, height: 900 }, standaloneOptions: { agents: [{ name: 'alpha', running: false }] } });

test('the runs tab lists every run, the tqdm bars move live, the failed run leads the ended @area:jobs', async ({ page, standalone }) => {
  expect(standalone.port).not.toBe(18240); // never the real daemon
  const cwd = standalone.agentFolder('alpha');
  const job = async (desc: string, cmd: string) => {
    const r = await standalone.agty(['job', '-d', desc, cmd], { cwd });
    expect(r.code, r.stderr).toBe(0);
  };
  await job(FAIL, FAIL_CMD);
  await job(OK, 'echo ok');
  await job(LOOK, LOOK_CMD);
  await job(PLAIN, PLAIN_CMD);
  await job(TRAIN, TRAIN_CMD);

  await openOfficeWindow(page);
  const win = page.locator('[data-hud-window="office"]');
  await win.getByRole('button', { name: '최대화' }).click();
  await win.getByRole('button', { name: '실행', exact: true }).click();
  const panel = win.getByTestId('runs-panel');
  const row = (desc: string) => panel.getByTestId('run-row').filter({ hasText: desc });

  // The tqdm run fills from its bar, measured: the row says the bar's own count, and the count moves.
  const train = row(TRAIN);
  await expect(train).toHaveAttribute('data-measured', 'true', { timeout: 20_000 });
  const line = train.getByTestId('run-line');
  await expect(line).toHaveAttribute('data-line', 'bar');
  await expect(line).toContainText(/train \d+\/40 · 00:30 남음 · 1\.97it\/s · loss=0\.4\d\d/);
  const first = (await train.getByTestId('run-measure').textContent()) ?? '';
  expect(first).toMatch(/^\d+\/40$/);
  await expect.poll(async () => train.getByTestId('run-measure').textContent(), { timeout: 10_000 }).not.toBe(first);
  expect(Number(await train.getByTestId('run-lane').getAttribute('data-fill'))).toBeGreaterThan(0);

  // Plain lines and a look-alike of a bar fill nothing: the stripe, under one sentence that counts them.
  for (const desc of [PLAIN, LOOK]) {
    await expect(row(desc)).toHaveAttribute('data-state', 'running');
    await expect(row(desc)).not.toHaveAttribute('data-measured', /.*/);
    await expect(row(desc).getByTestId('run-lane')).toHaveAttribute('data-stripe', 'true');
    await expect(row(desc).getByTestId('run-lane')).not.toHaveAttribute('data-fill', /.*/);
  }
  await expect(panel.getByTestId('runs-unmeasured-note')).toContainText('아래 2개는 진행률을 알 수 없어요');

  // The picked training run: its bar large with its numbers, the log's own tqdm line, and where they come from.
  await train.click();
  await expect(train).toHaveAttribute('aria-pressed', 'true');
  const detail = panel.getByTestId('run-detail');
  await expect(detail.getByTestId('run-detail-title')).toHaveText(TRAIN);
  const main = detail.getByTestId('run-main-bar');
  await expect(main).toHaveAttribute('data-label', 'train');
  await expect(main.getByTestId('run-main-count')).toHaveText(/^\d+\/40$/);
  await expect(main.getByTestId('run-main-stats')).toContainText('1.97it/s');
  await expect(main.getByTestId('run-main-stats')).toContainText('loss=0.4');
  await expect(detail.getByTestId('run-source')).toContainText('로그의 tqdm 줄을 읽어 그린 막대예요');
  await expect(detail.getByTestId('job-raw')).toContainText('train:');
  await expect.poll(async () => Number(await main.getByTestId('run-lane').getAttribute('data-fill')), { timeout: 10_000 }).toBeGreaterThan(10);
  await page.screenshot({ path: shot('runs-desktop.png') });
  // 자세히 opens the command, PID and log path as their own block under the buttons, not between them.
  await detail.getByTestId('run-details-toggle').click();
  const facts = detail.getByTestId('job-details');
  await expect(facts).toContainText('PID');
  const [factsBox, stopBox] = [await facts.boundingBox(), await detail.getByRole('button', { name: '멈추기', exact: true }).boundingBox()];
  expect(factsBox!.y).toBeGreaterThan(stopBox!.y + stopBox!.height - 1);
  await page.screenshot({ path: shot('runs-desktop-details.png') });
  await detail.getByTestId('run-details-toggle').click();

  // Ended today: the failed run first, red, with its exit code and the line where it stopped.
  const ended = panel.locator('[data-testid="run-row"]:not([data-live])');
  await expect(ended).toHaveCount(2);
  await expect(ended.first()).toContainText(FAIL);
  await expect(ended.first()).toHaveAttribute('data-state', 'failed');
  await expect(ended.first().getByTestId('run-result')).toHaveText('실패 · exit 1');
  await expect(ended.first().getByTestId('run-line')).toContainText('Error: drift-e2e line 12 differs');
  await expect(ended.nth(1)).toContainText(OK);
  await ended.first().click();
  await expect(detail).toHaveAttribute('data-state', 'failed');
  await expect(detail.getByTestId('job-stop-line')).toContainText('Error: drift-e2e line 12 differs');
  await expect(detail.getByTestId('job-plate')).toContainText('GAME OVER · exit 1');
  await page.screenshot({ path: shot('runs-desktop-failed.png') });

  // val begins: it is the main bar now, train a small bar beside it, gone quiet once it stops changing.
  await train.click();
  await expect(main).toHaveAttribute('data-label', 'val', { timeout: 20_000 });
  const trainBar = detail.locator('[data-testid="run-bar"][data-label="train"]');
  await expect(trainBar).toBeVisible();
  await expect(trainBar).toHaveAttribute('data-stale', 'true', { timeout: 25_000 });
  await expect(trainBar).toContainText('전에 마지막으로 바뀜');
  await expect(main).not.toHaveAttribute('data-stale', /.*/);

  // A phone: the list is the page, a tap opens the run's own page, ‹ goes back.
  await page.setViewportSize({ width: 390, height: 844 });
  // The phone shows the 현황판 as its own page, not a window.
  const phonePanel = page.getByTestId('runs-panel');
  await expect(phonePanel).toHaveAttribute('data-phone', 'true');
  await page.screenshot({ path: shot('runs-phone.png') });
  await phonePanel.getByTestId('run-row').filter({ hasText: TRAIN }).click();
  await expect(phonePanel.getByTestId('run-detail')).toBeVisible();
  await expect(phonePanel.getByTestId('runs-list')).toHaveCount(0);
  await page.screenshot({ path: shot('runs-phone-detail.png') });
  await phonePanel.getByTestId('runs-back').click();
  await expect(phonePanel.getByTestId('runs-list')).toBeVisible();

  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(panel).toBeVisible();
  // The same screen in 픽셀 감성 (the style is kept per browser; the page reads it when it loads).
  await page.evaluate(() => localStorage.setItem('agty.ui-theme', 'pixel'));
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-ui-theme', 'pixel');
  await expect(win).toBeVisible({ timeout: 15_000 }); // the page brings back the window it had open, maximized
  await win.getByRole('button', { name: '실행', exact: true }).click();
  await row(TRAIN).click();
  await expect(panel.getByTestId('run-detail').getByTestId('run-main-bar')).toBeVisible();
  await page.screenshot({ path: shot('runs-desktop-pixel.png') });

  fs.mkdirSync(ARTIFACTS, { recursive: true });
  for (const name of ['runs-desktop.png', 'runs-desktop-details.png', 'runs-desktop-failed.png', 'runs-desktop-pixel.png', 'runs-phone.png', 'runs-phone-detail.png'])
    fs.copyFileSync(shot(name), path.join(ARTIFACTS, name));
});

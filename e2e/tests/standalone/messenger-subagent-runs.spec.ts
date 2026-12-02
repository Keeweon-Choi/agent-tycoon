/**
 * T-231: a Lead's sub-agents in the messenger. alpha (with a Worker beside it) hands work to two: one is still
 * at it, one is done. Under alpha's row 맡긴 일 · 1 실행 중 opens into the running one, then those that ended
 * today (five shown, the rest in the 타임라인). The running one's screen shows alpha's prompt, its words and
 * its tool work, and no composer; the ended one's, its final report; one whose file is gone says so. The
 * sub-agents' own files are written into this test's temp HOME beside alpha's transcript, as Claude Code does.
 */
import fs from 'node:fs';
import path from 'node:path';

import type { Locator, Page } from '@playwright/test';

import { configDirectory } from '../../../server/src/agent-tycoon/configPath';
import { RosterStore } from '../../../server/src/agent-tycoon/roster';
import { writeSubagent } from '../../../server/src/agent-tycoon/testSubagentFiles';
import { expect, PHONE, test } from '../../fixtures/standalone';
import { openMessenger, sendMessage } from '../../helpers/messenger';
import { claudeScenario } from '../../helpers/mock-claude';
import { ringOf } from '../../helpers/office';
import type { LaunchStandaloneOptions, StandaloneSession } from '../../helpers/standalone';
import { buildAssistantTextRecord, buildAssistantToolUseRecord, buildUserToolResultRecord } from '../../helpers/team';

const ARTIFACTS = path.join(__dirname, '../../../agent-tycoon/artifacts/t231');
const RUNNING = { id: 'toolu_e2erunning', desc: '메신저 목록 다시 그리기', prompt: '메신저 목록을 새로 그려 줘. 안 읽은 표시는 건드리지 마.' };
const ENDED = { id: 'toolu_e2eended', desc: '어젯밤 로그 조사', prompt: '어젯밤 로그에서 실패한 배포를 찾아 줘.' };
const SAYS = '목록을 그리는 곳을 먼저 읽고 있어요.';
const TOOL_OUT = '12 passed (3.4s)';
const REPORT = '실패한 배포는 **한 번**이었고, 인증서가 끝난 게 이유였어요.';
const GONE_DESC = '지난 시안 정리';
const MIN = 60_000;

/** Five runs that ended today, before this daemon: their own files are not there. */
function seedEnded(home: string): void {
  const midnight = new Date().setHours(0, 0, 0, 0);
  let clock = 0;
  const roster = new RosterStore(path.join(configDirectory(home), 'roster.json'), { now: () => clock });
  const now = Date.now();
  [GONE_DESC, '버튼 글자 확인', '깨진 링크 찾기', '번역 빠진 곳 찾기', '시험 느린 곳 찾기'].forEach((desc, i) => {
    const ended = Math.max(now - (i + 1) * 20 * MIN, midnight + (5 - i) * 2_000);
    clock = ended - 1_000;
    roster.bind('alpha', `claude:toolu_seed${i}`, { provider: 'claude', desc, seen: 'spawn', spawner: 'alpha' });
    clock = ended;
    roster.release(`claude:toolu_seed${i}`);
  });
}

const OPTIONS: LaunchStandaloneOptions = {
  agents: [{ name: 'alpha' }],
  scenarios: [
    claudeScenario('alpha hands work to two sub-agents')
      .forAgent('alpha')
      .onPrompt('맡겨 줘')
      .at(300)
      .appendJsonl(buildAssistantTextRecord('둘에게 맡길게요.'))
      .at(400)
      .appendJsonl(buildAssistantToolUseRecord(RUNNING.id, 'Agent', { description: RUNNING.desc, prompt: RUNNING.prompt }))
      .at(500)
      .appendJsonl(buildAssistantToolUseRecord(ENDED.id, 'Agent', { description: ENDED.desc, prompt: ENDED.prompt }))
      .at(2_500)
      .appendJsonl(buildUserToolResultRecord(ENDED.id, REPORT))
      // Still at work when the test ends.
      .at(600_000)
      .appendJsonl(buildAssistantTextRecord('끝'))
      .build(),
  ],
  seed: seedEnded,
};

/** The sub-agents' own files beside alpha's transcript. */
function writeSidecars(standalone: StandaloneSession): void {
  const dir = path.join(standalone.tmpHome, '.claude', 'projects', standalone.agentFolder('alpha').replace(/[^a-zA-Z0-9-]/g, '-'));
  const lead = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.jsonl'))
    .map((f) => path.join(dir, f))
    .find((f) => fs.readFileSync(f, 'utf8').includes(RUNNING.id))!;
  writeSubagent(lead, {
    agentId: 'e2e0a',
    toolUseId: RUNNING.id,
    description: RUNNING.desc,
    prompt: RUNNING.prompt,
    at: Date.now() - 8_000,
    steps: [{ say: SAYS }, { tool: 'Read', input: { file_path: 'Messenger.tsx' }, result: 'export function Messenger' }, { tool: 'Bash', input: { command: 'npm test' }, result: TOOL_OUT }],
  });
  writeSubagent(lead, {
    agentId: 'e2e0b',
    toolUseId: ENDED.id,
    description: ENDED.desc,
    prompt: ENDED.prompt,
    at: Date.now() - 8_000,
    finished: true,
    steps: [{ tool: 'Grep', input: { pattern: 'deploy' }, result: 'deploy failed' }, { say: REPORT }],
  });
}

/** alpha hands the work over; the fold under its row once one of the two has ended. */
async function handOver(page: Page, standalone: StandaloneSession): Promise<void> {
  await expect(await ringOf(page, 'alpha')).toHaveAttribute('data-ring', 'idle', { timeout: 45_000 });
  const conv = await sendMessage(page, 'alpha', '맡겨 줘');
  await expect(conv.getByText('둘에게 맡길게요.').first()).toBeVisible({ timeout: 20_000 });
  await expect
    .poll(() => {
      try {
        writeSidecars(standalone);
        return true;
      } catch {
        return false;
      }
    })
    .toBe(true);
}

const foldOf = (messenger: Locator) => messenger.getByTestId('runs-alpha');
const rowOf = (messenger: Locator, desc: string) => foldOf(messenger).getByTestId('run-row').filter({ hasText: desc });

/** The running one: the prompt as alpha's, its words, its tool work, and no way to write. */
async function expectRunning(pane: Locator, press: (l: Locator) => Promise<void>): Promise<void> {
  await expect(pane.locator('[data-from="peer"]').first()).toContainText(RUNNING.prompt, { timeout: 15_000 });
  await expect(pane.getByText(SAYS)).toBeVisible();
  await expect(pane.getByTestId('run-facts')).toContainText('alpha가 맡김 · 실행 중');
  const steps = pane.getByTestId('devroom-sub-steps');
  await expect(steps).toContainText('명령 1');
  await press(steps.getByRole('button').first());
  await expect(steps.getByText(TOOL_OUT)).toBeVisible();
  await press(steps.getByRole('button').first());
  await expect(pane.getByRole('textbox')).toHaveCount(0);
  await expect(pane.getByText('리드만 이 에이전트에게 말할 수 있어요')).toBeVisible();
}

test.describe('desktop', () => {
  test.use({ viewport: { width: 1280, height: 800 }, standaloneOptions: OPTIONS });

  test("a Lead's sub-agents are folded under its row and open as read-only conversations @area:messenger", async ({ page, standalone }) => {
    test.slow();
    expect(standalone.port).not.toBe(18240); // a daemon of our own, never the real one
    const made = await standalone.agty(['worker', 'add', 'alpha', 'alpha-worker']);
    expect(made.code, made.stderr).toBe(0);
    await handOver(page, standalone);

    const messenger = await openMessenger(page);
    const summary = foldOf(messenger).locator('summary');
    await expect(summary).toHaveText('맡긴 일 · 1 실행 중', { timeout: 20_000 });
    await expect(messenger.getByTestId('workers-alpha')).toBeVisible();
    await expect(rowOf(messenger, RUNNING.desc)).toBeHidden(); // closed until pressed
    await messenger.getByTestId('workers-alpha').locator('summary').click();
    await summary.click();
    const rows = foldOf(messenger).getByTestId('run-row');
    await expect(rows).toHaveCount(6); // the running one and five of the six that ended today
    await expect(rows.first()).toContainText(RUNNING.desc);
    await expect(rows.first()).toContainText('실행 중');
    await expect(rows.nth(1)).toContainText(ENDED.desc);
    await expect(rows.nth(1)).toContainText(/끝남 \d\d:\d\d/);
    const more = foldOf(messenger).getByTestId('runs-more');
    await expect(more).toHaveText('타임라인에서 더 보기');

    await rows.first().click();
    const pane = messenger.getByTestId('run-conversation');
    await expectRunning(pane, (l) => l.click());
    await expect(messenger.getByTestId('run-tab')).toHaveText(RUNNING.desc);
    await page.mouse.move(640, 10);
    await page.screenshot({ path: path.join(ARTIFACTS, 'list-desktop.png') });

    await rows.nth(1).click();
    await expect(pane.getByText('인증서가 끝난 게 이유였어요.')).toBeVisible({ timeout: 15_000 });
    await expect(pane.getByTestId('run-facts')).toContainText(/alpha가 맡김 · \d\d:\d\d 시작 · 끝남 \d\d:\d\d/);
    await expect(pane.getByText('끝난 게 이유였어요.')).toHaveCount(1); // the report is said once
    await page.screenshot({ path: path.join(ARTIFACTS, 'pane-desktop.png') });

    await rowOf(messenger, GONE_DESC).click();
    await expect(pane.getByTestId('run-nothing')).toHaveText('이 일의 기록이 남아 있지 않아요', { timeout: 15_000 });
    await page.screenshot({ path: path.join(ARTIFACTS, 'gone-desktop.png') });

    // Its tab closes; the last run left comes up, and alpha's own conversation is still there.
    await messenger.getByRole('button', { name: `${GONE_DESC} 대화 닫기` }).click();
    await expect(messenger.getByTestId('run-tab')).toHaveCount(2);
    await messenger.getByRole('tab', { name: 'alpha', exact: true }).click();
    await expect(messenger.getByRole('textbox', { name: '보낼 글' })).toBeVisible();

    await more.click();
    const board = page.locator('[data-hud-window="office"]');
    await expect(board.getByRole('button', { name: '타임라인', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(board.getByRole('button', { name: '오늘', exact: true })).toHaveAttribute('aria-pressed', 'true');

    // The pixel style.
    await page.evaluate(() => localStorage.setItem('agty.ui-theme', 'pixel'));
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-ui-theme', 'pixel');
    const again = await openMessenger(page);
    await foldOf(again).locator('summary').click();
    await rowOf(again, RUNNING.desc).click();
    await expect(again.getByTestId('run-conversation').getByText(SAYS)).toBeVisible({ timeout: 15_000 });
    await page.screenshot({ path: path.join(ARTIFACTS, 'pane-pixel.png') });
  });
});

test.describe('phone', () => {
  test.use({ ...PHONE, standaloneOptions: OPTIONS });

  test("on a phone a sub-agent's run is a screen of its own, back to the list and the next @area:mobile", async ({ page, standalone }) => {
    test.slow();
    expect(standalone.port).not.toBe(18240);
    await handOver(page, standalone);
    const messenger = await openMessenger(page);
    const list = messenger.getByRole('button', { name: '‹ 목록' });
    await list.tap();
    await expect(foldOf(messenger).locator('summary')).toHaveText('맡긴 일 · 1 실행 중', { timeout: 20_000 });
    await foldOf(messenger).locator('summary').tap();
    await rowOf(messenger, RUNNING.desc).tap();
    const pane = messenger.getByTestId('run-conversation');
    await expectRunning(pane, (l) => l.tap());
    await expect(page.getByTestId('update-notice')).toHaveCount(0, { timeout: 40_000 }); // it lies over the tabs, and leaves by itself
    await page.screenshot({ path: path.join(ARTIFACTS, 'pane-phone.png') });
    await list.tap();
    await foldOf(messenger).locator('summary').tap();
    await rowOf(messenger, ENDED.desc).tap();
    await expect(pane.getByText('인증서가 끝난 게 이유였어요.')).toBeVisible({ timeout: 15_000 });
    await expect(pane.getByRole('textbox')).toHaveCount(0);
  });
});

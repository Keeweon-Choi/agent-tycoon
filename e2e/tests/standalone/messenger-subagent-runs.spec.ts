/**
 * T-231, T-240: a Lead's sub-agents in the messenger. alpha (with a Worker beside it) hands work to two: one is
 * still at it, one is done. Under alpha's row one closed line 맡긴 일 · 1 실행 중 opens alpha's conversation with
 * the 맡긴 일 panel beside it (a sheet on a phone): what runs now, then those that ended today (five shown, the
 * rest in the 타임라인). A row turns the panel into that run's conversation: alpha's prompt, its words and its
 * tool work, and a composer whose words go through alpha; the ended one's, its final report; one whose file is
 * gone says so; one of alpha's older conversation says that nothing can be passed on any more. Where the pane is
 * too narrow for both (split in two), the panel covers the conversation. The sub-agents' own files are written
 * into this test's temp HOME beside alpha's transcript, as Claude Code does. A Codex task of alpha's that ended
 * today is a row among them and reads the same way, without a composer: its record and output are written into
 * the temp HOME as the engine and Codex write them (no codex runs).
 */
import fs from 'node:fs';
import path from 'node:path';

import type { Locator, Page } from '@playwright/test';

import { configDirectory } from '../../../server/src/agent-tycoon/configPath';
import { codexDir, type CodexRecord, saveCodex } from '../../../server/src/agent-tycoon/engine/codex';
import { isoLocal } from '../../../server/src/agent-tycoon/engine/events';
import { RosterStore } from '../../../server/src/agent-tycoon/roster';
import { appendSubagent, leadTranscript, writeSubagent } from '../../../server/src/agent-tycoon/testSubagentFiles';
import { expect, PHONE, test } from '../../fixtures/standalone';
import { openMessenger, sendMessage } from '../../helpers/messenger';
import { claudeScenario } from '../../helpers/mock-claude';
import { ringOf } from '../../helpers/office';
import type { LaunchStandaloneOptions, StandaloneSession } from '../../helpers/standalone';
import {
  buildAssistantTextRecord,
  buildAssistantToolUseRecord,
  buildAsyncAgentLaunchResultRecord,
  buildTurnDurationRecord,
  buildUserToolResultRecord,
} from '../../helpers/team';

const ARTIFACTS = path.join(__dirname, '../../../agent-tycoon/artifacts/t240');
const RUNNING = { id: 'toolu_e2erunning', desc: '메신저 목록 다시 그리기', prompt: '메신저 목록을 새로 그려 줘. 안 읽은 표시는 건드리지 마.' };
const ENDED = { id: 'toolu_e2eended', desc: '어젯밤 로그 조사', prompt: '어젯밤 로그에서 실패한 배포를 찾아 줘.' };
const SAYS = '목록을 그리는 곳을 먼저 읽고 있어요.';
const TOOL_OUT = '12 passed (3.4s)';
const REPORT = '실패한 배포는 **한 번**이었고, 인증서가 끝난 게 이유였어요.';
const GONE_DESC = '지난 시안 정리';
const OLD = { desc: '버튼 글자 확인', report: '버튼 글자는 모두 맞았어요.' };
const WORDS = '/안 읽은 표시는 빨간 점으로 해 주세요';
const PASSING_ON = '네, 그대로 전할게요.';
const CODEX = {
  id: '1203-000000-alpha',
  title: '로그인 오류 고치기',
  asked: '# 로그인 오류 고치기\n\n잘못된 비밀번호 안내가 안 보여. 고치고 시험까지 돌려 줘.',
  says: '로그인 화면부터 읽어 볼게요.',
  out: '8 passed (2.1s)',
  limit: 'You have hit your usage limit.',
  report: '안내 문구를 다시 보이게 했고 시험 **8개**가 모두 통과했어요.',
};
const CODEX_ONLY_READS = 'Codex 작업에는 글을 보낼 수 없어요';
const MIN = 60_000;

/** Five runs that ended today, before this daemon: their own files are not there, but for OLD's, of an older conversation of alpha's. */
function seedEnded(home: string): void {
  const midnight = new Date().setHours(0, 0, 0, 0);
  let clock = 0;
  const roster = new RosterStore(path.join(configDirectory(home), 'roster.json'), { now: () => clock });
  const now = Date.now();
  const older = leadTranscript(path.join(home, '.claude', 'projects'), '-older-alpha', 'older');
  writeSubagent(older, { agentId: 'e2e0c', toolUseId: 'toolu_seed1', description: OLD.desc, prompt: '버튼 글자를 확인해 줘.', at: now - 40 * MIN, finished: true, steps: [{ say: OLD.report }] });
  [GONE_DESC, OLD.desc, '깨진 링크 찾기', '번역 빠진 곳 찾기', '시험 느린 곳 찾기'].forEach((desc, i) => {
    const ended = Math.max(now - (i + 1) * 20 * MIN, midnight + (5 - i) * 2_000);
    clock = ended - 1_000;
    roster.bind('alpha', `claude:toolu_seed${i}`, { provider: 'claude', desc, seen: 'spawn', spawner: 'alpha', ...(desc === OLD.desc && { transcript: older }) });
    clock = ended;
    roster.release(`claude:toolu_seed${i}`);
  });
}

/** A Codex task that ended ten minutes ago, after a usage limit: its record, what it was asked, Codex's output. */
function seedCodex(home: string): void {
  const dir = codexDir(home, 'linux', { HOME: home });
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const ended = Math.max(Date.now() - 10 * MIN, new Date().setHours(0, 0, 11, 0));
  const work = path.join(home, 'codex-work');
  const record: CodexRecord = {
    id: CODEX.id,
    project: 'alpha',
    model: null,
    state: 'done',
    dir: work,
    worktree: null,
    branch: null,
    base: null,
    spec: path.join(home, 'login.md'),
    title: CODEX.title,
    started: isoLocal(ended - 12 * MIN),
    ran: isoLocal(ended - 12 * MIN),
    ended: isoLocal(ended),
    exit: 0,
    resetAt: null,
    sid: 'thread-1',
    commits: 1,
    jobId: CODEX.id,
    log: path.join(dir, `${CODEX.id}.log`),
    pid: null,
    source: 'cli',
  };
  saveCodex(dir, record);
  fs.writeFileSync(path.join(dir, `${CODEX.id}.prompt.md`), CODEX.asked, { mode: 0o600 });
  const command = { id: 'item_1', type: 'command_execution', command: 'npm test -- login' };
  const lines = [
    { type: 'thread.started', thread_id: 'thread-1' },
    { type: 'turn.started' },
    { type: 'item.completed', item: { id: 'item_0', type: 'agent_message', text: CODEX.says } },
    { type: 'item.started', item: { ...command, status: 'in_progress' } },
    { type: 'item.completed', item: { ...command, aggregated_output: CODEX.out, exit_code: 0, status: 'completed' } },
    { type: 'item.completed', item: { id: 'item_2', type: 'file_change', changes: [{ path: path.join(work, 'src/Login.tsx'), kind: 'update' }], status: 'completed' } },
    { type: 'error', message: CODEX.limit },
    { type: 'turn.failed', error: { message: CODEX.limit } },
    { type: 'thread.started', thread_id: 'thread-1' },
    { type: 'item.completed', item: { id: 'item_0', type: 'agent_message', text: CODEX.report } },
    { type: 'turn.completed', usage: {} },
  ];
  fs.writeFileSync(path.join(dir, `${CODEX.id}.jsonl`), `Reading prompt from stdin...\n${lines.map((l) => `${JSON.stringify(l)}\n`).join('')}`);
}

/** alpha's turn that hands the work over. `direct` (T-241): its session also runs its sub-agent hooks as Claude
 *  Code would, the running one's start and then a tool call of it every second for a minute (the turn is
 *  busy meanwhile), so words for it can go straight to it. */
function handsOver(direct: boolean) {
  let turn = claudeScenario('alpha hands work to two sub-agents')
    .forAgent('alpha')
    .onPrompt('맡겨 줘');
  if (direct) {
    turn = turn.at(420).emitHook({ hook_event_name: 'SubagentStart', agent_id: 'e2e0a' });
    for (let ms = 3_000; ms <= 60_000; ms += 1_000)
      turn = turn
        .at(ms)
        .emitHook({
          hook_event_name: 'PostToolUse',
          agent_id: 'e2e0a',
          tool_name: 'Bash',
          tool_use_id: `toolu_e2ebash${ms}`,
        });
  }
  return (
    turn
      .at(300)
      .appendJsonl(buildAssistantTextRecord('둘에게 맡길게요.'))
      .at(400)
      .appendJsonl(
        buildAssistantToolUseRecord(RUNNING.id, 'Agent', {
          description: RUNNING.desc,
          prompt: RUNNING.prompt,
          run_in_background: true,
        }),
      )
      .at(450)
      .appendJsonl(buildAsyncAgentLaunchResultRecord(RUNNING.id))
      .at(500)
      .appendJsonl(
        buildAssistantToolUseRecord(ENDED.id, 'Agent', {
          description: ENDED.desc,
          prompt: ENDED.prompt,
        }),
      )
      .at(2_500)
      .appendJsonl(buildUserToolResultRecord(ENDED.id, REPORT))
      // Its turn ends; the first one works on in the background.
      .at(2_600)
      .appendJsonl(buildTurnDurationRecord())
      .onPrompt(WORDS)
      .at(300)
      .appendJsonl(buildAssistantTextRecord(PASSING_ON))
      .build()
  );
}

const OPTIONS: LaunchStandaloneOptions = {
  agents: [{ name: 'alpha' }],
  scenarios: [handsOver(false)],
  seed: (home) => {
    seedEnded(home);
    seedCodex(home);
  },
};

/** The sub-agents' own files beside alpha's transcript. */
interface Sidecars {
  lead: string;
  running: ReturnType<typeof writeSubagent>;
  at: number;
}
function writeSidecars(standalone: StandaloneSession): Sidecars {
  const at = Date.now() - 8_000;
  const dir = path.join(standalone.tmpHome, '.claude', 'projects', standalone.agentFolder('alpha').replace(/[^a-zA-Z0-9-]/g, '-'));
  const lead = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.jsonl'))
    .map((f) => path.join(dir, f))
    .find((f) => fs.readFileSync(f, 'utf8').includes(RUNNING.id))!;
  const running = writeSubagent(lead, {
    agentId: 'e2e0a',
    toolUseId: RUNNING.id,
    description: RUNNING.desc,
    prompt: RUNNING.prompt,
    at,
    steps: [{ say: SAYS }, { tool: 'Read', input: { file_path: 'Messenger.tsx' }, result: 'export function Messenger' }, { tool: 'Bash', input: { command: 'npm test' }, result: TOOL_OUT }],
  });
  writeSubagent(lead, {
    agentId: 'e2e0b',
    toolUseId: ENDED.id,
    description: ENDED.desc,
    prompt: ENDED.prompt,
    at,
    finished: true,
    steps: [{ tool: 'Grep', input: { pattern: 'deploy' }, result: 'deploy failed' }, { say: REPORT }],
  });
  return { lead, running, at };
}

/** alpha hands the work over; the fold under its row once one of the two has ended. */
async function handOver(page: Page, standalone: StandaloneSession): Promise<Sidecars> {
  await expect(await ringOf(page, 'alpha')).toHaveAttribute('data-ring', 'idle', { timeout: 45_000 });
  const conv = await sendMessage(page, 'alpha', '맡겨 줘');
  await expect(conv.getByText('둘에게 맡길게요.').first()).toBeVisible({ timeout: 20_000 });
  let files: Sidecars | null = null;
  await expect
    .poll(() => {
      try {
        files = writeSidecars(standalone);
        return true;
      } catch {
        return false;
      }
    })
    .toBe(true);
  return files!;
}

/** The closed line under alpha's row; the panel beside alpha's conversation, its rows, back to its list. */
const lineOf = (messenger: Locator) => messenger.getByTestId('runs-alpha');
const panelOf = (messenger: Locator) => messenger.getByTestId('lead-runs-panel');
const rowOf = (messenger: Locator, desc: string) => panelOf(messenger).getByTestId('run-row').filter({ hasText: desc });
const backOf = (messenger: Locator) => panelOf(messenger).getByTestId('runs-back');

/** The running one: the prompt as alpha's, its words, its tool work, and a box whose words go through alpha. */
async function expectRunning(pane: Locator, press: (l: Locator) => Promise<void>): Promise<void> {
  await expect(pane.locator('[data-from="peer"]').first()).toContainText(RUNNING.prompt, { timeout: 15_000 });
  await expect(pane.getByText(SAYS)).toBeVisible();
  await expect(pane.getByTestId('run-facts')).toContainText(/ · 실행 중/);
  const steps = pane.getByTestId('devroom-sub-steps');
  await expect(steps).toContainText('명령 1');
  await press(steps.getByRole('button').first());
  await expect(steps.getByText(TOOL_OUT)).toBeVisible();
  await press(steps.getByRole('button').first());
  await expect(boxOf(pane)).toHaveAttribute('placeholder', 'alpha를 거쳐 전해요');
  await expect(pane.getByText(CANNOT)).toHaveCount(0);
  await expect(pane.getByTestId('run-working')).toHaveText('… 일하는 중');
}

/** The Codex task: what it was asked, what it said and did (no times), the sentence in place of a composer. */
async function expectCodex(pane: Locator, press: (l: Locator) => Promise<void>): Promise<void> {
  await expect(pane.locator('[data-from="peer"]').first()).toContainText('잘못된 비밀번호 안내가 안 보여', { timeout: 15_000 });
  await expect(pane.getByTestId('run-facts')).toHaveText(/^Codex · 끝남 \d\d:\d\d$/);
  await expect(pane.getByText(CODEX.says)).toBeVisible();
  const steps = pane.getByTestId('devroom-sub-steps');
  await expect(steps).toContainText('명령 1 · 고침 1');
  await press(steps.getByRole('button').first());
  await expect(steps.getByText(CODEX.out)).toBeVisible();
  await expect(steps.getByText('update src/Login.tsx')).toBeVisible();
  await press(steps.getByRole('button').first());
  await expect(pane.getByText(CODEX.limit)).toHaveCount(1); // written twice, shown once
  await expect(pane.getByText('모두 통과했어요.')).toBeVisible();
  await expect(pane.locator('time')).toHaveCount(0);
  await expect(pane.getByText(CODEX_ONLY_READS)).toBeVisible();
  await expect(pane.getByRole('textbox')).toHaveCount(0);
}
const CANNOT = '이 일을 시킨 대화가 이어지는 동안에만 글을 전할 수 있어요';
const boxOf = (pane: Locator) => pane.getByRole('textbox', { name: '전할 글' });

test.describe('desktop', () => {
  // The mockup's size (runs-inline-b-desktop.png, 1440x900), the messenger maximized.
  test.use({ viewport: { width: 1440, height: 900 }, standaloneOptions: OPTIONS });

  test("a Lead's sub-agents open in a panel beside its conversation @area:messenger", async ({ page, standalone }) => {
    test.slow();
    expect(standalone.port).not.toBe(18240); // a daemon of our own, never the real one
    const made = await standalone.agty(['worker', 'add', 'alpha', 'alpha-worker']);
    expect(made.code, made.stderr).toBe(0);
    await handOver(page, standalone);

    const messenger = await openMessenger(page);
    await page.getByTestId('hud-title-messenger').getByRole('button', { name: '최대화' }).click();
    const line = lineOf(messenger);
    await expect(line).toHaveText('맡긴 일 · 1 실행 중', { timeout: 20_000 });
    await expect(messenger.getByTestId('workers-alpha')).toBeVisible();
    await expect(messenger.getByTestId('run-tab')).toHaveCount(0); // no run tabs any more
    await line.click();
    const conv = messenger.getByRole('region', { name: 'alpha 대화' });
    const button = conv.getByTestId('runs-open');
    await expect(button).toHaveText('맡긴 일 · 1 실행 중');
    await expect(button).toHaveAttribute('aria-expanded', 'true');
    const panel = panelOf(messenger);
    const rows = panel.getByTestId('run-row');
    await expect(rows).toHaveCount(6); // the running one and five of the seven that ended today
    await expect(rows.first()).toContainText(RUNNING.desc);
    await expect(rows.first()).toContainText('실행 중');
    await expect(rows.nth(1)).toContainText(ENDED.desc);
    await expect(rows.nth(1)).toContainText(/끝남 \d\d:\d\d/);
    const more = panel.getByTestId('runs-more');
    await expect(more).toHaveText('타임라인에서 더 보기');
    // A column on the right of the same pane: the conversation stays whole beside it.
    const [convBox, panelBox] = [(await conv.boundingBox())!, (await panel.boundingBox())!];
    expect(convBox.x + convBox.width).toBeLessThanOrEqual(panelBox.x + 1);
    expect(convBox.width).toBeGreaterThanOrEqual(360);
    await page.mouse.move(720, 10);
    await page.screenshot({ path: path.join(ARTIFACTS, 'panel-list-desktop.png') });

    await rows.first().click();
    const pane = panel.getByTestId('run-conversation');
    await expectRunning(pane, (l) => l.click());
    await expect(conv.getByRole('textbox', { name: '보낼 글' })).toBeVisible(); // the Lead's own composer stays
    await page.mouse.move(720, 10);
    await page.screenshot({ path: path.join(ARTIFACTS, 'panel-run-desktop.png') });

    await backOf(messenger).click();
    await rows.nth(1).click();
    await expect(pane.getByText('인증서가 끝난 게 이유였어요.')).toBeVisible({ timeout: 15_000 });
    await expect(pane.getByTestId('run-facts')).toContainText(/ · 끝남 \d\d:\d\d$/);
    await expect(pane.getByText('끝난 게 이유였어요.')).toHaveCount(1); // the report is said once

    await backOf(messenger).click();
    await expect(rows.nth(2)).toContainText(CODEX.title);
    await expect(rows.nth(2)).toContainText(/Codex · 끝남 \d\d:\d\d/);
    await rows.nth(2).click();
    await expectCodex(pane, (l) => l.click());

    await backOf(messenger).click();
    await rowOf(messenger, GONE_DESC).click();
    await expect(pane.getByTestId('run-nothing')).toHaveText('이 일의 기록이 남아 있지 않아요', { timeout: 15_000 });
    await expect(pane.getByText(CANNOT)).toHaveCount(0); // it says already why there is nothing
    await expect(pane.getByRole('textbox')).toHaveCount(0);

    // The head's button closes it and opens it again on its list.
    await button.click();
    await expect(panel).toHaveCount(0);
    await button.click();
    await expect(rows).toHaveCount(6);

    // Split in two, the pane is too narrow for both: the panel covers alpha's conversation inside its pane.
    await messenger.getByTestId('split-layout-2').click();
    const first = messenger.getByTestId('split-pane-0');
    await expect(first.getByTestId('lead-runs-panel')).toBeVisible();
    const [paneBox, coverBox] = [(await first.getByRole('region', { name: 'alpha 대화' }).boundingBox())!, (await first.getByTestId('lead-runs-panel').boundingBox())!];
    expect(Math.abs(coverBox.x - paneBox.x)).toBeLessThanOrEqual(1);
    expect(coverBox.width).toBeGreaterThanOrEqual(paneBox.width - 1);
    await messenger.getByTestId('split-layout-1').click();

    await more.click();
    const board = page.locator('[data-hud-window="office"]');
    await expect(board.getByRole('button', { name: '타임라인', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(board.getByRole('button', { name: '오늘', exact: true })).toHaveAttribute('aria-pressed', 'true');

    // The pixel style.
    await page.evaluate(() => localStorage.setItem('agty.ui-theme', 'pixel'));
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-ui-theme', 'pixel');
    const again = await openMessenger(page);
    await lineOf(again).click();
    await expect(rowOf(again, RUNNING.desc)).toBeVisible({ timeout: 15_000 });
    await page.mouse.move(720, 10);
    await page.screenshot({ path: path.join(ARTIFACTS, 'panel-pixel.png') });
  });

  test('the owner writes to a sub-agent through its Lead and sees it passed on @area:messenger', async ({ page, standalone }) => {
    test.slow();
    expect(standalone.port).not.toBe(18240);
    const files = await handOver(page, standalone);
    const messenger = await openMessenger(page);
    await page.getByTestId('hud-title-messenger').getByRole('button', { name: '최대화' }).click();
    await lineOf(messenger).click();
    await rowOf(messenger, RUNNING.desc).click();
    const pane = panelOf(messenger).getByTestId('run-conversation');
    await boxOf(pane).fill(WORDS);
    // Another run and back: the words are still there.
    await backOf(messenger).click();
    await rowOf(messenger, OLD.desc).click();
    await expect(pane.getByText(OLD.report)).toBeVisible({ timeout: 15_000 });
    await expect(pane.getByText(CANNOT)).toBeVisible();
    await expect(pane.getByRole('textbox')).toHaveCount(0);
    await backOf(messenger).click();
    await rowOf(messenger, RUNNING.desc).click();
    await expect(boxOf(pane)).toHaveValue(WORDS);
    await expect(pane.getByText(SAYS)).toBeVisible({ timeout: 15_000 });

    await boxOf(pane).press('Enter');
    const sent = pane.getByTestId('run-sent');
    await expect(sent).toContainText('alpha에게 보냈어요 · 전하면 여기에 보여요', { timeout: 20_000 });
    await expect(boxOf(pane)).toHaveValue('');
    await expect(pane.getByText(WORDS)).toHaveCount(0); // never shown as said to it before alpha passed it on

    // What alpha got: its own transcript in this HOME.
    const prompt = () =>
      fs
        .readFileSync(files.lead, 'utf8')
        .split('\n')
        .filter((l) => l.includes('⟨run:'))
        .map((l) => String((JSON.parse(l) as { message: { content: unknown } }).message.content).split('\n'));
    await expect.poll(() => prompt().length, { timeout: 20_000 }).toBe(1);
    const [head, line, ...words] = prompt()[0];
    expect(head).toMatch(/^\[사장 · 메신저 · \d\d-\d\d \d\d:\d\d\] ⟨m:[a-z2-7]{8}⟩ ⟨run:e2e0a⟩$/);
    expect(line).toContain(`서브에이전트 e2e0a ("${RUNNING.desc}")에게 전할 글이에요. SendMessage 로`);
    expect(words).toEqual([WORDS]);

    // 대화 열기: the panel steps aside for alpha's conversation.
    await sent.getByRole('button', { name: '대화 열기' }).click();
    await expect(panelOf(messenger)).toHaveCount(0);
    const conv = messenger.getByRole('region', { name: 'alpha 대화' });
    const bubble = conv.locator('[data-from="boss"]').filter({ hasText: WORDS });
    await expect(bubble.getByTestId('to-run')).toHaveText(`→ ${RUNNING.desc}`, { timeout: 20_000 });
    await expect(bubble).not.toContainText('SendMessage');
    await expect(conv.getByText(PASSING_ON).first()).toBeVisible({ timeout: 20_000 });

    // alpha passes it on: its words come up in the run, and the line goes.
    await conv.getByTestId('runs-open').click();
    await rowOf(messenger, RUNNING.desc).click();
    await expect(sent).toBeVisible();
    appendSubagent(files.running.file, { agentId: 'e2e0a', at: files.at }, [{ lead: WORDS }], files.running.next);
    await expect(pane.locator('[data-from="peer"]').filter({ hasText: WORDS })).toBeVisible({ timeout: 15_000 });
    await expect(sent).toHaveCount(0);
  });
});

const T241 = path.join(__dirname, '../../../agent-tycoon/artifacts/t241');
const DIRECT_WORDS = '안 읽은 표시는 그대로 두고 목록만 다시 그려 주세요';
const LATE_WORDS = '다음엔 배포 로그도 같이 봐 주세요';

test.describe('T-241 desktop', () => {
  test.use({
    viewport: { width: 1440, height: 900 },
    standaloneOptions: { ...OPTIONS, scenarios: [handsOver(true)] },
  });

  test('the owner writes straight to a running sub-agent and sees it arrive; to an ended one, through its Lead @area:messenger', async ({
    page,
    standalone,
  }) => {
    test.slow();
    expect(standalone.port).not.toBe(18240);
    await handOver(page, standalone);
    const messenger = await openMessenger(page);
    await page.getByTestId('hud-title-messenger').getByRole('button', { name: '최대화' }).click();
    await expect(lineOf(messenger)).toHaveText('맡긴 일 · 1 실행 중', { timeout: 20_000 });
    await lineOf(messenger).click();
    await rowOf(messenger, RUNNING.desc).click();
    const pane = panelOf(messenger).getByTestId('run-conversation');
    // Its session's hooks gave it the owner's mark: the box says the words go straight to it.
    await expect(boxOf(pane)).toHaveAttribute('placeholder', '서브에이전트에게 바로 전해요', {
      timeout: 20_000,
    });
    await boxOf(pane).fill(DIRECT_WORDS);
    await boxOf(pane).press('Enter');
    const sent = pane.getByTestId('run-sent');
    await expect(sent).toHaveText('전해졌어요', { timeout: 20_000 }); // its next tool call's hook took them
    await expect(boxOf(pane)).toHaveValue('');
    // In the run, the owner's own bubble, with nothing of the mark.
    const bubble = pane.locator('[data-from="boss"]').filter({ hasText: DIRECT_WORDS });
    await expect(bubble).toBeVisible({ timeout: 15_000 });
    await expect(pane.getByText('⟨owner', { exact: false })).toHaveCount(0);
    await expect(sent.getByRole('button', { name: '대화 열기' })).toHaveCount(0); // alpha had nothing to pass on
    await page.mouse.move(720, 10);
    await page.screenshot({ path: path.join(T241, 'direct-delivered.png') });

    // The ended one: today's way, through alpha.
    await backOf(messenger).click();
    await rowOf(messenger, ENDED.desc).click();
    await expect(pane.getByText('인증서가 끝난 게 이유였어요.')).toBeVisible({ timeout: 15_000 });
    await expect(boxOf(pane)).toHaveAttribute('placeholder', 'alpha를 거쳐 전해요');
    await boxOf(pane).fill(LATE_WORDS);
    await boxOf(pane).press('Enter');
    await expect(pane.getByTestId('run-sent')).toContainText(
      'alpha에게 보냈어요 · 전하면 여기에 보여요',
      { timeout: 20_000 },
    );
    await expect(pane.locator('[data-from="boss"]')).toHaveCount(0);
    await page.mouse.move(720, 10);
    await page.screenshot({ path: path.join(T241, 'ended-relay.png') });
  });
});

test.describe('phone', () => {
  test.use({ ...PHONE, standaloneOptions: OPTIONS });

  test("on a phone a Lead's sub-agents come up in a sheet over its conversation @area:mobile", async ({ page, standalone }) => {
    test.slow();
    expect(standalone.port).not.toBe(18240);
    await handOver(page, standalone);
    const messenger = await openMessenger(page);
    await messenger.getByRole('button', { name: '‹ 목록' }).tap();
    await expect(lineOf(messenger)).toHaveText('맡긴 일 · 1 실행 중', { timeout: 20_000 });
    await lineOf(messenger).tap();
    const panel = panelOf(messenger);
    const rows = panel.getByTestId('run-row');
    await expect(rows.filter({ visible: true })).toHaveCount(1); // 오늘 끝남 starts folded on a phone
    await expect(panel.getByTestId('runs-today')).not.toHaveAttribute('open');
    await expect(messenger.getByRole('region', { name: 'alpha 대화' }).getByTestId('runs-open')).toBeVisible();
    await expect(page.getByTestId('update-notice')).toHaveCount(0, { timeout: 40_000 }); // it lies over the tabs, and leaves by itself
    await page.screenshot({ path: path.join(ARTIFACTS, 'panel-list-phone.png') });

    await rows.first().tap();
    const pane = panel.getByTestId('run-conversation');
    await expectRunning(pane, (l) => l.tap());
    // The composer fits the screen, its button a finger wide.
    const composer = pane.getByTestId('run-composer');
    const [box, button] = [(await composer.boundingBox())!, (await composer.getByRole('button', { name: '보내기' }).boundingBox())!];
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(PHONE.viewport.width);
    expect(box.y + box.height).toBeLessThanOrEqual(PHONE.viewport.height);
    expect(button.height).toBeGreaterThanOrEqual(44);
    await page.screenshot({ path: path.join(ARTIFACTS, 'panel-run-phone.png') });

    await backOf(messenger).tap();
    await panel.getByTestId('runs-today').locator('summary').tap();
    await rowOf(messenger, ENDED.desc).tap();
    await expect(pane.getByText('인증서가 끝난 게 이유였어요.')).toBeVisible({ timeout: 15_000 });
    await expect(boxOf(pane)).toHaveValue(''); // an ended one can be told too, and keeps its own words
    await backOf(messenger).tap();
    await panel.getByTestId('runs-today').locator('summary').tap();
    await rowOf(messenger, CODEX.title).tap();
    await expectCodex(pane, (l) => l.tap());
    await panel.getByRole('button', { name: '맡긴 일 닫기' }).tap();
    await expect(panel).toHaveCount(0);
  });
});

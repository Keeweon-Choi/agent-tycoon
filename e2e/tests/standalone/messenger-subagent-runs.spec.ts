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
 * T-248: a Lead's Workers are in the same line (맡긴 일 · 1 실행 중 · Worker 1명) and the panel's first group, as the
 * list's own rows. T-376: on a desktop pressing one turns the panel into that Worker's own conversation, as a run's
 * (no tab of its own; the owner writes to it there), split in two it goes into the other pane, and on a phone the
 * sheet gives way to its own page.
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
import { openConversation, openMessenger, sendMessage } from '../../helpers/messenger';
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
const T248 = path.join(__dirname, '../../../agent-tycoon/artifacts/t248');
const T254 = path.join(__dirname, '../../../agent-tycoon/artifacts/t254');
const T376 = path.join(__dirname, '../../../agent-tycoon/artifacts/t376');
const TO_WORKER = '목록 정렬은 그대로 두고 시험만 한 번 더 돌려 주세요';
const WORKER_SAYS = '네, 시험만 한 번 더 돌릴게요.';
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

/** T-376: alpha's Worker answers the owner's words. */
const workerAnswers = () =>
  claudeScenario('alpha-worker answers the owner')
    .forAgent('alpha-worker')
    .onPrompt(TO_WORKER)
    .at(300)
    .appendJsonl(buildAssistantTextRecord(WORKER_SAYS))
    .build();

const OPTIONS: LaunchStandaloneOptions = {
  agents: [{ name: 'alpha' }],
  scenarios: [handsOver(false), workerAnswers()],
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

  test("a Lead's sub-agents open in a panel beside its conversation @area:messenger", async ({ page, standalone, browser }) => {
    test.slow();
    expect(standalone.port).not.toBe(18240); // a daemon of our own, never the real one
    const made = await standalone.agty(['worker', 'add', 'alpha', 'alpha-worker']);
    expect(made.code, made.stderr).toBe(0);
    // T-254: nothing runs yet. The line and the head's button are there for the Worker, each with a grey dot
    // where the running one's blue dot would be.
    await expect(await ringOf(page, 'alpha')).toHaveAttribute('data-ring', 'idle', { timeout: 45_000 });
    const before = await openConversation(page, 'alpha');
    const idle = lineOf(await openMessenger(page));
    await expect(idle).toHaveText(/^맡긴 일 · 오늘 \d+개 · Worker 1명$/, { timeout: 20_000 }); // what ended today, nothing running
    await expect(idle.locator('.runs-live-dot[data-idle]')).toHaveCount(1, { timeout: 20_000 });
    await expect(idle).not.toHaveAttribute('data-live', 'true');
    await expect(before.getByTestId('runs-open')).toHaveText(/^맡긴 일 · 오늘 \d+개$/);
    await expect(before.getByTestId('runs-open').locator('.runs-live-dot[data-idle]')).toHaveCount(1);
    await page.mouse.move(720, 10);
    await page.screenshot({ path: path.join(T254, 'desktop-idle.png') });
    const started = await standalone.agty(['worker', 'start', 'alpha-worker']); // T-376: it answers the owner below
    expect(started.code, started.stderr).toBe(0);
    await handOver(page, standalone);

    const messenger = await openMessenger(page);
    await page.getByTestId('hud-title-messenger').getByRole('button', { name: '최대화' }).click();
    const line = lineOf(messenger);
    await expect(line).toHaveText('맡긴 일 · 1 실행 중 · Worker 1명', { timeout: 20_000 });
    await expect(line.locator('.runs-live-dot:not([data-idle])')).toHaveCount(1); // blue again while one runs
    await expect(messenger.getByTestId('workers-alpha')).toHaveCount(0); // the Workers' own fold is gone (T-248)
    await expect(messenger.getByTestId('run-tab')).toHaveCount(0); // no run tabs any more
    await page.mouse.move(720, 10);
    await page.screenshot({ path: path.join(T248, 'desktop-list.png') });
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
    await page.screenshot({ path: path.join(T248, 'desktop-panel.png') });

    // T-248: the Worker is the first group, a person's row above the runs. T-376: pressing it turns the panel into
    // its own conversation, as a run's: alpha's stays the one tab and the conversation beside it.
    const workers = panel.getByTestId('runs-workers');
    await expect(workers.locator('h3')).toHaveText('Worker1');
    const person = panel.getByTestId('runs-worker-alpha-worker');
    await expect(person).toContainText('alpha-worker');
    expect((await person.boundingBox())!.y).toBeLessThan((await rows.first().boundingBox())!.y);
    await person.getByRole('button', { name: 'alpha-worker' }).click();
    const workerConv = panel.getByRole('region', { name: 'alpha-worker 대화' });
    await expect(workerConv).toBeVisible();
    await expect(backOf(messenger)).toBeVisible(); // ‹ 맡긴 일 stays over it
    await expect(conv).toBeVisible();
    const tabs = messenger.getByRole('navigation', { name: '열린 대화' }).getByRole('tab');
    await expect(tabs).toHaveCount(1); // no tab of its own
    await expect(tabs).toHaveText('alpha');
    await expect(tabs).toHaveAttribute('aria-selected', 'true');
    await expect(workerConv.getByTestId('runs-open')).toHaveCount(0); // no panel of its own inside the panel
    await expect(page.getByTestId('lead-runs-panel')).toHaveCount(1);
    // The owner writes to the Worker from the panel: the words and its answer are in its conversation, not alpha's.
    const workerBox = workerConv.getByRole('textbox', { name: '보낼 글' });
    await expect(workerBox).toBeVisible();
    const [boxRect, panelRect] = [(await workerBox.boundingBox())!, (await panel.boundingBox())!];
    expect(boxRect.x + boxRect.width).toBeLessThanOrEqual(panelRect.x + panelRect.width + 1); // nothing cut at its width
    expect(boxRect.y + boxRect.height).toBeLessThanOrEqual(panelRect.y + panelRect.height + 1);
    await workerBox.fill(TO_WORKER);
    await workerBox.press('Enter');
    await expect(workerConv.locator('[data-from="boss"]').filter({ hasText: TO_WORKER })).toBeVisible({ timeout: 20_000 });
    await expect(workerConv.getByText(WORKER_SAYS).first()).toBeVisible({ timeout: 45_000 });
    await expect(conv.getByText(TO_WORKER)).toHaveCount(0);
    await expect(conv.getByRole('textbox', { name: '보낼 글' })).toHaveValue(''); // alpha's own draft is apart
    await page.mouse.move(720, 10);
    await page.screenshot({ path: path.join(T376, 'desktop-worker-in-panel.png') });
    // The owner's PC (125 %): the same screen at device scale 1.25, in a second page with this one's login.
    const scaled = await browser.newContext({ storageState: await page.context().storageState(), viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1.25, locale: 'ko-KR' });
    try {
      const other = await scaled.newPage();
      await other.goto(standalone.hostUrl);
      const shown = await openMessenger(other);
      const max = other.getByTestId('hud-title-messenger').getByRole('button', { name: '최대화' });
      if (await max.isVisible()) await max.click();
      await lineOf(shown).click();
      await panelOf(shown).getByTestId('runs-worker-alpha-worker').getByRole('button', { name: 'alpha-worker' }).click();
      await expect(panelOf(shown).getByRole('region', { name: 'alpha-worker 대화' }).getByText(WORKER_SAYS).first()).toBeVisible({ timeout: 20_000 });
      await other.mouse.move(720, 10);
      await other.screenshot({ path: path.join(T376, 'desktop-worker-in-panel-125.png') });
    } finally {
      await scaled.close();
    }
    await backOf(messenger).click(); // ‹ 맡긴 일: the list again
    await expect(workerConv).toHaveCount(0);
    await expect(rows).toHaveCount(6);
    await expect(tabs).toHaveCount(1);

    // The find field names the Worker: its row stands under alpha again (the list's, not the panel's).
    await messenger.getByRole('searchbox', { name: '대화 목록에서 찾기' }).fill('alpha-wor');
    const listed = messenger.getByRole('list', { name: '연락처' });
    await expect(listed.getByRole('button', { name: 'alpha-worker' })).toBeVisible();
    await messenger.getByRole('searchbox', { name: '대화 목록에서 찾기' }).fill('');
    await expect(listed.getByRole('button', { name: 'alpha-worker' })).toHaveCount(0);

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

    // T-248: alpha-worker in the other pane: one panel in the page, alpha's, and the Worker's conversation is not covered.
    const find = messenger.getByRole('searchbox', { name: '대화 목록에서 찾기' });
    await find.fill('alpha-wor');
    await messenger.getByTestId('split-pane-1').click(); // the focus goes to the empty pane
    await messenger.getByRole('list', { name: '연락처' }).getByRole('button', { name: 'alpha-worker' }).click();
    const second = messenger.getByTestId('split-pane-1');
    await expect(second.getByRole('region', { name: 'alpha-worker 대화' })).toBeVisible();
    await expect(second.getByRole('textbox', { name: '보낼 글' })).toBeVisible();
    await expect(second.getByTestId('runs-open')).toBeVisible(); // its head's button still opens the same panel
    await expect(page.getByTestId('lead-runs-panel')).toHaveCount(1);
    await expect(first.getByTestId('lead-runs-panel')).toBeVisible();
    await expect(second.getByTestId('lead-runs-panel')).toHaveCount(0);
    await find.fill('');
    await page.mouse.move(720, 10);
    await page.screenshot({ path: path.join(T248, 'desktop-split.png') });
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
    await expect(panelOf(again).getByTestId('runs-worker-alpha-worker')).toBeVisible();
    await page.screenshot({ path: path.join(T248, 'desktop-pixel.png') });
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
    const made = await standalone.agty(['worker', 'add', 'alpha', 'alpha-worker']);
    expect(made.code, made.stderr).toBe(0);
    await handOver(page, standalone);
    const messenger = await openMessenger(page);
    await messenger.getByRole('button', { name: '‹ 목록' }).tap();
    await expect(lineOf(messenger)).toHaveText('맡긴 일 · 1 실행 중 · Worker 1명', { timeout: 20_000 });
    await lineOf(messenger).tap();
    const panel = panelOf(messenger);
    const rows = panel.getByTestId('run-row');
    await expect(rows.filter({ visible: true })).toHaveCount(1); // 오늘 끝남 starts folded on a phone
    await expect(panel.getByTestId('runs-today')).not.toHaveAttribute('open');
    await expect(messenger.getByRole('region', { name: 'alpha 대화' }).getByTestId('runs-open')).toBeVisible();
    await expect(page.getByTestId('update-notice')).toHaveCount(0, { timeout: 40_000 }); // it lies over the tabs, and leaves by itself
    await page.screenshot({ path: path.join(ARTIFACTS, 'panel-list-phone.png') });
    await page.screenshot({ path: path.join(T248, 'phone-sheet.png') });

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

    // T-248: a Worker's row in the sheet opens its conversation, and the sheet gives way to it.
    await messenger.getByRole('region', { name: 'alpha 대화' }).getByTestId('runs-open').tap();
    await panel.getByTestId('runs-worker-alpha-worker').getByRole('button', { name: 'alpha-worker' }).tap();
    await expect(panel).toHaveCount(0);
    await expect(messenger.getByRole('region', { name: 'alpha-worker 대화' }).getByTestId('runs-open')).toBeVisible();
  });
});

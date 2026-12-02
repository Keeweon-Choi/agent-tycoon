/**
 * T-212/T-213: the busy office the 현황판's 요약 and 프로젝트 specs share. Five projects (engine agents run by
 * the engine fake): alpha ends its 자동 복구 turn on a question, beta works on two issues with a job running
 * and one that failed, gamma works with a sub-agent, delta rests with a blocked issue, echo is switched off.
 * Two issues wait in 검토 and one ended today. beta runs on a chosen model and reports its context. The jobs are started from beta's folder with the fixture's
 * `agty()`, as its own shell would; the issues are filed the same way.
 */
import type { Locator, Page } from '@playwright/test';

import { openOfficeWindow } from '../../server/src/agent-tycoon/testHome';
import { expect } from '../fixtures/standalone';
import { claudeScenario } from './mock-claude';
import type { StandaloneSession } from './standalone';
import { buildAssistantTextRecord, buildAssistantToolUseRecord, buildAssistantUsageRecord, buildTurnDurationRecord } from './team';

export const QUESTION = '배포 전 검사가 끝났어요. 지금 배포할까요?';
/** How long the working Leads stay at work: past the end of a spec. */
const WORK_MS = 6 * 60_000;
/** A running command's output, a little apart: the session is busy and not stuck on a permission. */
const TICK_MS = 4_000;
/** beta's context so far, as its transcript reports it. */
const BETA_CONTEXT_TOKENS = 124_000;

/** beta's turn: one command that keeps printing (bash_progress), as a long test run does. Its first record
 *  carries the token usage a real turn reports, the context gauge's figure (T-213). */
function keepsRunning() {
  let s = claudeScenario('beta keeps working')
    .forAgent('beta')
    .onPrompt('자동 복구')
    .at(200)
    .appendJsonl(buildAssistantUsageRecord(BETA_CONTEXT_TOKENS))
    .at(300)
    .appendJsonl(buildAssistantToolUseRecord('tu-beta', 'Bash', { command: 'npm run e2e' }));
  for (let at = 300 + TICK_MS; at < WORK_MS; at += TICK_MS)
    s = s.at(at).appendJsonl({ type: 'progress', parentToolUseID: 'tu-beta', data: { type: 'bash_progress', output: '.' } });
  return s.at(WORK_MS).appendJsonl(buildTurnDurationRecord()).build();
}

export const busyScenarios = [
  claudeScenario('alpha asks once it is back')
    .forAgent('alpha')
    .onPrompt('자동 복구')
    .at(300)
    .appendJsonl(buildAssistantTextRecord(QUESTION))
    .at(400)
    .appendJsonl(buildTurnDurationRecord())
    .build(),
  keepsRunning(),
  // gamma hands a piece of work to a sub-agent that is still at it.
  claudeScenario('gamma hands work to a sub-agent')
    .forAgent('gamma')
    .onPrompt('자동 복구')
    .at(300)
    .appendJsonl(buildAssistantToolUseRecord('tu-sub', 'Task', { description: '공지 화면 조사', prompt: 'look' }))
    .at(WORK_MS)
    .appendJsonl(buildTurnDurationRecord())
    .build(),
];

export const busyAgents = [{ name: 'alpha' }, { name: 'beta', model: 'claude-opus-4-5' }, { name: 'gamma' }, { name: 'delta' }, { name: 'echo', running: false }];

export async function agty(standalone: StandaloneSession, args: string[], cwd?: string) {
  const r = await standalone.agty(args, cwd ? { cwd } : {});
  expect(r.code, `agty ${args.join(' ')}: ${r.stdout}${r.stderr}`).toBe(0);
}

/** The issues and the jobs of the scene, filed as the agents' own shells would. */
export async function fileTheWork(standalone: StandaloneSession) {
  const add = (title: string, project: string, status: string) => agty(standalone, ['task', 'add', title, '--project', project, '--status', status]);
  await add('설정 화면의 모델 목록', 'beta', 'doing'); // T-1
  await add('긴 답이 4000자에서 잘림', 'beta', 'doing'); // T-2, beta's latest change
  await add('공지를 누가 받았는지', 'gamma', 'doing'); // T-3
  await add('폰 터미널의 Face ID 단추', 'beta', 'review'); // T-4
  await add('알림 소리 끄기', 'gamma', 'review'); // T-5
  await add('배포 열쇠를 기다려요', 'delta', 'blocked'); // T-6
  await add('로그인 화면 글자 크기', 'gamma', 'done'); // T-7
  const cwd = standalone.agentFolder('beta');
  await agty(standalone, ['job', '-d', '배포 전 검사', "echo 'checking'; exit 1"], cwd);
  await agty(standalone, ['job', '-d', 'e2e 묶음', 'sleep 600'], cwd);
}

/** The 현황판 window, opened (or as a reload restored it) and maximized, on the tab named `tab`. */
export async function openBoardTab(page: Page, tab: string): Promise<Locator> {
  const win = page.locator('[data-hud-window="office"]');
  // A reload restores the window as it was (maximized, the icon hidden behind it); otherwise open it.
  await win.or(page.locator('[data-hud-id="icon:office"] button')).first().waitFor();
  if (!(await win.isVisible())) await openOfficeWindow(page);
  const max = win.getByRole('button', { name: '최대화', exact: true });
  if (await max.isVisible()) await max.click();
  await win.getByRole('button', { name: tab, exact: true }).click();
  return win;
}

import { beforeEach, describe, expect, it } from 'vitest';

import { applyBoardDelta } from '../../../core/src/agent-tycoon/taskBoardDelta.js';
import type {
  BoardTask,
  ContextLimitBasis,
  OfficeOrchestrator,
  OfficeSnapshot,
} from '../../../core/src/messages.js';
import { setLanguage } from '../i18n/index.js';
import { engineHandleMessage, engineResetForTests } from './engineStore.js';
import { describeActivity } from './ez/activity.js';
import { fatigueText } from './ez/fatigueState.js';
import {
  actionToastDuration,
  agtyConnectionLost,
  agtyGetSnapshot,
  agtyHandleMessage,
  agtyOwnToast,
  agtyResetForTests,
  agtyToast,
  codexUsageCheckStarted,
  ezContext,
  fatigueFor,
  identityForAgent,
  panelAvailable,
} from './officeStore.js';

beforeEach(() => setLanguage('ko'));

it('keeps the default toast durations when no custom duration is supplied', () => {
  agtyResetForTests();
  agtyToast('name', 'text', 'ok');
  expect(actionToastDuration(agtyGetSnapshot().toast!)).toBe(4_000);
  agtyToast('name', 'text', 'error');
  expect(actionToastDuration(agtyGetSnapshot().toast!)).toBe(8_000);
});

it('the \ud130\ubbf8\ub110 tab shows only when the host allows terminals (T-0052)', () => {
  agtyResetForTests();
  expect(panelAvailable('terminal')).toBe(false);
  agtyHandleMessage({ type: 'officeAccess', readOnly: false, terminal: true });
  expect(panelAvailable('terminal')).toBe(true);
  agtyHandleMessage({ type: 'officeAccess', readOnly: false });
  expect(panelAvailable('terminal')).toBe(false);
});

it('only the answer to a click goes over the windows; pushed notices stay under them', () => {
  agtyResetForTests();
  const task = (id: string, status: BoardTask['status']) => ({ id, project: 'p', status, assignee: { assignmentId: 'a', name: 'Wren' } }) as BoardTask;
  agtyHandleMessage({ type: 'taskBoard', tasks: [task('T-1', 'doing')] });
  const under = (tone: string) => {
    expect(agtyGetSnapshot().toast).toMatchObject({ tone });
    expect(agtyGetSnapshot().toast).not.toHaveProperty('own');
  };
  agtyHandleMessage({ type: 'taskBoard', tasks: [task('T-1', 'review')] }); // review waiting
  under('info');
  agtyHandleMessage({ type: 'taskBoard', tasks: [task('T-1', 'review')], error: 'refused' });
  under('error');
  agtyHandleMessage({ type: 'characterRefused', key: 'alpha', reason: 'full' });
  under('error');
  agtyToast('name', 'a later result', 'ok');
  under('ok');
  agtyOwnToast('name', 'copied', 'ok');
  expect(agtyGetSnapshot().toast?.own).toBe(true);
});

it('a refused look is told in a toast, in the viewer language (CH-1)', () => {
  agtyResetForTests();
  agtyHandleMessage({ type: 'characterRefused', key: 'alpha', reason: 'full' });
  expect(agtyGetSnapshot().toast).toMatchObject({ name: 'alpha', tone: 'error' });
  expect(agtyGetSnapshot().toast?.text).toContain('500');
  setLanguage('en');
  agtyHandleMessage({ type: 'characterRefused', key: 'alpha', reason: 'unknown' });
  expect(agtyGetSnapshot().toast?.text).toBe(
    'That character was not found; its look was not changed.',
  );
});

it('keeps the newest 200 office events', () => {
  agtyResetForTests();
  for (let i = 0; i < 205; i++) {
    agtyHandleMessage({
      type: 'officeEvent',
      ts: new Date(i * 1000).toISOString(),
      kind: 'test',
      summary: String(i),
    });
  }
  expect(agtyGetSnapshot().events).toHaveLength(200);
  expect(agtyGetSnapshot().events[0].summary).toBe('204');
  expect(agtyGetSnapshot().events[199].summary).toBe('5');
});

it('tracks a Codex usage check until its result arrives', () => {
  agtyResetForTests();
  codexUsageCheckStarted();
  expect(agtyGetSnapshot().codexUsageChecking).toBe(true);
  agtyHandleMessage({ type: 'codexUsageCheckResult', ok: true });
  expect(agtyGetSnapshot().codexUsageChecking).toBe(false);
});

it('keeps the agent CLI notice (and the answer to a button press that found nothing) until the next handshake', () => {
  agtyResetForTests();
  const notice = { type: 'agentCliState' as const, state: 'missing' as const, command: 'curl x' };
  agtyHandleMessage(notice);
  expect(agtyGetSnapshot().agentCli).toEqual(notice);
  agtyHandleMessage({ ...notice, again: true });
  expect(agtyGetSnapshot().agentCli?.again).toBe(true);
  // A full office sends none: the next connection's handshake clears the old notice.
  agtyHandleMessage({ type: 'officeAccess', readOnly: false });
  expect(agtyGetSnapshot().agentCli).toBeNull();
});

it("a reconnect's replayed feed adds no event twice (T-0025)", () => {
  agtyResetForTests();
  const feed = [0, 1, 2].map((i) => ({
    type: 'officeEvent' as const,
    ts: new Date(i * 1000).toISOString(),
    kind: 'test',
    summary: `e${i}`,
  }));
  for (const e of feed) agtyHandleMessage(e);
  for (const e of feed) agtyHandleMessage({ ...e }); // the resync sends the feed again
  agtyHandleMessage({ ...feed[2], summary: 'same second, other news' });
  expect(agtyGetSnapshot().events.map((e) => e.summary)).toEqual([
    'same second, other news',
    'e2',
    'e1',
    'e0',
  ]);
});

const orch = (over: Partial<OfficeOrchestrator> = {}): OfficeOrchestrator => ({
  name: 'alpha',
  dir: '/work/alpha',
  tab: 'room',
  order: 1,
  state: 'running',
  busy: false,
  remoteControl: { on: false, url: null },
  compactions: 0,
  alive: true,
  agentId: 5,
  ...over,
});
const state = (over: Partial<OfficeSnapshot> = {}): OfficeSnapshot => ({
  type: 'officeSnapshot',
  readOnly: true,
  tabs: [],
  orchestrators: [orch()],
  ...over,
});

describe('the EZ context', () => {
  beforeEach(agtyResetForTests);

  it('carries the daemon-checked user rules, one object per change', () => {
    expect(ezContext()).toEqual({});
    const rules = {
      type: 'ezRules' as const,
      tools: [],
      commands: [{ program: ['make'], emoji: '🚀', text: '\ubc30\ud3ec\ud558\ub294 \uc911' }],
    };
    agtyHandleMessage(rules);
    expect(ezContext().user).toBe(rules);
    expect(ezContext()).toBe(ezContext()); // memoized: one object per change, not per frame
    expect(describeActivity({ command: 'make deploy', toolName: 'Bash' }, ezContext()).text).toBe(
      '\ubc30\ud3ec\ud558\ub294 \uc911',
    );
    agtyResetForTests();
    expect(ezContext()).toEqual({});
  });
});

describe('identities from data', () => {
  it('carries the provider busy flag (T-0045): true only for busy:true', () => {
    const idOf = (busy: boolean | null) =>
      identityForAgent(5, state({ orchestrators: [orch({ busy })] }), null);
    expect(idOf(true)?.busy).toBe(true);
    expect(idOf(false)?.busy).toBe(false);
    expect(idOf(null)?.busy).toBe(false);
  });

  it('the hand-over hint is the engine nudge only', () => {
    agtyResetForTests();
    engineHandleMessage({
      type: 'engineState',
      projects: [
        {
          name: 'alpha',
          folder: '/w/a',
          room: 'a',
          wantRunning: true,
          live: true,
          compactionNudge: 2,
        },
      ],
    } as never);
    const office = state({ orchestrators: [orch({ compactions: 2, provider: 'engine' })] });
    agtyHandleMessage(office);
    agtyHandleMessage({
      type: 'agentContextUsage',
      id: 5,
      contextTokens: 170_000,
      maxContextTokens: 200_000,
    });
    expect(identityForAgent(5, office, null)?.handoff).toBe(true);
    expect(identityForAgent(5, office, null)?.engine).toBe(true);
    const plain = state({
      orchestrators: [orch({ name: 'plain', compactions: 2, provider: 'claude' })],
    });
    expect(identityForAgent(5, plain, null)?.handoff).toBe(false);
    engineResetForTests();
  });
});

describe('\ud53c\ub85c\ub3c4 per character (T-0026)', () => {
  beforeEach(agtyResetForTests);
  const context = (id: number, tokens: number, max = 200_000, limitBasis: ContextLimitBasis = 'reported') =>
    agtyHandleMessage({
      type: 'agentContextUsage',
      id,
      contextTokens: tokens,
      maxContextTokens: max,
      limitBasis,
    });
  const counted = (id: number, count: number, partial?: boolean) =>
    agtyHandleMessage({
      type: 'agentCompactions',
      id,
      count,
      ...(partial && { partial }),
      recent: Array.from({ length: count }, (_, i) => ({ at: 1_000 * (i + 1) })),
    });

  it('nothing before the first context report', () => {
    expect(fatigueFor(5)).toBeNull();
  });

  it("says the daemon's compaction count; a gauge that falls counts nothing", () => {
    context(7, 180_000);
    expect(fatigueFor(7)).toMatchObject({ value: 90, compactions: 0, yawn: true, rest: true });
    context(7, 20_000); // 90% -> 10% with no boundary record behind it: not a compaction
    expect(fatigueFor(7)).toMatchObject({ value: 10, compactions: 0, rest: false });
    counted(7, 1);
    expect(fatigueFor(7)).toMatchObject({ value: 10, compactions: 1, threshold: null, partial: false });
    counted(7, 2, true);
    // No threshold without a provider that names one: "휴식 ≥2" (the daemon saw only the tail).
    expect(fatigueFor(7)).toMatchObject({ compactions: 2, threshold: null, partial: true });
    expect(fatigueText(fatigueFor(7)!)).toBe('\ud53c\ub85c\ub3c4 10% · \ud734\uc2dd \u22652');
  });

  it('a window picked from the model name reads "≈"; an unknown one has no percent at all', () => {
    context(8, 100_000, 200_000, 'estimated');
    expect(fatigueText(fatigueFor(8)!)).toBe('\ud53c\ub85c\ub3c4 \u224850% · \ud734\uc2dd 0');
    expect(fatigueFor(8)?.basis).toBe('estimated');
    // a server that does not say (an older daemon) sent an estimate
    agtyHandleMessage({ type: 'agentContextUsage', id: 8, contextTokens: 100_000, maxContextTokens: 200_000 });
    expect(fatigueFor(8)?.basis).toBe('estimated');
    context(8, 52_000, 200_000, 'unknown');
    expect(fatigueFor(8)).toBeNull();
    expect(agtyGetSnapshot().contexts[8]).toMatchObject({ tokens: 52_000, basis: 'unknown' });
  });

  it("a row's own count (the engine's) counts, beside the drops this screen saw", () => {
    agtyHandleMessage(state({ orchestrators: [orch({ compactions: 2 })] }));
    context(5, 40_000);
    // An engine row carries the engine's count, the board's 컴팩션 N회 (10-22 18:26 the stat said
    // 1/2 beside a board's 2); no threshold unless the project has a nudge.
    expect(fatigueFor(5)).toMatchObject({
      value: 20,
      compactions: 2,
      threshold: null,
      rest: false,
    });
  });

  it("a Claude session (the row's neutral 0) shows the daemon's count", () => {
    agtyHandleMessage(state({ orchestrators: [orch()] }));
    context(5, 20_000);
    counted(5, 1);
    expect(fatigueFor(5)).toMatchObject({ value: 10, compactions: 1 });
  });

  it('M: an engine project its compactionNudge, a Claude session none; the renew is due once the context is full again', () => {
    const row = (extra: Partial<OfficeOrchestrator>) =>
      state({ orchestrators: [orch({ compactions: 1, ...extra })] });
    context(5, 100_000);
    agtyHandleMessage(row({ provider: 'claude', compactions: 0 }));
    expect(fatigueText(fatigueFor(5)!)).toBe('\ud53c\ub85c\ub3c4 50% · \ud734\uc2dd 0');
    const project = (compactionNudge?: number) =>
      engineHandleMessage({
        type: 'engineState',
        projects: [
          {
            name: 'alpha',
            folder: '/w/a',
            room: 'a',
            wantRunning: true,
            live: true,
            compactionNudge,
          },
        ],
      } as never);
    agtyHandleMessage(row({ provider: 'engine', compactions: 0 }));
    project(undefined);
    expect(fatigueText(fatigueFor(5)!)).toBe('\ud53c\ub85c\ub3c4 50% · \ud734\uc2dd 0');
    project(3);
    expect(fatigueText(fatigueFor(5)!)).toBe('\ud53c\ub85c\ub3c4 50% · \ud734\uc2dd 0/3');
    // 3 compactions reached: the renew is due at 85% fill (T-0116), not right after; no rest bubble (T-0047).
    agtyHandleMessage(row({ provider: 'engine', compactions: 3 }));
    context(5, 40_000);
    expect(fatigueFor(5)).toMatchObject({ value: 20, compactions: 3, threshold: 3, renew: false });
    context(5, 170_000);
    expect(fatigueFor(5)).toMatchObject({ value: 85, compactions: 3, renew: true });
    engineResetForTests();
  });

  it('a new session (renew, /clear) starts the count over: the daemon says zero', () => {
    context(5, 20_000);
    counted(5, 1);
    expect(fatigueFor(5)?.compactions).toBe(1);
    counted(5, 0);
    context(5, 10_000);
    expect(fatigueFor(5)).toMatchObject({ value: 5, compactions: 0 });
  });

  it("the user's ez-rules.json numbers apply", () => {
    agtyHandleMessage({ type: 'ezRules', tools: [], commands: [], fatigue: { tired: 10 } });
    context(9, 30_000);
    expect(fatigueFor(9)).toMatchObject({ value: 15, tone: 'tired', sweat: true });
    expect(fatigueFor(9)?.rest).toBe(false);
  });
});

it('keeps the tracked items per project, drops a project that sends none, and forgets them with the socket (U-48)', () => {
  agtyResetForTests();
  const item = { key: 'session:a', kind: 'session', title: 'a', status: 'doing', source: 'observed' } as const;
  agtyHandleMessage({ type: 'trackedItems', project: 'p1', items: [item] });
  agtyHandleMessage({ type: 'trackedItems', project: 'p2', items: [item] });
  expect(Object.keys(agtyGetSnapshot().tracked)).toEqual(['p1', 'p2']);
  agtyHandleMessage({ type: 'trackedItems', project: 'p1', items: [] });
  expect(Object.keys(agtyGetSnapshot().tracked)).toEqual(['p2']);
  agtyConnectionLost();
  expect(agtyGetSnapshot().tracked).toEqual({});
});

describe('T-299: the task board from a whole board and the deltas after it', () => {
  beforeEach(agtyResetForTests);
  const task = (id: string, status: BoardTask['status'], note?: string) =>
    ({ id, project: 'p', status, assignee: { assignmentId: 'a', name: 'Wren' }, ...(note && { note }) }) as BoardTask;

  it('a delta before any board changes nothing', () => {
    agtyHandleMessage({ type: 'taskBoardDelta', tasks: [task('T-1', 'doing')] });
    expect(agtyGetSnapshot().taskBoard).toBeNull();
  });

  it('a change, an add and a gone: the Tasks applyBoardDelta gives, removedAssignees and corrupt kept', () => {
    let tasks = [task('T-1', 'doing'), task('T-2', 'todo'), task('T-3', 'todo')];
    agtyHandleMessage({ type: 'taskBoard', tasks, removedAssignees: ['a_gone'], corrupt: 'unreadable' });
    for (const delta of [
      { tasks: [task('T-2', 'doing', 'changed')] },
      { tasks: [task('T-4', 'todo')] },
      { tasks: [], gone: ['T-1'] },
    ]) {
      agtyHandleMessage({ type: 'taskBoardDelta', ...delta });
      tasks = applyBoardDelta(tasks, delta);
      expect(agtyGetSnapshot().taskBoard?.tasks).toEqual(tasks);
    }
    expect(agtyGetSnapshot().taskBoard).toEqual({
      type: 'taskBoard',
      tasks: [task('T-2', 'doing', 'changed'), task('T-3', 'todo'), task('T-4', 'todo')],
      removedAssignees: ['a_gone'],
      corrupt: 'unreadable',
    });
  });

  it('a Task that goes to review through a delta raises the toast the whole board raises', () => {
    const toastAfter = (second: Parameters<typeof agtyHandleMessage>[0]) => {
      agtyResetForTests();
      agtyHandleMessage({ type: 'taskBoard', tasks: [task('T-1', 'doing')] });
      agtyHandleMessage(second);
      const { name, text, tone } = agtyGetSnapshot().toast ?? {};
      return { name, text, tone };
    };
    const whole = toastAfter({ type: 'taskBoard', tasks: [task('T-1', 'review')] });
    expect(whole.tone).toBe('info');
    expect(toastAfter({ type: 'taskBoardDelta', tasks: [task('T-1', 'review')] })).toEqual(whole);
  });
});

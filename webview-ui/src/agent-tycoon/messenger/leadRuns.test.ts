// T-231: a Lead's sub-agent runs and Codex tasks in the list: which, in which order, and only the times the daemon saw.
import { beforeAll, describe, expect, it, vi } from 'vitest';

import type { CodexTask, SubagentRun, WorkRun } from '../../../../core/src/messages.js';
import { en } from '../../i18n/en.js';

let m: typeof import('./leadRuns.js');
let clock: typeof import('./parts.js').clock;

beforeAll(async () => {
  vi.stubGlobal('window', {
    location: { protocol: 'http:', host: 'localhost', search: '?agtyMock=1' },
    addEventListener: () => {},
    removeEventListener: () => {},
  });
  m = await import('./leadRuns.js');
  ({ clock } = await import('./parts.js'));
  (await import('../../i18n/index.js')).setLanguage('en');
});

const MIN = 60_000;
const DAY = new Date(2026, 11, 3).getTime();
const NOW = DAY + 12 * 60 * MIN;
const iso = (ms: number) => new Date(ms).toISOString();
const run = (id: string, began: number, over: Partial<SubagentRun> = {}): SubagentRun => ({
  execution: `claude:${id}`,
  project: 'alpha',
  started: iso(began),
  seen: 'spawn',
  desc: id,
  ...over,
});
const done = (id: string, ended: number, over: Partial<SubagentRun> = {}) =>
  run(id, ended - 5 * MIN, { ended: iso(ended), endedBy: 'end', ...over });
const ids = (rows: { execution: string }[]) => rows.map((r) => r.execution.slice('claude:'.length));

describe('the runs under a Lead', () => {
  it('running first, the longest at the top; then five of those that ended today, newest first', () => {
    const ended = Array.from({ length: 7 }, (_, i) => done(`e${i}`, DAY + (i + 1) * 60 * MIN));
    const r = m.leadRuns([...ended, run('young', NOW - 2 * MIN), run('old', NOW - 40 * MIN)], 'alpha', DAY);
    expect(ids(r.running)).toEqual(['old', 'young']);
    expect(ids(r.today)).toEqual(['e6', 'e5', 'e4', 'e3', 'e2', 'e1', 'e0']);
    expect(ids(r.shownToday)).toEqual(['e6', 'e5', 'e4', 'e3', 'e2']);
  });

  it("another Lead's and yesterday's runs are not listed; a Worker's count for its project", () => {
    const r = m.leadRuns(
      [
        run('theirs', NOW - MIN, { project: 'beta', spawner: 'alpha' }),
        done('yesterday', DAY - MIN),
        done('worker', NOW - MIN, { spawner: 'alpha-worker' }),
      ],
      'alpha',
      DAY,
    );
    expect(r.running).toEqual([]);
    expect(ids(r.today)).toEqual(['worker']);
  });

  it('the head: what runs, else how many ended today, else no fold', () => {
    const head = (runs: SubagentRun[]) => m.foldHead(m.leadRuns(runs, 'alpha', DAY));
    expect(head([run('a', NOW), run('b', NOW), done('c', NOW)])).toBe('Handed over · 2 running');
    expect(head([done('c', NOW), done('d', NOW)])).toBe('Handed over · 2 today');
    expect(head([done('y', DAY - MIN)])).toBeNull();
    expect(head([])).toBeNull();
  });

  it('a run read of only at start-up has no start and no end drawn; one released by a restart has no end', () => {
    const r = m.leadRuns(
      [
        run('replayed', NOW - 10 * MIN, { seen: 'replay' }),
        done('replayedEnd', NOW - 3 * MIN, { seen: 'replay' }),
        done('restart', NOW - 2 * MIN, { endedBy: 'restart' }),
        done('seen', NOW - MIN),
      ],
      'alpha',
      DAY,
    );
    const text = (id: string) => m.runStateText([...r.running, ...r.today].find((x) => x.execution === `claude:${id}`)!, NOW);
    expect(r.running[0].start).toBeNull();
    expect(text('replayed')).toBe('Running');
    expect(text('replayedEnd')).toBe('End not confirmed');
    expect(text('restart')).toBe('End not confirmed');
    expect(text('seen')).toBe(`Ended ${clock(NOW - MIN)}`);
  });

  it('a row says what it was asked to do, else what it is and when it began', () => {
    expect(m.runTitle('Redraw the screen', NOW)).toBe('Redraw the screen');
    expect(m.runTitle(undefined, NOW)).toBe(`Sub-agent · started ${clock(NOW)}`);
    expect(m.runTitle(undefined, null)).toBe('Sub-agent');
    expect(m.runStateText({ running: true, start: NOW - 12 * MIN, end: null }, NOW)).toBe('Running 12 min');
    expect(m.runStateText({ running: true, start: NOW - 20_000, end: null }, NOW)).toBe('Running');
  });
});

describe('Codex tasks among them', () => {
  const task = (id: string, began: number, over: Partial<CodexTask> = {}): CodexTask => ({
    id,
    project: 'alpha',
    state: 'running',
    started: iso(began),
    title: id,
    ...over,
  });
  const over = (id: string, ended: number, state: CodexTask['state'] = 'done', more: Partial<CodexTask> = {}) =>
    task(id, ended - 5 * MIN, { state, ended: iso(ended), ...more });
  const all = (rows: { execution: string }[]) => rows.map((r) => r.execution);

  it('both kinds in one order and one count: running and limit-waiting first, then what ended today, one cap', () => {
    const r = m.leadRuns([run('sub', NOW - 20 * MIN), done('subDone', NOW - 4 * MIN)], 'alpha', DAY, [
      task('work', NOW - 30 * MIN),
      task('wait', NOW - 10 * MIN, { state: 'limit' }),
      task('queued', NOW, { started: null }),
      over('fine', NOW - 6 * MIN),
      over('bad', NOW - 2 * MIN, 'failed'),
      over('halted', NOW - 8 * MIN, 'stopped'),
      over('yesterday', DAY - MIN),
      over('a', NOW - 50 * MIN),
      over('b', NOW - 60 * MIN),
    ]);
    expect(all(r.running)).toEqual(['codex:work', 'claude:sub', 'codex:wait']);
    expect(m.foldHead(r)).toBe('Handed over \u00b7 3 running');
    expect(all(r.today)).toEqual(['codex:bad', 'claude:subDone', 'codex:fine', 'codex:halted', 'codex:a', 'codex:b']);
    expect(all(r.shownToday)).toEqual(all(r.today).slice(0, 5));
  });

  it("a Codex Worker's runs and another project's are not listed", () => {
    const r = m.leadRuns([], 'alpha', DAY, [
      task('workers', NOW, { agent: 'alpha-codex' }),
      task('theirs', NOW, { project: 'beta' }),
    ]);
    expect([r.running, r.today]).toEqual([[], []]);
    expect(m.foldHead(r)).toBeNull();
  });

  it('the list line and the head button: runs and Workers are counted apart (T-248)', () => {
    const running = m.leadRuns([run('a', NOW - MIN), run('b', NOW - MIN)], 'alpha', DAY);
    const ended = m.leadRuns([done('c', NOW - MIN)], 'alpha', DAY);
    const none = m.leadRuns([], 'alpha', DAY);
    expect(m.lineHead(running, 2)).toBe('Handed over \u00b7 2 running \u00b7 Workers 2');
    expect(m.lineHead(running, 0)).toBe('Handed over \u00b7 2 running');
    expect(m.lineHead(ended, 2)).toBe('Handed over \u00b7 1 today \u00b7 Workers 2');
    expect(m.lineHead(ended, 0)).toBe('Handed over \u00b7 1 today');
    expect(m.lineHead(none, 2)).toBe('Handed over \u00b7 Workers 2');
    expect(m.lineHead(none, 0)).toBeNull();
    // The head button has no room for the count.
    expect(m.foldHead(none, 2)).toBe('Handed over');
    expect(m.foldHead(running, 2)).toBe('Handed over \u00b7 2 running');
    expect(m.foldHead(none)).toBeNull();
  });

  it.each<[CodexTask, string]>([
    [task('x', NOW - 12 * MIN), 'Running 12 min'],
    [task('x', NOW - MIN, { state: 'limit', resetAt: iso(NOW + 90 * MIN) }), 'Waiting for limit \u00b7 Resets in 1 hr 30 min'],
    [task('x', NOW - MIN, { state: 'limit' }), 'Waiting for limit'],
    [over('x', NOW - MIN), 'Ended @'],
    [over('x', NOW - MIN, 'failed'), 'Failed @'],
    [over('x', NOW - MIN, 'stopped'), 'Stopped @'],
  ])('how it stands: %#', (x, want) => {
    const { running, today } = m.leadRuns([], 'alpha', DAY, [x]);
    const [row] = [...running, ...today];
    const words = want.replace('@', clock(NOW - MIN));
    expect(m.runStateText(row, NOW)).toBe(words);
    // The pane says the same, by the daemon's answer.
    const state: WorkRun['state'] = x.state === 'done' ? 'finished' : x.state === 'failed' || x.state === 'stopped' ? x.state : 'running';
    expect(m.runStateText(m.paneState(row, { state, fileMissing: false }), NOW)).toBe(words);
    expect(m.runStateText(m.paneState(null, { state, fileMissing: false, ...(x.ended && { ended: x.ended }) }), NOW)).toBe(
      row.running ? en['devroom.sub.running'] : words,
    );
  });

  it('its title, else its spec; one no longer listed is a Codex task', () => {
    const name = (x: CodexTask) => m.runName(m.leadRuns([], 'alpha', DAY, [x]).running[0], `codex:${x.id}`);
    expect(name(task('x', NOW, { title: 'Fix the login' }))).toBe('Fix the login');
    expect(name(task('x', NOW, { title: null, spec: 'login.md' }))).toBe('login.md');
    expect(m.runName(null, 'codex:gone')).toBe('Codex');
    expect(m.runName(null, 'claude:gone')).toBe('Sub-agent');
  });
});

describe('the pane state', () => {
  const answer = (over: Partial<WorkRun>): WorkRun => ({ state: 'running', fileMissing: false, ...over });
  const row = { execution: 'claude:a', run: run('a', NOW - 9 * MIN), running: true, start: NOW - 9 * MIN, end: null };
  const words = (...a: Parameters<typeof m.paneState>) => m.runStateText(m.paneState(...a), NOW);

  it("is the daemon's answer, with the list's times where the list has them", () => {
    expect(words(row, undefined)).toBe('Running 9 min');
    expect(words(row, answer({ started: iso(NOW - 10 * MIN) }))).toBe('Running 9 min'); // one number in both places
    expect(words(null, answer({ started: iso(NOW - 10 * MIN) }))).toBe('Running 10 min');
    expect(words(row, answer({ state: 'finished' }))).toBe(en['devroom.sub.done']);
    expect(words(null, answer({ state: 'endUnconfirmed' }))).toBe('End not confirmed');
    expect(words(null, answer({ state: 'endUnconfirmed', ended: iso(NOW - MIN) }))).toBe(`Ended ${clock(NOW - MIN)}`);
  });
});

import { beforeEach, describe, expect, it } from 'vitest';

import { koText } from '../../../../core/src/agent-tycoon/serverText.js';
import type { BoardTask, CodexTask, JobProgress, OfficeJob, SubagentRun } from '../../../../core/src/messages.js';
import { RUNS_BAR_STALE_MS } from '../../constants.js';
import { setLanguage } from '../../i18n/index.js';
import {
  barText,
  bigElapsed,
  factLine,
  mainBar,
  rowView,
  runItems,
  runList,
  runningCount,
  staleBar,
  viewKey,
  waited,
} from './runsModel.js';
import { clockText, hostMidnight, timelineRuns } from './timeline.js';

beforeEach(() => setLanguage('en'));

const NOW = Date.parse('2026-11-27T11:00:00Z'); // 20:00 at UTC+9
const KST = 540;
const MIN = 60_000;
const iso = (minAgo: number) => new Date(NOW - minAgo * MIN).toISOString();
const clock = (ms: number) => clockText(ms, KST);
const DAY = hostMidnight(NOW, KST);
const job = (id: string, extra: Partial<OfficeJob> = {}): OfficeJob => ({ id, pid: 1, project: 'alpha', cmd: 'x', label: id, started: iso(5), ...extra });
const bar = (label: string, pct: number, atSecAgo: number, extra: Partial<JobProgress> = {}): JobProgress => ({
  label,
  pct,
  count: `${pct}/100`,
  at: new Date(NOW - atSecAgo * 1000).toISOString(),
  ...extra,
});
const codex = (id: string, extra: Partial<CodexTask> = {}): CodexTask => ({ id, project: 'beta', state: 'running', started: iso(4), created: iso(6), ...extra });
const sub = (execution: string, extra: Partial<SubagentRun> = {}): SubagentRun => ({ execution, project: 'alpha', started: iso(3), seen: 'spawn', ...extra });
const task = (extra: Partial<BoardTask>): BoardTask => ({
  id: 'T-7',
  project: 'alpha',
  title: 'Fix the deploy check',
  status: 'doing',
  source: 'observed',
  createdAt: iso(100),
  updatedAt: iso(1),
  history: [],
  ...extra,
});

function items(input: { jobs?: OfficeJob[]; codex?: CodexTask[]; subagents?: SubagentRun[]; tasks?: BoardTask[] }, now = NOW) {
  const runs = timelineRuns({ jobs: input.jobs ?? [], codex: input.codex ?? [], subagents: input.subagents ?? [], tasks: input.tasks ?? [], leads: new Set(), now });
  return runItems(runs, { jobs: input.jobs ?? [], codex: input.codex ?? [] }, now);
}

describe('one running count for the whole app', () => {
  it('the shared count is the runs tab head over the same records: jobs, Codex and sub-agents running', () => {
    const jobs = [job('run'), job('gpu', { started: null, created: iso(2), gpu: 'queued' })];
    const tasks = [codex('cx'), codex('cq', { started: null })];
    const subagents = [sub('s-live'), sub('s-done', { ended: iso(1) })];
    const tab = runList(items({ jobs, codex: tasks, subagents }), 'all', DAY).running;
    expect(runningCount({ jobs, codex: tasks, subagents })).toBe(tab);
    expect(tab).toBe(3);
  });
});

describe('the list of runs', () => {
  it('puts running runs first, measured before unmeasured, and counts the chips and the projects', () => {
    const all = items({
      jobs: [
        job('train', { bars: [bar('train', 37, 1)] }),
        job('plain', { started: iso(2) }),
        job('lookalike', { started: iso(1), progress: { label: null, pct: 0, indeterminate: true } }),
        job('gpu', { started: null, created: iso(8), gpu: 'queued' }),
        job('old', { started: iso(300), ended: iso(290), exit: 0 }),
      ],
      codex: [codex('c1'), codex('q', { started: null })],
      subagents: [sub('claude:1')],
    });
    const list = runList(all, 'all', DAY);
    expect(list.measured.map((i) => i.key)).toEqual(['job:train']);
    // Newest first among the unmeasured, then the waits (a GPU job in the queue is not running).
    expect(list.unmeasured.map((i) => i.key)).toEqual(['job:lookalike', 'job:plain', 'claude:1', 'codex:c1', 'codex:q', 'job:gpu']);
    expect(list.running).toBe(5);
    expect(list.waiting).toBe(2);
    expect(list.unmeasured.find((i) => i.key === 'job:gpu')?.state).toBe('wait');
    expect(list.counts).toEqual({ all: 8, job: 5, codex: 2, subagent: 1 });
    expect(list.projects).toEqual([
      { name: 'alpha', count: 5 },
      { name: 'beta', count: 2 },
    ]);
    // A chip narrows the rows, not the counts.
    const jobs = runList(all, 'codex', DAY);
    expect([...jobs.measured, ...jobs.unmeasured].map((i) => i.key)).toEqual(['codex:c1', 'codex:q']);
    expect(jobs.counts.all).toBe(8);
  });

  it('lists the ended runs of today failed first, then newest first; older ones apart', () => {
    const all = items({
      jobs: [
        job('ok1', { started: iso(30), ended: iso(20), exit: 0 }),
        job('bad', { started: iso(40), ended: iso(35), exit: 1, stopLine: 'Error: boom' }),
        job('ok2', { started: iso(15), ended: iso(10), exit: 0 }),
        job('yesterday', { started: iso(1300), ended: iso(1290), exit: 0 }),
      ],
      codex: [codex('cdone', { state: 'done', ended: iso(5) })],
    });
    const list = runList(all, 'all', DAY);
    expect(list.ended.map((i) => i.key)).toEqual(['job:bad', 'codex:cdone', 'job:ok2', 'job:ok1']);
    expect(list.earlier.map((i) => i.key)).toEqual(['job:yesterday']);
    expect(list.counts.all).toBe(4); // yesterday's run is not today's
    const bad = rowView(list.ended[0], NOW, clock, null);
    expect(bad.result).toBe('Failed · exit 1');
    expect(bad.lineKind).toBe('stop');
    expect(bad.line).toBe('Stopped at: Error: boom');
    expect(bad.took).toBe('5 min · 19:25');
  });

  it('fills a bar only from what was measured: a tqdm bar, or the median rule', () => {
    const all = items({
      jobs: [
        job('tqdm', { bars: [bar('train', 37, 1)] }),
        job('median', { progress: { label: koText('progress_last', { last: '6m', left: '2m' }), pct: 40 } }),
        job('steps', { progress: { label: koText('progress_steps', { done: 2, total: 5 }), pct: 40 } }),
      ],
    });
    const by = Object.fromEntries(all.map((i) => [i.key, i.fill]));
    expect(by['job:tqdm']).toEqual({ pct: 37, source: 'tqdm' });
    expect(by['job:median']).toEqual({ pct: 40, source: 'median' });
    expect(by['job:steps']).toBeNull();
  });
});

describe('the bars of a job', () => {
  it('the main bar is the one that changed last; a tie goes to the last in bars', () => {
    expect(mainBar([bar('train', 10, 30), bar('val', 5, 2)])).toBe(1);
    expect(mainBar([bar('train', 10, 2), bar('val', 5, 30)])).toBe(0);
    expect(mainBar([bar('epoch', 10, 3), bar('train', 5, 3)])).toBe(1);
    expect(mainBar([])).toBe(-1);
    expect(mainBar(undefined)).toBe(-1);
  });

  it('a bar unchanged for longer than the stale time is quiet', () => {
    expect(staleBar(bar('train', 10, 1), NOW)).toBe(false);
    expect(staleBar(bar('train', 10, RUNS_BAR_STALE_MS / 1000 + 1), NOW)).toBe(true);
    expect(staleBar({ label: 'x', pct: 1 }, NOW)).toBe(true); // no time said
  });

  it('reads a tqdm bar back as it printed it, leaving out what it did not print', () => {
    expect(barText({ label: 'train', pct: 37, count: '1480/4000', eta: '21:19', rate: '1.97it/s', postfix: 'loss=0.412' })).toBe(
      'train 1480/4000 · 21:19 left · 1.97it/s · loss=0.412',
    );
    expect(barText({ label: null, pct: 37, count: '1480/4000', eta: '?', rate: null, postfix: null })).toBe('1480/4000 · ? left');
    expect(barText({ label: 'val', pct: 0 })).toBe('val');
  });
});

describe('the times line of a job', () => {
  it('only a job that waited a minute or more before it started', () => {
    expect(waited(job('a', { created: iso(10), started: iso(2) }))).toBe(true);
    expect(waited(job('b', { created: iso(5), started: iso(5) }))).toBe(false);
    expect(waited(job('c', { created: undefined, started: iso(5) }))).toBe(false);
    expect(waited(job('d', { created: iso(5), started: null }))).toBe(false);
  });
});

describe('the elapsed time, large', () => {
  it('a whole-minute clock says <1 min under a minute, never 0; the detail counts seconds', () => {
    expect(bigElapsed(5_000, true)).toEqual({ n: '<1', unit: 'min' });
    expect(bigElapsed(59_000, true)).toEqual({ n: '<1', unit: 'min' });
    expect(bigElapsed(61_000, true)).toEqual({ n: '1', unit: 'min' });
    expect(bigElapsed(5_000)).toEqual({ n: '5', unit: 's' });
    expect(bigElapsed(90 * 60_000, true)).toEqual({ n: '1', unit: 'h 30 min' });
  });
});

describe('the facts of a row without a bar', () => {
  it('who started it and the issue as it is titled; a sub-agent its spawner; else when it began', () => {
    const t7 = task({ executions: [{ id: 'job:chk', kind: 'job', ref: 'chk', startedAt: iso(5) }], history: [{ at: iso(5), by: 'alpha', change: 'execution job:chk' }] });
    const all = items({
      jobs: [job('chk', { run: undefined }), job('bare'), job('dev', { run: { task: '', script: 'test', role: 'test' } })],
      subagents: [sub('claude:9', { spawner: 'alpha', desc: 'run the tests' })],
      codex: [codex('cx', { commits: 2 })],
      tasks: [t7],
    });
    const line = (key: string) => factLine(all.find((i) => i.key === key)!, clock);
    expect(line('job:chk')).toBe('started by alpha · Fix the deploy check');
    expect(line('job:dev')).toBe('started from the dev room');
    expect(line('job:bare')).toBe('started 19:55');
    expect(line('claude:9')).toBe('handed over by alpha');
    expect(line('codex:cx')).toBe('2 commits');
    expect(line('job:bare')).not.toMatch(/·\s*$|^\s*·/);
  });
});

describe('rows re-render only when what they draw changed', () => {
  it("a new bar value on one job changes that row's drawing only", () => {
    const before = items({ jobs: [job('a', { bars: [bar('train', 10, 1)] }), job('b', { bars: [bar('train', 50, 1)] }), job('c')] });
    const after = items({ jobs: [job('a', { bars: [bar('train', 11, 0)] }), job('b', { bars: [bar('train', 50, 1)] }), job('c')] }, NOW + 1000);
    const keys = (xs: typeof before, now: number) => Object.fromEntries(xs.map((i) => [i.key, viewKey(rowView(i, now, clock, null))]));
    const [k0, k1] = [keys(before, NOW), keys(after, NOW + 1000)];
    expect(k1['job:a']).not.toBe(k0['job:a']);
    expect(k1['job:b']).toBe(k0['job:b']);
    expect(k1['job:c']).toBe(k0['job:c']);
  });
});

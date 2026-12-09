import { describe, expect, it } from 'vitest';

import type { BoardTask, CodexTask, OfficeJob } from '../../../../core/src/messages.js';
import { TIMELINE_FUTURE_MS, TIMELINE_HOUR_MS } from '../../constants.js';
import { setLanguage, t } from '../../i18n/index.js';
import {
  clockText,
  dayRows,
  dayText,
  dayWindow,
  hostMidnight,
  inWindow,
  periodCount,
  periodDays,
  periodSay,
  type Placed,
  type PlaceOptions,
  placeRuns,
  tickLabels,
  ticks,
  timelineLinks,
  type TimelineRun,
  timelineRuns,
  timeOn,
  timeWindow,
  xOf,
} from './timeline.js';

const NOW = Date.parse('2026-11-27T11:00:00Z'); // 20:00 in Seoul
const KST = 540;
const MIN = 60_000;
const iso = (minAgo: number) => new Date(NOW - minAgo * MIN).toISOString();
const job = (extra: Partial<OfficeJob>): OfficeJob => ({ pid: 1, project: 'alpha', cmd: 'x', ...extra });
const task = (extra: Partial<BoardTask>): BoardTask => ({
  id: 'T-1',
  project: 'alpha',
  title: 'Fix the login',
  status: 'doing',
  source: 'observed',
  createdAt: iso(100),
  updatedAt: iso(1),
  history: [],
  ...extra,
});
// 700 px for the hour's 70 minutes: 10 px a minute; every label unmeasured (0) unless a test says.
const O: PlaceOptions = { width: 700, labelPx: () => 0, endPx: () => 0, minBarPx: 6, hitPx: 14, gapPx: 6, pinInsetPx: 14, maxLanes: 99, labelLanes: 99, edge: 'now' };
const none = { jobs: [], codex: [], subagents: [], tasks: [], leads: new Set<string>(), now: NOW };

describe('the axis', () => {
  it('maps a time to its place, clamped to the window', () => {
    const w = timeWindow('hour', NOW, KST);
    expect(w).toEqual({ from: NOW - TIMELINE_HOUR_MS, to: NOW + TIMELINE_FUTURE_MS, now: NOW });
    expect(xOf(w.from, w)).toBe(0);
    expect(xOf(w.to, w)).toBe(1);
    expect(xOf(NOW - 35 * MIN, w)).toBeCloseTo(25 / 70); // 25 of the 70 minutes in
    expect(xOf(w.from - 5 * MIN, w)).toBe(0);
    expect(xOf(w.to + 5 * MIN, w)).toBe(1);
  });

  it('today is the host day, midnight to midnight, ticks on the host clock', () => {
    const w = timeWindow('today', NOW, KST);
    expect(w.from).toBe(Date.parse('2026-11-26T15:00:00Z')); // 00:00 in Seoul
    expect(w.to - w.from).toBe(24 * 60 * MIN);
    expect(hostMidnight(NOW, 0)).toBe(Date.parse('2026-11-27T00:00:00Z'));
    expect(ticks(w, 'today', KST).map((at) => clockText(at, KST))).toEqual([
      '00:00', '02:00', '04:00', '06:00', '08:00', '10:00', '12:00', '14:00', '16:00', '18:00', '20:00', '22:00', '00:00',
    ]);
    const hour = timeWindow('hour', NOW + 3 * MIN, KST);
    expect(ticks(hour, 'hour', KST).map((at) => clockText(at, KST))).toEqual(['19:10', '19:20', '19:30', '19:40', '19:50', '20:00', '20:10']);
  });
});

describe('the runs', () => {
  it('draws finished, failed and running jobs; a job not started yet is not drawn', () => {
    const runs = timelineRuns({
      ...none,
      jobs: [
        job({ id: 'ok', label: 'build', started: iso(50), ended: iso(40), exit: 0 }),
        job({ id: 'bad', label: 'deploy check', started: iso(30), ended: iso(20), exit: 2 }),
        job({ id: 'run', label: 'train', started: iso(10) }),
        job({ id: 'gpu', label: 'waits', created: iso(5), started: null, gpu: 'queued' }),
      ],
    });
    expect(runs.map((r) => [r.key, r.row, r.label, r.end === null, r.failed, r.mark])).toEqual([
      ['job:ok', 'job', 'build', false, false, false],
      ['job:bad', 'job', 'deploy check', false, true, false],
      ['job:run', 'job', 'train', true, false, false],
    ]);
  });

  it('Codex: a failed state reads failed, a queued one is not drawn, a running one is open', () => {
    const c = (id: string, state: CodexTask['state'], extra: Partial<CodexTask> = {}): CodexTask => ({ id, project: 'alpha', state, ...extra });
    const runs = timelineRuns({
      ...none,
      codex: [
        c('f', 'failed', { started: iso(30), ended: iso(25), exit: 1, title: 'worktree fix' }),
        c('q', 'running', { created: iso(3), started: null }),
        c('r', 'running', { started: iso(5) }),
      ],
    });
    expect(runs.map((r) => [r.key, r.failed, r.end === null, r.label])).toEqual([
      ['codex:f', true, false, 'worktree fix'],
      ['codex:r', false, true, null],
    ]);
  });

  it('links a run to the issue it is recorded on; an execution without its record is drawn from the issue', () => {
    const t1 = task({
      executions: [
        { id: 'job:ok', kind: 'job', ref: 'ok', startedAt: iso(50) },
        { id: 'job:gone', kind: 'job', ref: 'gone', startedAt: iso(45), endedAt: { value: iso(44), source: 'observed', at: iso(44) }, exit: { value: 3, source: 'observed', at: iso(44) } },
        { id: 'job:nostart', kind: 'job', ref: 'nostart' },
      ],
    });
    const runs = timelineRuns({ ...none, jobs: [job({ id: 'ok', started: iso(50), ended: iso(40), exit: 0 })], tasks: [t1] });
    expect(runs.map((r) => [r.key, r.issue?.id, r.label, r.failed])).toEqual([
      ['job:ok', 'T-1', null, false],
      ['job:gone', 'T-1', 'Fix the login', true],
    ]);
  });

  it('an issue handed to an agent is a mark on the Lead row only when a Lead handed it', () => {
    const handed = (by: string, ref: string) =>
      task({
        id: `T-${ref}`,
        executions: [{ id: `agent:${ref}`, kind: 'agent', ref, startedAt: iso(20) }],
        history: [{ at: iso(20), by, change: `execution agent:${ref}` }],
      });
    const runs = timelineRuns({ ...none, tasks: [handed('alpha', 'a1'), handed('owner', 'a2')], leads: new Set(['alpha']) });
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ key: 'agent:a1', row: 'lead', mark: true, end: null, label: 'Fix the login' });
  });

  it('a sub-agent keeps its stored description and when the daemon saw it start and end', () => {
    const runs = timelineRuns({
      ...none,
      subagents: [
        { execution: 'claude:t1', project: 'alpha', started: iso(12), ended: iso(8), endedBy: 'end', desc: 'unit tests', seen: 'spawn' },
        { execution: 'claude:t2', project: 'alpha', started: iso(3), seen: 'spawn' },
      ],
    });
    expect(runs.filter((r) => r.row === 'subagent').map((r) => [r.key, r.row, r.label, r.end === null])).toEqual([
      ['claude:t1', 'subagent', 'unit tests', false],
      ['claude:t2', 'subagent', null, true],
    ]);
  });
});

describe('the window', () => {
  const run = (start: number, end: number | null, extra: Partial<TimelineRun> = {}): TimelineRun => ({
    key: `k${start}`,
    row: 'job',
    label: null,
    start,
    end,
    mark: false,
    failed: false,
    issue: null,
    source: { kind: 'job', job: job({}) },
    ...extra,
  });

  it('keeps a run that started before the window and still goes, drawn from the left edge to now', () => {
    const w = timeWindow('hour', NOW, KST);
    const long = run(NOW - 90 * MIN, null);
    const over = run(NOW - 90 * MIN, NOW - 70 * MIN);
    expect(inWindow(long, w)).toBe(true);
    expect(inWindow(over, w)).toBe(false);
    const [row] = placeRuns([long, over], w, O);
    expect(row.items).toHaveLength(1);
    expect(row.items[0]).toMatchObject({ x0: 0, clipped: true, lane: 0 });
    expect(row.items[0].x1).toBeCloseTo(xOf(NOW, w));
  });

  it('rows come in the fixed order and only with something in the window; overlaps get their own lane', () => {
    const w = timeWindow('hour', NOW, KST);
    const rows = placeRuns(
      [
        run(NOW - 30 * MIN, NOW - 10 * MIN),
        run(NOW - 20 * MIN, null, { key: 'b' }),
        run(NOW - 40 * MIN, NOW - 39 * MIN, { key: 's', row: 'subagent' }),
        run(NOW - 5 * MIN, null, { key: 'm', row: 'lead', mark: true }),
      ],
      w,
      O,
    );
    expect(rows.map((r) => [r.row, r.lanes])).toEqual([
      ['lead', 1],
      ['subagent', 1],
      ['job', 2],
    ]);
    // Near the now line a mark's pill grows leftwards from its dot, so it ends there, not in the future.
    const [edge] = placeRuns([run(NOW - 2 * MIN, null, { key: 'z', row: 'lead', mark: true })], w, { ...O, labelPx: () => 200 });
    expect(edge.items[0]).toMatchObject({ labelled: true, leftward: true, bar0: 580, labelAt: 580 + 14 - 200, right: 594 });
  });
});

describe('the boss, the Lead and the connectors', () => {
  it("the boss's messages are marks per Lead, close ones grouped (times only); waiting questions are one dashed stretch", () => {
    const runs = timelineRuns({
      ...none,
      contacts: [{ agentId: 7, name: 'alpha', replies: [], ownerAt: [NOW - 40 * MIN, NOW - 38 * MIN, NOW - 10 * MIN] }],
      asks: [
        { name: 'alpha', agentId: 7, since: NOW - 13 * MIN, text: 'Ship rc.9?' },
        { name: 'beta', agentId: 8, since: NOW - 40 * MIN, text: null },
      ],
    });
    const owner = runs.filter((r) => r.row === 'owner');
    expect(owner.map((r) => [r.key, r.mark, r.dashed ?? false, r.start])).toEqual([
      [`owner:alpha:${NOW - 40 * MIN}`, true, false, NOW - 40 * MIN],
      [`owner:alpha:${NOW - 10 * MIN}`, true, false, NOW - 10 * MIN],
      ['wait', false, true, NOW - 40 * MIN],
    ]);
    expect(owner[0].source).toMatchObject({ kind: 'owner', times: [NOW - 40 * MIN, NOW - 38 * MIN], ids: [null, null] });
  });

  it('T-261: each of the boss\'s times keeps its message id (two in one minute stay apart); ids that do not line up are not used', () => {
    const same = NOW - 20 * MIN;
    const marks = (ownerIds: string[]) =>
      timelineRuns({ ...none, contacts: [{ agentId: 7, name: 'alpha', replies: [], ownerAt: [same, same, NOW - 5 * MIN], ownerIds }] }).filter(
        (r) => r.row === 'owner',
      );
    expect(marks(['a', 'b', 'c']).map((r) => r.source)).toEqual([
      { kind: 'owner', name: 'alpha', agentId: 7, times: [same, same], ids: ['a', 'b'] },
      { kind: 'owner', name: 'alpha', agentId: 7, times: [NOW - 5 * MIN], ids: ['c'] },
    ]);
    expect(marks(['a']).map((r) => r.source.kind === 'owner' && r.source.ids)).toEqual([[null, null], [null]]);
  });

  it("a Lead's spawns are one mark per burst, linked to each sub-agent it started", () => {
    const runs = timelineRuns({
      ...none,
      subagents: [
        { execution: 'claude:a', project: 'alpha', started: iso(30), ended: iso(20), seen: 'spawn', spawner: 'alpha' },
        { execution: 'claude:b', project: 'alpha', started: new Date(NOW - 30 * MIN + 20_000).toISOString(), seen: 'spawn', spawner: 'alpha' },
        { execution: 'claude:c', project: 'alpha', started: iso(5), seen: 'spawn', spawner: 'alpha' },
      ],
      leads: new Set(['alpha']),
    });
    const marks = runs.filter((r) => r.row === 'lead');
    expect(marks.map((r) => r.key)).toEqual(['spawn:claude:a', 'spawn:claude:c']);
    expect(timelineLinks(runs)).toEqual([
      { from: 'spawn:claude:a', to: 'claude:a', kind: 'spawn' },
      { from: 'spawn:claude:a', to: 'claude:b', kind: 'spawn' },
      { from: 'spawn:claude:c', to: 'claude:c', kind: 'spawn' },
    ]);
  });

  it('runs on one issue follow each other; a return from review in between is a back link; jobs that share nothing are not linked', () => {
    const t1 = task({
      executions: [
        { id: 'job:j1', kind: 'job', ref: 'j1' },
        { id: 'job:j2', kind: 'job', ref: 'j2' },
        { id: 'job:j3', kind: 'job', ref: 'j3' },
      ],
      // The return is written half a second after j3's start as recorded (job times are whole seconds).
      history: [{ at: new Date(NOW - 20 * MIN + 500).toISOString(), by: 'alpha', change: 'status review → doing, note' }],
    });
    const runs = timelineRuns({
      ...none,
      tasks: [t1],
      jobs: [
        job({ id: 'j1', started: iso(50), ended: iso(40), exit: 0 }),
        job({ id: 'j2', started: iso(30), ended: iso(28), exit: 2 }),
        job({ id: 'j3', started: iso(20) }),
        job({ id: 'other', started: iso(19), ended: iso(18), exit: 0 }),
      ],
    });
    expect(timelineLinks(runs)).toEqual([
      { from: 'job:j1', to: 'job:j2', kind: 'next' },
      { from: 'job:j2', to: 'job:j3', kind: 'back', status: 'doing' },
    ]);
  });

  it('T-253: a failed check and its retry started in one second keep the order they were recorded in', () => {
    // As the daemon sent them: `<second>-alpha-2` (the retry) is listed before `<second>-alpha` (the check),
    // both started at 03:19:10 (whole seconds), the return from review at .631 between them.
    const sec = Date.parse('2026-12-08T18:19:10Z');
    const at = (ms: number) => new Date(sec + ms).toISOString();
    const t7 = task({
      executions: [
        { id: 'job:1209-031910-alpha', kind: 'job', ref: '1209-031910-alpha', startedAt: at(132) },
        { id: 'job:1209-031910-alpha-2', kind: 'job', ref: '1209-031910-alpha-2', startedAt: at(738) },
      ],
      history: [
        { at: at(522), by: 'cli', change: 'status doing → review' },
        { at: at(631), by: 'cli', change: 'status review → doing' },
      ],
    });
    const runs = timelineRuns({
      ...none,
      now: sec + 5_000,
      tasks: [t7],
      jobs: [
        job({ id: '1209-031910-alpha-2', started: at(0) }),
        job({ id: '1209-031910-alpha', started: at(0), ended: at(0), exit: 3 }),
      ],
    });
    expect(timelineLinks(runs)).toEqual([{ from: 'job:1209-031910-alpha', to: 'job:1209-031910-alpha-2', kind: 'back', status: 'doing' }]);
  });
});

describe('the review fixes', () => {
  it('a sub-agent re-bound after a restart keeps its first start, has no observed end and no hand-out mark', () => {
    const runs = timelineRuns({
      ...none,
      leads: new Set(['alpha']),
      subagents: [
        { execution: 'claude:r', project: 'alpha', started: iso(240), ended: iso(1), endedBy: 'end', rebound: true, seen: 'spawn', spawner: 'alpha' },
        { execution: 'claude:t', project: 'alpha', started: iso(20), seen: 'tool', spawner: 'alpha' },
        { execution: 'claude:p', project: 'alpha', started: iso(10), ended: iso(9), seen: 'replay', spawner: 'alpha' },
      ],
    });
    expect(runs.filter((r) => r.row === 'lead')).toEqual([]);
    const by = (k: string) => runs.find((r) => r.key === k)!;
    expect(by('claude:r')).toMatchObject({ start: NOW - 240 * MIN, end: null, mark: true, endUnknown: true });
    expect(by('claude:t')).toMatchObject({ start: NOW - 20 * MIN, end: null, mark: false, startUnseen: true });
    expect(by('claude:p')).toMatchObject({ mark: true, endUnknown: true, startUnseen: true });
  });

  it("only the Lead's own spawns are its marks; a Worker's sub-agents in the same minute are not added to them", () => {
    const at = (s: number) => new Date(NOW - 10 * MIN + s * 1000).toISOString();
    const runs = timelineRuns({
      ...none,
      leads: new Set(['alpha']),
      subagents: [
        { execution: 'claude:l1', project: 'alpha', started: at(0), seen: 'spawn', spawner: 'alpha' },
        { execution: 'claude:w1', project: 'alpha', started: at(10), seen: 'spawn', spawner: 'alpha-w1' },
        { execution: 'claude:w2', project: 'alpha', started: at(20), seen: 'spawn', spawner: 'alpha-w1' },
      ],
    });
    const marks = runs.filter((r) => r.row === 'lead');
    expect(marks).toHaveLength(1);
    expect(marks[0].source).toMatchObject({ kind: 'spawn', spawner: 'alpha', runs: [{ execution: 'claude:l1' }] });
    expect(timelineLinks(runs).map((l) => l.to)).toEqual(['claude:l1']);
  });

  it('a return is a move from review back to work after the earlier run ended; to blocked, or before its end, is not', () => {
    const mk = (change: string, at: number) =>
      timelineLinks(
        timelineRuns({
          ...none,
          tasks: [
            task({
              executions: [
                { id: 'job:a', kind: 'job', ref: 'a' },
                { id: 'job:b', kind: 'job', ref: 'b' },
              ],
              history: [{ at: iso(at), by: 'alpha', change }],
            }),
          ],
          jobs: [job({ id: 'a', started: iso(30), ended: iso(25), exit: 1 }), job({ id: 'b', started: iso(10) })],
        }),
      )[0];
    expect(mk('status review → doing', 20)).toMatchObject({ kind: 'back', status: 'doing' });
    expect(mk('status review → blocked', 20)).toMatchObject({ kind: 'next' });
    expect(mk('status review → doing', 28)).toMatchObject({ kind: 'next' }); // while the earlier run still ran
  });

  it('200 sub-agents in a day: the lanes stop at the cap, unlabelled runs keep apart, the rest is one +N', () => {
    const w = timeWindow('today', NOW, KST);
    const many: TimelineRun[] = Array.from({ length: 200 }, (_, i) => ({
      key: `s${i}`,
      row: 'subagent',
      label: `run ${i}`,
      // Forty bursts of five at once across the day, each a minute long.
      start: w.from + Math.floor(i / 5) * 15 * MIN,
      end: w.from + Math.floor(i / 5) * 15 * MIN + MIN,
      mark: false,
      failed: false,
      issue: null,
      source: { kind: 'job', job: job({}) },
    }));
    // 2400 px a day: 25 px between bursts, room for a 14 px hit area and its gap.
    const day = { ...O, width: 2400 };
    const [row] = placeRuns(many, w, { ...day, maxLanes: 4 });
    expect(row.lanes).toBeLessThanOrEqual(4);
    expect(row.items.every((p) => !p.labelled)).toBe(true);
    expect(row.items.length + row.overflow.length).toBe(200);
    expect(row.overflow.length).toBeGreaterThan(0);
    // A burst of five needs five lanes, the next burst reuses them.
    const [loose] = placeRuns(many, w, day);
    expect(loose.lanes).toBe(5);
    // A run still going keeps its label (and its elapsed time), however short so far.
    const [open] = placeRuns([{ ...many[0], start: NOW - MIN, end: null }], w, { ...day, labelPx: () => 60 });
    expect(open.items[0].labelled).toBe(true);
  });
});

describe('T-204: labels that fit, runs that stay apart', () => {
  const w = timeWindow('hour', NOW, KST);
  /** A finished run `ago` minutes back, `took` seconds long. */
  const done = (key: string, ago: number, took: number, extra: Partial<TimelineRun> = {}): TimelineRun => ({
    key,
    row: 'job',
    label: key,
    start: NOW - ago * MIN,
    end: NOW - ago * MIN + took * 1000,
    mark: false,
    failed: false,
    issue: null,
    source: { kind: 'job', job: job({}) },
    ...extra,
  });
  /** Labelled things and things on one lane never overlap (with the gap between them). */
  const apart = (items: Placed[], gap: number) =>
    items.every((a) => items.every((b) => a === b || a.lane !== b.lane || a.right + gap <= b.left || b.right + gap <= a.left));

  it('a label is drawn only where all of it fits; one that does not leaves its run without it, never cut', () => {
    // a: 12 min of bar with an 80 px label; b starts 3 min later (30 px) with a 120 px label: not on a's lane.
    const runs = [done('a', 50, 12 * 60), done('b', 47, 60), done('c', 30, 60)];
    const [row] = placeRuns(runs, w, { ...O, labelPx: (r) => ({ a: 80, b: 120, c: 900 })[r.key]!, maxLanes: 2 });
    const by = (k: string) => row.items.find((p) => p.run.key === k)!;
    expect(by('a')).toMatchObject({ lane: 0, labelled: true, left: 100, right: 220 });
    expect(by('b')).toMatchObject({ lane: 1, labelled: true, left: 130, right: 250 });
    // c's 900 px label is wider than the chart: c stands alone, its hit area only.
    expect(by('c')).toMatchObject({ labelled: false, left: 300, right: 314 });
    expect(apart(row.items, O.gapPx)).toBe(true);
    // Past the lanes a label may take, a run is placed without it rather than over its neighbour.
    const [tight] = placeRuns(runs, w, { ...O, labelPx: () => 120, maxLanes: 1 });
    expect(tight.items.find((p) => p.run.key === 'b')).toBeUndefined(); // folded into the +N past one lane
    const [two] = placeRuns([done('a', 50, 60), done('b', 49, 60), done('d', 48.5, 60)], w, { ...O, labelPx: () => 120, maxLanes: 3 });
    expect(two.items.map((p) => [p.run.key, p.labelled])).toEqual([
      ['a', true],
      ['b', true],
      ['d', true],
    ]);
    expect(apart(two.items, O.gapPx)).toBe(true);
  });

  it("a labelled run's end mark is part of its place: its retry on the lane starts after the cross and its word", () => {
    // The failed run ends at 310 px, its cross and its word take 40 px more; the retry starts 2 minutes later (330 px).
    const runs = [done('first', 41, 12 * 60, { failed: true }), done('retry', 27, 13 * 60)];
    const [row] = placeRuns(runs, w, { ...O, labelPx: () => 60, endPx: (r) => (r.failed ? 40 : 0) });
    expect(row.items.map((p) => [p.run.key, p.lane, p.right])).toEqual([
      ['first', 0, 350],
      ['retry', 1, 460],
    ]);
  });

  it("a run that failed just now keeps its end mark, reaching into the future stretch; never past the chart", () => {
    // Ends 1 minute (10 px) before now (x 600); its cross and word take 60 px past its bar.
    const [row] = placeRuns([done('late', 3, 120)], w, { ...O, labelPx: () => 50, endPx: () => 60 });
    expect(row.items[0]).toMatchObject({ labelled: true, right: 650 });
    const [edge] = placeRuns([done('late', 3, 120)], w, { ...O, labelPx: () => 50, endPx: () => 200 });
    expect(edge.items[0].labelled).toBe(false);
  });

  it('two things on a lane keep the gap between them: closer than that, the next one takes another lane', () => {
    // Bare runs, 14 px of hit area each: b starts 4 px past a's end (under the 6 px gap), c 7 px past it.
    const [row] = placeRuns([done('a', 40, 60), done('b', 38.2, 60), done('c', 37.9, 60)], w, O);
    expect(row.items.map((p) => [p.run.key, p.lane])).toEqual([
      ['a', 0],
      ['b', 1],
      ['c', 0],
    ]);
  });

  it('every run keeps a bar it can be seen by and a hit area of its own, however short', () => {
    const [row] = placeRuns([done('ten-seconds', 36, 10)], w, O);
    const p = row.items[0];
    expect(p.bar1 - p.bar0).toBeGreaterThanOrEqual(O.minBarPx);
    expect(p.right - p.left).toBeGreaterThanOrEqual(O.hitPx);
    // A mark without room for its pill keeps a hit area around its dot.
    const [marks] = placeRuns([done('m', 20, 0, { row: 'lead', mark: true, end: null })], w, O);
    expect(marks.items[0]).toMatchObject({ labelled: false, left: 400 - 7, right: 400 + 7 });
  });

  it('runs too close to draw apart stay several: three back-to-back jobs get three places, never one', () => {
    const burst = [done('lint', 36, 10), done('types', 36 - 0.25, 30), done('unit', 36 - 50 / 60, 50)];
    for (const labelPx of [() => 0, () => 70]) {
      const [row] = placeRuns(burst, w, { ...O, labelPx });
      expect(row.items).toHaveLength(3);
      expect(new Set(row.items.map((p) => p.lane)).size).toBe(3);
      expect(apart(row.items, O.gapPx)).toBe(true);
    }
    // Spaced a little wider than a hit area and its gap, they share one lane, a gap between each.
    const spaced = [done('x', 30, 10), done('y', 28, 10), done('z', 26, 10)];
    const [row] = placeRuns(spaced, w, O);
    expect(row.lanes).toBe(1);
    expect(apart(row.items, O.gapPx)).toBe(true);
  });

  it("a mark's words only go on the row's first lane; a mark without room there is its dot", () => {
    // Three hand-outs two minutes (20 px) apart, each pill 120 px: the first is a pill, the others dots
    // (a 14 px hit area and the 6 px gap: the two dots share the second lane).
    const marks = [30, 28, 26].map((ago) => done(`m${ago}`, ago, 0, { row: 'lead', mark: true, end: null }));
    const [row] = placeRuns(marks, w, { ...O, labelPx: () => 120 });
    expect(row.items.map((p) => [p.run.key, p.labelled, p.lane])).toEqual([
      ['m30', true, 0],
      ['m28', false, 1],
      ['m26', false, 1],
    ]);
    expect(apart(row.items, O.gapPx)).toBe(true);
  });

  it('words take at most the label lanes; the runs past them are bars, still apart', () => {
    // Eight runs a minute apart (10 px), each named in 100 px: a staircase without the cap.
    const close = Array.from({ length: 8 }, (_, i) => done(`r${i}`, 40 - i, 20));
    const [free] = placeRuns(close, w, { ...O, labelPx: () => 100 });
    expect(free.items.filter((p) => p.labelled)).toHaveLength(8);
    const [row] = placeRuns(close, w, { ...O, labelPx: () => 100, labelLanes: 3 });
    expect(row.items.filter((p) => p.labelled).every((p) => p.lane < 3)).toBe(true);
    expect(row.items.filter((p) => p.labelled).length).toBeLessThan(8);
    expect(row.items).toHaveLength(8);
    expect(apart(row.items, O.gapPx)).toBe(true);
  });

  it("the axis writes a tick's time only clear of the left edge, the now tag and the time before it", () => {
    const o = { tickPx: 40, nowPx: 600, nowTagPx: 100, gapPx: 4 };
    // 90 px apart: each may write. 0 reaches past the left edge; 540 comes within 4 px of the tag (546-654), 630 is under it.
    expect(tickLabels([0, 90, 180, 270, 360, 450, 540, 630, 720], o)).toEqual([false, true, true, true, true, true, false, false, true]);
    // 38 px apart with 40 px of words: every second one writes, counted from the first.
    expect(tickLabels([20, 58, 96, 134, 172, 210], { ...o, nowPx: 2000 })).toEqual([true, false, true, false, true, false]);
  });
});

describe('7 and 30 days: one row per host day (T-228)', () => {
  const DAYMS = 24 * 60 * MIN;
  const today = hostMidnight(NOW, KST); // 2026-11-27 00:00 in Seoul
  const at = (dayBack: number, hour: number) => today - dayBack * DAYMS + hour * 60 * MIN;
  const ran = (id: string, from: number, to: number | null, exit = 0) =>
    job({ id, label: id, started: new Date(from).toISOString(), ...(to !== null && { ended: new Date(to).toISOString(), exit }) });
  const runsOf = (jobs: OfficeJob[]) => timelineRuns({ ...none, jobs });

  it('the period is its host days, newest first, today included', () => {
    expect(periodDays('week', NOW, KST)).toEqual([0, 1, 2, 3, 4, 5, 6].map((k) => today - k * DAYMS));
    const month = periodDays('month', NOW, KST);
    expect(month).toHaveLength(30);
    expect(month[29]).toBe(today - 29 * DAYMS);
    expect(clockText(month[29], KST)).toBe('00:00');
  });

  it("a run's share of a day: cut at midnight on both days, a running one to now, one that ended before not there", () => {
    const runs = runsOf([
      ran('across', at(2, 23), at(1, 1)), // 23:00 two days back to 01:00 yesterday
      ran('inside', at(1, 6), at(1, 12), 3), // yesterday 06:00-12:00, failed
      ran('before', at(5, 10), at(5, 11)), // five days back
      ran('running', at(0, 10), null), // today from 10:00, still going (now is 20:00)
    ]);
    const [t0, y1, y2, y3] = dayRows(runs, periodDays('week', NOW, KST), NOW);
    expect(t0).toMatchObject({ runs: 1, failed: 0, spans: [{ x0: 10 / 24, x1: 20 / 24, failed: false }] });
    expect(y1.runs).toBe(2);
    expect(y1.failed).toBe(1);
    // The failed one last: drawn on top.
    expect(y1.spans).toEqual([
      { x0: 0, x1: 1 / 24, failed: false },
      { x0: 6 / 24, x1: 12 / 24, failed: true },
    ]);
    expect(y2).toMatchObject({ runs: 1, failed: 0, spans: [{ x0: 23 / 24, x1: 1, failed: false }] });
    expect(y3).toMatchObject({ runs: 0, failed: 0, spans: [] });
    // The period counts each run once (the one across a midnight is on two rows).
    expect(periodCount(runs, today - 6 * DAYMS, today + DAYMS, NOW)).toEqual({ runs: 4, failed: 1 });
    expect(periodCount(runs, today - 2 * DAYMS, today - DAYMS, NOW)).toEqual({ runs: 1, failed: 0 });
  });

  it('counts runs and failures through the same model as the chart: marks are not runs, a sub-agent never failed', () => {
    const runs = timelineRuns({
      ...none,
      jobs: [ran('t', at(1, 3), at(1, 4), 124), job({ id: 'no-end', started: new Date(at(1, 5)).toISOString(), ended: 'garbage', exit: 1 })],
      subagents: [{ execution: 'claude:x', project: 'alpha', started: new Date(at(1, 7)).toISOString(), ended: new Date(at(1, 8)).toISOString(), seen: 'spawn' }],
    });
    const [, y] = dayRows(runs, periodDays('week', NOW, KST), NOW);
    // A timeout (124) is a failure, as on the chart; the record without a readable end is a mark, not a run.
    expect(y).toMatchObject({ runs: 2, failed: 1 });
    expect(runs.find((r) => r.key === 'job:t')!.failed).toBe(true);
  });

  it('the sentence: how many ran and how many failed, a quiet one when nothing did', () => {
    setLanguage('ko');
    expect(periodSay('week', { runs: 0, failed: 0 })).toBe(t('timeline.empty.week'));
    expect(periodSay('week', { runs: 161, failed: 0 })).toBe(t('timeline.say.period', { span: t('timeline.title.week'), total: 161 }));
    expect(periodSay('month', { runs: 161, failed: 12 })).toBe(t('timeline.say.periodFailed', { span: t('timeline.title.month'), total: 161, failed: 12 }));
    expect(periodSay('month', { runs: 161, failed: 12 })).toContain('161');
  });

  it("a day's name and a time on a past day: today is called today, another day its date, a time off the day carries it", () => {
    setLanguage('ko');
    expect(dayText(today, NOW, KST)).toBe(t('timeline.title.today'));
    expect(dayText(today - DAYMS, NOW, KST)).toBe(t('timeline.date', { month: t('clock.month10'), day: 26, weekday: t('clock.day4') }));
    const w = dayWindow(today - DAYMS, NOW);
    expect(w).toEqual({ from: today - DAYMS, to: today, now: NOW });
    expect(timeOn(today - DAYMS + 90 * MIN, w, KST)).toBe('01:30');
    expect(timeOn(today + 30 * MIN, w, KST)).toBe(t('timeline.dateTime', { month: t('clock.month10'), day: 27, time: '00:30' }));
  });

  it("a past day draws an issue's executions only through their own records", () => {
    const issue = task({ executions: [{ id: 'x1', kind: 'job', ref: 'gone', startedAt: new Date(at(1, 2)).toISOString() }] });
    expect(timelineRuns({ ...none, tasks: [issue] }).map((r) => r.key)).toEqual(['x1']);
    expect(timelineRuns({ ...none, tasks: [issue], executions: false })).toEqual([]);
  });
});

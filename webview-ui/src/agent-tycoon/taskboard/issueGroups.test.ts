import { describe, expect, it } from 'vitest';

import type { BoardTask, BoardTaskStatus } from '../../../../core/src/messages.js';
import {
  defaultGroup,
  groupCounts,
  issueMoment,
  offersVersions,
  type ReleaseFacts,
  versionGroups,
  weekEnd,
  weekGroups,
  weekStart,
} from './issueGroups.js';

/** Local time, as the viewer sees it. */
const local = (y: number, mo: number, d: number, h = 12, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime();
const iso = (ms: number) => new Date(ms).toISOString();

interface Spec {
  id: string;
  status: BoardTaskStatus;
  /** [when, 'from → to'] moves, oldest first. */
  moves?: Array<[number, string]>;
  updated?: number;
  importOnly?: boolean;
}
const item = ({ id, status, moves = [], updated = local(2026, 1, 1), importOnly }: Spec) => {
  const history: BoardTask['history'] = importOnly
    ? [{ at: iso(updated), by: 'cli', change: 'import' }]
    : [{ at: iso(local(2025, 6, 1)), by: 'cli', change: 'add' }, ...moves.map(([at, m]) => ({ at: iso(at), by: 'lead', change: `status ${m}, note` }))];
  const task: BoardTask = { id, project: 'p', title: id, status, source: 'reported', createdAt: history[0].at, updatedAt: iso(updated), history };
  return { key: id, status, task, updatedAt: iso(updated) };
};
const keysOf = (groups: ReturnType<typeof weekGroups>) => Object.fromEntries(groups.map((g) => [g.key, [...g.keys].sort()]));

describe('issueMoment', () => {
  it('the last move to review, else the first move to done, else the last change', () => {
    const r1 = local(2026, 3, 1);
    const r2 = local(2026, 3, 5);
    const d1 = local(2026, 3, 2);
    const d2 = local(2026, 3, 9);
    expect(issueMoment(item({ id: 'a', status: 'done', moves: [[r1, 'doing → review'], [d1, 'review → done'], [r2, 'done → review'], [d2, 'review → done']] }))).toBe(r2);
    expect(issueMoment(item({ id: 'b', status: 'done', moves: [[d1, 'doing → done'], [r2, 'done → doing'], [d2, 'doing → done']] }))).toBe(d1);
    expect(issueMoment(item({ id: 'c', status: 'done', updated: d2 }))).toBe(d2);
    // Only the import entry (an import keeps one line): its time is the last change.
    expect(issueMoment(item({ id: 'd', status: 'done', importOnly: true, updated: d1 }))).toBe(d1);
    // A change line that only mentions the word is not a move.
    const odd = item({ id: 'e', status: 'done', updated: d2 });
    odd.task.history.push({ at: iso(r1), by: 'x', change: 'note' }, { at: iso(r2), by: 'x', change: 'title status → review' });
    expect(issueMoment(odd)).toBe(d2);
  });
});

describe('weekStart', () => {
  it('Monday 00:00 local; Sunday 23:59 is still the week before, a year change splits nothing', () => {
    expect(weekStart(local(2026, 12, 13, 23, 59))).toBe(local(2026, 12, 7, 0));
    expect(weekStart(local(2026, 12, 14, 0, 0))).toBe(local(2026, 12, 14, 0));
    expect(weekStart(local(2026, 12, 7, 0, 0))).toBe(local(2026, 12, 7, 0));
    // Thursday 1 January 2026 is in the week of Monday 29 December 2025.
    expect(weekStart(local(2026, 1, 1, 9))).toBe(local(2025, 12, 29, 0));
    expect(weekEnd(local(2025, 12, 29, 0))).toBe(local(2026, 1, 4, 0));
  });
});

describe('weekGroups', () => {
  const now = local(2026, 12, 9, 18); // Wednesday
  it('each status to its week, the older weeks in one row, the backlog last', () => {
    const items = [
      item({ id: 'todo', status: 'todo' }),
      item({ id: 'prop', status: 'proposed' }),
      item({ id: 'doing-old', status: 'doing', updated: local(2026, 1, 3) }),
      item({ id: 'blocked', status: 'blocked' }),
      item({ id: 'rev-mon', status: 'review', moves: [[local(2026, 12, 7, 0, 0), 'doing → review']] }),
      item({ id: 'done-sun', status: 'done', moves: [[local(2026, 12, 6, 23, 59), 'doing → done']] }),
      item({ id: 'w2', status: 'done', moves: [[local(2026, 11, 25), 'doing → done']] }),
      item({ id: 'w4', status: 'done', moves: [[local(2026, 11, 10), 'doing → done']] }),
      item({ id: 'w5', status: 'review', moves: [[local(2026, 11, 3), 'doing → review']] }),
      item({ id: 'future', status: 'done', moves: [[local(2026, 12, 20), 'doing → done']] }),
    ];
    const groups = weekGroups(items, now);
    expect(groups.map((g) => g.key)).toEqual(['w0', 'w1', 'w2', 'older', 'backlog']);
    expect(keysOf(groups)).toEqual({
      w0: ['blocked', 'doing-old', 'future', 'rev-mon'],
      w1: ['done-sun'],
      w2: ['w2'],
      older: ['w4', 'w5'],
      backlog: ['prop', 'todo'],
    });
    expect(groups[2].week).toEqual({ start: local(2026, 11, 23, 0), ago: 2 });
    expect(groups[3].older).toEqual({ count: 2, newest: local(2026, 11, 9, 0) });
  });

  it('this week is always a row; empty weeks and an empty backlog are not', () => {
    const groups = weekGroups([item({ id: 'old', status: 'done', moves: [[local(2026, 10, 1), 'doing → done']] })], now);
    expect(groups.map((g) => g.key)).toEqual(['w0', 'older']);
    expect(groups[0].keys.size).toBe(0);
  });

  it('across a year change', () => {
    const jan = local(2027, 1, 6); // Wednesday
    const groups = weekGroups(
      [
        item({ id: 'dec31', status: 'done', moves: [[local(2026, 12, 31), 'doing → done']] }),
        item({ id: 'dec27', status: 'done', moves: [[local(2026, 12, 27, 23), 'doing → done']] }),
      ],
      jan,
    );
    expect(keysOf(groups)).toEqual({ w0: [], w1: ['dec31'], w2: ['dec27'] });
  });
});

describe('versionGroups', () => {
  const rel = (version: string, at: number) => ({ version, at: iso(at) });
  const releases = [
    rel('0.1.0', local(2026, 11, 1)),
    rel('0.2.0', local(2026, 11, 10)),
    rel('0.3.0', local(2026, 11, 20)),
    rel('0.4.0', local(2026, 12, 1)),
    rel('0.5.0', local(2026, 12, 5)),
  ];
  const facts = (o: Partial<ReleaseFacts> = {}): ReleaseFacts => ({ releases, shipped: {}, pending: [], ...o });

  it('open work is next, the backlog is the backlog, whatever the record says', () => {
    const items = [item({ id: 'doing', status: 'doing' }), item({ id: 'blocked', status: 'blocked' }), item({ id: 'todo', status: 'todo' }), item({ id: 'prop', status: 'proposed' })];
    const groups = versionGroups(items, facts({ shipped: { doing: '0.1.0', todo: '0.1.0' } }));
    expect(keysOf(groups)).toEqual({ next: ['blocked', 'doing'], backlog: ['prop', 'todo'] });
  });

  it('the three paths: observed in a release, observed outside every release, estimated from the moment', () => {
    const items = [
      // 1. observed: its branch's tip is in 0.2.0, although it went to review after 0.4.0
      item({ id: 'seen', status: 'done', moves: [[local(2026, 12, 2), 'doing → review']] }),
      // 2. observed, not shipped: next, although an estimate would say 0.3.0
      item({ id: 'pending', status: 'review', moves: [[local(2026, 11, 15), 'doing → review']] }),
      // 3. estimate: the first release at or after the moment
      item({ id: 'est', status: 'review', moves: [[local(2026, 11, 12), 'doing → review']] }),
      item({ id: 'exact', status: 'done', moves: [[local(2026, 12, 1), 'doing → done']] }),
      // estimate, after the newest release: next
      item({ id: 'late', status: 'done', moves: [[local(2026, 12, 8), 'doing → done']] }),
      // a recorded version the release list does not hold (past the cap): the estimate
      item({ id: 'unknown', status: 'done', moves: [[local(2026, 12, 3), 'doing → done']] }),
    ];
    const groups = versionGroups(items, facts({ shipped: { seen: '0.2.0', unknown: '9.9.9' }, pending: ['pending'] }));
    expect(keysOf(groups)).toEqual({
      next: ['late', 'pending'],
      'v:0.5.0': ['unknown'],
      'v:0.4.0': ['exact'],
      'v:0.3.0': ['est'],
      older: ['seen'],
    });
    expect(groups.find((g) => g.key === 'older')!.older).toEqual({ count: 1, newest: releases[1] });
  });

  it('only releases holding issues count; next is always a row; an import-only issue by its last change', () => {
    const groups = versionGroups([item({ id: 'imp', status: 'done', importOnly: true, updated: local(2026, 11, 2) })], facts());
    expect(keysOf(groups)).toEqual({ next: [], 'v:0.2.0': ['imp'] });
  });

  it('a finished card with no usable time is next, not the oldest release', () => {
    const groups = versionGroups([{ key: 'line', status: 'done', updatedAt: null }], facts());
    expect(keysOf(groups)).toEqual({ next: ['line'] });
  });
});

describe('a release no issue shipped in', () => {
  const rel = (version: string, day: number) => ({ version, at: iso(local(2026, 11, day)) });
  const releases = [rel('0.1.0', 1), rel('0.2.0', 5), rel('0.3.0', 10), rel('0.4.0', 15), rel('0.5.0', 20)];
  const done = (id: string, day: number) => item({ id, status: 'done', moves: [[local(2026, 11, day), 'doing → done']] });

  it('is not listed and not counted in the older row', () => {
    // Issues in 0.2.0 to 0.5.0; 0.1.0 holds none, so the older row counts one release, not two.
    const items = [done('a', 4), done('b', 9), done('c', 14), done('d', 19)];
    const groups = versionGroups(items, { releases, shipped: {}, pending: [] });
    expect(groups.map((g) => g.key)).toEqual(['next', 'v:0.5.0', 'v:0.4.0', 'v:0.3.0', 'older']);
    expect(groups.at(-1)!.older).toEqual({ count: 1, newest: releases[1] });
    expect(offersVersions(items, { releases, shipped: {}, pending: [] })).toBe(true);
  });

  it('no release holds an issue: the version view is not offered', () => {
    const facts: ReleaseFacts = { releases, shipped: {}, pending: ['late', 'seen'] };
    const items = [
      item({ id: 'late', status: 'review', moves: [[local(2026, 11, 25), 'doing → review']] }), // after every release, estimated next
      item({ id: 'seen', status: 'done', moves: [[local(2026, 11, 12), 'doing → done']] }), // observed outside every release
      item({ id: 'doing', status: 'doing' }),
      item({ id: 'todo', status: 'todo' }),
    ];
    expect(offersVersions(items, facts)).toBe(false);
    expect(offersVersions([], facts)).toBe(false);
    // The same releases with one issue shipped in one: offered.
    expect(offersVersions(items, { ...facts, shipped: { seen: '0.3.0' } })).toBe(true);
  });
});

describe('groupCounts and the default row', () => {
  it('counts per status for one group', () => {
    const items = [item({ id: 'a', status: 'review' }), item({ id: 'b', status: 'done' }), item({ id: 'c', status: 'doing' }), item({ id: 'd', status: 'todo' })];
    const c = groupCounts(items, { key: 'x', kind: 'next', keys: new Set(['a', 'b', 'c']) });
    expect(c).toEqual({ review: 1, blocked: 0, doing: 1, done: 1, backlog: 0, total: 3 });
    expect([defaultGroup('version'), defaultGroup('week')]).toEqual(['next', 'w0']);
  });
});

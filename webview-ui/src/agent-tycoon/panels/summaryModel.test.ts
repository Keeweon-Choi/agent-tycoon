/** T-212: the 요약's sentence rule and its project rows (summaryModel.ts). */
import { describe, expect, it } from 'vitest';

import { agentsAtWork, headline, type OfficeFacts, projectRows, type RowsInput } from './summaryModel.js';

const facts = (f: Partial<OfficeFacts>): OfficeFacts => ({ waiting: 0, blocked: 0, failed: 0, working: 0, running: 0, ...f });
const keys = (f: Partial<OfficeFacts>) => {
  const h = headline(facts(f));
  return [h.rank, h.top.key, h.top.count, ...h.rest.map((l) => `${l.key}:${l.count}`)];
};

describe('the sentence', () => {
  it.each([
    [{ waiting: 2 }, ['owner', 'summary.say.owner', 2]],
    [{ blocked: 1 }, ['blocked', 'summary.say.blocked', 1]],
    [{ failed: 3 }, ['failed', 'summary.say.failed', 3]],
    [{ working: 2, running: 1 }, ['working', 'summary.say.working', 2, 'summary.say.runs:1']],
    [{ working: 1 }, ['working', 'summary.say.working', 1, 'timeline.say.idle:0']],
    [{ running: 4 }, ['working', 'summary.say.runs', 4]],
    [{}, ['rest', 'summary.say.rest', 0]],
  ])('one rank at a time: %j', (f, want) => {
    expect(keys(f)).toEqual(want);
  });

  it('the first rule that applies wins; what goes on now follows it, quieter', () => {
    const all = { waiting: 1, blocked: 2, failed: 3, working: 4, running: 5 };
    expect(keys(all)).toEqual(['owner', 'summary.say.owner', 1, 'summary.say.working:4', 'summary.say.runs:5']);
    expect(keys({ ...all, waiting: 0 })).toEqual(['blocked', 'summary.say.blocked', 2, 'summary.say.working:4', 'summary.say.runs:5']);
    expect(keys({ ...all, waiting: 0, blocked: 0 })).toEqual(['failed', 'summary.say.failed', 3, 'summary.say.working:4', 'summary.say.runs:5']);
  });

  it('a wait with nobody working says nothing about rest after it', () => {
    expect(keys({ waiting: 1 })).toEqual(['owner', 'summary.say.owner', 1]);
  });
});

const at = (min: number) => new Date(Date.parse('2026-12-02T12:00:00Z') - min * 60_000).toISOString();
const task = (id: string, project: string, status: string, min: number) => ({ id, title: `title ${id}`, project, status, updatedAt: at(min) }) as RowsInput['tasks'][number];

const base: RowsInput = {
  projects: ['a', 'b', 'c', 'd', 'e'],
  members: [
    { name: 'a', state: 'idle', wait: null },
    { name: 'b', state: 'working', wait: null },
    { name: 'c', state: 'off', wait: null },
    { name: 'd', state: 'waiting', wait: 'question' },
    { name: 'e', state: 'idle', wait: null },
    { name: 'e-worker', state: 'working', wait: null },
  ],
  projectOf: (name) => (name === 'e-worker' ? 'e' : name),
  tasks: [task('T-1', 'b', 'doing', 30), task('T-2', 'b', 'doing', 5), task('T-3', 'b', 'review', 1), task('T-4', 'a', 'blocked', 9), task('T-5', 'e-worker', 'doing', 3)],
  live: [
    { project: 'b', kind: 'job' },
    { project: 'b', kind: 'job' },
    { project: 'e-worker', kind: 'subagent' },
    { project: null, kind: 'codex' },
  ],
  lastAt: new Map([
    ['a', 111],
    ['b', 222],
  ]),
};

describe('the project rows', () => {
  it('the waited-for first, then the working, the resting, the off; the rooms order within each', () => {
    expect(projectRows(base).map((r) => [r.name, r.state])).toEqual([
      ['d', 'question'],
      ['b', 'working'],
      ['e', 'working'],
      ['a', 'idle'],
      ['c', 'off'],
    ]);
  });

  it('shows the issue in progress changed last and how many more, else none', () => {
    const rows = new Map(projectRows(base).map((r) => [r.name, r]));
    expect(rows.get('b')).toMatchObject({ issue: { id: 'T-2', title: 'title T-2', project: 'b' }, more: 1 });
    expect(rows.get('a')).toMatchObject({ issue: null, more: 0, blocked: 1 });
  });

  it("folds a Worker's wait, work, issues and runs into its project's row", () => {
    const e = projectRows(base).find((r) => r.name === 'e');
    expect(e).toMatchObject({ state: 'working', issue: { id: 'T-5' }, moving: [{ kind: 'subagent', count: 1 }] });
    const waits = projectRows({ ...base, members: [...base.members, { name: 'e-worker', state: 'waiting', wait: 'permission' }] });
    expect(waits.slice(0, 2).map((r) => [r.name, r.state])).toEqual([
      ['d', 'question'],
      ['e', 'permission'],
    ]);
  });

  it('moving things only when not zero, in the runs tab order; a run of no project is no row of its own', () => {
    const rows = new Map(projectRows(base).map((r) => [r.name, r]));
    expect(rows.get('b')!.moving).toEqual([{ kind: 'job', count: 2 }]);
    expect(rows.get('a')!.moving).toEqual([]);
    expect(rows.get('d')!.moving).toEqual([]);
  });

  it('a resting or off row carries its last message time when there is one; a working row never', () => {
    const rows = new Map(projectRows(base).map((r) => [r.name, r]));
    expect(rows.get('a')!.lastAt).toBe(111);
    expect(rows.get('c')!.lastAt).toBeNull();
    expect(rows.get('b')!.lastAt).toBeNull();
  });
});

describe('the agents at work', () => {
  it('counts a Worker at work under a resting Lead, so the sentence agrees with its working row', () => {
    const members: RowsInput['members'] = [
      { name: 'e', state: 'idle', wait: null },
      { name: 'e-worker', state: 'working', wait: null },
    ];
    const working = agentsAtWork(members);
    expect(working).toBe(1);
    expect(headline(facts({ working })).rank).toBe('working');
    expect(projectRows({ ...base, projects: ['e'], members }).map((r) => r.state)).toEqual(['working']);
  });
});

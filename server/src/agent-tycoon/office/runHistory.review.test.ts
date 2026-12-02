// Review T-228: cases the branch's runHistory.test.ts lacks (hostile input, edges of the overlap on real
// records, malformed records, the history row against the pushed row).
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { RUN_HISTORY_MAX_MS } from '../../constants.js';
import { codexDir,CodexTasks } from '../engine/codex.js';
import { EngineEvents, eventsPath, isoLocal } from '../engine/events.js';
import { Jobs, jobsDir } from '../engine/jobs.js';
import { type RunHistoryDeps, runHistoryReply } from './runHistory.js';

const HOUR = 3_600_000;
const NOW = Date.parse('2026-12-03T03:00:00Z');
const none: RunHistoryDeps = { jobs: () => [], codex: () => [], subagents: () => ({ runs: [] }) };
const tmp: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const d of tmp.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
const tempHome = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'agty-run-history-review-'));
  tmp.push(d);
  return d;
};
const jobsOf = (home: string) =>
  new Jobs({ home, events: new EngineEvents(eventsPath(home)), env: () => ({ HOME: home }), systemdRun: null, worker: null, now: () => NOW });

function writeJob(dir: string, id: string, fields: Record<string, unknown>) {
  const r = {
    id, pid: null, pstart: null, boot: 'b', project: 'alpha', cmd: `run ${id}`, desc: null, dir, tab: null, tty: false,
    log: path.join(dir, `${id}.log`), started: isoLocal(NOW - 2 * HOUR), ended: isoLocal(NOW - HOUR), exit: 0, source: 'cli', ...fields,
  };
  fs.writeFileSync(path.join(dir, `${id}.json`), `${JSON.stringify(r)}\n`);
}

describe('runHistory review (T-228)', () => {
  it('every hostile shape of a bound is a refusal with finite echoes, never a read and never a throw', () => {
    const deps = { jobs: vi.fn(() => []), codex: vi.fn(() => []), subagents: vi.fn(() => ({ runs: [] })) };
    const shapes: unknown[] = [true, false, null, undefined, [], [1], {}, { valueOf: () => 1 }, '5', '', 1n];
    for (const bad of shapes)
      for (const [from, to] of [[bad, 10], [0, bad]] as const) {
        const r = runHistoryReply({ type: 'runHistory', requestId: 'h', from, to }, deps)!;
        expect(r.errorCode).toBe('run_history_bad_range');
        expect(Number.isFinite(r.from) && Number.isFinite(r.to)).toBe(true);
      }
    // 1e300 + 1 === 1e300: an empty range after rounding.
    expect(runHistoryReply({ type: 'runHistory', requestId: 'h', from: 1e300, to: 1e300 + 1 }, deps)!.errorCode).toBe('run_history_bad_range');
    expect(runHistoryReply({ type: 'runHistory', requestId: 'h', from: -1e308, to: 1e308 }, deps)!.errorCode).toBe('run_history_bad_range');
    expect(deps.jobs).not.toHaveBeenCalled();
    // A negative (pre-1970) but well-formed range is read and simply empty.
    expect(runHistoryReply({ type: 'runHistory', requestId: 'h', from: -10, to: 10 }, none)!.errorCode).toBeUndefined();
    // Exactly the maximum is answered, one ms more is refused, wherever it sits.
    expect(runHistoryReply({ type: 'runHistory', requestId: 'h', from: NOW, to: NOW + RUN_HISTORY_MAX_MS }, none)!.errorCode).toBeUndefined();
    expect(runHistoryReply({ type: 'runHistory', requestId: 'h', from: NOW, to: NOW + RUN_HISTORY_MAX_MS + 1 }, none)!.errorCode).toBe('run_history_bad_range');
  });

  it('a requestId is echoed as given (control characters included) and only to the asker; extra properties change nothing', () => {
    const id = 'a\u0000b\nc‮';
    const r = runHistoryReply({ type: 'runHistory', requestId: id, from: 1, to: 2, jobs: ['x'], errorCode: 'forged', __proto__: { from: 0 } }, none)!;
    expect(r.requestId).toBe(id);
    expect(r.errorCode).toBeUndefined();
    expect(Object.keys(r).sort()).toEqual(['codex', 'from', 'jobs', 'requestId', 'subagents', 'to', 'type']);
    for (const requestId of [null, [], {}, true, 'x'.repeat(128)])
      expect(runHistoryReply({ type: 'runHistory', requestId, from: 1, to: 2 }, none) === null).toBe(requestId !== 'x'.repeat(128));
  });

  it('a flood of requests is answered one by one without a throw', () => {
    for (let i = 0; i < 2_000; i++) expect(runHistoryReply({ type: 'runHistory', requestId: `f${i}`, from: i, to: i + 1 }, none)).not.toBeNull();
  });

  it('the overlap on real records: ends on `from` in, starts on `to` out, an unreadable start or end out, running in', () => {
    const home = tempHome();
    const dir = jobsDir(home, 'linux');
    fs.mkdirSync(dir, { recursive: true });
    const from = NOW - 10 * HOUR;
    const to = NOW - 5 * HOUR;
    writeJob(dir, 'ends-on-from', { started: isoLocal(from - HOUR), ended: isoLocal(from) });
    writeJob(dir, 'starts-on-to', { started: isoLocal(to), ended: isoLocal(to + HOUR) });
    writeJob(dir, 'no-start', { started: 'garbage' });
    writeJob(dir, 'no-end', { started: isoLocal(from + HOUR), ended: 'garbage' });
    writeJob(dir, 'missing-start', { started: undefined });
    const r = runHistoryReply({ type: 'runHistory', requestId: 'o', from, to }, { ...none, jobs: (k) => jobsOf(home).historyJobs(k) })!;
    expect(r.errorCode).toBeUndefined();
    expect(r.jobs.map((j) => j.id)).toEqual(['ends-on-from']);
  });

  it('one malformed record in the month does not blank the whole answer', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const home = tempHome();
    const dir = jobsDir(home, 'linux');
    fs.mkdirSync(dir, { recursive: true });
    writeJob(dir, 'good', {});
    writeJob(dir, 'bad-cmd', { cmd: 42 });
    const r = runHistoryReply({ type: 'runHistory', requestId: 'm', from: NOW - 5 * HOUR, to: NOW }, { ...none, jobs: (k) => jobsOf(home).historyJobs(k) })!;
    expect(r.errorCode).toBeUndefined();
    expect(r.jobs.map((j) => j.id)).toContain('good');
  });

  it('a history row is the pushed row without progress, bars or stop line; a Codex history row is the pushed row', () => {
    const home = tempHome();
    const dir = jobsDir(home, 'linux');
    fs.mkdirSync(dir, { recursive: true });
    writeJob(dir, 'failed', { exit: 3, gpu: true, run: { task: 'T-1', script: 's', role: 'worker' } });
    fs.writeFileSync(path.join(dir, 'failed.log'), 'ValueError: boom\n');
    const jobs = jobsOf(home);
    const pushed = jobs.officeJobs().find((j) => j.id === 'failed')!;
    expect(pushed.stopLine).toBeTruthy();
    const [row] = jobs.historyJobs(() => true);
    const { stopLine: _l, stopPct: _p, bars: _b, ...rest } = pushed;
    expect(row).toEqual(rest);

    const cdir = codexDir(home, 'linux');
    fs.mkdirSync(cdir, { recursive: true });
    fs.writeFileSync(path.join(cdir, '2026-120301-a.json'), JSON.stringify({
      id: '2026-120301-a', project: 'alpha', model: 'm', state: 'done', dir: home, worktree: null, branch: 'b', base: null, spec: '/s/spec.md',
      started: isoLocal(NOW - 2 * HOUR), ended: isoLocal(NOW - HOUR), exit: 0, resetAt: null, sid: 'secret-thread', commits: 1, jobId: 'j', log: '/l', pid: 9, source: 'cli',
    }));
    const codex = new CodexTasks({ home, jobs: {} as Jobs, worktree: async () => ({ path: '', branch: '' }), folderOf: () => null, platform: 'linux', now: () => NOW } as ConstructorParameters<typeof CodexTasks>[0]);
    expect(codex.historyTasks(() => true)).toEqual(codex.tasks());
    expect(JSON.stringify(codex.historyTasks(() => true))).not.toMatch(/secret-thread|"dir"|"log"|agentId/);
  });

  it("a history job row carries only the contract's OfficeJob fields (no log path, folder or tty)", () => {
    const home = tempHome();
    const dir = jobsDir(home, 'linux');
    fs.mkdirSync(dir, { recursive: true });
    writeJob(dir, 'a', { gpu: true, run: { task: 'T-1', script: 's', role: 'worker' }, desc: 'd', notify: { to: 'lead' } });
    const allowed = new Set(['id', 'pid', 'project', 'cmd', 'tab', 'label', 'created', 'started', 'ended', 'exit', 'stopped', 'progress', 'gpu', 'gpuId', 'run']);
    const [row] = jobsOf(home).historyJobs(() => true);
    expect(Object.keys(row).filter((k) => !allowed.has(k))).toEqual([]);
  });
});

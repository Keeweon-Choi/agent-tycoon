import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { RunHistoryResult } from '../../../../core/src/messages.js';
import { RUN_HISTORY_MAX_MS } from '../../constants.js';
import { configDirectory } from '../configPath.js';
import { EngineEvents, eventsPath, isoLocal } from '../engine/events.js';
import { historyRows, type JobRecord, Jobs, jobsDir } from '../engine/jobs.js';
import type { LevelStore } from '../levels.js';
import { ROSTER, startEngineOffice } from '../officeTestKit.js';
import { RosterStore } from '../roster.js';
import { TempStaff } from '../tempStaff.js';
import { overlaps, type RunHistoryDeps, runHistoryReply } from './runHistory.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.parse('2026-12-03T03:00:00Z');

const tmp: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const d of tmp.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
const tempHome = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'agty-run-history-'));
  tmp.push(d);
  return d;
};

/** A finished job record `ago` ms before NOW that ran `took` ms (null: still running). */
function record(dir: string, n: number, ago: number, took: number | null, exit = 0): JobRecord {
  const start = NOW - ago;
  const id = `job-${String(n).padStart(4, '0')}`;
  const r: JobRecord = {
    id,
    pid: null,
    pstart: null,
    boot: 'test-boot',
    project: 'alpha',
    cmd: `npm run step-${n}`,
    desc: `step ${n}`,
    dir,
    tab: null,
    tty: false,
    log: path.join(dir, `${id}.log`),
    started: isoLocal(start),
    ended: took === null ? null : isoLocal(start + took),
    exit: took === null ? null : exit,
    source: 'cli',
  };
  fs.writeFileSync(path.join(dir, `${id}.json`), `${JSON.stringify(r)}\n`);
  return r;
}

const jobsOf = (home: string) =>
  new Jobs({ home, events: new EngineEvents(eventsPath(home)), env: () => ({ HOME: home }), systemdRun: null, worker: null, now: () => NOW });

const none: RunHistoryDeps = { jobs: () => [], codex: () => [], subagents: () => ({ runs: [] }) };

describe('runHistory (T-228)', () => {
  it('a run belongs to a range when it overlaps it: started before its end, ended at or after its start or still running', () => {
    const keep = overlaps(100, 200);
    expect(keep(150, 160)).toBe(true); // inside
    expect(keep(50, 100)).toBe(true); // ends on its start
    expect(keep(50, 99)).toBe(false); // ended before it
    expect(keep(50, null)).toBe(true); // still running since before it
    expect(keep(199, null)).toBe(true);
    expect(keep(200, 250)).toBe(false); // starts on its end: the next range's
    expect(keep(NaN, 150)).toBe(false); // no readable start: never drawn
  });

  it('refuses a range it cannot read with a code, reads nothing for it, and never answers what names no request', () => {
    const deps = { jobs: vi.fn(() => []), codex: vi.fn(() => []), subagents: vi.fn(() => ({ runs: [] })) };
    const bad: Array<[unknown, unknown]> = [
      ['1', 2],
      [1, null],
      [NaN, 2],
      [1, Infinity],
      [-Infinity, 2],
      [2, 2], // empty
      [3, 2], // backwards
      [0, RUN_HISTORY_MAX_MS + 1], // longer than the longest period and its margin
    ];
    for (const [from, to] of bad) {
      const r = runHistoryReply({ type: 'runHistory', requestId: 'r1', from, to }, deps);
      expect(r).toMatchObject({ type: 'runHistoryResult', requestId: 'r1', jobs: [], codex: [], subagents: [], errorCode: 'run_history_bad_range' });
      expect(Number.isFinite(r!.from) && Number.isFinite(r!.to)).toBe(true);
    }
    expect(deps.jobs).not.toHaveBeenCalled();
    expect(deps.codex).not.toHaveBeenCalled();
    expect(deps.subagents).not.toHaveBeenCalled();
    for (const requestId of [undefined, 7, '', 'x'.repeat(129)]) expect(runHistoryReply({ type: 'runHistory', requestId, from: 1, to: 2 }, deps)).toBeNull();
    // The longest allowed range is answered.
    expect(runHistoryReply({ type: 'runHistory', requestId: 'r2', from: 0, to: RUN_HISTORY_MAX_MS }, none)?.errorCode).toBeUndefined();
  });

  it('a store that throws is a refusal, not a crash', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const r = runHistoryReply({ type: 'runHistory', requestId: 'r', from: 1, to: 2 }, { ...none, jobs: () => { throw new Error('disk'); } });
    expect(r).toMatchObject({ jobs: [], codex: [], subagents: [], errorCode: 'run_history_failed' });
  });

  it('reads the kept job records of the range, without what comes from a log, and says from when sub-agent runs are whole', () => {
    const home = tempHome();
    const dir = jobsDir(home, 'linux');
    fs.mkdirSync(dir, { recursive: true });
    record(dir, 1, 3 * DAY, HOUR, 2); // three days ago, failed
    record(dir, 2, 3 * DAY - 2 * HOUR, HOUR); // the same day
    record(dir, 3, 10 * DAY, HOUR); // before the range
    record(dir, 4, 30 * HOUR, null); // still running: in every range since
    const jobs = jobsOf(home);
    const from = NOW - 4 * DAY;
    const to = NOW - 2 * DAY;
    const r = runHistoryReply(
      { type: 'runHistory', requestId: 'w', from, to },
      { ...none, jobs: (keep) => jobs.historyJobs(keep), subagents: () => ({ runs: [], whole: from + HOUR }) },
    )!;
    expect(r.jobs.map((j) => j.id).sort()).toEqual(['job-0001', 'job-0002']);
    const failed = r.jobs.find((j) => j.id === 'job-0001')!;
    expect(failed).toMatchObject({ exit: 2, label: 'step 1', progress: null, project: 'alpha' });
    expect(failed).not.toHaveProperty('stopLine');
    expect(failed).not.toHaveProperty('bars');
    expect(r.subagentsFrom).toBe(new Date(from + HOUR).toISOString());
    // A range that reaches now also has the running one.
    const now = runHistoryReply({ type: 'runHistory', requestId: 'n', from: NOW - DAY, to: NOW + DAY }, { ...none, jobs: (keep) => jobs.historyJobs(keep) })!;
    expect(now.jobs.map((j) => j.id)).toEqual(['job-0004']);
  });

  it('a record that cannot be a row is left out, the rest stay, and one line says how many (never what)', () => {
    const lines: number[] = [];
    const rows = historyRows([1, 2, 3, 4], (n) => {
      if (n % 2 === 0) throw new Error(`secret ${n}`);
      return n * 10;
    }, (count) => lines.push(count));
    expect(rows).toEqual([10, 30]);
    expect(lines).toEqual([2]);
    expect(historyRows([1], (n) => n, (count) => lines.push(count))).toEqual([1]);
    expect(lines).toEqual([2]); // nothing left out: no line
  });

  it('the roster gives every sub-agent run of the range, and from when it is whole only past the start', () => {
    const home = tempHome();
    let clock = NOW - 5 * DAY;
    const roster = new RosterStore(path.join(configDirectory(home), 'roster.json'), { now: () => clock });
    const run = (exec: string, start: number, end: number | null) => {
      clock = start;
      roster.bind('alpha', exec, { provider: 'claude', desc: exec, seen: 'spawn', spawner: 'alpha' });
      if (end !== null) {
        clock = end;
        roster.release(exec);
      }
    };
    run('claude:a', NOW - 5 * DAY, NOW - 5 * DAY + HOUR);
    run('claude:b', NOW - 2 * DAY, NOW - 2 * DAY + HOUR);
    run('claude:c', NOW - 3 * HOUR, null);
    const staff = new TempStaff({ roster, levels: {} as LevelStore, projectOf: () => null, live: () => true, nameOf: () => null, changed: () => {}, runsChanged: () => {} });
    expect(staff.runsBetween(NOW - 3 * DAY, NOW - DAY).runs.map((r) => r.execution)).toEqual(['claude:b']);
    expect(staff.runsBetween(NOW - 6 * DAY, NOW).runs.map((r) => r.execution)).toEqual(['claude:c', 'claude:b', 'claude:a']);
    expect(staff.runsBetween(NOW - 6 * DAY, NOW).whole).toBeUndefined(); // nothing pruned
  });

  it('answers about 600 job records in one request (timed)', () => {
    const home = tempHome();
    const dir = jobsDir(home, 'linux');
    fs.mkdirSync(dir, { recursive: true });
    // About a month of this PC's pace (~570 a month): one every 72 minutes, a few minutes each.
    for (let n = 0; n < 600; n++) record(dir, n, n * 72 * 60_000 + 10 * 60_000, 5 * 60_000, n % 13 === 0 ? 1 : 0);
    const jobs = jobsOf(home);
    const msg = { type: 'runHistory', requestId: 'm', from: NOW - 30 * DAY, to: NOW + DAY };
    const deps = { ...none, jobs: (keep: Parameters<RunHistoryDeps['jobs']>[0]) => jobs.historyJobs(keep) };
    runHistoryReply(msg, deps); // warm the file cache
    const t0 = performance.now();
    const r = runHistoryReply(msg, deps)!;
    const ms = performance.now() - t0;
    console.log(`[run history] ${r.jobs.length} of 600 job records in ${ms.toFixed(1)} ms, ${JSON.stringify(r).length} bytes`);
    expect(r.jobs.length).toBe(600); // every one ended inside the 30 days
    expect(ms).toBeLessThan(5_000);
  });

  it('the answer goes to the asking socket only, never to everyone', async () => {
    const { office, messages, home } = await startEngineOffice({ projects: ROSTER });
    const dir = jobsDir(home, 'linux');
    fs.mkdirSync(dir, { recursive: true });
    const mine = record(dir, 9, 3 * DAY, HOUR, 1);
    const asker: Array<Record<string, unknown>> = [];
    const other: Array<Record<string, unknown>> = [];
    office.onClientReady((m) => other.push(m));
    other.length = 0;
    const before = messages.length;
    const ended = Date.parse(mine.ended!);
    office.onClientMessage({ type: 'runHistory', requestId: 'q1', from: ended - DAY, to: ended + DAY }, (m) => asker.push(m), false);
    const reply = asker.find((m) => m.type === 'runHistoryResult') as unknown as RunHistoryResult;
    expect(reply.requestId).toBe('q1');
    expect(reply.jobs.map((j) => j.id)).toEqual(['job-0009']);
    expect(other.some((m) => m.type === 'runHistoryResult')).toBe(false);
    expect(messages.slice(before).some((m) => m.type === 'runHistoryResult')).toBe(false);
  });
});

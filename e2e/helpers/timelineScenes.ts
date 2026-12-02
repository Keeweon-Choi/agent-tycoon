/**
 * T-204: histories for the 현황판's 타임라인, written into a temp HOME before the daemon starts, in the
 * daemon's own formats and through its own stores where it has one: job records (and logs) in
 * `<state>/jobs/`, Codex task records in `<state>/codex/`, sub-agent runs through RosterStore
 * (`roster.json`), issues and their executions through TaskStore (`tasks.json`), and the Lead's
 * Claude transcript (the boss's messages, the Lead's replies) under `<home>/.claude/projects/`. Every
 * time is relative to the clock at seeding. A run "still going" is a job whose process is alive: a
 * `sleep` this module starts and `stopSeeded()` ends (never anything else).
 *
 * What cannot be seeded honestly is left out: an open question's age (the daemon's start wakes the
 * Lead with its 자동 복구 turn, so a question asked before the start is no longer its last word; the
 * spec plays the question live instead), a running sub-agent or Codex task (a start ends every open
 * sub-agent binding, and a running Codex record would start a real worker).
 */
import { type ChildProcess, spawn } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { configDirectory } from '../../server/src/agent-tycoon/configPath';
import { codexDir, type CodexRecord, saveCodex } from '../../server/src/agent-tycoon/engine/codex';
import { isoLocal } from '../../server/src/agent-tycoon/engine/events';
import { type JobRecord, jobsDir, procStart } from '../../server/src/agent-tycoon/engine/jobs';
import { tasksPath,TaskStore } from '../../server/src/agent-tycoon/engine/tasks';
import { RosterStore } from '../../server/src/agent-tycoon/roster';

const MIN = 60_000;
const SEC = 1_000;

/** One run of a scene: `ago` and `took` in ms; `took: null` is still going (a job only). */
export interface SceneRun {
  kind: 'job' | 'codex' | 'subagent';
  label: string;
  ago: number;
  took: number | null;
  exit?: number;
  issue?: string;
}

export interface Scene {
  runs: SceneRun[];
  /** Issues the runs are recorded on, each with its status moves (`ago`, status). */
  issues?: { id: string; title: string; moves: [number, string][] }[];
  /** The boss's messages to the Lead, ms ago, each with the Lead's reply a little later. */
  owner?: { ago: number; text: string; reply: string }[];
}

/** The last hour: twelve runs on five rows. */
export const HOUR: Scene = {
  runs: [
    { kind: 'job', label: '빌드', ago: 52 * MIN, took: 90 * SEC, exit: 0 },
    { kind: 'subagent', label: '작업판 정리', ago: 50 * MIN, took: 6 * MIN },
    { kind: 'subagent', label: '요청 2 고침', ago: 49 * MIN, took: 18 * MIN },
    { kind: 'codex', label: '워크트리 수정 1차', ago: 41 * MIN, took: 12 * MIN, exit: 1, issue: 'T-12' },
    // One lane, three short runs right after one another.
    { kind: 'job', label: '린트', ago: 36 * MIN, took: 10 * SEC, exit: 0 },
    { kind: 'job', label: '타입 검사', ago: 36 * MIN - 15 * SEC, took: 30 * SEC, exit: 0 },
    { kind: 'job', label: '단위 테스트', ago: 36 * MIN - 50 * SEC, took: 50 * SEC, exit: 0 },
    { kind: 'subagent', label: '요청 1, 2 검토', ago: 29 * MIN, took: 8 * MIN },
    { kind: 'codex', label: '워크트리 수정 2차', ago: 26 * MIN, took: 13 * MIN, exit: 0, issue: 'T-12' },
    { kind: 'job', label: '배포 전 검사 1차', ago: 24 * MIN, took: 12 * MIN, exit: 3, issue: 'T-14' },
    { kind: 'job', label: 'e2e 묶음', ago: 16 * MIN, took: null },
    { kind: 'job', label: '배포 전 검사 2차', ago: 7 * MIN, took: null, issue: 'T-14' },
  ],
  issues: [
    { id: 'T-12', title: '워크트리 경로 고치기', moves: [[28 * MIN, 'review'], [27 * MIN, 'doing']] },
    { id: 'T-14', title: '배포 전 검사 통과시키기', moves: [[11 * MIN, 'review'], [9 * MIN, 'doing']] },
  ],
  owner: [
    { ago: 53 * MIN, text: '요청 세 가지 정리해서 맡겨 줘', reply: '네, 나눠서 맡길게요.' },
    { ago: 52 * MIN, text: '검토도 같이 부탁해', reply: '검토도 넣었어요.' },
    { ago: 19 * MIN, text: '배포 전 검사 다시 돌려 줘', reply: '고쳐서 다시 돌릴게요.' },
  ],
};

const TODAY_ROWS = ['job', 'subagent', 'job', 'codex'] as const;
const TODAY_NAMES = ['빌드', '단위 테스트', '린트', '문서 정리', '로그 분석', '데이터 정리', '배포 전 검사', '리뷰 반영'];

/** Ten hours: a steady morning, a quiet stretch, a busy one, the last hour; about forty runs. */
export function todayScene(): Scene {
  const runs: SceneRun[] = [];
  const add = (i: number, ago: number, took: number | null, exit = 0) =>
    runs.push({ kind: took === null ? 'job' : TODAY_ROWS[i % TODAY_ROWS.length], label: `${TODAY_NAMES[i % TODAY_NAMES.length]} ${i + 1}`, ago, took, exit });
  let i = 0;
  // 10 h to 6 h ago: one every 25 minutes, 3 to 20 minutes long.
  for (let at = 600 * MIN; at > 360 * MIN; at -= 25 * MIN, i++) add(i, at, (3 + ((i * 7) % 18)) * MIN, i === 4 ? 2 : 0);
  // 6 h to 3.5 h ago: nothing. 3.5 h to 1.5 h ago: one every 5.5 minutes, 10 s to 8 min, overlapping.
  for (let at = 210 * MIN; at > 90 * MIN; at -= 5.5 * MIN, i++) add(i, at, ((i * 37) % 480) * SEC + 10 * SEC, i % 9 === 0 ? 1 : 0);
  // The last 1.5 h: one every 12 minutes, the last one still going.
  for (let at = 85 * MIN; at > 5 * MIN; at -= 12 * MIN, i++) add(i, at, (2 + (i % 6)) * MIN);
  add(i, 4 * MIN, null);
  const owner = [580, 575, 400, 205, 200, 120, 30].map((m) => ({ ago: m * MIN, text: '다음 일 부탁해', reply: '네, 맡길게요.' }));
  return { runs, owner };
}

const DAY = 24 * 60 * MIN;

/** T-228: the host's midnight that starts today (this machine is the host). */
export const hostToday = (now = Date.now()): number => {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

/** T-228: the days back from today that `monthScene` fills, and how many of each day's runs fail. */
export const MONTH_DAYS = [1, 2, 3, 5, 6, 9, 12, 13, 16, 20, 23, 27];
export const MONTH_FAILING: Readonly<Record<number, number>> = { 2: 2, 3: 1, 5: 3, 12: 1 };

/** T-228: a month of an office at work: a few runs on most days, failures on days at least two days back
 *  (the pushed 24 hours never hold them), quiet days between (4 days back among them), a job across a
 *  midnight, and today's first minutes. Days are counted back from the host's midnight. */
export function monthScene(now = Date.now()): Scene {
  const today = hostToday(now);
  const runs: SceneRun[] = [];
  const ago = (day: number, hour: number) => now - (today - day * DAY + hour * 60 * MIN);
  const kinds = ['job', 'job', 'subagent', 'codex', 'job'] as const;
  for (const day of MONTH_DAYS) {
    let fails = MONTH_FAILING[day] ?? 0;
    const n = 4 + ((day * 3) % 5);
    for (let i = 0; i < n; i++) {
      const kind = kinds[(day + i) % kinds.length];
      const exit = kind !== 'subagent' && fails > 0 ? (fails--, 1) : 0;
      const label = `${TODAY_NAMES[(day + i) % TODAY_NAMES.length]} ${day}-${i + 1}`;
      runs.push({ kind, label, ago: ago(day, 9 + i * 1.5 + (day % 3) * 0.4), took: (6 + ((day * 7 + i * 11) % 40)) * MIN, exit });
    }
  }
  // Across the midnight between 3 and 2 days back: 23:20 to 00:50.
  runs.push({ kind: 'job', label: '밤샘 학습', ago: ago(3, 23 + 1 / 3), took: 90 * MIN });
  // Today's first minutes (a clock in those very minutes gets none).
  if (now - today > 3 * MIN) runs.push({ kind: 'job', label: '아침 빌드', ago: now - (today + 2 * MIN), took: 30 * SEC });
  return { runs };
}

/** The processes this module started for runs still going (ended by stopSeeded). */
const started: ChildProcess[] = [];

/** End the `sleep`s this module started (the only processes it ever ends). */
export function stopSeeded(): void {
  for (const child of started.splice(0)) child.kill('SIGTERM');
}

const stamp = (t: number) => {
  const d = new Date(t);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};

/** This boot's id, as the job store keeps it (Linux: the kernel's; the e2e suite runs there). */
const bootId = () => fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf-8').trim();

/**
 * Write `scene` for the Lead `lead` (its folder `folder`, its resumed session `sessionId`, whose
 * transcript is written only when the scene has messages: an empty one is no session to resume) into `home`,
 * relative to `now`. Refuses a HOME outside the system's temp folder.
 */
export function seedScene(home: string, scene: Scene, o: { lead: string; folder: string; sessionId: string; now?: number }): void {
  if (!path.resolve(home).startsWith(fs.realpathSync(os.tmpdir())) && !path.resolve(home).startsWith(os.tmpdir()))
    throw new Error(`not a temp HOME: ${home}`);
  const now = o.now ?? Date.now();
  const env = { HOME: home };
  const jobs = jobsDir(home, 'linux', env);
  const codex = codexDir(home, 'linux', env);
  fs.mkdirSync(jobs, { recursive: true, mode: 0o700 });
  fs.mkdirSync(codex, { recursive: true, mode: 0o700 });
  let clock = now;
  const roster = new RosterStore(path.join(configDirectory(home), 'roster.json'), { now: () => clock });
  const boot = bootId();
  const records = new Map<string, JobRecord>();
  const codexRecords = new Map<string, CodexRecord>();
  const attach: { issue: string; kind: 'job' | 'codex'; ref: string; at: number }[] = [];

  scene.runs.forEach((r, n) => {
    const start = now - r.ago;
    const end = r.took === null ? null : start + r.took;
    const id = `${stamp(start)}-${o.lead}${n ? `-${n + 1}` : ''}`;
    if (r.kind === 'subagent') {
      const exec = `claude:toolu_${crypto.randomBytes(8).toString('hex')}`;
      clock = start;
      roster.bind(o.lead, exec, { provider: 'claude', desc: r.label, seen: 'spawn', spawner: o.lead });
      clock = end ?? now;
      roster.release(exec);
      return;
    }
    const log = path.join(jobs, `${id}.log`);
    let pid: number | null = null;
    let pstart: string | null = null;
    if (end === null) {
      const child = spawn('sleep', ['3600'], { detached: true, stdio: 'ignore' });
      child.unref();
      started.push(child);
      pid = child.pid!;
      pstart = procStart(pid, 'linux');
    }
    fs.writeFileSync(log, end === null ? '' : `ok\n[작업 종료 · exit ${r.exit ?? 0} · ${isoLocal(end).slice(5, 16).replace('T', ' ')}]\n`);
    const job: JobRecord = {
      id,
      pid,
      pstart,
      boot,
      project: o.lead,
      cmd: r.kind === 'codex' ? `agty-worker codex ${id}` : `npm run ${r.label}`,
      desc: r.kind === 'codex' ? null : r.label,
      dir: o.folder,
      tab: null,
      tty: false,
      log,
      started: isoLocal(start),
      ended: end === null ? null : isoLocal(end),
      exit: end === null ? null : (r.exit ?? 0),
      source: 'cli',
      ...(r.kind === 'codex' && { kind: 'codex' as const }),
    };
    fs.writeFileSync(path.join(jobs, `${id}.json`), `${JSON.stringify(job)}\n`, { mode: 0o600 });
    if (r.kind === 'codex') {
      const rec: CodexRecord = {
        id,
        project: o.lead,
        model: 'terra',
        state: r.exit ? 'failed' : 'done',
        dir: o.folder,
        worktree: null,
        branch: null,
        base: null,
        spec: path.join(o.folder, `${id}.md`),
        title: r.label,
        started: isoLocal(start),
        ran: isoLocal(start),
        ended: isoLocal(end!),
        exit: r.exit ?? 0,
        resetAt: null,
        sid: null,
        commits: null,
        jobId: id,
        log,
        pid: null,
        source: 'cli',
      };
      saveCodex(codex, rec);
      codexRecords.set(id, rec);
    } else records.set(id, job);
    if (r.issue) attach.push({ issue: r.issue, kind: r.kind, ref: id, at: start });
  });
  roster.flush();

  if (scene.issues?.length) {
    const store = new TaskStore(tasksPath(home), undefined, () => undefined);
    const events: { at: number; go: () => void }[] = [];
    for (const issue of scene.issues) {
      const first = Math.min(...attach.filter((a) => a.issue === issue.id).map((a) => a.at), now);
      events.push({ at: first - MIN, go: () => void store.add({ id: issue.id, project: o.lead, title: issue.title, status: 'doing' }, o.lead, first - MIN) });
      for (const [ago, status] of issue.moves) events.push({ at: now - ago, go: () => void store.update(issue.id, { status }, o.lead, now - ago) });
    }
    for (const a of attach) events.push({ at: a.at, go: () => void store.attach(a.issue, { kind: a.kind, ref: a.ref }, o.lead, a.at) });
    for (const e of events.sort((a, b) => a.at - b.at)) e.go();
    // The ends, as the daemon settles them from the records.
    store.observe({ codex: (id) => codexRecords.get(id) ?? null, job: (id) => records.get(id) ?? null }, now);
  }

  // The Lead's transcript: the boss's messages and the Lead's replies, as Claude Code writes them.
  if (!scene.owner?.length) return;
  const lines = (scene.owner ?? []).flatMap((m) => {
    const at = now - m.ago;
    const base = { sessionId: o.sessionId, cwd: o.folder };
    return [
      { ...base, type: 'user', uuid: crypto.randomUUID(), timestamp: new Date(at).toISOString(), message: { role: 'user', content: m.text } },
      { ...base, type: 'assistant', uuid: crypto.randomUUID(), timestamp: new Date(at + 20 * SEC).toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: m.reply }] } },
      { ...base, type: 'system', subtype: 'turn_duration', uuid: crypto.randomUUID(), timestamp: new Date(at + 21 * SEC).toISOString() },
    ];
  });
  const transcript = path.join(home, '.claude', 'projects', o.folder.replace(/[^a-zA-Z0-9-]/g, '-'), `${o.sessionId}.jsonl`);
  fs.mkdirSync(path.dirname(transcript), { recursive: true });
  fs.writeFileSync(transcript, lines.map((l) => `${JSON.stringify(l)}\n`).join(''));
}

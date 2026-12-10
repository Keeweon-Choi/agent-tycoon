/**
 * agty job, jobs and stop (T-0019, agent-tycoon/docs/design/agty-cli.md §6): the
 * user's long commands, started detached by the daemon when an orchestrator
 * asks over the local socket. The web UI only lists them, reads their logs
 * and stops them.
 *
 * A job is `bash -lc` (Linux, macOS; under `script -qfc` with -t, a pseudo
 * terminal, on Linux) or `cmd /d /s /c` (Windows), in a new session and, when
 * there is a systemd user manager, its own user scope: a session ending or the
 * service restarting never takes a job along (handoff 2-13). Records
 * and logs live in ~/.local/state/agent-tycoon/jobs/ (Windows: %LOCALAPPDATA%):
 * <id>.json, <id>.log, and <id>.exit, which the job's wrapper writes when its
 * command ends, so an end is known even when the daemon was down. A job that
 * vanished without it (a reboot, a kill) ends with exit null. HIF §3's fields.
 */
import type { ChildProcess, SpawnOptions } from 'child_process';
import { execFileSync, spawn, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { type Coded, type Refused, refused } from '../../../../core/src/agent-tycoon/serverText.js';
import type { JobProgress, OfficeJob, OfficeJobRun } from '../../../../core/src/messages.js';
import { stateDirectory } from '../configPath.js';
import { JOB_ID_RE } from '../controlIdentity.js';
import { digestJobLog, maskJobLog } from '../jobDigest.js';
import { cmdKey, estimateProgress, rememberDuration } from '../jobHistory.js';
import { deriveJobName, readNameRules } from '../jobNames.js';
import { LABEL } from '../labels.js';
import { findOnPath } from '../providers/claudeProvider.js';
import { windowsCmd } from '../spawnJson.js';
import type { EngineEvents } from './events.js';
import { isoLocal } from './events.js';
import { parseTqdm, parseTqdmBars, readLogTail, tqdmBarKey } from './jobProgress.js';
import { writeAtomic } from './messenger.js';
import { appendMissing } from './sessionPath.js';

/** The tqdm bar (TQDM_ASCII): smooth blocks, never '#'. */
export const TQDM_ASCII = ' ▏▎▍▌▋▊▉█';
/** The job's own shell: the command in a subshell (its `exit` still gets the end
 *  line), then the end line and the exit file. */
export const JOB_WRAPPER =
  '(eval "$AGTY_JOB_CMD"); r=$?; echo "[작업 종료 · exit $r · $(date "+%m-%d %H:%M")]"; printf "%s\\n" "$r" > "$AGTY_JOB_EXIT"; exit $r';
/** The pseudo terminal a -t job runs in (the job panel shows about this much). */
export const JOB_PTY_COLS = 120;
export const JOB_PTY_ROWS = 40;
const DAY = 86_400_000;
const LOG_READ_MAX = 64 * 1024;
const CMD_EVENT_MAX = 300;
/** A failed job's stop line on its card (one line of the log). */
const STOP_LINE_MAX = 200;
/** The one job id shape (controlIdentity.cjs, shared with the CLI). */
export const ID_RE = JOB_ID_RE;

type LogState = { size: number; mtimeMs: number };

function sameTqdmBar(a: JobProgress, b: JobProgress): boolean {
  return (
    a.label === b.label &&
    a.pct === b.pct &&
    a.count === b.count &&
    a.elapsed === b.elapsed &&
    a.eta === b.eta &&
    a.rate === b.rate &&
    a.postfix === b.postfix
  );
}

export const jobsDir = (
  home = os.homedir(),
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string => path.join(stateDirectory(home, platform, env), 'jobs');

/** Secret values in a command line become *** (handoff 2-9). */
export function maskSecrets(cmd: string): string {
  return cmd
    .replace(
      /((?:proxy-)?authorization["']?[: =]+["']?(?:(?:bearer|basic|token) +)?)[^ '"]+/gi,
      '$1***',
    )
    .replace(
      /((?:x-)?(?:api[-_]?key|access[-_]?token|auth[-_]?token|refresh[-_]?token|client[-_]?secret|secret|token|password|passwd)["']?[:=] *["']?)[^ '"&]+/gi,
      '$1***',
    )
    .replace(
      /(--(?:api[-_]?key|access[-_]?token|token|secret|password|passwd)[ =]+)[^ ]+/gi,
      '$1***',
    )
    .replace(/(:\/\/[^/:@ ]+:)[^@/ ]+@/g, '$1***@')
    .replace(
      /\b(?:sk-ant-[A-Za-z0-9_-]{8,}|sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|hf_[A-Za-z0-9]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})\b/g,
      '***',
    );
}

/** What runs a job: the shell (or `script`), wrapped in a systemd user scope when given. */
export function jobArgv(
  cmd: string,
  o: {
    platform: NodeJS.Platform;
    tty: boolean;
    log: string;
    systemdRun: string | null;
    bash?: string;
    script?: string;
  },
): { file: string; args: string[]; windowsVerbatimArguments?: true } {
  if (o.platform === 'win32')
    // /s: cmd keeps the command between the outer quotes as it is.
    return {
      file: windowsCmd(),
      args: ['/d', '/s', '/c', `"${cmd}"`],
      windowsVerbatimArguments: true,
    };
  const bash = o.bash ?? 'bash';
  const base =
    o.tty && o.platform === 'linux'
      ? {
          file: o.script ?? 'script',
          // script's pty starts at 0x0 without a terminal, and tqdm then draws no bar at all
          // (pearl 10-22 15:33): give it a size first.
          args: [
            '-qfc',
            `stty cols ${JOB_PTY_COLS} rows ${JOB_PTY_ROWS} 2>/dev/null; exec ${bash} -lc "$AGTY_JOB_RUN"`,
            o.log,
          ],
        }
      : { file: bash, args: ['-lc', JOB_WRAPPER] };
  return o.systemdRun
    ? {
        file: o.systemdRun,
        args: ['--user', '--scope', '--collect', '--quiet', '--', base.file, ...base.args],
      }
    : base;
}

/**
 * When `pid` started, as an opaque string (a reused pid has another one); null for a zombie or no
 * such process. Linux: /proc/<pid>/stat field 22. macOS: `ps -o lstart=`. Windows: the process's
 * CreationDate from CIM, through PowerShell.
 * ponytail: on Windows a PowerShell start (about a second, synchronous); only at a job's start, its stop
 * and for jobs a restarted daemon finds still running. Native code (GetProcessTimes) if it is felt.
 */
export function procStart(pid: number, platform: NodeJS.Platform = process.platform): string | null {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  try {
    if (platform === 'darwin')
      return execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf-8', timeout: 5_000, stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
    if (platform === 'win32')
      return (
        execFileSync(
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-Command', `(Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}').CreationDate.ToFileTimeUtc()`],
          { encoding: 'utf-8', timeout: 15_000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] },
        ).trim() || null
      );
    const f = fs.readFileSync(`/proc/${pid}/stat`, 'utf-8').split(') ').pop()!.split(' ');
    return f[0] === 'Z' ? null : (f[19] ?? null);
  } catch {
    return null;
  }
}

function bootId(platform: NodeJS.Platform = process.platform): string {
  if (platform === 'linux') {
    try {
      return fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf-8').trim();
    } catch {
      /* below */
    }
  }
  // Elsewhere the boot time, to the minute.
  return `t${Math.round((Date.now() - os.uptime() * 1000) / 60_000)}`;
}

/** `pid` is still the process that started at `pstart` (when recorded); `startTime` = procStart for the platform. */
function alive(
  pid: number,
  pstart: string | null,
  platform: NodeJS.Platform,
  startTime: (pid: number) => string | null = (p) => procStart(p, platform),
): boolean {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  if (pstart !== null) return startTime(pid) === pstart;
  if (platform === 'linux') return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Direct children (pgrep -P). */
function childrenOf(pid: number): number[] {
  const out: number[] = [];
  for (const d of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(d)) continue;
    try {
      const f = fs.readFileSync(`/proc/${d}/stat`, 'utf-8').split(') ').pop()!.split(' ');
      if (Number(f[1]) === pid) out.push(Number(d));
    } catch {
      /* gone */
    }
  }
  return out;
}

/** Sends a signal: process.kill on Linux and macOS, taskkill /T /F of the pid on Windows. */
export type KillFn = (target: number, signal: NodeJS.Signals) => void;

export const defaultKill =
  (platform: NodeJS.Platform): KillFn =>
  (target, signal) => {
    if (platform !== 'win32') return void process.kill(target, signal);
    spawnSync('taskkill', ['/pid', String(target), '/T', '/F'], { windowsHide: true });
  };

/** /proc/<pid>/stat fields after the name: [state, ppid, pgrp, session, ...]; null when unreadable. */
function statFields(pid: number | 'self'): string[] | null {
  try {
    return fs.readFileSync(`/proc/${pid}/stat`, 'utf-8').split(') ').pop()!.split(' ');
  } catch {
    return null;
  }
}

/** What stop must never signal: this daemon, its group and session, and its ancestors. */
export function protectedPids(): Set<number> {
  const out = new Set<number>([process.pid, process.ppid]);
  const self = statFields('self');
  if (self) for (const f of [self[2], self[3]]) if (Number(f) > 0) out.add(Number(f));
  for (let p = process.ppid, n = 0; p > 1 && n < 64; n++) {
    out.add(p);
    const f = statFields(p);
    p = f ? Number(f[1]) : 0;
  }
  return out;
}

/**
 * The last check before any signal, whatever the records say: a pid or a
 * group (negative) above 1, never this daemon, its group or an ancestor.
 * kill(-1) or kill(0) would reach every process of the user or our own group.
 */
export function signalSafe(target: number, own: Set<number> = protectedPids()): boolean {
  const pid = Math.abs(target);
  return Number.isInteger(target) && pid > 1 && !own.has(pid);
}

export interface JobRecord {
  id: string;
  pid: number | null;
  /** When `pid` started (procStart; null when it could not be read): a reused pid is not this job. */
  pstart: string | null;
  boot: string;
  project: string | null;
  /** Masked command line. */
  cmd: string;
  /** The user's one-line description; absent on old jobs. */
  desc?: string | null;
  dir: string;
  tab: null;
  tty: boolean;
  log: string;
  started: string;
  ended: string | null;
  exit: number | null;
  source: string;
  /** `job --gpu` (T-0021): the command runs under a GPU reservation. */
  gpu?: boolean;
  /** Set only when the user explicitly stopped this job. */
  stopped?: boolean;
  /** The Codex worker of a `agty codex` task (T-0021): not listed as a job. */
  kind?: 'codex';
  /** D5: the Codex Worker whose run this is (its end is that run's, told elsewhere). */
  agent?: string;
  /** DV2: the dev room's 실행 row started it (devroomRuns.ts): worktree, script, role. */
  run?: OfficeJobRun;
  /** `job --notify` (T-109): the engine agent that started it and is told once when it ends.
   *  `sent` is written only after the messenger (or the inbox) accepted the line; `tries` counts the
   *  refusals (`at`: when the last one was), and after NOTICE_TRIES of them it is given up (logged). */
  notify?: { to: string; sent?: true; tries?: number; at?: number };
}
/** A refused notice is tried again at most this many times in all, no sooner than NOTICE_RETRY_MS apart. */
const NOTICE_TRIES = 5;
const NOTICE_RETRY_MS = 30_000;

/** The one line a `--notify` job's end tells its agent (T-109): what it was, how it ended, how long, the log. */
export function jobEndText(r: JobRecord, label: string, ranMs: number | null): string {
  // ranMs null: a GPU job that ended before the wrapper held its reservation (cancelled or stopped in the
  // queue): its command never ran, so no run time and no word about how the command ended.
  if (ranMs === null)
    return `[${LABEL} job] 작업 ${r.id} GPU 차례를 받기 전에 끝났다${r.exit === null ? '' : ` · exit ${r.exit}`}: ${label} · 로그 ${r.log}`;
  const s = Math.max(0, Math.round(ranMs / 1000));
  const took = s >= 3600 ? `${Math.floor(s / 3600)}시간 ${Math.floor((s % 3600) / 60)}분` : s >= 60 ? `${Math.floor(s / 60)}분 ${s % 60}초` : `${s}초`;
  const how = r.stopped
    ? '멈췄다(stop)'
    : r.exit === null
      ? '사라졌다(종료 코드를 모른다)'
      : r.exit === 0
        ? '끝났다(성공) · exit 0'
        : `실패했다 · exit ${r.exit}`;
  return `[${LABEL} job] 작업 ${r.id} ${how}: ${label} · 걸린 시간 ${took} · 로그 ${r.log}`;
}

/** A GPU job's reservation: done once ended, leased once the wrapper wrote `<id>.gpu`, else queued. */
export function gpuOf(
  dir: string,
  r: JobRecord,
): { gpu: 'queued' | 'leased' | 'done' | null; gpuId: string | null } {
  if (!r.gpu) return { gpu: null, gpuId: null };
  let gpuId: string | null = null;
  try {
    gpuId = fs.readFileSync(path.join(dir, `${r.id}.gpu`), 'utf-8').trim() || null;
  } catch {
    /* not leased yet */
  }
  return { gpu: r.ended ? 'done' : gpuId ? 'leased' : 'queued', gpuId };
}

/**
 * When the job really began (U-03): a job's record is written the moment it is asked for, but a
 * GPU job's command only runs once the wrapper holds the reservation (`<id>.gpu`, written then).
 * Null while it waits, or if it ended without ever leasing.
 */
export function startedOf(dir: string, r: JobRecord): string | null {
  if (!r.gpu) return r.started;
  try {
    const file = path.join(dir, `${r.id}.gpu`);
    return fs.readFileSync(file, 'utf-8').trim() ? isoLocal(fs.statSync(file).mtimeMs) : null;
  } catch {
    return null;
  }
}

/** A record as `agty jobs` prints it (HIF §3, plus id and tty). */
export const jobJson = (r: JobRecord, dir = '') => ({
  id: r.id,
  pid: r.pid,
  project: r.project,
  cmd: r.cmd,
  dir: r.dir,
  tab: r.tab,
  tty: r.tty,
  log: r.log,
  started: r.started,
  ended: r.ended,
  exit: r.exit,
  gpu: gpuOf(dir, r).gpu,
  gpu_id: gpuOf(dir, r).gpuId,
});

export type JobError =
  'usage' | 'bad_folder' | 'spawn_failed' | 'no_such_job' | 'not_engine_job' | 'no_build';
type Fail = { ok: false; code: JobError; error: string } & Coded;
const fail = (code: JobError, error: string | Refused): Fail =>
  typeof error === 'string' ? { ok: false, code, error } : { ok: false, code, ...error };

export interface JobsOptions {
  home: string;
  events: EngineEvents;
  /** The clean environment every job starts from (the engine's cleanEnv). */
  env: () => NodeJS.ProcessEnv;
  /** systemd-run, or null for a plain new session. */
  systemdRun: string | null;
  /** Records or ends changed (the office republishes). */
  changed?: () => void;
  platform?: NodeJS.Platform;
  log?: (line: string) => void;
  now?: () => number;
  spawnFn?: (file: string, args: string[], o: SpawnOptions) => ChildProcess;
  /** How stop signals (tests record it); every call passes signalSafe first. */
  kill?: KillFn;
  /** dist/agty-worker.js (the GPU wrapper and the Codex worker, T-0021); null = not built. */
  worker?: string | null;
  /** The node that runs it (this daemon's). */
  node?: string;
  /** procStart for this platform (tests give a fake). */
  startTime?: (pid: number) => string | null;
  /** T-109: tells the agent that started a `--notify` job that it ended. Resolves null once the line is
   *  accepted (queued, or in the agent's inbox), else why not. Never called before `start()`. */
  notice?: (to: string, text: string) => Promise<string | null>;
}

/** What a GPU job or a Codex task runs instead: the worker, by absolute paths. */
export function workerCommand(
  platform: NodeJS.Platform,
  node: string,
  worker: string,
  args: string[],
): string {
  const q = (s: string) => (platform === 'win32' ? `"${s}"` : `'${s.replaceAll("'", "'\\''")}'`);
  return `${platform === 'win32' ? '' : 'exec '}${[node, worker, ...args].map(q).join(' ')}`;
}

/** T-228: each history row built on its own: a record that cannot be one (hand-edited, an older shape) is
 *  left out, not the whole answer (it would blank the 7일 / 30일 views for the 30 days it is kept). One
 *  line says how many were left out, never what they hold. */
export function historyRows<R, T>(records: readonly R[], row: (r: R) => T, leftOut: (count: number) => void): T[] {
  let bad = 0;
  const rows = records.flatMap((r) => {
    try {
      return [row(r)];
    } catch {
      bad++;
      return [];
    }
  });
  if (bad) leftOut(bad);
  return rows;
}

export class Jobs {
  readonly dir: string;
  private readonly platform: NodeJS.Platform;
  private readonly boot: string;
  private watcher: fs.FSWatcher | null = null;
  private poll: ReturnType<typeof setInterval> | null = null;
  private soon: ReturnType<typeof setTimeout> | null = null;
  private readonly stops = new Map<string, Pick<OfficeJob, 'stopPct' | 'stopLine'>>();
  /** Latest state of every tqdm bar this daemon has seen, in first-seen order. */
  private readonly bars = new Map<string, Map<string, JobProgress>>();
  /** Log state used to avoid reparsing an unchanged 64 KB tail. */
  private readonly barLogStates = new Map<string, LogState>();
  /** The last complete office build, and only its running records for the cheap live look. */
  private officeRows: OfficeJob[] | null = null;
  private readonly liveRecords = new Map<string, JobRecord>();
  private readonly now: () => number;
  private readonly startTime: (pid: number) => string | null;
  /** Pids this daemon spawned whose exit it has not seen: alive without asking the OS. */
  private readonly running = new Set<number>();
  /** `start()` ran: the engine knows its agents, so a notice can be delivered (not before). */
  private ready = false;
  /** reconcile() is in its loop (an events read inside it may call reconcile again). */
  private settling = false;
  /** Jobs whose notice is on its way, and when a refused one may be tried again. */
  private readonly telling = new Set<string>();
  private readonly retryAt = new Map<string, number>();
  /** Jobs whose notice was accepted: told for this run of the daemon even if the record cannot be written. */
  private readonly delivered = new Set<string>();
  /** A notice may be owed (the last settle saw one); a pass without one does not read the records again. */
  private owed = false;

  constructor(private readonly opts: JobsOptions) {
    this.platform = opts.platform ?? process.platform;
    this.dir = jobsDir(opts.home, this.platform);
    this.boot = bootId(this.platform);
    this.now = opts.now ?? Date.now;
    this.startTime = opts.startTime ?? ((pid) => procStart(pid, this.platform));
  }

  /** Settle what ended while the daemon was away; follow exit files as they appear. */
  start(): void {
    this.ready = true;
    this.reconcile();
    try {
      fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      this.watcher = fs.watch(this.dir, (_e, name) => {
        if (name?.endsWith('.exit')) this.reconcileSoon();
      });
      this.watcher.on('error', () => undefined);
    } catch {
      /* the 30 s check alone */
    }
    // A job killed outright leaves no exit file: look while any runs.
    this.poll = setInterval(() => {
      if (this.records().some((r) => !r.ended || this.owes(r))) this.reconcile();
    }, 30_000);
    this.poll.unref?.();
  }

  dispose(): void {
    this.watcher?.close();
    if (this.poll) clearInterval(this.poll);
    if (this.soon) clearTimeout(this.soon);
  }

  /** The clean environment jobs start from. */
  env(): NodeJS.ProcessEnv {
    return this.opts.env();
  }

  /** Start a job. Never throws. */
  run(req: {
    cmd: string;
    desc?: string | null;
    cwd: string;
    project: string | null;
    tty: boolean;
    path?: string;
    source: string;
    /** `job --gpu`: the command waits for a GPU reservation (T-0021). */
    gpu?: { vramGib: number | null; exclusive: boolean; label: string | null };
    /** A Codex task's worker: `prepare` writes the task record before it starts. */
    codex?: { bin: string; prepare: (jobId: string, log: string) => void; id?: string; agent?: string };
    /** DV2: a 실행 row run (devroomRuns.ts). */
    run?: OfficeJobRun;
    /** T-109: the agent to tell, once, when it ends. */
    notify?: string;
  }): { ok: true; id: string; pid: number; log: string } | Fail {
    const cmd = req.cmd.trim();
    if (!cmd) return fail('usage', '명령이 없습니다');
    const worker = this.opts.worker ?? null;
    if ((req.gpu || req.codex) && !worker)
      return fail('no_build', 'dist/agty-worker.js 가 없습니다(npm run build)');
    try {
      if (!path.isAbsolute(req.cwd) || !fs.statSync(req.cwd).isDirectory())
        return fail('bad_folder', `폴더가 없습니다: ${req.cwd}`);
    } catch {
      return fail('bad_folder', `폴더가 없습니다: ${req.cwd}`);
    }
    let id: string;
    try {
      id = this.reserve(req.project ?? 'job');
    } catch (err) {
      return fail('spawn_failed', `작업 기록을 만들지 못했습니다(${String(err)})`);
    }
    const log = path.join(this.dir, `${id}.log`);
    const exitFile = path.join(this.dir, `${id}.exit`);
    const node = this.opts.node ?? process.execPath;
    const workerArgs = req.gpu || req.codex ? [worker!, ...(req.codex ? ['codex', req.codex.id ?? id] : ['gpu-run'])] : null;
    const run = workerArgs ? workerCommand(this.platform, node, workerArgs[0], workerArgs.slice(1)) : cmd;
    const env: NodeJS.ProcessEnv = {
      ...this.jobEnv(req.path, run, exitFile),
      AGTY_JOB_ID: id,
      ...(req.gpu && {
        AGTY_GPU_CMD: cmd,
        AGTY_GPU_VRAM: req.gpu.vramGib === null ? '' : String(req.gpu.vramGib),
        AGTY_GPU_EXCL: req.gpu.exclusive ? '1' : '',
        AGTY_GPU_LABEL: req.gpu.label ?? '',
        AGTY_GPU_PROJECT: req.project ?? '',
        AGTY_GPU_FILE: path.join(this.dir, `${id}.gpu`),
        AGTY_JOB_LOG: log,
      }),
      ...(req.codex && { AGTY_CODEX: req.codex.bin }),
    };
    try {
      req.codex?.prepare(id, log);
    } catch (err) {
      this.forget(id);
      return fail('spawn_failed', `작업 기록을 쓰지 못했습니다(${String(err)})`);
    }
    // Windows: the worker is node itself, started without cmd.exe (no line for cmd to re-parse, nothing to escape).
    const argv = workerArgs && this.platform === 'win32' ? { file: node, args: workerArgs } : jobArgv(run, {
      platform: this.platform,
      tty: req.tty,
      log,
      systemdRun: this.opts.systemdRun,
      bash: this.platform === 'win32' ? undefined : (findOnPath('bash', env.PATH) ?? undefined),
      script: req.tty ? (findOnPath('script', env.PATH) ?? undefined) : undefined,
    });
    let out: number | undefined;
    let child: ChildProcess;
    try {
      out = fs.openSync(log, 'a', 0o600);
      const tty = req.tty && this.platform === 'linux';
      child = (this.opts.spawnFn ?? spawn)(argv.file, argv.args, {
        cwd: req.cwd,
        env,
        detached: true,
        stdio: tty ? 'ignore' : ['ignore', out, out],
        windowsHide: true,
        ...(argv.windowsVerbatimArguments && { windowsVerbatimArguments: true }),
      });
    } catch (err) {
      this.forget(id);
      return fail(
        'spawn_failed',
        `작업을 띄우지 못했습니다(${err instanceof Error ? err.message : String(err)})`,
      );
    } finally {
      if (out !== undefined) fs.closeSync(out);
    }
    child.on('error', (err) => this.log(`job ${id}: ${err.message}`));
    if (!child.pid) {
      this.forget(id);
      return fail('spawn_failed', '작업을 띄우지 못했습니다');
    }
    const pid = child.pid;
    this.running.add(pid);
    child.on('exit', (code) => {
      this.running.delete(pid);
      // cmd has no wrapper: the daemon writes the end line and the exit file.
      if (this.platform === 'win32') this.finishWindows(id, log, exitFile, code);
      this.reconcileSoon();
    });
    child.unref();
    const record: JobRecord = {
      id,
      pid,
      pstart: this.startTime(pid),
      boot: this.boot,
      project: req.project,
      cmd: maskJobLog(maskSecrets(cmd.replaceAll('\n', ' '))),
      desc: req.desc ?? null,
      dir: req.cwd,
      tab: null,
      tty: req.tty,
      log,
      started: isoLocal(this.now()),
      ended: null,
      exit: null,
      source: req.source,
      ...(req.gpu && { gpu: true }),
      ...(req.codex && { kind: 'codex' as const }),
      ...(req.codex?.agent && { agent: req.codex.agent }),
      ...(req.run && { run: req.run }),
      ...(req.notify && { notify: { to: req.notify } }),
    };
    try {
      this.save(record);
    } catch (err) {
      this.kill(pid);
      this.running.delete(pid);
      this.forget(id);
      this.log(`job ${id}: could not save record (${String(err)})`);
      return fail('spawn_failed', `작업 기록을 쓰지 못했습니다(${String(err)})`);
    }
    try {
      this.opts.events.append('job_start', req.source, {
        id,
        pid,
        project: req.project,
        label: this.nameOf(record),
        cmd: record.cmd.slice(0, CMD_EVENT_MAX),
        tab: null,
        log,
      });
    } catch (err) {
      this.log(`job ${id}: could not append start event (${String(err)})`);
    }
    this.log(`job ${id} started: pid ${pid}${req.project ? ` (${req.project})` : ''}`);
    try {
      this.opts.changed?.();
    } catch (err) {
      this.log(`job ${id}: could not publish start (${String(err)})`);
    }
    return { ok: true, id, pid, log };
  }

  /** `agty jobs`: running ones and those ended in the last 24 h (all with `all`).
   *  Codex workers are tasks, not jobs (`withCodex` for the Codex side). */
  list(all = false, withCodex = false): JobRecord[] {
    this.reconcile();
    const now = this.now();
    return this.records().filter(
      (r) =>
        (withCodex || r.kind !== 'codex') &&
        (all || !r.ended || now - (Date.parse(r.ended) || now) < DAY),
    );
  }

  /** `agty jobs`' rows. */
  json(all = false) {
    return this.list(all).map((r) => jobJson(r, this.dir));
  }

  /** The office's job list: the same rows with a progress bar from each running log. */
  officeJobs(): OfficeJob[] {
    const liveRecords = new Map<string, JobRecord>();
    const rows = this.list().map((r) => {
      const gpu = gpuOf(this.dir, r);
      const readsBars = !r.ended && gpu.gpu !== 'queued';
      if (readsBars) liveRecords.set(r.id, r);
      if (r.ended) this.forgetBars(r.id);
      const bars = readsBars ? this.barsOf(r) : [];
      return {
        ...this.rowOf(r, gpu),
        // Nothing runs while it waits for the GPU: no log, no bar (F-15).
        progress: r.ended || gpu.gpu === 'queued' ? null : this.progressOf(r),
        ...(bars.length && { bars }),
        ...(r.ended && r.exit !== 0 && r.stopped !== true && this.stopOf(r, r.ended)),
      };
    });
    this.officeRows = rows;
    this.liveRecords.clear();
    for (const [id, r] of liveRecords) this.liveRecords.set(id, r);
    return rows;
  }

  /** T-228: every kept record (30 days past its end) that `keep(start, end)` takes, as the office's row
   *  without what is read from its log (no progress, no bars, no stop line). `start` is when it was asked
   *  for (ms; NaN unreadable), `end` null while it runs. */
  historyJobs(keep: (start: number, end: number | null) => boolean): OfficeJob[] {
    const kept = this.list(true).filter((r) => keep(Date.parse(r.started), r.ended ? Date.parse(r.ended) : null));
    return historyRows(kept, (r) => this.rowOf(r), (n) => this.log(`run history: ${n} job record(s) left out (unreadable shape)`));
  }

  /** A record's office row: its stored facts, nothing read from its log. */
  private rowOf(r: JobRecord, gpu = gpuOf(this.dir, r)): OfficeJob {
    return {
      id: r.id,
      pid: r.pid ?? 0,
      project: r.project,
      cmd: r.cmd,
      tab: null,
      label: this.nameOf(r),
      created: r.started,
      started: startedOf(this.dir, r),
      ended: r.ended,
      exit: r.exit,
      stopped: r.stopped === true,
      progress: null,
      ...(r.gpu && gpu),
      ...(r.run && { run: r.run }),
    };
  }

  /** Update only moved running logs from the last full office build, without scanning the jobs folder. */
  liveJobs(): OfficeJob[] | null {
    if (!this.officeRows || !this.liveRecords.size) return null;
    const moved = new Map<string, LogState>();
    for (const r of this.liveRecords.values()) {
      try {
        const stat = fs.statSync(r.log);
        const state = { size: stat.size, mtimeMs: stat.mtimeMs };
        const previous = this.barLogStates.get(r.id);
        if (previous?.size !== state.size || previous.mtimeMs !== state.mtimeMs) moved.set(r.id, state);
      } catch {
        // An unreadable log has not moved for the live look; the next full build reconciles it.
      }
    }
    if (!moved.size) return null;
    const rows = this.officeRows.map((row) => {
      const r = row.id ? this.liveRecords.get(row.id) : undefined;
      const state = r && moved.get(r.id);
      if (!r || !state) return row;
      const next = { ...row, progress: this.progressOf(r) };
      const bars = this.barsOf(r, state);
      if (bars.length) next.bars = bars;
      else delete next.bars;
      return next;
    });
    this.officeRows = rows;
    return rows;
  }

  /** `agty stop <id|pid>`, the job panel's 멈추기: the job's process groups, SIGTERM. */
  stop(target: string, source: string): { ok: true; pid: number; id: string } | Fail {
    this.reconcile();
    // B3.3: an ended record of the same pid stays until the log prune; the running job wins.
    const all = this.records();
    const byPid = (x: JobRecord) => /^\d+$/.test(target) && x.pid === Number(target);
    const r =
      all.find((x) => x.id === target) ??
      all.find((x) => !x.ended && byPid(x)) ??
      all.find(byPid);
    if (!r || r.ended || r.pid === null || !alive(r.pid, r.pstart, this.platform, this.startTime)) {
      const pid = /^\d+$/.test(target) ? Number(target) : null;
      if (!r && pid !== null && alive(pid, this.startTime(pid), this.platform, this.startTime))
        return fail('not_engine_job', refused('job_not_ours', { pid }));
      return fail('no_such_job', refused('job_gone', { what: pid !== null ? `pid ${pid}` : target }));
    }
    if (!this.kill(r.pid))
      return fail('not_engine_job', refused('job_unstoppable', { pid: r.pid }));
    try {
      this.opts.events.append('stop', source, { pid: r.pid, id: r.id });
    } catch (err) {
      this.log(`job ${r.id}: could not append stop event (${String(err)})`);
    }
    // Each on its own: a stopped Codex worker whose record does not say so is started again after a restart.
    try {
      this.save({ ...r, stopped: true });
    } catch (err) {
      this.log(`job ${r.id}: stop could not be recorded (${String(err)})`);
    }
    this.log(`job ${r.id} stopped (pid ${r.pid}, ${source})`);
    this.reconcileSoon(1_000);
    return { ok: true, pid: r.pid, id: r.id };
  }

  /** The last 64 KB of a job's log, each line as the terminal last showed it (tqdm's \r). */
  readLog(id: string): {
    text: string;
    truncated: boolean;
    digest: ReturnType<typeof digestJobLog>;
    path: string;
  } | null {
    if (!ID_RE.test(id)) return null;
    const r = this.records().find((x) => x.id === id);
    if (!r) return null;
    let size = 0;
    try {
      size = fs.statSync(r.log).size;
    } catch {
      return { text: '', truncated: false, digest: digestJobLog(r.cmd, ''), path: r.log };
    }
    const raw = readLogTail(r.log, LOG_READ_MAX);
    const text = raw
      .split('\n')
      .map((l) => l.slice(l.lastIndexOf('\r') + 1))
      .join('\n');
    return {
      text: maskJobLog(text),
      truncated: size > LOG_READ_MAX,
      digest: digestJobLog(r.cmd, raw),
      path: r.log,
    };
  }

  /** Settle ended jobs: the exit file's code, or exit null for a vanished one; then tell the
   *  agents of `--notify` jobs whose notice is due. */
  reconcile(): void {
    // Re-entered: settling appends job_end, and an append reads what others wrote meanwhile (a GPU
    // wrapper's lease), which refreshes the job list, which reconciles. The outer pass works from its
    // own list of records, so a second pass would settle the rest twice and the outer one would then
    // settle its stale copies again, over the real exit codes. It looks again soon instead.
    if (this.settling) return void this.reconcileSoon();
    this.settling = true;
    try {
      try {
        this.settle();
      } catch (err) {
        this.log(`job settlement: ${String(err)}`);
      }
    } finally {
      this.settling = false;
    }
    if (this.owed)
      try {
        this.tell();
      } catch (err) {
        this.log(`job notices: ${String(err)}`);
      }
  }

  private settle(): void {
    let changed = false;
    this.owed = false;
    const now = this.now();
    for (const r of this.records()) {
      try {
        if (r.ended) {
          if (this.owes(r)) this.owed = true;
          continue; // old ended records and their logs go in logPrune.ts (U-42)
        }
        const exitFile = path.join(this.dir, `${r.id}.exit`);
        let exit: number | null | undefined;
        let ended: number | undefined;
        try {
          const raw = fs.readFileSync(exitFile, 'utf-8').trim();
          // The wrapper's `>` makes the file before it writes the code: empty = not written yet,
          // judged like no file (11-04 deploy check: read in between, the job ended with exit null).
          if (!raw) throw new Error('exit file not written yet');
          exit = /^-?\d+$/.test(raw) ? Number(raw) : null;
          ended = fs.statSync(exitFile).mtimeMs;
        } catch {
          if (
            r.pid !== null &&
            r.boot === this.boot &&
            // Ours and not exited, or (after a restart) the pid still started when the record says.
            (this.running.has(r.pid) || (r.pstart !== null && alive(r.pid, r.pstart, this.platform, this.startTime)))
          )
            continue;
          exit = null;
          try {
            ended = fs.statSync(r.log).mtimeMs;
          } catch {
            ended = now;
          }
        }
        this.save({ ...r, ended: isoLocal(ended), exit });
        changed = true;
        if (r.notify) this.owed = true;
        if (exit === 0 && r.kind !== 'codex') {
          try {
            // The run itself, not the GPU wait before it (startedOf: the lease time, else the ask).
            const ran = Date.parse(startedOf(this.dir, r) ?? r.started);
            rememberDuration(this.opts.home, this.nameOf(r), ended - ran);
            rememberDuration(this.opts.home, cmdKey(r.cmd), ended - ran);
          } catch (err) {
            this.log(`job history: ${String(err)}`);
          }
        }
        try {
          fs.rmSync(exitFile, { force: true });
        } catch (err) {
          this.log(`job ${r.id}: could not remove exit file (${String(err)})`);
        }
        this.opts.events.append('job_end', 'job', {
          id: r.id,
          pid: r.pid,
          project: r.project,
          exit,
          stopped: r.stopped === true,
          label: this.nameOf(r),
          ...(r.kind && { kind: r.kind }),
          ...(r.agent && { agent: r.agent }),
        });
        this.log(`job ${r.id} ended: exit ${exit ?? '?'}`);
      } catch (err) {
        this.log(`job ${r.id}: ${String(err)}`);
      }
    }
    if (changed) this.opts.changed?.();
  }

  // ── Notices (T-109) ─────────────────────────────────────────

  /** An ended `--notify` job whose agent has not been told and may still be tried. */
  private owes(r: JobRecord): boolean {
    return !!r.ended && !!r.notify && !r.notify.sent && (r.notify.tries ?? 0) < NOTICE_TRIES && !this.delivered.has(r.id);
  }

  /**
   * Tell the agent of each ended `--notify` job once. The record is marked `sent` only after the
   * line was accepted, so a daemon that was away, a send that failed or one refused before the engine
   * knew its agents is tried again: by the next reconcile (the 30 s poll, a start), no sooner than
   * NOTICE_RETRY_MS after a refusal and at most NOTICE_TRIES times in all (the count is in the record,
   * so a restart does not begin again). Every refusal is logged with the job id and the reason.
   * ponytail: a daemon that dies after the line was accepted and before `sent` is written tells it a
   * second time at the next start (the gap is the time between two statements); exactly-once would
   * need the messenger to take a key and keep it.
   */
  private tell(): void {
    if (!this.ready || !this.opts.notice) return;
    const now = this.now();
    for (const r of this.records()) {
      // The 30 s between tries holds across a restart: the last refusal's time is in the record.
      const due = Math.max(this.retryAt.get(r.id) ?? 0, r.notify?.at ? r.notify.at + NOTICE_RETRY_MS : 0);
      if (!this.owes(r) || this.telling.has(r.id) || due > now) continue;
      const ranAt = startedOf(this.dir, r);
      // A GPU job without its lease never ran its command (cancelled or stopped in the queue).
      const ran = r.gpu && ranAt === null ? null : Date.parse(r.ended!) - Date.parse(ranAt ?? r.started);
      this.telling.add(r.id);
      let answer: Promise<string | null>;
      try {
        answer = this.opts.notice!(r.notify!.to, jobEndText(r, this.nameOf(r), ran));
      } catch (err) {
        answer = Promise.reject(err);
      }
      void answer
        .catch((err: unknown) => (err instanceof Error ? err.message : String(err)))
        .then((why) => {
          this.telling.delete(r.id);
          if (why === null) this.delivered.add(r.id); // before the save: a save that fails must not tell it again
          try {
            this.noticed(r.id, why);
          } catch (err) {
            this.log(`job ${r.id}: the notice to ${r.notify!.to} ${why === null ? 'was delivered but' : 'was refused and'} could not be recorded (${String(err)})`);
          }
        });
    }
  }

  private noticed(id: string, why: string | null): void {
    const r = this.records().find((x) => x.id === id);
    if (!r?.notify || r.notify.sent) return;
    if (why === null) {
      this.save({ ...r, notify: { to: r.notify.to, sent: true } });
      this.log(`job ${id}: notice to ${r.notify.to} delivered`);
      return;
    }
    const tries = (r.notify.tries ?? 0) + 1;
    this.retryAt.set(id, this.now() + NOTICE_RETRY_MS);
    // The line first: a write that fails below must not hide the refusal.
    this.log(
      `job ${id}: notice to ${r.notify.to} not delivered (${why}); try ${tries} of ${NOTICE_TRIES}${tries >= NOTICE_TRIES ? ', giving up' : ''}`,
    );
    this.save({ ...r, notify: { to: r.notify.to, tries, at: this.now() } });
  }

  // ── Internals ───────────────────────────────────────────────

  private progressOf(r: JobRecord): OfficeJob['progress'] {
    const raw = readLogTail(r.log);
    return (
      parseTqdm(raw) ??
      estimateProgress(
        this.opts.home,
        this.nameOf(r),
        r.cmd,
        raw,
        this.now() - Date.parse(startedOf(this.dir, r) ?? r.started),
      )
    );
  }

  /** Merge changed log-tail bars into their job's in-memory, first-seen map. */
  private barsOf(r: JobRecord, state?: LogState): JobProgress[] {
    if (!state) {
      try {
        const stat = fs.statSync(r.log);
        state = { size: stat.size, mtimeMs: stat.mtimeMs };
      } catch {
        this.forgetBars(r.id);
        return [];
      }
    }
    const previous = this.barLogStates.get(r.id);
    const known = this.bars.get(r.id);
    if (previous?.size === state.size && previous.mtimeMs === state.mtimeMs)
      return known ? [...known.values()] : [];

    this.barLogStates.set(r.id, state);
    const raw = readLogTail(r.log, LOG_READ_MAX);
    if (!raw) {
      this.bars.delete(r.id);
      return [];
    }
    const current = known ?? new Map<string, JobProgress>();
    for (const bar of parseTqdmBars(raw)) {
      const key = tqdmBarKey(bar.label);
      const stored = current.get(key);
      if (!stored || !sameTqdmBar(stored, bar)) current.set(key, { ...bar, at: isoLocal(this.now()) });
    }
    if (current.size) this.bars.set(r.id, current);
    return [...current.values()];
  }

  private forgetBars(id: string): void {
    this.bars.delete(id);
    this.barLogStates.delete(id);
  }

  /** Where a failed job stopped: its bar then (a tqdm line in the log, its steps or the last
   *  successful runs; null with no basis) and the log line that says why (the first error line of
   *  the last few, else the last line; masked). Ended logs do not change: read once per job. */
  private stopOf(r: JobRecord, ended: string): Pick<OfficeJob, 'stopPct' | 'stopLine'> {
    const known = this.stops.get(r.id);
    if (known) return known;
    const raw = readLogTail(r.log);
    const tqdm = raw.split(/[\r\n]/).reverse().map(parseTqdm).find(Boolean);
    const ran = Date.parse(ended) - Date.parse(startedOf(this.dir, r) ?? r.started);
    const p = tqdm ?? estimateProgress(this.opts.home, this.nameOf(r), r.cmd, raw, ran);
    const lines = digestJobLog(r.cmd, raw).lines;
    const line = (lines.find((l) => l.error) ?? lines.at(-1))?.text;
    const stop = {
      stopPct: p.indeterminate || !Number.isFinite(p.pct) ? null : p.pct,
      stopLine: line ? line.slice(0, STOP_LINE_MAX) : null,
    };
    // ponytail: grows by one entry per failed job this daemon saw (a few bytes each); never pruned.
    this.stops.set(r.id, stop);
    return stop;
  }

  /** What the job is: the user's description, else a name derived from the command. */
  private nameOf(r: JobRecord): string {
    return r.desc || deriveJobName(r.cmd, readNameRules(this.opts.home));
  }

  private reconcileSoon(ms = 200): void {
    if (this.soon) return;
    this.soon = setTimeout(() => {
      this.soon = null;
      this.reconcile();
    }, ms);
  }

  /** `MMDD-HHMMSS-<project>`, `-2`, `-3`... claimed by an exclusive create (handoff 2-14). */
  private reserve(project: string): string {
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const d = new Date(this.now());
    const p = (n: number) => String(n).padStart(2, '0');
    const base = `${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${project}`;
    for (let n = 1; ; n++) {
      const id = n === 1 ? base : `${base}-${n}`;
      try {
        fs.closeSync(fs.openSync(path.join(this.dir, `${id}.json`), 'wx', 0o600));
        return id;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST' || n > 99) throw err;
      }
    }
  }

  private jobEnv(callerPath: string | undefined, cmd: string, exitFile: string): NodeJS.ProcessEnv {
    const env = this.opts.env();
    const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
    // The caller's PATH (what its shell would use), behind the agty bin dir the clean env put first.
    if (callerPath) {
      const first = env.AGTY_BIN ? path.dirname(env.AGTY_BIN) : null;
      // Then what the engine's PATH has that the caller's lacks (a job from an old session still finds curl.exe).
      env[key] = appendMissing(
        first ? `${first}${path.delimiter}${callerPath}` : callerPath,
        env[key],
      );
    }
    return {
      ...env,
      TQDM_ASCII,
      AGTY_JOB_CMD: cmd,
      AGTY_JOB_EXIT: exitFile,
      AGTY_JOB_RUN: JOB_WRAPPER,
    };
  }

  private finishWindows(id: string, log: string, exitFile: string, code: number | null): void {
    try {
      const d = new Date(this.now());
      const p = (n: number) => String(n).padStart(2, '0');
      fs.appendFileSync(
        log,
        `[작업 종료 · exit ${code ?? '?'} · ${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}]\r\n`,
      );
      fs.writeFileSync(exitFile, `${code ?? ''}\n`);
    } catch (err) {
      this.log(`job ${id}: ${String(err)}`);
    }
  }

  /** SIGTERM to the job's process groups (stop); false when the guard refuses `pid`. */
  private kill(pid: number): boolean {
    const own = protectedPids();
    if (!signalSafe(pid, own)) {
      this.log(`stop refused: pid ${pid} is not one a job may have`);
      return false;
    }
    if (this.platform === 'win32') return this.signal(pid, own) !== 'refused';
    // Every child's group first (a -t job's terminal holds its own session), then the job's.
    if (this.platform === 'linux') for (const c of childrenOf(pid)) this.signal(-c, own);
    if (this.signal(-pid, own) !== 'sent') this.signal(pid, own);
    return true;
  }

  private signal(target: number, own: Set<number>): 'sent' | 'failed' | 'refused' {
    if (!signalSafe(target, own)) {
      this.log(`stop refused: signal to ${target}`);
      return 'refused';
    }
    try {
      (this.opts.kill ?? defaultKill(this.platform))(target, 'SIGTERM');
      return 'sent';
    } catch {
      return 'failed'; // not a group leader, or gone
    }
  }

  private records(): JobRecord[] {
    let names: string[];
    try {
      names = fs.readdirSync(this.dir).filter((n) => n.endsWith('.json'));
    } catch {
      return [];
    }
    const out: JobRecord[] = [];
    for (const n of names.sort()) {
      try {
        const r = JSON.parse(fs.readFileSync(path.join(this.dir, n), 'utf-8')) as JobRecord;
        // A pid that is not a job's (0, 1, negative: kill(-pid) would reach every process) is no record.
        const pidOk = r?.pid === null || (Number.isInteger(r?.pid) && r.pid! > 1);
        if (r && typeof r.id === 'string' && typeof r.log === 'string' && pidOk) out.push(r);
      } catch {
        /* reserved, not written yet */
      }
    }
    return out;
  }

  private save(r: JobRecord): void {
    writeAtomic(path.join(this.dir, `${r.id}.json`), `${JSON.stringify(r)}\n`);
  }

  private forget(id: string, log = true): void {
    for (const suffix of ['.json', '.exit', '.gpu', ...(log ? ['.log'] : [])]) {
      try {
        fs.rmSync(path.join(this.dir, `${id}${suffix}`), { force: true });
      } catch (err) {
        this.log(`job ${id}: could not remove ${suffix} (${String(err)})`);
      }
    }
  }

  private log(line: string): void {
    (this.opts.log ?? ((l: string) => console.log(`[agty engine] ${l}`)))(line);
  }
}

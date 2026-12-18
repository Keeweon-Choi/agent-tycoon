/**
 * T-350: 설정 → 접속 → 켜짐·복구 answers "if the PC restarts or something stops, does it come back by
 * itself?" in three lines (지금 / PC를 다시 켜면 / 에이전트), each a mark, one sentence and one plain
 * line, and the technical facts behind 자세히. Pure: the view, the engine's projects and the clock in,
 * words out (startup-notes.md, Part 1 A). A line says ✔ only for what the facts show; what cannot be
 * known gets the neutral mark, never a guess.
 */
import type { Coded } from '../../../core/src/agent-tycoon/serverText.js';
import type { EngineProject } from '../../../core/src/messages.js';
import { t } from '../i18n/index.js';
import { serverLine, serverText } from './serverText.js';

export const POLICIES = ['on-demand', 'always', 'manual'] as const;
export type Policy = (typeof POLICIES)[number];
export const POLICY_KEY = { 'on-demand': 'onDemand', always: 'always', manual: 'manual' } as const;

/** GET /api/agty/start-policy (server/src/agent-tycoon/startPolicy.ts). */
export interface StartPolicyView {
  platform: string;
  blocked: (Coded & { error: string }) | null;
  policy: Policy | null;
  service: { name: string; kind: string; enabled?: boolean | null; user?: boolean } | null;
  logonTask: { name: string | null; present: boolean | null } | null;
  linger: { user: string; on: boolean; ours: boolean } | null;
  wsl: { distro: string; systemd: boolean } | null;
  daemon: { pid: number; startedAt: string; version: string | null };
  canChange: boolean;
}

export type Mark = 'ok' | 'warn' | 'info';
export interface StartLine {
  mark: Mark;
  say: string;
  sub: string;
  /** The line's one button: register the logon task again, or turn linger on. */
  action?: 'retry' | 'linger';
}
export interface StoppedAgent {
  name: string;
  why: string;
  /** `gave`: 켜기 (the card's start, which also forgives the count); `cannot` gets the words only. */
  start: boolean;
}

const policyName = (p: Policy) => t(`startPolicy.${POLICY_KEY[p]}`);
export const sourceRun = (v: StartPolicyView) =>
  v.blocked?.errorCode === 'start_policy_not_managed';
/** On WSL the office comes back with WSL (and Windows logon); on Linux with the PC. */
const windowsLogon = (v: StartPolicyView) => v.platform === 'wsl' || v.platform === 'win32';
const noLinger = (v: StartPolicyView) =>
  t(v.platform === 'wsl' ? 'startPolicy.boot.noLingerWsl' : 'startPolicy.boot.noLinger');

const pad = (n: number) => String(n).padStart(2, '0');
const clock = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const day = (d: Date) => `${d.getMonth() + 1}.${d.getDate()}`;

export function nowLine(v: StartPolicyView, now: Date): StartLine {
  const started = new Date(v.daemon.startedAt);
  const version = v.daemon.version ?? t('startPolicy.versionUnknown');
  const today = started.toDateString() === now.toDateString();
  return {
    mark: 'ok',
    say: t('startPolicy.now.on'),
    sub: today
      ? t('startPolicy.now.today', { version, time: clock(started) })
      : t('startPolicy.now.since', { version, date: day(started), time: clock(started) }),
  };
}

export function bootLine(v: StartPolicyView): StartLine {
  const unknown: StartLine = { mark: 'info', say: t('startPolicy.boot.unknown'), sub: '' };
  if (v.policy && !v.blocked) {
    if (v.policy === 'on-demand')
      return {
        mark: 'ok',
        say: t('startPolicy.boot.onDemand'),
        sub: t('startPolicy.boot.onDemandSub'),
      };
    if (v.policy === 'manual') return { mark: 'ok', say: t('startPolicy.boot.manual'), sub: '' };
    if (v.platform === 'wsl' && v.logonTask?.present === false)
      return {
        mark: 'warn',
        say: t('startPolicy.boot.off'),
        sub: t('startPolicy.boot.taskGone'),
        ...(v.canChange && { action: 'retry' as const }),
      };
    if (v.linger && !v.linger.on)
      return {
        mark: 'warn',
        say: noLinger(v),
        sub: '',
        ...(v.canChange && { action: 'linger' as const }),
      };
    if (v.platform === 'wsl' && v.logonTask?.present === null) return unknown;
    return {
      mark: 'ok',
      say: t(windowsLogon(v) ? 'startPolicy.boot.logon' : 'startPolicy.boot.pcOn'),
      sub: '',
    };
  }
  // No install record (run from the repository): only what systemd says about this daemon's own unit.
  const unit = sourceRun(v) ? v.service : null;
  if (!unit || unit.enabled === null || unit.enabled === undefined) return unknown;
  if (!unit.enabled)
    return { mark: 'warn', say: t('startPolicy.boot.off'), sub: t('startPolicy.boot.unitOff') };
  if (unit.user && !v.linger?.on) return { mark: 'warn', say: noLinger(v), sub: '' };
  return v.platform === 'wsl'
    ? { mark: 'ok', say: t('startPolicy.boot.wsl'), sub: t('startPolicy.boot.wslSub') }
    : { mark: 'ok', say: t('startPolicy.boot.pcOn'), sub: '' };
}

/** A stopped agent: one the owner wants on that the watch gave up on or that cannot start here. Resting is not stopped. */
export const isStopped = (p: EngineProject) => !!p.down && p.wantRunning && !p.live;

function whyStopped(p: EngineProject): string {
  const d = p.down!;
  if (d.kind === 'gave')
    return d.reason === 'start_error' || !d.count
      ? t('startPolicy.stop.startError')
      : t('startPolicy.stop.gave', { count: d.count });
  if (d.cli) return t('startPolicy.stop.cliMissing', { cli: d.cli });
  return p.downNote ? serverLine(p.downNote) : '';
}

export function agentsLine(projects: EngineProject[]): StartLine & { stopped: StoppedAgent[] } {
  const on = projects.filter((p) => p.live).length;
  const rest = projects.filter((p) => p.idleRetired && !p.live).length;
  const stopped = projects
    .filter(isStopped)
    .map((p) => ({ name: p.name, why: whyStopped(p), start: p.down!.kind === 'gave' }));
  const always = projects.filter((p) => p.alwaysOn).map((p) => p.name);
  const alwaysOn = always.length
    ? t('startPolicy.agents.alwaysOn', { names: always.join(', ') })
    : '';
  const join = (...parts: string[]) => parts.filter(Boolean).join(' ');
  if (stopped.length)
    return {
      mark: 'warn',
      say: t('startPolicy.agents.stopped', { count: stopped.length }),
      sub: join(t('startPolicy.agents.okRest', { on, rest }), alwaysOn),
      stopped,
    };
  return {
    mark: 'ok',
    say: t('startPolicy.agents.none'),
    sub:
      on || rest
        ? join(
            on ? t('startPolicy.agents.onBack', { on }) : '',
            rest ? t('startPolicy.agents.restWake', { rest }) : '',
            alwaysOn,
          )
        : t('startPolicy.agents.empty'),
    stopped,
  };
}

/** 자세히: the technical facts, label and value, in the order of the mockup. `warn`: the value is the problem. */
export function startFacts(
  v: StartPolicyView,
  projects: EngineProject[],
): Array<{ key: string; label: string; value: string; warn?: boolean }> {
  const rows: Array<{ key: string; label: string; value: string; warn?: boolean }> = [];
  const add = (key: string, value: string, warn?: boolean) =>
    rows.push({
      key,
      label: t(`startPolicy.fact.${key}` as 'startPolicy.fact.run'),
      value,
      ...(warn && { warn }),
    });
  const yesNo = (on: boolean) => t(on ? 'settings.on' : 'settings.off');
  add(
    'run',
    sourceRun(v)
      ? t('startPolicy.run.source')
      : v.blocked
        ? serverText(v.blocked)
        : [
            t('startPolicy.run.installed', { policy: v.policy ? policyName(v.policy) : '?' }),
            ...(v.canChange ? [] : [t('startPolicy.cannotChange')]),
          ].join(' · '),
  );
  const started = new Date(v.daemon.startedAt);
  add(
    'version',
    t('startPolicy.version', {
      version: v.daemon.version ?? t('startPolicy.versionUnknown'),
      pid: v.daemon.pid,
      started: `${day(started)} ${clock(started)}`,
    }),
  );
  if (v.service) {
    const s = v.service;
    const kind =
      s.kind === 'systemd'
        ? t(s.user === false ? 'startPolicy.service.system' : 'startPolicy.service.user', {
            name: s.name,
          })
        : t('startPolicy.service.other', { kind: s.kind, name: s.name });
    const enabled =
      s.enabled === undefined
        ? ''
        : s.enabled === null
          ? t('startPolicy.service.unknown')
          : yesNo(s.enabled);
    add('service', [kind, enabled].filter(Boolean).join(' · '), s.enabled === false);
  }
  if (v.linger)
    add(
      'linger',
      !v.linger.on
        ? t('startPolicy.linger.off', { user: v.linger.user })
        : t(v.linger.ours ? 'startPolicy.linger.ours' : 'startPolicy.linger.on'),
      !v.linger.on,
    );
  if (v.platform === 'wsl') {
    const task = v.logonTask;
    add(
      'task',
      !task
        ? t('startPolicy.task.none')
        : task.present === null
          ? t('startPolicy.task.unknown', { name: task.name ?? '' })
          : task.present
            ? t('startPolicy.task.present', { name: task.name ?? '' })
            : [t('startPolicy.task.absent'), task.name].filter(Boolean).join(' · '),
      task?.present === false && v.policy === 'always',
    );
  }
  if (v.wsl)
    add(
      'wsl',
      t('startPolicy.wsl', { distro: v.wsl.distro || '?', systemd: yesNo(v.wsl.systemd) }),
    );
  const always = projects.filter((p) => p.alwaysOn).map((p) => p.name);
  add('alwaysOn', always.length ? always.join(', ') : t('startPolicy.alwaysOnNone'));
  add('revive', t('startPolicy.revive'));
  const why = projects
    .filter((p) => isStopped(p) && p.downNote)
    .map((p) => `${p.name}: ${serverLine(p.downNote!)}`);
  if (why.length) add('why', why.join(' · '));
  return rows;
}

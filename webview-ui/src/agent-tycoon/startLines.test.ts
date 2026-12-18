/**
 * T-350: the three lines of start and recovery. The owner's case (run from the repository, an enabled systemd user
 * service, linger) comes back by itself; what cannot be known is neither ✔ nor ⚠; resting agents are
 * counted, never listed as stopped.
 */
import { describe, expect, it } from 'vitest';

import type { EngineProject } from '../../../core/src/messages.js';
import { t } from '../i18n/index.js';
import { agentsLine, bootLine, nowLine, startFacts, type StartPolicyView } from './startLines.js';

const STARTED = new Date(2026, 11, 18, 9, 52);
const source = (o: Partial<StartPolicyView> = {}): StartPolicyView => ({
  platform: 'wsl',
  blocked: { error: 'x', errorCode: 'start_policy_not_managed' },
  policy: null,
  service: { name: 'agent-tycoon.service', kind: 'systemd', enabled: true, user: true },
  logonTask: null,
  linger: { user: 'owner', on: true, ours: false },
  wsl: { distro: 'Ubuntu', systemd: true },
  daemon: { pid: 4127, startedAt: STARTED.toISOString(), version: '0.1.0-rc.35' },
  canChange: false,
  ...o,
});
const installed = (o: Partial<StartPolicyView> = {}): StartPolicyView =>
  source({
    blocked: null,
    policy: 'always',
    service: { name: 'agent-tycoon', kind: 'systemd' },
    logonTask: { name: 'agent-tycoon-wsl-Ubuntu', present: true },
    linger: { user: 'owner', on: true, ours: true },
    canChange: true,
    ...o,
  });
const agent = (name: string, o: Partial<EngineProject> = {}): EngineProject => ({
  name,
  folder: `/w/${name}`,
  room: name,
  wantRunning: true,
  live: false,
  ...o,
});

describe('the now line', () => {
  it('the version and the start time today; another day names the day; no version says so', () => {
    expect(nowLine(source(), new Date(2026, 11, 18, 17, 39)).sub).toBe(
      t('startPolicy.now.today', { version: '0.1.0-rc.35', time: '09:52' }),
    );
    expect(nowLine(source(), new Date(2026, 11, 19, 8, 0)).sub).toBe(
      t('startPolicy.now.since', { version: '0.1.0-rc.35', date: '12.18', time: '09:52' }),
    );
    const none = source({ daemon: { pid: 1, startedAt: STARTED.toISOString(), version: null } });
    expect(nowLine(none, STARTED).sub).toContain(t('startPolicy.versionUnknown'));
  });
});

describe('the after-a-restart line', () => {
  it("the owner's case: an enabled user service with linger on WSL comes back with WSL", () => {
    expect(bootLine(source())).toEqual({
      mark: 'ok',
      say: t('startPolicy.boot.wsl'),
      sub: t('startPolicy.boot.wslSub'),
    });
    expect(bootLine(source({ platform: 'linux' })).say).toBe(t('startPolicy.boot.pcOn'));
  });

  it('cannot be known: no unit, or systemd gave no plain answer: the neutral mark, never a check', () => {
    for (const v of [
      source({ service: null, linger: null }),
      source({ service: { name: 'a', kind: 'systemd', enabled: null, user: true } }),
    ])
      expect(bootLine(v)).toEqual({ mark: 'info', say: t('startPolicy.boot.unknown'), sub: '' });
  });

  it('a disabled unit or no linger under a user unit does not come back: a warning without a button', () => {
    expect(
      bootLine(source({ service: { name: 'a', kind: 'systemd', enabled: false, user: true } })),
    ).toMatchObject({
      mark: 'warn',
      say: t('startPolicy.boot.off'),
    });
    const noLinger = bootLine(source({ linger: { user: 'owner', on: false, ours: false } }));
    expect(noLinger).toMatchObject({ mark: 'warn', say: t('startPolicy.boot.noLingerWsl') });
    expect(noLinger.action).toBeUndefined();
  });

  it('an install: each policy, the logon task gone (register again), linger off (turn on linger), read-only has no button', () => {
    expect(bootLine(installed())).toMatchObject({ mark: 'ok', say: t('startPolicy.boot.logon') });
    expect(bootLine(installed({ platform: 'linux', logonTask: null })).say).toBe(
      t('startPolicy.boot.pcOn'),
    );
    expect(bootLine(installed({ policy: 'on-demand' }))).toMatchObject({
      mark: 'ok',
      sub: t('startPolicy.boot.onDemandSub'),
    });
    expect(bootLine(installed({ policy: 'manual' })).say).toBe(t('startPolicy.boot.manual'));
    const gone = installed({ logonTask: { name: 'agent-tycoon-wsl-Ubuntu', present: false } });
    expect(bootLine(gone)).toEqual({
      mark: 'warn',
      say: t('startPolicy.boot.off'),
      sub: t('startPolicy.boot.taskGone'),
      action: 'retry',
    });
    expect(bootLine({ ...gone, canChange: false }).action).toBeUndefined();
    expect(
      bootLine(installed({ linger: { user: 'owner', on: false, ours: false } })),
    ).toMatchObject({ mark: 'warn', action: 'linger' });
    expect(bootLine(installed({ logonTask: { name: 'x', present: null } })).mark).toBe('info');
  });
});

describe('the agents line', () => {
  it('3 on and 18 resting: nobody stopped; resting is never listed', () => {
    const projects = [
      ...['a', 'b', 'c'].map((n) => agent(n, { live: true })),
      ...Array.from({ length: 18 }, (_, i) =>
        agent(`r${i}`, { idleRetired: true, downNote: 'resting' }),
      ),
      agent('off', { wantRunning: false }),
    ];
    const line = agentsLine(projects);
    expect(line).toMatchObject({ mark: 'ok', say: t('startPolicy.agents.none'), stopped: [] });
    expect(line.sub).toBe(
      `${t('startPolicy.agents.onBack', { on: 3 })} ${t('startPolicy.agents.restWake', { rest: 18 })}`,
    );
  });

  it('gave gets Start with its count (a start error without one); cannot gets the words only', () => {
    const line = agentsLine([
      agent('on', { live: true }),
      agent('rest', { idleRetired: true }),
      agent('beta', { down: { kind: 'gave', reason: 'crash_loop', count: 3 }, downNote: 'x' }),
      agent('daily', { down: { kind: 'gave', reason: 'day_cap', count: 6 } }),
      agent('err', { down: { kind: 'gave', reason: 'start_error' } }),
      agent('gamma', { down: { kind: 'cannot', reason: 'codex_missing', cli: 'codex' } }),
      agent('odd', { down: { kind: 'cannot', reason: 'other' }, downNote: 'something new' }),
      agent('off', {
        wantRunning: false,
        down: { kind: 'cannot', reason: 'claude_missing', cli: 'claude' },
      }),
      agent('delta', { live: true, alwaysOn: true }),
    ]);
    expect(line.mark).toBe('warn');
    expect(line.say).toBe(t('startPolicy.agents.stopped', { count: 5 }));
    expect(line.sub).toBe(
      `${t('startPolicy.agents.okRest', { on: 2, rest: 1 })} ${t('startPolicy.agents.alwaysOn', { names: 'delta' })}`,
    );
    expect(line.stopped).toEqual([
      { name: 'beta', why: t('startPolicy.stop.gave', { count: 3 }), start: true },
      { name: 'daily', why: t('startPolicy.stop.gave', { count: 6 }), start: true },
      { name: 'err', why: t('startPolicy.stop.startError'), start: true },
      { name: 'gamma', why: t('startPolicy.stop.cliMissing', { cli: 'codex' }), start: false },
      { name: 'odd', why: 'something new', start: false },
    ]);
  });

  it('no agents at all says so', () => {
    expect(agentsLine([]).sub).toBe(t('startPolicy.agents.empty'));
  });
});

describe('the details', () => {
  it("the owner's case names the run, the unit, linger, the logon task and WSL", () => {
    const rows = Object.fromEntries(startFacts(source(), []).map((f) => [f.key, f.value]));
    expect(rows.run).toBe(t('startPolicy.run.source'));
    expect(rows.version).toBe(
      t('startPolicy.version', { version: '0.1.0-rc.35', pid: 4127, started: '12.18 09:52' }),
    );
    expect(rows.service).toBe(
      `${t('startPolicy.service.user', { name: 'agent-tycoon.service' })} · ${t('settings.on')}`,
    );
    expect(rows.task).toBe(t('startPolicy.task.none'));
    expect(rows.wsl).toBe(t('startPolicy.wsl', { distro: 'Ubuntu', systemd: t('settings.on') }));
    expect(rows.why).toBeUndefined();
  });
});

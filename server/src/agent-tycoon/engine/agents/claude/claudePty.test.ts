// TERM-P1 (ADR-0018): Claude in our PTY host. Its argv and environment, what it lists from the
// host's terminals.json and Claude's session files, held(), and deliver()'s paste-then-Enter
// sequence, against a fake host client (no process, no PTY).
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { transcriptPath } from '../../../providers/claudeProvider.js';
import { PtyHostClient } from '../../../ptyhost/client.js';
import type { ProgramStatus } from '../../../ptyhost/programStatus.js';
import { ptyhostPaths } from '../../../ptyhost/protocol.js';
import { EngineEvents, eventsPath } from '../../events.js';
import type { MessengerEngine } from '../../messenger.js';
import { Messenger } from '../../messenger.js';
import type { ProjectRecord } from '../../registry.js';
import { ClaudeAgent } from './claude.js';
import { ClaudePtyAgent, folderTrusted, hasSubagentHooks, ptyArgs, ptyEnv } from './claudePty.js';

const homes: string[] = [];
afterEach(() => {
  for (const h of homes.splice(0)) fs.rmSync(h, { recursive: true, force: true });
});

const lead: ProjectRecord = {
  projectId: 'p_aaaaaaaaaa',
  leadAssignmentId: 'a_lead',
  name: 'alpha',
  folder: '/work/alpha',
  wantRunning: true,
  model: 'claude-opus-5-5',
};

/** A fake host: writes are recorded with their time; status is set by the test. */
function fakeHost() {
  const writes: Array<{ t: string; data: string; at: number }> = [];
  const spawns: Array<{ args: string[]; meta: Record<string, string> }> = [];
  const status = new Map<string, ProgramStatus>();
  let onWrite: (data: string) => void = () => undefined;
  const client = {
    status,
    connected: true,
    connect: () => Promise.resolve(),
    onChange: () => () => undefined,
    viewers: () => 0,
    call: () => Promise.resolve({ ok: true }),
    write: (t: string, data: string) => {
      writes.push({ t, data, at: Date.now() });
      onWrite(data);
      return Promise.resolve({ ok: true });
    },
    spawn: (spec: { args: string[]; meta: Record<string, string> }) => {
      spawns.push(spec);
      return Promise.resolve({ ok: true, id: 'abcd1234', pid: 1 });
    },
    screen: () => Promise.resolve(null), // no screen: the box check finds nothing to refuse
    typing: <T>(_t: string, fn: () => Promise<T>) => fn(),
  };
  return { client: client as unknown as PtyHostClient, writes, spawns, status, react: (f: (d: string) => void) => (onWrite = f) };
}

/** A temp HOME where our host runs terminal `abcd1234` = this process, with its session file. */
function rig(
  fileStatus: string,
  platform: NodeJS.Platform = 'linux',
  client?: PtyHostClient,
  timing: { submitMs?: number; slashMs?: number; shownMs?: number } = {},
) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agty-claudepty-'));
  homes.push(home);
  const pid = process.pid;
  // /proc start time; none off Linux, where liveness is the pid alone (claudeProvider.processAlive).
  const stat = process.platform === 'linux' ? fs.readFileSync(`/proc/${pid}/stat`, 'utf-8') : null;
  const procStart = stat?.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
  const sessions = path.join(home, '.claude/sessions');
  fs.mkdirSync(sessions, { recursive: true });
  const writeSession = (status: string, statusUpdatedAt?: number) =>
    fs.writeFileSync(
      path.join(sessions, `${pid}.json`),
      JSON.stringify({
        pid,
        procStart,
        sessionId: 's-1',
        cwd: '/work/alpha',
        kind: 'interactive',
        name: 'alpha',
        status,
        ...(statusUpdatedAt !== undefined && { statusUpdatedAt }),
      }),
    );
  writeSession(fileStatus);
  fs.mkdirSync(ptyhostPaths(home).dir, { recursive: true });
  fs.writeFileSync(
    ptyhostPaths(home).terminals,
    JSON.stringify([{ id: 'abcd1234', pid, cwd: '/work/alpha', startedAt: 1, meta: { assignment: 'a_lead' } }]),
  );
  const host = fakeHost();
  const options: ConstructorParameters<typeof ClaudePtyAgent>[0] = {
    claudePath: '/usr/bin/claude',
    home,
    env: {},
    systemdRun: null,
    agtyBin: null,
    hostScript: '/x/agty-ptyhost.js',
    log: () => undefined,
    client: client ?? host.client,
    timing: { enterMs: 50, submitMs: 300, retryMs: 80, pollMs: 10, pickerMs: 20, slashMs: 150, ...timing },
    platform,
  };
  const agent = new ClaudePtyAgent(options);
  const transcript = transcriptPath('/work/alpha', 's-1', home);
  fs.mkdirSync(path.dirname(transcript), { recursive: true });
  fs.writeFileSync(transcript, '');
  /** Claude writing a submitted prompt (a person's: origin human). */
  const submit = (text: string) =>
    fs.appendFileSync(
      transcript,
      `${JSON.stringify({ type: 'user', uuid: `u-${Math.random()}`, origin: { kind: 'human' }, message: { role: 'user', content: text } })}\n`,
    );
  /** The provider of a daemon started again on this home: it remembers nothing. */
  const restarted = () => new ClaudePtyAgent(options);
  return { home, agent, host, writeSession, submit, restarted };
}

describe('claude-pty argv and environment', () => {
  it('always names the permission mode; no --bg, no worktree isolation; resume keeps its flags', () => {
    expect(ptyArgs(lead, 's-1', null, null)).toEqual([
      '-n', 'alpha', '--resume', 's-1', '--model', 'claude-opus-5-5', '--permission-mode', 'default',
    ]);
    const args = ptyArgs({ ...lead, permissionMode: 'bypassPermissions' }, undefined, '/c/bin/agty', '/m.json');
    expect(args).toContain('bypassPermissions');
    expect(args).not.toContain('--bg');
    const settings = JSON.parse(args[args.indexOf('--settings') + 1]) as Record<string, unknown>;
    // TERM-P3: the PermissionRequest hook rides in --settings (this session only), the CLI beside AGTY_BIN.
    expect(settings).toEqual({
      hooks: {
        PermissionRequest: [
          {
            matcher: '*',
            hooks: [
              {
                type: 'command',
                command: `"${process.execPath}" "/c/bin/agty" permission-hook`,
                timeout: expect.any(Number),
              },
            ],
          },
        ],
      },
      statusLine: expect.objectContaining({ type: 'command' }),
      promptSuggestionEnabled: false,
    });
  });

  it('TERM-P3: closeAll kills every terminal of the assignment, one with no session file too, and waits for it to leave', async () => {
    const { home, agent, host } = rig('idle');
    fs.rmSync(path.join(home, '.claude/sessions', `${process.pid}.json`)); // not up yet
    const kills: unknown[] = [];
    (host.client as unknown as { call: (op: string, a: unknown) => Promise<unknown> }).call = (op, a) => {
      if (op === 'kill') {
        kills.push(a);
        setTimeout(() => fs.writeFileSync(ptyhostPaths(home).terminals, '[]'), 50); // it exits
      }
      return Promise.resolve({ ok: true });
    };
    expect(await agent.closeAll({ ...lead, leadAssignmentId: 'a_other' })).toBe(true);
    expect(kills).toEqual([]);
    expect(await agent.closeAll(lead)).toBe(true);
    expect(kills).toEqual([{ t: 'abcd1234' }]);
  });

  it('S3-1: a start closes only a terminal with no session file; a torn or unknown one refuses, logged once', async () => {
    const { home, agent, host } = rig('idle');
    const logs: string[] = [];
    const a = new ClaudePtyAgent({ ...(agent as unknown as { o: ConstructorParameters<typeof ClaudePtyAgent>[0] }).o, log: (l) => logs.push(l) });
    const kills: unknown[] = [];
    (host.client as unknown as { call: (op: string, a: unknown) => Promise<unknown> }).call = (op, x) => {
      if (op === 'kill') kills.push(x);
      return Promise.resolve({ ok: true });
    };
    const file = path.join(home, '.claude/sessions', `${process.pid}.json`);
    // Caught mid-rewrite right after a daemon start (nothing remembered), then a shape this build does not know.
    for (const content of ['{"pid":', JSON.stringify({ pid: process.pid, sessionId: 's-1' })]) {
      fs.writeFileSync(file, content);
      expect(a.live()).toEqual([]);
      expect(await a.start(lead, { token: () => null })).toMatchObject({ ok: false, liveUnsure: true });
    }
    expect(kills).toEqual([]);
    expect(host.spawns).toEqual([]);
    expect(logs.filter((l) => l.includes('cannot be read'))).toHaveLength(1);
    // No file at all: never up, closed before the new start.
    fs.rmSync(file);
    expect(await a.start(lead, { token: () => null })).toMatchObject({ ok: true });
    expect(kills).toEqual([{ t: 'abcd1234' }]);
    expect(host.spawns).toHaveLength(1);
  });

  it('L1: startUnsure(p) is what start() refuses: a torn file of a live process, not a terminal without a file, not another assignment’s', async () => {
    const { home, agent, host } = rig('idle');
    const beta = { ...lead, name: 'beta', leadAssignmentId: 'a_beta' };
    fs.writeFileSync(
      ptyhostPaths(home).terminals,
      JSON.stringify([
        { id: 'abcd1234', pid: process.pid, cwd: '/work/alpha', startedAt: 1, meta: { assignment: 'a_lead' } },
        { id: 'beef0000', pid: process.ppid, cwd: '/work/beta', startedAt: 1, meta: { assignment: 'a_beta' } },
      ]),
    );
    const kills: unknown[] = [];
    (host.client as unknown as { call: (op: string, a: unknown) => Promise<unknown> }).call = (op, x) => {
      if (op === 'kill') kills.push(x);
      return Promise.resolve({ ok: true });
    };
    const sessions = path.join(home, '.claude/sessions');
    const file = path.join(sessions, `${process.pid}.json`);
    fs.writeFileSync(path.join(sessions, `${process.ppid}.json`), '{"pid":'); // another assignment's, torn, alive
    // Its own file torn while its process lives: refused.
    fs.writeFileSync(file, '{"pid":');
    expect(agent.liveUnsure(lead)).toBe(true);
    expect(agent.startUnsure(lead)).toBe(true);
    expect(await agent.start(lead, { token: () => null })).toMatchObject({ ok: false, liveUnsure: true });
    expect(kills).toEqual([]);
    // No file at all: liveUnsure says so, its start does not refuse (the other assignment's terminal is not its business).
    fs.rmSync(file);
    expect(agent.liveUnsure(lead)).toBe(true);
    expect(agent.startUnsure(lead)).toBe(false);
    expect(agent.startUnsure(beta)).toBe(true);
    expect(await agent.start(lead, { token: () => null })).toMatchObject({ ok: true });
    expect(kills).toEqual([{ t: 'abcd1234' }]);
  });

  it('S3-1 (F1): a torn file of a Claude that is gone does not hold the terminal: it is closed and started again', async () => {
    const { home, agent, host } = rig('idle');
    // A launcher terminal (this process, no file of its own) joined to a Claude pid that has no process.
    let dead = 4_000_000;
    while (fs.existsSync(`/proc/${dead}`)) dead--;
    const sessions = path.join(home, '.claude/sessions');
    fs.rmSync(path.join(sessions, `${process.pid}.json`));
    fs.writeFileSync(path.join(sessions, `${dead}.json`), '{"pid":');
    fs.writeFileSync(path.join(ptyhostPaths(home).dir, 'claude-pids.json'), JSON.stringify({ abcd1234: dead }));
    const kills: unknown[] = [];
    (host.client as unknown as { call: (op: string, a: unknown) => Promise<unknown> }).call = (op, x) => {
      if (op === 'kill') kills.push(x);
      return Promise.resolve({ ok: true });
    };
    expect(await agent.start(lead, { token: () => null })).toMatchObject({ ok: true });
    expect(kills).toEqual([{ t: 'abcd1234' }]);
    expect(host.spawns).toHaveLength(1);
  });

  it('L4: a file that cannot be read (a directory) of a Claude that is gone does not hold the terminal either', async () => {
    const { home, agent, host } = rig('idle');
    let dead = 4_000_000;
    while (fs.existsSync(`/proc/${dead}`)) dead--;
    const sessions = path.join(home, '.claude/sessions');
    fs.rmSync(path.join(sessions, `${process.pid}.json`));
    fs.mkdirSync(path.join(sessions, `${dead}.json`));
    fs.writeFileSync(path.join(ptyhostPaths(home).dir, 'claude-pids.json'), JSON.stringify({ abcd1234: dead }));
    const kills: unknown[] = [];
    (host.client as unknown as { call: (op: string, a: unknown) => Promise<unknown> }).call = (op, x) => {
      if (op === 'kill') kills.push(x);
      return Promise.resolve({ ok: true });
    };
    expect(agent.startUnsure(lead)).toBe(false);
    expect(await agent.start(lead, { token: () => null })).toMatchObject({ ok: true });
    expect(kills).toEqual([{ t: 'abcd1234' }]);
    expect(host.spawns).toHaveLength(1);
  });

  it('L4: a file that cannot be read (a directory) of the terminal’s own live process still refuses the start', async () => {
    const { home, agent, host } = rig('idle');
    const file = path.join(home, '.claude/sessions', `${process.pid}.json`);
    fs.rmSync(file);
    fs.mkdirSync(file);
    expect(await agent.start(lead, { token: () => null })).toMatchObject({ ok: false, liveUnsure: true });
    expect(agent.startUnsure(lead)).toBe(true);
    expect(host.spawns).toEqual([]);
  });

  it.runIf(process.platform === 'linux' && process.getuid?.() !== 0)(
    'S3-1: a terminal whose Claude is alive is never closed by a start when its file is torn, empty, unreadable or of an unknown shape',
    async () => {
      const { home, agent, host } = rig('idle');
      const kills: unknown[] = [];
      (host.client as unknown as { call: (op: string, a: unknown) => Promise<unknown> }).call = (op, x) => {
        if (op === 'kill') kills.push(x);
        return Promise.resolve({ ok: true });
      };
      const file = path.join(home, '.claude/sessions', `${process.pid}.json`);
      const shapes: Array<[string, () => void]> = [
        ['empty', () => fs.writeFileSync(file, '')],
        ['torn', () => fs.writeFileSync(file, '{"pid":')],
        ['unknown shape', () => fs.writeFileSync(file, JSON.stringify({ pid: process.pid, sessionId: 's-1' }))],
        ['unreadable', () => (fs.writeFileSync(file, '{}'), fs.chmodSync(file, 0o000))],
      ];
      for (const [, write] of shapes) {
        const fresh = new ClaudePtyAgent({ ...(agent as unknown as { o: ConstructorParameters<typeof ClaudePtyAgent>[0] }).o });
        write();
        expect(await fresh.start(lead, { token: () => null })).toMatchObject({ ok: false, liveUnsure: true });
        fs.chmodSync(file, 0o600);
      }
      expect(kills).toEqual([]);
      expect(host.spawns).toEqual([]);
    },
  );

  it('TERM-P3: closeAll is false while a terminal of the assignment stays', async () => {
    const { agent } = rig('idle');
    const stuck = new ClaudePtyAgent({ ...(agent as unknown as { o: ConstructorParameters<typeof ClaudePtyAgent>[0] }).o, timing: { pollMs: 10, closeMs: 100 } });
    expect(await stuck.closeAll(lead)).toBe(false);
  });

  it('TERM-P3: a start hands the hook over in argv only; no settings file is written', async () => {
    const { home, agent, host } = rig('idle');
    const agtyAgent = new ClaudePtyAgent({
      ...(agent as unknown as { o: ConstructorParameters<typeof ClaudePtyAgent>[0] }).o,
      agtyBin: path.join(home, 'bin', 'agty'),
      client: host.client,
    });
    fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ projects: { '/work': { hasTrustDialogAccepted: true } } }));
    const files = () => fs.readdirSync(path.join(home, '.claude'), { recursive: true }).map(String).sort();
    const before = files();
    expect(await agtyAgent.start({ ...lead, name: 'beta', leadAssignmentId: 'a_beta' }, { token: () => 't' })).toMatchObject({ ok: true });
    const args = host.spawns[0].args;
    expect(JSON.parse(args[args.indexOf('--settings') + 1])).toHaveProperty('hooks.PermissionRequest');
    expect(files()).toEqual(before);
    expect(fs.existsSync(path.join(home, '.claude', 'settings.json'))).toBe(false);
  });

  it('T-241: the sub-agent hooks ride in --settings only for a Claude Code that has them all (2.1.163 on)', async () => {
    expect([undefined, '', '2.0.43', '2.1.69', '2.1.101', '2.1.162', '2.1.163', '2.1.339', '3.0.0'].map(hasSubagentHooks)).toEqual([
      false, false, false, false, false, false, true, true, true,
    ]);
    const hooksOf = async (version: string | undefined) => {
      const { home, agent, host } = rig('idle');
      const a = new ClaudePtyAgent({
        ...(agent as unknown as { o: ConstructorParameters<typeof ClaudePtyAgent>[0] }).o,
        agtyBin: path.join(home, 'bin', 'agty'),
        client: host.client,
        ...(version !== undefined && { claudeVersion: () => `${version} (Claude Code)` }),
      });
      fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ projects: { '/work': { hasTrustDialogAccepted: true } } }));
      expect(await a.start({ ...lead, name: 'beta', leadAssignmentId: 'a_beta' }, { token: () => 't' })).toMatchObject({ ok: true });
      const args = host.spawns[0].args;
      return (JSON.parse(args[args.indexOf('--settings') + 1]) as { hooks: Record<string, unknown> }).hooks;
    };
    const hooks = await hooksOf('2.1.339');
    expect(Object.keys(hooks).sort()).toEqual(['PermissionRequest', 'PostToolUse', 'SubagentStart', 'SubagentStop', 'UserPromptSubmit']);
    const command = expect.stringMatching(/^".+" ".+[/\\]bin[/\\]agty" subagent-hook$/);
    expect(hooks.PostToolUse).toEqual([{ matcher: '*', hooks: [{ type: 'command', command, timeout: expect.any(Number) }] }]);
    expect(hooks.SubagentStart).toEqual([{ hooks: [{ type: 'command', command, timeout: expect.any(Number) }] }]);
    expect(Object.keys(await hooksOf('2.1.162'))).toEqual(['PermissionRequest']);
    expect(Object.keys(await hooksOf(undefined))).toEqual(['PermissionRequest']); // /usr/bin/claude is not there: unreadable
  });

  it.runIf(process.platform !== 'win32')('T-241: the version is asked of the claude file once per install', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agty-ver-'));
    const claude = path.join(dir, 'claude');
    const count = path.join(dir, 'count');
    fs.writeFileSync(claude, `#!/bin/sh\necho x >> "${count}"\necho '2.1.200 (Claude Code)'\n`, { mode: 0o755 });
    const o = { claudePath: claude, home: dir, env: { PATH: process.env.PATH }, systemdRun: null, agtyBin: null, hostScript: null, log: () => undefined };
    const a = new ClaudePtyAgent(o);
    expect([a.claudeVersion(), a.claudeVersion()]).toEqual(['2.1.200', '2.1.200']);
    expect(fs.readFileSync(count, 'utf8')).toBe('x\n');
    fs.writeFileSync(claude, `#!/bin/sh\necho '2.1.100 (Claude Code)'\n`, { mode: 0o755 });
    fs.utimesSync(claude, new Date(), new Date(Date.now() + 5_000)); // an update
    expect(a.claudeVersion()).toBe('2.1.100');
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('strips CLAUDE* and AI_AGENT, keeps the rest, adds ours', () => {
    expect(
      ptyEnv(
        { HOME: '/h', PATH: '/p', CLAUDECODE: '1', CLAUDE_CODE_CHILD_SESSION: '1', CLAUDE_PID: '9', AI_AGENT: 'x', LANG: 'C' },
        { AGTY_AGENT_TOKEN: 't' },
      ),
    ).toEqual({ HOME: '/h', PATH: '/p', LANG: 'C', AGTY_AGENT_TOKEN: 't' });
  });

  it('folder trust is inherited from a trusted folder above; unreadable is unknown', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agty-trust-'));
    homes.push(home);
    expect(folderTrusted(home, '/work/alpha')).toBeNull();
    fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ projects: { '/work': { hasTrustDialogAccepted: true } } }));
    expect(folderTrusted(home, '/work/alpha/sub')).toBe(true);
    expect(folderTrusted(home, '/other')).toBe(false);
  });
});

describe('claude-pty live sessions', () => {
  it('a session file caught half rewritten is what it was; a removed one is no session (T-226)', () => {
    const { agent, home, writeSession } = rig('idle');
    const file = path.join(home, '.claude/sessions', `${process.pid}.json`);
    expect(agent.live()).toMatchObject([{ id: 'abcd1234', status: 'idle' }]);
    for (const torn of ['', '{"pid":']) {
      fs.writeFileSync(file, torn);
      expect(agent.live()).toMatchObject([{ id: 'abcd1234', status: 'idle' }]);
    }
    writeSession('busy');
    expect(agent.live()).toMatchObject([{ id: 'abcd1234', status: 'busy' }]);
    fs.rmSync(file);
    expect(agent.live()).toEqual([]);
    // Never read whole (a daemon just started): nothing to say it is.
    fs.writeFileSync(file, '');
    expect(agent.live()).toEqual([]);
  });

  it('S3-5: liveUnsure(p) answers for the terminals of p’s assignment only', () => {
    const { home, agent } = rig('idle');
    // A second terminal (another live pid: our parent) whose Claude never wrote its session file.
    fs.writeFileSync(
      ptyhostPaths(home).terminals,
      JSON.stringify([
        { id: 'abcd1234', pid: process.pid, cwd: '/work/alpha', startedAt: 1, meta: { assignment: 'a_lead' } },
        { id: 'beef0000', pid: process.ppid, cwd: '/work/beta', startedAt: 1, meta: { assignment: 'a_beta' } },
      ]),
    );
    expect(agent.liveUnsure()).toBe(true);
    expect(agent.liveUnsure(lead)).toBe(false);
    expect(agent.liveUnsure({ ...lead, name: 'beta', leadAssignmentId: 'a_beta' })).toBe(true);
  });

  it("joins the host's terminal to Claude's session file: held by the engine, its assignment", () => {
    const { agent, host } = rig('idle');
    expect(agent.live()).toEqual([
      expect.objectContaining({ id: 'abcd1234', pid: process.pid, kind: 'background', sessionId: 's-1', status: 'idle', assignmentId: 'a_lead' }),
    ]);
    expect(agent.pids()).toEqual(new Set([process.pid]));
    host.status.set('abcd1234', { state: 'blocked', kind: 'permission' });
    expect(agent.live()[0].status).toBe('waiting');
  });

  it('returns the session file statusUpdatedAt as the terminal session statusAt', () => {
    const { agent, writeSession } = rig('idle');
    writeSession('idle', 123_456);
    expect(agent.live()).toEqual([expect.objectContaining({ statusAt: 123_456 })]);
  });

  it("the --bg provider leaves out the host's pids (one conversation, one holder)", () => {
    const { agent, home } = rig('idle');
    const o = { claudePath: '/usr/bin/claude', home, env: {}, systemdRun: null, agtyBin: null, sessionPath: null, startMs: 1, stopMs: 1, log: () => undefined };
    expect(new ClaudeAgent(o).live().map((s) => s.pid)).toEqual([process.pid]);
    expect(new ClaudeAgent({ ...o, exclude: () => agent.pids() }).live()).toEqual([]);
  });

  it('held: a permission the session file or OSC names', async () => {
    const { agent, host } = rig('waiting');
    expect(await agent.held(agent.live()[0])).toBe(true);
    const idle = rig('idle');
    expect(await idle.agent.held(idle.agent.live()[0])).toBe(false);
    idle.host.status.set('abcd1234', { state: 'blocked', kind: 'question' });
    expect(await idle.agent.held({ ...idle.agent.live()[0], status: 'idle' })).toBe(true);
    void host;
  });
});

describe('claude-pty deliver', () => {
  it('idle: a bracketed paste, Enter on its own after the paste delay, confirmed by the turn starting', async () => {
    const { agent, host, writeSession, submit } = rig('idle');
    host.react((d) => {
      if (d !== '\r') return;
      host.status.set('abcd1234', { state: 'working' });
      submit('[사장 · 메신저 · 11-01 14:50] ⟨m:abcdefgh⟩\nhi\nthere');
    });
    expect(await agent.deliver(lead, 'hi\nthere\x07', { messageId: 'abcdefgh' })).toBe('typed');
    // TYPIST-STALE: the newline as LF (Ctrl+J), never CR (Enter where the paste markers do not arrive).
    expect(host.writes.map((w) => w.data)).toEqual(['\x1b[200~hi\nthere\x1b[201~', '\r']);
    expect(host.writes[1].at - host.writes[0].at).toBeGreaterThanOrEqual(45);
    writeSession('busy');
    host.status.set('abcd1234', { state: 'working' });
    // A busy session (the messenger hands over only when its main turn is over) takes an ordinary message with Enter...
    host.writes.length = 0;
    expect(await agent.deliver(lead, 'later', {})).toBe('typed');
    expect(host.writes.map((w) => w.data)).toEqual(['\x1b[200~later\x1b[201~', '\r']);
    // ...and a `now` one goes in with chat:sendNow, not Enter.
    host.writes.length = 0;
    expect(await agent.deliver(lead, 'now', { now: true })).toBe('typed');
    expect(host.writes.map((w) => w.data)).toEqual(['\x1b[200~now\x1b[201~', '\x18', '\x13']);
  });

  it('T-226: an empty text with `now` is chat:sendNow alone, only into an empty box of a working session', async () => {
    const h = claudeHost();
    const { agent, writeSession } = rig('busy', 'linux', h.client);
    expect(await agent.deliver(lead, '', { now: true })).toBe('unconfirmed');
    expect(h.writes).toEqual(['\x18', '\x13']);
    h.writes.length = 0;
    h.setBox('a draft');
    expect(await agent.deliver(lead, '', { now: true })).toBe('inputBusy');
    h.setBox('');
    expect(await agent.deliver(lead, '', {})).toBe('notReady');
    h.client.status.set('abcd1234', { state: 'blocked' });
    expect(await agent.deliver(lead, '', { now: true })).toBe('notReady');
    h.client.status.delete('abcd1234');
    writeSession('idle');
    expect(await agent.deliver(lead, '', { now: true })).toBe('notReady');
    expect(h.writes).toEqual([]);
    // No screen to read: not pressed on a guess.
    const none = rig('busy');
    expect(await none.agent.deliver(lead, '', { now: true })).toBe('inputBusy');
    expect(none.host.writes).toEqual([]);
  });

  it('T-226: the chord alone: a session that turns idle, or shows a dialog or a picker, between the first look and the keys gets no key', async () => {
    const change: Array<[string, (r: ReturnType<typeof rig>, h: ReturnType<typeof pickerHost>) => void]> = [
      ['idle', (r) => r.writeSession('idle')],
      ['dialog', (_r, h) => void h.client.status.set('abcd1234', { state: 'blocked' })],
      ['picker', (_r, h) => void h.open()],
    ];
    for (const [what, then] of change) {
      const h = pickerHost();
      const r = rig('busy', 'linux', h.client);
      const typing = h.client.typing.bind(h.client);
      h.client.typing = ((t: string, fn: () => Promise<unknown>) => (then(r, h), typing(t, fn))) as typeof h.client.typing;
      expect([what, await r.agent.deliver(lead, '', { now: true })]).toEqual([what, 'notReady']);
      expect(h.writes).toEqual([]);
    }
  });

  it('T-226 round 2: 지금 보내기 past a message Claude already holds: that one becomes the prompt first, ours comes after it: unconfirmed, never lost (a second paste)', async () => {
    const { agent, host, submit } = rig('busy');
    submit('the running turn');
    host.react((d) => {
      if (d !== '\x13') return;
      submit('[사장 · 메신저 · 12-03 01:06] ⟨m:aaaaaaaa⟩\nfirst'); // the queue's head opens the next turn
      setTimeout(() => submit('[사장 · 메신저 · 12-03 01:08] ⟨m:bbbbbbbb⟩\nurgent'), 200);
    });
    expect(
      await agent.deliver(lead, '[사장 · 메신저 · 12-03 01:08] ⟨m:bbbbbbbb⟩\nurgent', { messageId: 'bbbbbbbb', now: true }),
    ).not.toBe('lost');
    await new Promise((r) => setTimeout(r, 250)); // its own record, before the home goes
  });

  it('T-226 round 2: a due paste queued behind a prompt the owner typed at the terminal, the turn ends and his opens the next one: unconfirmed, never lost', async () => {
    const { agent, host, submit } = rig('busy');
    submit('the running turn');
    host.react((d) => {
      if (d === '\r') submit('typed at the terminal');
    });
    expect(
      await agent.deliver(lead, '[사장 · 메신저 · 12-03 01:08] ⟨m:bbbbbbbb⟩\nwords', { messageId: 'bbbbbbbb' }),
    ).toBe('unconfirmed');
  });

  it('T-226 round 2: the Enter of a due paste into a working session did not take (our paste still whole in its box): Enter again', async () => {
    const h = claudeHost();
    const { agent } = rig('busy', 'linux', h.client, { submitMs: 600 });
    const text = '[사장 · 메신저 · 12-03 01:08] ⟨m:bbbbbbbb⟩\nwords';
    let n = 0;
    h.onSubmit((t) => {
      if (++n === 1) queueMicrotask(() => h.setBox(t)); // swallowed: the paste stays in the box
    });
    await agent.deliver(lead, text, { messageId: 'bbbbbbbb' });
    expect(h.writes.filter((w) => w === '\r').length).toBeGreaterThan(1);
  });

  it('T-226: no Enter again once that working session waits on a permission, or while its box holds anything but our paste', async () => {
    const text = '[사장 · 메신저 · 12-03 01:08] ⟨m:bbbbbbbb⟩\nwords';
    for (const what of ['asks', 'other'] as const) {
      const h = claudeHost();
      const { agent } = rig('busy', 'linux', h.client, { submitMs: 600 });
      h.onSubmit((t) =>
        queueMicrotask(() => {
          h.setBox(what === 'asks' ? t : 'a draft');
          if (what === 'asks') h.client.status.set('abcd1234', { state: 'blocked' });
        }),
      );
      expect(await agent.deliver(lead, text, { messageId: 'bbbbbbbb' })).toBe(what === 'asks' ? 'unsubmitted' : 'unconfirmed');
      expect([what, h.writes.filter((w) => w === '\r').length]).toEqual([what, 1]);
    }
  });

  it('a busy session waiting on a permission (held by OSC) takes nothing', async () => {
    const { agent, host } = rig('busy');
    host.status.set('abcd1234', { state: 'blocked' });
    expect(await agent.deliver(lead, 'x', {})).toBe('notReady');
    expect(host.writes).toEqual([]);
  });

  it('a session waiting on a permission, or none at all, takes nothing', async () => {
    const { agent, host } = rig('waiting');
    expect(await agent.deliver(lead, 'x', {})).toBe('notReady');
    expect(await agent.deliver({ ...lead, leadAssignmentId: 'a_other' }, 'x', {})).toBe('notReady');
    expect(host.writes).toEqual([]);
  });

  it('OSC done counts as ready when the session file has no status yet', async () => {
    const { agent, host, writeSession } = rig('idle');
    writeSession(''); // no status
    host.status.set('abcd1234', { state: 'done' });
    expect(agent.live()[0].status).toBe('idle');
    expect(await agent.deliver(lead, 'x', {})).toBe('typed');
  });
});

const RULE = '─'.repeat(60);
/** Claude Code's input box between its rules; a multi-line paste shows as its placeholder. */
const claudeScreen = (box: string) =>
  `\x1b[2J\x1b[H${RULE}\r\n❯ ${box.includes('\n') ? `[Pasted text #1 +${box.split('\n').length - 1} lines]` : box}\r\n${RULE}\r\n  ? for shortcuts`;

/**
 * MSG-RECALL: our real host client (its viewer gate) over a fake Claude Code: a bracketed paste
 * fills the input box, Up recalls the last prompt over it (Claude's history, 11-01 14:51), Enter
 * submits what the box holds, and the box is on the screen the host's mirror serves.
 */
function claudeHost() {
  const client = new PtyHostClient({ home: '/nonexistent', launch: () => undefined, log: () => undefined });
  const writes: string[] = [];
  const history: string[] = [];
  let box = '';
  let onSubmit: (text: string) => void = () => undefined;
  let onPaste: () => void = () => undefined;
  const o = client as unknown as Record<string, unknown>;
  o.connect = () => Promise.resolve();
  o.call = (op: string, f: { data?: string }) => {
    const d = f.data;
    if (op === 'write' && d !== undefined) {
      writes.push(d);
      if (d.startsWith('\x1b[200~')) {
        box += d.slice(6, -6).replaceAll('\r', '\n');
        onPaste();
      } else if (d === '\x1b[A') box = history.at(-1) ?? box;
      else if (d === '\r') {
        history.push(box);
        onSubmit(box);
        box = '';
      } else box += d;
    }
    return Promise.resolve({ ok: true });
  };
  o.screen = () => Promise.resolve({ snapshot: claudeScreen(box), cols: 80, rows: 24 });
  return {
    client,
    writes,
    history,
    setBox: (b: string) => (box = b),
    onSubmit: (f: (text: string) => void) => (onSubmit = f),
    onPaste: (f: () => void) => (onPaste = f),
  };
}

describe('MSG-RECALL: a delivery never submits a prompt that is not its own (11-01 14:51)', () => {
  const OLD = '[사장 · 메신저 · 11-01 13:30] ⟨m:3i6ukaoc⟩\n오 fx=1에서 확인하는 거 좋당\n[첨부] /x.png';
  const NEW = '[사장 · 메신저 · 11-01 14:50] ⟨m:xpjaixhk⟩\n> agty: 유령 연출을…\n피로도 말이야';

  it("a viewer's Up between the paste and Enter waits for Enter: our prompt goes in, then the Up", async () => {
    const h = claudeHost();
    const { agent, submit } = rig('idle', 'linux', h.client);
    h.history.push(OLD);
    h.onSubmit(submit);
    // The owner on the phone presses Up while the paste settles.
    h.onPaste(() => setTimeout(() => void h.client.viewerWrite('abcd1234', '\x1b[A'), 10));
    expect(await agent.deliver(lead, NEW, { messageId: 'xpjaixhk' })).toBe('typed');
    expect(h.history.at(-1)).toContain('⟨m:xpjaixhk⟩');
    expect(h.writes.map((w) => w.slice(0, 6))).toEqual(['\x1b[200~', '\r', '\x1b[A']);
  });

  it('a recalled prompt (or a draft) already in the box: nothing is written, the message waits', async () => {
    const h = claudeHost();
    const { agent, submit } = rig('idle', 'linux', h.client);
    h.onSubmit(submit);
    h.setBox(OLD); // Up pressed before the delivery
    expect(await agent.deliver(lead, NEW, { messageId: 'xpjaixhk' })).toBe('inputBusy');
    h.setBox('내가 쓰던 글');
    expect(await agent.deliver(lead, NEW, { messageId: 'xpjaixhk' })).toBe('inputBusy');
    expect(h.writes).toEqual([]);
    // An empty box (the hint line only) takes it.
    h.setBox('');
    expect(await agent.deliver(lead, NEW, { messageId: 'xpjaixhk' })).toBe('typed');
  });

  it('지금 보내기 (force) on a taken box: no box check, the box\'s text goes in with ours, confirmed by our mark', async () => {
    const h = claudeHost();
    const { agent, submit } = rig('idle', 'linux', h.client);
    h.onSubmit(submit);
    h.setBox('내가 쓰던 글 ');
    expect(await agent.deliver(lead, NEW, { messageId: 'xpjaixhk', force: true })).toBe('typed');
    expect(h.history.at(-1)).toMatch(/^내가 쓰던 글 \[사장/);
  });

  it('a session that turns busy after our Enter (a task notification, a Stop hook, a slow hook) is not lost: unconfirmed', async () => {
    const { agent, host, writeSession } = rig('idle');
    host.react((d) => {
      if (d !== '\r') return;
      host.status.set('abcd1234', { state: 'working' }); // its turn, ours queued behind it
      writeSession('busy');
    });
    expect(await agent.deliver(lead, NEW, { messageId: 'xpjaixhk' })).toBe('unconfirmed');
  });

  it('a busy session that takes ours at its next tool step (attachment queued_command): typed', async () => {
    const { agent, host, home } = rig('busy');
    const file = transcriptPath('/work/alpha', 's-1', home);
    host.react((d) => {
      if (d !== '\r') return;
      fs.appendFileSync(file, `${JSON.stringify({ type: 'queue-operation', operation: 'enqueue', content: NEW })}\n`);
      setTimeout(
        () =>
          fs.appendFileSync(
            file,
            `${JSON.stringify({ isSidechain: false, type: 'attachment', uuid: 'q1', attachment: { type: 'queued_command', prompt: NEW, commandMode: 'prompt', origin: { kind: 'human' } } })}\n`,
          ),
        50,
      );
    });
    expect(await agent.deliver(lead, NEW, { messageId: 'xpjaixhk' })).toBe('typed');
  });

  it('T-88: our prompt (in its <pasted_content> wrapper) with a big api-request-blob right after it: typed, not judged by the tail', async () => {
    const { agent, host, home } = rig('idle');
    const file = transcriptPath('/work/alpha', 's-1', home);
    host.react((d) => {
      if (d !== '\r') return;
      host.status.set('abcd1234', { state: 'working' });
      const prompt = { isSidechain: false, type: 'user', uuid: 'u1', origin: { kind: 'human' }, message: { role: 'user', content: `\n\n<pasted_content id="f978">\n${NEW}\n</pasted_content id="f978">` } };
      const blob = { type: 'api-request-blob', message: { content: [{ type: 'text', text: 'x'.repeat(300 * 1024) }] } };
      fs.appendFileSync(file, `${JSON.stringify(prompt)}\n${JSON.stringify(blob)}\n`);
    });
    expect(await agent.deliver(lead, NEW, { messageId: 'xpjaixhk' })).toBe('typed');
  });

  it('T-88 M1: a big api-request-blob over the whole tail before our prompt is written: no lost verdict, typed', async () => {
    const { agent, host, home } = rig('idle');
    const file = transcriptPath('/work/alpha', 's-1', home);
    fs.appendFileSync(file, `${JSON.stringify({ type: 'user', uuid: 'u0', message: { role: 'user', content: 'earlier prompt' } })}\n`);
    host.react((d) => {
      if (d !== '\r') return;
      host.status.set('abcd1234', { state: 'working' });
      const blob = { type: 'api-request-blob', message: { content: [{ type: 'text', text: 'x'.repeat(300 * 1024) }] } };
      fs.appendFileSync(file, `${JSON.stringify(blob)}\n`);
      const prompt = { isSidechain: false, type: 'user', uuid: 'u1', origin: { kind: 'human' }, message: { role: 'user', content: NEW } };
      // Well inside the rig's 300 ms submit window (at 300 it sat on the edge and failed once under load),
      // and still several 10 ms polls after the blob, which is what used to read as lost.
      setTimeout(() => fs.appendFileSync(file, `${JSON.stringify(prompt)}\n`), 60);
    });
    expect(await agent.deliver(lead, NEW, { messageId: 'xpjaixhk' })).toBe('typed');
  });

  it("another queued prompt (the owner typed one into the terminal) taken by a working session just before ours: unconfirmed, not lost", async () => {
    const { agent, host, home } = rig('busy');
    const file = transcriptPath('/work/alpha', 's-1', home);
    host.react((d) => {
      if (d !== '\r') return;
      host.status.set('abcd1234', { state: 'working' });
      fs.appendFileSync(
        file,
        `${JSON.stringify({ isSidechain: false, type: 'attachment', uuid: 'q0', attachment: { type: 'queued_command', prompt: '터미널에서 친 말', commandMode: 'prompt' } })}\n`,
      );
    });
    expect(await agent.deliver(lead, NEW, { messageId: 'xpjaixhk' })).toBe('unconfirmed');
  });

  it("the prompt that went in carries another message's mark: lost, though the turn started", async () => {
    const { agent, host, submit } = rig('idle');
    host.react((d) => {
      if (d !== '\r') return;
      host.status.set('abcd1234', { state: 'working' });
      submit(OLD);
    });
    expect(await agent.deliver(lead, NEW, { messageId: 'xpjaixhk' })).toBe('lost');
  });

  it('a task notification meanwhile is no lost paste; an idle session with no prompt of ours is; a busy one is unconfirmed', async () => {
    const { agent, host, submit, writeSession, home } = rig('idle');
    const file = transcriptPath('/work/alpha', 's-1', home);
    host.react((d) => {
      if (d !== '\r') return;
      fs.appendFileSync(file, `${JSON.stringify({ type: 'user', uuid: 'n1', origin: { kind: 'task-notification' }, message: { content: '<task-notification>' } })}\n`);
      setTimeout(() => submit(NEW), 30);
    });
    expect(await agent.deliver(lead, NEW, { messageId: 'xpjaixhk' })).toBe('typed');
    host.react(() => undefined);
    expect(await agent.deliver(lead, NEW, { messageId: 'zzzzzzzz' })).toBe('lost');
    writeSession('busy');
    expect(await agent.deliver(lead, NEW, { messageId: 'yyyyyyyy' })).toBe('unconfirmed');
  });
});

/**
 * TYPIST-STALE (11-04 laptop): a fake Claude Code over a fake PTY. `markers: false` is a Windows
 * ConPTY that hands a paste over as keys (the 11-04 21:45 split): CR in it is Enter, LF (Ctrl+J)
 * a new line; `markers: true` is a Unix PTY (bracketed paste honoured: CR and LF both a new
 * line). `swallow` Enters are lost (a composer not ready yet, one a slow paste took in). The box
 * shows whole (no placeholder), as the laptop's did, unless `fold`: then a multi-line box shows as
 * Claude's `[Pasted text #<n> +<line breaks> lines]`, `#n` counting every paste up (ours, and the
 * owner's own through `setBox`). `onSwallow` runs at each Enter lost. `blindRead(k)`: the k-th screen read fails.
 * `imageMs` (T-165, Claude Code 2.1.330's paste handler): a paste with a line ending in an image
 * extension stays out of the box this long (its clipboard look-up), an Enter meanwhile is dropped,
 * then it shows; `attach`: as `[Image #1]` before its placeholder (that path cut out: a line less).
 * What the box showed before a paste (a draft, or a person's placeholder) stays shown before ours. `frames(...)`:
 * the next looks read those Claude Code screens instead (a dialog in the box's place); `onPaste` runs at each paste.
 */
function conptyHost(o: { markers: boolean; swallow?: number; fold?: boolean; imageMs?: number; attach?: boolean }) {
  const client = new PtyHostClient({ home: '/nonexistent', launch: () => undefined, log: () => undefined });
  const writes: string[] = [];
  const submitted: string[] = [];
  let box = '';
  let pastes = 0;
  let reads = 0;
  let blindAt = 0;
  let swallow = o.swallow ?? 0;
  let inFlight = false;
  let attached = false;
  /** Where our paste starts in the box (-1: none yet), and what the box showed before it. */
  let start = -1;
  let lead = '';
  const frames: string[] = [];
  let onSubmit: (text: string) => void = () => undefined;
  let onSwallow: () => void = () => undefined;
  let onPaste: () => void = () => undefined;
  const enter = () => {
    if (inFlight) return; // dropped, never replayed
    if (swallow > 0) {
      swallow--;
      return onSwallow();
    }
    if (!box) return;
    submitted.push(box);
    onSubmit(box);
    box = '';
    attached = false;
    start = -1;
    lead = '';
  };
  const key = (ch: string) => (ch === '\r' ? enter() : (box += ch));
  const c = client as unknown as Record<string, unknown>;
  c.connect = () => Promise.resolve();
  c.call = (op: string, f: { data?: string }) => {
    const d = f.data;
    if (op === 'write' && d !== undefined) {
      writes.push(d);
      if (d.startsWith('\x1b[200~')) {
        const inner = d.slice(6, -6);
        lead = shown();
        start = box.length;
        pastes++;
        if (o.imageMs && inner.split(/[\r\n]/).some((l) => /\.(png|jpe?g|gif|webp)$/i.test(l.trim()))) {
          inFlight = true;
          setTimeout(() => {
            box += inner.replaceAll('\r', '\n');
            attached = !!o.attach;
            inFlight = false;
          }, o.imageMs);
        } else if (o.markers) box += inner.replaceAll('\r', '\n');
        else for (const ch of inner) key(ch);
        onPaste();
      } else for (const ch of d) key(ch);
    }
    return Promise.resolve({ ok: true });
  };
  const folded = (pasted: string) =>
    `${attached ? '[Image #1] ' : ''}[Pasted text #${pastes} +${pasted.split('\n').length - 1 - (attached ? 1 : 0)} lines]`;
  function shown(): string {
    const pasted = box.slice(Math.max(start, 0));
    return lead + (o.fold && pasted.includes('\n') ? folded(pasted) : pasted);
  }
  const screen = () =>
    `\x1b[2J\x1b[H${RULE}\r\n${shown()
      .split('\n')
      .map((l, i) => `${i ? '  ' : '❯ '}${l}`)
      .join('\r\n')}\r\n${RULE}\r\n  ? for shortcuts`;
  c.screen = () => {
    if (++reads === blindAt) return Promise.resolve(null);
    const frame = frames.shift();
    if (frame) return Promise.resolve({ snapshot: `\x1b[2J\x1b[H${shot(frame).join('\r\n')}`, cols: 120, rows: 40 });
    return Promise.resolve({ snapshot: screen(), cols: 100, rows: 30 });
  };
  return {
    client,
    writes,
    submitted,
    /** The owner put `b` there (a paste of theirs when multi-line: it counts). */
    setBox: (b: string) => {
      if (b.includes('\n')) pastes++;
      box = b;
      start = -1;
      lead = '';
    },
    frames: (...names: string[]) => frames.push(...names),
    looks: () => reads,
    onPaste: (f: () => void) => (onPaste = f),
    blindRead: (k: number) => (blindAt = k),
    setSwallow: (n: number) => (swallow = n),
    onSubmit: (f: (text: string) => void) => (onSubmit = f),
    onSwallow: (f: () => void) => (onSwallow = f),
  };
}

describe('TYPIST-STALE: a typed message is submitted once, whole, or it says so (11-04 laptop)', () => {
  const MSG = '[사장 · 메신저 · 11-04 21:43] ⟨m:vtujnxny⟩\nㅎㅇ';
  const REVIVE =
    '[agty 자동 복구 · 11-02 20:37] 컴퓨터가 다시 켜져서 엔진이 이 대화를 다시 띄웠다.\n\n[사장 · 메신저 · 10-28 21:38] ⟨m:z44duxtf⟩\n안뇽';

  it('negative control: the fake ConPTY submits a CR inside a paste as its own turn (the header alone, as on the laptop)', async () => {
    const h = conptyHost({ markers: false });
    await h.client.write('abcd1234', `\x1b[200~${MSG.replaceAll('\n', '\r')}\x1b[201~`);
    await h.client.write('abcd1234', '\r');
    expect(h.submitted).toEqual(['[사장 · 메신저 · 11-04 21:43] ⟨m:vtujnxny⟩', 'ㅎㅇ']);
  });

  for (const markers of [false, true])
    it(`header and body go in as ONE prompt (${markers ? 'Unix PTY' : 'Windows ConPTY, paste as keys'})`, async () => {
      const h = conptyHost({ markers });
      const { agent, submit } = rig('idle', markers ? 'linux' : 'win32', h.client);
      h.onSubmit(submit);
      expect(await agent.deliver(lead, MSG, { messageId: 'vtujnxny' })).toBe('typed');
      expect(h.submitted).toEqual([MSG]);
    });

  it('an Enter that did not take is pressed again while our paste sits whole in the box: one paste, two Enters', async () => {
    const h = conptyHost({ markers: false, swallow: 1 });
    const { agent, submit } = rig('idle', 'win32', h.client);
    h.onSubmit(submit);
    expect(await agent.deliver(lead, MSG, { messageId: 'vtujnxny' })).toBe('typed');
    expect(h.writes.filter((w) => w.startsWith('\x1b[200~'))).toHaveLength(1);
    expect(h.writes.filter((w) => w === '\r')).toHaveLength(2);
    expect(h.submitted).toEqual([MSG]);
  });

  it('no Enter takes (retries spent): unsubmitted, never `typed`; the next try submits that draft with Enter only', async () => {
    const h = conptyHost({ markers: true, swallow: 99 });
    const { agent, submit } = rig('idle', 'linux', h.client);
    h.onSubmit(submit);
    expect(await agent.deliver(lead, MSG, { messageId: 'vtujnxny' })).toBe('unsubmitted');
    expect(h.writes.filter((w) => w === '\r')).toHaveLength(3); // Enter, then PTY_SUBMIT_RETRIES more
    // An inbox delivery (no mark) used to be `typed` here and left its draft in the box for good.
    h.setBox('');
    expect(await agent.deliver(lead, REVIVE, {})).toBe('unsubmitted');
    h.setSwallow(0);
    h.writes.length = 0;
    expect(await agent.deliver(lead, REVIVE, {})).toBe('typed');
    expect(h.writes).toEqual(['\r']); // the draft in the box, not a second copy of it
    expect(h.submitted).toEqual([REVIVE]);
  });

  /** T-306: the messenger over this fake Claude Code, wired as Engine.deliver does; the session says
   *  `busy` all along (a background sub-agent, and maybe its main turn). */
  function busyMessenger(
    r: ReturnType<typeof rig>,
    o: {
      retryMs?: number;
      ownerBusyMs?: number;
      log?: (line: string) => void;
      /** Holds every message (as an engine action does): what is sent meanwhile goes as one paste. */
      hold?: () => boolean;
      /** The provider of a daemon started again (rig's `restarted`). */
      agent?: ClaudePtyAgent;
    } = {},
  ) {
    const transcript = transcriptPath('/work/alpha', 's-1', r.home);
    const agent = o.agent ?? r.agent;
    const engine: MessengerEngine = {
      names: () => ['alpha', 'beta'],
      sessionOf: () => ({ id: 'abcd1234', status: 'busy', transcript }),
      renewing: () => o.hold?.() ?? false,
      held: () => agent.held(agent.live()[0]),
      deliver: (_name, text, d) => agent.deliver(lead, text, { ...(d.messageId && { messageId: d.messageId }) }),
    };
    const m = new Messenger({
      home: r.home,
      engine,
      typist: { type: () => Promise.resolve('failed' as const) },
      events: new EngineEvents(eventsPath(r.home)),
      timing: { tickMs: 20, retryMs: o.retryMs ?? 40, ...(o.ownerBusyMs !== undefined && { ownerBusyMs: o.ownerBusyMs }) },
      midTurnInput: () => true,
      log: o.log ?? (() => undefined),
    });
    m.start();
    const record = (x: object) => fs.appendFileSync(transcript, `${JSON.stringify(x)}\n`);
    /** The main turn is over (its turn_duration). */
    const turnEnds = () => record({ type: 'system', subtype: 'turn_duration', durationMs: 1 });
    return { m, record, turnEnds };
  }
  const pastes = (h: ReturnType<typeof conptyHost>) => h.writes.filter((w) => w.startsWith('\x1b[200~'));

  it("T-306: the owner's message left in the box of a session busy only with a background sub-agent goes in at the retry (Enter only), and the one behind it follows", async () => {
    const h = conptyHost({ markers: true, swallow: 3 }); // the first Enter and both retries lost
    const r = rig('busy', 'linux', h.client);
    const { m, turnEnds } = busyMessenger(r);
    // The main turn is over, and so is the turn each prompt that goes in opens.
    turnEnds();
    h.onSubmit((t) => {
      r.submit(t);
      turnEnds();
    });
    const send = (text: string) => m.send({ to: 'alpha', text, ifIdle: false, from: null, source: 'messenger:mac' });
    const boss = (body: string) => expect.stringMatching(new RegExp(`^\\[사장 · 메신저 · [^\\n]+\\] ⟨m:[a-z2-7]{8}⟩\\n${body}$`));
    try {
      expect(await send('첫 말')).toMatchObject({ ok: true, delivered: 'queued' });
      expect(await send('둘째 말')).toMatchObject({ ok: true, delivered: 'queued' });
      await vi.waitFor(() => expect(m.queuedFor('alpha')).toEqual([]), { timeout: 3_000 });
      expect(h.submitted).toEqual([boss('첫 말'), boss('둘째 말')]);
      // Never typed twice: the retry pressed Enter on our paste in the box, one paste per message.
      expect(pastes(h)).toHaveLength(2);
    } finally {
      m.dispose();
    }
  });

  it('T-306 guard: a busy session that queued our paste (the box empty, no mark yet) stays unconfirmed, never unsubmitted (a retry would paste it again)', async () => {
    const h = conptyHost({ markers: true });
    const { agent } = rig('busy', 'linux', h.client);
    expect(await agent.deliver(lead, MSG, { messageId: 'vtujnxny' })).toBe('unconfirmed');
    expect(h.submitted).toEqual([MSG]);
  });

  for (const turn of ['running', 'over'] as const)
    it(`T-306 review F1: our paste left in the box of a busy session (main turn ${turn}), a person presses Enter on it in the pause: the retry never pastes it again`, async () => {
      const h = conptyHost({ markers: true, swallow: 3 });
      const r = rig('busy', 'linux', h.client);
      // The owner reads that it sat unsubmitted and presses Enter in the terminal before the retry.
      const enter = (line: string) => {
        if (line.includes('left unsubmitted')) setTimeout(() => void h.client.write('abcd1234', '\r'), 50);
      };
      const { m, record, turnEnds } = busyMessenger(r, { retryMs: 600, ownerBusyMs: 0, log: enter });
      if (turn === 'over') turnEnds();
      // A running main turn queues what is entered (only an enqueue record, which counts as no mark);
      // a session busy only with a background sub-agent takes it at once.
      h.onSubmit((t) => {
        if (turn === 'running') return record({ type: 'queue-operation', operation: 'enqueue', content: t });
        r.submit(t);
        turnEnds();
      });
      try {
        await m.send({ to: 'alpha', text: '첫 말', ifIdle: false, from: null, source: 'messenger:mac' });
        // Running: the retry leaves it awaiting its mark (typed). Over: the retry finds the mark, it is gone.
        await vi.waitFor(() => expect(m.queuedFor('alpha').filter((q) => !q.typed)).toEqual([]), { timeout: 3_000 });
        expect(h.submitted).toHaveLength(1);
        expect(pastes(h)).toHaveLength(1);
      } finally {
        m.dispose();
      }
    });

  for (const late of ['message', 'notice', 'room notice'] as const)
    it(`T-306 review F2: an agent's message left in the box of a busy session goes in alone at the retry, though a ${late} came in the pause (no box that never matches)`, async () => {
      const h = conptyHost({ markers: true, swallow: 3 });
      const r = rig('busy', 'linux', h.client);
      const second = {
        to: 'alpha',
        text: 'second from beta',
        ifIdle: false,
        from: 'beta',
        source: 'cli',
        ...(late !== 'message' && { notice: 'fyi' as const }),
        ...(late === 'room notice' && { group: { roomId: 'room0001', roomName: 'dev', messageId: 'post0001' } }),
      };
      const { m, turnEnds } = busyMessenger(r, {
        log: (line) => {
          if (line.includes('left unsubmitted')) void m.send(second);
        },
      });
      turnEnds();
      h.onSubmit((t) => {
        r.submit(t);
        turnEnds();
      });
      try {
        await m.send({ to: 'alpha', text: 'first from beta', ifIdle: false, from: 'beta', source: 'cli' });
        await vi.waitFor(() => expect(h.submitted.length).toBeGreaterThan(0), { timeout: 3_000 });
        expect(h.submitted[0]).toContain('first from beta');
        expect(h.submitted[0]).not.toContain('second from beta');
        // A message goes next by itself; a notice never starts a paste (K1): it waits for the next one.
        if (late === 'message') {
          await vi.waitFor(() => expect(h.submitted).toHaveLength(2), { timeout: 3_000 });
          expect(h.submitted[1]).toContain('second from beta');
        }
        expect(pastes(h)).toHaveLength(h.submitted.length);
      } finally {
        m.dispose();
      }
    });

  it("T-306 review D1: two of the owner's messages left in the box as one paste, a person presses Enter on it in the pause and one of the two is cancelled: the other is never pasted again", async () => {
    const h = conptyHost({ markers: true, swallow: 3 });
    const r = rig('busy', 'linux', h.client);
    let hold = true; // both wait for the first try, so they go as one paste
    let second = '';
    let cancelled = false;
    const { m, record } = busyMessenger(r, {
      retryMs: 600,
      ownerBusyMs: 0,
      hold: () => hold,
      log: (line) => {
        if (!line.includes('left unsubmitted')) return;
        setTimeout(() => void h.client.write('abcd1234', '\r'), 50);
        setTimeout(() => {
          cancelled = m.cancel('alpha', second).ok;
        }, 120);
      },
    });
    // The main turn runs: what a person enters is queued (an enqueue record, which counts as no mark).
    h.onSubmit((t) => record({ type: 'queue-operation', operation: 'enqueue', content: t }));
    const send = (text: string) => m.send({ to: 'alpha', text, ifIdle: false, from: null, source: 'messenger:mac' });
    try {
      await send('first words');
      const sent = await send('second words');
      if (!sent.ok || !sent.id) throw new Error('the second message was not queued');
      second = sent.id;
      hold = false;
      await vi.waitFor(() => expect(cancelled).toBe(true), { timeout: 3_000 });
      // The retry's paste is the first message alone, another text than the one left: awaiting its mark all the same.
      await vi.waitFor(() => expect(m.queuedFor('alpha').filter((q) => !q.typed && !q.cancelled)).toEqual([]), {
        timeout: 3_000,
      });
      expect(h.submitted).toHaveLength(1);
      expect(pastes(h)).toHaveLength(1);
    } finally {
      m.dispose();
    }
  });

  it('T-306 review D2: a text without a mark that was left in the box and given up is typed when the same text comes again (nothing is remembered for it)', async () => {
    const h = conptyHost({ markers: true, swallow: 99 });
    const r = rig('idle', 'linux', h.client);
    const text = 'please compact now';
    expect(await r.agent.deliver(lead, text, {})).toBe('unsubmitted');
    h.setBox(''); // a person cleared the box, and the messenger gave the item up
    h.setSwallow(0);
    r.writeSession('busy');
    const before = pastes(h).length;
    expect(await r.agent.deliver(lead, text, {})).toBe('typed');
    expect(pastes(h)).toHaveLength(before + 1);
  });

  it('T-306 review D3: our paste left in the box, a person presses Enter on it while the main turn runs, the daemon restarts in the pause: the new daemon looks for the mark and never pastes it again', async () => {
    const h = conptyHost({ markers: true, swallow: 3 });
    const r = rig('busy', 'linux', h.client);
    let entered = false;
    const first = busyMessenger(r, {
      retryMs: 600,
      ownerBusyMs: 0,
      log: (line) => {
        if (!line.includes('left unsubmitted')) return;
        setTimeout(() => {
          void h.client.write('abcd1234', '\r');
          entered = true;
        }, 50);
      },
    });
    h.onSubmit((t) => first.record({ type: 'queue-operation', operation: 'enqueue', content: t }));
    await first.m.send({ to: 'alpha', text: 'first words', ifIdle: false, from: null, source: 'messenger:mac' });
    await vi.waitFor(() => expect(entered).toBe(true), { timeout: 3_000 });
    first.m.dispose(); // the daemon stops in the pause, before its retry
    const logs: string[] = [];
    const second = busyMessenger(r, { ownerBusyMs: 0, agent: r.restarted(), log: (line) => logs.push(line) });
    try {
      await vi.waitFor(() => expect(logs.some((l) => l.includes('typed before this start'))).toBe(true), {
        timeout: 3_000,
      });
      await new Promise((done) => setTimeout(done, 300)); // ticks enough for a paste, were one coming
      expect(pastes(h)).toHaveLength(1);
      expect(h.submitted).toHaveLength(1);
    } finally {
      second.m.dispose();
    }
  });

  it('a message of ours Up recalled into the box is never submitted again (negative: the earlier-paste Enter did)', async () => {
    const h = conptyHost({ markers: true });
    const { agent, submit } = rig('idle', 'linux', h.client);
    h.onSubmit(submit);
    const M1 = '[사장 · 메신저 · 11-04 21:43] ⟨m:aaaaaaaa⟩\n첫 말';
    expect(await agent.deliver(lead, M1, { messageId: 'aaaaaaaa' })).toBe('typed');
    h.setBox(M1); // the owner pressed Up in the terminal
    h.writes.length = 0;
    // Whatever a caller still passes (an older messenger handed its earlier pastes over).
    const o = { messageId: 'bbbbbbbb', earlier: [M1] };
    expect(await agent.deliver(lead, MSG, o)).toBe('inputBusy');
    expect(h.submitted).toEqual([M1]);
    expect(h.writes).toEqual([]);
  });

  // A message Claude folds into a placeholder (five lines).
  const LONG = '[사장 · 메신저 · 11-04 22:10] ⟨m:longlong⟩\n하나\n둘\n셋\n넷';
  const OWNERS = '내 로그 1\n2\n3\n4\n5\n6\n7\n8'; // the owner's own paste: another line count

  it("while our folded paste waits for its Enter, the owner's own paste put there instead is not submitted", async () => {
    const h = conptyHost({ markers: true, fold: true, swallow: 1 });
    const { agent, submit } = rig('idle', 'linux', h.client);
    h.onSubmit(submit);
    h.onSwallow(() => h.setBox(OWNERS));
    expect(await agent.deliver(lead, LONG, { messageId: 'longlong' })).toBe('lost');
    expect(h.writes.filter((w) => w === '\r')).toHaveLength(1); // no Enter again on the owner's paste
    expect(h.submitted).toEqual([]);
  });

  it("a folded paste left unsubmitted: the owner's own paste put there instead, even of our line count, is not ours (its #n)", async () => {
    const h = conptyHost({ markers: true, fold: true, swallow: 99 });
    const { agent, submit } = rig('idle', 'linux', h.client);
    h.onSubmit(submit);
    expect(await agent.deliver(lead, LONG, { messageId: 'longlong' })).toBe('unsubmitted');
    // The owner cleared it and pasted their own text, with as many line breaks as ours.
    h.setBox('내 글 1\n2\n3\n4\n5');
    h.setSwallow(0);
    h.writes.length = 0;
    expect(await agent.deliver(lead, LONG, { messageId: 'longlong' })).toBe('inputBusy');
    expect(h.writes).toEqual([]);
    expect(h.submitted).toEqual([]);
  });

  it('a folded paste left unsubmitted is still ours by what the box showed (its #n in it): the next try (forced or not) presses Enter only, no second copy', async () => {
    for (const force of [true, false]) {
      const h = conptyHost({ markers: true, fold: true, swallow: 99 });
      const { agent, submit } = rig('idle', 'linux', h.client);
      h.onSubmit(submit);
      expect(await agent.deliver(lead, LONG, { messageId: 'longlong' })).toBe('unsubmitted');
      h.setSwallow(0);
      h.writes.length = 0;
      expect(await agent.deliver(lead, LONG, { messageId: 'longlong', ...(force && { force }) })).toBe('typed');
      expect(h.writes).toEqual(['\r']);
      expect(h.submitted).toEqual([LONG]); // once
    }
  });

  it("the owner's paste of our line count put there between our Enters is not submitted by a retry Enter (its #n is not ours)", async () => {
    const h = conptyHost({ markers: true, fold: true, swallow: 1 });
    const { agent, submit } = rig('idle', 'linux', h.client);
    h.onSubmit(submit);
    h.onSwallow(() => h.setBox('내 글 1\n2\n3\n4\n5')); // as many line breaks as LONG
    expect(await agent.deliver(lead, LONG, { messageId: 'longlong' })).toBe('lost');
    expect(h.writes.filter((w) => w === '\r')).toHaveLength(1);
    expect(h.submitted).toEqual([]);
  });

  it('nothing read after our paste (a screen we could not read): the placeholder there is no one\'s, no retry Enter on it', async () => {
    const h = conptyHost({ markers: true, fold: true, swallow: 1 });
    const { agent, submit } = rig('idle', 'linux', h.client);
    h.onSubmit(submit);
    h.blindRead(2); // the first read is the box check (free); the second reads the box after our paste
    expect(await agent.deliver(lead, LONG, { messageId: 'longlong' })).toBe('lost');
    expect(h.writes.filter((w) => w === '\r')).toHaveLength(1);
    expect(h.submitted).toEqual([]);
  });

  it('what the owner types into the box between our Enters is never submitted by a retry Enter', async () => {
    const h = conptyHost({ markers: true, swallow: 1 });
    const { agent, submit } = rig('idle', 'linux', h.client);
    h.onSubmit(submit);
    h.onSwallow(() => h.setBox('내가 치던 글'));
    expect(await agent.deliver(lead, MSG, { messageId: 'vtujnxny' })).toBe('lost');
    expect(h.writes.filter((w) => w === '\r')).toHaveLength(1);
    expect(h.submitted).toEqual([]);
  });

  it("a paste an older build left in the box, or a person's draft, waits untouched", async () => {
    const h = conptyHost({ markers: true });
    const { agent, submit } = rig('idle', 'linux', h.client);
    h.onSubmit(submit);
    for (const draft of [REVIVE, '내가 쓰던 글', `${REVIVE} 그리고`]) {
      h.setBox(draft);
      expect(await agent.deliver(lead, MSG, { messageId: 'vtujnxny' })).toBe('inputBusy');
    }
    expect(h.writes).toEqual([]);
    expect(h.submitted).toEqual([]);
  });
});

describe('T-165: a paste Claude Code checks for an image path is entered once it shows (11-22 21:39)', () => {
  // As the incident's: folded, a line ending in `.png`.
  const IMG = '[agty · beta에게서 · 11-22 21:39] ⟨m:pngpaste⟩\n결과 사진\n  - 전: shot-before-{chromium,webkit}-{390x664,1280x800}-{1,3}.png\n확인 부탁';

  it('the box stays empty past the paste delay and drops an Enter meanwhile: Enter goes once the placeholder shows, typed', async () => {
    const h = conptyHost({ markers: true, fold: true, imageMs: 200 });
    const { agent, submit } = rig('idle', 'linux', h.client);
    h.onSubmit(submit);
    expect(await agent.deliver(lead, IMG, { messageId: 'pngpaste' })).toBe('typed');
    expect(h.writes.filter((w) => w.startsWith('\x1b[200~'))).toHaveLength(1);
    expect(h.writes.filter((w) => w === '\r')).toHaveLength(1);
    expect(h.submitted).toEqual([IMG]);
  });

  for (const attach of [false, true])
    it(`no Enter takes: unsubmitted; the next try presses Enter only (${attach ? '[Image #1] + placeholder' : 'one placeholder'})`, async () => {
      const h = conptyHost({ markers: true, fold: true, imageMs: 100, attach, swallow: 99 });
      const { agent, submit } = rig('idle', 'linux', h.client);
      h.onSubmit(submit);
      expect(await agent.deliver(lead, IMG, { messageId: 'pngpaste' })).toBe('unsubmitted');
      expect(h.writes.filter((w) => w === '\r')).toHaveLength(3); // Enter, then PTY_SUBMIT_RETRIES more
      h.setSwallow(0);
      h.writes.length = 0;
      expect(await agent.deliver(lead, IMG, { messageId: 'pngpaste' })).toBe('typed');
      expect(h.writes).toEqual(['\r']); // no second paste
      expect(h.submitted).toEqual([IMG]);
    });

  it("a permission dialog takes the box's place after our paste for the whole wait: no Enter into it, inputBusy", async () => {
    const h = conptyHost({ markers: true, fold: true });
    const { agent, submit } = rig('idle', 'linux', h.client, { shownMs: 100 }); // 10 looks of 10 ms
    h.onSubmit(submit);
    h.onPaste(() => h.frames(...Array<string>(20).fill('permission-prompt')));
    // inputBusy, not notReady: our paste may sit behind the dialog (a 지금 보내기 kept would paste it twice).
    expect(await agent.deliver(lead, IMG, { messageId: 'pngpaste' })).toBe('inputBusy');
    expect(h.looks()).toBe(1 + 10); // the box check, then every look of the wait
    expect(h.writes.filter((w) => w === '\r')).toEqual([]);
    expect(h.submitted).toEqual([]);
  });

  it('a drawn screen with no input row that stays (our own long text, its prompt row scrolled off, reads like that): Enter after three such looks, not held back', async () => {
    const h = conptyHost({ markers: true, fold: true });
    const { agent, submit } = rig('idle', 'linux', h.client);
    h.onSubmit(submit);
    let looksAtEnter = -1;
    h.onPaste(() => h.frames(...Array<string>(20).fill('picker-model')));
    const write = (h.client as unknown as { write: (id: string, d: string) => Promise<unknown> }).write.bind(h.client);
    (h.client as unknown as { write: (id: string, d: string) => Promise<unknown> }).write = (id, d) => {
      if (d === '\r' && looksAtEnter < 0) looksAtEnter = h.looks();
      return write(id, d);
    };
    expect(await agent.deliver(lead, IMG, { messageId: 'pngpaste' })).toBe('typed');
    expect(looksAtEnter).toBe(1 + 3); // the box check, then PTY_PASTE_ROWLESS_LOOKS looks
    expect(h.writes.filter((w) => w === '\r')).toHaveLength(1);
    expect(h.submitted).toEqual([IMG]);
  });

  /** h.looks() when the first Enter was written (-1: none). */
  const looksAtEnter = (h: ReturnType<typeof conptyHost>) => {
    const at = { looks: -1 };
    const c = h.client as unknown as { write: (id: string, d: string) => Promise<unknown> };
    const write = c.write.bind(h.client);
    c.write = (id, d) => {
      if (d === '\r' && at.looks < 0) at.looks = h.looks();
      return write(id, d);
    };
    return at;
  };

  it("our own long text that quotes a permission screen is no dialog: Enter after three such looks, typed, one copy", async () => {
    const rows = shot('permission-prompt');
    const QUOTE = `[agty · beta에게서 · 11-23 16:00] ⟨m:quotedlg⟩\n${rows.slice(rows.findIndex((r) => r.startsWith('─')) + 1).join('\n')}`;
    const h = conptyHost({ markers: true });
    const { agent, submit } = rig('idle', 'linux', h.client);
    h.onSubmit(submit);
    const at = looksAtEnter(h);
    // Unfolded, it fills the screen: the looks after our paste read exactly that permission screen.
    h.onPaste(() => h.frames(...Array<string>(20).fill('permission-prompt')));
    expect(await agent.deliver(lead, QUOTE, { messageId: 'quotedlg' })).toBe('typed');
    expect(at.looks).toBe(1 + 3);
    expect(h.writes.filter((w) => w.startsWith('\x1b[200~'))).toHaveLength(1);
    expect(h.writes.filter((w) => w === '\r')).toHaveLength(1);
    expect(h.submitted).toEqual([QUOTE]);
  });

  for (const how of ['osc', 'file'] as const)
    it(`the session waits on a permission right after our paste (${how === 'osc' ? 'OSC blocked' : 'session file waiting'}): no Enter, inputBusy; the next try presses Enter only`, async () => {
      const h = conptyHost({ markers: true, fold: true });
      const { agent, submit, writeSession } = rig('idle', 'linux', h.client);
      h.onSubmit(submit);
      // The screen shows our placeholder (a narrow viewer may wrap the dialog past the screen test).
      h.onPaste(() => (how === 'osc' ? h.client.status.set('abcd1234', { state: 'blocked' }) : writeSession('waiting')));
      expect(await agent.deliver(lead, IMG, { messageId: 'pngpaste' })).toBe('inputBusy');
      expect(h.writes.filter((w) => w === '\r')).toEqual([]);
      h.client.status.delete('abcd1234');
      writeSession('idle');
      h.writes.length = 0;
      expect(await agent.deliver(lead, IMG, { messageId: 'pngpaste' })).toBe('typed');
      expect(h.writes).toEqual(['\r']); // the placeholder was remembered as ours: no second copy
      expect(h.submitted).toEqual([IMG]);
    });

  it('a rowless run broken by another reading starts its count again', async () => {
    const h = conptyHost({ markers: true, fold: true });
    const { agent, submit } = rig('idle', 'linux', h.client);
    h.onSubmit(submit);
    const at = looksAtEnter(h);
    h.onPaste(() => h.frames('picker-model', 'picker-model', 'input-empty', 'picker-model', 'picker-model', 'picker-model'));
    expect(await agent.deliver(lead, IMG, { messageId: 'pngpaste' })).toBe('typed');
    expect(at.looks).toBe(1 + 6);
  });

  it('a permission dialog seen, then three rowless looks: Enter goes (the dialog is gone; no input row is our long text)', async () => {
    const h = conptyHost({ markers: true, fold: true });
    const { agent, submit } = rig('idle', 'linux', h.client);
    h.onSubmit(submit);
    const at = looksAtEnter(h);
    h.onPaste(() => h.frames('permission-prompt', 'picker-model', 'picker-model', 'picker-model'));
    expect(await agent.deliver(lead, IMG, { messageId: 'pngpaste' })).toBe('typed');
    expect(at.looks).toBe(1 + 4);
  });

  it('one frame with no input row (caught mid-redraw), then the placeholder: Enter after it shows, typed', async () => {
    const h = conptyHost({ markers: true, fold: true });
    const { agent, submit } = rig('idle', 'linux', h.client);
    h.onSubmit(submit);
    h.onPaste(() => h.frames('picker-model'));
    expect(await agent.deliver(lead, IMG, { messageId: 'pngpaste' })).toBe('typed');
    expect(h.writes.filter((w) => w.startsWith('\x1b[200~'))).toHaveLength(1);
    expect(h.writes.filter((w) => w === '\r')).toHaveLength(1);
    expect(h.submitted).toEqual([IMG]);
  });

  it('a dialog after our paste, then a screen that cannot be read: no Enter, inputBusy', async () => {
    const h = conptyHost({ markers: true, fold: true });
    const { agent, submit } = rig('idle', 'linux', h.client);
    h.onSubmit(submit);
    h.onPaste(() => h.frames('permission-prompt'));
    h.blindRead(3); // the box check, the dialog, then no screen
    expect(await agent.deliver(lead, IMG, { messageId: 'pngpaste' })).toBe('inputBusy');
    expect(h.writes.filter((w) => w === '\r')).toEqual([]);
    expect(h.submitted).toEqual([]);
  });

  it("a person's pasted draft the box check could not see, our folded paste after it: two placeholders are not remembered as ours", async () => {
    const h = conptyHost({ markers: true, fold: true, swallow: 1 });
    const { agent, submit } = rig('idle', 'linux', h.client);
    h.onSubmit(submit);
    h.setBox('내 로그 1\n2\n3\n4\n5\n6\n7\n8'); // [Pasted text #1 +7 lines]
    h.blindRead(1);
    expect(await agent.deliver(lead, IMG, { messageId: 'pngpaste' })).toBe('lost');
    expect(h.writes.filter((w) => w === '\r')).toHaveLength(1);
    expect(h.submitted).toEqual([]);
  });

  it("a draft the box check could not see, our paste after it: that reading is not remembered as ours, no retry Enter on it", async () => {
    const h = conptyHost({ markers: true, fold: true, swallow: 1 });
    const { agent, submit } = rig('idle', 'linux', h.client);
    h.onSubmit(submit);
    h.setBox('내가 쓰던 글');
    h.blindRead(1); // the box check reads no screen: free
    expect(await agent.deliver(lead, IMG, { messageId: 'pngpaste' })).toBe('lost');
    expect(h.writes.filter((w) => w === '\r')).toHaveLength(1);
    expect(h.submitted).toEqual([]);
  });

  it('an unreadable screen adds no wait: one look before the paste, one after, then Enter', async () => {
    const { agent, host, submit } = rig('idle');
    let reads = 0;
    let readsAtEnter = -1;
    (host.client as unknown as { screen: () => Promise<null> }).screen = () => {
      reads++;
      return Promise.resolve(null);
    };
    host.react((d) => {
      if (d !== '\r') return;
      readsAtEnter = reads;
      host.status.set('abcd1234', { state: 'working' });
      submit(IMG);
    });
    expect(await agent.deliver(lead, IMG, { messageId: 'pngpaste' })).toBe('typed');
    expect(readsAtEnter).toBe(2);
  });
});

const SCREENS = path.join(__dirname, '../../../fixtures/claude-screens');
/** A 120x40 screen of Claude Code 2.1.322, as its fixture has it (fixtures/claude-screens/README.md). */
const shot = (name: string): string[] =>
  fs.readFileSync(path.join(SCREENS, `${name}.txt`), 'utf-8').replace(/\n$/, '').split('\n');

/**
 * T-81: a fake Claude Code 2.1.322 over our real host client, drawing the screens captured from
 * the real CLI. Enter on `/model` or `/config` opens its picker in the place of the input box:
 * after `openMs`, while the CLI is busy and keys queue up behind that Enter, as in a real terminal.
 * Whatever is written while a picker is up, or queued behind the Enter that opens it, went INTO
 * the picker (`intoPicker`): an Enter there picks its pointed row (11-11: auto-compact turned
 * off). `swallow` Enters are lost first (TYPIST-STALE). Anything else in the box is submitted and
 * starts a turn. `open` and `close` are the owner's own keys at the terminal. `turn`: a turn runs
 * from the start (T-141: the spinner row stays above a picker opened meanwhile).
 */
function pickerHost(o: { openMs?: number; swallow?: number; turn?: boolean } = {}) {
  const client = new PtyHostClient({ home: '/nonexistent', launch: () => undefined, log: () => undefined });
  const PICKER: Record<string, string> = { '/model': 'picker-model', '/config': 'dialog-config-search' };
  const TYPED: Record<string, string> = {
    '/model': 'input-slash-suggestions',
    '/config': 'input-slash-suggestions-after-a-command',
  };
  const writes: string[] = [];
  const intoPicker: string[] = [];
  const submitted: string[] = [];
  let box = '';
  /** The picker's screen while one is up. */
  let picker: string | null = null;
  /** Keys queued behind the Enter that opens a picker. */
  let queued: string[] | null = null;
  let swallow = o.swallow ?? 0;
  let turn = !!o.turn;
  let onSubmit: (text: string) => void = () => undefined;
  const key = (d: string): void => {
    if (picker) return void intoPicker.push(d);
    if (queued) return void queued.push(d);
    if (d.startsWith('\x1b[200~')) return void (box += d.slice(6, -6));
    if (d !== '\r') return void (box += d);
    if (swallow > 0) return void swallow--;
    if (!box) return;
    const opens = PICKER[box];
    if (!opens) {
      submitted.push(box);
      turn = true;
      onSubmit(box);
      box = '';
      return;
    }
    const open = () => {
      box = '';
      picker = opens;
      intoPicker.push(...(queued ?? []));
      queued = null;
    };
    if (!o.openMs) return open();
    queued = [];
    setTimeout(open, o.openMs);
  };
  const input = (): string[] => {
    if (TYPED[box]) return shot(TYPED[box]);
    if (turn && !box) return shot('turn-running');
    const rows = shot('input-after-picker-closed');
    // The prompt glyph and its no-break space; a multi-line paste shows as its placeholder.
    rows[36] = `❯ ${box.includes('\n') ? `[Pasted text #1 +${box.split('\n').length - 1} lines]` : box}`;
    return rows;
  };
  const c = client as unknown as Record<string, unknown>;
  c.connect = () => Promise.resolve();
  c.call = (op: string, f: { data?: string }) => {
    if (op === 'write' && f.data !== undefined) {
      writes.push(f.data);
      key(f.data);
    }
    return Promise.resolve({ ok: true });
  };
  /** Looks left that catch the screen mid-redraw: the rows from the input box's top rule down erased, the box not drawn yet. */
  let redraws = 0;
  const drawn = (): string[] => {
    const rows = picker ? shot(turn && picker === 'picker-model' ? 'picker-model-turn-running' : picker) : input();
    if (redraws <= 0) return rows;
    redraws--;
    return rows.map((r, i) => (i >= 35 ? '' : r));
  };
  c.screen = () => Promise.resolve({ snapshot: `\x1b[2J\x1b[H${drawn().join('\r\n')}`, cols: 120, rows: 40 });
  return {
    client,
    redraw: (looks = 1) => (redraws = looks),
    writes,
    intoPicker,
    submitted,
    open: (screen = 'picker-model') => (picker = screen),
    close: () => (picker = null),
    onSubmit: (f: (text: string) => void) => (onSubmit = f),
  };
}

describe('T-81: a picker or dialog a slash command opened takes no key from us (11-11: a blind Enter in /config)', () => {
  const MSG = '[사장 · 메신저 · 11-13 14:12] ⟨m:pickerab⟩\n> agty: 모델을 바꿀까요?\n아니, 그대로 둬';
  const paste = (text: string) => `\x1b[200~${text}\x1b[201~`;

  it('held knows a picker: the session waits on its terminal while one is up, whoever opened it', async () => {
    const h = pickerHost();
    const { agent } = rig('idle', 'linux', h.client);
    const held = () => agent.held(agent.live()[0]);
    expect(await held()).toBe(false); // the input box
    // The model picker, the settings dialog, and that dialog after one Esc (still open: only its focus moved);
    // then dialogs with no pointed row (hand-made copies: its Status tab, a search that matches nothing).
    for (const screen of [
      'picker-model',
      'dialog-config-search',
      'dialog-config-list',
      'dialog-settings-status',
      'dialog-config-no-match',
    ]) {
      h.open(screen);
      expect(await held(), screen).toBe(true);
      h.close();
      expect(await held(), screen).toBe(false);
    }
    expect(h.writes).toEqual([]); // looking never types
  });

  it('nothing is typed into an open picker: no paste, no Enter, forced or not, a message or a command; closed, the message goes in', async () => {
    const h = pickerHost();
    const { agent, submit } = rig('idle', 'linux', h.client);
    h.onSubmit(submit);
    h.open('dialog-config-list'); // the owner's own /config at the terminal, one Esc pressed
    const tries = [
      await agent.deliver(lead, MSG, { messageId: 'pickerab' }),
      // 지금 보내기 skips the input box check only: a picker takes it no more than a permission prompt does.
      await agent.deliver(lead, MSG, { messageId: 'pickerab', force: true }),
      await agent.deliver(lead, '/compact', {}),
    ];
    expect(h.writes).toEqual([]);
    expect(tries).toEqual(['notReady', 'notReady', 'notReady']);
    h.close(); // Esc at the terminal
    expect(await agent.deliver(lead, MSG, { messageId: 'pickerab' })).toBe('typed');
    expect(h.submitted).toEqual([MSG]);
    expect(h.intoPicker).toEqual([]);
  });

  it('a frame caught mid-redraw (the input box erased, not drawn yet) is no picker: one look is never the verdict', async () => {
    const h = pickerHost();
    const { agent, submit } = rig('idle', 'linux', h.client);
    h.onSubmit(submit);
    // held() gates restart and move too: one unlucky frame must not refuse them.
    h.redraw();
    expect(await agent.held(agent.live()[0])).toBe(false);
    // Nor hold a message back: the box check looks again and finds the input box.
    h.redraw();
    expect(await agent.deliver(lead, MSG, { messageId: 'pickerab' })).toBe('typed');
    expect(h.submitted).toEqual([MSG]);
    expect(h.intoPicker).toEqual([]);
  });

  it('nor into a dialog with no pointed row (the settings Status tab: no input row is no place to type)', async () => {
    const h = pickerHost();
    const { agent } = rig('idle', 'linux', h.client);
    h.open('dialog-settings-status');
    expect(await agent.deliver(lead, MSG, { messageId: 'pickerab', force: true })).toBe('notReady');
    expect(h.writes).toEqual([]);
  });

  for (const [command, what] of [
    ['/model', 'the model picker'],
    ['/config', 'the settings dialog'],
  ])
    it(`our own ${command} opens ${what}: one paste, one Enter, and the delivery says a picker is open`, async () => {
      const h = pickerHost();
      const { agent } = rig('idle', 'linux', h.client);
      const r = await agent.deliver(lead, command, {});
      expect(h.intoPicker).toEqual([]);
      expect(h.writes).toEqual([paste(command), '\r']);
      expect(r).toBe('pickerOpen');
      // The command is in. From here the session waits on its terminal and takes nothing more.
      expect(await agent.held(agent.live()[0])).toBe(true);
      expect(await agent.deliver(lead, MSG, { messageId: 'pickerab' })).toBe('notReady');
      expect(h.writes).toHaveLength(2);
    });

  it('a picker that opens late (a busy CLI) gets no second Enter: a slash command is entered once per delivery', async () => {
    // Its Enter is taken, but the picker is drawn only after our retry would have looked: the
    // box still shows the command, and an Enter pressed again would queue up and pick a row.
    const h = pickerHost({ openMs: 200 });
    const { agent } = rig('idle', 'linux', h.client, { submitMs: 1_000 });
    const r = await agent.deliver(lead, '/config', {});
    expect(h.intoPicker).toEqual([]); // an Enter here would have flipped the pointed setting
    expect(h.writes).toEqual([paste('/config'), '\r']);
    expect(r).toBe('pickerOpen');
  });

  it('an Enter that did not take on a slash command is not pressed again by that delivery: unsubmitted, and the next try enters it once', async () => {
    const h = pickerHost({ swallow: 1 });
    const { agent } = rig('idle', 'linux', h.client);
    const first = await agent.deliver(lead, '/model', {});
    expect(h.writes).toEqual([paste('/model'), '\r']);
    expect(first).toBe('unsubmitted');
    h.writes.length = 0;
    // The command still whole in the box: Enter only (never a second paste), after a fresh look.
    expect(await agent.deliver(lead, '/model', {})).toBe('pickerOpen');
    expect(h.writes).toEqual(['\r']);
    expect(h.intoPicker).toEqual([]);
  });

  // T-141 (11-13 18:47): the owner's bare /model from the phone to the Lead in the middle of a turn.
  // The CLI opened its picker, but the delivery said `typed` at its first look at a working session
  // (no message mark to wait for), so the messenger showed no sheet and held nothing behind it.
  it('a /model sent to a Lead in the middle of a turn opens its picker: the delivery says so, and nothing more goes in', async () => {
    const h = pickerHost({ turn: true });
    const { agent } = rig('busy', 'linux', h.client);
    h.client.status.set('abcd1234', { state: 'working' });
    expect(await agent.deliver(lead, '/model', {})).toBe('pickerOpen');
    expect(h.writes).toEqual([paste('/model'), '\r']);
    // The guard before any later message knows the picker with the spinner row above it.
    expect(await agent.held(agent.live()[0])).toBe(true);
    for (const o of [{ messageId: 'pickerab' }, { messageId: 'pickerab', now: true }, { messageId: 'pickerab', force: true }])
      expect(await agent.deliver(lead, MSG, o), JSON.stringify(o)).toBe('notReady');
    expect(h.writes).toHaveLength(2);
    expect(h.intoPicker).toEqual([]);
  });

  it('a picker a working CLI draws late is still seen, within the slash look', async () => {
    const h = pickerHost({ turn: true, openMs: 100 });
    const { agent } = rig('busy', 'linux', h.client, { slashMs: 1_000 });
    h.client.status.set('abcd1234', { state: 'working' });
    expect(await agent.deliver(lead, '/model', {})).toBe('pickerOpen');
    expect(h.writes).toEqual([paste('/model'), '\r']);
    expect(h.intoPicker).toEqual([]);
  });

  it('the look is bounded: a slash command a working Lead takes with no picker is typed once the look is over', async () => {
    const h = pickerHost({ turn: true });
    const { agent } = rig('busy', 'linux', h.client, { submitMs: 5_000, slashMs: 150 });
    h.client.status.set('abcd1234', { state: 'working' });
    const t0 = Date.now();
    expect(await agent.deliver(lead, '/compact', {})).toBe('typed');
    const took = Date.now() - t0;
    expect(took).toBeGreaterThanOrEqual(150);
    expect(took).toBeLessThan(2_000); // the look, never the whole submit wait
  });

  it('a slash command that starts a short turn on an idle Lead is typed at once: no picker look keeps the send waiting', async () => {
    const h = pickerHost();
    const { agent } = rig('idle', 'linux', h.client, { submitMs: 2_000, slashMs: 1_000 });
    h.onSubmit(() => {
      h.client.status.set('abcd1234', { state: 'working' });
      setTimeout(() => h.client.status.set('abcd1234', { state: 'idle' }), 50); // a /context's turn
    });
    const t0 = Date.now();
    expect(await agent.deliver(lead, '/context', {})).toBe('typed');
    expect(Date.now() - t0).toBeLessThan(1_000);
  });

  it('a slash command that starts a turn is typed as ever: no picker is seen on a running turn', async () => {
    const h = pickerHost();
    const { agent } = rig('idle', 'linux', h.client);
    h.onSubmit(() => h.client.status.set('abcd1234', { state: 'working' }));
    expect(await agent.deliver(lead, '/compact 요약만', {})).toBe('typed');
    expect(h.writes).toEqual([paste('/compact 요약만'), '\r']);
    expect(await agent.held(agent.live()[0])).toBe(false);
  });

  /** The messenger over a picker host, wired as Engine.held and Engine.deliver do (the provider's own answers). */
  function messengerOver(h: ReturnType<typeof pickerHost>, status = 'idle', retryMs = 40) {
    const { agent, home, submit } = rig(status, 'linux', h.client);
    h.onSubmit(submit);
    const transcript = transcriptPath('/work/alpha', 's-1', home);
    const engine: MessengerEngine = {
      names: () => ['alpha'],
      sessionOf: () => ({ id: 'abcd1234', status, transcript }),
      renewing: () => false,
      held: () => agent.held(agent.live()[0]),
      deliver: (_name, text, o) =>
        agent.deliver(lead, text, {
          ...(o.messageId && { messageId: o.messageId }),
          ...(o.now && { now: true }),
          ...(o.force && { force: true }),
        }),
    };
    const typist = vi.fn(() => Promise.resolve('failed' as const));
    const m = new Messenger({
      home,
      engine,
      typist: { type: typist },
      events: new EngineEvents(eventsPath(home)),
      timing: { tickMs: 20, retryMs },
      log: () => undefined,
    });
    m.start();
    const send = (text: string) => m.send({ to: 'alpha', text, ifIdle: false, from: null, source: 'messenger:mac', ...(text.startsWith('/') && { raw: true }) });
    /** Nothing went wrong on the way: no lost or stuck event, nothing filed to the inbox, the Typist unused. */
    const clean = () => {
      const events = fs.readFileSync(eventsPath(home), 'utf-8').split('\n').filter(Boolean).map((l) => (JSON.parse(l) as { type: string }).type);
      expect(events.filter((t) => t === 'send_lost' || t === 'send_stuck')).toEqual([]);
      expect(fs.existsSync(path.join(m.inboxDir, 'alpha'))).toBe(false);
      expect(typist).not.toHaveBeenCalled();
    };
    return { m, send, clean, transcript };
  }
  const BOSS = (body: string) => new RegExp(`^\\[사장 · 메신저 · [^\\n]+\\] ⟨m:[a-z2-7]{8}⟩\\n${body}$`);
  const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it('the messenger over it: a message sent while a picker is up is held and shown as waiting on the terminal, never lost; it goes in once the picker is closed', async () => {
    const h = pickerHost();
    const { m, send, clean } = messengerOver(h);
    try {
      h.open('picker-model');
      expect(await send('모델은 그대로 두자')).toMatchObject({ ok: true, delivered: 'queued' });
      await pause(200); // several retry pauses: asked again each time
      expect(h.writes).toEqual([]);
      // What the office publishes for the contact (held): the app says so and offers the terminal.
      expect(m.held('alpha')).toBe(true);
      expect(m.queuedFor('alpha')).toEqual([expect.objectContaining({ text: '모델은 그대로 두자' })]);
      expect(m.queuedFor('alpha')[0].failed).toBeUndefined();
      h.close(); // the owner pressed Esc in the terminal view
      await vi.waitFor(() => expect(m.queuedFor('alpha')).toEqual([]), { timeout: 3_000 });
      expect(h.submitted).toEqual([expect.stringMatching(BOSS('모델은 그대로 두자'))]);
      expect(h.intoPicker).toEqual([]);
      expect(m.held('alpha')).toBe(false);
      clean();
    } finally {
      m.dispose();
    }
  });

  it("the messenger's own /model: entered once, reported as a picker open (the app offers the terminal), never typed again; what follows waits for it to close", async () => {
    const h = pickerHost();
    const { m, send, clean } = messengerOver(h);
    try {
      // The command went in: delivered, and the result says the session now shows a picker.
      expect(await send('/model')).toMatchObject({ ok: true, delivered: 'pane', screen: 'picker' });
      expect(m.queuedFor('alpha')).toEqual([]);
      expect(h.writes).toEqual([paste('/model'), '\r']);
      expect(await send('그대로 둬')).toMatchObject({ ok: true, delivered: 'queued' });
      await pause(200);
      expect(h.writes).toHaveLength(2);
      expect(m.held('alpha')).toBe(true);
      h.close();
      await vi.waitFor(() => expect(m.queuedFor('alpha')).toEqual([]), { timeout: 3_000 });
      // The picker closed brings no second /model: the command was entered once, the message once.
      expect(h.writes.filter((w) => w.includes('/model'))).toEqual([paste('/model')]);
      expect(h.submitted).toEqual([expect.stringMatching(BOSS('그대로 둬'))]);
      expect(h.intoPicker).toEqual([]);
      clean();
    } finally {
      m.dispose();
    }
  });

  it("T-141: the messenger's own /model to a Lead in the middle of a turn: the sheet's picker result, and the next message held until the picker closes", async () => {
    const h = pickerHost({ turn: true });
    const { m, send, clean, transcript } = messengerOver(h, 'busy');
    h.client.status.set('abcd1234', { state: 'working' });
    // The turn's last record a text block a while ago (it thinks on): the messenger takes the command now.
    const said = { type: 'assistant', uuid: 'a-1', timestamp: new Date(Date.now() - 60_000).toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: 'Looking.' }] } };
    fs.appendFileSync(transcript, `${JSON.stringify(said)}\n`);
    try {
      expect(await send('/model')).toMatchObject({ ok: true, delivered: 'pane', screen: 'picker' });
      expect(m.held('alpha')).toBe(true);
      expect(await send('그대로 둬')).toMatchObject({ ok: true, delivered: 'queued' });
      await pause(200);
      expect(h.writes).toEqual([paste('/model'), '\r']);
      h.close();
      await vi.waitFor(() => expect(m.queuedFor('alpha')).toEqual([]), { timeout: 3_000 });
      expect(h.submitted).toEqual([expect.stringMatching(BOSS('그대로 둬'))]);
      expect(h.intoPicker).toEqual([]);
      clean();
    } finally {
      m.dispose();
    }
  });

  it('T-141: a /model queued while the turn was not over, typed by the tick, opens a picker: the contact shows held until it closes', async () => {
    const h = pickerHost({ turn: true });
    const { m, send, clean, transcript } = messengerOver(h, 'busy');
    h.client.status.set('abcd1234', { state: 'working' });
    try {
      expect(await send('/model')).toMatchObject({ ok: true, delivered: 'queued' });
      expect(h.writes).toEqual([]);
      // The turn's text a while ago: the tick takes the command in the running turn.
      const said = { type: 'assistant', uuid: 'a-2', timestamp: new Date(Date.now() - 60_000).toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: 'Looking.' }] } };
      fs.appendFileSync(transcript, `${JSON.stringify(said)}\n`);
      await vi.waitFor(() => expect(m.queuedFor('alpha')).toEqual([]), { timeout: 3_000 });
      expect(h.writes).toEqual([paste('/model'), '\r']);
      expect(m.held('alpha')).toBe(true);
      // The app has no send result for a command the tick typed: the contact says it is a picker.
      expect(m.pickerUp('alpha')).toBe(true);
      h.close();
      await vi.waitFor(() => expect(m.held('alpha')).toBe(false), { timeout: 3_000 });
      expect(m.pickerUp('alpha')).toBe(false);
      expect(h.intoPicker).toEqual([]);
      clean();
    } finally {
      m.dispose();
    }
  });

  it("T-141: a message held behind the messenger's own picker goes in at the next tick once it closes, not after the held pause", async () => {
    const h = pickerHost();
    const { m, send, clean } = messengerOver(h, 'idle', 60_000);
    try {
      expect(await send('/model')).toMatchObject({ ok: true, delivered: 'pane', screen: 'picker' });
      expect(await send('그대로 둬')).toMatchObject({ ok: true, delivered: 'queued' });
      await pause(100);
      expect(h.writes).toHaveLength(2);
      h.close();
      await vi.waitFor(() => expect(m.queuedFor('alpha')).toEqual([]), { timeout: 3_000 });
      expect(m.held('alpha')).toBe(false);
      expect(h.submitted).toEqual([expect.stringMatching(BOSS('그대로 둬'))]);
      clean();
    } finally {
      m.dispose();
    }
  });

  it("the messenger's own /model with nothing behind it: the contact shows held while the picker is up, and not once it is closed", async () => {
    const h = pickerHost();
    const { m, send, clean } = messengerOver(h);
    try {
      expect(await send('/model')).toMatchObject({ ok: true, delivered: 'pane', screen: 'picker' });
      // The app's picker notice goes when this does: nothing is queued, so only a look can tell.
      expect(m.held('alpha')).toBe(true);
      await pause(100);
      expect(m.held('alpha')).toBe(true);
      h.close();
      await vi.waitFor(() => expect(m.held('alpha')).toBe(false), { timeout: 3_000 });
      expect(h.writes).toEqual([paste('/model'), '\r']);
      clean();
    } finally {
      m.dispose();
    }
  });

  it('지금 보내기 does not push a held message into a picker (its Enter would pick a row): it stays queued until the picker is closed', async () => {
    const h = pickerHost();
    const { m, send, clean } = messengerOver(h);
    try {
      h.open('dialog-config-list');
      const sent = await send('설정은 건드리지 마');
      expect(sent).toMatchObject({ ok: true, delivered: 'queued' });
      const id = (sent as { id: string }).id;
      await pause(100);
      expect(m.promote('alpha', id)).toMatchObject({ ok: true });
      await pause(200);
      expect(h.writes).toEqual([]);
      expect(m.queuedFor('alpha')).toEqual([expect.objectContaining({ text: '설정은 건드리지 마' })]);
      h.close();
      await vi.waitFor(() => expect(m.queuedFor('alpha')).toEqual([]), { timeout: 3_000 });
      expect(h.submitted).toEqual([expect.stringMatching(BOSS('설정은 건드리지 마'))]);
      expect(h.intoPicker).toEqual([]);
      clean();
    } finally {
      m.dispose();
    }
  });

  it('the owner can take back a message held behind a picker: cancelled, it is never typed, not even once the picker is closed', async () => {
    const h = pickerHost();
    const { m, send } = messengerOver(h);
    try {
      h.open('picker-model');
      const sent = await send('취소할 말');
      const id = (sent as { id: string }).id;
      await pause(100);
      expect(m.held('alpha')).toBe(true);
      expect(m.cancel('alpha', id)).toMatchObject({ ok: true });
      h.close();
      await pause(200);
      expect(h.writes).toEqual([]);
      expect(h.submitted).toEqual([]);
      expect(h.intoPicker).toEqual([]);
    } finally {
      m.dispose();
    }
  });
});

describe('claude-pty on Windows and macOS (TERM-P2)', () => {
  it("waits for ConPTY's slower paste ingest before Enter on Windows (Orca: 50 ms + 64 B/ms there, 4 KB/ms elsewhere)", async () => {
    const text = 'x'.repeat(6_400); // 100 ms of ConPTY ingest, under 2 ms elsewhere
    const gap = async (platform: NodeJS.Platform) => {
      const { agent, host } = rig('idle', platform);
      host.react((d) => {
        if (d === '\r') host.status.set('abcd1234', { state: 'working' });
      });
      expect(await agent.deliver(lead, text, {})).toBe('typed');
      return host.writes[1].at - host.writes[0].at;
    };
    expect(await gap('win32')).toBeGreaterThanOrEqual(145);
    expect(await gap('darwin')).toBeLessThan(140);
  });

  it('any install starts (a .cmd launcher too); every start names its conversation for the join (--session-id, or the resumed id)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agty-win-'));
    homes.push(dir);
    const o = { home: dir, env: {}, systemdRun: null, agtyBin: null, hostScript: '/x/agty-ptyhost.js', log: () => undefined, platform: 'win32' as const };
    for (const f of ['claude.exe', 'claude.cmd']) fs.writeFileSync(path.join(dir, f), '');
    for (const f of ['claude.exe', 'claude.cmd']) expect(new ClaudePtyAgent({ ...o, claudePath: path.join(dir, f) }).ready()).toBeNull();
    const host = fakeHost();
    const agent = new ClaudePtyAgent({ ...o, claudePath: path.join(dir, 'claude.cmd'), client: host.client });
    const token = () => null;
    expect(await agent.start(lead, { token })).toEqual(expect.objectContaining({ ok: true }));
    expect(await agent.start(lead, { resume: 's-old', token })).toEqual(expect.objectContaining({ ok: true }));
    const [fresh, resumed] = host.spawns;
    const id = fresh.args[fresh.args.indexOf('--session-id') + 1];
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(fresh.args[0]).toBe('-n'); // Claude reads its flags anywhere; -n first as before
    expect(fresh.meta).toEqual({ assignment: 'a_lead', session: id });
    expect(resumed.args).not.toContain('--session-id');
    expect(resumed.meta).toEqual({ assignment: 'a_lead', session: 's-old' });
  });

  it('a host that ended with its agents (Windows: the Task Scheduler task) is logged once; its terminals count as gone', () => {
    for (const platform of ['win32', 'linux'] as const) {
      const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agty-gone-'));
      homes.push(home);
      fs.mkdirSync(ptyhostPaths(home).dir, { recursive: true });
      // A pid that cannot be alive (above Linux's pid_max) left in the list by a killed host.
      const dead = 2 ** 22 + 1;
      fs.writeFileSync(
        ptyhostPaths(home).terminals,
        JSON.stringify([{ id: 'dead0001', pid: dead, cwd: '/w', startedAt: 1, meta: { assignment: 'a_lead' } }]),
      );
      const host = fakeHost();
      (host.client as unknown as { connected: boolean }).connected = false;
      const logs: string[] = [];
      const agent = new ClaudePtyAgent({
        claudePath: '/usr/bin/claude', home, env: {}, systemdRun: null, agtyBin: null,
        hostScript: '/x/agty-ptyhost.js', log: (l) => logs.push(l), client: host.client, platform,
      });
      expect(agent.live()).toEqual([]);
      expect(agent.terminals()).toEqual([]);
      expect(logs).toHaveLength(1);
      expect(logs[0]).toMatch(/--resume/);
      if (platform === 'win32') expect(logs[0]).toMatch(/Task Scheduler/);
      else expect(logs[0]).not.toMatch(/Task Scheduler/);
    }
  });
});

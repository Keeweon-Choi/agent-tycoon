import { spawn, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { koText } from '../../../../core/src/agent-tycoon/serverText.js';
import type {
  EngineAction,
  EngineActionKind,
  EngineActionResult,
} from '../../../../core/src/messages.js';
import { configDirectory } from '../configPath.js';
import { transcriptPath } from '../providers/claudeProvider.js';
import type { AgentEntry, World } from '../providers/types.js';
import { ENTRY_DEFAULTS } from '../providers/types.js';
import { engineCalls, killFakeSessions, makeEngineHome, removeTestHome, REPO_ROOT } from '../testHome.js';
import { waitFor } from '../waitKit.js';
import {
  claudeCommand,
  printedId,
  startArgs,
  statusLineCommand,
  TRUST_NEEDED,
} from './agents/claude/claude.js';
import { readLiveSessions } from './agents/claude/sessions.js';
import type { AgentProvider } from './agents/types.js';
import type { EngineOptions } from './engine.js';
import { Engine, engineOn, nudgeText } from './engine.js';
import { parseEngineAction } from './engineAction.js';
import { EngineEvents, eventsPath } from './events.js';
import { Messenger } from './messenger.js';
import type { ProjectRecord } from './registry.js';
import { loadRegistry, PROJECT_ID_RE, registryPath, saveRegistry } from './registry.js';
import { readRenewHistory } from './renewals.js';
import { AGTY_BIN_DIR, agtyBinPath, cleanEnv, findSystemdRun } from './sessionEnv.js';

const FAST = {
  pollMs: 20,
  appearMs: 30_000, // only the longest a start waits for its session: it is over the moment the session shows
  goneMs: 30_000,
  reviveGapMs: 150,
  safetyMs: 60_000,
  debounceMs: 50,
  watchMs: 0,
};
// What the daemon's own environment may hold when it was started from a session.
const DIRTY = {
  CLAUDECODE: '1',
  CLAUDE_PID: '4174',
  CLAUDE_EFFORT: 'max',
  OFFICE_START: '1',
  TMUX: 't',
};
const SESSION_VAR = /^(CLAUDE)|^TMUX/;

// Every test starts real fake-claude processes (a `--bg` start, a kill, a revive each spawn one), and
// the watch tests wait for several in a row; on a starved CPU (the deploy gate: two nice'd cores)
// that outlasts the 10 s default while nothing is wrong. The waits end as soon as their state holds.
vi.setConfig({ testTimeout: 90_000 });

let cleanup: Array<() => void> = [];
afterEach(() => {
  for (const c of cleanup.reverse()) c();
  cleanup = [];
});

function setup(
  opts: {
    readOnly?: boolean;
    projects?: ProjectRecord[];
    binDir?: string;
    extra?: Partial<EngineOptions>;
  } = {},
) {
  const { home, claudePath } = makeEngineHome();
  if (opts.projects) saveRegistry(registryPath(home), opts.projects);
  const logs: string[] = [];
  const make = () =>
    new Engine({
      claudePath,
      home,
      readOnly: opts.readOnly ?? false,
      systemdRun: null,
      log: (l) => logs.push(l),
      timing: FAST,
      env: { ...process.env, ...DIRTY },
      binDir: opts.binDir ?? null,
      ...opts.extra,
    });
  const engines: Engine[] = [];
  const boot = () => {
    const e = make();
    engines.push(e);
    e.start();
    return e;
  };
  cleanup.push(() => {
    for (const e of engines) e.dispose();
    killFakeSessions(home);
    // A fake session can still write one last job file while it exits (ENOTEMPTY under load): the shared retry.
    removeTestHome(home);
  });
  let n = 0;
  const act = (
    engine: Engine,
    action: EngineActionKind,
    name: string,
    fields: Partial<EngineAction> = {},
    privileged = true,
  ): Promise<EngineActionResult> =>
    engine.run(
      { type: 'engineAction', requestId: `r${++n}`, action, name, ...fields },
      privileged,
      'linux',
    );
  const folder = (name: string) => {
    const d = path.join(home, 'work', name);
    fs.mkdirSync(d, { recursive: true });
    return d;
  };
  const project = (engine: Engine, name: string) =>
    engine.state().projects.find((p) => p.name === name);
  /** Claude writes a transcript once the conversation has a message. */
  const transcript = (cwd: string, sessionId: string) => {
    const t = transcriptPath(cwd, sessionId, home);
    fs.mkdirSync(path.dirname(t), { recursive: true });
    fs.writeFileSync(t, '{}\n');
  };
  const fake = (args: string[], cwd = home) =>
    spawnSync(claudePath, args, { cwd, env: { ...process.env, HOME: home }, encoding: 'utf-8' });
  const bgCalls = () => engineCalls(home).filter((c) => c.argv[0] === '--bg');
  return { home, boot, act, folder, project, transcript, fake, logs, bgCalls };
}

/** A live process for a hand-written session file, killed after the test. */
function liveProcess(env?: NodeJS.ProcessEnv): number {
  const child = spawn('sleep', ['300'], { stdio: 'ignore', env });
  cleanup.push(() => child.kill('SIGKILL'));
  return child.pid!;
}

/** /proc start time; none off Linux, where liveness is the pid alone (claudeProvider.processAlive). */
function procStart(pid: number): string | undefined {
  if (process.platform !== 'linux') return undefined;
  const s = fs.readFileSync(`/proc/${pid}/stat`, 'utf-8');
  return s.slice(s.lastIndexOf(')') + 2).split(' ')[19];
}

describe('engine pieces', () => {
  it('argv: the chosen options, nothing by default; a woken job gets --resume alone', () => {
    const p: ProjectRecord = {
      projectId: 'p_abcdefghij',
      name: 'alpha',
      folder: '/w/alpha',
      wantRunning: false,
    };
    expect(startArgs(p)).toEqual(['--bg', '-n', 'alpha']);
    expect(
      startArgs(
        {
          ...p,
          rulesFile: '/r/rules.md',
          model: 'm-1',
          permissionMode: 'plan',
          effort: 'high',
          remoteControl: true,
          title: 'alpha-orchestrator',
        },
        'sid-1',
      ),
    ).toEqual([
      '--bg',
      '-n',
      'alpha-orchestrator',
      '--resume',
      'sid-1',
      '--append-system-prompt-file',
      '/r/rules.md',
      '--model',
      'm-1',
      '--permission-mode',
      'plan',
      '--effort',
      'high',
      '--remote-control',
      'alpha-orchestrator',
    ]);
    expect(startArgs({ ...p, model: 'm-1' }, 'sid-1', true)).toEqual(['--bg', '--resume', 'sid-1']);
  });

  it("argv leaves the user's own skills, hooks, plugins and MCP servers in place (10-24 02:31)", () => {
    const p: ProjectRecord = { projectId: 'p_abcdefghij', name: 'alpha', folder: '/w/alpha', wantRunning: false };
    const args = startArgs(p, undefined, false, '/x/agent-tycoon', '/usr/bin', 't'.repeat(43), '/h/mcp.json');
    // Flags that would narrow what a normal `claude` loads from the user's and the project's settings.
    for (const flag of ['--strict-mcp-config', '--setting-sources', '--disallowedTools', '--tools'])
      expect(args).not.toContain(flag);
    // C5a: our MCP adapter is added beside the user's own servers, not instead of them.
    expect(args.slice(args.indexOf('--mcp-config'), args.indexOf('--mcp-config') + 2)).toEqual([
      '--mcp-config',
      '/h/mcp.json',
    ]);
    // Our --settings only adds session-scoped keys: no hooks, permissions, plugins or MCP of our own.
    const settings = JSON.parse(args[args.indexOf('--settings') + 1]) as Record<string, unknown>;
    expect(Object.keys(settings).sort()).toEqual(['env', 'promptSuggestionEnabled', 'statusLine', 'worktree']);
  });

  it('claude runs in its own systemd user scope, or in a new session without one', () => {
    expect(claudeCommand('/c/claude', ['stop', 'ab12'], '/usr/bin/systemd-run')).toEqual({
      file: '/usr/bin/systemd-run',
      args: ['--user', '--scope', '--collect', '--quiet', '--', '/c/claude', 'stop', 'ab12'],
      detached: false,
    });
    expect(claudeCommand('/c/claude', ['stop', 'ab12'], null)).toEqual({
      file: '/c/claude',
      args: ['stop', 'ab12'],
      detached: true,
    });
    // systemd-run only with a running user manager (its private socket) on Linux.
    const { home } = setup();
    const run = path.join(home, 'xdg');
    fs.mkdirSync(path.join(run, 'systemd'), { recursive: true });
    const bin = path.join(home, 'sbin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'systemd-run'), '#!/bin/sh\n', { mode: 0o755 });
    const env = { XDG_RUNTIME_DIR: run, PATH: bin };
    expect(findSystemdRun(env, 'linux')).toBeNull();
    fs.writeFileSync(path.join(run, 'systemd', 'private'), '');
    expect(findSystemdRun(env, 'linux')).toBe(path.join(bin, 'systemd-run'));
    expect(findSystemdRun(env, 'darwin')).toBeNull();
    expect(findSystemdRun({ PATH: bin }, 'linux')).toBeNull();
  });

  it('a clean environment: the user’s, never a session’s', () => {
    const env = cleanEnv(
      {
        HOME: '/x',
        PATH: '/bin',
        LANG: 'C.UTF-8',
        LC_ALL: 'C',
        USER: 'u',
        SHELL: '/bin/bash',
        TERM: 'xterm',
        XDG_RUNTIME_DIR: '/run/user/1',
        CLAUDE_CODE_MESSAGING_TOKEN: 'secret',
        ...DIRTY,
      },
      '/home/t',
      'linux',
      null,
    );
    expect(Object.keys(env).sort()).toEqual([
      'HOME',
      'LANG',
      'LC_ALL',
      'PATH',
      'SHELL',
      'TERM',
      'USER',
      'XDG_RUNTIME_DIR',
    ]);
    expect(env.HOME).toBe('/home/t');
    expect(
      cleanEnv(
        {
          Path: 'C:\\b',
          SystemRoot: 'C:\\W',
          LOCALAPPDATA: 'C:\\u\\AppData\\Local',
          PSModulePath: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules',
          PROCESSOR_ARCHITECTURE: 'AMD64',
          CLAUDE_PID: '1',
          AGTY_SECRET: 'daemon-only',
        },
        'C:\\u',
        'win32',
        null,
        undefined,
        () => ({
          Path: 'C:\\Windows\\System32;C:\\Users\\사용자\\bin',
          JAVA_HOME: 'C:\\Java\\user',
          SHARED: 'user',
          KOREAN_HOME: 'C:\\Users\\사용자\\tools',
          home: 'C:\\registry-home',
        }),
      ),
    ).toEqual({
      Path: 'C:\\Windows\\System32;C:\\Users\\사용자\\bin',
      SystemRoot: 'C:\\W',
      LOCALAPPDATA: 'C:\\u\\AppData\\Local',
      PSModulePath: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules',
      PROCESSOR_ARCHITECTURE: 'AMD64',
      JAVA_HOME: 'C:\\Java\\user',
      SHARED: 'user',
      KOREAN_HOME: 'C:\\Users\\사용자\\tools',
      HOME: 'C:\\u',
    });
  });

  it('T-0019: AGTY_BIN and the agent-tycoon bin folder first on PATH, whatever the shell config', () => {
    const env = cleanEnv(
      { PATH: '/usr/bin:/bin', CLAUDECODE: '1' },
      '/home/t',
      'linux',
      '/r/agent-tycoon/bin',
      '/opt/node/bin',
    );
    expect(env.AGTY_BIN).toBe('/r/agent-tycoon/bin/agty');
    // ENV-1: the daemon's Node last, for the `#!/usr/bin/env node` CLI on a machine without one.
    expect(env.PATH).toBe('/r/agent-tycoon/bin:/usr/bin:/bin:/opt/node/bin');
    expect(env.CLAUDECODE).toBeUndefined();
    expect(cleanEnv({}, '/home/t', 'linux', '/r/agent-tycoon/bin', '/usr/bin').PATH).toBe(
      '/r/agent-tycoon/bin:/usr/bin',
    );
    expect(
      cleanEnv({ PATH: '/usr/bin' }, '/home/t', 'linux', '/r/agent-tycoon/bin', '/usr/bin').PATH,
    ).toBe('/r/agent-tycoon/bin:/usr/bin');
    // The session's own values beat the registry's (a machine's USERNAME is SYSTEM); PATH is the registry's.
    const session = cleanEnv(
      { USERNAME: 'Ada', Path: 'C:\\daemon' },
      'C:\\u',
      'win32',
      null,
      undefined,
      () => ({ USERNAME: 'SYSTEM', Path: 'C:\\Windows;C:\\Users\\Ada\\bin', JAVA_HOME: 'C:\\Java' }),
    );
    expect(session.USERNAME).toBe('Ada');
    expect(session.Path).toBe('C:\\Windows;C:\\Users\\Ada\\bin');
    expect(session.JAVA_HOME).toBe('C:\\Java');
    // Windows keeps its own spelling of Path; the CLI is the .cmd next to the script.
    const win = cleanEnv(
      { Path: 'C:\\b' },
      'C:\\u',
      'win32',
      'C:\\r\\agent-tycoon\\bin',
      'C:\\b',
      () => ({
        Path: 'C:\\Windows\\System32;C:\\Users\\사용자\\bin',
        agty_bin: 'C:\\registry\\agty.cmd',
      }),
    );
    expect(win.Path).toBe('C:\\r\\agent-tycoon\\bin;C:\\Windows\\System32;C:\\Users\\사용자\\bin;C:\\b');
    expect(win.AGTY_BIN).toMatch(/agty\.cmd$/);
    expect(win.agty_bin).toBeUndefined();
    // This checkout's CLI, found from the module (dist/ or the source tree).
    expect(AGTY_BIN_DIR).toBe(path.join(REPO_ROOT, 'agent-tycoon', 'bin'));
    expect(fs.existsSync(agtyBinPath(AGTY_BIN_DIR!, 'linux'))).toBe(true);
  });

  it('T-0019: AGTY_BIN reaches a new session through --settings env (not PATH); a woken job keeps its own', () => {
    const p: ProjectRecord = {
      projectId: 'p_abcdefghij',
      name: 'alpha',
      folder: '/w/alpha',
      wantRunning: false,
    };
    expect(startArgs(p, undefined, false, '/r/agent-tycoon/bin/agty')).toEqual([
      '--bg',
      '-n',
      'alpha',
      '--settings',
      JSON.stringify({
        env: { AGTY_BIN: '/r/agent-tycoon/bin/agty' },
        worktree: { bgIsolation: 'none' },
        statusLine: { type: 'command', command: statusLineCommand('/r/agent-tycoon/bin/agty') },
        // Undimmed on a Windows 10 ConPTY, a suggestion reads as a draft and holds messages (10-28).
        promptSuggestionEnabled: false,
      }),
    ]);
    expect(startArgs(p, 'sid', true, '/r/agent-tycoon/bin/agty')).toEqual(['--bg', '--resume', 'sid']);
  });

  it('ENV-2: the status line is our Node on agty-statusline.js beside the CLI, quoted', () => {
    expect(statusLineCommand('/r a/agent-tycoon/bin/agty', '/n/node')).toBe(
      '"/n/node" "/r a/agent-tycoon/bin/agty-statusline.js"',
    );
    expect(fs.existsSync(path.join(AGTY_BIN_DIR!, 'agty-statusline.js'))).toBe(true);
  });

  it('parses only well-formed engineActions', () => {
    const ok = { type: 'engineAction', requestId: 'r1', action: 'add', name: 'alpha' };
    expect(parseEngineAction({ ...ok, folder: '/w', remoteControl: true, mkdir: true })).toEqual({
      ...ok,
      folder: '/w',
      remoteControl: true,
      mkdir: true,
    });
    expect(parseEngineAction({ ...ok, extra: 1 })).toEqual(ok);
    for (const bad of [
      { ...ok, requestId: '' },
      { ...ok, requestId: 'x'.repeat(129) },
      { ...ok, action: 'rm' },
      { ...ok, name: 3 },
      { ...ok, folder: ['/w'] },
      { ...ok, mkdir: 'yes' },
    ])
      expect(parseEngineAction(bad)).toBeNull();
  });

  it('the printed id, with or without colours', () => {
    expect(
      printedId('backgrounded \u00b7 \x1b[36m1a2b3c4d\x1b[39m \u00b7 alpha\n  claude agents'),
    ).toBe('1a2b3c4d');
    expect(printedId('nothing')).toBeNull();
    expect(engineOn('auto')).toBe(true);
    expect(engineOn('on')).toBe(true);
    expect(engineOn('off')).toBe(false);
  });
});

describe('engine with the fake claude', () => {
  it('registry: refuses bad names, folders, rules files and options before writing', async () => {
    const { home, boot, act, folder } = setup();
    const e = boot();
    const f = folder('alpha');
    expect((await act(e, 'add', '-rf', { folder: f })).error).toMatch(/^이름은/);
    expect((await act(e, 'add', 'a b', { folder: f })).ok).toBe(false);
    expect((await act(e, 'add', 'x'.repeat(42), { folder: f })).ok).toBe(false);
    expect((await act(e, 'add', 'alpha', { folder: 'work/alpha' })).error).toMatch(
      /^폴더는 \/ 나 ~\//,
    );
    expect(await act(e, 'add', 'alpha', { folder: path.join(home, 'none') })).toMatchObject({
      ok: false,
      error: '폴더가 없어요',
      folderMissing: true,
    });
    expect((await act(e, 'add', 'alpha', { folder: f, rulesFile: '/nope.md' })).error).toBe(
      '규칙 파일을 읽을 수 없어요',
    );
    expect((await act(e, 'add', 'alpha', { folder: f, model: '--dangerous' })).error).toBe(
      '모델 이름이 올바르지 않아요',
    );
    expect((await act(e, 'add', 'alpha', { folder: f, title: '-x' })).ok).toBe(false);
    expect((await act(e, 'add', 'alpha', { folder: f, permissionMode: 'a b' })).ok).toBe(false);
    expect((await act(e, 'add', 'alpha', { folder: f, effort: '--max' })).ok).toBe(false);
    expect((await act(e, 'add', 'alpha', { folder: f, room: '\u0007' })).ok).toBe(false);
    // mkdir never climbs out with a dot segment, however it is written (T-0035's 새 폴더).
    for (const up of [`${home}/a/../../escape`, '~/../escape', `${home}/..`])
      expect((await act(e, 'add', 'alpha', { folder: up, mkdir: true })).ok).toBe(false);
    expect(fs.existsSync(path.join(home, '..', 'escape'))).toBe(false);
    expect(fs.existsSync(registryPath(home))).toBe(false);
    expect(fs.existsSync(path.join(home, 'none'))).toBe(false);

    // The user agreed to create the folder; ~ is the home; options are kept as given.
    const rules = path.join(home, 'rules.md');
    fs.writeFileSync(rules, 'be brief');
    expect(
      await act(e, 'add', '한글-proj.1', {
        folder: '~/work/new',
        mkdir: true,
        room: '연구실',
        rulesFile: rules,
        model: 'some-model',
        remoteControl: true,
      }),
    ).toMatchObject({ ok: true });
    expect(fs.statSync(path.join(home, 'work/new')).isDirectory()).toBe(true);
    expect(loadRegistry(registryPath(home))).toMatchObject({
      broken: null,
      migrated: false,
      projects: [
        {
          name: '한글-proj.1',
          folder: path.join(home, 'work/new'),
          room: '연구실',
          rulesFile: rules,
          model: 'some-model',
          remoteControl: true,
          wantRunning: false,
        },
      ],
    });
    expect(loadRegistry(registryPath(home)).projects[0].projectId).toMatch(PROJECT_ID_RE);
    expect(fs.statSync(registryPath(home)).mode & 0o777).toBe(0o600);
    expect((await act(e, 'add', '한글-proj.1', { folder: f })).error).toBe('이미 있는 이름이에요');
    expect(e.state().projects[0]).toMatchObject({
      room: '연구실',
      live: false,
      model: 'some-model',
    });
    expect(engineCalls(home)).toEqual([]); // nothing ran claude
  });

  it('a projects.json it cannot read is never rewritten', async () => {
    const { home, boot, act, folder } = setup();
    const file = registryPath(home);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const bad = JSON.stringify([
      { name: 'ok', folder: folder('ok'), wantRunning: true },
      { name: '-x', folder: '/w', wantRunning: false },
    ]);
    fs.writeFileSync(file, bad);
    const e = boot();
    expect(e.state().projects.map((p) => p.name)).toEqual(['ok']);
    expect(e.state().warnings?.[0]).toMatch(/읽지 못해 바꿀 수 없어요/);
    expect((await act(e, 'add', 'beta', { folder: folder('beta') })).error).toBe(
      '프로젝트 목록 파일을 읽지 못해 바꿀 수 없어요',
    );
    expect(fs.readFileSync(file, 'utf-8')).toBe(bad);
    expect(engineCalls(home)).toEqual([]); // and no revive either
  });

  it('migrates a legacy registry once, retaining its bytes and ids across restarts', () => {
    const { home, boot, folder, logs } = setup();
    const file = registryPath(home);
    const legacy = `${JSON.stringify([
      { name: 'alpha', folder: folder('alpha'), wantRunning: false, room: 'room' },
    ])}\n`;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, legacy);

    const first = boot();
    expect(first.hostId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    const id = loadRegistry(file).projects[0].projectId;
    expect(id).toMatch(PROJECT_ID_RE);
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toMatchObject({
      v: 2,
      projects: [{ projectId: id, name: 'alpha', folder: folder('alpha'), room: 'room' }],
    });
    expect(fs.readFileSync(`${file}.v0`, 'utf8')).toBe(legacy);
    expect(logs.some((line) => line.includes('projects.json: migrated to v1'))).toBe(true);

    boot();
    expect(loadRegistry(file).projects[0].projectId).toBe(id);
    expect(fs.readFileSync(`${file}.v0`, 'utf8')).toBe(legacy);
  });

  it('a read-only engine migrates (it writes its own bookkeeping)', () => {
    const { home, boot, folder } = setup({ readOnly: true });
    const file = registryPath(home);
    const legacy = `${JSON.stringify([{ name: 'alpha', folder: folder('alpha'), wantRunning: false }])}\n`;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, legacy);
    boot();
    expect(fs.readFileSync(`${file}.v0`, 'utf8')).toBe(legacy);
    expect(loadRegistry(file)).toMatchObject({ broken: null, version: 2 });
  });

  it('never rewrites a registry written by a future version', () => {
    const { home, boot } = setup();
    const file = registryPath(home);
    const bytes = '{"v":2,"projects":[]}\n';
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes);

    boot();

    expect(fs.readFileSync(file, 'utf8')).toBe(bytes);
  });

  it('keeps a project id on edit and gives a new project another id', async () => {
    const { home, boot, act, folder } = setup();
    const engine = boot();
    await act(engine, 'add', 'alpha', { folder: folder('alpha') });
    const alphaId = loadRegistry(registryPath(home)).projects[0].projectId;
    await act(engine, 'edit', 'alpha', { room: 'changed' });
    await act(engine, 'add', 'gamma', { folder: folder('gamma') });

    const stored = loadRegistry(registryPath(home)).projects;
    expect(stored.find((p) => p.name === 'alpha')!.projectId).toBe(alphaId);
    expect(stored.find((p) => p.name === 'gamma')!.projectId).not.toBe(alphaId);
  });

  it('an office add starts its new orchestrator, while a CLI add leaves it off', async () => {
    const { boot, folder, project, bgCalls } = setup();
    const e = boot();

    expect(
      await e.run(
        { type: 'engineAction', requestId: 'office-add', action: 'add', name: 'office', folder: folder('office') },
        true,
        'web',
        true,
      ),
    ).toMatchObject({ ok: true, action: 'add', name: 'office', bgId: expect.any(String) });
    expect(project(e, 'office')).toMatchObject({ live: true, wantRunning: true });
    expect(bgCalls()).toHaveLength(1);

    expect(
      await e.run(
        { type: 'engineAction', requestId: 'cli-add', action: 'add', name: 'cli', folder: folder('cli') },
        true,
        'cli',
      ),
    ).toMatchObject({ ok: true, action: 'add', name: 'cli' });
    expect(project(e, 'cli')).toMatchObject({ live: false, wantRunning: false });
    expect(bgCalls()).toHaveLength(1);
  });

  it('a messenger message starts an off orchestrator once and delivers its inbox', async () => {
    let messenger: Messenger | undefined;
    const typed: string[] = [];
    const r = setup({
      extra: { started: (name) => messenger?.deliverInbox(name) },
    });
    const e = r.boot();
    await r.act(e, 'add', 'alpha', { folder: r.folder('alpha') });
    messenger = new Messenger({
      home: r.home,
      engine: e,
      typist: { type: (_id, text) => (typed.push(text), Promise.resolve('typed')) },
      events: new EngineEvents(eventsPath(r.home)),
      timing: { tickMs: 20, retryMs: 50, ifIdleMs: 10 * 60_000, quietMs: 5_000 },
      log: () => undefined,
    });
    messenger.start();
    cleanup.push(() => messenger?.dispose());

    const first = messenger.send({ to: 'alpha', text: 'first', from: null, source: 'cli', ifIdle: false });
    const second = messenger.send({ to: 'alpha', text: 'second', from: null, source: 'cli', ifIdle: false });
    await expect(first).resolves.toMatchObject({ ok: true, delivered: 'inbox', reason: 'off' });
    await expect(second).resolves.toMatchObject({ ok: true, delivered: 'inbox', reason: 'off' });
    await waitFor(() => expect(typed).toHaveLength(1));

    expect(r.bgCalls()).toHaveLength(1);
    expect(typed[0]).toContain('\nfirst');
    expect(typed[0]).toContain('\nsecond');
    expect(r.logs.filter((line) => line.includes('inbox start "alpha"'))).toHaveLength(1);
  });

  it('start, then start again (no duplicate), stop, fresh vs resume, restart', async () => {
    const { home, boot, act, folder, project, transcript, bgCalls } = setup();
    const e = boot();
    const f = folder('alpha');
    await act(e, 'add', 'alpha', { folder: f, model: 'm-1' });
    const r1 = await act(e, 'start', 'alpha');
    expect(r1).toMatchObject({ ok: true });
    expect(r1.bgId).toMatch(/^[0-9a-f]{8}$/);
    const sid = project(e, 'alpha')!.sessionId!;
    expect(sid.startsWith(r1.bgId!)).toBe(true);
    expect(project(e, 'alpha')).toMatchObject({ live: true, bgId: r1.bgId, wantRunning: true });
    // argv, cwd and a clean environment
    expect(bgCalls()[0]).toMatchObject({ argv: ['--bg', '-n', 'alpha', '--model', 'm-1'], cwd: f });
    expect(bgCalls()[0].env.filter((k) => SESSION_VAR.test(k))).toEqual([]);

    // Already live: nothing changes, the same id comes back.
    expect(await act(e, 'start', 'alpha')).toMatchObject({
      ok: true,
      bgId: r1.bgId,
      note: '이미 켜져 있어요',
    });
    expect(bgCalls()).toHaveLength(1);
    expect(readLiveSessions(home).filter((s) => s.kind === 'background')).toHaveLength(1);

    // stop: the exact id, wantRunning off, the conversation id kept.
    expect(await act(e, 'stop', 'alpha')).toEqual(
      expect.objectContaining({ ok: true, action: 'stop', name: 'alpha' }),
    );
    expect(engineCalls(home).at(-1)!.argv).toEqual(['stop', r1.bgId]);
    expect(project(e, 'alpha')).toMatchObject({ live: false, wantRunning: false, sessionId: sid });
    expect(await act(e, 'stop', 'alpha')).toMatchObject({ ok: true, note: '이미 꺼져 있어요' });

    // No transcript yet (nothing was said): a fresh conversation, and it says so.
    expect(await act(e, 'start', 'alpha')).toMatchObject({
      ok: true,
      note: '이전 대화 기록이 없어 새 대화로 켰어요',
    });
    expect(bgCalls().at(-1)!.argv).toEqual(['--bg', '-n', 'alpha', '--model', 'm-1']);
    const sid2 = project(e, 'alpha')!.sessionId!;
    expect(sid2).not.toBe(sid);

    // With a transcript: restart stops, waits, and wakes the same job with --resume alone.
    transcript(f, sid2);
    const r2 = await act(e, 'restart', 'alpha');
    expect(r2).toMatchObject({ ok: true, bgId: sid2.slice(0, 8) });
    expect(r2.note).toBeUndefined();
    expect(
      engineCalls(home)
        .slice(-2)
        .map((c) => c.argv),
    ).toEqual([
      ['stop', sid2.slice(0, 8)],
      ['--bg', '--resume', sid2],
    ]);
    expect(project(e, 'alpha')).toMatchObject({ live: true, sessionId: sid2, wantRunning: true });
  });

  it('a conversation whose job is gone resumes with its options; a copy is reported', async () => {
    const { boot, act, folder, project, transcript, fake, bgCalls } = setup();
    const e = boot();
    const f = folder('alpha');
    await act(e, 'add', 'alpha', { folder: f, effort: 'low' });
    await act(e, 'start', 'alpha');
    const sid = project(e, 'alpha')!.sessionId!;
    transcript(f, sid);
    await act(e, 'stop', 'alpha');
    fake(['rm', sid.slice(0, 8)]); // `claude rm`: the job goes, the conversation stays
    expect(await act(e, 'start', 'alpha')).toMatchObject({ ok: true, bgId: sid.slice(0, 8) });
    expect(bgCalls().at(-1)!.argv).toEqual([
      '--bg',
      '-n',
      'alpha',
      '--resume',
      sid,
      '--effort',
      'low',
    ]);
    expect(project(e, 'alpha')!.sessionId).toBe(sid);
  });

  it('an untrusted folder: Claude refuses, the project says why, nothing is answered for the user', async () => {
    const { boot, act, folder, project, bgCalls } = setup();
    const e = boot();
    const f = folder('alpha');
    fs.writeFileSync(path.join(f, '.fake-untrusted'), '');
    await act(e, 'add', 'alpha', { folder: f });
    expect(await act(e, 'start', 'alpha')).toMatchObject({ ok: false, error: TRUST_NEEDED });
    expect(project(e, 'alpha')).toMatchObject({
      live: false,
      needsTrust: true,
      wantRunning: false,
    });
    expect(bgCalls()).toHaveLength(1);
    fs.rmSync(path.join(f, '.fake-untrusted')); // the user ran claude there and trusted it
    expect(await act(e, 'start', 'alpha')).toMatchObject({ ok: true });
    expect(project(e, 'alpha')!.needsTrust).toBeUndefined();
  });

  it('a conversation open in a terminal is never started, stopped or restarted', async () => {
    const { home, boot, act, folder, bgCalls } = setup();
    const f = folder('alpha');
    const sid = '11111111-2222-4333-8444-555555555555';
    saveRegistry(registryPath(home), [
      { name: 'alpha', folder: f, wantRunning: true, sessionId: sid },
    ]);
    const pid = liveProcess();
    fs.mkdirSync(path.join(home, '.claude/sessions'), { recursive: true });
    fs.writeFileSync(
      path.join(home, `.claude/sessions/${pid}.json`),
      JSON.stringify({
        pid,
        sessionId: sid,
        cwd: f,
        kind: 'interactive',
        name: 'alpha',
        procStart: procStart(pid),
      }),
    );
    const e = boot(); // revive finds it live
    await waitFor(() => expect(e.state().projects[0].live).toBe(true));
    expect(e.state().projects[0].bgId).toBeUndefined();
    expect(await act(e, 'start', 'alpha')).toMatchObject({
      ok: true,
      note: '이 대화는 이미 터미널에서 열려 있어요',
    });
    expect((await act(e, 'stop', 'alpha')).error).toBe(
      '터미널에서 열린 대화는 여기서 끌 수 없어요',
    );
    expect((await act(e, 'restart', 'alpha')).error).toBe(
      '터미널에서 열린 대화는 여기서 다시 켤 수 없어요',
    );
    expect(bgCalls()).toEqual([]);
    expect(engineCalls(home).filter((c) => c.argv[0] === 'stop')).toEqual([]);
  });

  it('liveness is a live pid: what a reboot leaves behind does not count', async () => {
    const { home, boot, act, folder, project, fake } = setup();
    const e = boot();
    const f = folder('alpha');
    await act(e, 'add', 'alpha', { folder: f });
    const { bgId } = await act(e, 'start', 'alpha');
    killFakeSessions(home); // the reboot: session files and the job stay, the pids are gone
    await waitFor(() => {
      e.refresh();
      expect(project(e, 'alpha')!.live).toBe(false);
    });
    expect(fs.readdirSync(path.join(home, '.claude/sessions'))).toHaveLength(1);
    // `claude agents --json` still lists it, without a pid.
    const rows = JSON.parse(fake(['agents', '--json']).stdout) as Array<Record<string, unknown>>;
    expect(rows).toEqual([expect.objectContaining({ id: bgId, kind: 'background' })]);
    expect(rows[0].pid).toBeUndefined();
    // A pid that is alive but started at another time is not the session either (Linux only: elsewhere liveness is the pid alone).
    if (process.platform !== 'linux') return;
    const pid = liveProcess();
    fs.writeFileSync(
      path.join(home, `.claude/sessions/${pid}.json`),
      JSON.stringify({
        pid,
        sessionId: project(e, 'alpha')!.sessionId,
        cwd: f,
        kind: 'bg',
        name: 'alpha',
        jobId: bgId,
        procStart: '1',
      }),
    );
    e.refresh();
    expect(project(e, 'alpha')!.live).toBe(false);
  });

  it('revive after a reboot: what was on comes back, one at a time; what was off stays off', async () => {
    const { home, boot, act, folder, project, transcript, logs, bgCalls } = setup();
    const e1 = boot();
    for (const n of ['alpha', 'beta', 'gamma']) await act(e1, 'add', n, { folder: folder(n) });
    await act(e1, 'start', 'alpha');
    await act(e1, 'start', 'gamma');
    const sids = {
      alpha: project(e1, 'alpha')!.sessionId!,
      gamma: project(e1, 'gamma')!.sessionId!,
    };
    transcript(folder('alpha'), sids.alpha);
    transcript(folder('gamma'), sids.gamma);
    e1.dispose();
    killFakeSessions(home); // reboot
    await waitFor(() => expect(readLiveSessions(home)).toEqual([]));
    const before = bgCalls().length;

    const e2 = boot();
    await waitFor(() => {
      expect(project(e2, 'alpha')!.live).toBe(true);
      expect(project(e2, 'gamma')!.live).toBe(true);
    });
    // A session is live as soon as its file shows; the revive logs its line when it has noticed that.
    await waitFor(() => expect(logs.filter((l) => l.includes('revive'))).toHaveLength(2));
    const revived = bgCalls().slice(before);
    expect(revived.map((c) => c.argv)).toEqual([
      ['--bg', '--resume', sids.alpha],
      ['--bg', '--resume', sids.gamma],
    ]);
    expect(revived[1].t - revived[0].t).toBeGreaterThanOrEqual(FAST.reviveGapMs);
    expect(project(e2, 'beta')!.live).toBe(false);
    expect(project(e2, 'alpha')!.sessionId).toBe(sids.alpha);
    expect(logs.filter((l) => l.includes('revive'))).toEqual([
      `[agty engine] revive "alpha": ok bg=${sids.alpha.slice(0, 8)}`,
      `[agty engine] revive "gamma": ok bg=${sids.gamma.slice(0, 8)}`,
    ]);
  });

  it('gates: read-only daemon, unprivileged client, unknown project, one action per project', async () => {
    const ro = setup({ readOnly: true });
    const r = ro.boot();
    expect((await ro.act(r, 'add', 'alpha', { folder: ro.folder('a') })).error).toBe(
      '읽기 전용 모드라 조작할 수 없어요',
    );
    expect(fs.existsSync(registryPath(ro.home))).toBe(false);

    const { boot, act, folder, logs, bgCalls } = setup();
    const e = boot();
    expect((await act(e, 'add', 'alpha', { folder: folder('a') }, false)).error).toBe(
      '이 접속에는 조작 권한이 없어요',
    );
    expect((await act(e, 'start', 'nope')).error).toBe('모르는 프로젝트예요');
    await act(e, 'add', 'alpha', { folder: folder('a') });
    const [a, b] = await Promise.all([act(e, 'start', 'alpha'), act(e, 'start', 'alpha')]);
    expect(a.ok).toBe(true);
    expect(b).toMatchObject({ ok: false, error: 'alpha: 이미 다른 조작이 진행 중이에요' });
    expect(bgCalls()).toHaveLength(1);
    // One line per action, with the device.
    expect(logs.filter((l) => l.includes(' action '))).toEqual([
      '[agty engine] action add "alpha" gui:linux: refused (이 접속에는 조작 권한이 없어요)',
      '[agty engine] action start "nope" gui:linux: refused (모르는 프로젝트예요)',
      expect.stringMatching(/^\[agty engine\] action add "alpha" gui:linux: ok \d+\.\ds$/),
      '[agty engine] action start "alpha" gui:linux: refused (alpha: 이미 다른 조작이 진행 중이에요)',
      expect.stringMatching(
        /^\[agty engine\] action start "alpha" gui:linux: ok bg=[0-9a-f]{8} \d+\.\ds$/,
      ),
    ]);
  });

  it('a live session with the name: suffixed " (2)" in the folder is ours, elsewhere a refusal', async () => {
    const { boot, act, folder, project, fake, bgCalls } = setup();
    const e = boot();
    const f = folder('alpha');
    await act(e, 'add', 'alpha', { folder: f });
    // Started by hand elsewhere under the same name: no second "alpha".
    const other = printedId(fake(['--bg', '-n', 'alpha'], folder('elsewhere')).stdout);
    expect(await act(e, 'start', 'alpha')).toMatchObject({
      ok: false,
      bgId: other,
      error: '같은 이름의 백그라운드 세션이 다른 폴더에서 켜져 있어요',
    });
    expect(bgCalls()).toHaveLength(1); // only the hand-started one
    // In its folder Claude names it "alpha (2)": that one is the project's.
    const mine = printedId(fake(['--bg', '-n', 'alpha'], f).stdout);
    e.refresh();
    expect(project(e, 'alpha')).toMatchObject({ live: true, bgId: mine });
    expect(project(e, 'alpha')!.sessionId!.startsWith(mine!)).toBe(true);
  });

  it('remove stops the session and keeps the conversation; edit rules', async () => {
    const { home, boot, act, folder, project, transcript } = setup();
    const e = boot();
    const f = folder('alpha');
    await act(e, 'add', 'alpha', { folder: f, model: 'm-1', room: 'Lab' });
    const { bgId } = await act(e, 'start', 'alpha');
    transcript(f, project(e, 'alpha')!.sessionId!);
    // edit: no folder change while live; '' clears; a launch option applies later.
    expect((await act(e, 'edit', 'alpha', { folder: folder('beta') })).error).toBe(
      '켜져 있는 동안에는 폴더를 바꿀 수 없어요',
    );
    expect(await act(e, 'edit', 'alpha', { model: '', room: '' })).toMatchObject({
      ok: true,
      note: '바꾼 실행 옵션은 새 대화부터 적용돼요',
    });
    expect(project(e, 'alpha')).toMatchObject({ room: 'alpha' });
    expect(project(e, 'alpha')!.model).toBeUndefined();
    expect(await act(e, 'remove', 'alpha')).toMatchObject({ ok: true, note: '대화 기록은 남아요' });
    expect(engineCalls(home).at(-1)!.argv).toEqual(['stop', bgId]);
    expect(e.state().projects).toEqual([]);
    expect(readLiveSessions(home)).toEqual([]);
    expect(fs.existsSync(path.join(home, '.claude/jobs', bgId!, 'state.json'))).toBe(true);
  });

  it('a Claude daemon carrying session variables is reported, never their values', async () => {
    if (process.platform !== 'linux') return;
    const { home, boot } = setup();
    const pid = liveProcess({
      PATH: process.env.PATH,
      ...DIRTY,
      CLAUDE_CODE_MESSAGING_TOKEN: 'secret',
    });
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    fs.writeFileSync(
      path.join(home, '.claude/daemon.lock'),
      JSON.stringify({ pid, procStart: procStart(pid) }),
    );
    const e = boot();
    const [w] = e.state().warnings ?? [];
    expect(w).toContain(`pid ${pid}`);
    expect(w).toContain(
      'CLAUDECODE, CLAUDE_CODE_MESSAGING_TOKEN, CLAUDE_EFFORT, CLAUDE_PID, TMUX',
    );
    expect(w).not.toContain('secret');
  });

  it('apply(): one entry per project in its room; its conversation’s rows fold in', async () => {
    const { boot, act, folder } = setup();
    const e = boot();
    const f = folder('alpha');
    await act(e, 'add', 'alpha', { folder: f, room: 'Lab' });
    await act(e, 'add', 'beta', { folder: folder('beta') });
    const { bgId } = await act(e, 'start', 'alpha');
    const sid = e.state().projects[0].sessionId!;
    const row = (
      key: string,
      name: string,
      dir: string,
      sessionId: string,
      extra: Partial<AgentEntry> = {},
    ): AgentEntry => ({
      ...ENTRY_DEFAULTS,
      key,
      name,
      dir,
      tab: path.basename(dir),
      order: 1,
      state: 'running',
      busy: true,
      pid: null,
      sessionId,
      remoteControl: { on: false, url: null },
      transcript: `/t/${sessionId}.jsonl`,
      ...extra,
    });
    const world: World = {
      rooms: [
        { name: 'alpha', kind: 'orch', order: 1 },
        { name: 'other', kind: 'orch', order: 2 },
      ],
      agents: [
        row('name:alpha', 'alpha', f, sid, {
          bg: { id: bgId!, state: 'working', sessionId: sid, started: null },
        }),
        row('name:x', 'x', '/w/other', 'zzz'),
      ],
    };
    const out = e.apply(world);
    expect(out.agents.map((a) => a.key)).toEqual(['name:x', 'engine:alpha', 'engine:beta']);
    expect(out.rooms.map((r) => [r.name, r.order])).toEqual([
      ['other', 1],
      ['Lab', 2],
      ['beta', 3],
    ]);
    const [, alpha, beta] = out.agents;
    expect(alpha).toMatchObject({
      tab: 'Lab',
      state: 'running',
      busy: false, // the session file says idle (T-0043): it wins over the row's busy
      bg: { id: bgId, state: 'working', sessionId: sid },
      transcript: `/t/${sid}.jsonl`,
    });
    expect(beta).toMatchObject({
      tab: 'beta',
      state: 'off',
      busy: null,
      bg: null,
      transcript: null,
    });
  });
});

describe('apply(): the 관리실', () => {
  it('a project whose room is the 관리실 makes it an ops room', async () => {
    const { boot, act, folder } = setup();
    const e = boot();
    await act(e, 'add', 'ops-desk', { folder: folder('ops'), room: '관리실' });
    await act(e, 'add', 'plain', { folder: folder('plain') });
    const out = e.apply({ rooms: [], agents: [] });
    expect(out.agents.map((a) => [a.key, a.tab])).toEqual([
      ['engine:ops-desk', '관리실'],
      ['engine:plain', 'plain'],
    ]);
    expect(out.rooms.map((r) => [r.name, r.kind])).toEqual([
      ['관리실', 'ops'],
      ['plain', 'orch'],
    ]);
  });
});

describe('apply(): busy with background work only', () => {
  const PROMPT = JSON.stringify({ type: 'user', message: { content: '배포해 줘' } });
  const TOOL = JSON.stringify({
    type: 'assistant',
    message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: {} }] },
  });
  const END = JSON.stringify({ type: 'system', subtype: 'turn_duration' });

  it('a busy session whose main turn ended rests; a running turn works; no transcript keeps busy', async () => {
    const { home, boot, act, folder } = setup();
    const e = boot();
    await act(e, 'add', 'alpha', { folder: folder('alpha') });
    const { bgId } = await act(e, 'start', 'alpha');
    const sessDir = path.join(home, '.claude/sessions');
    const file = fs
      .readdirSync(sessDir)
      .map((f) => path.join(sessDir, f))
      .find((f) => (JSON.parse(fs.readFileSync(f, 'utf-8')) as { jobId?: string }).jobId === bgId)!;
    const sess = JSON.parse(fs.readFileSync(file, 'utf-8')) as Record<string, unknown>;
    fs.writeFileSync(file, JSON.stringify({ ...sess, status: 'busy' })); // a background task runs
    const transcript = path.join(home, 't.jsonl');
    const busyOf = () => {
      const row: AgentEntry = {
        ...ENTRY_DEFAULTS,
        key: 'name:alpha',
        name: 'alpha',
        dir: folder('alpha'),
        tab: 'alpha',
        order: 1,
        state: 'running',
        busy: true,
        pid: null,
        sessionId: e.state().projects[0].sessionId!,
        remoteControl: { on: false, url: null },
        transcript,
      };
      const world: World = {
        rooms: [],
        agents: [row],
      };
      return e.apply(world).agents.find((a) => a.key === 'engine:alpha')!.busy;
    };
    await waitFor(() => expect(e.sessionOf('alpha')).toMatchObject({ status: 'busy' }));
    expect(busyOf()).toBe(true); // no transcript to say otherwise
    fs.writeFileSync(transcript, [PROMPT, TOOL].join('\n') + '\n');
    expect(busyOf()).toBe(true); // its turn is running
    fs.appendFileSync(transcript, `${END}\n`);
    expect(busyOf()).toBe(false); // the turn ended; only the background task runs
    fs.appendFileSync(transcript, `${PROMPT}\n`);
    expect(busyOf()).toBe(true); // a new prompt: working again
  });

  it('STATE-SYNC: a turn over with its background shell running is shellWait, not busy', async () => {
    const { home, boot, act, folder } = setup();
    const e = boot();
    await act(e, 'add', 'alpha', { folder: folder('alpha') });
    const { bgId } = await act(e, 'start', 'alpha');
    const sessDir = path.join(home, '.claude/sessions');
    const file = fs
      .readdirSync(sessDir)
      .map((f) => path.join(sessDir, f))
      .find((f) => (JSON.parse(fs.readFileSync(f, 'utf-8')) as { jobId?: string }).jobId === bgId)!;
    const sess = JSON.parse(fs.readFileSync(file, 'utf-8')) as Record<string, unknown>;
    const entry = () =>
      e.apply({ rooms: [], agents: [] }).agents.find((a) => a.key === 'engine:alpha')!;
    fs.writeFileSync(file, JSON.stringify({ ...sess, status: 'shell' })); // Claude Code: idle + a shell
    await waitFor(() => expect(e.sessionOf('alpha')).toMatchObject({ status: 'shell' }));
    expect(entry()).toMatchObject({ busy: false, shellWait: true });
    fs.writeFileSync(file, JSON.stringify({ ...sess, status: 'idle' })); // negative: the job ended
    await waitFor(() => expect(e.sessionOf('alpha')).toMatchObject({ status: 'idle' }));
    expect(entry().shellWait).toBeUndefined();
    expect(entry().busy).toBe(false);
  });
});

describe('engine E2 (T-0019): events, start hook, revive notice, renew, compaction nudge', () => {
  /** An engine whose hooks are recorded. */
  function rig(projects?: ProjectRecord[], timing: Partial<EngineOptions['timing']> = {}, more: Partial<EngineOptions> = {}) {
    const events: Array<{ type: string; source: string } & Record<string, unknown>> = [];
    const inbox: Array<{ name: string; text: string }> = [];
    const replaces: unknown[] = []; // writeInbox's third argument, per call
    const started: string[] = [];
    const nudges: Array<[string, number, number | null]> = [];
    const failures: Array<[string, string]> = []; // T-95: renewFailed's calls
    const s = setup({
      projects,
      extra: {
        timing: { ...FAST, renewPollMs: 20, ...timing },
        event: (type, source, fields) => events.push({ type, source, ...fields }),
        started: (name) => started.push(name),
        writeInbox: (name, text, replace) => (inbox.push({ name, text }), replaces.push(replace), true),
        nudge: (name, n, fillPct) => nudges.push([name, n, fillPct]),
        renewFailed: (name, text) => failures.push([name, text]),
        ...more,
      },
    });
    return { ...s, events, inbox, replaces, started, nudges, failures };
  }
  /** The fake's session file for a live job: status set by hand (a turn running). */
  function setStatus(home: string, id: string, status: string) {
    const dir = path.join(home, '.claude', 'sessions');
    for (const f of fs.readdirSync(dir)) {
      const file = path.join(dir, f);
      const j = JSON.parse(fs.readFileSync(file, 'utf-8')) as { jobId?: string };
      if (j.jobId === id) fs.writeFileSync(file, JSON.stringify({ ...j, status }));
    }
  }

  it('orch_start (with source) and the start hook; orch_exit when the session goes', async () => {
    const r = rig();
    const e = r.boot();
    await r.act(e, 'add', 'alpha', { folder: r.folder('alpha') });
    await r.act(e, 'start', 'alpha');
    const sid = r.project(e, 'alpha')!.sessionId;
    expect(r.started).toEqual(['alpha']);
    expect(r.events).toEqual([
      {
        type: 'orch_start',
        source: 'gui:linux',
        name: 'alpha',
        session_id: sid,
        resumed: false,
        remote_control: false,
        by: 'person', // TOKEN-GUARD provenance
      },
    ]);
    await r.act(e, 'stop', 'alpha');
    expect(r.events.at(-1)).toEqual({
      type: 'orch_exit',
      source: 'engine',
      name: 'alpha',
      code: null,
    });
  });

  it('revive puts the reason into the inbox before it starts (reboot, or only agent-tycoon restarted)', async () => {
    const r = rig();
    const e1 = r.boot();
    await r.act(e1, 'add', 'alpha', { folder: r.folder('alpha') });
    await r.act(e1, 'start', 'alpha');
    e1.dispose();
    killFakeSessions(r.home);
    await waitFor(() => expect(readLiveSessions(r.home)).toEqual([]));
    const e2 = r.boot(); // same boot: agent-tycoon restarted
    await waitFor(() => expect(r.project(e2, 'alpha')!.live).toBe(true));
    // Live as soon as the session file shows; the revive's own record follows once it has noticed that.
    await waitFor(() => expect(r.started).toEqual(['alpha', 'alpha']));
    expect(r.inbox).toEqual([
      {
        name: 'alpha',
        text: expect.stringMatching(
          /^\[agty 자동 복구 · \d\d-\d\d \d\d:\d\d\] agty가 다시 뜰 때/,
        ),
      },
    ]);
    expect(r.inbox[0].text).toContain('하던 일을 확인하고 이어서 해 달라');
    expect(r.replaces[0]).toBe('[agty 자동 복구 · ');
    expect(r.started).toEqual(['alpha', 'alpha']);
    expect(r.events.filter((x) => x.type === 'orch_start').map((x) => x.source)).toEqual([
      'gui:linux',
      'revive',
    ]);
    // Another boot id: a reboot.
    e2.dispose();
    killFakeSessions(r.home);
    await waitFor(() => expect(readLiveSessions(r.home)).toEqual([]));
    fs.writeFileSync(path.join(r.home, '.config/agent-tycoon/engine.boot'), 'another-boot\n');
    const e3 = r.boot();
    await waitFor(() => expect(r.project(e3, 'alpha')!.live).toBe(true));
    expect(r.inbox[1].text).toContain('컴퓨터가 다시 켜져서');
  });

  it('renew: waits for the turn, handoff to the inbox, old stopped and gone BEFORE the new start (no " (2)")', async () => {
    const r = rig();
    const e = r.boot();
    await r.act(e, 'add', 'alpha', { folder: r.folder('alpha') });
    await r.act(e, 'start', 'alpha');
    const old = r.project(e, 'alpha')!;
    setStatus(r.home, old.bgId!, 'busy'); // the orchestrator's turn is still running
    expect(e.renew('alpha', 'HANDOFF', 'cli')).toEqual({ ok: true });
    expect(e.renew('alpha', 'again', 'cli')).toMatchObject({ ok: false, code: 'renew_pending' });
    expect(e.renewing('alpha')).toBe(true);
    // Engine actions wait too (a stop cancels it instead: TOKEN-GUARD S-02, its own test).
    expect(await r.act(e, 'restart', 'alpha')).toMatchObject({ ok: false });
    await new Promise((res) => setTimeout(res, 150));
    expect(r.inbox).toEqual([]); // nothing while busy
    setStatus(r.home, old.bgId!, 'idle'); // the turn ends
    await waitFor(
      () => expect(r.events.some((x) => x.type === 'orch_renew')).toBe(true),
    );
    const now = r.project(e, 'alpha')!;
    expect(now.sessionId).not.toBe(old.sessionId);
    expect(r.inbox).toEqual([{ name: 'alpha', text: expect.stringContaining('\nHANDOFF\n') }]);
    const calls = engineCalls(r.home).map((c) => c.argv.join(' '));
    const stopAt = calls.indexOf(`stop ${old.bgId}`);
    const startAt = calls.lastIndexOf('--bg -n alpha');
    expect(stopAt).toBeGreaterThan(-1);
    expect(startAt).toBeGreaterThan(stopAt); // stopped first, then a new conversation without --resume
    expect(calls.filter((c) => c.includes('--resume'))).toEqual([]);
    const live = readLiveSessions(r.home).filter((x) => x.kind === 'background');
    expect(live.map((x) => x.name)).toEqual(['alpha']); // not "alpha (2)"
    expect(r.events.find((x) => x.type === 'orch_renew')).toEqual({
      type: 'orch_renew',
      source: 'cli',
      name: 'alpha',
      old_session_id: old.sessionId,
      session_id: now.sessionId,
      ok: true,
      format: 'free', // K1: not the handoff form, renewed all the same
    });
    expect(r.started).toEqual(['alpha', 'alpha']); // the inbox goes in after the new start
    expect(e.renewing('alpha')).toBe(false);
  });

  it('K1 (B4): renew whose new start fails: no retry; the next start is a NEW conversation with the handoff first', async () => {
    const r = rig();
    const e1 = r.boot();
    const dir = r.folder('alpha');
    await r.act(e1, 'add', 'alpha', { folder: dir });
    await r.act(e1, 'start', 'alpha');
    const old = r.project(e1, 'alpha')!;
    r.transcript(dir, old.sessionId!); // the old conversation could be resumed
    fs.writeFileSync(path.join(dir, '.fake-untrusted'), ''); // Claude will refuse the new start
    expect(e1.renew('alpha', 'HANDOFF', 'cli')).toEqual({ ok: true });
    await waitFor(
      () => expect(r.events.some((x) => x.type === 'orch_renew')).toBe(true),
    );
    expect(r.events.find((x) => x.type === 'orch_renew')).toMatchObject({
      ok: false,
      code: 'start_failed',
      old_session_id: old.sessionId,
      session_id: null,
    });
    expect(r.inbox).toEqual([{ name: 'alpha', text: expect.stringContaining('HANDOFF') }]);
    expect(r.project(e1, 'alpha')!.sessionId).toBe(old.sessionId);
    expect(r.project(e1, 'alpha')!.live).toBe(false);
    // Kept: its phase and why, for the next start.
    expect(JSON.parse(fs.readFileSync(path.join(renewals(r.home), 'alpha.json'), 'utf-8'))).toMatchObject({
      v: 1,
      phase: 'starting',
      oldSessionId: old.sessionId,
      failed: { code: 'start_failed' },
    });
    expect(r.failures).toEqual([]); // the old session is gone: nobody to tell
    expect(e1.renewFailed('alpha')).toBe(true);
    expect(e1.renewing('alpha')).toBe(false); // messages go to the inbox as usual
    // No retry, not even by a restart's revive.
    fs.rmSync(path.join(dir, '.fake-untrusted'));
    const starts = r.bgCalls().length;
    e1.dispose();
    const e2 = r.boot();
    await new Promise((res) => setTimeout(res, 400));
    expect(r.bgCalls()).toHaveLength(starts);
    expect(r.project(e2, 'alpha')!.live).toBe(false);
    // A person's start: a new conversation (no --resume of the old one), the handoff its inbox.
    expect(await r.act(e2, 'start', 'alpha')).toMatchObject({ ok: true });
    const now = r.project(e2, 'alpha')!;
    expect(now.sessionId).not.toBe(old.sessionId);
    expect(r.bgCalls().slice(starts).map((c) => c.argv.join(' '))).toEqual(['--bg -n alpha']);
    expect(r.events.filter((x) => x.type === 'orch_start').at(-1)).toMatchObject({ new_conversation: true });
    expect(r.started.at(-1)).toBe('alpha'); // the inbox (the handoff) goes in
    expect(r.inbox).toHaveLength(1);
    expect(fs.readdirSync(renewals(r.home))).toEqual([]);
    expect(e2.renewFailed('alpha')).toBe(false);
    // The chat scrolls back into the old conversation (renew-history.json).
    expect(readRenewHistory(r.home)).toMatchObject([{ name: 'alpha', sessionId: old.sessionId, next: now.sessionId }]);
  });

  /** RENEW-STUCK: where pending renewals are kept. */
  const renewals = (home: string) => path.join(home, '.config/agent-tycoon/renewals');

  it('renew survives a daemon restart: the new daemon resumes it, handoff once, record gone', async () => {
    const r = rig();
    const e1 = r.boot();
    await r.act(e1, 'add', 'alpha', { folder: r.folder('alpha') });
    await r.act(e1, 'start', 'alpha');
    const old = r.project(e1, 'alpha')!;
    setStatus(r.home, old.bgId!, 'busy');
    expect(e1.renew('alpha', 'HANDOFF', 'cli')).toEqual({ ok: true });
    const rec = path.join(renewals(r.home), 'alpha.json');
    expect(JSON.parse(fs.readFileSync(rec, 'utf-8'))).toMatchObject({
      name: 'alpha',
      message: 'HANDOFF',
      source: 'cli',
    });
    expect((fs.statSync(rec).mode & 0o777).toString(8)).toBe('600');
    e1.dispose(); // the deploy restarts the daemon; the session lives on
    const e2 = r.boot();
    expect(e2.renewing('alpha')).toBe(true);
    expect(e2.renewPending('alpha')).toBe(true);
    await new Promise((res) => setTimeout(res, 150));
    expect(r.inbox).toEqual([]); // still waits for the turn
    setStatus(r.home, old.bgId!, 'idle');
    await waitFor(() => expect(r.events.some((x) => x.type === 'orch_renew')).toBe(true));
    expect(r.events.find((x) => x.type === 'orch_renew')).toMatchObject({ ok: true, source: 'cli' });
    expect(r.project(e2, 'alpha')!.sessionId).not.toBe(old.sessionId);
    expect(r.inbox).toEqual([{ name: 'alpha', text: expect.stringContaining('HANDOFF') }]);
    expect(fs.readdirSync(renewals(r.home))).toEqual([]);
    expect(e2.renewing('alpha')).toBe(false);
  });

  it('K1 (B3): a restart after the new conversation started but before the end renews once, not twice', async () => {
    const r = rig();
    const e1 = r.boot();
    await r.act(e1, 'add', 'alpha', { folder: r.folder('alpha') });
    await r.act(e1, 'start', 'alpha');
    const old = r.project(e1, 'alpha')!;
    const rec = path.join(renewals(r.home), 'alpha.json');
    let mid = '';
    // The record as it stood while the new conversation was starting (the daemon dies there).
    const watch = setInterval(() => {
      try {
        const t = fs.readFileSync(rec, 'utf-8');
        if ((JSON.parse(t) as { phase?: string }).phase === 'starting') mid = t;
      } catch {
        /* not yet, or gone */
      }
    }, 2);
    expect(e1.renew('alpha', 'HANDOFF', 'cli')).toEqual({ ok: true });
    await waitFor(() => expect(r.events.some((x) => x.type === 'orch_renew')).toBe(true));
    clearInterval(watch);
    expect(mid).not.toBe('');
    const now = r.project(e1, 'alpha')!;
    e1.dispose();
    fs.writeFileSync(rec, mid, { mode: 0o600 });
    const starts = r.bgCalls().length;
    const stops = engineCalls(r.home).filter((c) => c.argv[0] === 'stop').length;
    const e2 = r.boot();
    await waitFor(() => expect(r.events.filter((x) => x.type === 'orch_renew')).toHaveLength(2));
    expect(r.events.filter((x) => x.type === 'orch_renew').at(-1)).toMatchObject({ ok: true, session_id: now.sessionId });
    await new Promise((res) => setTimeout(res, 300));
    expect(r.bgCalls()).toHaveLength(starts); // no second new conversation
    expect(engineCalls(r.home).filter((c) => c.argv[0] === 'stop')).toHaveLength(stops);
    expect(r.project(e2, 'alpha')).toMatchObject({ sessionId: now.sessionId, live: true });
    expect(r.inbox).toHaveLength(1);
    expect(fs.readdirSync(renewals(r.home))).toEqual([]);
    expect(old.sessionId).not.toBe(now.sessionId);
  });

  it('K1 (B4): the daemon died after the new conversation came up but before the registry took it: the renew is over, revive is free', async () => {
    const r = rig();
    const e1 = r.boot();
    await r.act(e1, 'add', 'alpha', { folder: r.folder('alpha') });
    await r.act(e1, 'start', 'alpha');
    const old = r.project(e1, 'alpha')!;
    const rec = path.join(renewals(r.home), 'alpha.json');
    let mid = '';
    const watch = setInterval(() => {
      try {
        const t = fs.readFileSync(rec, 'utf-8');
        if ((JSON.parse(t) as { phase?: string }).phase === 'starting') mid = t;
      } catch {
        /* not yet, or gone */
      }
    }, 2);
    expect(e1.renew('alpha', 'HANDOFF', 'cli')).toEqual({ ok: true });
    await waitFor(() => expect(r.events.some((x) => x.type === 'orch_renew')).toBe(true));
    clearInterval(watch);
    const now = r.project(e1, 'alpha')!;
    e1.dispose();
    // As it stood on disk: the new session lives, the registry still names the old conversation.
    fs.writeFileSync(rec, mid, { mode: 0o600 });
    const file = registryPath(r.home);
    saveRegistry(file, loadRegistry(file).projects.map((x) => (x.name === 'alpha' ? { ...x, sessionId: old.sessionId! } : x)));
    const starts = r.bgCalls().length;
    const e2 = r.boot();
    await waitFor(() => expect(r.project(e2, 'alpha')!.sessionId).toBe(now.sessionId));
    expect(e2.renewFailed('alpha')).toBe(false);
    expect(fs.readdirSync(renewals(r.home))).toEqual([]);
    expect(readRenewHistory(r.home).map((t) => `${t.sessionId}>${t.next}`)).toEqual([`${old.sessionId}>${now.sessionId}`]);
    expect(r.bgCalls()).toHaveLength(starts); // nothing started twice
    expect(await r.act(e2, 'start', 'alpha')).toMatchObject({ ok: true }); // already on
    expect(e2.renewFailed('alpha')).toBe(false);
  });

  it('K1 (B4): a start that gave up waiting for its session (session_not_found) while it came up: settled on the next look', async () => {
    const r = rig();
    const e = r.boot();
    await r.act(e, 'add', 'alpha', { folder: r.folder('alpha') });
    await r.act(e, 'start', 'alpha');
    const old = r.project(e, 'alpha')!;
    expect(e.renew('alpha', 'HANDOFF', 'cli')).toEqual({ ok: true });
    await waitFor(() => expect(r.events.some((x) => x.type === 'orch_renew')).toBe(true));
    const now = r.project(e, 'alpha')!;
    // What a session_not_found leaves: the record kept as a failed start, its session up anyway.
    const rec = path.join(renewals(r.home), 'alpha.json');
    fs.writeFileSync(
      rec,
      JSON.stringify({ v: 1, name: 'alpha', message: 'HANDOFF', source: 'cli', requestedAt: Date.now(), phase: 'starting', oldSessionId: old.sessionId, failed: { code: 'start_failed', error: 'session_not_found', at: Date.now() } }),
      { mode: 0o600 },
    );
    expect(e.renewFailed('alpha')).toBe(true);
    const starts = r.started.length;
    e.refresh();
    expect(e.renewFailed('alpha')).toBe(false);
    // S1b-1: settled as started after the fact, its inbox (the handoff waits there) is delivered like any start's.
    expect(r.started.slice(starts)).toEqual(['alpha']);
    expect(fs.readdirSync(renewals(r.home))).toEqual([]);
    expect(r.project(e, 'alpha')).toMatchObject({ sessionId: now.sessionId, live: true });
    // A failed start whose session never came up stays failed (its session is the old one).
    fs.writeFileSync(
      rec,
      JSON.stringify({ v: 1, name: 'alpha', message: 'HANDOFF', source: 'cli', requestedAt: Date.now(), phase: 'starting', oldSessionId: now.sessionId, failed: { code: 'start_failed', error: 'x', at: Date.now() } }),
      { mode: 0o600 },
    );
    e.refresh();
    expect(e.renewFailed('alpha')).toBe(true);
  });

  it('K1 (B3): a record from before K1 (no v, its message the whole first message) still renews', async () => {
    const r = rig();
    const e1 = r.boot();
    await r.act(e1, 'add', 'alpha', { folder: r.folder('alpha') });
    await r.act(e1, 'start', 'alpha');
    e1.dispose();
    fs.mkdirSync(renewals(r.home), { recursive: true });
    fs.writeFileSync(
      path.join(renewals(r.home), 'alpha.json'),
      JSON.stringify({ name: 'alpha', message: 'OLD FIRST MESSAGE', source: 'cli', requestedAt: Date.now() }),
    );
    r.boot();
    await waitFor(() => expect(r.events.some((x) => x.type === 'orch_renew')).toBe(true));
    expect(r.events.find((x) => x.type === 'orch_renew')).toMatchObject({ ok: true });
    expect(r.inbox).toEqual([{ name: 'alpha', text: 'OLD FIRST MESSAGE' }]);
  });

  it('K1 (G6): a renew waits while the agent\'s background sub-agents run', async () => {
    let subs = 1;
    const r = rig(undefined, {}, { subagents: () => subs });
    const e = r.boot();
    await r.act(e, 'add', 'alpha', { folder: r.folder('alpha') });
    await r.act(e, 'start', 'alpha');
    expect(e.renew('alpha', 'HANDOFF', 'cli')).toEqual({ ok: true }); // its turn is over (idle)
    await new Promise((res) => setTimeout(res, 300));
    expect(e.renewing('alpha')).toBe(true);
    expect(r.inbox).toEqual([]);
    expect(r.logs).toContain('[agty engine] renew "alpha": waits for 1 background sub-agent(s)');
    subs = 0;
    await waitFor(() => expect(r.events.some((x) => x.type === 'orch_renew')).toBe(true));
    expect(r.events.find((x) => x.type === 'orch_renew')).toMatchObject({ ok: true });
  });

  it('K1 (G6): sub-agents not known yet (a daemon restart, its character not bound): the renew waits', async () => {
    let subs: number | null = null;
    const r = rig(undefined, {}, { subagents: () => subs });
    const e = r.boot();
    await r.act(e, 'add', 'alpha', { folder: r.folder('alpha') });
    await r.act(e, 'start', 'alpha');
    expect(e.renew('alpha', 'HANDOFF', 'cli')).toEqual({ ok: true });
    await new Promise((res) => setTimeout(res, 300));
    expect(e.renewing('alpha')).toBe(true);
    expect(r.inbox).toEqual([]);
    expect(r.logs).toContain('[agty engine] renew "alpha": waits until its background sub-agents are known');
    subs = 0;
    await waitFor(() => expect(r.events.some((x) => x.type === 'orch_renew')).toBe(true));
    expect(r.events.find((x) => x.type === 'orch_renew')).toMatchObject({ ok: true });
  });

  it('K1 (G6): sub-agents past the wait: not_idle, said so, no new conversation', async () => {
    const r = rig(undefined, { renewWaitMs: 300 }, { subagents: () => 2, subagentNames: () => ['fix: the error boundary'] });
    const e = r.boot();
    await r.act(e, 'add', 'alpha', { folder: r.folder('alpha') });
    await r.act(e, 'start', 'alpha');
    const old = r.project(e, 'alpha')!;
    expect(e.renew('alpha', 'HANDOFF', 'cli')).toEqual({ ok: true });
    await waitFor(() => expect(r.events.some((x) => x.type === 'orch_renew')).toBe(true));
    expect(r.events.find((x) => x.type === 'orch_renew')).toMatchObject({
      ok: false,
      code: 'not_idle',
      error: expect.stringContaining('서브에이전트 2개'),
    });
    expect(r.project(e, 'alpha')!.sessionId).toBe(old.sessionId);
    // T-95: the Lead that is still there hears it, once, with what it waited for.
    await new Promise((res) => setTimeout(res, 100));
    expect(r.failures).toHaveLength(1);
    expect(r.failures[0][0]).toBe('alpha');
    expect(r.failures[0][1]).toContain('서브에이전트 2개(fix: the error boundary 외 1개)가 끝나지 않아');
    expect(r.failures[0][1]).toContain('SendMessage 로 메시지를 보내면');
    expect(r.failures[0][1]).toContain('alpha.json.failed 에 보관했다');
  });

  it('K1 (B1, B2): a handoff in the form: safety lines, the six sections, then the work basis, in order', async () => {
    const r = rig();
    const e = r.boot();
    const dir = r.folder('alpha');
    const git = (...a: string[]) =>
      spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd: dir, encoding: 'utf-8' });
    git('init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(dir, 'a.txt'), 'a');
    git('add', '.');
    git('commit', '-qm', 'first');
    const sha = git('rev-parse', '--short=7', 'HEAD').stdout.trim();
    fs.writeFileSync(path.join(dir, 'b.txt'), 'b'); // one changed file
    await r.act(e, 'add', 'alpha', { folder: dir });
    await r.act(e, 'start', 'alpha');
    const old = r.project(e, 'alpha')!;
    const sections = ['## 목표', '## 완료', '## 미해결', '## 다음 행동', '## 결정', '## 시도했다 버린 것'];
    const handoff = sections.map((h, i) => `${h}\n- [사실] 줄 ${i} ${sha}`).join('\n');
    expect(e.renew('alpha', handoff, 'cli', '/w/handoff.md')).toEqual({ ok: true });
    await waitFor(() => expect(r.events.some((x) => x.type === 'orch_renew')).toBe(true));
    expect(r.events.find((x) => x.type === 'orch_renew')).toMatchObject({ ok: true, format: 'ok' });
    const text = r.inbox[0].text;
    const order = [
      '[agty renew · ',
      '이전 대화와 아래 인수인계는 읽기 전용 참고다',
      '워크트리(`git status`)가 아래 기록과 다르면 워크트리가 정본이다',
      '먼저 어디서 멈췄는지',
      '--- 인수인계 (/w/handoff.md) ---',
      ...sections,
      '--- 작업 기준 (엔진이 직접 읽은 값) ---',
      `이전 세션: ${old.sessionId}`,
      `폴더: ${dir} · 브랜치: main · HEAD: ${sha} · 바뀐 파일: 1개`,
      'task worktree: 없음',
      '열린 Task (0개): 없음',
      '돌고 있는 일: 없음',
      'Worker: 없음',
    ];
    const at = order.map((x) => text.indexOf(x));
    expect(at.every((x) => x >= 0), JSON.stringify({ at, text })).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(text).not.toContain('양식(목표·완료·미해결·다음 행동)을 따르지 않았다');
  });

  it('TOKEN-GUARD (S-02): 멈추기 during a pending renewal cancels it: no new conversation, none after a restart', async () => {
    const r = rig();
    const e1 = r.boot();
    await r.act(e1, 'add', 'alpha', { folder: r.folder('alpha') });
    await r.act(e1, 'start', 'alpha');
    const old = r.project(e1, 'alpha')!;
    setStatus(r.home, old.bgId!, 'busy');
    expect(e1.renew('alpha', 'HANDOFF', 'cli')).toEqual({ ok: true });
    const starts = r.bgCalls().length;
    const out = await r.act(e1, 'stop', 'alpha');
    expect(out.ok).toBe(true);
    await waitFor(() => expect(e1.renewing('alpha')).toBe(false));
    expect(r.events.find((x) => x.type === 'orch_renew')).toMatchObject({ ok: false, code: 'cancelled' });
    expect(r.failures).toEqual([]); // a person stopped it: nobody is told
    expect(r.project(e1, 'alpha')).toMatchObject({ live: false, wantRunning: false });
    expect(fs.readdirSync(renewals(r.home)).filter((f) => f.endsWith('.json'))).toEqual([]);
    e1.dispose();
    const e2 = r.boot(); // a restart resumes nothing
    await new Promise((res) => setTimeout(res, 300));
    expect(e2.renewing('alpha')).toBe(false);
    expect(r.bgCalls()).toHaveLength(starts);
    expect(r.inbox).toEqual([]);
  });

  it("renew proceeds on 'shell' (turn over, a background shell still alive)", async () => {
    const r = rig();
    const e = r.boot();
    await r.act(e, 'add', 'alpha', { folder: r.folder('alpha') });
    await r.act(e, 'start', 'alpha');
    const old = r.project(e, 'alpha')!;
    setStatus(r.home, old.bgId!, 'shell');
    expect(e.renew('alpha', 'HANDOFF', 'cli')).toEqual({ ok: true });
    await waitFor(() => expect(r.events.some((x) => x.type === 'orch_renew')).toBe(true));
    expect(r.events.find((x) => x.type === 'orch_renew')).toMatchObject({ ok: true });
    expect(r.logs).toContain('[agty engine] renew "alpha": turn over (status shell)');
    expect(r.inbox).toEqual([{ name: 'alpha', text: expect.stringContaining('HANDOFF') }]);
  });

  it("renew on 'busy' waits until its timeout, then fails: record cleared, the handoff kept", async () => {
    // 2 s: the 200 ms "still waiting" check must not race the timeout on a loaded machine.
    const r = rig(undefined, { renewWaitMs: 2000 });
    const e = r.boot();
    await r.act(e, 'add', 'alpha', { folder: r.folder('alpha') });
    await r.act(e, 'start', 'alpha');
    const old = r.project(e, 'alpha')!;
    setStatus(r.home, old.bgId!, 'busy');
    expect(e.renew('alpha', 'HANDOFF', 'cli')).toEqual({ ok: true });
    await new Promise((res) => setTimeout(res, 200));
    expect(e.renewing('alpha')).toBe(true); // still waiting
    await waitFor(() => expect(r.events.some((x) => x.type === 'orch_renew')).toBe(true));
    expect(r.events.find((x) => x.type === 'orch_renew')).toMatchObject({
      ok: false,
      code: 'not_idle',
    });
    expect(r.inbox).toEqual([]);
    expect(r.failures).toEqual([['alpha', expect.stringContaining('턴이 끝나지 않아')]]);
    expect(r.project(e, 'alpha')!.sessionId).toBe(old.sessionId); // untouched
    expect(fs.readdirSync(renewals(r.home))).toEqual(['alpha.json.failed']);
    expect(
      JSON.parse(fs.readFileSync(path.join(renewals(r.home), 'alpha.json.failed'), 'utf-8')),
    ).toMatchObject({ message: 'HANDOFF' });
    expect(e.renewing('alpha')).toBe(false);
    // A restart does not resume a renewal that is over.
    e.dispose();
    const e2 = r.boot();
    expect(e2.renewing('alpha')).toBe(false);
  });

  it('renew of an unknown project or one in a terminal', async () => {
    const r = rig();
    const e = r.boot();
    expect(e.renew('ghost', '', 'cli')).toMatchObject({ ok: false, code: 'unknown_project' });
  });

  it('compaction nudge: after N boundaries, waits for an 85% refill once per conversation', async () => {
    const r = rig();
    const e = r.boot();
    await r.act(e, 'add', 'alpha', { folder: r.folder('alpha'), compactionNudge: 2 } as never);
    await r.act(e, 'add', 'beta', { folder: r.folder('beta') });
    await r.act(e, 'start', 'alpha');
    await r.act(e, 'start', 'beta');
    expect(r.project(e, 'alpha')).toMatchObject({ compactionNudge: 2 });
    const t = (name: string) =>
      transcriptPath(r.folder(name), r.project(e, name)!.sessionId!, r.home);
    const mark = '{"type":"system","subtype":"compact_boundary"}\n';
    const usage = (tokens: number) =>
      `${JSON.stringify({
        type: 'assistant',
        message: { model: 'claude-opus-4-8', usage: { input_tokens: tokens } },
      })}\n`;
    for (const n of ['alpha', 'beta']) {
      fs.mkdirSync(path.dirname(t(n)), { recursive: true });
      fs.writeFileSync(t(n), `{}\n${mark}`); // one compaction before the engine looked
    }
    e.refresh();
    expect(r.nudges).toEqual([]);
    // beta is not opted in: its compactions are counted (휴식) but it never nudges.
    fs.appendFileSync(t('alpha'), mark);
    e.refresh();
    // Negative control: the former count >= N rule would nudge here.
    expect(r.nudges).toEqual([]);
    expect(r.events.filter((x) => x.type === 'compacted')).toEqual([
      { type: 'compacted', source: 'engine', name: 'alpha', count: 2 },
    ]);
    // The office row carries the same count, so the stat's 압축 N/M agrees with the board (10-22 18:26).
    const counts = () =>
      Object.fromEntries(
        e.apply({ rooms: [], agents: [] }).agents.map((a) => [a.name, a.compactions]),
      );
    expect(counts()).toEqual({ alpha: 2, beta: 1 });
    fs.appendFileSync(t('alpha'), usage(100));
    e.refresh();
    expect(r.nudges).toEqual([]);
    fs.appendFileSync(t('alpha'), usage(312_000));
    e.refresh();
    expect(r.nudges).toEqual([['alpha', 2, 85]]);
    fs.appendFileSync(t('alpha'), usage(330_500));
    e.refresh();
    expect(r.nudges).toEqual([['alpha', 2, 85]]); // only one per session

    // renew starts a new conversation, whose counter and one-shot nudge reset.
    const old = r.project(e, 'alpha')!.sessionId;
    expect(e.renew('alpha', 'HANDOFF', 'test')).toEqual({ ok: true });
    await waitFor(() => expect(r.project(e, 'alpha')!.sessionId).not.toBe(old));
    fs.writeFileSync(t('alpha'), `{}\n${mark}`);
    e.refresh();
    fs.appendFileSync(t('alpha'), mark);
    e.refresh();
    expect(r.nudges).toEqual([['alpha', 2, 85]]);
    fs.appendFileSync(t('alpha'), usage(312_000));
    e.refresh();
    expect(r.nudges).toEqual([
      ['alpha', 2, 85],
      ['alpha', 2, 85],
    ]);
  });

  /** T-144: the shapes Claude writes for `/model` (real transcript 11-13 14:53, bodies replaced). */
  const tLine = (o: Record<string, unknown>) =>
    `${JSON.stringify({ parentUuid: null, isSidechain: false, timestamp: new Date().toISOString(), ...o })}\n`;
  const slashModel = (shown: string) =>
    tLine({ type: 'user', isMeta: true, message: { role: 'user', content: '<local-command-caveat>Caveat.</local-command-caveat>' } }) +
    tLine({
      type: 'user',
      message: {
        role: 'user',
        content: '<command-name>/model</command-name>\n            <command-message>model</command-message>\n            <command-args></command-args>',
      },
    }) +
    tLine({
      type: 'user',
      message: {
        role: 'user',
        content: `<local-command-stdout>Set model to \`${shown}\` and saved as your default for new sessions</local-command-stdout>`,
      },
    });
  const reply = (model: string, o: Record<string, unknown> = {}) =>
    tLine({ type: 'assistant', ...(model !== '<synthetic>' && { requestedModel: model }), message: { model, role: 'assistant', content: [{ type: 'text', text: 'x' }] }, ...o });

  /** T-144: the CLI's own model list (the initialize answer on this PC, 11-13, trimmed). */
  const MODEL_NAMES = [
    { value: 'default', displayName: 'Default (recommended)' },
    { value: 'opus', displayName: 'Opus 5.5' },
    { value: 'fable', displayName: 'Fable 5.2' },
    { value: 'claude-sonnet-4-6', displayName: 'Sonnet 4.6' },
  ];
  /** A rig whose CLI model list can be not loaded yet (`list.names = undefined`); `warmed` counts asks. */
  function t144(more: Partial<EngineOptions> = {}) {
    const list: { names?: typeof MODEL_NAMES; warmed: number } = { names: MODEL_NAMES, warmed: 0 };
    const r = rig(undefined, {}, {
      agentChoices: {
        discover: () => ({ claude: { models: [], efforts: [], ...(list.names && { modelNames: list.names }) } }),
        warm: () => void list.warmed++,
      },
      ...more,
    });
    return { ...r, list };
  }
  async function startAlpha(r: ReturnType<typeof t144>, model: string) {
    const e = r.boot();
    const f = r.folder('alpha');
    await r.act(e, 'add', 'alpha', { folder: f, model });
    await r.act(e, 'start', 'alpha');
    const t = () => transcriptPath(f, r.project(e, 'alpha')!.sessionId!, r.home);
    fs.mkdirSync(path.dirname(t()), { recursive: true });
    return { e, t };
  }
  const stored = (r: { home: string }) => loadRegistry(registryPath(r.home)).projects.find((p) => p.name === 'alpha')!;

  it('T-144: an explicit /model becomes the stored model; renew and a flagged resume start with it', async () => {
    const r = t144();
    const { e, t } = await startAlpha(r, 'claude-fable-5-2');
    fs.writeFileSync(t(), `{}\n${reply('claude-fable-5-2')}${reply('<synthetic>')}${slashModel('Opus 5.5')}${reply('claude-opus-5-5')}`);
    // restart's own look at the live conversation follows the switch (the job wakes as it is).
    expect(await r.act(e, 'restart', 'alpha')).toMatchObject({ ok: true });
    expect(r.project(e, 'alpha')).toMatchObject({ model: 'opus' });
    expect(r.project(e, 'alpha')).not.toHaveProperty('modelSwitchAt'); // the office row never carries it
    expect(stored(r).modelSwitchAt).toEqual(expect.any(Number));
    // renew: a new conversation, started with the conversation's model.
    const old = r.project(e, 'alpha')!.sessionId;
    expect(e.renew('alpha', 'HANDOFF', 'test')).toEqual({ ok: true });
    await waitFor(() => expect(r.project(e, 'alpha')!.sessionId).not.toBe(old));
    expect(r.bgCalls().at(-1)!.argv).toEqual(['--bg', '-n', 'alpha', '--model', 'opus']);
    // a resume that carries flags (its job is gone) too.
    const sid = r.project(e, 'alpha')!.sessionId!;
    fs.mkdirSync(path.dirname(t()), { recursive: true });
    fs.writeFileSync(t(), '{}\n');
    await r.act(e, 'stop', 'alpha');
    r.fake(['rm', sid.slice(0, 8)]);
    expect(await r.act(e, 'start', 'alpha')).toMatchObject({ ok: true });
    expect(r.bgCalls().at(-1)!.argv).toEqual(['--bg', '-n', 'alpha', '--resume', sid, '--model', 'opus']);
    expect(r.project(e, 'alpha')).toMatchObject({ model: 'opus' });
  });

  it.each([1, 2, 3, 4, 5])(
    'T-144: /model to a busy lead (a reply in flight on the old model), read in two parts cut after line %i: the listed value',
    async (k) => {
      const r = t144();
      const { e, t } = await startAlpha(r, 'claude-fable-5-2');
      const toolResult = tLine({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] } });
      const lines = [...slashModel('Opus 5.5').split(/(?<=\n)/).slice(1), reply('claude-fable-5-2'), toolResult, reply('claude-opus-5-5')];
      fs.writeFileSync(t(), `{}\n${lines.slice(0, k).join('')}`);
      e.refresh();
      expect(r.project(e, 'alpha')!.model).not.toBe('claude-opus-5-5'); // never a reply's id
      fs.appendFileSync(t(), lines.slice(k).join(''));
      e.refresh();
      expect(stored(r)).toMatchObject({ model: 'opus', modelSwitchAt: expect.any(Number) });
    },
  );

  it('T-144 controls: no /model keeps the record; no list yet waits and asks for it; Default is not stored', async () => {
    const r = t144();
    const { e, t } = await startAlpha(r, 'claude-fable-5-2');
    fs.writeFileSync(t(), `{}\n${reply('claude-sonnet-4-6')}${reply('<synthetic>')}${reply('claude-opus-5-5', { isSidechain: true })}`);
    expect(await r.act(e, 'restart', 'alpha')).toMatchObject({ ok: true });
    const old = r.project(e, 'alpha')!.sessionId;
    expect(e.renew('alpha', 'HANDOFF', 'test')).toEqual({ ok: true });
    await waitFor(() => expect(r.project(e, 'alpha')!.sessionId).not.toBe(old));
    expect(r.bgCalls().at(-1)!.argv).toEqual(['--bg', '-n', 'alpha', '--model', 'claude-fable-5-2']);
    // The new conversation's /model before the CLI's list is loaded: nothing stored, the list asked for.
    r.list.names = undefined;
    fs.mkdirSync(path.dirname(t()), { recursive: true });
    fs.writeFileSync(t(), `{}\n${slashModel('Opus 5.5')}`);
    e.refresh();
    expect(r.project(e, 'alpha')).toMatchObject({ model: 'claude-fable-5-2' });
    expect(r.list.warmed).toBeGreaterThan(0);
    // The list arrives: the next look settles it, the file not grown.
    r.list.names = MODEL_NAMES;
    e.refresh();
    expect(r.project(e, 'alpha')).toMatchObject({ model: 'opus' });
    // Default (recommended): `--model default` was never checked, so the record stays.
    fs.appendFileSync(t(), slashModel('Default (recommended)'));
    e.refresh();
    expect(r.project(e, 'alpha')).toMatchObject({ model: 'opus' });
  });

  it('T-144: a read-only daemon never writes a followed /model', async () => {
    const r = t144();
    const { e, t } = await startAlpha(r, 'claude-fable-5-2');
    (e as unknown as { opts: EngineOptions }).opts.readOnly = true;
    r.list.names = undefined;
    fs.writeFileSync(t(), `{}\n${slashModel('Opus 5.5')}`);
    e.refresh();
    expect(r.list.warmed).toBe(0); // no CLI probe either
    r.list.names = MODEL_NAMES;
    fs.appendFileSync(t(), reply('claude-opus-5-5'));
    e.refresh();
    expect(stored(r).model).toBe('claude-fable-5-2');
  });

  it('T-144: a /model waiting for the list, then a form edit, then the file grows and the list arrives: the form value stays', async () => {
    const r = t144();
    const { e, t } = await startAlpha(r, 'claude-fable-5-2');
    r.list.names = undefined;
    fs.writeFileSync(t(), `{}\n${slashModel('Opus 5.5')}`);
    e.refresh();
    expect(await r.act(e, 'edit', 'alpha', { model: 'claude-sonnet-4-6' })).toMatchObject({ ok: true });
    r.list.names = MODEL_NAMES;
    fs.appendFileSync(t(), reply('claude-opus-5-5'));
    e.refresh();
    expect(r.project(e, 'alpha')).toMatchObject({ model: 'claude-sonnet-4-6' });
  });

  it('T-144: a /model to a name the loaded list does not have keeps the record and says so', async () => {
    const r = t144();
    const { e, t } = await startAlpha(r, 'claude-fable-5-2');
    fs.writeFileSync(t(), `{}\n${slashModel('Opus 9')}`);
    e.refresh();
    expect(r.project(e, 'alpha')).toMatchObject({ model: 'claude-fable-5-2' });
    expect(r.logs.filter((l) => l.includes('/model to "Opus 9" is not in the CLI\'s list'))).toEqual([
      '[agty engine] "alpha": /model to "Opus 9" is not in the CLI\'s list, the stored model stays claude-fable-5-2',
    ]);
  });

  it('T-144: a form edit after a /model the engine had not looked at yet wins, also at a daemon restart', async () => {
    const r = t144();
    const { e, t } = await startAlpha(r, 'claude-fable-5-2');
    r.list.names = undefined; // the /model is seen but cannot settle before the edit
    fs.writeFileSync(t(), `{}\n${slashModel('Opus 5.5')}`);
    e.refresh();
    expect(await r.act(e, 'edit', 'alpha', { model: 'claude-sonnet-4-6' })).toMatchObject({ ok: true });
    r.list.names = MODEL_NAMES;
    e.refresh();
    expect(r.project(e, 'alpha')).toMatchObject({ model: 'claude-sonnet-4-6' });
    e.dispose();
    const e2 = r.boot(); // its first look reads the whole conversation
    e2.refresh();
    expect(r.project(e2, 'alpha')).toMatchObject({ live: true, model: 'claude-sonnet-4-6' });
  });

  /** T-144: `/model` to Opus is followed (record `first`), the form then sets Sonnet, and the daemon
   *  restarts (a new Engine over the same HOME) while the session and its transcript stay. */
  async function formEditThenRestart(first: string) {
    const r = t144();
    const { e, t } = await startAlpha(r, first);
    fs.writeFileSync(t(), `{}\n${slashModel('Opus 5.5')}${reply('claude-opus-5-5')}`);
    e.refresh();
    expect(r.project(e, 'alpha')).toMatchObject({ model: 'opus' });
    expect(await r.act(e, 'edit', 'alpha', { model: 'claude-sonnet-4-6' })).toMatchObject({ ok: true });
    e.dispose();
    const e2 = r.boot();
    e2.refresh();
    expect(r.project(e2, 'alpha')).toMatchObject({ live: true, model: 'claude-sonnet-4-6' });
    return { r, e2, t: t() };
  }

  it('T-144: a followed /model is not followed again: the form edit after it survives a daemon restart and a renew', async () => {
    const { r, e2 } = await formEditThenRestart('claude-fable-5-2');
    const old = r.project(e2, 'alpha')!.sessionId;
    expect(e2.renew('alpha', 'HANDOFF', 'test')).toEqual({ ok: true });
    await waitFor(() => expect(r.project(e2, 'alpha')!.sessionId).not.toBe(old));
    expect(r.bgCalls().at(-1)!.argv).toEqual(['--bg', '-n', 'alpha', '--model', 'claude-sonnet-4-6']);
  });

  it('T-144: after that, a newer /model in the same conversation is followed', async () => {
    const { r, e2, t } = await formEditThenRestart('claude-fable-5-2');
    fs.appendFileSync(t, `${slashModel('Fable 5.2')}${reply('claude-fable-5-2')}`);
    e2.refresh();
    expect(r.project(e2, 'alpha')).toMatchObject({ model: 'fable' });
  });

  it('T-144: a /model to the model already stored, then a form edit, survives a restart', async () => {
    await formEditThenRestart('opus');
  });

  it('COMPACT-COFFEE: a row is compacting from the spinner seen until it goes or the boundary is counted', async () => {
    const r = rig();
    const e = r.boot();
    await r.act(e, 'add', 'alpha', { folder: r.folder('alpha') });
    await r.act(e, 'start', 'alpha');
    const t = transcriptPath(r.folder('alpha'), r.project(e, 'alpha')!.sessionId!, r.home);
    fs.mkdirSync(path.dirname(t), { recursive: true });
    fs.writeFileSync(t, '{}\n');
    e.refresh();
    let spinner = false;
    for (const a of (e as unknown as { agents: Map<string, AgentProvider> }).agents.values())
      a.compacting = () => Promise.resolve(spinner);
    // Negative control: no spinner, no compacting.
    expect(await e.lookForCompacting()).toBe(false);
    expect(e.compacting('alpha')).toBe(false);
    spinner = true;
    expect(await e.lookForCompacting()).toBe(true);
    expect(e.compacting('alpha')).toBe(true);
    expect(await e.lookForCompacting()).toBe(false); // no change, no news
    // The boundary ends it, even while the screen still shows the spinner a moment longer.
    fs.appendFileSync(t, '{"type":"system","subtype":"compact_boundary"}\n');
    e.refresh();
    expect(e.compacting('alpha')).toBe(false);
    expect(await e.lookForCompacting()).toBe(false);
    expect(e.compacting('alpha')).toBe(false);
    // The spinner gone, then a new compaction: compacting again; nobody watching forgets it.
    spinner = false;
    await e.lookForCompacting();
    spinner = true;
    expect(await e.lookForCompacting()).toBe(true);
    expect(await e.lookForCompacting(true)).toBe(true);
    expect(e.compacting('alpha')).toBe(false);
  });

  it('compaction nudge: the fill from before the Mth boundary, or a sub-agent, is not a refill', async () => {
    const r = rig();
    const e = r.boot();
    await r.act(e, 'add', 'alpha', { folder: r.folder('alpha'), compactionNudge: 2 } as never);
    await r.act(e, 'start', 'alpha');
    const transcript = transcriptPath(r.folder('alpha'), r.project(e, 'alpha')!.sessionId!, r.home);
    const mark = '{"type":"system","subtype":"compact_boundary"}\n';
    const usage = (tokens: number, sidechain = false) =>
      `${JSON.stringify({
        type: 'assistant',
        ...(sidechain && { isSidechain: true }),
        message: { model: 'claude-opus-4-8', usage: { input_tokens: tokens } },
      })}\n`;
    fs.mkdirSync(path.dirname(transcript), { recursive: true });
    fs.writeFileSync(transcript, `{}\n${mark}`);
    e.refresh();
    fs.appendFileSync(transcript, `${usage(312_000)}${mark}`); // full, then the Mth compaction
    e.refresh();
    // The summary lands before the next turn: the newest usage is still the full one.
    fs.appendFileSync(transcript, '{"type":"user","message":{"content":"summary"}}\n');
    e.refresh();
    expect(r.nudges).toEqual([]);
    fs.appendFileSync(transcript, usage(100_000)); // the main chain, after the compaction
    fs.appendFileSync(transcript, usage(312_000, true)); // a sub-agent's turn
    e.refresh();
    expect(r.nudges).toEqual([]);
    // No model named: no window, so no fill.
    fs.appendFileSync(
      transcript,
      '{"type":"assistant","message":{"usage":{"input_tokens":312000}}}\n',
    );
    e.refresh();
    expect(r.nudges).toEqual([]);
    fs.appendFileSync(transcript, usage(319_500));
    e.refresh();
    expect(r.nudges).toEqual([['alpha', 2, 87]]);
  });

  it('compaction nudge: a daemon restart does not nudge again a conversation already refilled', async () => {
    const r = rig();
    const e1 = r.boot();
    await r.act(e1, 'add', 'alpha', { folder: r.folder('alpha'), compactionNudge: 2 } as never);
    await r.act(e1, 'start', 'alpha');
    const transcript = transcriptPath(
      r.folder('alpha'),
      r.project(e1, 'alpha')!.sessionId!,
      r.home,
    );
    const mark = '{"type":"system","subtype":"compact_boundary"}\n';
    const usage = (tokens: number) =>
      `${JSON.stringify({
        type: 'assistant',
        message: { model: 'claude-opus-4-8', usage: { input_tokens: tokens } },
      })}\n`;
    fs.mkdirSync(path.dirname(transcript), { recursive: true });
    fs.writeFileSync(transcript, `{}\n${mark}${mark}`);
    e1.refresh();
    fs.appendFileSync(transcript, usage(330_500));
    e1.refresh();
    expect(r.nudges).toEqual([['alpha', 2, 90]]);
    e1.dispose(); // the daemon restarts; the session keeps running (writing its handoff)

    const e2 = r.boot();
    await waitFor(() => expect(r.project(e2, 'alpha')!.live).toBe(true));
    e2.refresh();
    fs.appendFileSync(transcript, usage(334_000));
    e2.refresh();
    expect(r.nudges).toEqual([['alpha', 2, 90]]);
    // It compacted anyway: the fallback still reminds it.
    fs.appendFileSync(transcript, mark);
    e2.refresh();
    expect(r.nudges).toEqual([
      ['alpha', 2, 90],
      ['alpha', 3, null], // no refill measured: the text must not claim one
    ]);
  });

  it('T-96: nudgeText claims a refill only when one was measured', () => {
    const measured = nudgeText(2, 87);
    expect(measured).toContain('컴팩션을 2번 거친 뒤 컨텍스트가 다시 87% 찼다');
    const passed = nudgeText(3, null);
    expect(passed).toContain('컴팩션을 3번 거쳐 정해 둔 횟수를 넘었다');
    expect(passed).not.toMatch(/\d+% 찼다|다시 .*찼다/);
    // The instruction after the claim is the same.
    const rest = (t: string) => t.slice(t.indexOf('. 하던') + 2);
    expect(rest(passed)).toBe(rest(measured));
  });

  it('compaction nudge falls back at the next boundary when the refill was missed', async () => {
    const r = rig();
    const e = r.boot();
    await r.act(e, 'add', 'alpha', { folder: r.folder('alpha'), compactionNudge: 2 } as never);
    await r.act(e, 'start', 'alpha');
    const transcript = transcriptPath(r.folder('alpha'), r.project(e, 'alpha')!.sessionId!, r.home);
    const mark = '{"type":"system","subtype":"compact_boundary"}\n';
    fs.mkdirSync(path.dirname(transcript), { recursive: true });
    fs.writeFileSync(transcript, `{}\n${mark}`);
    e.refresh(); // baseline: pre-existing compaction is never a nudge
    fs.appendFileSync(transcript, mark);
    e.refresh(); // Mth boundary leaves an empty context
    expect(r.nudges).toEqual([]);
    // The daemon did not refresh while the context was full; its next boundary
    // must replace a fourth compaction with the renew reminder.
    fs.appendFileSync(transcript, mark);
    e.refresh();
    expect(r.nudges).toEqual([['alpha', 3, null]]);
    // 0 turns it off.
    expect(await r.act(e, 'edit', 'alpha', { compactionNudge: 0 } as never)).toMatchObject({
      ok: true,
    });
    expect(r.project(e, 'alpha')!.compactionNudge).toBeUndefined();
  });
});

describe('engine watch (T-0091): a wantRunning session that dies while the daemon runs comes back', () => {
  const WATCH = { ...FAST, watchMs: 100, adoptMs: 500 };
  const WAIT = { timeout: 30_000, interval: 25 };
  /** An engine that watches; hooks recorded; a clock tests can move. */
  function rig(timing: Partial<typeof WATCH> = WATCH) {
    const inbox: Array<{ name: string; text: string }> = [];
    const events: Array<Record<string, unknown>> = [];
    const clock = { t: Date.now() };
    const s = setup({
      extra: {
        timing,
        now: () => clock.t,
        writeInbox: (name, text) => (inbox.push({ name, text }), true),
        event: (type, source, fields) => events.push({ type, source, ...fields }),
      },
    });
    return { ...s, inbox, events, clock };
  }
  const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it('adopts a Claude daemon respawn of the same background session without reviving it', async () => {
    // The replacement is written by this test after it spawns a process: the adoption window must not
    // close on a starved CPU while that happens (a revive would then win, which is another test).
    const r = rig({ ...WATCH, adoptMs: 10_000 });
    const e = r.boot();
    await r.act(e, 'add', 'alpha', { folder: r.folder('alpha') });
    await r.act(e, 'start', 'alpha');
    const sid = r.project(e, 'alpha')!.sessionId!;
    r.transcript(r.folder('alpha'), sid);
    const [oldFile] = fs.readdirSync(path.join(r.home, '.claude', 'sessions'));
    const old = JSON.parse(
      fs.readFileSync(path.join(r.home, '.claude', 'sessions', oldFile), 'utf-8'),
    ) as Record<string, unknown>;
    const starts = r.bgCalls().length;
    const events = r.events.length;

    killFakeSessions(r.home);
    await pause(150); // the watcher sees the old pid gone before Claude's replacement appears
    const pid = liveProcess({ ...process.env, HOME: r.home });
    fs.writeFileSync(
      path.join(r.home, '.claude', 'sessions', `${pid}.json`),
      JSON.stringify({ ...old, pid, procStart: procStart(pid) }),
    );

    await waitFor(() => {
      expect(r.project(e, 'alpha')).toMatchObject({ live: true, sessionId: sid });
    }, WAIT);
    // The session shows as live from its file; the adoption's own event follows when the engine has matched it.
    await waitFor(() => expect(r.events.length).toBeGreaterThan(events), WAIT);
    expect(r.bgCalls()).toHaveLength(starts);
    expect(readLiveSessions(r.home).find((s) => s.sessionId === sid)?.pid).toBe(pid);
    expect(r.inbox).toEqual([]);
    expect(r.events.slice(events)).toEqual([
      {
        type: 'orch_start',
        source: 'engine',
        name: 'alpha',
        session_id: sid,
        resumed: true,
        remote_control: false,
      },
    ]);
  });

  it('negative control: a killed session with no replacement goes through the existing revive path', async () => {
    const r = rig({ ...WATCH, adoptMs: 100 });
    const e = r.boot();
    await r.act(e, 'add', 'alpha', { folder: r.folder('alpha') });
    await r.act(e, 'start', 'alpha');
    const sid = r.project(e, 'alpha')!.sessionId!;
    r.transcript(r.folder('alpha'), sid); // the conversation has a message: it resumes
    const before = r.bgCalls().length;
    killFakeSessions(r.home); // OOM kill / the claude daemon died: file and job stay, pid gone
    await waitFor(() => expect(r.bgCalls().length).toBeGreaterThan(before), WAIT);
    await waitFor(() => expect(r.project(e, 'alpha')!.live).toBe(true), WAIT);
    expect(
      r
        .bgCalls()
        .slice(before)
        .map((c) => c.argv),
    ).toEqual([['--bg', '--resume', sid]]);
    expect(r.inbox).toEqual([
      {
        name: 'alpha',
        text: expect.stringMatching(
          /^\[agty 자동 복구 · [\d: -]+\] 같은 부팅에서 세션이 꺼져 다시 띄웠다/,
        ),
      },
    ]);
    await pause(400); // more checks, all alive
    expect(r.logs.filter((l) => l.includes('revive'))).toEqual([
      `[agty engine] revive "alpha": ok bg=${sid.slice(0, 8)}`,
    ]);
  });

  it('an idle retirement rests with no revive prompt; the next messenger message wakes and types directly', async () => {
    const r = rig();
    const e = r.boot();
    await r.act(e, 'add', 'alpha', { folder: r.folder('alpha') });
    await r.act(e, 'start', 'alpha');
    const sid = r.project(e, 'alpha')!.sessionId!;
    fs.writeFileSync(
      path.join(r.home, '.claude', 'daemon.log'),
      `[2026-10-22T19:05:10Z] bg retire ${sid.slice(0, 8)}: idle-prompt, idle 8h\n`,
    );
    const before = r.bgCalls().length;
    killFakeSessions(r.home);
    await waitFor(
      () =>
        expect(r.project(e, 'alpha')).toMatchObject({
          live: false,
          downNote: 'Claude 가 오래 쉬어 내림 · 메시지가 오면 다시 켬',
        }),
      WAIT,
    );
    expect(r.bgCalls()).toHaveLength(before);
    expect(r.inbox).toEqual([]);

    const typed: string[] = [];
    const messenger = new Messenger({
      home: r.home,
      engine: e,
      typist: { type: (_id, text) => (typed.push(text), Promise.resolve('typed')) },
      events: new EngineEvents(eventsPath(r.home)),
      timing: { tickMs: 20, retryMs: 50, ifIdleMs: 10 * 60_000, quietMs: 5_000 },
    });
    messenger.start();
    cleanup.push(() => messenger.dispose());
    expect(
      await messenger.send({ to: 'alpha', text: 'continue from here', from: null, source: 'cli', ifIdle: false }),
    ).toMatchObject({ ok: true, delivered: 'pane' });
    expect(r.bgCalls()).toHaveLength(before + 1);
    await waitFor(() => expect(typed).toHaveLength(1));
    expect(typed).toHaveLength(1);
    expect(typed[0]).toContain('\ncontinue from here');
    expect(typed[0]).not.toContain('자동 복구');
    expect(r.inbox).toEqual([]);
    // T-216: a message's wake stays the engine's own start (TOKEN-GUARD provenance).
    expect(r.events.filter((x) => x.type === 'orch_start').at(-1)).toMatchObject({ source: 'messenger', by: 'engine' });
  });

  it('an always-on idle retirement resumes without a prompt and does not consume revive attempts', async () => {
    const r = rig();
    const e = r.boot();
    await r.act(e, 'add', 'alpha', { folder: r.folder('alpha'), alwaysOn: true });
    await r.act(e, 'start', 'alpha');
    const sid = r.project(e, 'alpha')!.sessionId!;
    r.transcript(r.folder('alpha'), sid);
    fs.writeFileSync(
      path.join(r.home, '.claude', 'daemon.log'),
      `[2026-10-22T19:05:10Z] bg retire ${sid.slice(0, 8)}: settled, idle 8h\n`,
    );
    const before = r.bgCalls().length;
    killFakeSessions(r.home);
    await waitFor(() => expect(r.bgCalls()).toHaveLength(before + 1), WAIT);
    await waitFor(() => expect(r.project(e, 'alpha')!.live).toBe(true), WAIT);
    expect(r.inbox).toEqual([]);
    expect(r.bgCalls().at(-1)).toMatchObject({ argv: ['--bg', '--resume', sid], stdin: '' });
    expect(r.project(e, 'alpha')!.downNote).toBeUndefined();
  });

  it('TOKEN-GUARD (S-04): an always-on session that keeps dying behind a stale idle-retire line is bounded', async () => {
    const r = rig();
    const e = r.boot();
    await r.act(e, 'add', 'alpha', { folder: r.folder('alpha'), alwaysOn: true });
    await r.act(e, 'start', 'alpha');
    const sid = r.project(e, 'alpha')!.sessionId!;
    r.transcript(r.folder('alpha'), sid);
    fs.writeFileSync(
      path.join(r.home, '.claude', 'daemon.log'),
      `[2026-10-22T19:05:10Z] bg retire ${sid.slice(0, 8)}: settled, idle 8h\n`,
    );
    // Dies a minute after every resume: the old line still names the conversation.
    for (let i = 0; i < 12; i++) {
      if (r.project(e, 'alpha')!.live) killFakeSessions(r.home);
      r.clock.t += 60_000;
      await pause(1_200);
    }
    expect(r.bgCalls().length).toBeLessThanOrEqual(1 + 4);
    expect(r.project(e, 'alpha')!.downNote).toBeDefined();
    expect(r.inbox).toEqual([]); // these resumes carry no prompt either way
  });

  it('startup recognizes an idle-retire log and keeps the persisted resting project down after restart', async () => {
    const r = rig();
    const folder = r.folder('alpha');
    const sid = '377f7c98-aabb-4cdd-8eff-001122334455';
    saveRegistry(registryPath(r.home), [
      { name: 'alpha', folder, wantRunning: true, sessionId: sid, backgroundId: sid.slice(0, 8) },
    ]);
    fs.mkdirSync(path.join(r.home, '.claude'), { recursive: true });
    fs.writeFileSync(
      path.join(r.home, '.claude', 'daemon.log'),
      `[2026-10-22T19:05:10Z] bg retire ${sid.slice(0, 8)}: settled, idle 8h\n`,
    );
    const e = r.boot();
    await waitFor(
      () => expect(r.project(e, 'alpha')!.downNote).toBe('Claude 가 오래 쉬어 내림 · 메시지가 오면 다시 켬'),
      WAIT,
    );
    expect(r.bgCalls()).toEqual([]);
    e.dispose();
    const afterRestart = r.boot();
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(r.project(afterRestart, 'alpha')!.downNote).toBe(
      'Claude 가 오래 쉬어 내림 · 메시지가 오면 다시 켬',
    );
    expect(r.bgCalls()).toEqual([]);
  });

  it('a check with everything alive spawns nothing', async () => {
    const r = rig();
    const e = r.boot();
    await r.act(e, 'add', 'alpha', { folder: r.folder('alpha') });
    await r.act(e, 'start', 'alpha');
    const calls = engineCalls(r.home).length;
    await pause(600); // ~6 checks
    expect(engineCalls(r.home)).toHaveLength(calls);
    expect(r.logs.filter((l) => l.includes('watch') || l.includes('revive'))).toEqual([]);
  });

  it('a session the user stopped stays stopped; so does one that was never on', async () => {
    const r = rig();
    const e = r.boot();
    for (const n of ['alpha', 'beta']) await r.act(e, 'add', n, { folder: r.folder(n) });
    await r.act(e, 'start', 'alpha');
    await r.act(e, 'stop', 'alpha');
    const calls = engineCalls(r.home).length;
    await pause(600);
    expect(engineCalls(r.home)).toHaveLength(calls);
    expect(r.project(e, 'alpha')).toMatchObject({ live: false, wantRunning: false });
    expect(r.project(e, 'beta')!.live).toBe(false);
    expect(r.inbox).toEqual([]);
  });

  it('the Claude daemon gone: the sessions it held come back', async () => {
    if (process.platform !== 'linux') return;
    const r = rig();
    const e = r.boot();
    for (const n of ['alpha', 'beta']) {
      await r.act(e, 'add', n, { folder: r.folder(n) });
      await r.act(e, 'start', n);
    }
    const pid = liveProcess();
    fs.writeFileSync(
      path.join(r.home, '.claude/daemon.lock'),
      JSON.stringify({ pid, procStart: procStart(pid) }),
    );
    // The watch has seen the daemon up (a fixed 250 ms pause missed it on a loaded machine, 10-22 gate).
    await waitFor(
      () => expect((e as unknown as { daemonWasUp: boolean }).daemonWasUp).toBe(true),
      WAIT,
    );
    process.kill(pid, 'SIGKILL');
    const before = r.bgCalls().length;
    killFakeSessions(r.home);
    await waitFor(() => expect(r.bgCalls().length).toBe(before + 2), WAIT);
    await waitFor(() => {
      expect(r.project(e, 'alpha')!.live).toBe(true);
      expect(r.project(e, 'beta')!.live).toBe(true);
    }, WAIT);
    expect(r.logs.filter((l) => l.includes('claude daemon is gone'))).toHaveLength(1);
    expect(r.inbox.map((m) => m.name).sort()).toEqual(['alpha', 'beta']);
  });

  it('3 deaths in 10 minutes: left down and marked, one log line, one notice; a manual start clears it', async () => {
    const r = rig({ ...WATCH, watchMs: 0 });
    const e = r.boot();
    const watch = () => (e as unknown as { watch(): Promise<void> }).watch();
    const waitForDeath = () => waitFor(() => expect(readLiveSessions(r.home)).toEqual([]), WAIT);
    const watchAfterDeath = async () => {
      const exits = r.events.filter((event) => event.type === 'orch_exit').length;
      await watch(); // Starts the bounded same-conversation adoption look.
      await waitFor(
        () => expect(r.events.filter((event) => event.type === 'orch_exit')).toHaveLength(exits + 1),
        WAIT,
      );
      await watch(); // The completed look found no replacement, so revive it now.
    };
    await r.act(e, 'add', 'alpha', { folder: r.folder('alpha') });
    await r.act(e, 'start', 'alpha');
    await waitFor(() => expect(r.project(e, 'alpha')!.live).toBe(true), WAIT);
    for (let n = 1; n <= 2; n++) {
      killFakeSessions(r.home);
      await waitForDeath();
      r.clock.t += 60_000;
      await watchAfterDeath();
      expect(r.bgCalls()).toHaveLength(1 + n);
      await waitFor(() => expect(r.project(e, 'alpha')!.live).toBe(true), WAIT);
    }
    killFakeSessions(r.home); // the third death
    await waitForDeath();
    await watchAfterDeath();
    expect(r.project(e, 'alpha')).toMatchObject({
      live: false,
      wantRunning: true,
      downNote: expect.stringContaining('자꾸 꺼져서 다시 띄우지 않아요'),
    });
    const calls = engineCalls(r.home).length;
    const logs = r.logs.length;
    const events = r.events.length;
    await watch(); // a later watch pass leaves the crash-loop marker alone
    expect(engineCalls(r.home)).toHaveLength(calls);
    expect(r.logs).toHaveLength(logs);
    expect(r.events).toHaveLength(events);
    expect(r.logs.filter((l) => l.includes('left down'))).toHaveLength(1);
    expect(r.events.filter((x) => x.type === 'orch_giveup')).toEqual([
      { type: 'orch_giveup', source: 'engine', name: 'alpha', error: expect.any(String), reason: 'crash_loop' },
    ]);
    const messenger = new Messenger({
      home: r.home,
      engine: e,
      typist: { type: () => Promise.resolve('typed') },
      events: new EngineEvents(eventsPath(r.home)),
      timing: { tickMs: 20, retryMs: 50, ifIdleMs: 10 * 60_000, quietMs: 5_000 },
      log: () => undefined,
    });
    cleanup.push(() => messenger.dispose());
    expect(await messenger.send({ to: 'alpha', text: 'do not restart', from: null, source: 'cli', ifIdle: false })).toMatchObject({
      ok: true,
      delivered: 'inbox',
      reason: 'off',
    });
    expect(r.bgCalls()).toHaveLength(3);
    // A manual start clears the mark, and the count starts over.
    expect((await r.act(e, 'start', 'alpha')).ok).toBe(true);
    expect(r.project(e, 'alpha')!.downNote).toBeUndefined();
    expect(r.project(e, 'alpha')!.live).toBe(true);
    const again = r.bgCalls().length;
    killFakeSessions(r.home);
    await waitForDeath();
    await watchAfterDeath();
    expect(r.bgCalls().length).toBeGreaterThan(again); // revived again
  });

  it('deaths older than the window do not count', async () => {
    const r = rig();
    const e = r.boot();
    await r.act(e, 'add', 'alpha', { folder: r.folder('alpha') });
    await r.act(e, 'start', 'alpha');
    for (let n = 1; n <= 4; n++) {
      killFakeSessions(r.home);
      r.clock.t += 11 * 60_000;
      await waitFor(() => expect(r.bgCalls()).toHaveLength(1 + n), WAIT);
      await waitFor(() => expect(r.project(e, 'alpha')!.live).toBe(true), WAIT);
    }
    expect(r.project(e, 'alpha')!.downNote).toBeUndefined();
  });

  it('a revive that keeps failing is tried twice, then left down with its last error', async () => {
    const r = rig();
    const e = r.boot();
    const rules = path.join(r.home, 'rules.md');
    fs.writeFileSync(rules, '# rules\n');
    await r.act(e, 'add', 'alpha', { folder: r.folder('alpha'), rulesFile: rules });
    await r.act(e, 'start', 'alpha');
    killFakeSessions(r.home);
    fs.rmSync(rules); // every start now fails on the missing rules file
    await waitFor(() => expect(r.logs.filter((l) => l.includes('revive "alpha": failed'))).toHaveLength(1), WAIT);
    r.clock.t += 60_000; // TOKEN-GUARD: the second try waits out its backoff
    await waitFor(() => expect(r.project(e, 'alpha')!.downNote).toBeDefined(), WAIT);
    expect(r.project(e, 'alpha')!.downNote).toContain('규칙 파일');
    expect(r.logs.filter((l) => l.includes('revive "alpha": failed'))).toHaveLength(2);
    expect(r.logs.filter((l) => l.includes('left down'))).toHaveLength(1);
    expect(r.bgCalls()).toHaveLength(1); // no claude run was spent on a start that cannot work
  });

  it('a project waiting on a trust answer is not tried again', async () => {
    const r = rig();
    const e = r.boot();
    const f = r.folder('alpha');
    await r.act(e, 'add', 'alpha', { folder: f });
    await r.act(e, 'start', 'alpha');
    killFakeSessions(r.home);
    fs.writeFileSync(path.join(f, '.fake-untrusted'), ''); // every start now fails
    await waitFor(() => expect(r.project(e, 'alpha')!.needsTrust).toBe(true), WAIT);
    const calls = engineCalls(r.home).length;
    await pause(500);
    expect(engineCalls(r.home)).toHaveLength(calls); // trust is a person's answer
    expect(r.project(e, 'alpha')!.downNote).toBeUndefined();
  });

  it('a live session whose file cannot be read (mid-write, a newer shape) is not revived', async () => {
    const r = rig();
    const e = r.boot();
    await r.act(e, 'add', 'alpha', { folder: r.folder('alpha') });
    await r.act(e, 'start', 'alpha');
    const dir = path.join(r.home, '.claude/sessions');
    const [file] = fs.readdirSync(dir).map((f) => path.join(dir, f));
    const json = fs.readFileSync(file, 'utf-8');
    const calls = engineCalls(r.home).length;
    // Claude Code rewrites the file in place; a newer build may write a shape this one does not read.
    for (const text of [json.slice(0, 20), JSON.stringify({ ...JSON.parse(json), kind: 'bg2' })]) {
      fs.writeFileSync(file, text);
      await pause(500); // several checks
      expect(engineCalls(r.home)).toHaveLength(calls); // no second process for the conversation
      expect(r.inbox).toEqual([]);
    }
    expect(r.project(e, 'alpha')!.downNote).toBeUndefined();
  });

  // TOKEN-GUARD (TG-03): every revive is a resumed conversation plus the 자동 복구 turn. A session
  // that dies every 6 minutes never made 3 deaths inside the 10-minute window, so it came back
  // forever; and the give-up lived in memory, so each daemon restart brought it back again.
  /** Kill the session whenever it is live, then let `step` of fake time pass; `n` times. */
  async function crashLoop(r: ReturnType<typeof rig>, e: Engine, n: number, step = 6 * 60_000) {
    for (let i = 0; i < n; i++) {
      if (r.project(e, 'alpha')!.live) killFakeSessions(r.home);
      r.clock.t += step;
      await pause(1_200); // past the adoption look (adoptMs) and several watch passes
    }
  }

  it('TOKEN-GUARD: a session dying every 6 minutes is left down after the day cap, reported once', async () => {
    const r = rig();
    const e = r.boot();
    await r.act(e, 'add', 'alpha', { folder: r.folder('alpha') });
    await r.act(e, 'start', 'alpha');
    await crashLoop(r, e, 14);
    expect(r.bgCalls().length).toBeLessThanOrEqual(1 + 6); // the start + at most 6 revives a day
    await waitFor(() => expect(r.project(e, 'alpha')!.downNote).toBeDefined(), WAIT);
    expect(r.inbox.length).toBeLessThanOrEqual(6);
    expect(r.events.filter((x) => x.type === 'orch_giveup')).toEqual([
      expect.objectContaining({ reason: 'day_cap' }),
    ]);
    // Every engine-made start says so (provenance), never a prompt body.
    const revives = r.events.filter((x) => x.type === 'orch_start' && x.source === 'revive');
    expect(revives.length).toBeGreaterThan(0);
    for (const x of revives) expect(x).toMatchObject({ by: 'engine', revives_24h: expect.any(Number) });
  });

  it('TOKEN-GUARD: the give-up survives a daemon restart: no revive, no notice, no second report', async () => {
    const r = rig();
    const e = r.boot();
    await r.act(e, 'add', 'alpha', { folder: r.folder('alpha') });
    await r.act(e, 'start', 'alpha');
    for (let n = 1; n <= 2; n++) {
      killFakeSessions(r.home);
      r.clock.t += 2 * 60_000;
      await waitFor(() => expect(r.bgCalls()).toHaveLength(1 + n), WAIT);
      await waitFor(() => expect(r.project(e, 'alpha')!.live).toBe(true), WAIT);
    }
    killFakeSessions(r.home); // the third death in 10 minutes
    await waitFor(() => expect(r.project(e, 'alpha')!.downNote).toBeDefined(), WAIT);
    e.dispose();
    const calls = r.bgCalls().length;
    const notices = r.inbox.length;
    const e2 = r.boot(); // the daemon restarts (a deploy)
    await pause(800);
    expect(r.bgCalls()).toHaveLength(calls);
    expect(r.inbox).toHaveLength(notices);
    expect(r.project(e2, 'alpha')!.downNote).toContain('자꾸 꺼져서 다시 띄우지 않아요');
    expect(r.events.filter((x) => x.type === 'orch_giveup')).toHaveLength(1);
    // A person's start still works and clears it, also for the next daemon.
    expect((await r.act(e2, 'start', 'alpha')).ok).toBe(true);
    expect(r.project(e2, 'alpha')!.downNote).toBeUndefined();
  });

  it('TOKEN-GUARD: daemon restarts with a session that keeps dying: the start-time revive is counted too', async () => {
    const r = rig({ ...WATCH, watchMs: 0 }); // only the start-time revive acts
    let e = r.boot();
    await r.act(e, 'add', 'alpha', { folder: r.folder('alpha') });
    await r.act(e, 'start', 'alpha');
    for (let n = 0; n < 9; n++) {
      killFakeSessions(r.home);
      e.dispose();
      r.clock.t += 6 * 60_000;
      e = r.boot();
      await pause(600);
    }
    expect(r.bgCalls().length).toBeLessThanOrEqual(1 + 6);
    expect(r.project(e, 'alpha')!.downNote).toBeDefined();
  });

  it('TOKEN-GUARD liveness: a turn busy for 12 hours and a user process beside it are left alone', async () => {
    const r = rig();
    const e = r.boot();
    await r.act(e, 'add', 'alpha', { folder: r.folder('alpha') });
    await r.act(e, 'start', 'alpha');
    const dir = path.join(r.home, '.claude/sessions');
    for (const f of fs.readdirSync(dir)) {
      const file = path.join(dir, f);
      fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf-8')), status: 'busy' }));
    }
    const mine = liveProcess(); // the user's own long build, never the engine's
    const calls = engineCalls(r.home).length;
    const events = r.events.length;
    for (let h = 0; h < 12; h++) {
      r.clock.t += 60 * 60_000;
      await pause(150);
    }
    expect(engineCalls(r.home)).toHaveLength(calls); // no stop, no start, no resume
    expect(r.inbox).toEqual([]);
    expect(r.events.slice(events)).toEqual([]);
    expect(r.project(e, 'alpha')).toMatchObject({ live: true });
    expect(() => process.kill(mine, 0)).not.toThrow(); // signal 0: only asks whether it lives
  });

  it('TOKEN-GUARD (S-03): a stop whose session is slow to exit stays a stop: the watch does not revive it', async () => {
    const r = rig({ ...WATCH, goneMs: 300 });
    const e = r.boot();
    await r.act(e, 'add', 'alpha', { folder: r.folder('alpha') });
    await r.act(e, 'start', 'alpha');
    fs.writeFileSync(path.join(r.home, 'fake-slow-stop'), '');
    const out = await r.act(e, 'stop', 'alpha');
    expect(out).toMatchObject({ ok: false, error: '세션이 멈추지 않았어요' });
    fs.rmSync(path.join(r.home, 'fake-slow-stop'));
    killFakeSessions(r.home); // it exits a bit later
    await pause(1_500); // past the adoption look and many watch passes
    expect(r.bgCalls()).toHaveLength(1);
    expect(r.inbox).toEqual([]);
    expect(r.project(e, 'alpha')).toMatchObject({ live: false, wantRunning: false });
  });

  it('negative control: with the watch off a killed session stays dead', async () => {
    const r = rig({ ...WATCH, watchMs: 0 });
    const e = r.boot();
    await r.act(e, 'add', 'alpha', { folder: r.folder('alpha') });
    await r.act(e, 'start', 'alpha');
    killFakeSessions(r.home);
    await pause(800);
    e.refresh();
    expect(r.project(e, 'alpha')!.live).toBe(false);
    expect(r.bgCalls()).toHaveLength(1);
  });
});

describe('S7: agent session tokens', () => {
  /** The AGTY_AGENT_TOKEN the newest `--bg` start handed its session. */
  const tokenOf = (r: ReturnType<typeof setup>): string => {
    const argv = r.bgCalls().at(-1)!.argv;
    const settings = JSON.parse(argv[argv.indexOf('--settings') + 1]) as {
      env: Record<string, string>;
    };
    return settings.env.AGTY_AGENT_TOKEN;
  };

  it('each start hands its session a fresh token; restart rotates, a new daemon still knows it, remove drops it', async () => {
    const r = setup({ binDir: AGTY_BIN_DIR! });
    const e = r.boot();
    await r.act(e, 'add', 'alpha', { folder: r.folder('alpha') });
    await r.act(e, 'start', 'alpha');
    const first = tokenOf(r);
    expect(first).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(e.tokens.agentOf(first)).toBe('alpha');
    expect(fs.statSync(e.tokens.file).mode & 0o777).toBe(0o600);
    expect(fs.readFileSync(e.tokens.file, 'utf-8')).not.toContain(first); // hashes only
    // A daemon restart: the session keeps its environment, the new engine knows it.
    expect(r.boot().tokens.agentOf(first)).toBe('alpha');

    await r.act(e, 'restart', 'alpha');
    const second = tokenOf(r);
    expect(second).not.toBe(first);
    expect(e.tokens.agentOf(first)).toBeNull();
    expect(e.tokens.agentOf(second)).toBe('alpha');
    expect(e.tokens.agentOf(`${second.slice(0, -1)}${second.endsWith('A') ? 'B' : 'A'}`)).toBeNull();

    await r.act(e, 'remove', 'alpha');
    expect(e.tokens.agentOf(second)).toBeNull();
    expect(r.boot().tokens.agentOf(second)).toBeNull();
  });

  it('a corrupt token file: no crash, nobody identified, the next start issues one that works', async () => {
    const r = setup({ binDir: AGTY_BIN_DIR! });
    const e = r.boot();
    await r.act(e, 'add', 'alpha', { folder: r.folder('alpha') });
    await r.act(e, 'start', 'alpha');
    const old = tokenOf(r);
    fs.writeFileSync(e.tokens.file, '{not json');
    const again = r.boot();
    expect(again.tokens.agentOf(old)).toBeNull();
    expect(r.logs.some((l) => l.includes('agent-tokens.json: unreadable'))).toBe(true);
    await r.act(again, 'restart', 'alpha');
    expect(again.tokens.agentOf(tokenOf(r))).toBe('alpha');
  });
});

describe('S1: a remote session needs a fresh step-up for the risky engine actions', () => {
  const remote = (fresh: boolean) => ({ remote: true, fresh: () => fresh });
  /** The engineAction exactly as a browser sends it over /ws. */
  const viaWs = (
    e: Engine,
    n: number,
    action: EngineActionKind,
    name: string,
    fields: Partial<EngineAction>,
    stepUp?: { remote: boolean; fresh(): boolean },
  ) =>
    new Promise<EngineActionResult>((resolve) =>
      e.handle(
        { type: 'engineAction', requestId: `w${n}`, action, name, ...fields },
        (m) => resolve(m as unknown as EngineActionResult),
        true,
        'web',
        stepUp,
      ),
    );

  it('permission mode, rules file and folder: refused on a cookie alone, nothing changes; fine when fresh, local, or unchanged', async () => {
    const r = setup();
    const e = r.boot();
    const alpha = r.folder('alpha');
    await r.act(e, 'add', 'alpha', { folder: alpha, permissionMode: 'default' });
    const rules = path.join(r.home, 'rules.md');
    fs.writeFileSync(rules, 'be careful');
    const risky: Array<Partial<EngineAction>> = [
      { permissionMode: 'bypassPermissions' },
      { rulesFile: rules },
      { folder: r.folder('elsewhere') },
    ];
    let n = 0;
    for (const fields of risky) {
      const res = await viaWs(e, ++n, 'edit', 'alpha', fields, remote(false));
      expect(res, JSON.stringify(fields)).toMatchObject({ ok: false, error: 'stepup' });
    }
    expect(r.project(e, 'alpha')).toMatchObject({ folder: alpha, permissionMode: 'default' });
    expect(r.project(e, 'alpha')?.rulesFile).toBeUndefined();
    // adding an agent with a permission mode is the same change
    expect(await viaWs(e, ++n, 'add', 'beta', { folder: r.folder('beta'), permissionMode: 'bypassPermissions' }, remote(false)))
      .toMatchObject({ ok: false, error: 'stepup' });
    expect(r.project(e, 'beta')).toBeUndefined();
    // a form resent with what is already there is not a change
    expect(await viaWs(e, ++n, 'edit', 'alpha', { permissionMode: 'default', folder: alpha, title: 'A' }, remote(false)))
      .toMatchObject({ ok: true });
    // fresh: allowed
    expect(await viaWs(e, ++n, 'edit', 'alpha', { permissionMode: 'bypassPermissions' }, remote(true)))
      .toMatchObject({ ok: true });
    expect(r.project(e, 'alpha')?.permissionMode).toBe('bypassPermissions');
    // this PC's own browser and callers with no socket standing keep working as today
    expect(await viaWs(e, ++n, 'edit', 'alpha', { rulesFile: rules }, { remote: false, fresh: () => false }))
      .toMatchObject({ ok: true });
    expect(await viaWs(e, ++n, 'edit', 'alpha', { permissionMode: 'default' }))
      .toMatchObject({ ok: true });
  });

  it("a Worker's empty folder is a move to its project's folder: asks on a cookie alone, not when it changes nothing", async () => {
    const r = setup();
    const e = r.boot();
    await r.act(e, 'add', 'alpha', { folder: r.folder('alpha') });
    await r.act(e, 'add', 'alpha-w', { project: 'alpha', role: 'worker', folder: r.folder('alpha/sub') });
    const own = r.project(e, 'alpha-w')?.folder;
    const projects = r.project(e, 'alpha')?.folder;
    expect(own).toBeTruthy();
    expect(own).not.toBe(projects);
    let n = 0;
    for (const folder of ['', '   '])
      expect(await viaWs(e, ++n, 'edit', 'alpha-w', { folder }, remote(false)), JSON.stringify(folder)).toMatchObject({ ok: false, error: 'stepup' });
    expect(r.project(e, 'alpha-w')?.folder).toBe(own);
    // fresh: moved; once it is in the project's folder the same edit changes nothing and does not ask
    expect(await viaWs(e, ++n, 'edit', 'alpha-w', { folder: '' }, remote(true))).toMatchObject({ ok: true });
    expect(r.project(e, 'alpha-w')?.folder).toBe(projects);
    expect(await viaWs(e, ++n, 'edit', 'alpha-w', { folder: '' }, remote(false))).toMatchObject({ ok: true });
  });

  it('starting an agent fresh asks; one that resumes a conversation does not', async () => {
    const r = setup();
    const e = r.boot();
    await r.act(e, 'add', 'alpha', { folder: r.folder('alpha') });
    for (const action of ['start', 'restart'] as const)
      expect(await viaWs(e, 1, action, 'alpha', {}, remote(false)), action).toMatchObject({ ok: false, error: 'stepup' });
    expect(r.bgCalls()).toHaveLength(0);
    expect(await viaWs(e, 2, 'start', 'alpha', {}, remote(true))).toMatchObject({ ok: true });
    expect(r.bgCalls()).toHaveLength(1);
    // stopping needs nothing, and a later start resumes the recorded conversation
    expect(await viaWs(e, 3, 'stop', 'alpha', {}, remote(false))).toMatchObject({ ok: true });
    expect(r.project(e, 'alpha')?.sessionId).toBeTruthy();
    expect(await viaWs(e, 4, 'start', 'alpha', {}, remote(false))).toMatchObject({ ok: true });
  });

  it("an office add starts its Lead fresh: asks on a cookie alone even with no permission field (the owner's bypass default); a Worker's add asks too, though it starts nothing", async () => {
    const r = setup();
    // O4: the owner took the recommended answer, so a new agent is seeded with bypass.
    const seed = path.join(configDirectory(r.home), 'new-agent-permission.json');
    fs.mkdirSync(path.dirname(seed), { recursive: true });
    fs.writeFileSync(seed, JSON.stringify({ mode: 'bypass' }));
    const e = r.boot();
    expect(await viaWs(e, 1, 'add', 'alpha', { folder: r.folder('alpha') }, remote(false)))
      .toMatchObject({ ok: false, error: 'stepup' });
    expect(r.project(e, 'alpha')).toBeUndefined();
    expect(r.bgCalls()).toHaveLength(0);
    // fresh: added and started, as today
    expect(await viaWs(e, 2, 'add', 'alpha', { folder: r.folder('alpha') }, remote(true))).toMatchObject({ ok: true });
    expect(r.project(e, 'alpha')?.permissionMode).toBe('bypassPermissions');
    expect(r.bgCalls()).toHaveLength(1);
    // this PC's own browser: as today
    expect(await viaWs(e, 3, 'add', 'beta', { folder: r.folder('beta') }, { remote: false, fresh: () => false }))
      .toMatchObject({ ok: true });
    expect(r.bgCalls()).toHaveLength(2);
    // a Worker's add registers it stopped, but the first message starts it: it asks on a cookie alone too (T-295)
    expect(await viaWs(e, 4, 'add', 'alpha-a', { project: 'alpha', role: 'worker' }, remote(false)))
      .toMatchObject({ ok: false, error: 'stepup' });
    expect(r.project(e, 'alpha-a')).toBeUndefined();
    expect(r.bgCalls()).toHaveLength(2);
    expect(await viaWs(e, 5, 'add', 'alpha-a', { project: 'alpha', role: 'worker' }, remote(true)))
      .toMatchObject({ ok: true });
    expect(r.project(e, 'alpha-a')).toBeTruthy();
    expect(r.bgCalls()).toHaveLength(2); // a Worker's add starts nothing
    expect(await viaWs(e, 6, 'add', 'alpha-b', { project: 'alpha', role: 'worker' }, { remote: false, fresh: () => false }))
      .toMatchObject({ ok: true });
  });

  it('an import asks on a cookie alone whatever its rows do (register, resume or start) and writes nothing', async () => {
    const r = setup();
    const e = r.boot();
    const work = path.join(r.home, 'work');
    const row = (name: string, resume: boolean, start: boolean) => {
      const folder = r.folder(name);
      fs.writeFileSync(path.join(folder, 'CLAUDE.md'), 'rules');
      return { folder, name, room: 'projects', resume, start };
    };
    const [plain, fresh, local, resumed] = [row('alpha', false, false), row('beta', false, true), row('gamma', false, true), row('delta', true, true)];
    r.transcript(resumed.folder, crypto.randomUUID());
    const names = () => loadRegistry(registryPath(r.home)).projects.map((p) => p.name);

    for (const [i, rows] of [[plain], [resumed], [plain, fresh]].entries()) {
      const refused = await e.importProjects(`i${i}`, work, rows, true, remote(false));
      expect(refused, `case ${i}`).toMatchObject({ type: 'projectImportResult', requestId: `i${i}`, rows: [], error: 'stepup' });
      expect(refused.batchId).toBeUndefined();
      expect(names()).toEqual([]);
      expect(r.bgCalls()).toHaveLength(0);
    }
    // a fresh step-up, and this PC's own browser: imported
    const kept = await e.importProjects('i3', work, [plain, resumed], true, remote(true));
    expect(kept.error).toBeUndefined();
    expect(kept.rows.map((x) => [x.name, x.status, x.reason])).toEqual([['alpha', 'added', undefined], ['delta', 'added', undefined]]);
    expect(r.bgCalls()).toHaveLength(1);
    expect((await e.importProjects('i4', work, [fresh], true, remote(true))).rows).toEqual([{ folder: fresh.folder, name: 'beta', status: 'added' }]);
    expect((await e.importProjects('i5', work, [local], true, { remote: false, fresh: () => false })).rows)
      .toEqual([{ folder: local.folder, name: 'gamma', status: 'added' }]);
    expect(r.bgCalls()).toHaveLength(3);
    expect(names().sort()).toEqual(['alpha', 'beta', 'delta', 'gamma']);
  });
});

describe('AGENT-UPDATE: agentCli', () => {
  it("names the binary the engine runs and the provider's own update argv, nothing for one without", () => {
    const { home, claudePath } = makeEngineHome();
    const plain = { id: 'plain', capabilities: { approvalPolicy: [], lifetime: 'run' } } as unknown as AgentProvider;
    const e = new Engine({ claudePath, home, readOnly: false, systemdRun: null, log: () => undefined, agents: [plain] });
    cleanup.push(() => {
      e.dispose();
      removeTestHome(home);
    });
    expect(e.agentCli('claude')).toEqual({ bin: claudePath, update: ['update'] });
    expect(e.agentCli('plain')).toBeNull();
    expect(e.agentCli('nope')).toBeNull();
    expect(e.state().agentCaps?.claude?.update).toBe(true);
    fs.rmSync(claudePath);
    expect(e.agentCli('claude')).toEqual({ bin: null, update: ['update'] }); // missing: refused, not run
  });
});

// T-216: Engine.wake (a tap on 깨우기, or a message to a resting conversation) against the states in
// which a person's start is refused. Each state is built through the engine's own paths.
describe('T-216: a wake during a pending renewal or an adoption', () => {
  const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
  function rig(timing: Partial<EngineOptions['timing']> = {}, more: Partial<EngineOptions> = {}) {
    const events: Array<{ type: string; source: string } & Record<string, unknown>> = [];
    const inbox: Array<{ name: string; text: string }> = [];
    const s = setup({
      extra: {
        timing: { ...FAST, ...timing },
        event: (type, source, fields) => events.push({ type, source, ...fields }),
        writeInbox: (name, text) => (inbox.push({ name, text }), true),
        ...more,
      },
    });
    return { ...s, events, inbox };
  }
  /** alpha on, with a conversation a resume continues; then Claude retires it for idleness. */
  async function onThenRetired(r: ReturnType<typeof rig>, e: Engine, between?: () => void) {
    await r.act(e, 'add', 'alpha', { folder: r.folder('alpha') });
    await r.act(e, 'start', 'alpha');
    const old = r.project(e, 'alpha')!;
    r.transcript(r.folder('alpha'), old.sessionId!);
    between?.();
    fs.writeFileSync(
      path.join(r.home, '.claude', 'daemon.log'),
      `[2026-12-03T01:05:10Z] bg retire ${old.sessionId!.slice(0, 8)}: idle-prompt, idle 8h\n`,
    );
    killFakeSessions(r.home);
    await waitFor(() => {
      e.refresh();
      expect(r.project(e, 'alpha')!.live).toBe(false);
    });
    return old;
  }

  it('a pending renewal: the old conversation is not resumed, and the renewal still starts the new one', async () => {
    // Its turn is over but a background sub-agent runs: the renewal waits (K1 G6), one look per poll.
    const r = rig({ renewPollMs: 1_500 }, { subagents: () => 1 });
    const e = r.boot();
    const old = await onThenRetired(r, e, () => expect(e.renew('alpha', 'HANDOFF', 'cli')).toEqual({ ok: true }));
    expect(e.renewPending('alpha')).toBe(true);
    const before = r.bgCalls().length;
    expect(await e.wake('alpha')).toEqual({ ok: false, error: koText('project_renewing', { name: 'alpha' }) });
    expect(r.bgCalls()).toHaveLength(before); // nothing resumed
    // Its next look finds no session: the handoff becomes the new conversation, as it was meant to.
    await waitFor(() => expect(r.events.some((x) => x.type === 'orch_renew')).toBe(true));
    expect(r.events.find((x) => x.type === 'orch_renew')).toMatchObject({ ok: true, old_session_id: old.sessionId });
    expect(r.bgCalls().slice(before).map((c) => c.argv.join(' '))).toEqual(['--bg -n alpha']);
    expect(r.project(e, 'alpha')!.sessionId).not.toBe(old.sessionId);
    expect(r.inbox).toEqual([{ name: 'alpha', text: expect.stringContaining('HANDOFF') }]);
  });

  it('a pending renewal: an owner message is refused the wake, waits in the inbox and is the new conversation’s first turn with the handoff', async () => {
    // The office's wiring (office.ts): the engine's inbox and start hook are the messenger's.
    let m: Messenger | undefined;
    const typed: string[] = [];
    const events: Array<{ type: string; source: string } & Record<string, unknown>> = [];
    const s = setup({
      extra: {
        timing: { ...FAST, renewPollMs: 1_500 },
        subagents: () => 1, // the renewal waits for a background sub-agent (K1 G6)
        event: (type, source, fields) => events.push({ type, source, ...fields }),
        started: (name) => m?.deliverInbox(name),
        writeInbox: (name, text, replaces) => m?.writeInbox(name, text, replaces) ?? false,
        takeInbox: (name, text) => m?.takeInbox(name, text) ?? false,
      },
    });
    const e = s.boot();
    m = new Messenger({
      home: s.home,
      engine: e,
      typist: { type: (_id, text) => (typed.push(text), Promise.resolve('typed')) },
      events: new EngineEvents(eventsPath(s.home)),
      timing: { tickMs: 20, retryMs: 50, ifIdleMs: 10 * 60_000, quietMs: 5_000 },
    });
    m.start();
    cleanup.push(() => m?.dispose());
    const old = await onThenRetired({ ...s, events, inbox: [] }, e, () =>
      expect(e.renew('alpha', 'HANDOFF', 'cli')).toEqual({ ok: true }),
    );
    expect(e.renewPending('alpha')).toBe(true);
    const before = s.bgCalls().length;
    expect(await m.send({ to: 'alpha', text: 'OWNER-MESSAGE', ifIdle: false, from: null, source: 'messenger:linux' })).toMatchObject({
      ok: true,
      delivered: 'inbox',
    });
    expect(s.bgCalls()).toHaveLength(before); // the old conversation was not resumed for it
    await waitFor(() => expect(events.find((x) => x.type === 'orch_renew')).toMatchObject({ ok: true, old_session_id: old.sessionId }));
    expect(s.bgCalls().slice(before).map((c) => c.argv.join(' '))).toEqual(['--bg -n alpha']);
    await waitFor(() => expect(typed).toHaveLength(1));
    expect(typed[0]).toContain('HANDOFF');
    expect(typed[0]).toContain('OWNER-MESSAGE');
    // Nothing left waiting: both files moved to the inbox's delivered/ folder.
    const inbox = path.join(s.home, '.config/agent-tycoon/inbox/alpha');
    expect(fs.readdirSync(inbox).filter((f) => f !== 'delivered')).toEqual([]);
  });

  // Reached, and not refused (T-216): the conversation a wake resumes is the one the look waits for,
  // and Claude does not take over a session it retired. Refusing would leave a message sent in the
  // look's minute in the inbox of an agent nothing wakes. The look then ends as it would anyway.
  it('a pending adoption (the look for Claude taking the session over): the wake resumes the same conversation once', async () => {
    const r = rig({ adoptMs: 1_500 });
    const e = r.boot();
    const old = await onThenRetired(r, e);
    const before = r.bgCalls().length;
    const events = r.events.length;
    expect(await e.wake('alpha')).toMatchObject({ ok: true });
    expect(r.bgCalls().slice(before).map((c) => c.argv)).toEqual([['--bg', '--resume', old.sessionId]]);
    await pause(2_000); // past the look
    e.refresh();
    expect(r.project(e, 'alpha')).toMatchObject({ live: true, sessionId: old.sessionId });
    expect(r.events.slice(events).map((x) => [x.type, x.source])).toEqual([
      ['orch_exit', 'engine'], // the look's end: the retired process is gone
      ['orch_start', 'messenger'],
    ]);
    expect(r.bgCalls()).toHaveLength(before + 1);
  });

  it('K1 (B4): a renewal whose new start failed is still recovered by a wake: the new conversation with the handoff', async () => {
    const r = rig({ renewPollMs: 300 }, { subagents: () => 1 });
    const e = r.boot();
    const dir = r.folder('alpha');
    // Pending (a sub-agent runs), then Claude retires the Lead; the renewal's next look starts the
    // new conversation, which Claude refuses (an untrusted folder): start_failed, the handoff waits.
    const old = await onThenRetired(r, e, () => {
      expect(e.renew('alpha', 'HANDOFF', 'cli')).toEqual({ ok: true });
      fs.writeFileSync(path.join(dir, '.fake-untrusted'), '');
    });
    await waitFor(() => expect(r.events.find((x) => x.type === 'orch_renew')).toMatchObject({ ok: false, code: 'start_failed' }));
    expect(e.renewFailed('alpha')).toBe(true);
    expect(e.renewPending('alpha')).toBe(false);
    fs.rmSync(path.join(dir, '.fake-untrusted'));
    const before = r.bgCalls().length;
    expect(await e.wake('alpha')).toMatchObject({ ok: true });
    expect(r.bgCalls().slice(before).map((c) => c.argv.join(' '))).toEqual(['--bg -n alpha']); // new, no --resume
    expect(r.events.filter((x) => x.type === 'orch_start').at(-1)).toMatchObject({ new_conversation: true });
    expect(r.project(e, 'alpha')!.sessionId).not.toBe(old.sessionId);
    expect(e.renewFailed('alpha')).toBe(false);
    expect(r.inbox).toEqual([{ name: 'alpha', text: expect.stringContaining('HANDOFF') }]);
  });
});


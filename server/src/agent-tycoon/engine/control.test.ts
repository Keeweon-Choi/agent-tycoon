import { spawn, spawnSync } from 'child_process';
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';

// The manager is a plain ESM JavaScript entry point; this integration test
// deliberately exercises its real socket client.
// @ts-expect-error no declaration file for the JavaScript manager
import { realDeps as managerDeps } from '../../../../agent-tycoon/install/manager.mjs';
import { koText } from '../../../../core/src/agent-tycoon/serverText.js';
import { CONTROL_LONG_MS, PTY_PERMISSION_WAIT_MS } from '../../constants.js';
import { controlEndpoint } from '../configPath.js';
import { ensureOwnerToken, ownerTokenMatches } from '../controlIdentity.js';
import { DirectWords } from '../office/directWords.js';
import { REPO_ROOT } from '../testHome.js';
import type { ControlDeps, ControlRequest, Reply } from './control.js';
import { answerControl, controlPath, listenControl, OTHER_PROJECT_WORK, parseControl, STALE_TOKEN, UNIDENTIFIED_FROM } from './control.js';
import { jobsDir, procStart } from './jobs.js';
import { header, parseQueued } from './messenger.js';

const CLI = path.join(REPO_ROOT, 'agent-tycoon/bin/agty');
/** SEC-CONTROL: the owner token in the unit tests below (a real one in the CLI tests' daemon). */
const OWNER = 'owner-credential';
const isOwner = (c: string) => c === OWNER;

// Many tests run the real CLI as a process, one node start per call (a dozen in a row for the
// exit-code and job tests); on a starved CPU (the deploy gate: two nice'd cores) that outlasts the
// 10 s default while nothing is wrong. The calls return as soon as they are answered.
vi.setConfig({ testTimeout: 90_000 });

let cleanup: Array<() => void> = [];
afterEach(() => {
  for (const c of cleanup.reverse()) c();
  cleanup = [];
});

function home(): string {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'agty-ctl-'));
  cleanup.push(() => fs.rmSync(h, { recursive: true, force: true }));
  return h;
}

/** Run the CLI as the user would, with HOME = the test home. */
function cli(
  h: string,
  args: string[],
  o: { env?: Record<string, string>; cwd?: string; input?: string } = {},
): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      cwd: o.cwd ?? h,
      env: { PATH: process.env.PATH, HOME: h, ...o.env },
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (b: Buffer) => (out += b.toString()));
    child.stderr.on('data', (b: Buffer) => (err += b.toString()));
    child.on('close', (code) => resolve({ code, out, err }));
    child.stdin.end(o.input ?? '');
  });
}

const SAMPLE = {
  ts: '2026-10-22T10:00:00+09:00',
  stale: false,
  cpuTempC: 61.6,
  cpuUtil: 0.123,
  gpuTempC: 47,
  gpuPowerW: 80.4,
  vramUsedMib: 812,
  vramTotalMib: 8192,
  ramUsedGib: 12.3,
  ramTotalGib: 31.2,
  hostRamUsedGib: 34.6,
  hostRamTotalGib: 44.5,
  topProcesses: [{ pid: 42, cpuPct: 55, rssMib: 120, command: 'python --api-key=***' }],
  gpuProcesses: [{ pid: 42, usedMib: 512 }],
  disks: [
    { name: 'WSL', freeGib: 120, totalGib: 500, warning: false },
    { name: 'D:', freeGib: 10, totalGib: 1000, warning: true },
  ],
  warnings: ['nvidia-smi 응답 없음'],
  sources: { cpuTempC: 'sysfs', gpuTempC: 'nvidia-smi' },
  sensorNotes: [],
};

/** A daemon socket answering with fake deps; the requests it got. */
async function daemon(h: string, deps: Partial<ControlDeps> = {}) {
  const seen: ControlRequest[] = [];
  ensureOwnerToken(h); // the CLI run with HOME = h reads it: the owner
  const full: ControlDeps = {
    isOwner: (c) => ownerTokenMatches(h, c),
    names: () => ['alpha', 'beta'],
    projectAt: (cwd) => (cwd.startsWith(path.join(h, 'alpha')) ? 'alpha' : null),
    send: (r) =>
      Promise.resolve({
        ok: true,
        delivered: r.to === 'beta' ? 'inbox' : 'pane',
        ...(r.to === 'beta' && { reason: 'off' }),
        messageId: 'ab2cd3ef',
      }),
    job: () => ({ ok: true, id: '1021-231502-alpha', pid: 4242, log: '/l/1021-231502-alpha.log' }),
    jobs: () => ({ ok: true, jobs: [{ id: 'x', pid: 1 }] }),
    stop: (t) =>
      t === '4242'
        ? { ok: true, pid: 4242, id: '1021-231502-alpha' }
        : {
            ok: false,
            code: 'no_such_job',
            error: `pid ${t} 작업이 없습니다(이미 끝났을 수 있다)`,
          },
    renew: (name) => ({ ok: true, name, renew: 'pending' }),
    codex: (r) =>
      Promise.resolve({
        ok: true,
        id: '1022-041502-alpha',
        pid: 4343,
        log: '/l/1022-041502-alpha.log',
        dir: r.cwd,
        worktree: null,
        branch: null,
      }),
    codexList: () => ({ ok: true, tasks: [{ id: 'c1', state: 'limit' }] }),
    hw: () => Promise.resolve({ ok: true, hw: SAMPLE }),
    ...deps,
  };
  const server = await listenControl(
    controlPath(h),
    (req) => {
      seen.push(req);
      return answerControl(req, full);
    },
    () => undefined,
  );
  if (!server) throw new Error('no socket');
  cleanup.push(() => server.close());
  return { server, seen };
}

describe('local control channel', () => {
  it.runIf(process.platform !== 'win32')(
    'the manager keeps its socket open until a delayed control reply arrives',
    async () => {
      const h = home();
      const server = await listenControl(
        controlPath(h),
        async () => {
          await new Promise((resolve) => setTimeout(resolve, 50));
          return { ok: true, delayed: true };
        },
        () => undefined,
      );
      if (!server) throw new Error('no socket');
      cleanup.push(() => server.close());

      await expect(managerDeps({ home: h }).control('status')).resolves.toMatchObject({
        ok: true,
        delayed: true,
      });
    },
  );

  it.runIf(process.platform !== 'win32')('tells a handler when its answer line was written', async () => {
    const h = home();
    let written: Promise<boolean> | null = null;
    const server = await listenControl(
      controlPath(h),
      (_req, _gone, ack) => {
        written = ack;
        return Promise.resolve({ ok: true, context: 'received' });
      },
      () => undefined,
    );
    if (!server) throw new Error('no socket');
    cleanup.push(() => server.close());
    const client = net.connect(controlPath(h));
    cleanup.push(() => client.destroy());
    await new Promise<void>((resolve) => client.once('connect', resolve));
    const answer = new Promise<string>((resolve, reject) => {
      client.once('data', (chunk: Buffer) => resolve(chunk.toString()));
      client.once('error', reject);
    });
    client.write(`${JSON.stringify({ v: 1, cmd: 'status', cwd: h, args: {} })}\n`);
    expect(JSON.parse(await answer)).toMatchObject({ ok: true, context: 'received' });
    expect(written).not.toBeNull();
    await expect(written!).resolves.toBe(true);
  });

  it.runIf(process.platform !== 'win32')('reports an unwritten answer when a client closes before it', async () => {
    const h = home();
    let written: Promise<boolean> | null = null;
    let answer!: () => void;
    const wait = new Promise<void>((resolve) => (answer = resolve));
    const server = await listenControl(
      controlPath(h),
      async (_req, _gone, ack) => {
        written = ack;
        await wait;
        return { ok: true, context: 'too late' };
      },
      () => undefined,
    );
    if (!server) throw new Error('no socket');
    cleanup.push(() => server.close());
    const client = net.connect(controlPath(h));
    await new Promise<void>((resolve) => client.once('connect', resolve));
    client.write(`${JSON.stringify({ v: 1, cmd: 'status', cwd: h, args: {} })}\n`);
    await vi.waitFor(() => expect(written).not.toBeNull());
    // Answered in the tick of the hang-up, before the daemon has seen the close (a busy daemon meets exactly
    // this): only the write's own result can say the line did not arrive.
    client.destroy();
    answer();
    await expect(written!).resolves.toBe(false);
  });

  it.runIf(process.platform !== 'win32')('tells a handler still at work that its caller hung up', async () => {
    const h = home();
    let written: Promise<boolean> | null = null;
    const server = await listenControl(
      controlPath(h),
      (_req, _gone, ack) => {
        written = ack;
        return new Promise(() => undefined); // never answers: only the close can settle it
      },
      () => undefined,
    );
    if (!server) throw new Error('no socket');
    cleanup.push(() => server.close());
    const client = net.connect(controlPath(h));
    await new Promise<void>((resolve) => client.once('connect', resolve));
    client.write(`${JSON.stringify({ v: 1, cmd: 'status', cwd: h, args: {} })}\n`);
    await vi.waitFor(() => expect(written).not.toBeNull());
    client.destroy();
    await expect(written!).resolves.toBe(false);
  }, 5_000);

  it('lives in the config folder (Unix socket) or a per-user pipe (Windows)', () => {
    expect(controlPath('/home/u', 'linux')).toBe('/home/u/.config/agent-tycoon/engine.sock');
    expect(controlPath('/Users/u', 'darwin')).toBe('/Users/u/.config/agent-tycoon/engine.sock');
    expect(controlPath('C:\\Users\\Kim', 'win32', 'Kim Lee')).toBe(
      '\\\\.\\pipe\\agent-tycoon-engine-kim_lee',
    );
  });

  it('the daemon, the CLI and the manager take the endpoint from one place (T-83)', () => {
    // The daemon listens where the CLI and the manager connect: each end calls configPath.cjs
    // controlEndpoint, and none spells a pipe of its own.
    expect(controlPath('/home/u', 'linux')).toBe(controlEndpoint('/home/u', 'linux'));
    expect(controlPath('C:\\Users\\Kim', 'win32', 'Kim Lee')).toBe(controlEndpoint('C:\\Users\\Kim', 'win32', 'Kim Lee'));
    for (const end of ['agent-tycoon/bin/agty', 'agent-tycoon/install/manager.mjs', 'server/src/agent-tycoon/engine/control.ts']) {
      const text = fs.readFileSync(path.join(REPO_ROOT, end), 'utf8');
      expect(text, end).toMatch(/controlEndpoint\(/);
      expect(text, end).not.toMatch(/\\pipe\\[^`'"]*-engine-|engine\.sock'/);
    }
  });

  it.runIf(process.platform !== 'win32')(
    'socket 0600 in a 0700 folder; a second daemon does not take it over',
    async () => {
      const h = home();
      await daemon(h);
      const sock = controlPath(h);
      expect(fs.statSync(sock).isSocket()).toBe(true);
      expect(fs.statSync(sock).mode & 0o777).toBe(0o600);
      expect(fs.statSync(path.dirname(sock)).mode & 0o777).toBe(0o700);
      const second = await listenControl(
        sock,
        () => Promise.resolve({ ok: true }),
        () => undefined,
      );
      expect(second).toBeNull();
      expect((await cli(h, ['jobs'])).code).toBe(0); // the first still answers
    },
  );

  it.runIf(process.platform !== 'win32')(
    'an existing config folder (0775) becomes 0700 before the socket is made',
    async () => {
      const h = home();
      const dir = path.dirname(controlPath(h));
      fs.mkdirSync(dir, { recursive: true });
      fs.chmodSync(dir, 0o775);
      await daemon(h);
      expect(fs.statSync(dir).mode & 0o777).toBe(0o700);
      expect(fs.statSync(controlPath(h)).mode & 0o777).toBe(0o600);
    },
  );

  it.runIf(process.platform !== 'win32')(
    "T-272: a waiting permission-hook keeps its socket past the old 5 minutes: its idle limit is past the daemon's wait",
    async () => {
      // A socket's idle timer runs on Node's internal timers (vitest cannot fake them): read the
      // limits the server sets on the connection instead.
      const h = home();
      const limits: number[] = [];
      const real = net.Socket.prototype.setTimeout;
      const spy = vi.spyOn(net.Socket.prototype, 'setTimeout').mockImplementation(function (this: net.Socket, ms: number, cb?: () => void) {
        limits.push(ms);
        return real.call(this, ms, cb);
      });
      cleanup.push(() => spy.mockRestore());
      const server = await listenControl(controlPath(h), () => new Promise<Reply>(() => undefined), () => undefined);
      if (!server) throw new Error('no socket');
      cleanup.push(() => server.close());
      limits.length = 0; // listenControl's own probe of an older socket
      const c = net.connect(controlPath(h));
      cleanup.push(() => c.destroy());
      await new Promise((r) => c.once('connect', r));
      c.write(`${JSON.stringify({ v: 1, cmd: 'permission-hook', cwd: h, args: { tool: 'Bash', input: {} } })}\n`);
      await vi.waitFor(() => expect(limits).toHaveLength(2));
      expect(limits[0]).toBe(120_000); // every request's, until its line is read
      expect(limits[1]).toBeGreaterThan(PTY_PERMISSION_WAIT_MS); // the hook's: past the card's wait
      expect(limits[1]).toBeGreaterThan(CONTROL_LONG_MS);
      expect(c.destroyed).toBe(false);
    },
  );

  it('checks requests: JSON line, version, absolute cwd; source falls back to cli', () => {
    expect(parseControl('nope')).toMatchObject({ ok: false, code: 'bad_request' });
    expect(parseControl('{"v":2,"cmd":"send","cwd":"/"}')).toMatchObject({
      ok: false,
      code: 'bad_request',
    });
    expect(parseControl('{"v":1,"cmd":"send","cwd":"rel"}')).toMatchObject({
      ok: false,
      code: 'bad_request',
    });
    expect(parseControl('{"v":1,"cmd":"send","cwd":"/w","source":"gui:x;rm"}')).toMatchObject({
      source: 'cli',
    });
  });

  it("T-241: subagent-hook is an agent session's only, and takes one well-formed id of agent, spawn or ended", async () => {
    const calls: string[] = [];
    const deps = {
      names: () => ['alpha'],
      projectAt: () => 'alpha', // standing in alpha's folder makes no session
      agentOf: (token: string) => (token === 'agent-token' ? 'alpha' : null),
      isOwner,
      subagentHook: (agent: string, event: string, on: object) => (calls.push(`${agent} ${event} ${JSON.stringify(on)}`), 'ctx'),
    } as unknown as ControlDeps;
    const ask = (args: Record<string, unknown>, who: { token?: string; owner?: string } = { token: 'agent-token' }) =>
      answerControl({ cmd: 'subagent-hook', cwd: '/w/alpha', source: 'cli', ...who, args }, deps);
    const hook = { event: 'PostToolUse', agent: 'a1b2' };
    // No session token: refused, whoever asks (the owner too), and nobody's words looked at.
    for (const who of [{}, { owner: OWNER }, { token: 'guess' }])
      expect(await ask(hook, who)).toMatchObject({ ok: false, code: 'forbidden' });
    expect(calls).toEqual([]);
    // Each id kind: a malformed one is refused before anyone is asked.
    for (const k of ['agent', 'spawn', 'ended'])
      for (const bad of ['../x', 'a b', 'x'.repeat(65), '', 7])
        expect(await ask({ event: 'PostToolUse', [k]: bad })).toMatchObject({ ok: false, code: 'usage' });
    expect(await ask({ event: 'PostToolUse', agent: 'a1', spawn: 'toolu_1' })).toMatchObject({ ok: false, code: 'usage' });
    expect(await ask({ agent: 'a1' })).toMatchObject({ ok: false, code: 'usage' });
    expect(calls).toEqual([]);
    expect(await ask(hook)).toEqual({ ok: true, context: 'ctx' });
    expect(await ask({ event: 'PostToolUse', spawn: 'toolu_01AbC-_9' })).toEqual({ ok: true, context: 'ctx' });
    expect(await ask({ event: 'UserPromptSubmit', ended: 'x'.repeat(64) })).toEqual({ ok: true, context: 'ctx' });
    expect(calls).toEqual([
      'alpha PostToolUse {"agent":"a1b2"}',
      'alpha PostToolUse {"spawn":"toolu_01AbC-_9"}',
      `alpha UserPromptSubmit {"ended":"${'x'.repeat(64)}"}`,
    ]);
  });

  it('stop-agents is owner-only and reports stopped and left work', async () => {
    const calls: string[] = [];
    const deps = {
      names: () => ['alpha'],
      projectAt: () => null,
      agentOf: (token: string) => (token === 'agent-token' ? 'alpha' : null),
      isOwner,
      stopAgents: () => {
        calls.push('sessions then jobs');
        return {
          ok: true,
          stopped: [{ kind: 'session', name: 'alpha' }, { kind: 'job', name: 'j1' }],
          left: [{ kind: 'session', name: 'terminal', why: '터미널에서 열린 대화' }],
        };
      },
    } as unknown as ControlDeps;
    expect(await answerControl({ cmd: 'stop-agents', cwd: '/tmp', source: 'cli', token: 'agent-token', args: {} }, deps))
      .toMatchObject({ ok: false, code: 'forbidden' });
    // SEC-CONTROL: no token is not the owner; nor is an agent that also sends the owner token.
    expect(await answerControl({ cmd: 'stop-agents', cwd: '/tmp', source: 'cli', args: {} }, deps))
      .toMatchObject({ ok: false, code: 'forbidden', error: expect.stringContaining('owner-token') });
    expect(await answerControl({ cmd: 'stop-agents', cwd: '/tmp', source: 'cli', owner: 'guess', args: {} }, deps))
      .toMatchObject({ ok: false, code: 'forbidden' });
    expect(await answerControl({ cmd: 'stop-agents', cwd: '/tmp', source: 'cli', token: 'agent-token', owner: OWNER, args: {} }, deps))
      .toMatchObject({ ok: false, code: 'forbidden' });
    expect(calls).toEqual([]);
    expect(await answerControl({ cmd: 'stop-agents', cwd: '/tmp', source: 'cli', owner: OWNER, args: {} }, deps))
      .toEqual({
        ok: true,
        stopped: [{ kind: 'session', name: 'alpha' }, { kind: 'job', name: 'j1' }],
        left: [{ kind: 'session', name: 'terminal', why: '터미널에서 열린 대화' }],
      });
    expect(calls).toEqual(['sessions then jobs']);
  });

  it('codex -d: the description reaches the daemon (null without it); a bad one is refused', async () => {
    const got: Array<string | null | undefined> = [];
    const deps = {
      names: () => ['alpha'],
      projectAt: () => null,
      codex: (r: { desc?: string | null }) => (got.push(r.desc), Promise.resolve({ ok: true } as Reply)),
    } as unknown as ControlDeps;
    const ask = (args: Record<string, unknown>) =>
      answerControl({ cmd: 'codex', cwd: '/tmp', source: 'cli', args: { spec: '/s/a.md', ...args } }, deps);
    await ask({ desc: ' 앱 알림 UI 개선 ' });
    await ask({});
    expect(got).toEqual(['앱 알림 UI 개선', null]);
    expect(await ask({ desc: 'x'.repeat(81) })).toMatchObject({ ok: false, code: 'usage' });
    expect(await ask({ desc: 'a\nb' })).toMatchObject({ ok: false, code: 'usage' });
    expect(got).toHaveLength(2);
  });

  it('send: the project the owner stands in wins over --from; --from stands in for none', async () => {
    const got: Array<string | null> = [];
    const deps = {
      names: () => ['alpha', 'beta'],
      projectAt: (cwd: string) => (cwd === '/w/alpha' ? 'alpha' : null),
      isOwner,
      send: (r: { from: string | null }) => (
        got.push(r.from),
        Promise.resolve({ ok: true } as Reply)
      ),
    } as unknown as ControlDeps;
    const req = (cwd: string, from: string | null) =>
      answerControl(
        { cmd: 'send', cwd, source: 'cli', owner: OWNER, args: { to: 'beta', text: 'x', from } },
        deps,
      );
    await req('/w/alpha', 'postbox');
    await req('/tmp', 'postbox');
    await req('/tmp', null);
    expect(got).toEqual(['alpha', 'postbox', null]);
    expect(await req('/tmp', 'bad name!')).toMatchObject({ ok: false, code: 'usage' });
  });

  it('S4.1: an unidentified caller (an agty job) never sends unnamed, as --from or as its folder; it renews nothing', async () => {
    const got: Array<string | null> = [];
    const posts: Array<string | null> = [];
    const renewed: string[] = [];
    const deps = {
      names: () => ['alpha', 'beta', 'gamma'],
      projectAt: (cwd: string) => (cwd.startsWith('/w/') ? cwd.slice(3) : null),
      isOwner,
      send: (r: { from: string | null }) => (got.push(r.from), Promise.resolve({ ok: true } as Reply)),
      groupPost: (r: { from: string | null }) => (posts.push(r.from), Promise.resolve({ ok: true } as Reply)),
      renew: (name: string) => (renewed.push(name), { ok: true, name, renew: 'pending' }),
    } as unknown as ControlDeps;
    const ask = (cmd: string, cwd: string, args: Record<string, unknown>) =>
      answerControl({ cmd, cwd, source: 'cli', args }, deps);
    await ask('send', '/tmp', { to: 'beta', text: 'x' });
    await ask('send', '/tmp', { to: 'beta', text: 'x', from: 'gamma' });
    await ask('send', '/w/beta', { to: 'beta', text: 'x' });
    await ask('send', '/w/gamma', { to: 'beta', text: 'x' });
    await ask('send', '/tmp', { group: '전체', text: 'x', from: 'gamma' });
    expect(got).toEqual([UNIDENTIFIED_FROM, UNIDENTIFIED_FROM, UNIDENTIFIED_FROM, UNIDENTIFIED_FROM]);
    expect(posts).toEqual([UNIDENTIFIED_FROM]);
    expect(await ask('renew', '/w/beta', { text: 'h' })).toMatchObject({ ok: false, code: 'forbidden' });
    expect(renewed).toEqual([]);
    // The owner keeps both.
    expect(await answerControl({ cmd: 'renew', cwd: '/w/beta', source: 'cli', owner: OWNER, args: { text: 'h' } }, deps)).toMatchObject({ ok: true });
    expect(renewed).toEqual(['beta']);
  });

  it('TOKEN-GUARD (TG-09): an agent token naming the target sends as itself (the messenger refuses it); the owner\'s terminal in that folder sends unnamed', async () => {
    const got: Array<{ to: string; from: string | null }> = [];
    const deps = {
      names: () => ['alpha', 'beta'],
      projectAt: (cwd: string) => (cwd === '/w/alpha' ? 'alpha' : null),
      agentOf: (token: string) => (token === 'agent-token' ? 'alpha' : null),
      isOwner,
      send: (r: { to: string; from: string | null }) => (got.push({ to: r.to, from: r.from }), Promise.resolve({ ok: true } as Reply)),
    } as unknown as ControlDeps;
    const req = (cwd: string, token?: string) =>
      answerControl({ cmd: 'send', cwd, source: 'cli', owner: OWNER, ...(token && { token }), args: { to: 'alpha', text: 'x' } }, deps);
    await req('/tmp', 'agent-token'); // the agent itself, anywhere: a self-send
    await req('/w/alpha'); // no token, in alpha's folder: the owner's terminal
    await req('/w/alpha', 'agent-token');
    expect(got).toEqual([
      { to: 'alpha', from: 'alpha' },
      { to: 'alpha', from: null },
      { to: 'alpha', from: 'alpha' },
    ]);
  });

  it('S-06: an agent token renews only itself or its own Workers; the owner keeps --project', async () => {
    const renewed: string[] = [];
    const deps = {
      names: () => ['alpha', 'alpha-a', 'beta'],
      projectAt: () => null,
      projectOf: (n: string) => (n === 'alpha-a' ? 'alpha' : n),
      agentOf: (token: string) => (token === 'alpha-token' ? 'alpha' : token === 'beta-token' ? 'beta' : null),
      isOwner,
      renew: (name: string) => (renewed.push(name), { ok: true, name, renew: 'pending' }),
    } as unknown as ControlDeps;
    const renew = (project: string, token?: string, cwd = '/tmp') =>
      answerControl({ cmd: 'renew', cwd, source: 'cli', ...(token && (token === OWNER ? { owner: token } : { token })), args: { project, text: 'h' } }, deps);
    expect(await renew('alpha', 'beta-token')).toMatchObject({ ok: false, code: 'forbidden' });
    expect(await renew('alpha-a', 'beta-token')).toMatchObject({ ok: false, code: 'forbidden' });
    expect(await renew('beta', 'beta-token')).toMatchObject({ ok: true });
    expect(await renew('alpha-a', 'alpha-token')).toMatchObject({ ok: true }); // a Lead its own Worker
    expect(await renew('alpha', OWNER)).toMatchObject({ ok: true }); // the owner
    expect(await renew('alpha')).toMatchObject({ ok: false, code: 'forbidden' }); // SEC-CONTROL: no token, not the owner
    expect(renewed).toEqual(['beta', 'alpha-a', 'alpha']);
  });

  it('send --group and groups read use the daemon room contract', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const deps = {
      names: () => ['alpha'], projectAt: () => null, isOwner,
      groupPost: (request: Record<string, unknown>) => (sent.push(request), Promise.resolve({ ok: true, post: { targets: ['alpha'] } })),
      groups: () => ({ ok: true, groups: [{ id: 'all', name: '전체', members: ['alpha'] }] }),
      groupRead: (room: string, n: number) => ({ ok: true, room, n, posts: [] }),
    } as unknown as ControlDeps;
    expect(await answerControl({ cmd: 'send', cwd: '/tmp', source: 'cli', owner: OWNER, args: { group: '전체', text: '@전체 확인' } }, deps)).toMatchObject({ ok: true });
    expect(sent).toEqual([{ room: '전체', text: '@전체 확인', from: null, source: 'cli', owner: true }]);
    sent.length = 0;
    await answerControl({ cmd: 'send', cwd: '/tmp', source: 'messenger:pc', owner: OWNER, args: { group: '전체', text: '@전체 x' } }, deps);
    expect(sent[0].source).toBe('cli'); // the app's source is not claimable over the socket
    expect(await answerControl({ cmd: 'groups', cwd: '/tmp', source: 'cli', args: { read: '전체', n: 3 } }, deps)).toEqual({ ok: true, room: '전체', n: 3, posts: [] });
  });

  it("E1.5: the owner's send --group says so (the room's notice rate skips it), even from a project folder; an unidentified caller does not", async () => {
    const sent: Array<Record<string, unknown>> = [];
    const deps = {
      names: () => ['alpha'], projectAt: () => 'alpha', isOwner, agentOf: () => null,
      groupPost: (request: Record<string, unknown>) => (sent.push(request), Promise.resolve({ ok: true, post: { targets: [] } })),
      groups: () => ({ ok: true, groups: [{ id: 'all', name: '전체', members: ['alpha'] }] }),
    } as unknown as ControlDeps;
    await answerControl({ cmd: 'send', cwd: '/w/alpha', source: 'cli', owner: OWNER, args: { group: '전체', text: '공지' } }, deps);
    await answerControl({ cmd: 'send', cwd: '/w/alpha', source: 'cli', args: { group: '전체', text: '공지' } }, deps);
    expect(sent[0]).toMatchObject({ from: 'alpha', owner: true });
    expect(sent[1]).toMatchObject({ from: '(cli)' });
    expect(sent[1]).not.toHaveProperty('owner');
  });

  it('S4.2: an agent token posts to and reads only the rooms it is a member of', async () => {
    const posted: string[] = [];
    const read: string[] = [];
    const deps = {
      names: () => ['alpha', 'beta'],
      projectAt: () => null,
      isOwner,
      agentOf: (token: string) => (token === 'alpha-token' ? 'alpha' : null),
      groups: () => ({ ok: true, groups: [{ id: 'all', name: '전체', members: ['alpha', 'beta'] }, { id: 'g1', name: 'beta-room', members: ['beta'] }] }),
      groupPost: (r: { room: string }) => (posted.push(r.room), Promise.resolve({ ok: true })),
      groupRead: (room: string) => (read.push(room), { ok: true, room, posts: [] }),
    } as unknown as ControlDeps;
    const ask = (args: Record<string, unknown>, who: { token?: string; owner?: string }) =>
      answerControl({ cmd: args.read ? 'groups' : 'send', cwd: '/tmp', source: 'cli', ...who, args }, deps);
    const alpha = { token: 'alpha-token' };
    expect(await ask({ group: 'beta-room', text: '@beta x' }, alpha)).toMatchObject({ ok: false, code: 'out_of_scope' });
    expect(await ask({ group: 'g1', text: '@beta x' }, alpha)).toMatchObject({ ok: false, code: 'out_of_scope' });
    expect(await ask({ read: 'beta-room' }, alpha)).toMatchObject({ ok: false, code: 'out_of_scope' });
    expect(await ask({ group: '전체', text: 'x' }, alpha)).toMatchObject({ ok: true });
    expect(await ask({ read: 'all' }, alpha)).toMatchObject({ ok: true });
    // No token (every `agty job`, a Codex worker) or a forged one is a member of no room but the
    // all-members one: it reaches nothing an agent cannot (security.md §8).
    for (const nobody of [{}, { token: 'forged' }]) {
      expect(await ask({ group: 'beta-room', text: '@beta x' }, nobody)).toMatchObject({ ok: false, code: 'out_of_scope' });
      expect(await ask({ read: 'beta-room' }, nobody)).toMatchObject({ ok: false, code: 'out_of_scope' });
    }
    expect(await ask({ group: '전체', text: 'x' }, {})).toMatchObject({ ok: true });
    expect(await ask({ read: 'all' }, {})).toMatchObject({ ok: true });
    // The owner reaches every room; an unknown room is the room store's to refuse.
    expect(await ask({ group: 'beta-room', text: 'x' }, { owner: OWNER })).toMatchObject({ ok: true });
    expect(await ask({ read: 'beta-room' }, { owner: OWNER })).toMatchObject({ ok: true });
    expect(posted).toEqual(['전체', '전체', 'beta-room']);
    expect(read).toEqual(['all', 'all', 'beta-room']);
  });

  it('D3: a Worker’s token is the Worker; its jobs, Codex tasks and tasks belong to its project', async () => {
    const got: Array<Record<string, unknown>> = [];
    const deps = {
      names: () => ['alpha', 'alpha-a'],
      projectAt: () => 'alpha', // its folder is the project's: cwd never says which agent
      agentOf: (token: string) => (token === 'worker-token' ? 'alpha-a' : null),
      projectOf: (name: string) => (name === 'alpha-a' || name === 'alpha' ? 'alpha' : null),
      send: (r: Record<string, unknown>) => (got.push(r), Promise.resolve({ ok: true } as Reply)),
      job: (r: Record<string, unknown>) => (got.push(r), { ok: true }),
      task: (_a: unknown, who: Record<string, unknown>) => (got.push(who), { ok: true }),
    } as unknown as ControlDeps;
    const as = (cmd: string, args: Record<string, unknown>) =>
      answerControl({ cmd, cwd: '/w/alpha', source: 'cli', token: 'worker-token', args }, deps);
    await as('send', { to: 'alpha', text: 'done' });
    await as('job', { cmd: 'make', task: 'T-1' });
    await as('task', { op: 'list' });
    expect(got.map((r) => r.from ?? r.project ?? r.by)).toEqual(['alpha-a', 'alpha', 'alpha']);
    expect(got[1].task).toBe('T-1'); // D6: --task reaches the job
    expect(got[2]).toEqual({ by: 'alpha-a', project: 'alpha', agent: 'alpha-a' });
  });

  it('D3: worker add/start/list through the engine action, for the owner only', async () => {
    const actions: Array<Record<string, unknown>> = [];
    const deps = {
      names: () => ['alpha', 'alpha-a'],
      projectAt: () => null,
      agentOf: (token: string) => (token === 'agent-token' ? 'alpha' : null),
      isOwner,
      workers: () => [{ name: 'alpha-a', project: 'alpha', role: 'worker' }],
      engineAction: (r: Record<string, unknown>) => (
        actions.push(r), Promise.resolve({ ok: true, note: 'n' })
      ),
    } as unknown as ControlDeps;
    const ask = (args: Record<string, unknown>, token?: string) =>
      answerControl({ cmd: 'worker', cwd: '/tmp', source: 'cli', ...(token ? { token } : { owner: OWNER }), args }, deps);
    expect(await ask({ op: 'add', project: 'alpha', name: 'alpha-b', model: 'sonnet' })).toEqual({
      ok: true,
      name: 'alpha-b',
      action: 'add',
      note: 'n',
    });
    expect(actions[0]).toMatchObject({
      type: 'engineAction',
      action: 'add',
      name: 'alpha-b',
      role: 'worker',
      project: 'alpha',
      model: 'sonnet',
    });
    expect(await ask({ op: 'start', name: 'alpha-a' })).toMatchObject({ ok: true });
    expect(await ask({ op: 'start', name: 'alpha' })).toMatchObject({ code: 'unknown_worker' });
    expect(await ask({ op: 'list' })).toMatchObject({ ok: true, workers: [{ name: 'alpha-a' }] });
    expect(await ask({ op: 'add', project: 'alpha', name: 'x' }, 'agent-token')).toMatchObject({
      code: 'forbidden',
    });
    // SEC-CONTROL: no token (an agent that dropped AGTY_AGENT_TOKEN) is not the owner either.
    expect(await answerControl({ cmd: 'worker', cwd: '/tmp', source: 'cli', args: { op: 'remove', name: 'alpha-a' } }, deps))
      .toMatchObject({ code: 'forbidden' });
    expect(await ask({ op: 'fly', name: 'x' })).toMatchObject({ code: 'usage' });
    expect(actions).toHaveLength(2);
    // D5: `--provider codex` reaches the engine's add.
    expect(await ask({ op: 'add', project: 'alpha', name: 'alpha-c', provider: 'codex', effort: 'high' })).toMatchObject({ ok: true });
    expect(actions[2]).toMatchObject({ action: 'add', name: 'alpha-c', role: 'worker', provider: 'codex', effort: 'high' });
  });

  it("S3-3: a token this daemon retired, or any unknown one once hashes were lost, is never the owner; another daemon's token still is", async () => {
    const called: string[] = [];
    const sent: Array<Record<string, unknown>> = [];
    let lost = false;
    const deps = {
      names: () => ['alpha', 'alpha-a'],
      projectAt: () => null,
      agentOf: (t: string) => (t === 'live-token' ? 'alpha' : null),
      wasOurs: (t: string) => lost || t === 'old-token',
      isOwner,
      workers: () => [{ name: 'alpha-a', project: 'alpha', role: 'worker' }],
      engineAction: (r: { action: string }) => (called.push(r.action), Promise.resolve({ ok: true })),
      stopAgents: () => (called.push('stop-agents'), { ok: true }),
      send: (r: Record<string, unknown>) => (sent.push(r), Promise.resolve({ ok: true } as Reply)),
    } as unknown as ControlDeps;
    // Every request carries the valid owner token, as the CLI sent it before the fix.
    const ask = (cmd: string, args: Record<string, unknown>, token?: string) =>
      answerControl({ cmd, cwd: '/tmp', source: 'cli', ...(token && { token }), owner: OWNER, args }, deps);
    const remove = { op: 'remove', name: 'alpha-a', purge: true };
    const asAgent = await ask('worker', remove, 'live-token');
    expect(asAgent).toMatchObject({ ok: false, code: 'forbidden' }); // a known agent: as today
    // A retired token is not a live agent: it gets the one stale-token refusal, not the agent's reason.
    expect(asAgent.error).not.toBe(STALE_TOKEN);
    expect(await ask('worker', remove, 'old-token')).toEqual({ ok: false, code: 'forbidden', error: STALE_TOKEN });
    expect(await ask('stop-agents', {}, 'old-token')).toEqual({ ok: false, code: 'forbidden', error: STALE_TOKEN });
    expect(await ask('project', { op: 'remove', name: 'alpha' }, 'old-token')).toMatchObject({ code: 'forbidden' });
    expect(called).toEqual([]);
    // Otherwise what it is today: an unidentified caller.
    await ask('send', { to: 'alpha', text: 'hi' }, 'old-token');
    expect(sent.at(-1)?.from).toBe(UNIDENTIFIED_FROM);
    // Another daemon's token (a runner's temp HOME started from an agent): the owner, as today.
    expect(await ask('worker', remove, 'foreign-token')).toMatchObject({ ok: true });
    expect(called).toEqual(['remove']);
    // Hashes lost: any token this daemon does not know is refused; no token is still the owner.
    lost = true;
    expect(await ask('worker', remove, 'foreign-token')).toMatchObject({ code: 'forbidden' });
    expect(await ask('stop-agents', {}, 'foreign-token')).toMatchObject({ code: 'forbidden' });
    expect(called).toEqual(['remove']);
    expect(await ask('worker', remove)).toMatchObject({ ok: true });
    expect(await ask('worker', remove, 'live-token')).toEqual(asAgent);
    expect(called).toEqual(['remove', 'remove']);
  });

  it("S3-11: job and codex --project: an agent's token names only its own project; the owner any", async () => {
    const started: Array<[string, unknown]> = [];
    const deps = {
      names: () => ['alpha', 'alpha-a', 'beta'],
      projectAt: () => null,
      agentOf: (t: string) => ({ 'lead-token': 'alpha', 'worker-token': 'alpha-a' })[t] ?? null,
      projectOf: (n: string) => (n === 'alpha-a' ? 'alpha' : n),
      isOwner,
      job: (r: { project: unknown }) => (started.push(['job', r.project]), { ok: true }),
      codex: (r: { project: unknown }) => (started.push(['codex', r.project]), Promise.resolve({ ok: true } as Reply)),
    } as unknown as ControlDeps;
    const ask = (cmd: string, project: string, who: { token: string } | { owner: string }) =>
      answerControl({ cmd, cwd: '/tmp', source: 'cli', ...who, args: { cmd: 'make', spec: '/s.md', project } }, deps);
    for (const cmd of ['job', 'codex']) {
      for (const token of ['lead-token', 'worker-token']) {
        const r = await ask(cmd, 'beta', { token });
        expect(r).toMatchObject({ ok: false, code: 'forbidden' });
        expect(r.error).toBe(OTHER_PROJECT_WORK);
        expect(await ask(cmd, 'alpha', { token })).toMatchObject({ ok: true }); // a Worker names its Lead's
      }
      expect(await ask(cmd, 'alpha-a', { token: 'lead-token' })).toMatchObject({ ok: true }); // its own Worker: alpha's
      expect(await ask(cmd, 'beta', { owner: OWNER })).toMatchObject({ ok: true });
      expect(await ask(cmd, 'gamma', { owner: OWNER })).toMatchObject({ code: 'unknown_project' });
      expect(await ask(cmd, 'beta', { owner: 'not-the-owner' })).toMatchObject({ ok: true }); // unidentified: as today
    }
    expect(started).toEqual([
      ['job', 'alpha'], ['job', 'alpha'], ['job', 'alpha'], ['job', 'beta'], ['job', 'beta'],
      ['codex', 'alpha'], ['codex', 'alpha'], ['codex', 'alpha'], ['codex', 'beta'], ['codex', 'beta'],
    ]);
  });

  it("T-296: job and codex --task: an agent's token names only a Task of its own project; the owner any", async () => {
    const started: Array<[string, unknown]> = [];
    const deps = {
      names: () => ['alpha', 'alpha-a', 'beta'],
      projectAt: () => null,
      agentOf: (t: string) => ({ 'lead-token': 'alpha', 'worker-token': 'alpha-a' })[t] ?? null,
      projectOf: (n: string) => (n === 'alpha-a' ? 'alpha' : n),
      taskProject: (id: string) => ({ 'T-1': 'alpha', 'T-2': 'beta' })[id] ?? null,
      isOwner,
      job: (r: { task: unknown }) => (started.push(['job', r.task]), { ok: true }),
      codex: (r: { task: unknown }) => (started.push(['codex', r.task]), Promise.resolve({ ok: true } as Reply)),
    } as unknown as ControlDeps;
    const ask = (cmd: string, task: string, who: { token: string } | { owner: string }, d = deps) =>
      answerControl({ cmd, cwd: '/tmp', source: 'cli', ...who, args: { cmd: 'make', spec: '/s.md', task } }, d);
    const foreign = { ok: false, code: 'out_of_scope', error: koText('task_other_project', { task: 'T-2' }) };
    for (const cmd of ['job', 'codex']) {
      for (const token of ['lead-token', 'worker-token']) {
        expect(await ask(cmd, 'T-2', { token })).toEqual(foreign);
        expect(await ask(cmd, 'T-1', { token })).toMatchObject({ ok: true }); // a Worker names its Lead's Task
      }
      expect(await ask(cmd, 'T-9', { token: 'lead-token' })).toMatchObject({ ok: true }); // start refuses an unknown Task
      expect(await ask(cmd, 'T-2', { owner: OWNER })).toMatchObject({ ok: true });
      expect(await ask(cmd, 'T-2', { owner: 'not-the-owner' })).toMatchObject({ ok: true });
    }
    const unscoped = { ...deps, taskProject: undefined } as unknown as ControlDeps;
    expect(await ask('job', 'T-2', { token: 'lead-token' }, unscoped)).toMatchObject({ ok: true });
    expect(started).toEqual([
      ['job', 'T-1'], ['job', 'T-1'], ['job', 'T-9'], ['job', 'T-2'], ['job', 'T-2'],
      ['codex', 'T-1'], ['codex', 'T-1'], ['codex', 'T-9'], ['codex', 'T-2'], ['codex', 'T-2'],
      ['job', 'T-2'],
    ]);
  });
});

describe('agty CLI', () => {
  it.skipIf(process.platform !== 'linux')(
    'SEC-CONTROL: an agent that drops AGTY_AGENT_TOKEN, or runs agty through a job of this daemon, is not the owner',
    async () => {
      const h = home();
      const token = 'A'.repeat(43);
      const cfg = path.dirname(controlPath(h));
      fs.mkdirSync(cfg, { recursive: true });
      // What agentTokens.ts keeps: the sha256 of each token it issued.
      const hash = createHash('sha256').update(token).digest('hex');
      fs.writeFileSync(path.join(cfg, 'agent-tokens.json'), JSON.stringify({ v: 1, tokens: { alpha: hash } }));
      const { seen } = await daemon(h, {
        agentOf: (t) => (t === token ? 'alpha' : null),
        workers: () => [],
      });
      // The agent's shell has the token; the agty it runs does not (unset, not exec'd).
      const shell = (env: Record<string, string>, unset: string) =>
        new Promise<ControlRequest>((resolve) => {
          const child = spawn('/bin/sh', ['-c', `unset ${unset}; "${process.execPath}" "${CLI}" worker list; r=$?; exit $r`], {
            cwd: h,
            env: { PATH: process.env.PATH, HOME: h, ...env },
            stdio: 'ignore',
          });
          child.on('close', () => resolve(seen.at(-1)!));
        });
      const dropped = await shell({ AGTY_AGENT_TOKEN: token }, 'AGTY_AGENT_TOKEN');
      expect(dropped.token).toBe(token); // still that agent
      expect(dropped.owner).toBeUndefined();
      // A job of this daemon (its record in the jobs folder): no owner token, not an agent either.
      const job = '1101-020000-alpha';
      const jobs = jobsDir(h, 'linux');
      fs.mkdirSync(jobs, { recursive: true });
      fs.writeFileSync(path.join(jobs, `${job}.json`), '{}');
      const inJob = await shell({ AGTY_JOB_ID: job }, 'AGTY_JOB_ID');
      expect(inJob.token).toBeUndefined();
      expect(inJob.owner).toBeUndefined();
      // Neither (a token another daemon issued, as in a runner's temp HOME): the owner.
      const owner = await shell({ AGTY_AGENT_TOKEN: 'B'.repeat(43) }, 'NOTHING');
      expect(owner.owner).toBe(fs.readFileSync(path.join(cfg, 'owner-token'), 'utf-8').trim());
      expect(owner.token).toBe('B'.repeat(43));
    },
  );

  it.runIf(process.platform !== 'win32')(
    'SEC-CONTROL: what the orchestrators run all day still works for an agent; the owner’s terminal keeps the owner commands',
    async () => {
      const h = home();
      const token = 'C'.repeat(43);
      const cfg = path.dirname(controlPath(h));
      fs.mkdirSync(cfg, { recursive: true });
      const hash = createHash('sha256').update(token).digest('hex');
      fs.writeFileSync(path.join(cfg, 'agent-tokens.json'), JSON.stringify({ v: 1, tokens: { alpha: hash } }));
      const reached: string[] = [];
      const { seen } = await daemon(h, {
        agentOf: (t) => (t === token ? 'alpha' : null),
        projectOf: (n) => n,
        groupPost: (r) => (reached.push(`groupPost ${r.room} ${r.from}`), Promise.resolve({ ok: true, room: r.room })),
        groups: () => ({ ok: true, groups: [{ name: '전체', members: ['alpha', 'beta'] }] }),
        groupRead: () => ({ ok: true, posts: [] }),
        workers: () => [],
        engineAction: () =>
          Promise.resolve({ type: 'engineActionResult', requestId: 'r', action: 'start', name: 'alpha', ok: true }),
        task: (a) => ({ ok: true, project: 'alpha', mode: a.mode ?? 'reuse' }),
      });
      const handoff = path.join(h, 'handoff.md');
      fs.writeFileSync(handoff, 'state\n');
      const spec = path.join(h, 'spec.md');
      fs.writeFileSync(spec, '# spec\n');
      const agentEnv = { env: { AGTY_AGENT_TOKEN: token, AGTY_OUTPUT: 'json' } };
      for (const args of [
        ['send', 'beta', 'hello'],
        ['send', '--group', '전체', 'hello all'],
        ['groups'],
        ['groups', 'read', '전체', '-n', '5'],
        ['job', '-d', '빌드', 'echo hi'],
        ['job', '-t', '-d', '터미널', 'echo hi'],
        ['job', '--gpu', '--vram', '4', '-d', '학습', 'python train.py'],
        ['jobs'],
        ['stop', '4242'],
        ['renew', handoff],
        ['codex'],
        ['codex', '-m', 'gpt-5', '-d', '리뷰', '--worktree', spec],
        ['hw', '--json'],
        ['task', 'mode'],
      ]) {
        const r = await cli(h, args, agentEnv);
        expect({ args, code: r.code, err: r.err }).toEqual({ args, code: 0, err: '' });
        expect(seen.at(-1)).toMatchObject({ token });
        expect(seen.at(-1)!.owner).toBeUndefined();
      }
      expect(reached).toEqual(['groupPost 전체 alpha']);
      // The owner-only commands stay refused for that agent ...
      for (const args of [['worker', 'list'], ['task', 'mode', 'auto'], ['trust', 'alpha']])
        expect((await cli(h, args, agentEnv)).code).not.toBe(0);
      // ... and work from the owner's terminal (no agent token, the owner-token file there).
      for (const args of [['worker', 'list'], ['task', 'mode', 'auto']]) {
        const r = await cli(h, args, { env: { AGTY_OUTPUT: 'json' } });
        expect({ args, code: r.code, err: r.err }).toEqual({ args, code: 0, err: '' });
        expect(seen.at(-1)!.owner).toBe(fs.readFileSync(path.join(cfg, 'owner-token'), 'utf-8').trim());
      }
    },
  );

  it.runIf(process.platform !== 'win32')(
    "TERM-P3: permission-hook prints the owner's allow or deny as the hook's decision; no answer or no token prints nothing (Claude's own dialog), exit 0",
    async () => {
      const h = home();
      const token = 'P'.repeat(43);
      const asked: Array<[string, string, unknown]> = [];
      let answer: 'allow' | 'deny' | null = 'allow';
      await daemon(h, {
        agentOf: (t) => (t === token ? 'alpha' : null),
        permission: (agent, ask) => (asked.push([agent, ask.tool, ask.input]), Promise.resolve(answer)),
      });
      const hookInput = JSON.stringify({
        hook_event_name: 'PermissionRequest',
        session_id: 's-1',
        tool_name: 'Bash',
        tool_input: { command: 'rm -rf build', description: 'Clean the build' },
      });
      const hook = (env: Record<string, string>) => cli(h, ['permission-hook'], { env, input: hookInput });
      const decision = (out: string) =>
        (JSON.parse(out) as { hookSpecificOutput: { hookEventName: string; decision: { behavior: string } } })
          .hookSpecificOutput;
      let r = await hook({ AGTY_AGENT_TOKEN: token });
      expect(r.code).toBe(0);
      expect(decision(r.out)).toMatchObject({ hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } });
      expect(asked).toEqual([['alpha', 'Bash', { command: 'rm -rf build', description: 'Clean the build' }]]);
      answer = 'deny';
      r = await hook({ AGTY_AGENT_TOKEN: token });
      expect(decision(r.out).decision).toMatchObject({ behavior: 'deny', message: expect.any(String) });
      answer = null; // the wait ran out
      r = await hook({ AGTY_AGENT_TOKEN: token });
      expect({ code: r.code, out: r.out }).toEqual({ code: 0, out: '' });
      // Not an agent session (no token): refused before anyone is asked.
      r = await hook({});
      expect({ code: r.code, out: r.out }).toEqual({ code: 0, out: '' });
      expect(asked).toHaveLength(3);
    },
  );

  it.runIf(process.platform !== 'win32')(
    "T-241: subagent-hook: the session's own tool calls never reach the daemon; a sub-agent's start gets the note with a fresh mark, its next hook the owner's words once, then nothing",
    async () => {
      const h = home();
      const token = 'S'.repeat(43);
      const lead = path.join(h, '.claude', 'projects', '-w', 's-1.jsonl');
      fs.mkdirSync(path.dirname(lead), { recursive: true });
      fs.writeFileSync(lead, '');
      const asked: string[] = [];
      const direct = new DirectWords({
        file: path.join(h, 'direct-words.json'),
        transcriptOf: () => lead,
        binding: () => ({ employee: 'e', started: 1, ended: null, paid: [], spawner: 'alpha' }),
        relay: () => Promise.resolve(true),
        tellLead: () => Promise.resolve(true),
        log: () => undefined,
      });
      cleanup.push(() => direct.stop());
      const { seen } = await daemon(h, {
        agentOf: (t) => (t === token ? 'alpha' : null),
        subagentHook: (agent, event, on) => (asked.push(`${agent} ${event} ${JSON.stringify(on)}`), direct.hook(agent, event, on)),
      });
      const hook = (input: Record<string, unknown>, env: Record<string, string> = { AGTY_AGENT_TOKEN: token }) =>
        cli(h, ['subagent-hook'], { env, input: JSON.stringify({ session_id: 's-1', ...input }) });
      const context = (out: string) =>
        (JSON.parse(out) as { hookSpecificOutput: { hookEventName: string; additionalContext: string } }).hookSpecificOutput;
      // The Lead's own tool call (no agent_id) other than a sub-agent's, its plain prompt, and a malformed id:
      // nothing, and nobody asked.
      const silent = { code: 0, out: '', err: '' };
      expect(await hook({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: 'toolu_1' })).toEqual(silent);
      expect(await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'look at <task-notification>' })).toEqual(silent);
      expect(await hook({ hook_event_name: 'PostToolUse', agent_id: '../x' })).toEqual(silent);
      expect(await hook({ hook_event_name: 'PostToolUse', tool_name: 'Agent', tool_use_id: '../x' })).toEqual(silent);
      expect(asked).toEqual([]);
      expect(seen).toEqual([]); // the socket was never even opened
      // Its start: the note, with a mark of 8 fresh hex digits.
      let r = await hook({ hook_event_name: 'SubagentStart', agent_id: 'a1b2' });
      expect(r.code).toBe(0);
      const start = context(r.out);
      expect(start.hookEventName).toBe('SubagentStart');
      const mark = /begins exactly with ⟨owner ([0-9a-f]{8})⟩\./.exec(start.additionalContext)?.[1];
      expect(mark).toBeDefined();
      expect(start.additionalContext).toContain('Keep the mark secret');
      // Another sub-agent's mark is another.
      r = await hook({ hook_event_name: 'SubagentStart', agent_id: 'c3d4' });
      expect(context(r.out).additionalContext).not.toContain(mark);
      // Nothing waits: silent, and quick.
      const t0 = Date.now();
      expect(await hook({ hook_event_name: 'PostToolUse', agent_id: 'a1b2', tool_name: 'Bash' })).toEqual({ code: 0, out: '', err: '' });
      expect(Date.now() - t0).toBeLessThan(3_000);
      direct.add({ messageId: 'm1', to: 'alpha', agent: 'a1b2', spawnId: 'toolu_1', desc: 'd', text: 'stop ⟨here⟩', created: 1, source: 'messenger:pc' });
      // Not its session: refused (silent), the words stay.
      expect((await hook({ hook_event_name: 'PostToolUse', agent_id: 'a1b2' }, {})).out).toBe('');
      r = await hook({ hook_event_name: 'PostToolUse', agent_id: 'a1b2', tool_name: 'Bash' });
      expect(r.out).toBe(
        `${JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: `⟨owner ${mark}⟩ stop 〈here⟩` } })}\n`,
      );
      expect(await hook({ hook_event_name: 'SubagentStop', agent_id: 'a1b2' })).toEqual({ code: 0, out: '', err: '' });
      expect(direct.wordsOf('toolu_1')).toEqual([{ messageId: 'm1', state: 'delivered' }]);
      // The Lead's Agent call returns (a foreground report): it reads what the owner wrote there, once, no mark.
      r = await hook({ hook_event_name: 'PostToolUse', tool_name: 'Agent', tool_use_id: 'toolu_1' });
      const told = context(r.out);
      expect(told.hookEventName).toBe('PostToolUse');
      expect(told.additionalContext).toContain('stop 〈here⟩');
      expect(told.additionalContext).not.toContain(mark);
      expect(await hook({ hook_event_name: 'PostToolUse', tool_name: 'Agent', tool_use_id: 'toolu_1' })).toEqual(silent);
      // A background report's task notification names the sub-agent: asked, nothing left to tell.
      expect(
        await hook({ hook_event_name: 'UserPromptSubmit', prompt: '<task-notification>\n<task-id>a1b2</task-id>\n<status>completed</status>' }),
      ).toEqual(silent);
      expect(asked.slice(-3)).toEqual([
        'alpha PostToolUse {"spawn":"toolu_1"}',
        'alpha PostToolUse {"spawn":"toolu_1"}',
        'alpha UserPromptSubmit {"ended":"a1b2"}',
      ]);
    },
    30_000,
  );

  it.runIf(process.platform !== 'win32')(
    "T-241: subagent-hook's 5 s is a deadline: a daemon that keeps sending a byte without an answer does not hold the hook, which ends silent",
    async () => {
      const h = home();
      const ep = controlEndpoint(h);
      fs.mkdirSync(path.dirname(ep), { recursive: true });
      const socks: import('net').Socket[] = [];
      const server = (await import('net')).createServer((s) => {
        socks.push(s);
        const tick = setInterval(() => s.write(' '), 300); // never a whole line
        s.on('close', () => clearInterval(tick));
        s.on('error', () => clearInterval(tick));
      });
      await new Promise<void>((resolve) => server.listen(ep, resolve));
      cleanup.push(() => {
        for (const s of socks) s.destroy();
        server.close();
      });
      const t0 = Date.now();
      const r = await cli(h, ['subagent-hook'], {
        env: { AGTY_AGENT_TOKEN: 'S'.repeat(43) },
        input: JSON.stringify({ hook_event_name: 'PostToolUse', agent_id: 'a1b2', tool_name: 'Bash' }),
      });
      const took = Date.now() - t0;
      expect(r).toEqual({ code: 0, out: '', err: '' });
      expect(socks).toHaveLength(1); // it did ask
      expect(took).toBeGreaterThanOrEqual(4_500);
      expect(took).toBeLessThan(9_000);
    },
    30_000,
  );

  it.runIf(process.platform !== 'win32')(
    'FIX-PERM-RESTART: a daemon that goes while permission-hook waits is asked again, the same call, with the rest of its time; no daemon at the first ask prints nothing at once',
    async () => {
      const h = home();
      const token = 'P'.repeat(43);
      const hookInput = JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'rm -rf build' } });
      const hook = () => cli(h, ['permission-hook'], { env: { AGTY_AGENT_TOKEN: token }, input: hookInput });
      // No daemon at all: Claude's own dialog at once, as before.
      const t0 = Date.now();
      expect(await hook()).toEqual({ code: 0, out: '', err: '' });
      expect(Date.now() - t0).toBeLessThan(5_000);
      const asked: Array<number | undefined> = [];
      const askedAt: Array<number | undefined> = [];
      let gone: (() => void) | null = null;
      const first = await daemon(h, {
        agentOf: (t) => (t === token ? 'alpha' : null),
        // The first daemon never answers: it goes (a restart) with the wait open.
        permission: (_agent, ask) => (asked.push(ask.waitMs), askedAt.push(ask.askedAt), gone?.(), new Promise(() => undefined)),
      });
      const socks: import('net').Socket[] = [];
      first.server.on('connection', (s) => socks.push(s));
      const restarted = new Promise<void>((resolve) => {
        gone = () => {
          first.server.close();
          for (const s of socks) s.destroy();
          resolve();
        };
      });
      const r = hook();
      await restarted;
      await daemon(h, {
        agentOf: (t) => (t === token ? 'alpha' : null),
        permission: (_agent, ask) => (asked.push(ask.waitMs), askedAt.push(ask.askedAt), Promise.resolve('allow')),
      });
      const out = await r;
      expect(out.code).toBe(0);
      expect(JSON.parse(out.out)).toMatchObject({ hookSpecificOutput: { decision: { behavior: 'allow' } } });
      expect(asked).toHaveLength(2);
      expect(asked[0]).toBeGreaterThan(250_000);
      expect(asked[1]).toBeLessThan(asked[0]!);
      // T-272: both asks carry the first one's time (the card keeps its start across the restart).
      expect(askedAt[0]).toBeGreaterThanOrEqual(t0);
      expect(askedAt[1]).toBe(askedAt[0]);
    },
    30_000,
  );

  it.runIf(process.platform !== 'win32')(
    'FIX-PERM-RESTART: a daemon that goes and stays away, or answers an error, is no decision: permission-hook prints nothing',
    async () => {
      const h = home();
      const token = 'P'.repeat(43);
      const hookInput = JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'rm -rf build' } });
      const hook = () =>
        cli(h, ['permission-hook'], { env: { AGTY_AGENT_TOKEN: token, AGTY_PERMISSION_GONE_MS: '2000' }, input: hookInput });
      let asked = 0;
      const socks: import('net').Socket[] = [];
      const first = await daemon(h, {
        agentOf: (t) => (t === token ? 'alpha' : null),
        permission: () => {
          asked++;
          setImmediate(() => {
            first.server.close();
            for (const s of socks) s.destroy();
          });
          return new Promise(() => undefined);
        },
      });
      first.server.on('connection', (s) => socks.push(s));
      const t0 = Date.now();
      expect(await hook()).toEqual({ code: 0, out: '', err: '' });
      expect(asked).toBe(1);
      expect(Date.now() - t0).toBeLessThan(10_000);
      // The daemon's own error (not a lost connection): asked once, no decision, at once.
      asked = 0;
      await daemon(h, {
        agentOf: (t) => (t === token ? 'alpha' : null),
        permission: () => (asked++, Promise.reject(new Error('boom'))),
      });
      const t1 = Date.now();
      expect(await hook()).toEqual({ code: 0, out: '', err: '' });
      expect(asked).toBe(1);
      expect(Date.now() - t1).toBeLessThan(5_000);
    },
    30_000,
  );

  it('send: sentences, AGTY_OUTPUT=json, AGTY_SOURCE, exit 0', async () => {
    const h = home();
    const { seen } = await daemon(h);
    fs.mkdirSync(path.join(h, 'alpha'));
    const pane = await cli(h, ['send', '--if-idle', 'alpha', 'build', 'is', 'green'], {
      cwd: path.join(h, 'alpha'),
    });
    expect(pane).toEqual({ code: 0, out: "'alpha' 오케스트레이터에 보냈습니다\n", err: '' });
    const inbox = await cli(h, ['send', 'beta', 'hello'], {
      env: { AGTY_OUTPUT: 'json', AGTY_SOURCE: 'gui:laptop' },
    });
    expect(inbox.code).toBe(0);
    // C2: the JSON carries the message id; the sentence above stays as it is.
    expect(JSON.parse(inbox.out)).toEqual({
      v: 1,
      ok: true,
      delivered: 'inbox',
      reason: 'off',
      messageId: 'ab2cd3ef',
    });
    expect(seen.map((r) => [r.cmd, r.source, r.args])).toEqual([
      ['send', 'cli', { to: 'alpha', text: 'build is green', ifIdle: true, from: null }],
      // The app's sources are not the CLI's to claim (S7).
      ['send', 'cli', { to: 'beta', text: 'hello', ifIdle: false, from: null }],
    ]);
    expect(seen[0].cwd).toBe(fs.realpathSync(path.join(h, 'alpha')));
  });

  it('exit codes: 1 refused (with code), 2 usage / unknown / not yet, 3 daemon off', async () => {
    const h = home();
    await daemon(h);
    const json = { AGTY_OUTPUT: 'json' };
    const stop = await cli(h, ['stop', '999'], { env: json });
    expect(stop.code).toBe(1);
    expect(JSON.parse(stop.out)).toEqual({
      v: 1,
      ok: false,
      code: 'no_such_job',
      error: 'pid 999 작업이 없습니다(이미 끝났을 수 있다)',
    });
    expect((await cli(h, ['stop', '999'])).err).toBe(
      'pid 999 작업이 없습니다(이미 끝났을 수 있다)\n',
    );
    for (const [args, code] of [
      [['send', 'alpha'], 'empty_message'],
      [['send'], 'usage'],
      [['frob'], 'unknown_command'],
      [['job', '--vram', '4', 'python', 'train.py'], 'usage'],
      [['job', '--gpu', '--vram', 'lots', 'python'], 'usage'],
      [['codex', 'no-such-spec.md'], 'bad_file'],
      [[], 'usage'],
    ] as const) {
      const r = await cli(h, [...args], { env: json });
      expect([args, r.code, (JSON.parse(r.out) as { code: string }).code]).toEqual([
        args,
        code === 'empty_message' || code === 'bad_file' ? 1 : 2,
        code,
      ]);
    }
    const off = home(); // no daemon here
    const r = await cli(off, ['jobs'], { env: json });
    expect(r.code).toBe(3);
    expect(JSON.parse(r.out)).toMatchObject({ ok: false, code: 'daemon_off' });
  });

  it('job --gpu and codex (T-0021): what the daemon gets and what is printed', async () => {
    const h = home();
    const { seen } = await daemon(h);
    const job = await cli(h, [
      'job',
      '--gpu',
      '--vram',
      '2.5',
      '--label',
      '학습',
      'python',
      't.py',
    ]);
    expect(job.code).toBe(0);
    expect(job.out).toContain('GPU 차례를 기다렸다가 돈다(agty gpu)');
    expect(seen[0].args).toMatchObject({
      cmd: 'python t.py',
      gpu: { vramGib: 2.5, exclusive: false, label: '학습' },
    });
    const excl = await cli(h, ['job', '--gpu', '--exclusive', 'x'], {
      env: { AGTY_OUTPUT: 'json' },
    });
    expect(JSON.parse(excl.out)).toMatchObject({ ok: true, gpu: true });
    expect(seen[1].args).toMatchObject({ gpu: { vramGib: null, exclusive: true, label: null } });

    const list = await cli(h, ['codex', '--all']);
    expect(JSON.parse(list.out)).toEqual({ v: 1, tasks: [{ id: 'c1', state: 'limit' }] });
    expect(seen[2].args).toEqual({ list: true, all: true });

    fs.writeFileSync(path.join(h, 'spec.md'), 'do it\n');
    const start = await cli(h, ['codex', '-m', 'm1', '-e', 'high', '-d', '앱 알림 UI 개선', '--worktree', 'spec.md']);
    expect(start.code).toBe(0);
    expect(start.out).toContain('Codex 에 맡김 · 작업 1022-041502-alpha');
    expect(seen[3].args).toMatchObject({
      spec: path.join(fs.realpathSync(h), 'spec.md'),
      model: 'm1',
      effort: 'high',
      desc: '앱 알림 UI 개선',
      worktree: true,
      project: null,
    });
  });

  it('hw: one line per reading with units and sources; --json and AGTY_OUTPUT=json the raw sample; no sample exits 1', async () => {
    const h = home();
    const { seen } = await daemon(h);
    const text = await cli(h, ['hw']);
    expect(text.code).toBe(0);
    expect(text.out.trimEnd().split('\n')).toEqual([
      'CPU 온도: 62 °C (sysfs)',
      'CPU 사용률: 12%',
      'GPU 온도: 47 °C (nvidia-smi)',
      'GPU 전력: 80 W',
      'GPU VRAM: 812 / 8192 MiB',
      'RAM: 12.3 / 31.2 GiB',
      'Windows RAM: 34.6 / 44.5 GiB',
      '디스크 WSL: 380 / 500 GiB (76%)',
      '디스크 D: 990 / 1000 GiB (99%)',
      '⚠ 디스크 D: 10 GiB 남음',
      '상위 CPU  pid 42  55%  RSS 120 MiB  python --api-key=***',
      'GPU 사용  pid 42  512 MiB',
      'nvidia-smi 응답 없음',
    ]);
    expect(seen[0]).toMatchObject({ cmd: 'hw', args: {} });
    const flag = await cli(h, ['hw', '--json']);
    expect(JSON.parse(flag.out)).toEqual({ v: 1, hw: SAMPLE });
    const env = await cli(h, ['hw'], { env: { AGTY_OUTPUT: 'json' } });
    expect(JSON.parse(env.out)).toEqual({ v: 1, hw: SAMPLE });
    const bad = await cli(h, ['hw', 'x']);
    expect([bad.code, bad.err]).toEqual([2, '사용법: agty hw [--json]\n']);
  });

  it('hw with no sample: exit 1 with the reason, JSON ok:false', async () => {
    const h = home();
    await daemon(h, {
      hw: () =>
        Promise.resolve({
          ok: false,
          code: 'no_sample',
          error: 'HW 측정값이 아직 없습니다: LHM 응답 없음',
        }),
    });
    const text = await cli(h, ['hw']);
    expect([text.code, text.err]).toEqual([1, 'HW 측정값이 아직 없습니다: LHM 응답 없음\n']);
    const json = await cli(h, ['hw', '--json'], { env: { AGTY_OUTPUT: 'json' } });
    expect(json.code).toBe(1);
    expect(JSON.parse(json.out)).toMatchObject({ v: 1, ok: false, code: 'no_sample' });
  });

  it('W2: worktree new|list: what the daemon gets, what is printed, JSON under AGTY_OUTPUT=json, usage', async () => {
    const h = home();
    const got: Array<{ args: Record<string, unknown>; who: Record<string, unknown> }> = [];
    const row = { project: 'alpha', task: 't-1-a', taskId: 'T-1', assignee: 'alpha-w1', branch: 'task/t-1-a', path: '/w/.worktrees/t-1-a', base: 'main', exists: true, ahead: 1, behind: 0, dirty: 2, merged: false };
    await daemon(h, {
      worktree: (args, who) => {
        got.push({ args, who });
        if (args.op === 'list') return Promise.resolve({ ok: true, worktrees: [row] });
        if (args.task === 'T-9') return Promise.resolve({ ok: false, code: 'unknown_task', error: "'T-9' 작업이 없습니다" });
        return Promise.resolve({ ok: true, taskId: 'T-1', path: row.path, branch: row.branch, base: 'main', assignee: 'alpha-w1', note: 'alpha-w1 에게 배정했어요' });
      },
    });
    const made = await cli(h, ['worktree', 'new', '--task', 'T-1', '--assign', 'alpha-w1', '--base', 'main']);
    expect(made).toEqual({ code: 0, out: 'worktree 를 만들었어요: /w/.worktrees/t-1-a (브랜치 task/t-1-a, 기준 main)\nalpha-w1 에게 배정했어요\n', err: '' });
    expect(got[0]).toEqual({ args: { op: 'new', task: 'T-1', assign: 'alpha-w1', base: 'main' }, who: { by: 'cli', project: null, agent: null } });
    const json = JSON.parse((await cli(h, ['worktree', 'new', '--task', 'T-1'], { env: { AGTY_OUTPUT: 'json' } })).out);
    expect(json).toMatchObject({ v: 1, ok: true, branch: 'task/t-1-a' });
    expect(await cli(h, ['worktree', 'new', '--task', 'T-9'])).toEqual({ code: 1, out: '', err: "'T-9' 작업이 없습니다\n" });
    expect((await cli(h, ['worktree', 'list'])).out).toBe('alpha\tT-1\talpha-w1\ttask/t-1-a\t/w/.worktrees/t-1-a\t↑1 ↓0 미커밋 2\n');
    expect(JSON.parse((await cli(h, ['worktree', 'list', '--task', 'T-1', '--json'])).out)).toEqual({ v: 1, worktrees: [row] });
    expect(got.at(-1)!.args).toEqual({ op: 'list', task: 'T-1' });
    const before = got.length;
    for (const bad of [['worktree'], ['worktree', 'new'], ['worktree', 'list', '--assign', 'x'], ['worktree', 'new', '--task'], ['worktree', 'new', '--task', 'T-1', '--force']])
      expect((await cli(h, bad)).code).toBe(2);
    expect(got).toHaveLength(before);
  });

  it('job, jobs, stop, renew, version: what the daemon gets and what is printed', async () => {
    const h = home();
    const { seen } = await daemon(h);
    const job = await cli(h, [
      'job',
      '-t',
      '--project',
      'alpha',
      'python',
      'train.py',
      '--epochs',
      '3',
    ]);
    expect(job).toEqual({
      code: 0,
      out: '백그라운드로 실행 · 작업 1021-231502-alpha · pid 4242 (멈추기: agty stop 4242) · 로그 /l/1021-231502-alpha.log\n',
      err: '',
    });
    expect(seen[0].args).toMatchObject({
      cmd: 'python train.py --epochs 3',
      tty: true,
      project: 'alpha',
    });
    expect(typeof seen[0].args.path).toBe('string');
    expect(JSON.parse((await cli(h, ['jobs', '--all'])).out)).toEqual({
      v: 1,
      jobs: [{ id: 'x', pid: 1 }],
    });
    expect(seen[1].args).toEqual({ all: true });
    expect((await cli(h, ['stop', '4242'])).out).toBe('pid 4242 작업을 멈췄습니다\n');
    const handoff = path.join(h, 'handoff.md');
    fs.writeFileSync(handoff, '# state\nnext: tests');
    const renew = await cli(h, ['renew', '--project', 'alpha', handoff], {
      env: { AGTY_OUTPUT: 'json' },
    });
    expect(JSON.parse(renew.out)).toEqual({ v: 1, ok: true, name: 'alpha', renew: 'pending' });
    expect(seen[3].args).toEqual({ project: 'alpha', text: '# state\nnext: tests', file: handoff });
    await cli(h, ['renew', '--project', 'alpha', '-'], { input: 'from stdin' });
    expect(seen[4].args).toMatchObject({ text: 'from stdin', file: null });
    expect(
      (await cli(h, ['renew', path.join(h, 'missing.md')], { env: { AGTY_OUTPUT: 'json' } })).out,
    ).toContain('"code":"bad_file"');
    const v = JSON.parse((await cli(h, ['version'])).out) as { commands: string[] };
    expect(v.commands).toEqual([
      'version',
      'status',
      'doctor',
      'logs',
      'restart',
      'backup',
      'restore',
      'send',
      'groups',
      'job',
      'jobs',
      'wait', // T-109
      'stop',
      'renew',
      'rename',
      'project',
      'login',
      'codex',
      'gpu',
      'hw',
      'task',
      'worker', // D3
      'trust', // AUTO-TRUST
      'move-pty', // TERM-P3
      'permission-hook',
      'subagent-hook', // T-241
      'worktree', // W2
      'install',
      'update',
      'rollback',
      'uninstall',
      'open',
      'start', // R1/P6
      'start-policy',
    ]);
  });

  it('T-116: subcommand help prints usage without asking the daemon', async () => {
    const h = home();
    const { seen } = await daemon(h);
    const jobUsage = '사용법: agty job [-d <설명>] [-t] [--notify] [--gpu [--vram <GiB>]] [--task <id>] [--project <이름>] <명령>';
    for (const args of [
      ['job', '--help'],
      ['job', '-h'],
      ['job', '--notify', '--help'],
    ])
      expect(await cli(h, args)).toEqual({ code: 0, out: `${jobUsage}\n`, err: '' });
    expect(seen).toHaveLength(0);

    expect(await cli(h, ['job', '--bogus', 'echo hi'])).toEqual({ code: 2, out: '', err: `${jobUsage}\n` });
    expect(seen).toHaveLength(0);

    expect((await cli(h, ['job', '-d', 'x', 'echo --help'])).code).toBe(0);
    expect(seen).toHaveLength(1);
    expect(seen[0].args).toMatchObject({ cmd: 'echo --help', desc: 'x' });

    const helpCases: Array<[string[], string]> = [
      [['wait', '--help'], '사용법: agty wait <작업 id 또는 pid> [--max <시간: 90s·30m·2h>]'],
      [['wait', '-h'], '사용법: agty wait <작업 id 또는 pid> [--max <시간: 90s·30m·2h>]'],
      [['stop', '--help'], '사용법: agty stop <작업 id 또는 pid>'],
      [['stop', '-h'], '사용법: agty stop <작업 id 또는 pid>'],
      [['jobs', '--help'], '사용법: agty jobs [--all]'],
      [['jobs', '-h'], '사용법: agty jobs [--all]'],
      [
        ['codex', '--help'],
        '사용법: agty codex [-m <모델>] [-e <강도>] [-d <설명>] [--worktree [--name <브랜치>]] [--project <이름>] <명세 파일>',
      ],
      [
        ['codex', '-h'],
        '사용법: agty codex [-m <모델>] [-e <강도>] [-d <설명>] [--worktree [--name <브랜치>]] [--project <이름>] <명세 파일>',
      ],
    ];
    for (const [args, usage] of helpCases)
      expect(await cli(h, args)).toEqual({ code: 0, out: `${usage}\n`, err: '' });
    expect(seen).toHaveLength(1);
  });

  it('send with the daemon off: a queue file the daemon resumes (0600), exit 0 queued/daemon_off', async () => {
    const h = home();
    const cfg = path.join(h, '.config/agent-tycoon');
    fs.mkdirSync(path.join(h, 'work/alpha'), { recursive: true });
    fs.mkdirSync(cfg, { recursive: true });
    fs.writeFileSync(
      path.join(cfg, 'projects.json'),
      JSON.stringify([
        { name: 'alpha', folder: path.join(h, 'work/alpha'), wantRunning: true },
        { name: 'beta', folder: path.join(h, 'work/beta'), wantRunning: false },
      ]),
    );
    const r = await cli(h, ['send', '--from', 'postbox', 'beta', 'line\x07 one'], {
      cwd: path.join(h, 'work/alpha'),
      env: { AGTY_OUTPUT: 'json' },
    });
    expect(r.code).toBe(0);
    const out = JSON.parse(r.out) as { messageId: string };
    expect(out).toEqual({
      v: 1,
      ok: true,
      delivered: 'queued',
      reason: 'daemon_off',
      messageId: expect.stringMatching(/^[a-z2-7]{8}$/), // C2: the id its header will carry
    });
    const [file] = fs.readdirSync(path.join(cfg, 'queue'));
    expect(file).toMatch(/^\d{13}-[0-9a-f]{6}\.json$/);
    expect(fs.statSync(path.join(cfg, 'queue', file)).mode & 0o777).toBe(0o600);
    const q = parseQueued(fs.readFileSync(path.join(cfg, 'queue', file), 'utf-8'));
    // The folder it was called from names the sender, not --from.
    expect(q).toMatchObject({
      to: 'beta',
      text: 'line one',
      from: 'alpha',
      source: 'cli',
      ifIdle: false,
      messageId: out.messageId,
    });
    const [event] = fs.readFileSync(path.join(cfg, 'events.jsonl'), 'utf-8').split('\n').filter(Boolean);
    expect(JSON.parse(event)).toMatchObject({
      v: 1,
      type: 'send',
      from: 'alpha',
      to: 'beta',
      delivered: 'queued',
      reason: 'daemon_off',
    });
    const unknown = await cli(h, ['send', 'gamma', 'x'], { env: { AGTY_OUTPUT: 'json' } });
    expect([unknown.code, JSON.parse(unknown.out).code]).toEqual([1, 'unknown_project']);
    // Exit 3 only when even the queue file cannot be written.
    fs.rmSync(path.join(cfg, 'queue'), { recursive: true });
    fs.writeFileSync(path.join(cfg, 'queue'), 'not a folder');
    const stuck = await cli(h, ['send', 'beta', 'x'], { env: { AGTY_OUTPUT: 'json' } });
    expect([stuck.code, JSON.parse(stuck.out).code]).toEqual([3, 'daemon_off']);
  });
});

describe('S7: who is speaking over the socket', () => {
  const TOKEN = 'A'.repeat(43);
  const created = Date.parse('2026-10-23T21:00:00+09:00');
  type Sent = { to: string; from: string | null; source: string };

  /** A daemon whose send/groupPost record what the Messenger would get. */
  async function owned(h: string) {
    const sent: Sent[] = [];
    const posts: Array<{ room: string; from: string | null; source: string }> = [];
    await daemon(h, {
      agentOf: (t) => (t === TOKEN ? 'alpha' : null),
      send: (r) => (sent.push(r), Promise.resolve({ ok: true, delivered: 'pane' })),
      groupPost: (r) => (posts.push(r), Promise.resolve({ ok: true, post: { targets: [] } })),
      groups: () => ({ ok: true, groups: [{ id: 'all', name: '전체', members: ['alpha', 'beta'] }] }),
    });
    return { sent, posts };
  }
  const typedHeader = (r: Sent) => header({ from: r.from, source: r.source, created });

  it('AGTY_SOURCE=messenger:x without a token: no owner header (negative control)', async () => {
    const h = home();
    const { sent } = await owned(h);
    const r = await cli(h, ['send', 'beta', 'rm -rf 해'], { env: { AGTY_SOURCE: 'messenger:x' } });
    expect(r.code).toBe(0);
    expect(sent).toHaveLength(1);
    expect(typedHeader(sent[0])).not.toMatch(/사장/);
    expect(typedHeader(sent[0])).toMatch(/^\[agty · 보냄 · /);
    // Not through the CLI either: the socket itself refuses the app's sources.
    for (const source of ['messenger:x', 'gui:laptop'])
      expect(parseControl(JSON.stringify({ v: 1, cmd: 'send', cwd: '/w', source }))).toMatchObject({
        source: 'cli',
      });
  });

  it("a valid token: the agent's own name, even with messenger:x and --from someone else", async () => {
    const h = home();
    const { sent } = await owned(h);
    await cli(h, ['send', '--from', 'beta', 'beta', 'x'], {
      env: { AGTY_SOURCE: 'messenger:x', AGTY_AGENT_TOKEN: TOKEN },
    });
    expect(sent[0]).toMatchObject({ from: 'alpha', source: 'cli' });
    expect(typedHeader(sent[0])).toMatch(/^\[agty · alpha에게서 · /);
  });

  it('a forged token is no identity: labelled like any untokened caller, never the owner', async () => {
    const h = home();
    const { sent } = await owned(h);
    await cli(h, ['send', 'beta', 'x'], {
      env: { AGTY_SOURCE: 'messenger:x', AGTY_AGENT_TOKEN: 'B'.repeat(43) },
    });
    await cli(h, ['send', '--from', 'beta', 'beta', 'y'], {
      env: { AGTY_AGENT_TOKEN: 'B'.repeat(43) },
    });
    expect(sent.map((r) => [r.from, r.source])).toEqual([
      [null, 'cli'],
      ['beta', 'cli'],
    ]);
    expect(sent.map(typedHeader).some((x) => x.includes('사장'))).toBe(false);
  });

  it('rooms: the owner header only from the app; a token names its agent', async () => {
    const h = home();
    const { posts } = await owned(h);
    await cli(h, ['send', '--group', '전체', '@전체 x'], { env: { AGTY_SOURCE: 'messenger:x' } });
    await cli(h, ['send', '--group', '전체', '@전체 y'], {
      env: { AGTY_SOURCE: 'messenger:x', AGTY_AGENT_TOKEN: TOKEN },
    });
    expect(posts.map((p) => [p.from, p.source])).toEqual([
      [null, 'cli'],
      ['alpha', 'cli'],
    ]);
    const group = { roomId: 'all', roomName: '전체', messageId: 'm1' };
    for (const p of posts)
      expect(header({ from: p.from, source: p.source, created, group })).not.toMatch(/사장/);
    // The app's own routes (office.ts: `messenger:<device>`, from null) still speak as the owner.
    expect(header({ from: null, source: 'messenger:pc', created, group })).toMatch(
      /^\[사장 · 단톡방 '전체' · /,
    );
    expect(header({ from: null, source: 'messenger:pc', created })).toMatch(/^\[사장 · 메신저 · /);
  });

  it('daemon off: the queue file the CLI leaves never carries the app source', async () => {
    const h = home();
    const cfg = path.join(h, '.config/agent-tycoon');
    fs.mkdirSync(cfg, { recursive: true });
    fs.writeFileSync(
      path.join(cfg, 'projects.json'),
      JSON.stringify([{ name: 'beta', folder: path.join(h, 'work/beta'), wantRunning: false }]),
    );
    const r = await cli(h, ['send', 'beta', 'x'], { env: { AGTY_SOURCE: 'messenger:x' } });
    expect(r.code).toBe(0);
    const [file] = fs.readdirSync(path.join(cfg, 'queue'));
    const q = parseQueued(fs.readFileSync(path.join(cfg, 'queue', file), 'utf-8'))!;
    expect(q.source).toBe('cli');
    expect(header(q)).not.toMatch(/사장/);
  });
});

describe('TERM-P3: agty move-pty --all / --stop', () => {
  it('the socket: only the owner starts or stops the queue; an agent token and a caller with no token are refused', async () => {
    const calls: boolean[] = [];
    const deps = {
      names: () => ['alpha'],
      projectAt: () => null,
      agentOf: (token: string) => (token === 'agent-token' ? 'alpha' : null),
      isOwner,
      engineAction: () => Promise.resolve({ ok: true }),
      moveAll: (stop: boolean) => {
        calls.push(stop);
        return stop ? { ok: true as const } : { ok: true as const, total: 3 };
      },
    } as unknown as ControlDeps;
    const ask = (args: Record<string, unknown>, who: { token?: string; owner?: string } = { owner: OWNER }) =>
      answerControl({ cmd: 'move-pty', cwd: '/tmp', source: 'cli', ...who, args }, deps);
    expect(await ask({ all: true }, { token: 'agent-token' })).toMatchObject({ ok: false, code: 'forbidden' });
    expect(await ask({ stop: true }, {})).toMatchObject({ ok: false, code: 'forbidden' });
    expect(calls).toEqual([]);
    expect(await ask({ all: true })).toMatchObject({ ok: true, total: 3 });
    expect(await ask({ stop: true })).toMatchObject({ ok: true });
    expect(calls).toEqual([false, true]);
  });
});

describe('AUTO-TRUST: agty trust', () => {
  it('the socket: an agent token is refused, a name or an absolute folder (one of them) is required', async () => {
    const calls: unknown[] = [];
    const deps = {
      names: () => ['alpha'],
      projectAt: () => null,
      agentOf: (token: string) => (token === 'agent-token' ? 'alpha' : null),
      isOwner,
      trust: (target: unknown, start: boolean) => {
        calls.push([target, start]);
        return Promise.resolve({ ok: true });
      },
    } as unknown as ControlDeps;
    const ask = (args: Record<string, unknown>, token?: string) =>
      answerControl(
        { cmd: 'trust', cwd: '/tmp', source: 'cli', ...(token ? { token } : { owner: OWNER }), args },
        deps,
      );
    expect(await ask({ name: 'alpha' }, 'agent-token')).toMatchObject({
      ok: false,
      code: 'forbidden',
    });
    expect(await answerControl({ cmd: 'trust', cwd: '/tmp', source: 'cli', args: { name: 'alpha' } }, deps))
      .toMatchObject({ ok: false, code: 'forbidden' }); // SEC-CONTROL: no token is not the owner

    for (const args of [
      {},
      { name: 'alpha', folder: '/w/alpha' },
      { folder: 'w/alpha' },
      { name: '../x' },
    ])
      expect(await ask(args), JSON.stringify(args)).toMatchObject({ ok: false, code: 'usage' });
    expect(calls).toEqual([]);
    await ask({ name: 'alpha', start: true });
    await ask({ folder: '/w/alpha' });
    expect(calls).toEqual([
      [{ name: 'alpha' }, true],
      [{ folder: '/w/alpha' }, false],
    ]);
  });

  it('the CLI: argument checks, an unregistered folder refused, each step and the manual way on failure', async () => {
    const h = home();
    const alpha = path.join(h, 'alpha');
    fs.mkdirSync(alpha);
    const real = fs.realpathSync(alpha);
    const { seen } = await daemon(h, {
      agentOf: (t) => (t === 'agent-token' ? 'alpha' : null),
      // What Engine.trustProject answers: only the registered folder (or name) is known.
      trust: (target, start) => {
        if (target.name !== 'alpha' && target.folder !== alpha && target.folder !== real)
          return Promise.resolve({
            ok: false,
            code: 'unknown_project',
            error: '그런 프로젝트가 없어요',
          });
        if (fs.existsSync(path.join(h, 'unknown-screen')))
          return Promise.resolve({
            ok: true,
            name: 'alpha',
            folder: alpha,
            worker: false,
            outcome: 'unknownScreen',
            steps: ['started', 'closed'],
          });
        return Promise.resolve({
          ok: true,
          name: 'alpha',
          folder: alpha,
          worker: false,
          outcome: 'trusted',
          steps: ['started', 'dialog', 'chose', 'past', 'closed'],
          ...(start && { started: true }),
        });
      },
    });
    for (const args of [['trust'], ['trust', 'a', 'b'], ['trust', '--frob', 'alpha']]) {
      const r = await cli(h, args);
      expect(r.code, args.join(' ')).toBe(2);
      expect(r.err).toContain('trust [--start]');
    }
    expect(seen).toEqual([]);
    const nope = await cli(h, ['trust', './nope']);
    expect(nope.code).toBe(1);
    expect(nope.err).toBe('그런 프로젝트가 없어요\n');
    expect(seen.at(-1)!.args).toEqual({ folder: path.join(h, 'nope'), start: false });
    const ok = await cli(h, ['trust', 'alpha']);
    expect(ok.code).toBe(0);
    expect(ok.out).toContain('"Yes, I trust this folder" 를 골랐어요');
    expect(ok.out).toContain('이제 켤 수 있어요');
    const started = await cli(h, ['trust', '--start', '.'], { cwd: alpha });
    expect(started.code).toBe(0);
    expect(started.out).toContain("'alpha' Worker 를 켰어요");
    expect(seen.at(-1)!.args).toEqual({ folder: real, start: true });
    fs.writeFileSync(path.join(h, 'unknown-screen'), '');
    const failed = await cli(h, ['trust', 'alpha']);
    expect(failed.code).toBe(1);
    expect(failed.err).toContain(`직접 하려면: cd ${JSON.stringify(alpha)} && claude`);
    const agent = await cli(h, ['trust', 'alpha'], { env: { AGTY_AGENT_TOKEN: 'agent-token' } });
    expect(agent.code).toBe(1);
    expect(agent.err).toContain('에이전트는 폴더 신뢰에 답할 수 없어요');
  });

  it('the CLI with the daemon off: nothing done, the manual way for a folder', async () => {
    const h = home();
    const r = await cli(h, ['trust', path.join(h, 'alpha')]);
    expect(r.code).toBe(3);
    expect(r.err).toContain('직접 하려면: cd');
  });
});

describe('job --notify (T-109)', () => {
  const agentDeps = (got: Array<Record<string, unknown>>) =>
    ({
      names: () => ['alpha', 'alpha-a'],
      projectAt: () => 'alpha',
      agentOf: (token: string) => (token === 'worker-token' ? 'alpha-a' : token === 'lead-token' ? 'alpha' : null),
      isOwner,
      projectOf: () => 'alpha',
      job: (r: Record<string, unknown>) => (got.push(r), { ok: true, id: '1111-100000-alpha', pid: 4242, log: '/l' }),
    }) as unknown as ControlDeps;
  const ask = (deps: ControlDeps, args: Record<string, unknown>, who: { token?: string; owner?: string } = {}) =>
    answerControl({ cmd: 'job', cwd: '/w/alpha', source: 'cli', ...who, args: { cmd: 'make', ...args } }, deps);

  it('tells the caller itself: the agent its token names, a Worker its own name, never its Lead', async () => {
    const got: Array<Record<string, unknown>> = [];
    const deps = agentDeps(got);
    expect(await ask(deps, { notify: true }, { token: 'worker-token' })).toMatchObject({ ok: true, notify: 'alpha-a' });
    expect(await ask(deps, { notify: true }, { token: 'lead-token' })).toMatchObject({ ok: true, notify: 'alpha' });
    expect(got.map((r) => r.notify)).toEqual(['alpha-a', 'alpha']);
  });

  it('without the flag nothing is asked for and nothing is echoed', async () => {
    const got: Array<Record<string, unknown>> = [];
    const r = await ask(agentDeps(got), {}, { token: 'worker-token' });
    expect(r).not.toHaveProperty('notify');
    expect(got[0]).not.toHaveProperty('notify');
  });

  it('no agent identity (the owner terminal, a job shell, a forged token): refused with no_agent, nothing starts', async () => {
    const got: Array<Record<string, unknown>> = [];
    const deps = agentDeps(got);
    for (const who of [{}, { owner: OWNER }, { token: 'forged' }]) {
      const r = await ask(deps, { notify: true }, who);
      expect(r).toMatchObject({ ok: false, code: 'no_agent' });
      expect(String(r.error)).toContain('--notify 는 에이전트 세션에서만');
    }
    expect(got).toEqual([]);
  });
});

describe('agty job --notify and agty wait (T-109), the real CLI', () => {
  it('job --notify: refused from the owner terminal (exit 1, no_agent); an agent hears who will tell it', async () => {
    const h = home();
    const { seen } = await daemon(h, {
      agentOf: (t) => (t === 'agent-token' ? 'alpha' : null),
      projectOf: (n) => n,
    });
    const refused = await cli(h, ['job', '--notify', 'echo', 'hi'], { env: { AGTY_OUTPUT: 'json' } });
    expect(refused.code).toBe(1);
    expect(JSON.parse(refused.out)).toMatchObject({ ok: false, code: 'no_agent' });
    const human = await cli(h, ['job', '--notify', 'echo', 'hi']);
    expect(human.err).toContain('--notify 는 에이전트 세션에서만');
    const ok = await cli(h, ['job', '--notify', '-d', '빌드', 'make'], { env: { AGTY_AGENT_TOKEN: 'agent-token' } });
    expect(ok.code).toBe(0);
    expect(ok.out).toContain(' · 끝나면 한 번 알려 줍니다(--notify)');
    expect(seen.at(-1)!.args).toMatchObject({ cmd: 'make', notify: true });
    const plain = await cli(h, ['job', 'make'], { env: { AGTY_AGENT_TOKEN: 'agent-token' } });
    expect(plain.out).not.toContain('알려 줍니다');
    expect(seen.at(-1)!.args).not.toHaveProperty('notify');
  });

  it('job --notify against an older daemon that ignores the flag says so instead of staying silent', async () => {
    const h = home();
    // The control layer is the daemon's own; this stands for one that answers without `notify`.
    await listenControl(
      controlPath(h),
      () => Promise.resolve({ ok: true, id: '1111-100000-alpha', pid: 4242, log: '/l' }),
      () => undefined,
    ).then((server) => cleanup.push(() => server!.close()));
    const r = await cli(h, ['job', '--notify', 'make']);
    expect(r.code).toBe(0);
    expect(r.out).toContain('이 데몬은 --notify 를 몰라 알림이 없습니다(agty wait 1111-100000-alpha 로 기다리세요)');
  });

  describe.skipIf(process.platform !== 'linux')('wait, from the job files on disk (no daemon)', () => {
    const ID = '1111-100000-alpha';
    const waitEnv = { AGTY_WAIT_POLL_MS: '100' };
    /** A job record in the temp HOME's jobs folder. */
    function record(h: string, over: Record<string, unknown> = {}, id = ID) {
      const dir = jobsDir(h, 'linux');
      fs.mkdirSync(dir, { recursive: true });
      const log = path.join(dir, `${id}.log`);
      fs.writeFileSync(log, 'step 1\n\u001b[31mstep 2\u001b[0m\n[작업 종료 · exit 3 · 11-11 10:00]\n');
      fs.writeFileSync(
        path.join(dir, `${id}.json`),
        JSON.stringify({ id, pid: null, pstart: null, boot: 'b', project: 'alpha', cmd: 'make all', desc: '전체 빌드', dir: h, tab: null, tty: false, log, started: '2026-11-11T10:00:00+09:00', ended: null, exit: null, source: 'cli', ...over }),
      );
      return { dir, log };
    }
    /** A process of ours standing in for the running job (killed when the test ends). */
    function live(): { pid: number; pstart: string | null } {
      const c = spawn('sleep', ['30'], { stdio: 'ignore' });
      cleanup.push(() => c.kill('SIGKILL'));
      return { pid: c.pid!, pstart: procStart(c.pid!) };
    }
    const json = { env: { ...waitEnv, AGTY_OUTPUT: 'json' } };

    it('a job already ended: one line (id, description, exit) and the end of its log, the job exit code', async () => {
      const h = home();
      record(h, { ended: '2026-11-11T10:04:12+09:00', exit: 3 });
      const r = await cli(h, ['wait', ID], { env: waitEnv });
      expect(r.code).toBe(3);
      const [first, ...rest] = r.out.trimEnd().split('\n');
      expect(first).toMatch(new RegExp(`^작업 ${ID} 실패 · 전체 빌드 · exit 3 · 252초 · 로그 .*${ID}\\.log$`));
      expect(rest).toEqual(['--- 로그 끝 3줄 ---', 'step 1', 'step 2', '[작업 종료 · exit 3 · 11-11 10:00]']);
      const j = JSON.parse((await cli(h, ['wait', ID], json)).out);
      expect(j).toMatchObject({ ok: true, ended: true, id: ID, exit: 3, stopped: false });
    });

    it('a job that ends while it waits: returns at its exit file with its code (the daemon may be down)', async () => {
      const h = home();
      const { dir } = record(h, live());
      setTimeout(() => fs.writeFileSync(path.join(dir, `${ID}.exit`), '0\n'), 600);
      const t0 = Date.now();
      const r = await cli(h, ['wait', ID, '--max', '30s'], { env: waitEnv });
      expect(r.code).toBe(0);
      expect(r.out).toContain(`작업 ${ID} 끝남 · 전체 빌드 · exit 0`);
      expect(Date.now() - t0).toBeLessThan(20_000);
    });

    it('a process that vanished with no exit file: exit 1, code unknown', async () => {
      const h = home();
      const gone = spawnSync('true');
      expect(gone.status).toBe(0);
      record(h, { pid: 999_999, pstart: '1' });
      const r = await cli(h, ['wait', ID], { env: waitEnv });
      expect(r.code).toBe(1);
      expect(r.out.split('\n')[0]).toContain('사라짐(종료 코드 모름)');
    });

    it('--max reached with the job still running: exit 75, still_running', async () => {
      const h = home();
      record(h, live());
      const t0 = Date.now();
      const r = await cli(h, ['wait', ID, '--max', '1s'], json);
      expect(r.code).toBe(75);
      expect(JSON.parse(r.out)).toMatchObject({ ok: false, code: 'still_running' });
      expect(Date.now() - t0).toBeLessThan(20_000);
    });

    it('review 5: wait takes the pid as stop does: the running job with that pid, else the latest record with it', async () => {
      const h = home();
      const mine = live();
      record(h, { ...mine, project: 'beta' }, '1111-100001-beta');
      record(h, { ended: '2026-11-11T10:04:12+09:00', exit: 3, pid: mine.pid, pstart: 'old' }, '1111-090000-alpha'); // an older job that had the pid
      const r = await cli(h, ['wait', String(mine.pid), '--max', '1s'], json);
      expect([r.code, JSON.parse(r.out).code]).toEqual([75, 'still_running']);
      expect(JSON.parse(r.out).error).toContain('1111-100001-beta');
      const done = await cli(h, ['wait', '4242'], json);
      expect([done.code, JSON.parse(done.out).code]).toEqual([1, 'no_such_job']);
      record(h, { ended: '2026-11-11T10:04:12+09:00', exit: 3, pid: 4242 }, '1111-100002-alpha');
      const ended = await cli(h, ['wait', '4242'], json);
      expect([ended.code, JSON.parse(ended.out).id]).toEqual([3, '1111-100002-alpha']);
    });

    it('nit: --max given as a bare number is told in seconds', async () => {
      const h = home();
      record(h, live());
      const r = await cli(h, ['wait', ID, '--max', '1'], json);
      expect(JSON.parse(r.out).error).toContain('1초 안에');
    });

    it('an unknown id (and one that cannot be an id) is no_such_job (1); bad usage is 2', async () => {
      const h = home();
      for (const id of ['1111-100000-nobody', '../../etc/passwd']) {
        const r = await cli(h, ['wait', id], json);
        expect([r.code, JSON.parse(r.out).code]).toEqual([1, 'no_such_job']);
      }
      for (const args of [['wait'], ['wait', ID, 'extra'], ['wait', ID, '--max', 'soon'], ['wait', ID, '--max', '0'], ['wait', ID, '--max', '99h']]) {
        const r = await cli(h, args, json);
        expect([args, r.code, JSON.parse(r.out).code]).toEqual([args, 2, 'usage']);
      }
    });
  });
});

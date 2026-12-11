// T-283 (engine audit 12-10): removing, renaming and reviving agents while something else saves
// the registry or holds the action queue. The engine runs with an in-memory provider (no process).
import { randomUUID } from 'node:crypto';

import * as fs from 'fs';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';

import { koText } from '../../../../core/src/agent-tycoon/serverText.js';
import { PROJECT_IMPORT_UNDO_LIVE } from '../../../../core/src/constants.js';
import type { EngineAction } from '../../../../core/src/messages.js';
import { makeEngineHome, removeTestHome } from '../testHome.js';
import { CLAUDE_CAPABILITIES } from './agents/claude/claude.js';
import type { AgentProvider, LiveSession, StartResult } from './agents/types.js';
import type { EngineOptions } from './engine.js';
import { Engine } from './engine.js';
import { EngineEvents, eventsPath } from './events.js';
import { Messenger } from './messenger.js';
import type { ProjectRecord } from './registry.js';
import { CLAUDE_PTY_PROVIDER, loadRegistry, registryPath, saveRegistry, sessionName } from './registry.js';

/** Claude as an in-memory provider; `onStop` replaces the stop (a stop that takes a while). */
class Agent implements AgentProvider {
  constructor(readonly id = 'claude') {}
  readonly protocol = 'claude' as const;
  readonly capabilities = { ...CLAUDE_CAPABILITIES, usage: null };
  sessions: LiveSession[] = [];
  tokens = new Map<string, string>();
  onStop: ((s: LiveSession) => void) | null = null;
  /** Agents whose live session cannot be read (S3-5: per agent when asked about one). */
  unsure = new Set<string>();
  /** S3-1: its start finds a terminal it cannot read (ClaudePtyAgent's refusal). */
  refuseUnsure = false;
  /** What its start would refuse as unsure (AgentProvider.startUnsure). */
  startUnsure = () => this.refuseUnsure;
  starts = 0;
  /** TERM-P1: set, its sessions may be stopped for idleness (as our PTY host's are). */
  viewed?: (s: LiveSession) => boolean;
  private n = 0;
  live = () => this.sessions.map((s) => ({ ...s }));
  liveUnsure = (p?: ProjectRecord) => (p ? this.unsure.has(p.name) : this.unsure.size > 0);
  onChange = () => () => undefined;
  nameMatches = (name: string | null | undefined, base: string) => name === base;
  /** T-303: set, each held() look takes 20 ms and runs this meanwhile (`n`: the look's number). */
  onHeld: ((s: LiveSession, n: number) => void) | null = null;
  private looks = 0;
  held = async (s: LiveSession) => {
    const n = ++this.looks;
    if (this.onHeld) {
      await sleep(20);
      this.onHeld(s, n);
    }
    return false;
  };
  transcript = (s: Pick<LiveSession, 'cwd' | 'sessionId'>) => path.join(s.cwd, `${s.sessionId}.fake`);
  start(p: ProjectRecord, o?: { resume?: string; token?: () => string | null }): Promise<StartResult> {
    if (this.refuseUnsure) return Promise.resolve({ ok: false as const, error: 'unsure', liveUnsure: true as const });
    this.starts++;
    const sessionId = o?.resume ?? randomUUID();
    const token = o?.token?.();
    if (token) this.tokens.set(p.name, token);
    fs.writeFileSync(this.transcript({ cwd: p.folder, sessionId }), '');
    const id = `bg${++this.n}`;
    this.sessions.push({ id, pid: 4_300_000 + this.n, cwd: p.folder, kind: 'background', sessionId, name: sessionName(p), status: 'idle', startedAt: Date.now() });
    return Promise.resolve({ ok: true as const, id });
  }
  stop(s: LiveSession) {
    if (this.onStop) this.onStop(s);
    else this.gone(s);
    return Promise.resolve({ ok: true as const });
  }
  gone(s: LiveSession) {
    this.sessions = this.sessions.filter((x) => x.id !== s.id);
  }
  names() {
    return this.sessions.map((s) => s.name);
  }
}

let cleanup: Array<() => void> = [];
afterEach(() => {
  for (const c of cleanup.reverse()) c();
  cleanup = [];
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Project `alpha` (its Lead) with Worker `alpha-a`, and project `beta`. */
function rig(over: Partial<EngineOptions> = {}) {
  const { home, claudePath } = makeEngineHome();
  const dir = (n: string) => {
    const d = path.join(home, 'work', n);
    fs.mkdirSync(d, { recursive: true });
    return d;
  };
  const alpha = dir('alpha');
  saveRegistry(registryPath(home), [
    { projectId: 'p_aaaaaaaaaa', name: 'alpha', folder: alpha, wantRunning: false },
    { projectId: 'p_bbbbbbbbbb', name: 'beta', folder: dir('beta'), wantRunning: false },
    { projectId: 'p_aaaaaaaaaa', role: 'worker', name: 'alpha-a', folder: alpha, wantRunning: false },
  ]);
  const agent = new Agent();
  const pty = new Agent(CLAUDE_PTY_PROVIDER);
  const logs: string[] = [];
  const inbox: string[] = [];
  const events: string[] = [];
  const e = new Engine({
    claudePath,
    home,
    readOnly: false,
    systemdRun: null,
    log: (l) => logs.push(l),
    env: process.env,
    binDir: null,
    timing: { pollMs: 20, appearMs: 2_000, goneMs: 2_000, reviveGapMs: 10, safetyMs: 60_000, debounceMs: 50, watchMs: 0, adoptMs: 100, moveAllPollMs: 20 },
    writeInbox: (name, text) => (inbox.push(`${name}: ${text}`), true),
    event: (type) => events.push(type),
    agents: [agent, pty],
    ...over,
  });
  e.start();
  cleanup.push(() => {
    e.dispose();
    removeTestHome(home);
  });
  let n = 0;
  const act = (action: EngineAction['action'], name: string, fields: Partial<EngineAction> = {}) =>
    e.run({ type: 'engineAction', requestId: `r${++n}`, action, name, ...fields }, true, 'linux');
  const onDisk = () => loadRegistry(registryPath(home)).projects.map((p) => p.name);
  /** The engine's private watch pass. */
  const watch = () => (e as unknown as { watch(): Promise<void> }).watch();
  /** While a stop waits for its session to leave, beta's conversation changes (a /clear) and the
   *  ordinary refresh follows it: one registry save, which rebuilds every Worker record. */
  const saveDuringStop = () => {
    agent.onStop = (s) => {
      setTimeout(() => {
        agent.sessions.find((x) => x.name === 'beta')!.sessionId = randomUUID();
        e.refresh();
        agent.gone(s);
      }, 50);
    };
  };
  /** Another action holds the action queue until `release()`. */
  const holdQueue = () => {
    let release!: () => void;
    const gate = new Promise<{ ok: true }>((res) => (release = () => res({ ok: true })));
    void (e as unknown as { enqueue(fn: () => unknown): Promise<unknown> }).enqueue(() => gate);
    return release;
  };
  const priv = e as unknown as {
    running: Set<string>;
    patch(name: string, fields: Partial<ProjectRecord>): void;
    reviveOne(p: ProjectRecord, cause: 'died'): Promise<{ ok: boolean; error?: string }>;
    restartIfIdle(p: ProjectRecord, source: string): Promise<{ ok: boolean; code?: string }>;
    whenFree(name: string, run: { stop: boolean }, act: (p: ProjectRecord) => { ok: boolean }): Promise<{ ok: boolean } | null>;
  };
  /** `name`'s session ends by itself; the adoption wait passes. */
  const dies = async (name: string) => {
    r0.agent.sessions = r0.agent.sessions.filter((s) => s.name !== name);
    e.refresh();
    await sleep(250);
  };
  const r0 = { agent };
  const stored = (name: string) => loadRegistry(registryPath(home)).projects.find((p) => p.name === name);
  return { home, e, agent, pty, logs, inbox, events, act, onDisk, watch, saveDuringStop, holdQueue, priv, dies, stored };
}

describe('S1a-1: remove() takes what it removes from the registry as it is when it commits', () => {
  it('a Lead: a registry save during its Workers’ stop leaves no Worker behind', async () => {
    const r = rig();
    for (const n of ['alpha', 'alpha-a', 'beta']) expect((await r.act('start', n)).ok).toBe(true);
    const token = r.agent.tokens.get('alpha-a')!;
    r.saveDuringStop();
    expect(await r.act('remove', 'alpha')).toMatchObject({ ok: true });
    expect(r.e.names()).toEqual(['beta']);
    expect(r.onDisk()).toEqual(['beta']);
    expect(r.e.tokens.agentOf(token)).toBeNull();
    r.agent.onStop = null;
    await sleep(150);
    await r.watch();
    expect(r.agent.names()).toEqual(['beta']);
  });

  it('a single Worker: the same', async () => {
    const r = rig();
    for (const n of ['alpha', 'alpha-a', 'beta']) expect((await r.act('start', n)).ok).toBe(true);
    r.saveDuringStop();
    expect(await r.act('remove', 'alpha-a')).toMatchObject({ ok: true });
    expect(r.e.names()).toEqual(['alpha', 'beta']);
    expect(r.onDisk()).toEqual(['alpha', 'beta']);
    r.agent.onStop = null;
    await sleep(150);
    await r.watch();
    expect(r.agent.names().sort()).toEqual(['alpha', 'beta']);
  });
});

describe('S1a-2, S1b-5: a revive queued behind another action starts nothing removed or turned off', () => {
  it('a Worker that died is not revived while its project is being removed', async () => {
    const r = rig();
    for (const n of ['alpha', 'alpha-a']) expect((await r.act('start', n)).ok).toBe(true);
    await r.dies('alpha-a');
    r.agent.onStop = (s) => void setTimeout(() => r.agent.gone(s), 200);
    const removing = r.act('remove', 'alpha');
    await sleep(30);
    const watching = r.watch();
    expect(await removing).toMatchObject({ ok: true });
    await watching;
    expect(r.e.names()).toEqual(['beta']);
    expect(r.agent.names()).toEqual([]);
    // The removal holds the Worker's name: the watch queues no revive for it at all.
    expect(r.logs.filter((l) => l.includes('revive "alpha-a"'))).toEqual([]);
  });

  it('a revive whose record was removed while it waited in the queue does not start', async () => {
    const r = rig();
    r.priv.patch('alpha-a', { wantRunning: true }); // it died; refused only for its removal
    const stale = r.stored('alpha-a')!;
    const release = r.holdQueue();
    const removing = r.act('remove', 'alpha-a');
    const reviving = r.priv.reviveOne(stale, 'died');
    release();
    expect(await removing).toMatchObject({ ok: true });
    expect(await reviving).toMatchObject({ ok: false });
    expect(r.agent.names()).toEqual([]);
  });

  it('a move-all wait whose agent was removed while it waited acts on nothing', async () => {
    const r = rig();
    const release = r.holdQueue();
    const removing = r.act('remove', 'alpha');
    const acted: string[] = [];
    const waiting = r.priv.whenFree('alpha-a', { stop: false }, (p) => (acted.push(p.name), { ok: true }));
    release();
    expect(await removing).toMatchObject({ ok: true });
    expect(await waiting).toMatchObject({ ok: false });
    expect(acted).toEqual([]);
  });

  it('a move-all wait that queued itself during a Lead’s removal (its Worker was held then) acts on nothing', async () => {
    const r = rig();
    for (const n of ['alpha', 'alpha-a']) expect((await r.act('start', n)).ok).toBe(true);
    r.priv.running.add('alpha-a'); // another action holds the Worker as the removal begins
    r.agent.onStop = (s) => void setTimeout(() => r.agent.gone(s), 200);
    const removing = r.act('remove', 'alpha');
    const acted: string[] = [];
    const waiting = r.priv.whenFree('alpha-a', { stop: false }, (p) => (acted.push(p.name), { ok: true }));
    await sleep(50);
    r.priv.running.delete('alpha-a'); // that action ends during the removal's stop
    expect(await removing).toMatchObject({ ok: true });
    expect(await waiting).toMatchObject({ ok: false });
    expect(acted).toEqual([]);
  });

  it('a revive whose agent a person turned off while it waited in the queue does not start', async () => {
    const r = rig();
    expect((await r.act('start', 'alpha')).ok).toBe(true);
    const release = r.holdQueue();
    const stopping = r.act('stop', 'alpha'); // holds alpha; turns it off in the queue
    const reviving = r.priv.reviveOne(r.stored('alpha')!, 'died');
    release();
    expect(await stopping).toMatchObject({ ok: true });
    expect(await reviving).toMatchObject({ ok: false });
    expect(r.agent.names()).toEqual([]);
    expect(r.stored('alpha')?.wantRunning).toBe(false);
  });

  it('the owner’s stop of a resting always-on agent, queued while a watch pass runs, stays', async () => {
    const r = rig();
    expect((await r.act('start', 'alpha')).ok).toBe(true);
    r.priv.patch('alpha', { alwaysOn: true });
    await r.dies('alpha');
    r.priv.patch('alpha', { idleRetired: true });
    const release = r.holdQueue();
    const stopping = r.act('stop', 'alpha');
    const watching = r.watch();
    await sleep(30);
    release();
    expect(await stopping).toMatchObject({ ok: true });
    await watching;
    await sleep(50);
    expect(r.stored('alpha')?.wantRunning).toBe(false);
    expect(r.agent.names()).toEqual([]);
    expect(r.logs.filter((l) => l.includes(`revive "alpha"`))).toEqual([]); // none was even queued
  });

  it('a revive releases only a hold it took itself', async () => {
    const r = rig();
    r.priv.patch('alpha', { wantRunning: true });
    r.priv.running.add('alpha'); // another action's hold
    await r.priv.reviveOne(r.stored('alpha')!, 'died');
    expect(r.priv.running.has('alpha')).toBe(true);
    r.priv.running.delete('alpha');
  });
});

describe('S3-1: a start refused because the live session may be up', () => {
  it('is no revive: never counted toward giving up, no second session, no revive log line each time', async () => {
    const r = rig({ timing: { pollMs: 20, appearMs: 2_000, goneMs: 2_000, reviveGapMs: 0, safetyMs: 60_000, debounceMs: 50, watchMs: 0, reviveLimit: 3 } });
    r.priv.patch('alpha', { wantRunning: true });
    r.agent.refuseUnsure = true;
    const guard = (r.e as unknown as { guard: { count(n: string): number; gaveUp(n: string): string | undefined } }).guard;
    for (let i = 0; i < 4; i++) await r.e.revive();
    expect(guard.count('alpha')).toBe(0);
    expect(guard.gaveUp('alpha')).toBeUndefined();
    expect(r.agent.starts).toBe(0);
    expect(r.logs.filter((l) => l.includes('revive "alpha"'))).toEqual([]);
    r.agent.refuseUnsure = false;
    await r.e.revive();
    expect(r.agent.names()).toEqual(['alpha']);
    expect(guard.count('alpha')).toBe(1);
  });
});

describe('S3-5: the watch asks about the agent it looks at', () => {
  it('one agent whose session cannot be read holds back only its own revive', async () => {
    const r = rig();
    for (const n of ['alpha', 'beta']) expect((await r.act('start', n)).ok).toBe(true);
    r.agent.unsure.add('beta');
    r.agent.sessions = [];
    r.e.refresh();
    await sleep(250); // the adoption waits pass
    await r.watch();
    expect(r.agent.names()).toEqual(['alpha']);
  });
});

describe('S1a-4: a rename commits the registry as it is after its stop', () => {
  it('a setting changed during the stop stays', async () => {
    const r = rig();
    for (const n of ['alpha', 'alpha-a', 'beta']) expect((await r.act('start', n)).ok).toBe(true);
    r.agent.onStop = (s) => {
      setTimeout(() => {
        expect(r.e.setSpecWorkflow('beta', true)).toBe(true);
        r.agent.gone(s);
      }, 50);
    };
    expect(r.e.rename('alpha-a', 'alpha-z', 'cli')).toMatchObject({ ok: true });
    await r.e.renameRun;
    expect(r.e.names()).toEqual(['alpha', 'beta', 'alpha-z']);
    expect(r.e.specWorkflow('beta')?.on).toBe(true);
    expect(r.stored('beta')?.specWorkflow).toBe('speckit');
    expect(r.agent.names().sort()).toEqual(['alpha', 'alpha-z', 'beta']);
  });
});

describe('S1a-7: undoing an import refuses while an agent of it is on or held', () => {
  it('a started import is not undone (nothing changes) until its agents are off', async () => {
    const r = rig();
    const root = path.join(r.home, 'projects');
    const gamma = path.join(root, 'gamma');
    fs.mkdirSync(path.join(gamma, '.git'), { recursive: true });
    fs.writeFileSync(path.join(gamma, '.git', 'HEAD'), 'ref: refs/heads/main\n');
    const imported = await r.e.importProjects('imp', root, [{ folder: gamma, name: 'gamma', room: 'projects', resume: false, start: true }], true);
    expect(imported.rows).toMatchObject([{ name: 'gamma', status: 'added' }]);
    const token = r.agent.tokens.get('gamma')!;
    const refused = r.e.undoImport('undo1', imported.batchId!, true);
    expect(refused).toMatchObject({ rows: [], error: PROJECT_IMPORT_UNDO_LIVE });
    expect(r.e.names()).toContain('gamma');
    expect(r.e.tokens.agentOf(token)).toBe('gamma');
    // Held by an action (its start, say): refused too.
    expect((await r.act('stop', 'gamma')).ok).toBe(true);
    r.priv.running.add('gamma');
    expect(r.e.undoImport('undo2', imported.batchId!, true)).toMatchObject({ error: PROJECT_IMPORT_UNDO_LIVE });
    r.priv.running.delete('gamma');
    expect(r.e.undoImport('undo3', imported.batchId!, true).rows).toMatchObject([{ name: 'gamma', status: 'removed' }]);
    expect(r.e.names()).not.toContain('gamma');
    expect(r.e.tokens.agentOf(token)).toBeNull(); // F5: its token ends with it, as remove's does
  });
});

describe('S1b-4: an idle stop looks again when its turn in the queue comes', () => {
  it('a message typed while the stop waited: the session is neither stopped nor marked resting', async () => {
    const r = rig({ timing: { pollMs: 20, appearMs: 2_000, goneMs: 2_000, reviveGapMs: 10, safetyMs: 60_000, debounceMs: 50, watchMs: 0, idleStopMs: 0 } });
    expect((await r.act('start', 'alpha')).ok).toBe(true);
    r.agent.viewed = () => false;
    const release = r.holdQueue();
    const watching = r.watch();
    await sleep(30);
    r.agent.sessions[0].status = 'busy'; // the owner's message started a turn
    release();
    await watching;
    expect(r.agent.names()).toEqual(['alpha']);
    expect(r.stored('alpha')?.idleRetired).toBeFalsy();
    // Still idle when its turn comes: stopped and resting, as before.
    r.agent.sessions[0].status = 'idle';
    await r.watch();
    expect(r.agent.names()).toEqual([]);
    expect(r.stored('alpha')?.idleRetired).toBe(true);
  });
});

describe('S1a-3: rename, move to the PTY host and promote wait for background work, as a restart does', () => {
  const SHELL_WORD = '\uBC31\uADF8\uB77C\uC6B4\uB4DC \uC178'; // background shell, in the Korean refusal
  const SUBAGENT_WORD = '\uC11C\uBE0C\uC5D0\uC774\uC804\uD2B8'; // sub-agent
  const T = { pollMs: 20, appearMs: 2_000, goneMs: 2_000, reviveGapMs: 10, safetyMs: 60_000, debounceMs: 50, watchMs: 0, renewWaitMs: 150, renewPollMs: 20 };
  /** alpha and alpha-a on, their turns over; `subs`: alpha-a's background sub-agents. */
  async function busy(subs: { n: number }) {
    const r = rig({ timing: T, subagents: (name) => (name === 'alpha-a' ? subs.n : 0) });
    for (const n of ['alpha', 'alpha-a']) expect((await r.act('start', n)).ok).toBe(true);
    return r;
  }
  const status = (r: ReturnType<typeof rig>, name: string, s: string) => (r.agent.sessions.find((x) => x.name === name)!.status = s);

  it('rename: its refusal after the wait names what may hold it (F4)', () => {
    for (const w of [SHELL_WORD, SUBAGENT_WORD]) expect(koText('rename_not_idle')).toContain(w);
  });

  it('rename: a background shell or sub-agent still running is waited for (not stopped)', async () => {
    for (const [subs, shell] of [[2, false], [0, true]] as const) {
      const r = await busy({ n: subs });
      if (shell) status(r, 'alpha-a', 'shell');
      expect(r.e.rename('alpha-a', 'alpha-z', 'cli')).toMatchObject({ ok: true });
      await r.e.renameRun;
      expect(r.e.names()).toContain('alpha-a');
      expect(r.agent.names()).toContain('alpha-a');
    }
  });

  it('move to the PTY host: a background shell is busy (MOVE_BUSY), nothing stopped', async () => {
    const r = await busy({ n: 0 });
    status(r, 'alpha', 'shell');
    const out = await r.act('edit', 'alpha', { provider: CLAUDE_PTY_PROVIDER });
    expect(out).toMatchObject({ ok: false });
    expect(out.error).toContain(SHELL_WORD); // F4: the refusal names what may hold it
    expect(r.agent.names()).toContain('alpha');
    expect(r.stored('alpha')?.provider).toBeUndefined();
  });

  it('promote: a Worker with a background sub-agent running is refused as working', async () => {
    const r = await busy({ n: 1 });
    const out = await r.act('promote', 'alpha-a');
    expect(out).toMatchObject({ ok: false });
    expect(out.error).toContain(SUBAGENT_WORD);
    expect(r.agent.names().sort()).toEqual(['alpha', 'alpha-a']);
    expect(r.e.names()).toEqual(['alpha', 'beta', 'alpha-a']);
  });
});

describe('S3-1 (F3): the always-on resume from rest does not count an unsure start either', () => {
  it('six watch passes of a resting always-on agent whose start is refused as unsure: no give-up', async () => {
    const r = rig({
      timing: { pollMs: 20, appearMs: 2_000, goneMs: 2_000, reviveGapMs: 0, safetyMs: 60_000, debounceMs: 50, watchMs: 0, adoptMs: 100, reviveBackoffMs: 0, reviveLimit: 3 },
    });
    r.priv.patch('alpha', { wantRunning: true, alwaysOn: true, idleRetired: true });
    r.agent.refuseUnsure = true;
    r.agent.unsure.add('alpha');
    for (let i = 0; i < 6; i++) await r.watch();
    const guard = (r.e as unknown as { guard: { count(n: string): number; gaveUp(n: string): string | undefined } }).guard;
    expect(r.events.filter((t) => t === 'orch_giveup')).toEqual([]);
    expect(guard.gaveUp('alpha')).toBeUndefined();
    expect(guard.count('alpha')).toBe(0);
    expect(r.logs.filter((l) => l.includes('left down'))).toEqual([]);
  });
});

describe('F7: two races the review ran', () => {
  it('a rename looks again in its queued step: a session busy by then is left alone', async () => {
    const r = rig();
    for (const n of ['alpha', 'alpha-a']) expect((await r.act('start', n)).ok).toBe(true);
    const release = r.holdQueue();
    expect(r.e.rename('alpha-a', 'alpha-z', 'cli')).toMatchObject({ ok: true }); // its turn is over
    await sleep(30);
    r.agent.sessions.find((s) => s.name === 'alpha-a')!.status = 'busy'; // the owner's message started a turn
    release();
    await r.e.renameRun;
    expect(r.e.names()).toContain('alpha-a');
    expect(r.agent.names()).toContain('alpha-a');
    expect(r.agent.names()).not.toContain('alpha-z');
  });

  it('a revive refused in its queued step leaves no revive notice; one that goes ahead has it', async () => {
    const r = rig();
    r.priv.patch('alpha', { wantRunning: true });
    r.agent.refuseUnsure = true;
    r.agent.unsure.add('alpha');
    for (let i = 0; i < 3; i++) await r.e.revive();
    expect(r.inbox).toEqual([]);
    r.agent.refuseUnsure = false;
    r.agent.unsure.clear();
    await r.e.revive();
    expect(r.agent.names()).toEqual(['alpha']);
    expect(r.inbox).toHaveLength(1);
    expect(r.inbox[0]).toMatch(/^alpha: /);
  });

  it('L2: a revive whose agent was turned off while it waited in the queue writes no notice', async () => {
    const r = rig();
    r.priv.patch('alpha', { wantRunning: true });
    const release = r.holdQueue();
    const reviving = r.priv.reviveOne(r.stored('alpha')!, 'died');
    r.priv.patch('alpha', { wantRunning: false });
    release();
    expect(await reviving).toMatchObject({ ok: false });
    expect(r.inbox).toEqual([]);
    expect(r.agent.names()).toEqual([]);
  });

  it('L2: a revive whose agent was removed while it waited in the queue writes no notice', async () => {
    const r = rig();
    r.priv.patch('alpha-a', { wantRunning: true });
    const stale = r.stored('alpha-a')!;
    const release = r.holdQueue();
    const removing = r.act('remove', 'alpha-a');
    const reviving = r.priv.reviveOne(stale, 'died');
    release();
    expect(await removing).toMatchObject({ ok: true });
    expect(await reviving).toMatchObject({ ok: false });
    expect(r.inbox).toEqual([]);
    expect(r.agent.names()).toEqual([]);
  });

  it('L1: a revive whose start goes ahead has its notice even when liveUnsure(p) is true', async () => {
    const r = rig();
    r.priv.patch('alpha', { wantRunning: true });
    r.agent.unsure.add('alpha'); // an unreadable live file somewhere: not what its start refuses
    expect(r.agent.refuseUnsure).toBe(false);
    await r.e.revive();
    expect(r.agent.names()).toEqual(['alpha']);
    expect(r.inbox).toHaveLength(1);
    expect(r.inbox[0]).toMatch(/^alpha: /);
  });
});

describe('T-303: a turn that starts while the look before a stop runs (held()) is not cut', () => {
  const T = { pollMs: 20, appearMs: 2_000, goneMs: 2_000, reviveGapMs: 10, safetyMs: 60_000, debounceMs: 50, watchMs: 0, renewWaitMs: 150, renewPollMs: 20 };
  /** alpha and alpha-a on, their turns over; `name`'s turn starts during the `nth` held() look. */
  async function turnStartsIn(name: string, nth: number) {
    const r = rig({ timing: T });
    for (const n of ['alpha', 'alpha-a']) expect((await r.act('start', n)).ok).toBe(true);
    const ids = r.agent.sessions.map((s) => s.id);
    r.agent.onHeld = (_s, n) => {
      if (n === nth) r.agent.sessions.find((x) => x.name === name)!.status = 'busy';
    };
    const untouched = () => expect(r.agent.sessions.map((s) => s.id)).toEqual(ids);
    return { ...r, untouched };
  }

  it('rename: the queued step’s look (the second one) is taken again after held()', async () => {
    const r = await turnStartsIn('alpha-a', 2);
    expect(r.e.rename('alpha-a', 'alpha-z', 'cli')).toMatchObject({ ok: true });
    await r.e.renameRun;
    expect(r.e.names()).toContain('alpha-a');
    r.untouched();
  });

  it('promote: the Worker’s turn starts while it is looked at', async () => {
    const r = await turnStartsIn('alpha-a', 1);
    expect(await r.act('promote', 'alpha-a')).toMatchObject({ ok: false });
    expect(r.e.names()).toEqual(['alpha', 'beta', 'alpha-a']);
    r.untouched();
  });

  it('move to the PTY host', async () => {
    const r = await turnStartsIn('alpha', 1);
    expect(await r.act('edit', 'alpha', { provider: CLAUDE_PTY_PROVIDER })).toMatchObject({ ok: false });
    expect(r.pty.names()).toEqual([]);
    r.untouched();
  });

  it('move: a message sent while the move looks waits, and reaches the moved session (the hold comes first)', async () => {
    const r = rig({ timing: T });
    expect((await r.act('start', 'alpha')).ok).toBe(true);
    const typed: string[] = [];
    const m = new Messenger({
      home: r.home,
      engine: r.e,
      typist: { type: (id) => (typed.push(id), Promise.resolve('typed' as const)) },
      events: new EngineEvents(eventsPath(r.home)),
      timing: { tickMs: 20, retryMs: 50 },
      log: () => undefined,
    });
    m.start();
    cleanup.push(() => m.dispose());
    let sent: Promise<{ ok: boolean }> | undefined;
    let looks = 0;
    // The move's look takes 200 ms; the message comes as it begins, and its own look is quick.
    r.agent.held = async () => {
      if (++looks === 1) {
        sent = m.send({ to: 'alpha', text: 'are you there', ifIdle: false, from: null, source: 'engine' });
        await sleep(200);
      }
      return false;
    };
    let typedAtStop = -1;
    r.agent.onStop = (s) => ((typedAtStop = typed.length), r.agent.gone(s));
    expect(await r.act('edit', 'alpha', { provider: CLAUDE_PTY_PROVIDER })).toMatchObject({ ok: true });
    expect(await sent).toMatchObject({ ok: true });
    expect(typedAtStop).toBe(0);
    for (let i = 0; i < 50 && !typed.length; i++) await sleep(20);
    expect(typed).toEqual([r.pty.sessions[0].id]);
  });

  it('restart when idle', async () => {
    const r = await turnStartsIn('alpha', 1);
    expect(await r.priv.restartIfIdle(r.stored('alpha')!, 'cli')).toMatchObject({ ok: false, code: 'move_busy' });
    r.untouched();
  });

  it('restart when idle: another process holds the conversation after the look (a revive meanwhile): left alone', async () => {
    const r = rig({ timing: T });
    expect((await r.act('start', 'alpha')).ok).toBe(true);
    const x = r.agent.sessions.find((s) => s.name === 'alpha')!;
    const pid = x.pid + 1000;
    r.agent.onHeld = (_s, n) => {
      if (n === 1) r.agent.sessions = [{ ...x, id: 'bg99', pid }];
    };
    expect(await r.priv.restartIfIdle(r.stored('alpha')!, 'cli')).toMatchObject({ ok: false, code: 'move_busy' });
    expect(r.agent.sessions.map((s) => s.pid)).toEqual([pid]);
    expect(r.agent.starts).toBe(1);
  });
});

describe('T-303 question 2: the watch and a terminal of the agent with no readable session', () => {
  // The watch leaves an agent whose provider has a terminal but cannot read its session. A start
  // could close a Claude that is alive but has not written its session file yet; people and daemon
  // startup can make that choice, but the watch does not.
  it('the watch leaves it, also when a start would not refuse it', async () => {
    const r = rig();
    r.priv.patch('alpha', { wantRunning: true, alwaysOn: true });
    r.agent.unsure.add('alpha');
    for (let i = 0; i < 3; i++) await r.watch();
    expect(r.agent.starts).toBe(0);
    expect(r.agent.names()).toEqual([]);
  });
});

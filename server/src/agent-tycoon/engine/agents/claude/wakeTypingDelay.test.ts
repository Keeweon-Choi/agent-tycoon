// T-230: a message that wakes a resting Claude agent (claude-pty) was typed ~30 s after its
// terminal was up (12-03 02:20). The real Messenger (MESSENGER_TIMING as shipped, on a fake clock)
// over the real ClaudePtyAgent (a fake PTY host), wired as office.ts wires the Engine: a start runs
// the start hook (deliverInbox). The session is listed as soon as its session file exists, but that
// file has no status and Claude Code has reported no OSC 7501 state yet, for READY_MS; its resumed
// transcript ends with a finished turn (turnOver), so the messenger tries at once and the provider
// answers notReady. Before the fix that counted as a miss: retryMs (30 s) before the next look.
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';

import { transcriptPath } from '../../../providers/claudeProvider.js';
import type { PtyHostClient } from '../../../ptyhost/client.js';
import type { ProgramStatus } from '../../../ptyhost/programStatus.js';
import { ptyhostPaths } from '../../../ptyhost/protocol.js';
import { EngineEvents, eventsPath } from '../../events.js';
import type { MessengerEngine } from '../../messenger.js';
import { Messenger, MESSENGER_TIMING } from '../../messenger.js';
import type { ProjectRecord } from '../../registry.js';
import { ClaudePtyAgent } from './claudePty.js';

/** Claude Code's session reports idle this long after its session file appeared (real wakes: 1-3 s). */
const READY_MS = 3_000;
const START = Date.parse('2026-12-03T02:20:39+09:00');
const T = MESSENGER_TIMING;

const lead: ProjectRecord = {
  projectId: 'p_aaaaaaaaaa',
  leadAssignmentId: 'a_lead',
  name: 'alpha',
  folder: '/work/alpha',
  wantRunning: true,
  model: 'claude-opus-5-5',
};

const RULE = '─'.repeat(60);
/** Claude Code's input box between its rules (claudePty.test.ts claudeScreen). */
const claudeScreen = (box: string) => `\x1b[2J\x1b[H${RULE}\r\n❯ ${box}\r\n${RULE}\r\n  ? for shortcuts`;

const homes: string[] = [];
const disposers: Array<() => void> = [];
afterEach(() => {
  for (const d of disposers.splice(0)) d();
  for (const h of homes.splice(0)) fs.rmSync(h, { recursive: true, force: true });
});

function wakeRig(
  o: {
    /** The session says idle at its start. */
    readyAtWake?: boolean;
    /** The session never says idle. */
    neverReady?: boolean;
    /** Off by the owner: no wake; the inbox start (startFromInbox) starts it. */
    off?: boolean;
    timing?: Partial<typeof MESSENGER_TIMING>;
    /** The `claude --bg` path: no provider delivery, the Typist (ChatManager.type) types. */
    typist?: (id: string, text: string) => Promise<'typed' | 'notReady' | 'failed'>;
  } = {},
) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agty-t230-'));
  homes.push(home);
  const pid = process.pid;
  const stat = process.platform === 'linux' ? fs.readFileSync(`/proc/${pid}/stat`, 'utf-8') : null;
  const procStart = stat?.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
  const sessions = path.join(home, '.claude/sessions');
  fs.mkdirSync(sessions, { recursive: true });
  // Claude Code's session file; `status` absent until its first state (as right after a resume).
  const writeSession = (status?: string) =>
    fs.writeFileSync(
      path.join(sessions, `${pid}.json`),
      JSON.stringify({ pid, procStart, sessionId: 's-1', cwd: '/work/alpha', kind: 'interactive', name: 'alpha', ...(status && { status }) }),
    );
  fs.mkdirSync(ptyhostPaths(home).dir, { recursive: true });
  fs.writeFileSync(
    ptyhostPaths(home).terminals,
    JSON.stringify([{ id: 'abcd1234', pid, cwd: '/work/alpha', startedAt: 1, meta: { assignment: 'a_lead' } }]),
  );
  // A resumed conversation: its last turn ended.
  const transcript = transcriptPath('/work/alpha', 's-1', home);
  fs.mkdirSync(path.dirname(transcript), { recursive: true });
  fs.writeFileSync(
    transcript,
    [
      { type: 'user', uuid: 'u0', message: { role: 'user', content: 'earlier' } },
      { type: 'assistant', timestamp: '2026-11-20T00:00:00Z', message: { content: [{ type: 'text', text: 'done' }] } },
      { type: 'system', subtype: 'turn_duration', durationMs: 1234 },
    ].map((r) => JSON.stringify(r)).join('\n') + '\n',
  );

  let clock = START;
  const pastes: string[] = [];
  const enters: number[] = [];
  /** What the screen's input box holds (null: no screen to read). */
  let box: string | null = null;
  const status = new Map<string, ProgramStatus>();
  const client = {
    status,
    connected: true,
    connect: () => Promise.resolve(),
    onChange: () => () => undefined,
    viewers: () => 0,
    call: () => Promise.resolve({ ok: true }),
    write: (_t: string, data: string) => {
      if (data.startsWith('\x1b[200~')) pastes.push(data.slice(6, -6));
      if (data === '\r' && pastes.length) {
        // Claude Code takes the prompt: a turn starts, the prompt is written with its mark.
        enters.push(clock);
        status.set('abcd1234', { state: 'working' });
        fs.appendFileSync(
          transcript,
          `${JSON.stringify({ type: 'user', uuid: `u${pastes.length}`, origin: { kind: 'human' }, message: { role: 'user', content: pastes.at(-1) } })}\n`,
        );
      }
      return Promise.resolve({ ok: true });
    },
    spawn: () => Promise.resolve({ ok: true, id: 'abcd1234', pid: 1 }),
    screen: () => Promise.resolve(box === null ? null : { snapshot: claudeScreen(box), cols: 80, rows: 24 }),
    typing: <R>(_t: string, fn: () => Promise<R>) => fn(),
  } as unknown as PtyHostClient;
  const agent = new ClaudePtyAgent({
    claudePath: '/usr/bin/claude',
    home,
    env: {},
    systemdRun: null,
    agtyBin: null,
    hostScript: '/x/agty-ptyhost.js',
    log: () => undefined,
    client,
    timing: { enterMs: 10, shownMs: 50, submitMs: 300, retryMs: 80, pollMs: 10, pickerMs: 20, slashMs: 150 },
    platform: 'linux',
  });

  let up = false;
  let woke = 0;
  const tries: number[] = [];
  const helds: number[] = [];
  const logs: string[] = [];
  const holder: { m?: Messenger } = {};
  const start = () => {
    up = true;
    woke = clock;
    writeSession(o.readyAtWake ? 'idle' : undefined);
    holder.m!.deliverInbox('alpha'); // Engine.startProject -> opts.started (engine.ts)
    return Promise.resolve(true);
  };
  const engine: MessengerEngine = {
    names: () => ['alpha'],
    sessionOf: () => {
      if (!up) return null;
      const s = agent.live()[0];
      return s?.id ? { id: s.id, ...(s.status && { status: s.status }), transcript } : null;
    },
    renewing: () => false,
    held: () => {
      helds.push(clock - START);
      return agent.held(agent.live()[0]);
    },
    // Engine.wake refuses an agent the owner switched off; startFromInbox starts that one.
    wake: async () => ({ ok: !o.off && (await start()) }),
    startFromInbox: () => (o.off ? start() : Promise.resolve(false)),
    deliver: (_n, text, d) => {
      if (o.typist) return null;
      tries.push(clock - START);
      return agent.deliver(lead, text, { ...(d.messageId && { messageId: d.messageId }), ...(d.now && { now: true }) });
    },
  };
  const m = new Messenger({
    home,
    engine,
    typist: { type: o.typist ?? (() => Promise.resolve('failed' as const)) },
    events: new EngineEvents(eventsPath(home)),
    now: () => clock,
    log: (l) => logs.push(l),
    ...(o.timing && { timing: o.timing }),
  });
  holder.m = m;
  m.start();
  disposers.push(() => m.dispose());
  const t = { ...T, ...o.timing };

  /** Ticks every tickMs of fake time; Claude Code reports idle READY_MS after the start (unless
   *  neverReady). Ms from the call to our first Enter, or null when nothing was typed by `maxMs`. */
  const run = async (maxMs = 120_000): Promise<number | null> => {
    const sent = clock;
    while (!enters.length && clock - sent < maxMs) {
      clock += t.tickMs;
      if (up && !o.neverReady && clock - woke >= READY_MS) writeSession('idle');
      await m.tick();
    }
    return enters.length ? enters[0] - sent : null;
  };
  const boss = (text: string) => m.send({ to: 'alpha', text, ifIdle: false, from: null, source: 'messenger:windows' });
  /** The owner's message typed once, whole, its file gone: nothing lost, nothing doubled. */
  const deliveredOnce = (body: string) => {
    expect(pastes.filter((p) => p.split('\n')[1] === body)).toHaveLength(1);
    expect(enters).toHaveLength(1);
    const prompts = fs.readFileSync(transcript, 'utf-8').split('\n').filter((l) => l.includes('⟨m:'));
    expect(prompts).toHaveLength(1);
    expect(m.queued).toEqual([]);
    expect(fs.readdirSync(m.queueDir).filter((f) => f.endsWith('.json'))).toEqual([]);
  };
  return {
    m,
    boss,
    run,
    pastes,
    enters,
    tries,
    helds,
    status,
    setBox: (b: string | null) => (box = b),
    writeSession,
    refusals: () => logs.filter((l) => l.includes('try refused')),
    advance: (ms: number) => (clock += ms),
    deliveredOnce,
  };
}

describe('T-230: a message that wakes a resting agent is typed once it is ready', () => {
  it('a session ready at its wake gets the message in send() itself', async () => {
    const r = wakeRig({ readyAtWake: true });
    expect(await r.boss('hello')).toMatchObject({ ok: true, delivered: 'pane' });
    expect(r.enters).toEqual([START]);
    r.deliveredOnce('hello');
    expect(r.refusals()).toEqual([]);
  });

  it('is typed within one tick of the session saying idle, not after the 30 s miss pause', async () => {
    const r = wakeRig();
    expect(await r.boss('hello')).toMatchObject({ ok: true, delivered: 'queued' });
    const gap = await r.run();
    console.log(`[T-230] ready ${READY_MS} ms after the wake; typed ${gap} ms after the send`);
    expect(gap).not.toBeNull();
    expect(gap!).toBeLessThanOrEqual(READY_MS + T.tickMs);
    r.deliveredOnce('hello');
    // The refused tries are told once (not per tick), inside the grace, without the message.
    expect(r.refusals()).toEqual(['"alpha": try refused: not ready (no idle status yet, a dialog or a picker); inside its start grace']);
  });

  it('the inbox start of an agent the owner switched off: typed within one tick of ready too', async () => {
    const r = wakeRig({ off: true });
    expect(await r.boss('hello')).toMatchObject({ ok: true, delivered: 'inbox' });
    const gap = await r.run();
    console.log(`[T-230] inbox start: ready ${READY_MS} ms after the start; typed ${gap} ms after the send`);
    expect(gap!).toBeLessThanOrEqual(READY_MS + T.tickMs);
    expect(r.pastes).toHaveLength(1);
    expect(r.pastes[0]).toContain('\nhello'); // the inbox file as composed at the send
    expect(r.enters).toHaveLength(1);
    expect(r.m.queued).toEqual([]);
  });

  it('with a backlog of 13 room notices: one paste, the owner\'s words first, the notices after', async () => {
    const r = wakeRig();
    const group = { roomId: 'room0001', roomName: '전체', messageId: 'post0001' };
    for (let i = 0; i < 13; i++)
      await r.m.send({ to: 'alpha', text: `notice ${i}`, ifIdle: false, from: 'beta', source: 'mcp', group, notice: 'fyi' });
    expect(r.m.queued).toHaveLength(13); // waiting in the queue, never in the inbox
    expect(await r.boss('hello')).toMatchObject({ ok: true, delivered: 'queued' }); // never typed in send()
    const gap = await r.run();
    console.log(`[T-230] backlog: ready ${READY_MS} ms after the wake; typed ${gap} ms after the send; pastes ${r.pastes.length}`);
    expect(r.pastes).toHaveLength(1);
    expect(r.pastes[0].split('\n')[1]).toBe('hello');
    expect(r.pastes[0].match(/notice \d+/g)).toHaveLength(13);
    expect(r.pastes[0].indexOf('hello')).toBeLessThan(r.pastes[0].indexOf('notice 0'));
    expect(r.m.queued).toEqual([]);
    expect(gap!).toBeLessThanOrEqual(READY_MS + T.tickMs);
  });

  it('a session that never says idle: tried every tick inside startGraceMs, then the old back-off', async () => {
    const r = wakeRig({ neverReady: true });
    expect(await r.boss('hello')).toMatchObject({ ok: true, delivered: 'queued' });
    expect(await r.run(120_000)).toBeNull();
    // In the grace: the send's try and one per tick (0, 2, ..., 28 s). From its end: misses, each
    // pause retryMs doubled (30 s -> 60 s -> 120 s), as before T-230.
    const inGrace = Array.from({ length: T.startGraceMs / T.tickMs }, (_, i) => i * T.tickMs);
    const after = [T.startGraceMs, T.startGraceMs + T.retryMs, T.startGraceMs + 3 * T.retryMs];
    expect(r.tries).toEqual([...inGrace, ...after]);
    expect(r.pastes).toEqual([]);
    expect(r.m.queued).toHaveLength(1); // never lost
    // Two lines in two minutes: the reason inside the grace, then outside it. No message text.
    expect(r.refusals()).toEqual([
      '"alpha": try refused: not ready (no idle status yet, a dialog or a picker); inside its start grace',
      '"alpha": try refused: not ready (no idle status yet, a dialog or a picker); outside its start grace',
    ]);
    expect(r.refusals().join('\n')).not.toContain('hello');
  });

  it('a dialog at the start: nothing typed while it is up (held), the message goes in once after it', async () => {
    const r = wakeRig({ readyAtWake: true });
    r.status.set('abcd1234', { state: 'blocked', kind: 'permission' });
    expect(await r.boss('hello')).toMatchObject({ ok: true, delivered: 'queued' });
    expect(await r.run(20_000)).toBeNull();
    expect(r.pastes).toEqual([]);
    expect(r.refusals()).toEqual(['"alpha": try refused: a dialog or picker waits on its terminal (held); inside its start grace']);
    r.status.set('abcd1234', { state: 'idle' });
    expect(await r.run()).not.toBeNull();
    r.deliveredOnce('hello');
  });

  it('a draft in the input box at the start: nothing typed onto it, the message goes in once after it is cleared', async () => {
    const r = wakeRig({ readyAtWake: true });
    r.setBox('a draft the owner left');
    expect(await r.boss('hello')).toMatchObject({ ok: true, delivered: 'queued' });
    expect(await r.run(20_000)).toBeNull();
    expect(r.pastes).toEqual([]);
    expect(r.refusals()).toEqual([
      '"alpha": try refused: its input box is not empty (a draft, or a dialog after our paste); inside its start grace',
    ]);
    r.setBox(null);
    expect(await r.run()).not.toBeNull();
    r.deliveredOnce('hello');
  });

  it('negative control: with the grace off the 12-03 delay comes back (the first notReady is a 30 s miss)', async () => {
    const r = wakeRig({ timing: { startGraceMs: 0 } });
    expect(await r.boss('hello')).toMatchObject({ ok: true, delivered: 'queued' });
    const gap = await r.run();
    console.log(`[T-230] grace off: ready ${READY_MS} ms after the wake; typed ${gap} ms after the send`);
    expect(gap).toBe(T.retryMs);
    r.deliveredOnce('hello');
  });

  // Review (T-230): the grace is for notReady only. A draft or a dialog keeps its retryMs pause inside
  // the grace too (these fail if settle's grace takes inputBusy, or attempt's held branch skips its pause).
  it('review: a draft at the start is looked at again only after retryMs, inside the grace too', async () => {
    const r = wakeRig({ readyAtWake: true });
    r.setBox('a draft the owner left');
    await r.boss('hello');
    expect(await r.run(T.retryMs - T.tickMs)).toBeNull();
    expect(r.tries).toEqual([0]);
  });

  it('review: a dialog at the start is looked at again only after retryMs, inside the grace too', async () => {
    const r = wakeRig({ readyAtWake: true });
    r.status.set('abcd1234', { state: 'blocked', kind: 'permission' });
    await r.boss('hello');
    expect(await r.run(T.retryMs - T.tickMs)).toBeNull();
    expect(r.helds).toEqual([0]);
  });

  // Review (T-230): the refusal log is for finding a delay. A message that left without being typed
  // (cancelled during the wait, as the owners did on 11-27) must not silence the next start's line.
  it('review: the next start tells its refusal again after a message was cancelled', async () => {
    const r = wakeRig({ neverReady: true });
    const sent = await r.boss('hello');
    expect(await r.run(10_000)).toBeNull();
    expect(r.refusals()).toHaveLength(1);
    expect(r.m.cancel('alpha', (sent as { id: string }).id)).toMatchObject({ ok: true });
    r.advance(60 * 60_000); // an hour later the agent is started again (the start hook) and sent to
    r.m.deliverInbox('alpha');
    await r.boss('again');
    expect(r.refusals()).toHaveLength(2);
  });


  // Review (T-230): the Typist's notReady can follow a paste or an Enter (chat.ts typeText: an
  // earlier draft submitted, our paste not shown in showMs). Its next try then comes 2 s later, inside
  // the grace, from a new attach that may read the box before the late paste is drawn. The grace is
  // only safe where notReady means no key went in (claudePty, acp, codex deliver).
  it('review: the Typist path keeps its retryMs pause after a notReady, inside the grace too', async () => {
    const calls: number[] = [];
    let now = 0;
    const r = wakeRig({
      typist: () => {
        calls.push(now);
        return Promise.resolve('notReady' as const); // as after `not submitted ...: our paste did not show`
      },
    });
    await r.boss('hello');
    for (let t = 0; t < T.startGraceMs - T.tickMs; t += T.tickMs) {
      now = r.advance(T.tickMs) - START;
      await r.m.tick();
    }
    expect(calls.length).toBe(1);
  });
});


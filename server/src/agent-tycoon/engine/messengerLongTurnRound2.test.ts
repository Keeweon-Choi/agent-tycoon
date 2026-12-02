/**
 * T-226 second review (adversarial, 12-03): the ways an unconfirmed paste is judged wrongly, and where the
 * press of chat:sendNow alone goes. Each test states what the rule asks.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { removeTestHome } from '../testHome.js';
import { EngineEvents, eventsPath } from './events.js';
import type { MessengerEngine, SessionInfo, TypeResult } from './messenger.js';
import { Messenger, MESSENGER_TIMING } from './messenger.js';

const STEP_MS = 2_000;
const PROMPT = JSON.stringify({ type: 'user', message: { role: 'user', content: 'go' } });
const TOOL_CALL = JSON.stringify({
  type: 'assistant',
  message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: {} }] },
});
const TOOL_RESULT = JSON.stringify({
  type: 'user',
  message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] },
});
const TURN_END = JSON.stringify({ type: 'system', subtype: 'turn_duration', durationMs: 1234 });
const userRecord = (text: string) =>
  JSON.stringify({ type: 'user', message: { role: 'user', content: text } });
/** What Claude Code writes when it folds a queued prompt into the running turn. */
const foldedRecord = (text: string) =>
  JSON.stringify({ type: 'attachment', attachment: { type: 'queued_command', commandMode: 'prompt', prompt: text } });
const markOf = (text: string) => /⟨m:([a-z2-7]{8})⟩/.exec(text)?.[1];

let cleanup: Array<() => void> = [];
afterEach(() => {
  for (const c of cleanup.reverse()) c();
  cleanup = [];
});

type Try = { text: string; at: number; now?: boolean };

function rig(
  o: {
    answer?: (t: Try) => TypeResult;
    engine?: Partial<MessengerEngine>;
    home?: string;
    now?: number;
    midTurn?: boolean;
  } = {},
) {
  const home = o.home ?? fs.mkdtempSync(path.join(os.tmpdir(), 'agty-t226r2-'));
  const transcript = path.join(home, 't.jsonl');
  if (!o.home) fs.writeFileSync(transcript, `${PROMPT}\n${TOOL_CALL}\n`);
  let now = o.now ?? Date.parse('2026-12-03T01:05:22+09:00');
  const sessions = new Map<string, SessionInfo>([['lead', { id: 'cf65f6a1', status: 'busy', transcript }]]);
  const tries: Try[] = [];
  const m = new Messenger({
    home,
    engine: {
      names: () => ['lead', 'admin'],
      sessionOf: (n) => sessions.get(n) ?? null,
      renewing: () => false,
      held: () => Promise.resolve(false),
      deliver: (_n, text, d) => {
        const t: Try = { text, at: now, ...(d.now && { now: true }) };
        tries.push(t);
        return Promise.resolve(o.answer?.(t) ?? 'unconfirmed');
      },
      ...o.engine,
    },
    typist: { type: () => Promise.resolve('failed') },
    events: new EngineEvents(eventsPath(home)),
    midTurnInput: () => o.midTurn ?? true,
    timing: { tickMs: 60 * 60_000, retryMs: 30_000 },
    now: () => now,
    log: () => undefined,
  });
  cleanup.push(() => m.dispose());
  if (!o.home) cleanup.push(() => removeTestHome(home));
  return {
    m,
    tries,
    sessions,
    home,
    transcript,
    now: () => now,
    add: (...lines: string[]) => fs.appendFileSync(transcript, `${lines.join('\n')}\n`),
    /** Looks every 2 s; the transcript stays as it is (one long step). */
    async look(ms: number, until?: () => boolean) {
      const end = now + ms;
      while (now < end && !until?.()) {
        now += STEP_MS;
        await m.tick();
      }
    },
    async typedOnce(text = 'only once') {
      await m.send({ to: 'lead', text, ifIdle: false, from: null, source: 'messenger:windows' });
      await this.look(2 * 60_000, () => tries.length > 0);
      expect(tries).toHaveLength(1);
      return tries[0].text;
    },
    sends: () =>
      fs
        .readFileSync(eventsPath(home), 'utf-8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l) as Record<string, unknown>),
    inbox: () => {
      const dir = path.join(m.inboxDir, 'lead');
      return fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => n.endsWith('.md')) : [];
    },
  };
}

describe('T-226 round 2: typed twice', () => {
  it('a busy turn that wrote some text and is now generating one long tool call (nothing written for 2 min): not lost, not typed again', async () => {
    const r = rig();
    const text = await r.typedOnce();
    // Claude Code writes each finished content block as its own record: the text is there, the tool call
    // (a long file being written) is still streaming. Status stays busy; the paste is in Claude's queue.
    r.add(
      TOOL_RESULT,
      JSON.stringify({
        type: 'assistant',
        timestamp: new Date(r.now()).toISOString(),
        message: { content: [{ type: 'text', text: 'Now I write the report.' }] },
      }),
    );
    await r.look(2 * 60_000);
    expect(r.sends().filter((e) => e.type === 'send_lost')).toEqual([]);
    expect(r.tries.map((t) => markOf(t.text))).toEqual([markOf(text)]);
  });

  it('a busy turn a meta prompt started (a Stop hook, a wake-up: no user record of a person): not lost, not typed again', async () => {
    const r = rig();
    fs.writeFileSync(
      r.transcript,
      `${PROMPT}\n${TURN_END}\n${JSON.stringify({ type: 'user', isMeta: true, message: { role: 'user', content: 'go on' } })}\n${TOOL_CALL}\n`,
    );
    const text = await r.typedOnce();
    await r.look(2 * 60_000);
    expect(r.tries.map((t) => markOf(t.text))).toEqual([markOf(text)]);
  });

  it('지금 보내기 pressed while its own try is on the way (its look at the terminal): pasted once', async () => {
    let free!: () => void;
    const gate = new Promise<void>((done) => (free = done));
    let waiting = false;
    const r = rig({ engine: { held: () => ((waiting = true), gate.then(() => false)) } });
    await r.m.send({ to: 'lead', text: 'only once', ifIdle: false, from: null, source: 'messenger:windows' });
    const look = r.look(2 * 60_000, () => waiting);
    await vi.waitFor(() => expect(waiting).toBe(true));
    r.m.promote('lead', r.m.queuedFor('lead')[0].id);
    free();
    await look;
    await r.look(60_000);
    expect(r.tries.filter((t) => t.text !== '')).toHaveLength(1);
  });

  it('held and let go again while its own try is on the way: pasted once', async () => {
    let free!: () => void;
    const gate = new Promise<void>((done) => (free = done));
    let waiting = false;
    const r = rig({ engine: { held: () => ((waiting = true), gate.then(() => false)) } });
    await r.m.send({ to: 'lead', text: 'only once', ifIdle: false, from: null, source: 'messenger:windows' });
    const look = r.look(2 * 60_000, () => waiting);
    await vi.waitFor(() => expect(waiting).toBe(true));
    const [q] = r.m.queuedFor('lead');
    r.m.hold('lead', q.id, true);
    r.m.hold('lead', q.id, false);
    free();
    await look;
    await r.look(60_000);
    expect(r.tries).toHaveLength(1);
  });

  it('read in the old conversation, then /clear before the next look (another transcript, idle): not typed into the new one', async () => {
    const r = rig();
    const text = await r.typedOnce();
    r.add(TOOL_RESULT, foldedRecord(text), TURN_END);
    const fresh = path.join(r.home, 'fresh.jsonl');
    fs.writeFileSync(fresh, '');
    r.sessions.set('lead', { id: 'cf65f6a1', status: 'idle', transcript: fresh });
    await r.look(2 * 60_000);
    expect(r.tries).toHaveLength(1);
    expect(r.m.queued).toEqual([]);
  });

  it('read, then the session is gone before the next look (a daemon restart in between): not left in the inbox for a second reading', async () => {
    const a = rig();
    const text = await a.typedOnce();
    a.m.dispose();
    a.add(TOOL_RESULT, foldedRecord(text), TOOL_CALL);
    const b = rig({ home: a.home, now: a.now() + 60_000 });
    b.sessions.delete('lead');
    b.m.start();
    await b.look(10_000);
    expect(b.inbox()).toEqual([]);
    expect(b.m.queued).toEqual([]);
  });

  it('a paste left in the input box is tried again exactly as it was (its Enter only): a later message never joins it', async () => {
    // The provider presses Enter only when the box holds exactly this text (claudePty boxOf 'ours').
    let n = 0;
    const r = rig({ answer: () => (++n === 1 ? 'inputBusy' : 'unconfirmed') });
    const first = await r.typedOnce('first');
    await r.m.send({ to: 'lead', text: 'second', ifIdle: false, from: null, source: 'messenger:windows' });
    await r.look(2 * 60_000, () => r.tries.length > 1);
    expect(r.tries[1].text).toBe(first);
  });
});

describe('T-226 round 2: falsely delivered', () => {
  it('twelve minutes into one step, one look without a status: still waiting, not delivered', async () => {
    const r = rig();
    await r.typedOnce();
    await r.look(12 * 60_000);
    r.sessions.set('lead', { id: 'cf65f6a1', transcript: r.transcript });
    await r.look(STEP_MS);
    r.sessions.set('lead', { id: 'cf65f6a1', status: 'busy', transcript: r.transcript });
    await r.look(STEP_MS);
    expect(r.m.queuedFor('lead')).toMatchObject([{ text: 'only once', typed: true }]);
  });

  it('a daemon that starts 12 minutes after the paste and finds no status at its first look: still waiting, not delivered', async () => {
    const a = rig();
    await a.typedOnce();
    a.m.dispose();
    const b = rig({ home: a.home, now: a.now() + 12 * 60_000 });
    b.sessions.set('lead', { id: 'cf65f6a1', transcript: b.transcript });
    b.m.start();
    await b.look(STEP_MS);
    b.sessions.set('lead', { id: 'cf65f6a1', status: 'busy', transcript: b.transcript });
    await b.look(STEP_MS);
    expect(b.m.queued.map((q) => q.text)).toEqual(['only once']);
  });

  it('a room notice that rode with an unconfirmed paste of a session that died is not delivered by the next session reading the inbox copy of the other message', async () => {
    const r = rig();
    await r.m.send({
      to: 'lead',
      text: 'room notice',
      ifIdle: false,
      from: 'admin',
      source: 'cli',
      group: { roomId: 'room0001', roomName: 'all', messageId: 'post0001' },
      notice: 'fyi',
    });
    const text = await r.typedOnce();
    expect(text).toContain('room notice');
    r.sessions.delete('lead');
    await r.look(10_000); // the owner's message to the inbox; the notice stays in the queue
    expect(r.m.queued.map((q) => q.text)).toEqual(['room notice']);
    const md = fs.readFileSync(path.join(r.m.inboxDir, 'lead', r.inbox()[0]), 'utf-8');
    const fresh = path.join(r.home, 'fresh.jsonl');
    fs.writeFileSync(fresh, `${userRecord(md)}\n${TOOL_CALL}\n`); // the new session's first prompt
    r.sessions.set('lead', { id: 'dd0e1f22', status: 'busy', transcript: fresh });
    await r.look(STEP_MS);
    expect(r.m.queued.map((q) => q.text)).toEqual(['room notice']);
  });
});

describe('T-226 round 2: keys into the wrong place', () => {
  it('지금 보내기 on a typed message while a renewal or a Lead swap holds the session: no key', async () => {
    let renewing = false;
    const r = rig({ engine: { renewing: () => renewing } });
    await r.typedOnce();
    renewing = true;
    r.m.promote('lead', r.m.queuedFor('lead')[0].id);
    await r.look(10_000);
    expect(r.tries).toHaveLength(1);
  });

  it('pin: a guard on disk whose paste never happened (a daemon stopped in between), session idle: one look late, reported lost once, then in', async () => {
    const r = rig({ answer: () => 'typed' });
    fs.mkdirSync(r.m.queueDir, { recursive: true });
    const created = r.now();
    fs.writeFileSync(
      path.join(r.m.queueDir, `${created}-aaaaaa.json`),
      JSON.stringify({
        v: 1, to: 'lead', text: 'never pasted', from: null, source: 'messenger:windows', ifIdle: false, created,
        messageId: 'abcdefgh', awaiting: { id: 'abcdefgh', since: created },
      }),
    );
    r.add(TOOL_RESULT, TURN_END);
    r.sessions.set('lead', { id: 'cf65f6a1', status: 'idle', transcript: r.transcript });
    r.m.start();
    await r.look(2 * 60_000);
    expect(r.tries).toHaveLength(1);
    expect(r.m.queued).toEqual([]);
  });

  it('pin: the daemon stopped between two queue files of a delivered bundle: the rest is recognised, not typed again', async () => {
    const a = rig();
    for (const t of ['one', 'two'])
      await a.m.send({ to: 'lead', text: t, ifIdle: false, from: null, source: 'messenger:windows' });
    await a.look(2 * 60_000, () => a.tries.length > 0);
    a.m.dispose();
    a.add(TOOL_RESULT, foldedRecord(a.tries[0].text), TOOL_CALL);
    const [firstFile] = fs.readdirSync(a.m.queueDir).filter((n) => n.endsWith('.json')).sort();
    fs.rmSync(path.join(a.m.queueDir, firstFile));
    const b = rig({ home: a.home, now: a.now() + 10_000 });
    b.m.start();
    b.add(TOOL_RESULT, TURN_END);
    b.sessions.set('lead', { id: 'cf65f6a1', status: 'idle', transcript: b.transcript });
    await b.look(2 * 60_000);
    expect(b.tries).toEqual([]);
    expect(b.m.queued).toEqual([]);
  });
});

describe('T-226 round 2: in the short wait before its own paste (finding 10)', () => {
  /** The owner's words are due and their try waits in its look at the terminal; `then` happens there. */
  async function inTheWait(then: (r: ReturnType<typeof rig>, id: string) => void) {
    let free!: () => void;
    const gate = new Promise<void>((done) => (free = done));
    let waiting = false;
    const r = rig({ engine: { held: () => ((waiting = true), gate.then(() => false)) } });
    await r.m.send({ to: 'lead', text: 'old words', ifIdle: false, from: null, source: 'messenger:windows' });
    const look = r.look(2 * 60_000, () => waiting);
    await vi.waitFor(() => expect(waiting).toBe(true));
    then(r, r.m.queuedFor('lead')[0].id);
    free();
    await look;
    await r.look(60_000);
    return r;
  }

  it('지금 보내기: goes in once, with the chord', async () => {
    const r = await inTheWait((x, id) => expect(x.m.promote('lead', id)).toMatchObject({ ok: true }));
    expect(r.tries.map((t) => t.now)).toEqual([true]);
  });

  it('an edit: only the new words go in; a cancel: nothing does', async () => {
    const edited = await inTheWait((x, id) => expect(x.m.edit('lead', id, 'new words')).toMatchObject({ ok: true }));
    expect(edited.tries.map((t) => t.text.split('\n')[1])).toEqual(['new words']);
    const gone = await inTheWait((x, id) => expect(x.m.cancel('lead', id)).toMatchObject({ ok: true }));
    expect(gone.tries).toEqual([]);
    expect(gone.m.queued).toEqual([]);
  });

  it('one of a bundle cancelled: the rest go in without it', async () => {
    const r = await inTheWait((x, id) => {
      void x.m.send({ to: 'lead', text: 'second', ifIdle: false, from: null, source: 'messenger:windows' });
      expect(x.m.cancel('lead', id)).toMatchObject({ ok: true });
    });
    expect(r.tries.map((t) => t.text.split('\n').slice(1))).toEqual([['second']]);
  });

  it('an inbox message a start already queued: cancelled or edited, it is not typed in its old form', async () => {
    const r = rig({ answer: () => 'typed' });
    r.sessions.delete('lead');
    for (const text of ['stays', 'old words', 'cancelled words'])
      await r.m.send({ to: 'lead', text, ifIdle: false, from: null, source: 'messenger:windows' });
    r.add(TOOL_RESULT, TURN_END);
    r.sessions.set('lead', { id: 'cf65f6a1', status: 'idle', transcript: r.transcript });
    r.m.deliverInbox('lead');
    const id = (text: string) => r.m.queuedFor('lead').find((q) => q.text === text)!.id;
    expect(r.m.edit('lead', id('old words'), 'new words')).toMatchObject({ ok: true });
    expect(r.m.cancel('lead', id('cancelled words'))).toMatchObject({ ok: true });
    await r.look(10_000);
    expect(r.tries).toHaveLength(1);
    expect(r.tries[0].text).toContain('stays');
    expect(r.tries[0].text).toContain('new words');
    expect(r.tries[0].text).not.toContain('old words');
    expect(r.tries[0].text).not.toContain('cancelled words');
  });
});

describe('T-226 round 2: the press, and what stays of a typed message', () => {
  it('a chord that showed nothing (finding 11): after pressAgainMs the press is offered and possible again, not before', async () => {
    const r = rig();
    await r.typedOnce();
    const [{ id }] = r.m.queuedFor('lead');
    r.m.promote('lead', id);
    await new Promise((done) => setImmediate(done)); // its own look
    expect(r.tries).toHaveLength(2);
    await r.look(MESSENGER_TIMING.pressAgainMs - 2 * STEP_MS);
    r.m.promote('lead', id);
    await new Promise((done) => setImmediate(done)); // its own look
    await r.look(STEP_MS);
    expect(r.m.queuedFor('lead')).toMatchObject([{ typed: true, now: true }]);
    await r.look(STEP_MS);
    expect(r.tries).toHaveLength(2);
    expect(r.m.queuedFor('lead')).toMatchObject([{ typed: true }]);
    expect(r.m.queuedFor('lead')[0].now).toBeUndefined(); // the page offers 지금 보내기 again
    r.m.promote('lead', id);
    await r.look(STEP_MS);
    expect(r.tries.slice(1).map((t) => [t.text, t.now])).toEqual([['', true], ['', true]]);
    expect(r.m.queuedFor('lead')).toMatchObject([{ typed: true, now: true }]);
  });

  it('지금 보내기 on a typed message of an agent that takes no typed input mid-turn: refused, no key', async () => {
    const r = rig({ midTurn: false });
    r.add(TOOL_RESULT, TURN_END);
    r.sessions.set('lead', { id: 'cf65f6a1', status: 'idle', transcript: r.transcript });
    await r.m.send({ to: 'lead', text: 'words', ifIdle: false, from: null, source: 'messenger:windows' });
    r.sessions.set('lead', { id: 'cf65f6a1', status: 'busy', transcript: r.transcript });
    expect(r.m.promote('lead', r.m.queuedFor('lead')[0].id)).toMatchObject({ ok: false, code: 'typing' });
    await r.look(10_000);
    expect(r.tries).toHaveLength(1);
  });

  it('a Lead swap (resync) forgets the unconfirmed pastes it held: the re-read message is looked for by its guard alone', async () => {
    const r = rig();
    const text = await r.typedOnce();
    r.m.resync(['lead']);
    const held = (r.m as unknown as { awaiting: Map<string, Array<{ id: string }>> }).awaiting.get('lead');
    expect(held?.map((w) => w.id)).toEqual([markOf(text)]); // the old entry gone, one read back
    expect(r.m.queuedFor('lead')).toMatchObject([{ text: 'only once', typed: true }]);
  });

  it('a bundle after a restart is named and counted by its first message, though a room notice in it is the older file', async () => {
    const a = rig();
    await a.m.send({
      to: 'lead',
      text: 'room notice',
      ifIdle: false,
      from: 'admin',
      source: 'cli',
      group: { roomId: 'room0001', roomName: 'all', messageId: 'post0001' },
      notice: 'fyi',
    });
    const text = await a.typedOnce();
    expect(text).toContain('room notice');
    a.m.dispose();
    const b = rig({ home: a.home, now: a.now() + 10_000 });
    b.m.start();
    b.add(TOOL_RESULT, TURN_END);
    b.sessions.set('lead', { id: 'cf65f6a1', status: 'idle', transcript: b.transcript });
    await b.look(10_000);
    expect(b.sends().filter((e) => e.type === 'send_lost')).toMatchObject([{ messageId: markOf(text), again: true }]);
  });

  it('a typed `--if-idle` message is not filed to the inbox after ten minutes: Claude holds it', async () => {
    const r = rig();
    r.add(TOOL_RESULT, TURN_END);
    r.sessions.set('lead', { id: 'cf65f6a1', status: 'idle', transcript: r.transcript });
    await r.m.send({ to: 'lead', text: 'if idle', ifIdle: true, from: null, source: 'cli' });
    expect(r.tries).toHaveLength(1);
    r.add(PROMPT, TOOL_CALL); // a turn of its own began just before our Enter
    r.sessions.set('lead', { id: 'cf65f6a1', status: 'busy', transcript: r.transcript });
    await r.look(12 * 60_000);
    expect(r.inbox()).toEqual([]);
    expect(r.m.queued.map((q) => q.text)).toEqual(['if idle']);
  });

  it('one look without a session (its file caught half written): a typed message is not filed to the inbox', async () => {
    const r = rig();
    await r.typedOnce();
    r.sessions.delete('lead');
    await r.look(STEP_MS);
    r.sessions.set('lead', { id: 'cf65f6a1', status: 'busy', transcript: r.transcript });
    await r.look(30_000);
    expect(r.inbox()).toEqual([]);
    expect(r.m.queuedFor('lead')).toMatchObject([{ text: 'only once', typed: true }]);
    expect(r.tries).toHaveLength(1);
  });

  it('a room notice that came after a paste left in the box does not join its retry', async () => {
    let n = 0;
    const r = rig({ answer: () => (++n === 1 ? 'inputBusy' : 'unconfirmed') });
    const first = await r.typedOnce('first');
    await r.m.send({
      to: 'lead',
      text: 'room notice',
      ifIdle: false,
      from: 'admin',
      source: 'cli',
      group: { roomId: 'room0001', roomName: 'all', messageId: 'post0001' },
      notice: 'fyi',
    });
    await r.look(2 * 60_000, () => r.tries.length > 1);
    expect(r.tries[1].text).toBe(first);
  });

  it('a room notice of a paste lost twice rides with the next words', async () => {
    const r = rig();
    await r.m.send({
      to: 'lead',
      text: 'room notice',
      ifIdle: false,
      from: 'admin',
      source: 'cli',
      group: { roomId: 'room0001', roomName: 'all', messageId: 'post0001' },
      notice: 'fyi',
    });
    await r.typedOnce('lost words');
    r.add(TOOL_RESULT, TURN_END);
    r.sessions.set('lead', { id: 'cf65f6a1', status: 'idle', transcript: r.transcript });
    await r.look(2 * 60_000);
    expect(r.m.queuedFor('lead')).toMatchObject([{ text: 'lost words', failed: true }]);
    const before = r.tries.length;
    await r.m.send({ to: 'lead', text: 'next words', ifIdle: false, from: null, source: 'messenger:windows' });
    await r.look(10_000);
    expect(r.tries[before].text).toContain('next words');
    expect(r.tries[before].text).toContain('room notice');
  });
});

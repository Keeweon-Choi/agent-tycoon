/**
 * T-226 review (adversarial, 12-03): what messengerLongTurn.test.ts leaves out, through the provider's
 * own delivery (engine.deliver: the claude-pty path). Only the owner's direct words get the bound;
 * a due message goes with Enter (no `now`: Claude Code queues it, the turn goes on); a paste Claude
 * still holds unconfirmed survives a daemon restart without a second paste.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { OWNER_BUSY_MS } from '../../../../core/src/constants.js';
import { removeTestHome } from '../testHome.js';
import { EngineEvents, eventsPath } from './events.js';
import type { MessengerEngine, SessionInfo, TypeResult } from './messenger.js';
import { Messenger, readdressFiles } from './messenger.js';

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
/** The prompt Claude Code writes for a paste it took (a user record carrying the paste). */
const userRecord = (text: string) =>
  JSON.stringify({ type: 'user', message: { role: 'user', content: text } });
const markOf = (text: string) => /⟨m:([a-z2-7]{8})⟩/.exec(text)?.[1];

let cleanup: Array<() => void> = [];
afterEach(() => {
  for (const c of cleanup.reverse()) c();
  cleanup = [];
});

type Try = { text: string; at: number; now?: boolean };

/** A Lead `lead` in one long turn. Deliveries go through engine.deliver (the claude-pty path), whose
 *  answer `answer` decides; `home` given: a second daemon over the same folders (a restart).
 *  `midTurn` false: a provider that takes no typed input mid-turn (Codex, ACP). */
function rig(
  o: {
    answer?: (t: Try) => TypeResult;
    engine?: Partial<MessengerEngine>;
    home?: string;
    now?: number;
    midTurn?: boolean;
  } = {},
) {
  const home = o.home ?? fs.mkdtempSync(path.join(os.tmpdir(), 'agty-t226r-'));
  const transcript = path.join(home, 't.jsonl');
  if (!o.home) fs.writeFileSync(transcript, `${PROMPT}\n${TOOL_CALL}\n`);
  let now = o.now ?? Date.parse('2026-12-03T01:05:22+09:00');
  const sessions = new Map<string, SessionInfo>([
    ['lead', { id: 'cf65f6a1', status: 'busy', transcript }],
  ]);
  const tries: Try[] = [];
  const events = new EngineEvents(eventsPath(home));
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
        return Promise.resolve(o.answer?.(t) ?? 'typed');
      },
      ...o.engine,
    },
    typist: { type: () => Promise.resolve('failed') },
    events,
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
    async work(ms: number, until?: () => boolean) {
      const end = now + ms;
      while (now < end && !until?.()) {
        now += STEP_MS;
        if (now % 30_000 < STEP_MS) fs.appendFileSync(transcript, `${TOOL_RESULT}\n${TOOL_CALL}\n`);
        await m.tick();
      }
    },
    /** Claude takes that queued paste at its next step (it writes the prompt); the turn goes on. */
    take(text: string) {
      fs.appendFileSync(transcript, `${userRecord(text)}\n${TOOL_CALL}\n`);
    },
    /** The turn ends; `took`: Claude takes that queued paste as its next prompt first. */
    async endTurn(took?: string) {
      fs.appendFileSync(
        transcript,
        `${TOOL_RESULT}\n${TURN_END}\n${took ? `${userRecord(took)}\n` : ''}`,
      );
      sessions.set('lead', { id: 'cf65f6a1', status: took ? 'busy' : 'idle', transcript });
      for (let i = 0; i < 6; i++) {
        now += STEP_MS;
        await m.tick();
      }
    },
    events: () =>
      fs.existsSync(eventsPath(home))
        ? fs
            .readFileSync(eventsPath(home), 'utf-8')
            .split('\n')
            .filter(Boolean)
            .map((l) => JSON.parse(l) as Record<string, unknown>)
        : [],
    queueFiles: () =>
      fs.existsSync(m.queueDir)
        ? fs
            .readdirSync(m.queueDir)
            .filter((n) => n.endsWith('.json'))
            .map(
              (n) =>
                JSON.parse(fs.readFileSync(path.join(m.queueDir, n), 'utf-8')) as Record<
                  string,
                  unknown
                >,
            )
        : [],
  };
}

const owner = (text: string, extra: Record<string, unknown> = {}) => ({
  to: 'lead',
  text,
  ifIdle: false,
  from: null,
  source: 'messenger:windows',
  ...extra,
});
const ROOM = { roomId: 'room0001', roomName: 'all', messageId: 'post0001' };

describe('T-226 review: who may go in mid-turn', () => {
  it("the owner's own tagged room post (from null) waits for the turn's end like every room post", async () => {
    const r = rig();
    await r.m.send(owner('@lead look at this', { group: ROOM }));
    await r.work(10 * 60_000);
    expect(r.tries).toEqual([]);
  });

  it("the owner's `agty send --if-idle` from a terminal (from null, source cli) never goes in mid-turn", async () => {
    const r = rig();
    await r.m.send({ to: 'lead', text: 'only if idle', ifIdle: true, from: null, source: 'cli' });
    await r.work(5 * 60_000);
    expect(r.tries).toEqual([]);
  });

  it('his room post and his --if-idle message never ride in the paste of his direct words', async () => {
    const r = rig();
    await r.m.send(owner('direct one'));
    await r.m.send(owner('@lead in the room', { group: ROOM }));
    await r.m.send({ to: 'lead', text: 'only if idle', ifIdle: true, from: null, source: 'cli' });
    await r.m.send(owner('direct two'));
    await r.work(2 * 60_000, () => r.tries.length > 0);
    expect(r.tries).toHaveLength(1);
    expect(r.tries[0].text).toContain('direct one');
    expect(r.tries[0].text).toContain('direct two');
    expect(r.tries[0].text).not.toContain('in the room');
    expect(r.tries[0].text).not.toContain('only if idle');
    expect(r.m.queued.map((q) => q.text)).toEqual(['@lead in the room', 'only if idle']);
  });

  it('a Codex Worker (busy while a run goes, no typed input mid-turn): a room post and a direct message, no tries, no false send_stuck', async () => {
    const r = rig({ answer: () => 'notReady', midTurn: false });
    await r.m.send(owner('@lead look', { group: ROOM }));
    await r.m.send(owner('direct words'));
    await r.work(30 * 60_000);
    expect(r.events().filter((e) => e.type === 'send_stuck')).toEqual([]);
    expect(r.tries).toEqual([]);
  });

  it("the bundle stops at the owner's command: neither it nor his words after it go into the working session", async () => {
    const r = rig();
    await r.m.send(owner('first'));
    await r.work(10_000);
    await r.m.send(owner('/compact', { raw: true }));
    await r.work(10_000);
    await r.m.send(owner('after'));
    await r.work(10 * 60_000);
    expect(r.tries).toHaveLength(1);
    expect(r.tries[0].text).not.toContain('/compact');
    expect(r.tries[0].text).not.toContain('after');
    expect(r.m.queued.map((q) => q.text)).toEqual(['/compact', 'after']);
  });

  it('a due message goes to the provider without now (Enter: Claude Code queues it, the turn goes on); 지금 보내기 alone carries now', async () => {
    const r = rig();
    await r.m.send(owner('when you are done, this too'));
    await r.work(2 * 60_000, () => r.tries.length > 0);
    expect(r.tries.map((t) => t.now)).toEqual([undefined]);
    await r.m.send(owner('stop that now'));
    const id = r.m.queuedFor('lead').find((q) => q.text === 'stop that now')!.id;
    expect(r.m.promote('lead', id)).toMatchObject({ ok: true });
    await r.work(10_000, () => r.tries.length > 1);
    expect(r.tries.map((t) => t.now)).toEqual([undefined, true]);
  });
});

describe('T-226 review: an unconfirmed paste', () => {
  it('the turn ends and Claude takes the queued paste: delivered once, never typed again', async () => {
    const r = rig({ answer: () => 'unconfirmed' });
    await r.m.send(owner('first'));
    await r.work(2 * 60_000, () => r.tries.length > 0);
    expect(r.tries).toHaveLength(1);
    await r.work(5 * 60_000);
    expect(r.tries).toHaveLength(1); // nothing else while it waits for its mark
    await r.endTurn(r.tries[0].text);
    await r.work(60_000);
    expect(r.tries).toHaveLength(1);
    expect(r.m.queued).toEqual([]);
    expect(r.events().filter((e) => e.type === 'send_lost' || e.type === 'send_stuck')).toEqual([]);
  });

  it('a second owner message waits behind an unconfirmed paste however long its step takes, then goes in', async () => {
    const r = rig({ answer: () => 'unconfirmed' });
    await r.m.send(owner('first'));
    await r.work(2 * 60_000, () => r.tries.length > 0);
    await r.m.send(owner('second'));
    await r.work(15 * 60_000);
    expect(r.tries).toHaveLength(1);
    r.take(r.tries[0].text);
    await r.work(10_000);
    expect(r.tries.map((t) => t.text.split('\n')[1])).toEqual(['first', 'second']);
  });

  it('25 minutes of one tool call, then the mark: waiting with its file and guard until then, confirmed once', async () => {
    const r = rig({ answer: () => 'unconfirmed' });
    await r.m.send(owner('first'));
    await r.work(25 * 60_000);
    expect(r.tries).toHaveLength(1);
    expect(r.queueFiles().map((f) => !!f.awaiting)).toEqual([true]);
    expect(r.m.queuedFor('lead')).toMatchObject([{ text: 'first', typed: true }]);
    r.take(r.tries[0].text);
    await r.work(10_000);
    expect(r.tries).toHaveLength(1);
    expect(r.queueFiles()).toEqual([]);
    expect(r.m.queuedFor('lead')).toEqual([]);
  });

  it('25 minutes, then the session dies: gone, its words wait in the inbox; run anew (idle), typed once more', async () => {
    const r = rig({ answer: () => 'unconfirmed' });
    await r.m.send(owner('first'));
    await r.work(25 * 60_000);
    r.sessions.delete('lead');
    await r.work(10_000);
    const dir = path.join(r.m.inboxDir, 'lead');
    const [md] = fs.readdirSync(dir).filter((n) => n.endsWith('.md'));
    expect(fs.readFileSync(path.join(dir, md), 'utf-8')).toContain('first');
    expect(r.queueFiles()).toEqual([]);

    const b = rig({ answer: () => 'unconfirmed' });
    await b.m.send(owner('second'));
    await b.work(25 * 60_000);
    const fresh = path.join(b.home, 'fresh.jsonl');
    fs.writeFileSync(fresh, `${PROMPT}\n${TURN_END}\n`);
    b.sessions.set('lead', { id: 'dd0e1f22', status: 'idle', transcript: fresh });
    await b.work(60_000);
    expect(b.tries.map((t) => markOf(t.text))).toEqual([
      markOf(b.tries[0].text),
      markOf(b.tries[0].text),
    ]);
  });

  it('no status at all: nothing can be read, so ten minutes make it delivered, as before', async () => {
    const r = rig({ answer: () => 'unconfirmed' });
    await r.m.send(owner('first'));
    await r.work(2 * 60_000, () => r.tries.length > 0);
    r.sessions.set('lead', { id: 'cf65f6a1', transcript: r.transcript });
    await r.work(9 * 60_000);
    expect(r.queueFiles()).toHaveLength(1);
    await r.work(2 * 60_000);
    expect(r.queueFiles()).toEqual([]);
    expect(r.tries).toHaveLength(1);
  });

  it('지금 보내기 on another message goes past the unconfirmed paste at once; both are confirmed by their own marks', async () => {
    const r = rig({ answer: () => 'unconfirmed' });
    await r.m.send(owner('first'));
    await r.work(2 * 60_000, () => r.tries.length > 0);
    await r.m.send(owner('urgent'));
    const at = r.now();
    r.m.promote('lead', r.m.queuedFor('lead').find((q) => q.text === 'urgent')!.id);
    await vi.waitFor(() => expect(r.tries).toHaveLength(2)); // at the press, no look waited for
    expect(r.tries[1]).toMatchObject({ now: true, at });
    expect(r.tries[1].text).toContain('urgent');
    expect(r.tries[1].text).not.toContain('first');
    await r.work(5 * 60_000);
    expect(r.tries).toHaveLength(2);
    r.take(r.tries[1].text);
    await r.work(10_000);
    expect(r.m.queued.map((q) => q.text)).toEqual(['first']); // each waits for its own mark
    r.take(r.tries[0].text);
    await r.work(10_000);
    expect(r.m.queued).toEqual([]);
    expect(r.tries).toHaveLength(2);
  });

  it('the turn ends without the mark twice: the whole bundle waits as failed, never a third paste', async () => {
    const r = rig({ answer: () => 'unconfirmed' });
    await r.m.send(owner('first'));
    await r.work(20_000);
    await r.m.send(owner('second'));
    await r.work(2 * 60_000, () => r.tries.length > 0);
    expect(r.tries).toHaveLength(1);
    await r.endTurn(); // idle, no prompt with its mark: lost, tried once more
    await r.work(2 * 60_000);
    expect(r.tries).toHaveLength(2);
    r.sessions.set('lead', { id: 'cf65f6a1', status: 'busy', transcript: r.transcript });
    fs.appendFileSync(r.transcript, `${PROMPT}\n${TOOL_CALL}\n`);
    await r.work(60_000);
    await r.endTurn();
    await r.work(10 * 60_000);
    expect(r.tries).toHaveLength(2);
    expect(r.m.queuedFor('lead').map((q) => [q.text, q.failed])).toEqual([
      ['first', true],
      ['second', true],
    ]);
    expect(r.queueFiles().filter((f) => f.awaiting)).toEqual([]); // the restart guard went with the loss
  });
});

describe('T-226: a daemon restart while Claude still holds the paste', () => {
  /** Daemon a types the owner's words into the working session; Claude holds them (unconfirmed);
   *  daemon a stops and daemon b starts over the same folders 10 s later. */
  async function restarted(answer: () => TypeResult = () => 'unconfirmed') {
    const a = rig({ answer: () => 'unconfirmed' });
    await a.m.send(owner('only once'));
    await a.work(2 * 60_000, () => a.tries.length > 0);
    const text = a.tries[0].text;
    const id = markOf(text)!;
    expect(a.queueFiles().map((f) => (f.awaiting as { id?: string } | undefined)?.id)).toEqual([
      id,
    ]);
    a.m.dispose();
    const b = rig({ home: a.home, now: a.now() + 10_000, answer });
    b.m.start();
    return { a, b, text, id };
  }

  it('the turn goes on: not typed again; Claude takes it at its next step: confirmed, gone from the queue', async () => {
    const { b, text, id } = await restarted();
    await b.work(5 * 60_000);
    expect(b.tries.filter((t) => markOf(t.text) === id)).toEqual([]);
    expect(b.m.queued.map((q) => q.text)).toEqual(['only once']);
    b.take(text);
    await b.work(10_000);
    expect(b.tries).toEqual([]);
    expect(b.m.queued).toEqual([]);
    expect(b.events().filter((e) => e.type === 'send_lost')).toEqual([]);
  });

  it('the turn ends without it: typed once more (as a lost paste), not lost', async () => {
    const { b, id } = await restarted(() => 'typed');
    await b.work(60_000);
    expect(b.tries).toEqual([]);
    await b.endTurn();
    await b.work(2 * 60_000);
    expect(b.tries.map((t) => markOf(t.text))).toEqual([id]);
    expect(b.m.queued).toEqual([]);
    expect(b.events().filter((e) => e.type === 'send_lost')).toMatchObject([
      { messageId: id, again: true },
    ]);
  });

  it('the session died meanwhile and runs anew (another transcript, idle): falls back as a lost paste, typed once more', async () => {
    const { b, id } = await restarted(() => 'typed');
    const fresh = path.join(b.home, 'fresh.jsonl');
    fs.writeFileSync(fresh, `${PROMPT}\n${TURN_END}\n`);
    b.sessions.set('lead', { id: 'dd0e1f22', status: 'idle', transcript: fresh });
    await b.work(2 * 60_000);
    expect(b.tries.map((t) => markOf(t.text))).toEqual([id]);
    expect(b.events().filter((e) => e.type === 'send_lost')).toMatchObject([
      { messageId: id, again: true },
    ]);
  });

  it('the session is gone: it waits in the inbox for its next start, never typed', async () => {
    const { b } = await restarted(() => 'typed');
    b.sessions.delete('lead');
    await b.work(10_000);
    expect(b.tries).toEqual([]);
    expect(b.m.queued).toEqual([]);
    expect(
      fs.readdirSync(path.join(b.m.inboxDir, 'lead')).filter((n) => n.endsWith('.md')),
    ).toHaveLength(1);
  });

  it('the daemon stops between the paste and its verdict: the guard is on disk already, not typed again', async () => {
    const a = rig({ engine: { deliver: () => new Promise<TypeResult>(() => undefined) } });
    await a.m.send(owner('only once'));
    for (let i = 0; i < 40; i++) void a.work(STEP_MS);
    await vi.waitFor(() => expect(a.queueFiles()[0]?.awaiting).toBeTruthy());
    a.m.dispose();
    const b = rig({ home: a.home, now: a.now() + 10_000 });
    b.m.start();
    await b.work(3 * 60_000);
    expect(b.tries).toEqual([]);
  });

  it('a try that put nothing in leaves no guard, also when the daemon re-reads its queue meanwhile: typed at the next look, no false loss', async () => {
    let n = 0;
    const r: ReturnType<typeof rig> = rig({
      answer: () => {
        (r.m as unknown as { loadQueue(): void }).loadQueue(); // the watcher sees our own write
        return ++n === 1 ? 'notReady' : 'typed';
      },
    });
    await r.m.send(owner('words'));
    await r.work(3 * 60_000, () => r.tries.length > 0);
    expect(r.queueFiles().map((f) => f.awaiting)).toEqual([undefined]);
    await r.work(60_000);
    expect(r.tries).toHaveLength(2);
    expect(r.m.queued).toEqual([]);
    expect(r.events().filter((e) => e.type === 'send_lost')).toEqual([]);
  });

  it('지금 보내기 pressed (twice) on words Claude already holds: the chord alone, once, nothing pasted; confirmed once', async () => {
    const r = rig({ answer: () => 'unconfirmed' });
    await r.m.send(owner('only once'));
    await r.work(2 * 60_000, () => r.tries.length > 0);
    const [q] = r.m.queuedFor('lead');
    expect(r.m.promote('lead', q.id)).toMatchObject({ ok: true });
    expect(r.m.promote('lead', q.id)).toMatchObject({ ok: true });
    await r.work(20_000);
    r.m.promote('lead', q.id);
    await r.work(4_000);
    expect(r.tries.slice(1)).toMatchObject([{ text: '', now: true }]);
    expect(r.m.queuedFor('lead')).toMatchObject([{ text: 'only once', typed: true, now: true }]);
    r.take(r.tries[0].text);
    await r.work(10_000);
    expect(r.tries).toHaveLength(2);
    expect(r.m.queued).toEqual([]);
  });

  it('지금 보내기 on held words: its box busy, pressed at a later look; the session just idle, no key at all', async () => {
    let n = 0;
    const r = rig({ answer: (t) => (t.text === '' && ++n === 1 ? 'inputBusy' : 'unconfirmed') });
    await r.m.send(owner('only once'));
    await r.work(2 * 60_000, () => r.tries.length > 0);
    r.m.promote('lead', r.m.queuedFor('lead')[0].id);
    await r.work(10_000);
    expect(r.tries.slice(1).map((t) => t.text)).toEqual(['', '']);

    const b = rig({ answer: () => 'unconfirmed' });
    await b.m.send(owner('only once'));
    await b.work(2 * 60_000, () => b.tries.length > 0);
    fs.appendFileSync(b.transcript, `${TOOL_RESULT}\n${TURN_END}\n`);
    b.sessions.set('lead', { id: 'cf65f6a1', status: 'idle', transcript: b.transcript });
    b.m.promote('lead', b.m.queuedFor('lead')[0].id);
    await b.work(2_000);
    expect(b.tries).toHaveLength(1);
  });

  it('a typed, unconfirmed message cannot be held, edited or cancelled: its file, its guard and its paste stay', async () => {
    const r = rig({ answer: () => 'unconfirmed' });
    await r.m.send(owner('only once'));
    await r.work(2 * 60_000, () => r.tries.length > 0);
    const [q] = r.m.queuedFor('lead');
    expect(r.m.hold('lead', q.id, true)).toBe(false);
    expect(r.m.edit('lead', q.id, 'other')).toMatchObject({ ok: false, code: 'typing' });
    expect(r.m.cancel('lead', q.id)).toMatchObject({ ok: false, code: 'typing' });
    expect(r.queueFiles()).toMatchObject([
      { text: 'only once', awaiting: { id: markOf(r.tries[0].text) } },
    ]);
  });

  it('a crash left two awaiting ids (and a held item with one): both looked for on their own, the held one free of it', async () => {
    const a = rig({ answer: () => 'unconfirmed' });
    await a.m.send(owner('first'));
    await a.work(2 * 60_000, () => a.tries.length > 0);
    await a.m.send(owner('urgent'));
    a.m.promote('lead', a.m.queuedFor('lead').find((q) => q.text === 'urgent')!.id);
    await a.work(10_000, () => a.tries.length > 1);
    await vi.waitFor(() => expect(a.queueFiles().filter((f) => f.awaiting)).toHaveLength(2));
    a.m.dispose();
    const created = a.now();
    fs.writeFileSync(
      path.join(a.m.queueDir, `${created}-heldone.json`),
      JSON.stringify({
        v: 1,
        to: 'lead',
        text: 'held one',
        from: null,
        source: 'messenger:windows',
        ifIdle: false,
        created,
        messageId: 'abcdefgh',
        held: true,
        awaiting: { id: 'abcdefgh', since: created },
      }),
    );
    const b = rig({ home: a.home, now: a.now() + 10_000 });
    b.m.start();
    expect(b.queueFiles().find((f) => f.text === 'held one')?.awaiting).toBeUndefined();
    await b.work(5 * 60_000);
    expect(b.tries).toEqual([]);
    b.take(a.tries[1].text); // the second is confirmed though the first is not
    await b.work(10_000);
    expect(b.m.queued.map((q) => q.text)).toEqual(['first', 'held one']);
    await b.endTurn(); // and the first is typed again once the turn ended without it
    await b.work(2 * 60_000);
    expect(b.tries.map((t) => markOf(t.text))).toEqual([markOf(a.tries[0].text)]);
    expect(b.m.hold('lead', b.m.queuedFor('lead')[0].id, false)).toBe(true); // the held one is free to go
  });

  it('a Lead swap takes a typed, unconfirmed message along without its guard: typed to the new session', async () => {
    const r = rig({ answer: (t) => (r.tries.length > 1 && t ? 'typed' : 'unconfirmed') });
    await r.m.send(owner('only once'));
    await r.work(2 * 60_000, () => r.tries.length > 0);
    readdressFiles(r.home, 'lead', 'admin', r.now() + 1);
    expect(r.queueFiles()).toMatchObject([{ to: 'admin' }]);
    expect(r.queueFiles()[0].awaiting).toBeUndefined();
    const fresh = path.join(r.home, 'fresh.jsonl');
    fs.writeFileSync(fresh, `${PROMPT}\n${TURN_END}\n`);
    r.sessions.set('admin', { id: 'dd0e1f22', status: 'idle', transcript: fresh });
    r.m.resync(['lead', 'admin']);
    expect(r.m.queuedFor('lead')).toEqual([]);
    await r.work(10_000);
    expect(r.tries).toHaveLength(2);
    expect(r.m.queued).toEqual([]);
  });

  it('지금 보내기 the same: its unconfirmed cut-in is not typed again after a restart, and confirmed by its mark', async () => {
    const a = rig({ answer: () => 'unconfirmed' });
    await a.m.send(owner('stop that now'));
    const [q] = a.m.queuedFor('lead');
    expect(a.m.promote('lead', q.id)).toMatchObject({ ok: true });
    await a.work(10_000, () => a.tries.length > 0);
    expect(a.tries.map((t) => t.now)).toEqual([true]);
    const text = a.tries[0].text;
    a.m.dispose();
    const b = rig({ home: a.home, now: a.now() + 10_000 });
    b.m.start();
    await b.work(3 * 60_000);
    expect(b.tries).toEqual([]);
    b.take(text);
    await b.work(10_000);
    expect(b.tries).toEqual([]);
    expect(b.m.queued).toEqual([]);
  });
});

describe('T-226 with T-230: an agent just started, busy with its first turn', () => {
  it("the owner's words past the bound: each look inside the start grace, then the usual pause; in once, never twice", async () => {
    const start = Date.parse('2026-12-03T01:05:22+09:00');
    const readyAt = start + 100_000; // not ready for input until well past the grace
    const r = rig({ answer: (t) => (t.at < readyAt ? 'notReady' : 'unconfirmed') });
    await r.m.send(owner('first words'));
    await r.work(50_000);
    r.m.deliverInbox('lead'); // its start hook, 10 s before the words are due
    const graceEnd = r.now() + 30_000;
    await r.work(5 * 60_000, () => r.tries.some((t) => t.at >= readyAt));
    const inside = r.tries.filter((t) => t.at < graceEnd);
    const beyond = r.tries.filter((t) => t.at >= graceEnd);
    expect(inside.length).toBeGreaterThan(5); // every look
    expect(beyond.map((t) => t.at - graceEnd)).toEqual([0, 30_000]); // one miss, its pause, in
    expect(r.tries.every((t) => !t.now)).toBe(true);
    await r.work(60_000);
    r.take(r.tries.at(-1)!.text);
    await r.work(60_000);
    expect(r.tries.filter((t) => t.at >= readyAt)).toHaveLength(1);
    expect(r.m.queued).toEqual([]);
    expect(r.events().filter((e) => e.type === 'send_stuck' || e.type === 'send_lost')).toEqual([]);
  });
});

describe('T-226 review: the label', () => {
  it('pin (label 보통): misses stretch a due message well past the minute (retry pause up to 4 × retryMs)', async () => {
    let n = 0;
    const r = rig({ answer: () => (++n <= 3 ? 'failed' : 'typed') });
    const sent = r.now();
    await r.m.send(owner('words'));
    await r.work(10 * 60_000, () => n > 3);
    // 1 min, then 30 s, 60 s and 120 s pauses: in at about 4.5 min.
    expect(r.tries.at(-1)!.at - sent).toBeGreaterThanOrEqual(
      OWNER_BUSY_MS + 30_000 + 60_000 + 120_000,
    );
  });
});

describe('T-226 review: the idle path', () => {
  it('decided: an idle agent with two owner messages older than the bound gets them in one paste', async () => {
    const r = rig();
    // Written while the daemon was off two minutes ago (agty send writes the same queue files).
    fs.mkdirSync(r.m.queueDir, { recursive: true });
    const created = r.now() - 2 * 60_000;
    for (const [i, text] of ['one', 'two'].entries())
      fs.writeFileSync(
        path.join(r.m.queueDir, `${created + i}-aaaaa${i}.json`),
        JSON.stringify({
          v: 1,
          to: 'lead',
          text,
          from: null,
          source: 'messenger:windows',
          ifIdle: false,
          created: created + i,
          messageId: `abcdefg${i + 2}`,
        }),
      );
    fs.appendFileSync(r.transcript, `${TOOL_RESULT}\n${TURN_END}\n`);
    r.sessions.set('lead', { id: 'cf65f6a1', status: 'idle', transcript: r.transcript });
    r.m.start();
    await r.work(10_000);
    expect(r.tries.length).toBe(1);
  });
});

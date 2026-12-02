/**
 * T-226 (12-03 01:05–01:53): the owner's messenger messages to a Lead in one unbroken two-hour turn
 * waited for that turn's end, an untagged room 공지 waiting beside them, until the owner pressed
 * 지금 보내기. Now the owner's direct words wait OWNER_BUSY_MS, then go in while the session works, with
 * a plain Enter (queue: Claude Code queues them; only 지금 보내기 presses chat:sendNow); agent
 * messages, engine notices and room posts still wait for the turn's end.
 * A fake clock: each tick is one look of the messenger (it looks every 2 s in the daemon).
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ROOM_NOTICE_LINE } from '../../../../core/src/agent-tycoon/serverText.js';
import { OWNER_BUSY_MS } from '../../../../core/src/constants.js';
import { removeTestHome } from '../testHome.js';
import { EngineEvents, eventsPath } from './events.js';
import type { MessengerEngine, SessionInfo, TypeOptions, TypeResult } from './messenger.js';
import { Messenger } from './messenger.js';

const STEP_MS = 2_000;
const PROMPT = JSON.stringify({ type: 'user', message: { role: 'user', content: 'go' } });
const TOOL_CALL = JSON.stringify({
  type: 'assistant',
  timestamp: '2026-12-02T14:54:50Z',
  message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: {} }] },
});
const TOOL_RESULT = JSON.stringify({
  type: 'user',
  message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] },
});
const TURN_END = JSON.stringify({ type: 'system', subtype: 'turn_duration', durationMs: 1234 });
const ROOM = { roomId: 'room0001', roomName: 'all', messageId: 'post0001' };

let cleanup: Array<() => void> = [];
afterEach(() => {
  for (const c of cleanup.reverse()) c();
  cleanup = [];
});

/** A Lead `lead` in one turn that goes on (status busy, its transcript open on a tool call).
 *  `midTurn`: its provider takes typed input mid-turn (a Claude session; ACP and Codex do not). */
function rig(engine: Partial<MessengerEngine> = {}, midTurn = true) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agty-t226-'));
  const transcript = path.join(home, 't.jsonl');
  fs.writeFileSync(transcript, `${PROMPT}\n${TOOL_CALL}\n`);
  let now = Date.parse('2026-12-03T00:41:56+09:00');
  const sessions = new Map<string, SessionInfo>([
    ['lead', { id: 'cf65f6a1', status: 'busy', transcript }],
  ]);
  const typed: Array<{ text: string; whileWorking?: boolean; queue?: boolean; at: number }> = [];
  const events = new EngineEvents(eventsPath(home));
  const m = new Messenger({
    home,
    engine: {
      names: () => ['lead', 'admin'],
      sessionOf: (n) => sessions.get(n) ?? null,
      renewing: () => false,
      held: () => Promise.resolve(false),
      ...engine,
    },
    typist: {
      type: (_id, text, o?: TypeOptions) => {
        typed.push({
          text,
          ...(o?.whileWorking && { whileWorking: true }),
          ...(o?.queue && { queue: true }),
          at: now,
        });
        o?.onTyped?.();
        return Promise.resolve('typed');
      },
    },
    events,
    midTurnInput: () => midTurn,
    timing: { tickMs: 60 * 60_000, retryMs: 30_000 }, // every look is the test's own tick
    now: () => now,
    log: () => undefined,
  });
  cleanup.push(() => {
    m.dispose();
    removeTestHome(home);
  });
  return {
    m,
    typed,
    sessions,
    home,
    at: (iso: string) => (now = Date.parse(iso)),
    now: () => now,
    /** The turn goes on for `ms`: a tool call every 30 s, a look every 2 s. */
    async work(ms: number, until?: () => boolean) {
      const end = now + ms;
      while (now < end && !until?.()) {
        now += STEP_MS;
        if (now % 30_000 < STEP_MS) fs.appendFileSync(transcript, `${TOOL_RESULT}\n${TOOL_CALL}\n`);
        await m.tick();
      }
    },
    async endTurn() {
      fs.appendFileSync(transcript, `${TOOL_RESULT}\n${TURN_END}\n`);
      sessions.set('lead', { id: 'cf65f6a1', status: 'idle', transcript });
      for (let i = 0; i < 4; i++) {
        now += STEP_MS;
        await m.tick();
      }
    },
    events: () =>
      fs
        .readFileSync(eventsPath(home), 'utf-8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l) as Record<string, unknown>),
  };
}

const files = (dir: string) =>
  fs
    .readdirSync(dir)
    .filter((n) => n.endsWith('.json'))
    .map((n) => JSON.parse(fs.readFileSync(path.join(dir, n), 'utf-8')) as Record<string, unknown>);
const owner = (text: string) => ({
  to: 'lead',
  text,
  ifIdle: false,
  from: null,
  source: 'messenger:windows',
});
/** The messages a paste holds, by their bodies (a header line, then the body). */
const bodies = (text: string) =>
  text
    .split(`\n\n${ROOM_NOTICE_LINE}`)[0]
    .split('\n\n')
    .map((part) => part.split('\n').slice(1).join('\n'));

describe("T-226: the owner's words reach a Lead whose turn goes on within OWNER_BUSY_MS", () => {
  it("the 12-03 night: a room 공지 waiting, then the owner's message: in within the bound, the 공지 riding after it", async () => {
    const r = rig();
    // 00:41:56 an untagged room post: a 공지 for the Lead; it never starts a paste itself.
    await r.m.send({
      to: 'lead',
      text: 'room notice',
      ifIdle: false,
      from: 'admin',
      source: 'cli',
      group: ROOM,
      notice: 'fyi',
    });
    await r.work(10 * 60_000);
    expect(r.typed).toEqual([]);
    r.at('2026-12-03T01:05:22+09:00');
    const sent = r.now();
    expect(await r.m.send(owner('owner one'))).toMatchObject({ ok: true, delivered: 'queued' });
    await r.work(2 * 60 * 60_000, () => r.typed.length > 0);
    expect(r.typed).toHaveLength(1);
    expect(bodies(r.typed[0].text)).toEqual(['owner one']);
    expect(r.typed[0].whileWorking).toBe(true); // into the working session
    expect(r.typed[0].queue).toBe(true); // with Enter: queued
    expect(r.typed[0].at - sent).toBeGreaterThanOrEqual(OWNER_BUSY_MS); // not before the bound
    expect(r.typed[0].at - sent).toBeLessThanOrEqual(OWNER_BUSY_MS + STEP_MS); // and at its first look past it
    expect(r.typed[0].text).toContain(`${ROOM_NOTICE_LINE}\n`);
    expect(r.typed[0].text.indexOf('owner one')).toBeLessThan(
      r.typed[0].text.indexOf('room notice'),
    );
    expect(r.m.queued).toEqual([]);
  });

  it('two owner messages written three minutes apart (01:05, 01:08): each goes in within the bound of its own writing', async () => {
    const r = rig();
    r.at('2026-12-03T01:05:22+09:00');
    await r.m.send(owner('first'));
    await r.work(3 * 60_000);
    await r.m.send(owner('second')); // 01:08:22
    await r.work(3 * 60_000);
    expect(r.typed.map((t) => [bodies(t.text), t.whileWorking, t.queue])).toEqual([
      [['first'], true, true],
      [['second'], true, true],
    ]);
    expect(r.typed.map((t) => new Date(t.at).toISOString())).toEqual([
      '2026-12-02T16:06:22.000Z', // 01:06:22: the look one minute after 01:05:22
      '2026-12-02T16:09:22.000Z', // 01:09:22: one minute after 01:08:22
    ]);
  });

  it("the owner's messages waiting when the oldest is due go in one paste, in the order written", async () => {
    const r = rig();
    r.at('2026-12-03T01:05:22+09:00');
    await r.m.send(owner('first'));
    await r.work(40_000);
    await r.m.send(owner('second'));
    await r.m.send({ to: 'lead', text: 'peer words', ifIdle: false, from: 'admin', source: 'cli' }); // not the owner's
    await r.work(10_000);
    await r.m.send(owner('third'));
    await r.work(60_000, () => r.typed.length > 0);
    expect(r.typed).toHaveLength(1);
    expect(bodies(r.typed[0].text)).toEqual(['first', 'second', 'third']);
    expect(r.typed[0].whileWorking).toBe(true);
    expect(r.m.queued.map((q) => q.text)).toEqual(['peer words']); // still waits for the turn's end
  });

  it("an agent's message, an engine notice and a tagged room post still wait the whole two-hour turn", async () => {
    const r = rig();
    await r.m.send({ to: 'lead', text: 'peer words', ifIdle: false, from: 'admin', source: 'cli' });
    await r.m.send({
      to: 'lead',
      text: 'job ended',
      ifIdle: false,
      from: null,
      source: 'engine',
      notice: 'action',
    });
    await r.m.send({
      to: 'lead',
      text: '@lead look',
      ifIdle: false,
      from: 'admin',
      source: 'cli',
      group: { ...ROOM, messageId: 'post0002' },
    });
    await r.m.send(owner('owner words'));
    await r.work(2 * 60 * 60_000);
    expect(r.typed.map((t) => bodies(t.text))).toEqual([['owner words']]);
    expect(r.m.queued).toHaveLength(3);
    await r.endTurn();
    expect(r.typed.flatMap((t) => bodies(t.text))).toEqual([
      'owner words',
      'peer words',
      'job ended',
      '@lead look',
    ]);
  });

  it("never a raw command, a held or a failed message; the owner's later words never pass his waiting command", async () => {
    const r = rig();
    await r.m.send({ ...owner('/compact'), raw: true });
    await r.m.send(owner('after the command'));
    await r.work(10 * 60_000);
    expect(r.typed).toEqual([]); // the command waits for idle, and his words keep their order behind it
    await r.endTurn();
    expect(r.typed.map((t) => t.text.split('\n')[0])).toEqual([
      '/compact',
      expect.stringMatching(/^\[사장 · 메신저 · /),
    ]);

    const h = rig();
    await h.m.send(owner('held one'));
    const [q] = h.m.queuedFor('lead');
    expect(h.m.hold('lead', q.id, true)).toBe(true);
    await h.m.send(owner('behind the held one'));
    await h.work(10 * 60_000);
    expect(h.typed).toEqual([]);

    const f = rig();
    const created = f.now();
    fs.mkdirSync(f.m.queueDir, { recursive: true });
    fs.writeFileSync(
      path.join(f.m.queueDir, `${created}-aaaaaa.json`),
      JSON.stringify({
        v: 1,
        to: 'lead',
        text: 'lost twice',
        from: null,
        source: 'messenger:windows',
        ifIdle: false,
        created,
        messageId: 'abcdefgh',
        failed: true,
      }),
    );
    f.m.start();
    await f.work(10 * 60_000);
    expect(f.typed).toEqual([]); // waits for 다시 보내기
  });

  it("an agent whose provider takes no typed input mid-turn (ACP, Codex: caps attach null): the bound does not apply; no tries, no stuck report, in at its turn's end", async () => {
    const delivered: Array<{ text: string; at: number }> = [];
    let calls = 0;
    const r: ReturnType<typeof rig> = rig(
      {
        deliver: (_n, text) => {
          calls++;
          const s = r.sessions.get('lead');
          if (typeof s === 'object' && s?.status === 'busy')
            return Promise.resolve<TypeResult>('notReady');
          delivered.push({ text, at: r.now() });
          return Promise.resolve<TypeResult>('typed');
        },
      },
      false,
    );
    await r.m.send(owner('owner words'));
    await r.work(60 * 60_000);
    expect(calls).toBe(0); // no attempt while it works
    expect(r.events().filter((e) => e.type === 'send_stuck')).toEqual([]);
    const ended = r.now();
    await r.endTurn();
    expect(delivered.map((d) => bodies(d.text))).toEqual([['owner words']]);
    expect(delivered[0].at - ended).toBeLessThanOrEqual(STEP_MS); // no retry pause left over
    expect(r.typed).toEqual([]); // never the Typist
  });

  it('held, cancelled or edited while its try waits for the Typist: never typed in its old form, no guard stays on disk', async () => {
    for (const what of ['hold', 'cancel', 'edit'] as const) {
      const r = rig();
      await r.m.send(owner('words'));
      const [q] = r.m.queuedFor('lead');
      let free!: () => void;
      (r.m as unknown as { typing: Promise<unknown> }).typing = new Promise<void>(
        (done) => (free = done),
      );
      r.at('2026-12-03T00:43:30+09:00'); // past the bound
      const look = r.m.tick();
      await vi.waitFor(() => expect(files(r.m.queueDir)[0]?.awaiting).toBeTruthy());
      if (what === 'hold') expect(r.m.hold('lead', q.id, true)).toBe(true);
      else if (what === 'cancel')
        expect(r.m.cancel('lead', q.id)).toMatchObject({ ok: true });
      else expect(r.m.edit('lead', q.id, 'new words')).toMatchObject({ ok: true });
      free();
      await look;
      expect(r.typed).toEqual([]);
      expect(files(r.m.queueDir).map((f) => [f.held, f.awaiting])).toEqual(
        what === 'cancel' ? [] : [[what === 'hold' ? true : undefined, undefined]],
      );
      await r.work(10_000);
      expect(r.typed.map((t) => bodies(t.text))).toEqual(what === 'edit' ? [['new words']] : []);
    }
  });

  it('지금 보내기 alone presses chat:sendNow: a promoted message goes without queue, the one due with it', async () => {
    const r = rig();
    await r.m.send(owner('now please'));
    const [q] = r.m.queuedFor('lead');
    expect(r.m.promote('lead', q.id)).toMatchObject({ ok: true });
    await r.work(10_000, () => r.typed.length > 0);
    expect(r.typed.map((t) => [bodies(t.text), t.whileWorking, t.queue])).toEqual([
      [['now please'], true, undefined],
    ]);
  });
});

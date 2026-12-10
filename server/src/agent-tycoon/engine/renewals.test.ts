import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { fail, type Outcome } from './engineAction.js';
import type { LeadTerm } from './leadSwap.js';
import type { ProjectRecord } from './registry.js';
import { historyHop, Renewals, type RenewalsDeps, type RenewTerm, subagentsLeft } from './renewals.js';
import type { Live } from './sessionMatch.js';

describe('K1 (B3): the conversation before, by the recorded history', () => {
  const lead1: LeadTerm = { projectId: 'p_1', assignmentId: 'a_1', sessionId: 'L1', transcript: '/d/L1.jsonl', bytes: 10, endedAt: 1000 };
  const renew23: RenewTerm = { name: 'proj', projectId: 'p_1', sessionId: 'L2', next: 'L3', transcript: '/d/L2.jsonl', bytes: 20, endedAt: 5000 };
  // L3 leads p_1 now; L2 (its renewed-away conversation) no longer runs.
  const projectOf = (sid: string) => (sid === 'L3' ? 'p_1' : null);

  it('a Lead swapped in once, then renewed: back from L3 is L2 (the renew), then L1 (the swap)', () => {
    expect(historyHop('/d/L3.jsonl', 6000, [lead1], [renew23], projectOf)).toEqual({ file: '/d/L2.jsonl', end: 20 });
    expect(historyHop('/d/L2.jsonl', 1500, [lead1], [renew23], projectOf)).toEqual({ file: '/d/L1.jsonl', end: 10 });
    expect(historyHop('/d/L1.jsonl', 500, [lead1], [renew23], projectOf)).toBeNull();
  });

  it('the latest that ended by the start wins; a Worker renew does not join the Lead chain', () => {
    const later: LeadTerm = { ...lead1, sessionId: 'L2', transcript: '/d/L2b.jsonl', endedAt: 7000 };
    // A swap after the renew (ended 7000) is the one before a conversation started at 8000.
    expect(historyHop('/d/L3.jsonl', 8000, [lead1, later], [renew23], projectOf)).toEqual({ file: '/d/L2b.jsonl', end: 10 });
    const worker: RenewTerm = { name: 'w', sessionId: 'W1', next: 'W2', transcript: '/d/W1.jsonl', bytes: 5, endedAt: 3000 };
    expect(historyHop('/d/W2.jsonl', 4000, [lead1], [worker], () => null)).toEqual({ file: '/d/W1.jsonl', end: 5 });
    expect(historyHop('/d/W1.jsonl', 2000, [lead1], [worker], () => null)).toBeNull();
  });
});

/** T-95: a failed renew tells the Lead whose conversation is still there, once, with its reason. */
describe('T-95: the failed-renew notice', () => {
  const homes: string[] = [];
  afterEach(() => homes.splice(0).forEach((h) => fs.rmSync(h, { recursive: true, force: true })));
  const p = { name: 'alpha', sessionId: 'old1' } as unknown as ProjectRecord;

  function rig(over: Partial<RenewalsDeps> & { status?: string; kind?: string } = {}) {
    const home = over.home ?? fs.mkdtempSync(path.join(os.tmpdir(), 'renewals-'));
    homes.push(home);
    const told: Array<[string, string]> = [];
    const logs: string[] = [];
    const events: Array<Record<string, unknown>> = [];
    const live = { kind: over.kind ?? 'background', status: over.status ?? 'idle' } as unknown as Live;
    const r = new Renewals({
      home,
      timing: { renewWaitMs: 60, renewPollMs: 10 },
      running: new Set(),
      disposed: () => false,
      broken: () => null,
      find: () => p,
      rereadLive: () => {},
      holder: () => live,
      refresh: () => {},
      sleep: (ms) => new Promise((res) => setTimeout(res, ms)),
      enqueue: (fn) => fn(),
      stopSession: () => Promise.resolve<Outcome>({ ok: true }),
      startProject: () => Promise.resolve<Outcome>({ ok: true }),
      log: (line) => logs.push(line),
      event: (_t, _s, f) => events.push(f),
      writeInbox: () => true,
      compose: () => Promise.resolve({ text: 'T', base: { head: null, branch: null }, refs: [], transcript: null }),
      failed: (name, text) => told.push([name, text]),
      ...over,
    });
    const done = () => new Promise<void>((res) => {
      const t = setInterval(() => events.length && (clearInterval(t), res()), 5);
    });
    const run = async (file: string | null = '/w/handoff.md') => {
      expect(r.request('alpha', 'HANDOFF', 'cli', file)).toEqual({ ok: true });
      await done();
      await new Promise((res) => setTimeout(res, 60)); // a second notice would show by now
    };
    return { r, home, told, logs, events, done, run };
  }
  const kept = (home: string) => path.join(home, '.config', 'agent-tycoon', 'renewals');
  const queued = (home: string, more: Record<string, unknown> = {}) => {
    fs.mkdirSync(kept(home), { recursive: true });
    fs.writeFileSync(
      path.join(kept(home), 'alpha.json'),
      JSON.stringify({
        v: 1,
        name: 'alpha',
        message: 'HANDOFF',
        source: 'cli',
        requestedAt: Date.now() - 1000,
        queued: true,
        phase: 'queued',
        oldSessionId: 'old1',
        ...more,
      }),
    );
  };

  it('not_idle on the turn: said once, with the turn as the reason, this conversation goes on, the kept copy and the next step', async () => {
    const t = rig({ status: 'busy' });
    await t.run();
    expect(t.events[0]).toMatchObject({ ok: false, code: 'not_idle' });
    expect(t.told).toHaveLength(1);
    const [name, text] = t.told[0];
    expect(name).toBe('alpha');
    expect(text).toContain('(not_idle)');
    expect(text).toContain('턴이 끝나지 않아');
    expect(text).toContain('이 대화가 그대로 이어진다');
    expect(text).toMatch(/alpha\.json\.failed 에 보관했다/);
    expect(fs.existsSync(text.match(/(\S+\.failed) 에 보관/)![1])).toBe(true); // the path it names exists
    expect(text).toContain('"$AGTY_BIN" renew <파일> 을 다시 실행');
    expect(text).not.toContain('SendMessage');
  });

  it('not_idle on sub-agents: names how many it waited for; unknown count says so', async () => {
    const two = rig({ subagents: () => 2 });
    await two.run();
    expect(two.told).toHaveLength(1);
    expect(two.told[0][1]).toContain('서브에이전트 2개가 끝나지 않아'); // no names known: no parentheses
    expect(two.told[0][1]).toContain(
      '끝난 것처럼 보이는 서브에이전트는 SendMessage 로 메시지를 보내면 그다음 알림에 끝난 것으로 잡히고, 60분 동안 조용히 멈춰 있는 서브에이전트는 더 세지 않는다.',
    );
    expect(two.events[0]).toMatchObject({ code: 'not_idle', error: expect.stringContaining('서브에이전트 2개') });
    const unknown = rig({ subagents: () => null });
    await unknown.run();
    expect(unknown.told).toHaveLength(1);
    expect(unknown.told[0][1]).toContain('몇 개 도는지 아직 몰라');
    expect(unknown.told[0][1]).not.toContain('SendMessage');
  });

  it('not_idle on sub-agents names the counted ones: at most 3, each cut to 40 characters, then the rest', async () => {
    const long = '가'.repeat(45);
    const t = rig({ subagents: () => 5, subagentNames: () => [long, 'b', 'c', 'd'] });
    await t.run();
    expect(t.events[0]).toMatchObject({ code: 'not_idle', error: `서브에이전트 5개(${'가'.repeat(40)}, b, c 외 2개)가 끝나지 않아 새 대화로 넘기지 않았어요` });
    expect(t.told[0][1]).toContain('SendMessage');
    expect(subagentsLeft(2, ['x', 'y'])).toBe('서브에이전트 2개(x, y)가 끝나지 않아 새 대화로 넘기지 않았어요');
    expect(subagentsLeft(3, ['x'])).toBe('서브에이전트 3개(x 외 2개)가 끝나지 않아 새 대화로 넘기지 않았어요');
    expect(subagentsLeft(1, [])).toBe('서브에이전트 1개가 끝나지 않아 새 대화로 넘기지 않았어요');
  });

  it('terminal: refused at once to the agent that asked (S1b-7), with no record, event or notice', async () => {
    const t = rig({ kind: 'interactive' });
    expect(t.r.request('alpha', 'HANDOFF', 'cli', '/w/handoff.md')).toEqual({
      ok: false,
      code: 'terminal',
      error: '터미널에서 열린 대화는 여기서 넘길 수 없어요',
    });
    expect(t.r.has('alpha')).toBe(false);
    await new Promise((res) => setTimeout(res, 60)); // a run would have ended by now
    expect(t.events).toEqual([]);
    expect(t.told).toEqual([]);
    expect(fs.existsSync(kept(t.home))).toBe(false);
  });

  it('S1b-3: an unreadable live session is no ended turn: nothing is composed, stopped or started', async () => {
    const calls: string[] = [];
    const t = rig({
      holder: () => null, // its session file is caught mid-rewrite at every look
      liveUnsure: () => true,
      writeInbox: () => (calls.push('writeInbox'), true),
      stopSession: () => (calls.push('stop'), Promise.resolve<Outcome>({ ok: true })),
      startProject: () => (calls.push('start'), Promise.resolve<Outcome>({ ok: true })),
    });
    await t.run();
    expect(t.events[0]).toMatchObject({ ok: false, code: 'not_idle' });
    expect(calls).toEqual([]);
  });

  it('S1b-3: the queued stop step looks again: unreadable then, it neither stops nor starts', async () => {
    const calls: string[] = [];
    let looks = 0;
    const idle = { kind: 'background', status: 'idle' } as unknown as Live;
    const t = rig({
      // request() looks once and the wait loop once: idle both times; the queued step: unreadable.
      holder: () => (++looks <= 2 ? idle : null),
      liveUnsure: () => looks > 2,
      writeInbox: () => (calls.push('writeInbox'), true),
      takeInbox: () => (calls.push('takeInbox'), true),
      stopSession: () => (calls.push('stop'), Promise.resolve<Outcome>({ ok: true })),
      startProject: () => (calls.push('start'), Promise.resolve<Outcome>({ ok: true })),
    });
    await t.run();
    expect(looks).toBeGreaterThan(2); // it reached the queued step
    expect(t.events[0]).toMatchObject({ ok: false, code: 'not_idle' });
    expect(calls).toEqual(['writeInbox', 'takeInbox']); // the handoff written, then taken back
  });

  it('queue_failed: said once, the kept copy named', async () => {
    const t = rig({ writeInbox: () => false });
    await t.run();
    expect(t.told).toHaveLength(1);
    expect(t.told[0][1]).toContain('(queue_failed)');
    expect(fs.readdirSync(kept(t.home))).toEqual(['alpha.json.failed']);
    expect(t.told[0][1]).toContain(path.join(kept(t.home), 'alpha.json.failed'));
  });

  it('stop_failed: takes back the queued handoff, keeps it beside the renew record and names that copy', async () => {
    const taken: Array<[string, string]> = [];
    const t = rig({
      stopSession: () => Promise.resolve(fail('kill_refused')),
      takeInbox: (name, text) => (taken.push([name, text]), true),
    });
    await t.run();
    expect(t.told).toHaveLength(1);
    expect(t.told[0][1]).toContain('(stop_failed): kill_refused');
    expect(taken).toEqual([['alpha', 'T']]);
    expect(fs.readdirSync(kept(t.home))).toEqual(['alpha.json.failed']);
    expect(t.told[0][1]).toContain(path.join(kept(t.home), 'alpha.json.failed'));
    expect(fs.existsSync(path.join(kept(t.home), 'alpha.json'))).toBe(false);
  });

  it('stop_failed: an already delivered handoff does not throw and leaves the notice as before', async () => {
    const t = rig({ stopSession: () => Promise.resolve(fail('kill_refused')), takeInbox: () => false });
    await t.run();
    expect(t.told).toHaveLength(1);
    expect(t.told[0][1]).toContain('인수인계 파일 /w/handoff.md 은 그대로 있다');
    expect(t.told[0][1]).not.toContain('.failed');
    expect(fs.existsSync(path.join(kept(t.home), 'alpha.json'))).toBe(false);
    expect(t.logs.filter((line) => line.includes('already gone from the inbox'))).toHaveLength(1);
  });

  it('stop_failed: an already delivered handoff without a handoff file says nowhere it is kept', async () => {
    const t = rig({ stopSession: () => Promise.resolve(fail('kill_refused')), takeInbox: () => false });
    await t.run(null);
    expect(t.told).toHaveLength(1);
    expect(t.told[0][1]).not.toContain('인수인계는');
    expect(t.told[0][1]).not.toContain('인수인계 파일');
  });

  it('stop_failed: without optional takeInbox, removes the record and does not throw', async () => {
    const t = rig({ stopSession: () => Promise.resolve(fail('kill_refused')) });
    await t.run();
    expect(t.events[0]).toMatchObject({ ok: false, code: 'stop_failed' });
    expect(fs.readdirSync(kept(t.home))).toEqual([]);
  });

  it('start_failed leaves the queued handoff alone and never calls takeInbox', async () => {
    const inbox: string[] = [];
    const taken: Array<[string, string]> = [];
    const t = rig({
      startProject: () => Promise.resolve(fail('boom')),
      writeInbox: (_name, text) => (inbox.push(text), true),
      takeInbox: (name, text) => (taken.push([name, text]), false),
    });
    await t.run();
    expect(t.events[0]).toMatchObject({ ok: false, code: 'start_failed' });
    expect(inbox).toEqual(['T']);
    expect(taken).toEqual([]);
  });

  it('a v1 queued record without queuedText leaves the inbox alone and logs the upgrade case', async () => {
    const taken: Array<[string, string]> = [];
    const t = rig({
      status: 'busy',
      timing: { renewWaitMs: 0, renewPollMs: 10 },
      takeInbox: (name, text) => (taken.push([name, text]), true),
    });
    queued(t.home);
    t.r.resume();
    await t.done();
    expect(t.events[0]).toMatchObject({ ok: false, code: 'not_idle' });
    expect(taken).toEqual([]);
    expect(t.logs).toContain('renew "alpha": queued before inbox take-back existed; its handoff stays in the inbox');
  });

  it('a queued cancel takes back the handoff and keeps the record', async () => {
    const taken: Array<[string, string]> = [];
    let t: ReturnType<typeof rig>;
    t = rig({
      enqueue: async (fn) => {
        t.r.cancel('alpha');
        return fn();
      },
      takeInbox: (name, text) => (taken.push([name, text]), true),
    });
    await t.run();
    expect(t.events[0]).toMatchObject({ ok: false, code: 'cancelled' });
    expect(taken).toEqual([['alpha', 'T']]);
    expect(fs.readdirSync(kept(t.home))).toEqual(['alpha.json.failed']);
  });

  it('not_idle after resuming a queued record takes back the handoff and keeps the record', async () => {
    const taken: Array<[string, string]> = [];
    const t = rig({
      status: 'busy',
      timing: { renewWaitMs: 0, renewPollMs: 10 },
      takeInbox: (name, text) => (taken.push([name, text]), true),
    });
    queued(t.home, { queuedText: 'QUEUED' });
    t.r.resume();
    await t.done();
    expect(t.events[0]).toMatchObject({ ok: false, code: 'not_idle' });
    expect(taken).toEqual([['alpha', 'QUEUED']]);
    expect(fs.readdirSync(kept(t.home))).toEqual(['alpha.json.failed']);
  });

  it('a failed rename leaves the inbox alone and does not escape end()', async () => {
    const taken: Array<[string, string]> = [];
    const t = rig({
      stopSession: () => Promise.resolve(fail('kill_refused')),
      takeInbox: (name, text) => (taken.push([name, text]), true),
      rename: () => { throw new Error('disk full'); },
    });
    await t.run();
    expect(t.events[0]).toMatchObject({ ok: false, code: 'stop_failed' });
    expect(taken).toEqual([]);
    expect(fs.existsSync(path.join(kept(t.home), 'alpha.json'))).toBe(true);
    expect(t.logs.filter((line) => line.includes('disk full'))).toHaveLength(1);
  });

  /** B1.1: a daemon killed between the inbox write and the 'queued' save. The first run writes into a
   *  shared fake inbox, then its record folder turns read-only (every later save fails, as if the
   *  process were gone) and its stop never returns. */
  function crashedAfterInboxWrite() {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'renewals-'));
    const inbox: string[] = [];
    const fake = {
      home,
      writeInbox: (_n: string, text: string) => (inbox.push(text), true),
      takeInbox: (_n: string, text: string) => {
        const i = inbox.indexOf(text);
        if (i >= 0) inbox.splice(i, 1);
        return i >= 0;
      },
    };
    const first = rig({
      ...fake,
      writeInbox: (n, text) => {
        fake.writeInbox(n, text);
        fs.chmodSync(kept(home), 0o500);
        return true;
      },
      stopSession: () => new Promise<Outcome>(() => {}),
    });
    first.r.request('alpha', 'HANDOFF', 'cli', '/w/handoff.md');
    return { home, inbox, fake, first, hung: new Promise((res) => setTimeout(res, 120)).then(() => fs.chmodSync(kept(home), 0o700)) };
  }

  it('B1.1: a restart after the inbox write but before the queued save leaves one handoff in the inbox, not two', async () => {
    const c = crashedAfterInboxWrite();
    await c.hung;
    expect(c.inbox).toEqual(['T']);
    expect(JSON.parse(fs.readFileSync(path.join(kept(c.home), 'alpha.json'), 'utf-8')).phase).toBe('waiting');
    const second = rig({ ...c.fake });
    second.r.resume();
    await second.done();
    expect(second.events[0]).toMatchObject({ ok: true });
    expect(c.inbox).toEqual(['T']);
  });

  it('B1.1: that resumed renew failing before the new conversation takes the orphan copy back and keeps the record', async () => {
    const c = crashedAfterInboxWrite();
    await c.hung;
    expect(c.inbox).toEqual(['T']);
    const second = rig({ ...c.fake, status: 'busy', timing: { renewWaitMs: 0, renewPollMs: 10 } });
    second.r.resume();
    await second.done();
    expect(second.events[0]).toMatchObject({ ok: false, code: 'not_idle' });
    expect(c.inbox).toEqual([]);
    expect(fs.readdirSync(kept(c.home))).toEqual(['alpha.json.failed']);
  });

  describe("T-277: an owner's held message ends a renew that waits only for sub-agents", () => {
    const MIN = 60_000;
    afterEach(() => vi.useRealTimers());
    // A fake clock (Date only): each poll moves it renewPollMs on, so the 30-minute wait runs in a moment.
    function clocked(over: Partial<RenewalsDeps> & { status?: string } = {}) {
      vi.useFakeTimers({ toFake: ['Date'] });
      const t0 = Date.now();
      let endedAt = 0;
      const t = rig({
        timing: { renewWaitMs: 30 * MIN, renewPollMs: 1_000 },
        sleep: (ms) => (vi.setSystemTime(Date.now() + ms), new Promise((res) => setImmediate(res))),
        subagents: () => 2,
        subagentNames: () => ['x', 'y'],
        event: (_t, _s, f) => ((endedAt = Date.now() - t0), t.events.push(f)),
        ...over,
      });
      return { ...t, t0, after: () => endedAt };
    }

    it('(a) held 59 s when the wait ends: it waited the whole renewWaitMs, the usual reason', async () => {
      const t = clocked({ ownerQueued: () => [{ id: 'q1', at: t.t0 + 30 * MIN - 59_000 }] });
      await t.run();
      expect(t.after()).toBe(30 * MIN);
      expect(t.events[0]).toMatchObject({ code: 'not_idle', error: subagentsLeft(2, ['x', 'y']) });
    });
    it('(b) held 60 s with sub-agents counted: not_idle, the owner first, the old conversation told', async () => {
      const t = clocked({ ownerQueued: () => [{ id: 'q1', at: t.t0 - 5 * MIN }] }); // older than the renew: held from its request
      await t.run();
      expect(t.after()).toBe(MIN);
      const why =
        '사장님 글이 기다리고 있어 새 대화로 넘기지 않았어요: 서브에이전트 2개(x, y)가 아직 끝나지 않았어요';
      expect(t.events[0]).toMatchObject({ ok: false, code: 'not_idle', error: why });
      expect(t.told).toHaveLength(1);
      expect(t.told[0][1]).toContain(why);
      expect(t.told[0][1]).toContain('SendMessage'); // the sub-agent hint
      const unknown = clocked({
        subagents: () => null,
        ownerQueued: () => [{ id: 'q1', at: unknown.t0 }],
      });
      await unknown.run();
      expect(unknown.events[0]).toMatchObject({
        error:
          '사장님 글이 기다리고 있어 새 대화로 넘기지 않았어요: 서브에이전트가 몇 개 도는지 아직 몰라요',
      });
    });
    it('(c) no owner message: waits to renewWaitMs as before; while the turn runs nothing changes', async () => {
      const none = clocked({ ownerQueued: () => [] });
      await none.run();
      expect(none.after()).toBe(30 * MIN);
      const busy = clocked({ status: 'busy', ownerQueued: () => [{ id: 'q1', at: busy.t0 }] });
      await busy.run();
      expect(busy.after()).toBe(30 * MIN);
      expect(busy.events[0]).toMatchObject({ error: '턴이 끝나지 않아 새 대화로 넘기지 않았어요' });
    });
    it("(d) a message being edited, taken back, lost, already pasted or in the inbox does not end it (an agent's or the engine's is not in queuedFor)", async () => {
      const rows = [
        { id: 'q1', held: true },
        { id: 'q2', cancelled: true },
        { id: 'q3', failed: true },
        { id: 'q4', typed: true },
        { id: 'inbox:20261210-000000-abcd.md' },
      ];
      for (const row of rows) {
        const t = clocked({ ownerQueued: () => [{ ...row, at: t.t0 }] });
        await t.run();
        expect(t.after()).toBe(30 * MIN);
        expect(t.events[0]).toMatchObject({ error: subagentsLeft(2, ['x', 'y']) });
        vi.useRealTimers();
      }
      const plain = clocked({
        ownerQueued: () => [
          { id: 'q5', at: plain.t0 },
          ...rows.map((r) => ({ ...r, at: plain.t0 })),
        ],
      });
      await plain.run();
      expect(plain.after()).toBe(MIN);
    });
    it('(e) a resumed renew (old requestedAt) with the count unknown counts the 60 s from this run', async () => {
      const resumed = (subagents: () => number | null) => {
        const t = clocked({ subagents, ownerQueued: () => [{ id: 'q1', at: t.t0 - 10 * MIN }] });
        queued(t.home, { queued: false, phase: 'waiting', requestedAt: t.t0 - 10 * MIN });
        t.r.resume();
        return t;
      };
      let polls = 0;
      const known = resumed(() => (polls++ === 0 ? null : 0)); // unknown at the first poll, then none
      await known.done();
      expect(known.events[0]).toMatchObject({ ok: true });
      vi.useRealTimers();
      const unknown = resumed(() => null);
      await unknown.done();
      expect(unknown.after()).toBe(MIN);
      expect(unknown.events[0]).toMatchObject({
        ok: false,
        code: 'not_idle',
        error:
          '사장님 글이 기다리고 있어 새 대화로 넘기지 않았어요: 서브에이전트가 몇 개 도는지 아직 몰라요',
      });
    });
  });

  it('T-277: a failure notice still queued is taken back when the next renew is accepted; a delivered one is left alone', async () => {
    const queue = new Set<string>();
    const live = { kind: 'background', status: 'busy' };
    const t = rig({
      holder: () => live as unknown as Live,
      failed: (_n, text) => queue.add(text),
      takeInbox: (_n, text) => queue.delete(text),
    });
    await t.run(); // not_idle: the notice waits in the queue
    expect(queue.size).toBe(1);
    live.status = 'idle';
    expect(t.r.request('alpha', 'HANDOFF', 'cli')).toEqual({ ok: true });
    expect(queue.size).toBe(0);
    expect(t.logs).toContain('renew "alpha": the last failure notice taken back');
    await vi.waitFor(() => expect(t.events).toHaveLength(2));
    expect(t.events[1]).toMatchObject({ ok: true });

    const taken: string[] = [];
    const d = rig({ status: 'busy', takeInbox: (_n, text) => (taken.push(text), false) });
    await d.run(); // told; then delivered before the next renew
    expect(d.r.request('alpha', 'HANDOFF', 'cli')).toEqual({ ok: true });
    expect(taken).toEqual([d.told[0][1]]); // asked once, found nothing: nothing else happens
    expect(d.logs.filter((l) => l.includes('taken back'))).toEqual([]);
    d.r.cancel('alpha');
    await vi.waitFor(() => expect(d.events).toHaveLength(2));
  });

  // S1b-1: the handoff waits in the inbox, which only a start hook delivers.
  it('a renew settled as started after the fact (restart, or a start that gave up) delivers its inbox', () => {
    const now = { name: 'alpha', sessionId: 'new2' } as unknown as ProjectRecord;
    const started: string[] = [];
    const restart = rig({ find: () => now, started: (n) => started.push(n) });
    queued(restart.home, { phase: 'starting' }); // the registry took the new id before the restart
    restart.r.resume();
    expect(restart.events[0]).toMatchObject({ ok: true, session_id: 'new2' });
    expect(started).toEqual(['alpha']);

    started.length = 0;
    const late = rig({ started: (n) => started.push(n) });
    queued(late.home, { phase: 'starting', failed: { code: 'start_failed', error: 'x', at: 1 } });
    late.r.recovered(now, 'new2');
    expect(started).toEqual(['alpha']);
    late.r.recovered(now, 'new2'); // no record left: no second delivery from here
    expect(started).toEqual(['alpha']);
  });

  // S1b-9: a dependency that throws in steps 1-2 ended the run silently, its record left waiting.
  it.each([
    ['the sub-agent count', { subagents: () => { throw new Error('boom'); } }],
    ['the first message', { compose: () => Promise.reject(new Error('boom')) }],
  ] as Array<[string, Partial<RenewalsDeps>]>)('a throw from %s ends the renew as engine_error, kept and told', async (_what, over) => {
    const t = rig(over);
    expect(t.r.request('alpha', 'HANDOFF', 'cli', '/w/handoff.md')).toEqual({ ok: true });
    await vi.waitFor(() => expect(t.events).toHaveLength(1), { timeout: 1000 });
    expect(t.events[0]).toMatchObject({ ok: false, code: 'engine_error' });
    expect(t.r.has('alpha')).toBe(false);
    expect(fs.readdirSync(kept(t.home))).toEqual(['alpha.json.failed']);
    expect(t.told).toHaveLength(1);
    expect(t.told[0][1]).toContain('(engine_error)');
    expect(t.logs.some((l) => l.includes('Error: boom'))).toBe(true);
  });

  it('success and a cancel before queuing tell nobody', async () => {
    const ok = rig();
    await ok.run();
    expect(ok.events[0]).toMatchObject({ ok: true });
    expect(ok.told).toEqual([]);

    const cancelled = rig({ status: 'busy' });
    expect(cancelled.r.request('alpha', 'HANDOFF', 'cli')).toEqual({ ok: true });
    cancelled.r.cancel('alpha');
    await new Promise((res) => setTimeout(res, 120));
    expect(cancelled.events[0]).toMatchObject({ ok: false, code: 'cancelled' });
    expect(cancelled.told).toEqual([]);
  });
});

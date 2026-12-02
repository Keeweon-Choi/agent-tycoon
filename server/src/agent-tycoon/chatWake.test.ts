// T-210 깨우기: `chatWake` resumes a conversation Claude retired for idleness the way a message
// would (Engine.wake), and types nothing; an awake, switched-off or unknown one is left alone. The
// engine fake is `claude`; its log (engineCalls) says what was started with which flags.
import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it, vi } from 'vitest';

import { koText } from '../../../core/src/agent-tycoon/serverText.js';
import { eventsPath } from './engine/events.js';
import type { Typist } from './engine/messenger.js';
import { assignmentsPath, loadRegistry, registryPath, saveRegistry } from './engine/registry.js';
import type { SocketStepUp } from './hooks.js';
import { startEngineOffice } from './officeTestKit.js';
import { transcriptPath } from './providers/claudeProvider.js';
import { engineCalls, killFakeSessions } from './testHome.js';

const WAIT = { timeout: 15_000, interval: 50 };
/** A remote session whose step-up is stale: what a message to a resting conversation gets by with. */
const REMOTE_STALE: SocketStepUp = { remote: true, fresh: () => false };

/** `home`: a restart on that home (its agents as they were), else a new one with alpha on and beta off. */
async function office(chat = true, home?: string) {
  const typed: Array<{ id: string; text: string }> = [];
  const typist: Typist = { type: (id, text) => (typed.push({ id, text }), Promise.resolve('typed')) };
  const t = await startEngineOffice({ readOnly: false, chat, home, extra: { typist } });
  const got: Array<Record<string, unknown>> = [];
  const send = (m: Record<string, unknown>) => got.push(m);
  let n = 0;
  const ask = async (msg: Record<string, unknown>, privileged = true, stepUp?: SocketStepUp) => {
    const requestId = `r${++n}`;
    t.office.onClientMessage({ ...msg, requestId }, send, privileged, 'Mozilla/5.0 (Linux)', stepUp);
    return vi.waitFor(() => {
      const r = got.find((m) => m.requestId === requestId && String(m.type).endsWith('Result'));
      expect(r).toBeDefined();
      return r!;
    }, WAIT);
  };
  const wake = (name: string, privileged = true) => ask({ type: 'chatWake', name }, privileged, REMOTE_STALE);
  const engine = (action: string, name: string, fields: Record<string, unknown> = {}) =>
    ask({ type: 'engineAction', action, name, ...fields });
  for (const name of home ? [] : ['alpha', 'beta']) {
    const folder = path.join(t.home, 'work', name);
    fs.mkdirSync(folder, { recursive: true });
    expect(await engine('add', name, { folder, room: 'lab' })).toMatchObject({ ok: true }); // an office add also starts it
  }
  if (!home) expect(await engine('stop', 'beta')).toMatchObject({ ok: true }); // a person turned beta off
  const project = (name: string) => t.office.engine!.state().projects.find((p) => p.name === name)!;
  const starts = () => engineCalls(t.home).filter((c) => c.argv[0] === '--bg');
  /** Claude retires `name`'s idle session (its daemon log says so) and it goes; the watch marks it. */
  const retire = async (name: string) => {
    const sid = project(name).sessionId!;
    // A real conversation has its transcript (the fake's --bg writes none): what a resume continues.
    const transcript = transcriptPath(project(name).folder, sid, t.home);
    fs.mkdirSync(path.dirname(transcript), { recursive: true });
    fs.writeFileSync(transcript, `${JSON.stringify({ type: 'user', sessionId: sid, message: { role: 'user', content: 'earlier' } })}\n`);
    fs.appendFileSync(
      path.join(t.home, '.claude', 'daemon.log'),
      `[2026-12-02T01:05:10Z] bg retire ${sid.slice(0, 8)}: idle-prompt, idle 8h\n`,
    );
    killFakeSessions(t.home); // only this home's fakes, started by this test
    await vi.waitFor(() => {
      t.office.engine!.refresh();
      expect(project(name).live).toBe(false);
    }, WAIT);
    await t.office.engine!.revive(); // the watch's pass: it rests, nothing is started
    expect(project(name)).toMatchObject({ live: false, wantRunning: true, idleRetired: true, sessionId: sid });
    return sid;
  };
  const files = (dir: string) => {
    try {
      return fs.readdirSync(path.join(t.home, '.config/agent-tycoon', dir), { recursive: true }).map(String);
    } catch {
      return [];
    }
  };
  /** The orch_start records in the events file, oldest first. */
  const orchStarts = () =>
    fs
      .readFileSync(eventsPath(t.home), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as Record<string, unknown>)
      .filter((e) => e.type === 'orch_start');
  return { ...t, typed, ask, wake, engine, project, starts, retire, files, orchStarts };
}

describe('T-210 chatWake', () => {
  it('resumes a resting conversation and, its inbox empty, types nothing into it; awake, off and unknown ones are left alone', async () => {
    const t = await office();
    const sid = await t.retire('alpha');
    // Looking at it wakes nothing: only the tap does.
    t.office.onClientMessage({ type: 'chatView', agentId: t.agentId('alpha'), on: true }, () => {}, true);
    await new Promise((r) => setTimeout(r, 300));
    expect(t.project('alpha').live).toBe(false);
    const before = t.starts().length;
    // A client that may not send to it may not wake it either.
    expect(await t.wake('alpha', false)).toMatchObject({ ok: false, errorCode: 'no_permission' });
    expect(t.project('alpha').live).toBe(false);
    expect(t.starts().length).toBe(before);

    // A remote session with a stale step-up wakes it, as it could send to it.
    expect(await t.wake('alpha')).toEqual({ type: 'chatWakeResult', requestId: expect.any(String), name: 'alpha', ok: true });
    const woke = t.starts().slice(before);
    expect(woke).toHaveLength(1);
    // Claude's bare resume of its own job: its saved name and flags, no prompt argument.
    expect(woke[0].argv).toEqual(['--bg', '--resume', sid]);
    expect(woke[0].stdin ?? '').toBe(''); // no prompt on the command line or stdin
    expect(t.project('alpha')).toMatchObject({ live: true, sessionId: sid });
    expect(t.project('alpha').idleRetired).toBeUndefined();

    // Awake now: a second tap (another device) starts nothing.
    expect(await t.wake('alpha')).toMatchObject({ ok: false, errorCode: 'wake_awake' });
    // Switched off by a person: the inspector's 켜기 is for that, not this.
    expect(await t.wake('beta')).toMatchObject({ ok: false, errorCode: 'wake_off' });
    expect(await t.wake('ghost')).toMatchObject({ ok: false, errorCode: 'not_engine_project' });
    expect(await t.wake('alpha', false)).toMatchObject({ ok: false, errorCode: 'no_permission' });
    expect(t.starts().length).toBe(before + 1);

    // Nothing went into the session: no prompt typed, nothing queued, and the inbox (which a start
    // delivers first) was empty. The e2e spec shows the page side; this is where "nothing typed" is proved.
    await new Promise((r) => setTimeout(r, 1_500)); // more than one messenger tick
    expect(t.typed).toEqual([]);
    expect(t.files('queue')).toEqual([]);
    expect(t.files('inbox')).toEqual([]);
  }, 60_000);

  it('two taps at once (two devices): one start, and neither is told it failed', async () => {
    const t = await office();
    const sid = await t.retire('alpha');
    const before = t.starts().length;
    const answers = await Promise.all([t.wake('alpha'), t.wake('alpha')]);
    expect(answers.map((a) => a.ok)).toEqual([true, true]);
    expect(t.starts().slice(before).map((c) => c.argv)).toEqual([['--bg', '--resume', sid]]);
    expect(t.project('alpha')).toMatchObject({ live: true, sessionId: sid });
  }, 60_000);

  // T-216: Engine.wake shares a start under way, whoever began it; the record stays the first caller's.
  it("a tap while a message's wake of the same agent is under way shares that start, recorded as the message's", async () => {
    const t = await office();
    const sid = await t.retire('alpha');
    const before = t.starts().length;
    const records = t.orchStarts().length;
    // The message's wake holds alpha from its first step (Messenger.send -> Engine.wake), before any await.
    const sending = t.office.messenger!.send({ to: 'alpha', text: 'hello', ifIdle: false, from: null, source: 'messenger:linux' });
    const tap = await t.wake('alpha');
    expect(await sending).toMatchObject({ ok: true });
    expect(tap).toEqual({ type: 'chatWakeResult', requestId: expect.any(String), name: 'alpha', ok: true });
    expect(t.starts().slice(before).map((c) => c.argv)).toEqual([['--bg', '--resume', sid]]);
    expect(t.orchStarts().slice(records)).toEqual([expect.objectContaining({ source: 'messenger', by: 'engine', session_id: sid })]);
  }, 60_000);

  it("a message while a tap's wake is under way shares that start, recorded as the tap's", async () => {
    const t = await office();
    const sid = await t.retire('alpha');
    const before = t.starts().length;
    const records = t.orchStarts().length;
    // The tap's engine call (what chatWake makes for a 'linux' device), then the message meanwhile.
    const tap = t.office.engine!.wake('alpha', 'linux');
    expect(await t.office.messenger!.send({ to: 'alpha', text: 'hello', ifIdle: false, from: null, source: 'cli' })).toMatchObject({
      ok: true,
      delivered: 'pane', // typed into the woken session, not left in an inbox
    });
    expect(await tap).toMatchObject({ ok: true });
    expect(t.starts().slice(before).map((c) => c.argv)).toEqual([['--bg', '--resume', sid]]);
    expect(t.orchStarts().slice(records)).toEqual([expect.objectContaining({ source: 'gui:linux', by: 'person', session_id: sid })]);
  }, 60_000);

  it('a failed wake gives both callers its outcome, and the next wake starts afresh', async () => {
    const t = await office();
    await t.retire('alpha');
    const refusal = path.join(t.project('alpha').folder, '.fake-bypass-refusal'); // the fake's --bg fails
    fs.writeFileSync(refusal, '');
    const before = t.starts().length;
    const e = t.office.engine!;
    const [first, second] = await Promise.all([e.wake('alpha', 'linux'), e.wake('alpha')]);
    expect(first).toMatchObject({ ok: false, error: koText('session_start_failed'), detail: expect.stringContaining('Bypass') });
    expect(second).toBe(first); // the very outcome, its reason and Claude's words included
    expect(t.starts().length).toBe(before + 1); // one start tried
    // Nothing stays behind: the next wake is a start of its own.
    fs.rmSync(refusal);
    expect(await e.wake('alpha')).toMatchObject({ ok: true });
    expect(t.starts().length).toBe(before + 2);
  }, 60_000);

  it('with chat switched off nothing wakes (chat_off)', async () => {
    const t = await office(false);
    await t.retire('alpha');
    const before = t.starts().length;
    expect(await t.wake('alpha')).toMatchObject({ ok: false, errorCode: 'chat_off' });
    expect(t.project('alpha').live).toBe(false);
    expect(t.starts().length).toBe(before);
  }, 60_000);

  it('a conversation the engine refuses messages for (an agent this build does not know) is not woken', async () => {
    const first = await office();
    await first.retire('alpha');
    first.stop();
    // This build no longer knows alpha's agent (a downgrade, a provider removed): the daemon starts again.
    const file = registryPath(first.home);
    saveRegistry(file, loadRegistry(file).projects.map((p) => (p.name === 'alpha' ? { ...p, provider: 'nope' } : p)));
    const t = await office(true, first.home);
    const before = t.starts().length;
    const why = t.office.engine!.refuses('alpha', { from: null, source: 'messenger:linux' });
    expect(why?.code).toBe('unknown_provider');
    // chatSend's own answer for it: the engine's text, not the wake's wake_failed.
    expect(await t.wake('alpha')).toEqual({ type: 'chatWakeResult', requestId: expect.any(String), name: 'alpha', ok: false, error: why!.error });
    expect(t.project('alpha').live).toBe(false);
    expect(t.starts().length).toBe(before);
  }, 60_000);

  it('engineAction start is not this: it also switches on a conversation a person turned off', async () => {
    const t = await office();
    const sid = await t.retire('alpha');
    const before = t.starts().length;
    // On a resting one it resumes the same conversation and types nothing, like the wake...
    expect(await t.engine('start', 'alpha')).toMatchObject({ ok: true });
    expect(t.starts().slice(before).map((c) => c.argv)).toEqual([['--bg', '--resume', sid]]);
    // ...but it has no "only when resting": an off conversation is switched on (its 켜기).
    expect(t.project('beta')).toMatchObject({ live: false, wantRunning: false });
    expect(await t.engine('start', 'beta')).toMatchObject({ ok: true });
    expect(t.project('beta')).toMatchObject({ live: true, wantRunning: true });
    expect(t.typed).toEqual([]);
  }, 60_000);
});

// T-216: a wake that fails says why, in the words an engineAction start gets for the same failure
// (the page shows them in its own language); wake_failed only for an outcome without a reason.
describe('T-216 chatWake: a failed wake says why', () => {
  const answer = (error: string) => ({ type: 'chatWakeResult', requestId: expect.any(String), name: 'alpha', ok: false, error });

  it('its folder is gone: folder_missing', async () => {
    const t = await office();
    await t.retire('alpha');
    fs.rmSync(t.project('alpha').folder, { recursive: true, force: true });
    const before = t.starts().length;
    expect(await t.wake('alpha')).toEqual(answer(koText('folder_missing')));
    expect(t.starts().length).toBe(before);
  }, 60_000);

  it('the claude it runs is gone: claude_missing', async () => {
    const t = await office();
    await t.retire('alpha');
    fs.rmSync(path.join(t.home, 'bin', 'claude')); // this test's own link to the fake
    expect(await t.wake('alpha')).toEqual(answer(koText('claude_missing')));
    expect(t.project('alpha').live).toBe(false);
  }, 60_000);

  it('Claude does not trust its folder: trust_needed', async () => {
    const t = await office();
    await t.retire('alpha');
    fs.writeFileSync(path.join(t.project('alpha').folder, '.fake-untrusted'), ''); // the fake refuses the start
    expect(await t.wake('alpha')).toEqual(answer(koText('trust_needed')));
    expect(t.project('alpha').live).toBe(false);
  }, 60_000);

  it('the registry cannot be read: registry_unreadable', async () => {
    const first = await office();
    await first.retire('alpha');
    first.stop();
    // beta's assignment is lost (alpha still reads fine): the engine refuses every change.
    const file = assignmentsPath(registryPath(first.home));
    const stored = JSON.parse(fs.readFileSync(file, 'utf8')) as { assignments: Array<{ assignmentId: string }> };
    const beta = loadRegistry(registryPath(first.home)).projects.find((p) => p.name === 'beta')!;
    stored.assignments = stored.assignments.filter((a) => a.assignmentId !== beta.leadAssignmentId);
    fs.writeFileSync(file, `${JSON.stringify(stored)}\n`);
    const t = await office(true, first.home);
    expect(t.office.engine!.registryProblem()).toBeTruthy();
    const before = t.starts().length;
    expect(await t.wake('alpha')).toEqual(answer(koText('registry_unreadable')));
    expect(t.starts().length).toBe(before);
  }, 60_000);

  it("Claude's own words (detail) reach the client only, never a log line", async () => {
    const t = await office();
    await t.retire('alpha');
    // The fake's `--bg` fails with this line (a refused start that is not about trust).
    fs.writeFileSync(path.join(t.project('alpha').folder, '.fake-bypass-refusal'), '');
    const detail = 'Bypass Permissions warning: run claude --dangerously-skip-permissions once first.';
    const lines: string[] = [];
    const keep = (...a: unknown[]) => void lines.push(a.map(String).join(' '));
    for (const k of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, k).mockImplementation(keep);
    expect(await t.wake('alpha')).toEqual(answer(`${koText('session_start_failed')} (${detail})`));
    expect(lines.some((l) => l.includes('wake "alpha": failed'))).toBe(true); // the engine did log the failure...
    expect(lines.filter((l) => l.includes(detail))).toEqual([]); // ...without Claude's words
  }, 60_000);

  it('an outcome without a reason: wake_failed', async () => {
    const t = await office();
    await t.retire('alpha');
    vi.spyOn(t.office.engine!, 'wake').mockResolvedValue({ ok: false });
    expect(await t.wake('alpha')).toMatchObject({ ok: false, errorCode: 'wake_failed' });
  }, 60_000);
});

// T-216: a tap is a person's start, with the device, as engineAction start from the page records it
// (a message's wake stays the engine's: engine.test.ts, the idle retirement case).
describe('T-216 chatWake: the record says a person tapped', () => {
  it('the orch_start of a tap carries gui:<device> and by: person', async () => {
    const t = await office();
    const sid = await t.retire('alpha');
    expect(await t.wake('alpha')).toMatchObject({ ok: true });
    expect(t.orchStarts().at(-1)).toMatchObject({ source: 'gui:linux', name: 'alpha', session_id: sid, resumed: true, by: 'person' });
  }, 60_000);
});


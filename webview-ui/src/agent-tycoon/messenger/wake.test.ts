import { afterEach, describe, expect, it, vi } from 'vitest';

import type { EngineProject } from '../../../../core/src/messages.js';
import { engineHandleMessage } from '../engineStore.js';
import { wakeButton, wakeHandleMessage, wakeSend } from './wake.js';

describe('T-210 wake button: when the conversation head shows it', () => {
  it('only on a conversation Claude retired for idleness; disabled while its wake runs', () => {
    const resting = { idleRetired: true, live: false };
    expect(wakeButton(resting, false)).toBe('wake');
    expect(wakeButton(resting, true)).toBe('waking');
  });

  it('never on one that is on, off, a room (no engine project) or up again', () => {
    expect(wakeButton({ live: true }, false)).toBeNull(); // working or idle: a message goes straight in
    expect(wakeButton({ live: false }, false)).toBeNull(); // a person turned it off: the inspector's start is for that
    expect(wakeButton(undefined, false)).toBeNull(); // a room, or a session the engine does not run
    expect(wakeButton({ idleRetired: true, live: true }, true)).toBeNull(); // up: the button is gone
  });
});

/** The engine's state with these projects (each in its own folder). */
const engineState = (...projects: Array<Pick<EngineProject, 'name' | 'live'> & Partial<EngineProject>>) =>
  engineHandleMessage({
    type: 'engineState',
    projects: projects.map((p) => ({ folder: `/w/${p.name}`, room: 'lab', wantRunning: true, ...p })),
  });
const resting = (name: string) => ({ name, live: false, idleRetired: true });
const up = (name: string) => ({ name, live: true });

/** One tap of `name`'s button and what went out (every test its own name: the waking marks are the module's). */
function tap(name: string, sent: Array<{ requestId: string; name: string }>) {
  wakeSend((m) => sent.push(m), true, name);
  return sent.at(-1)!;
}
const ok = (m: { requestId: string; name: string }) =>
  wakeHandleMessage({ type: 'chatWakeResult', requestId: m.requestId, name: m.name, ok: true });

describe('T-210 wake button: what ends the waking mark, its head on screen or not', () => {
  afterEach(() => vi.useRealTimers());

  it('the engine state saying it is up ends it, so a later retirement gets a working button', () => {
    const sent: Array<{ requestId: string; name: string }> = [];
    engineState(resting('w-up'));
    ok(tap('w-up', sent)); // the head was closed meanwhile: nothing mounted clears anything
    engineState(up('w-up'));
    engineState(resting('w-up')); // Claude retires it again hours later
    tap('w-up', sent);
    expect(sent).toHaveLength(2);
  });

  it('an ok answer alone keeps it while the conversation is still coming up (no second tap)', () => {
    const sent: Array<{ requestId: string; name: string }> = [];
    engineState(resting('w-ok'));
    ok(tap('w-ok', sent));
    engineState(resting('w-ok')); // an unrelated update before the start shows
    tap('w-ok', sent);
    expect(sent).toHaveLength(1);
  });

  it('a project gone from the engine state ends it', () => {
    const sent: Array<{ requestId: string; name: string }> = [];
    engineState(resting('w-gone'));
    tap('w-gone', sent);
    engineState();
    engineState(resting('w-gone'));
    tap('w-gone', sent);
    expect(sent).toHaveLength(2);
  });

  it('"already awake" (another device woke it first) is no failure: the mark stays until it is up', () => {
    const sent: Array<{ requestId: string; name: string }> = [];
    engineState(resting('w-awake'));
    const m = tap('w-awake', sent);
    wakeHandleMessage({ type: 'chatWakeResult', requestId: m.requestId, name: m.name, ok: false, error: 'x', errorCode: 'wake_awake' });
    tap('w-awake', sent); // a failure would have ended the mark (and shown an error): this tap would send again
    expect(sent).toHaveLength(1);
  });

  it('a failure answer ends it', () => {
    const sent: Array<{ requestId: string; name: string }> = [];
    engineState(resting('w-fail'));
    const m = tap('w-fail', sent);
    wakeHandleMessage({ type: 'chatWakeResult', requestId: m.requestId, name: m.name, ok: false, error: 'x', errorCode: 'wake_failed' });
    tap('w-fail', sent);
    expect(sent).toHaveLength(2);
  });

  it('with no change in the engine state, a bounded time ends it', async () => {
    vi.useFakeTimers();
    const { WAKE_WAIT_MAX_MS } = await import('../../constants.js');
    const sent: Array<{ requestId: string; name: string }> = [];
    engineState(resting('w-time'));
    ok(tap('w-time', sent));
    vi.advanceTimersByTime(WAKE_WAIT_MAX_MS - 1);
    tap('w-time', sent);
    expect(sent).toHaveLength(1);
    vi.advanceTimersByTime(1);
    tap('w-time', sent);
    expect(sent).toHaveLength(2);
  });
});

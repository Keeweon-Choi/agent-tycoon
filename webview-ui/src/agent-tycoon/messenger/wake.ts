/**
 * T-210 깨우기: one tap that resumes a conversation Claude retired for idleness and sends it
 * nothing (`chatWake`, the engine's own wake). Which projects wait on a wake right now.
 */
import { useSyncExternalStore } from 'react';

import type { ChatWakeResult, EngineProject } from '../../../../core/src/messages.js';
import { WAKE_WAIT_MAX_MS } from '../../constants.js';
import { t } from '../../i18n/index.js';
import { engineErrorToast, engineGetSnapshot, engineSubscribe } from '../engineStore.js';
import { serverText } from '../serverText.js';

/** What the conversation head shows: nothing, the button, or the button while its wake runs. Only a
 *  conversation that rests until a message (`idleRetired`) gets one: not one that is on or that a
 *  person turned off, and a room has no engine project. */
export function wakeButton(
  project: Pick<EngineProject, 'idleRetired' | 'live'> | undefined,
  waking: boolean,
): 'wake' | 'waking' | null {
  if (!project?.idleRetired || project.live) return null;
  return waking ? 'waking' : 'wake';
}

/** Project name -> the requestId of its wake in flight. */
let waking: Readonly<Record<string, string>> = {};
/** Project name -> the timer that ends its mark when the engine's state never says it came up. */
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const listeners = new Set<() => void>();
const set = (next: Record<string, string>) => {
  waking = next;
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l));
export const useWaking = (name: string): boolean =>
  useSyncExternalStore(subscribe, () => name in waking, () => name in waking);

let seq = 0;
/** The tap: no confirmation (it is harmless), one wake per project at a time. */
export function wakeSend(send: (msg: { type: 'chatWake'; requestId: string; name: string }) => void, connected: boolean, name: string): void {
  if (name in waking) return;
  if (!connected) return engineErrorToast(name, t('engine.disconnectedBeforeSend'));
  const requestId = `${Date.now().toString(36)}-w${++seq}`;
  set({ ...waking, [name]: requestId });
  timers.set(name, setTimeout(() => wakeSettled(name), WAKE_WAIT_MAX_MS));
  send({ type: 'chatWake', requestId, name });
}

/** Its answer: a refusal or failure says why where engine errors show; a success keeps 깨우는 중…
 *  until the engine's state says it is up, so the button never flashes back or invites a second tap.
 *  "Already awake" is the tap's wish come true (another device's wake got there first): no error either. */
export function wakeHandleMessage(msg: ChatWakeResult): void {
  if (waking[msg.name] !== msg.requestId || msg.ok || msg.errorCode === 'wake_awake') return;
  wakeSettled(msg.name);
  engineErrorToast(msg.name, serverText(msg));
}

/** A wake is over: its project no longer rests, its answer failed, the socket dropped (no name: all of
 *  them) or WAKE_WAIT_MAX_MS passed. */
export function wakeSettled(name?: string): void {
  if (name === undefined ? Object.keys(waking).length === 0 : !(name in waking)) return;
  for (const [n, timer] of timers)
    if (name === undefined || n === name) {
      clearTimeout(timer);
      timers.delete(n);
    }
  set(name === undefined ? {} : Object.fromEntries(Object.entries(waking).filter(([n]) => n !== name)));
}

// The mark lives here, not in the head: it ends when the engine's state says the conversation is no
// longer idle-retired (up, or gone), whether its head is on screen or not.
engineSubscribe(() => {
  const projects = engineGetSnapshot().state?.projects;
  if (!projects) return;
  for (const name of Object.keys(waking))
    if (!projects.find((p) => p.name === name)?.idleRetired) wakeSettled(name);
});

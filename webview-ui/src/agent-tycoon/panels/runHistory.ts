/**
 * T-228: the 타임라인's 7일 and 30일 read their runs from the daemon (`runHistory` → `runHistoryResult`,
 * answered to this socket only), never from the pushed 24 hours: those lists end a day back, and drawing
 * a week from them would draw a part of it as if it were all. One range at a time, the latest asked;
 * nothing is asked while no such view is on screen. Asked again when the pushed lists change while the
 * view is visible, at most once a TIMELINE_HISTORY_REFRESH_MS; a document that is hidden asks nothing, not
 * even the first time (that ask waits for the document to be seen).
 */
import { useEffect, useRef, useSyncExternalStore } from 'react';

import type { RunHistory, RunHistoryResult } from '../../../../core/src/messages.js';
import { TIMELINE_HISTORY_REFRESH_MS } from '../../constants.js';

/** How a request leaves (the panel hands its transport in: the office store, which takes the answers, loads no transport). */
export type SendRunHistory = (msg: RunHistory) => void;

export interface HistoryState {
  from: number;
  to: number;
  /** null: asked, not answered yet (or the answer was a refusal). */
  result: RunHistoryResult | null;
  failed: boolean;
}

let state: HistoryState | null = null;
let send: SendRunHistory | null = null;
let pending: string | null = null;
let seq = 0;
let askedAt = -Infinity;
/** The pushed lists changed since the last ask. */
let dirty = false;
let timer: number | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

/** The range on screen and its answer (the store's snapshot). */
export const runHistoryState = (): HistoryState | null => state;

/** Ask for [from, to). A new range shows nothing until its answer (another range's runs would sit on the wrong days). */
export function askRunHistory(from: number, to: number): void {
  if (!state || state.from !== from || state.to !== to) {
    state = { from, to, result: null, failed: false };
    emit();
  }
  if (document.hidden) {
    // Not sent while hidden (a page restored in a background tab with a saved 7일): asked on visibilitychange.
    pending = null;
    askedAt = -Infinity;
    dirty = true;
    return;
  }
  const requestId = `run-history-${++seq}`;
  pending = requestId;
  askedAt = Date.now();
  dirty = false;
  send?.({ type: 'runHistory', requestId, from, to });
}

/** The daemon's answer: only the latest request's counts. */
export function runHistoryCame(msg: RunHistoryResult): void {
  if (msg.requestId !== pending || !state) return;
  pending = null;
  state = msg.errorCode ? { ...state, result: null, failed: true } : { ...state, result: msg, failed: false };
  emit();
}

/** Picking the period that is on screen again: ask again now. */
export function askRunHistoryAgain(): void {
  if (state) askRunHistory(state.from, state.to);
}

/** Ask again for the range on screen when the pushed lists changed, the minute is over and the document is seen. */
function refresh(): void {
  if (!dirty || !state || document.hidden) return;
  const wait = askedAt + TIMELINE_HISTORY_REFRESH_MS - Date.now();
  if (wait <= 0) askRunHistory(state.from, state.to);
  else if (timer === null)
    timer = window.setTimeout(() => {
      timer = null;
      refresh();
    }, wait);
}

/** The records of `range` (null: no such view: nothing asked), asked when it opens and refreshed as above. */
export function useRunHistory(sender: SendRunHistory, range: { from: number; to: number } | null, ...pushed: [unknown, unknown, unknown]): HistoryState | null {
  const s = useSyncExternalStore(subscribe, runHistoryState);
  const from = range?.from;
  const to = range?.to;
  useEffect(() => {
    if (from === undefined || to === undefined) return;
    send = sender;
    askRunHistory(from, to);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      document.removeEventListener('visibilitychange', refresh);
      if (timer !== null) window.clearTimeout(timer);
      timer = null;
      dirty = false;
    };
  }, [from, to, sender]);
  const seen = useRef(pushed);
  useEffect(() => {
    if (seen.current.every((x, i) => x === pushed[i])) return;
    seen.current = pushed;
    if (from === undefined) return;
    dirty = true;
    refresh();
    // The three pushed lists are the dependencies (a spread keeps their count fixed).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [from, ...pushed]);
  return range && s && s.from === range.from && s.to === range.to ? s : null;
}

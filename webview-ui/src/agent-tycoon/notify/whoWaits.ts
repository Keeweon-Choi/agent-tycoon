/**
 * T-242: the 알림 window answers one question, "who waits for me". A person is a contact (a Lead or a
 * Worker) that waits.ts says waits for the owner: a permission (its card, the oldest of its requests and its
 * sub-agents', with how many more wait behind) or a question (its words). Rows are people, never events.
 * Permissions first (they hold a running turn), then questions; in each, the longest wait on top, so a
 * person who starts waiting goes to the end of their group. Pure.
 */
import { useMemo, useSyncExternalStore } from 'react';

import { cutAsked } from '../../../../core/src/agent-tycoon/questionTag.js';
import type { CodexTask, MessengerContact, OfficeJob, PermissionWait, QuestionWait } from '../../../../core/src/messages.js';
import { NOTICE_ANSWER_GUARD_MS, NOTICE_OPEN_ALL_MAX } from '../../constants.js';
import { t } from '../../i18n/index.js';
import { useMessenger } from '../messenger/messengerStore.js';
import { splitSentences } from '../messenger/sentences.js';
import { codexKind, jobStatus } from '../panels/jobs.js';
import { useWaitReasons, type WaitReason } from '../waiting.js';
import type { Notice } from './notices.js';

export interface Person {
  agentId: number;
  name: string;
  why: WaitReason;
  /** When the wait started, on the daemon's clock; null when the daemon did not say. */
  since: number | null;
  /** A permission's card (absent: the daemon shows none, e.g. a session that is not ours). */
  card?: PermissionWait;
  /** A question's words and time. */
  question?: QuestionWait;
}

const sinceOf = (why: WaitReason, c: MessengerContact): number | null =>
  (why === 'permission' ? c.permission?.since : c.question?.at) ?? null;

/** Everyone who waits, in the window's order. */
export function whoWaits(
  reasons: Readonly<Record<number, WaitReason>>,
  contacts: readonly MessengerContact[],
): Person[] {
  const people: Person[] = [];
  for (const c of contacts) {
    const why = reasons[c.agentId];
    if (!why) continue;
    people.push({
      agentId: c.agentId,
      name: c.name,
      why,
      since: sinceOf(why, c),
      ...(why === 'permission' && c.permission && { card: c.permission }),
      ...(why === 'question' && c.question && { question: c.question }),
    });
  }
  return people.sort(byWait);
}

const rank = (p: Person) => (p.why === 'permission' ? 0 : 1);

/** The window's order: permissions, then questions; in each the longest wait first (unknown last). */
export const byWait = (a: Person, b: Person): number =>
  rank(a) - rank(b) || (a.since ?? Infinity) - (b.since ?? Infinity) || a.name.localeCompare(b.name);

/** Where the conversation opens for a person's notice: at the message it is about (a question's own time, a
 *  permission's request time; the messenger's notice jump lands on the newest message no later than it), or
 *  at its end when the daemon gave no time. */
export const chatSpot = (p: Person): { at?: number } => (p.since === null ? {} : { at: p.since });

/** What a person asks now: a new key is a new request (its buttons start their guard time again). */
export const requestKey = (p: Person): string =>
  p.why === 'permission' ? `p:${p.card?.toolId ?? ''}` : `q:${p.question?.at ?? ''}`;

// ── Answered here: gone from the list at once, before the daemon's next contacts say so ──

let answered: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();
const answeredKey = (p: Person) => `${p.agentId}|${requestKey(p)}`;

/** The owner's answer to `p`'s request went through: the person counts and shows no more for it (a next request does). */
export function markAnswered(p: Person): void {
  // ponytail: the set only grows (one short string per answer), a page's life of answers is small.
  answered = new Set(answered).add(answeredKey(p));
  listeners.forEach((l) => l());
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** Everyone who waits for the owner, in the window's order: the window, the bell and the dock read this. */
export function useWhoWaits(): Person[] {
  const reasons = useWaitReasons();
  const { contacts } = useMessenger();
  const done = useSyncExternalStore(subscribe, () => answered);
  return useMemo(() => whoWaits(reasons, contacts).filter((p) => !done.has(answeredKey(p))), [reasons, contacts, done]);
}

/**
 * The people shown whole: everyone up to NOTICE_OPEN_ALL_MAX; past it one, the picked one while it still
 * waits, else the top one. (After an answer the picked one is cleared: the top one is open again.)
 */
export function openOnes(people: readonly Person[], picked: number | null): ReadonlySet<number> {
  if (people.length <= NOTICE_OPEN_ALL_MAX) return new Set(people.map((p) => p.agentId));
  const one = people.find((p) => p.agentId === picked) ?? people[0];
  return new Set([one.agentId]);
}

/** A request's buttons answer only once it has been on screen NOTICE_ANSWER_GUARD_MS. */
export const pressReady = (shownAt: number, now: number): boolean => now - shownAt >= NOTICE_ANSWER_GUARD_MS;

/** 허용/거부 answer this card here: it names a request, and an ACP card offers both once-options
 *  (an ACP card without them is answered in the conversation, where its own options show). */
export const answersHere = (card: PermissionWait | undefined): boolean =>
  !!card?.toolId &&
  (!card.options || (card.options.some((o) => o.kind === 'allow_once') && card.options.some((o) => o.kind === 'reject_once')));

/** The bell: the number of people who wait, and the first one's words (or that nobody waits). */
export function bellOf(people: readonly Person[]): { count: number; words: string } {
  const first = people[0];
  return {
    count: people.length,
    words: !first
      ? t('notice.nobody')
      : t(first.why === 'permission' ? 'notice.bellPermission' : 'notice.bellAnswer', { name: first.name }),
  };
}

/** How long ago a wait started: 방금, {n}분 전, {n}시간 전. */
export function waitedFor(since: number, now: number): string {
  const minutes = Math.floor((now - since) / 60_000);
  if (minutes < 1) return t('format.justNow');
  if (minutes < 60) return t('format.minutesAgo', { count: minutes });
  return t('format.hoursAgo', { count: Math.floor(minutes / 60) });
}

/** A wide letter (Hangul, CJK, full width) takes about two narrow ones' room. */
const WIDE = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/u;

/** How wide `text` draws in units (a wide letter counts 2). */
const unitsOf = (text: string): number => Array.from(text).reduce((n, c) => n + (WIDE.test(c) ? 2 : 1), 0);

/** A question's words in `units`: the asking line kept (its end when it alone is longer), the lines
 *  after it cut at the tail (core cutAsked). */
export const askFit = (text: string, units: number): string => cutAsked(text, units, unitsOf, tailFit);

/** The end of `text` that fits `units` (a wide letter counts 2), cut at the front with an ellipsis. */
export function tailFit(text: string, units: number): string {
  const chars = Array.from(text);
  let used = 0;
  let i = chars.length;
  while (i > 0) {
    const w = WIDE.test(chars[i - 1]) ? 2 : 1;
    if (used + w > units) break;
    used += w;
    i--;
  }
  return i === 0 ? text : `\u2026${chars.slice(i).join('').trimStart()}`;
}

/** A folded line's words for a question: the sentence that asks (the last one of the asking line, the
 *  first line of what it asks), never the last item of a list under it. */
export const askingSentence = (text: string): string => {
  const line = text.split('\n', 1)[0];
  return splitSentences(line).at(-1)?.trim() ?? line;
};

// ── The bottom line: finished work the owner has not looked at ──

/** A finished job's or Codex task's notice (the store records them as `job` notices). */
const isWorkEnd = (n: Notice): boolean => n.cause === 'job' && (n.target?.open === 'job' || n.target?.open === 'codex');

/** The notice's own words say it failed (its record is gone): T-0068's wording. */
const FAILED_WORDS = /\uc2e4\ud328|\uc2dc\uac04 \ucd08\uacfc/;

export interface EndedWork {
  /** The notices it counts (newest first): pressing the line reads them. */
  ids: string[];
  failed: number;
  /** The newest failed one's name. */
  failedName: string | null;
}

/** Ended jobs and Codex tasks not looked at yet, and the failed ones among them. */
export function endedWork(
  notices: readonly Notice[],
  jobs: readonly OfficeJob[],
  codex: readonly CodexTask[],
): EndedWork {
  const ended = notices.filter((n) => isWorkEnd(n) && !n.read).sort((a, b) => b.at - a.at);
  const failed = ended.flatMap((n) => {
    const id = n.target && 'id' in n.target ? n.target.id : null;
    if (n.target?.open === 'codex') {
      const task = id ? codex.find((c) => c.id === id) : undefined;
      const bad = task ? codexKind(task) === 'failed' : FAILED_WORDS.test(n.text);
      return bad ? [task?.title ?? n.name] : [];
    }
    const job = id ? jobs.find((j) => (j.id ?? `pid:${j.pid}`) === id) : undefined;
    const kind = job?.ended ? jobStatus(job, 0, false).kind : null;
    const bad = kind ? kind === 'failed' || kind === 'timeout' : FAILED_WORDS.test(n.text);
    return bad ? [job?.label ?? n.name] : [];
  });
  return { ids: ended.map((n) => n.id), failed: failed.length, failedName: failed[0] ?? null };
}

/** T-242: the 알림 window's pure part: who waits, in which order, who is open, the guard, the bell, the bottom line. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { ChatItem, CodexTask, MessengerContact, OfficeJob } from '../../../../core/src/messages.js';
import { NOTICE_ANSWER_GUARD_MS, NOTICE_OPEN_ALL_MAX } from '../../constants.js';
import { getLanguage, setLanguage } from '../../i18n/index.js';
import { jumpStep, jumpTarget } from '../messenger/messengerStore.js';
import type { Notice } from './notices.js';
import {
  answersHere,
  askFit,
  askingSentence,
  bellOf,
  chatSpot,
  endedWork,
  openOnes,
  pressReady,
  requestKey,
  tailFit,
  waitedFor,
  whoWaits,
} from './whoWaits.js';

const contact = (agentId: number, name: string, over: Partial<MessengerContact> = {}): MessengerContact => ({
  agentId,
  name,
  replies: [],
  ...over,
});
const perm = (since: number | undefined, more?: number) => ({
  permission: { toolId: `t${since}`, tool: 'Bash', detail: 'npm test', ...(since !== undefined && { since }), ...(more && { more }) },
});
const ask = (at: number, text = 'Blue or purple?') => ({ question: { text, at } });

let lang: ReturnType<typeof getLanguage>;
beforeEach(() => {
  lang = getLanguage();
  setLanguage('en');
});
afterEach(() => setLanguage(lang));

describe('whoWaits', () => {
  it('lists only the contacts that wait, permissions first, the longest wait on top in each group', () => {
    const contacts = [
      contact(1, 'alpha', ask(300)),
      contact(2, 'beta', perm(200)),
      contact(3, 'gamma'),
      contact(4, 'delta', ask(100)),
      contact(5, 'eps', perm(50)),
    ];
    const people = whoWaits({ 1: 'question', 2: 'permission', 4: 'question', 5: 'permission' }, contacts);
    expect(people.map((p) => p.name)).toEqual(['eps', 'beta', 'delta', 'alpha']);
    expect(people[0]).toMatchObject({ why: 'permission', since: 50, card: { toolId: 't50' } });
    expect(people[2]).toMatchObject({ why: 'question', since: 100, question: { text: 'Blue or purple?' } });
  });

  it('puts a new waiter at the end of its group, and one with no time after the timed ones', () => {
    const before = whoWaits({ 1: 'permission', 2: 'permission' }, [contact(1, 'a', perm(100)), contact(2, 'b', perm(200))]);
    const after = whoWaits({ 1: 'permission', 2: 'permission', 3: 'permission', 4: 'permission' }, [
      contact(4, 'd', perm(undefined)),
      contact(3, 'c', perm(300)),
      contact(1, 'a', perm(100)),
      contact(2, 'b', perm(200)),
    ]);
    expect(before.map((p) => p.name)).toEqual(['a', 'b']);
    expect(after.map((p) => p.name)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('keeps a person with several requests as one row with how many wait behind', () => {
    const [p] = whoWaits({ 7: 'permission' }, [contact(7, 'alpha', perm(10, 2))]);
    expect(p.card?.more).toBe(2);
    expect(requestKey(p)).toBe('p:t10');
  });
});

describe('openOnes', () => {
  const people = (n: number) =>
    whoWaits(
      Object.fromEntries(Array.from({ length: n }, (_, i) => [i + 1, 'permission' as const])),
      Array.from({ length: n }, (_, i) => contact(i + 1, `p${i + 1}`, perm(i + 1))),
    );

  it(`opens everyone up to ${NOTICE_OPEN_ALL_MAX}`, () => {
    expect([...openOnes(people(NOTICE_OPEN_ALL_MAX), null)]).toEqual([1, 2, 3]);
  });

  it('past that opens the top one, a picked one in place, and the top one again once the pick is gone', () => {
    const five = people(5);
    expect([...openOnes(five, null)]).toEqual([1]);
    expect([...openOnes(five, 4)]).toEqual([4]);
    // The picked one was answered (it left), or the pick was cleared after an answer: the top one.
    expect([...openOnes(five.filter((p) => p.agentId !== 4), 4)]).toEqual([1]);
    expect([...openOnes(five, null)]).toEqual([1]);
  });
});

describe('the answer guard', () => {
  it('ignores a press until the request has been on screen the guard time', () => {
    expect(pressReady(1000, 1000)).toBe(false);
    expect(pressReady(1000, 1000 + NOTICE_ANSWER_GUARD_MS - 1)).toBe(false);
    expect(pressReady(1000, 1000 + NOTICE_ANSWER_GUARD_MS)).toBe(true);
  });
});

describe('answersHere', () => {
  const once = (kind: 'allow_once' | 'reject_once' | 'allow_always') => ({ optionId: kind, name: kind, kind });
  it('a hook card, or an ACP card with both once-options, is answered with the two buttons; others in the conversation', () => {
    expect(answersHere({ toolId: 'hook:x:1' })).toBe(true);
    expect(answersHere({ toolId: 'acp:x:1', options: [once('allow_once'), once('reject_once')] })).toBe(true);
    expect(answersHere({ toolId: 'acp:x:1', options: [once('allow_always'), once('reject_once')] })).toBe(false);
    expect(answersHere({ toolId: 'acp:x:1', options: [once('allow_once')] })).toBe(false);
    expect(answersHere({ toolId: '' })).toBe(false);
    expect(answersHere(undefined)).toBe(false);
  });
});

describe('bellOf', () => {
  it('counts the people who wait and names the first', () => {
    const people = whoWaits({ 1: 'question', 2: 'permission' }, [contact(1, 'beta', ask(1)), contact(2, 'alpha', perm(5))]);
    expect(bellOf(people)).toEqual({ count: 2, words: 'alpha waits for permission' });
    expect(bellOf(people.slice(1))).toEqual({ count: 1, words: 'beta waits for your answer' });
    expect(bellOf([])).toEqual({ count: 0, words: 'Nobody is waiting for you' });
  });
});

describe('words', () => {
  it('cuts a long question at the front and keeps a short one whole', () => {
    expect(tailFit('short one?', 20)).toBe('short one?');
    expect(tailFit('a b c d e f g h i j k l m n o p q r s t u v w x y z?', 10)).toBe('\u2026v w x y z?');
    // A wide letter counts two.
    expect(tailFit('\uac00\ub098\ub2e4\ub77c\ub9c8', 6)).toBe('\u2026\ub2e4\ub77c\ub9c8');
  });

  it('takes the sentence that asks for a folded row, not the list under it', () => {
    expect(askingSentence('I fixed the buttons. Blue or purple?')).toBe('Blue or purple?');
    expect(askingSentence('Done. Which one?\n- red\n- blue')).toBe('Which one?');
  });

  it('cuts a long question at the tail, never its asking line', () => {
    const list = `Which one?\n${['red', 'blue', 'green', 'black', 'white'].map((c) => `- ${c} buttons everywhere`).join('\n')}`;
    const fit = askFit(list, 60);
    expect(fit.split('\n')[0]).toBe('Which one?');
    expect(fit.endsWith('\n\u2026')).toBe(true);
    expect(fit.length).toBeLessThan(list.length);
  });

  it('says how long ago a wait started', () => {
    expect(waitedFor(0, 30_000)).toBe('Just now');
    expect(waitedFor(0, 6 * 60_000)).toBe('6 min ago');
    expect(waitedFor(0, 125 * 60_000)).toBe('2 hr ago');
  });
});

describe('endedWork', () => {
  const notice = (id: string, over: Partial<Notice>): Notice => ({
    id,
    cause: 'job',
    agentId: null,
    name: id,
    text: '',
    at: 0,
    read: false,
    ...over,
  });
  const job = (over: Partial<OfficeJob>): OfficeJob => ({ pid: 1, ...over }) as OfficeJob;

  it('counts the finished jobs and Codex tasks not looked at, the failed ones and the newest failed name', () => {
    const notices = [
      notice('n1', { at: 1, target: { open: 'job', id: 'j1' } }),
      notice('n2', { at: 2, target: { open: 'job', id: 'j2' } }),
      notice('n3', { at: 3, target: { open: 'codex', id: 'c1' } }),
      notice('n4', { at: 4, target: { open: 'job', id: 'gone' }, text: 'npm run e2e \uc2e4\ud328' }),
      notice('read', { at: 5, read: true, target: { open: 'job', id: 'j2' } }),
      notice('reset', { at: 6, target: { open: 'office' } }),
      notice('chat', { at: 7, cause: 'reply', target: { open: 'job', id: 'j1' } }),
    ];
    const jobs = [
      job({ id: 'j1', label: 'build', ended: '2026-12-08T10:00:00Z', exit: 0 }),
      job({ id: 'j2', label: 'npm test', ended: '2026-12-08T10:00:00Z', exit: 1 }),
    ];
    const codex = [{ id: 'c1', project: 'p', state: 'failed', title: 'refactor' } as CodexTask];
    expect(endedWork(notices, jobs, codex)).toEqual({ ids: ['n4', 'n3', 'n2', 'n1'], failed: 3, failedName: 'n4' });
    expect(endedWork([], jobs, codex)).toEqual({ ids: [], failed: 0, failedName: null });
  });
});

describe('T-252: a press on a notice opens the conversation at the message it is about', () => {
  const T = 1_000_000;
  const row = (kind: ChatItem['kind'], at: number, text: string): ChatItem => ({ kind, at, text, id: `${at}-${text}` }) as ChatItem;
  // The question is the middle assistant message; a tool line and a later message come after it.
  const items = [
    row('user', T, 'start'),
    row('assistant', T + 1_000, 'Blue or purple?'),
    row('tool', T + 1_500, 'Bash: ls'),
    row('assistant', T + 2_000, 'a later note'),
  ];
  const people = (c: MessengerContact, why: 'question' | 'permission') => whoWaits({ [c.agentId]: why }, [c])[0];

  it('seeks a question by its own time and a permission by its request time', () => {
    expect(chatSpot(people(contact(1, 'alpha', ask(T + 1_000)), 'question'))).toEqual({ at: T + 1_000 });
    expect(chatSpot(people(contact(2, 'beta', perm(T + 1_800)), 'permission'))).toEqual({ at: T + 1_800 });
  });

  it('opens at the end (no time to seek) when the daemon gave none', () => {
    expect(chatSpot(people(contact(3, 'gamma', perm(undefined)), 'permission'))).toEqual({});
  });

  it('lands on the question itself, not on a later message, and a permission on the message before its tool line', () => {
    const q = chatSpot(people(contact(1, 'alpha', ask(T + 1_000)), 'question')).at!;
    const live = { live: true, historyDone: true, waitedOut: false };
    expect(jumpStep(items, { at: q }, live)).toEqual({ step: 'found', item: items[1] });
    expect(jumpTarget(items, q)?.text).toBe('Blue or purple?');
    expect(jumpTarget(items, T + 1_800)?.text).toBe('Blue or purple?');
  });
});

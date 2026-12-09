import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { NOTICE_COOLDOWN_MS } from '../../../../core/src/constants.js';
import type { OfficeEvent, OfficeSnapshot } from '../../../../core/src/messages.js';
import { NOTICE_PAIR_MS, NOTICE_PULSE_MS } from '../../constants.js';
import { t } from '../../i18n/index.js';
import type { OfficeState } from '../../office/engine/officeState.js';
import { publishCharacterVisual } from '../ez/visuals.js';
import { hudGetSnapshot } from '../hud/hudStore.js';
import {
  closeMessenger,
  messengerGetSnapshot,
  messengerResetForTests,
  openMessenger,
  showMessengerList,
  showRoom,
} from '../messenger/messengerStore.js';
import { agtyHandleMessage, agtyResetForTests } from '../officeStore.js';
import { runsProject, setRunsProject } from '../panels/runsFilter.js';
import {
  agtyNotice,
  agtyNoticeEvent,
  agtyNoticeReplay,
  agtyReplyNotice,
  bindNoticeOffice,
  DEFAULT_SETTINGS,
  markNoticeRead,
  markRead,
  type Notice,
  noticeGoesTo,
  noticePulse,
  noticeSnapshot,
  noticesResetForTests,
  noticeVerdict,
  setNoticeSettings,
  syncNoticesFromStorage,
  waitingNoticeCause,
} from './notices.js';
import { openTarget } from './openTarget.js';

const T0 = 1_800_000_000_000;
const ASK_AFTER_MS = 48_000;
const unread = (items: Notice[]) => items.filter((n) => !n.read).length;
const ev = (over: Partial<Parameters<typeof noticeVerdict>[0]> = {}) => ({
  cause: 'turnEnd' as const,
  target: '7',
  who: 'orchestrator' as const,
  at: T0,
  ...over,
});

describe('waiting status notice causes', () => {
  it('separates questions from idle prompts', () => {
    expect(waitingNoticeCause({ question: true })).toBe('question');
    expect(waitingNoticeCause({ awaitingInput: true })).toBeNull();
    expect(waitingNoticeCause({})).toBe('turnEnd');
  });
});

describe('notice rules (T-0039, FR-NTF-003/005)', () => {
  it('cooldown: the same kind for the same character at most once per 5 minutes', () => {
    const last = new Map<string, number>();
    expect(noticeVerdict(ev(), DEFAULT_SETTINGS, last, false)).toBe('loud');
    expect(noticeVerdict(ev({ at: T0 + 60_000 }), DEFAULT_SETTINGS, last, false)).toBe('cooldown');
    // Another kind, another character: their own clocks.
    expect(noticeVerdict(ev({ cause: 'permission' }), DEFAULT_SETTINGS, last, false)).toBe('loud');
    expect(noticeVerdict(ev({ target: '8' }), DEFAULT_SETTINGS, last, false)).toBe('loud');
    expect(noticeVerdict(ev({ cause: 'permission', at: T0 + ASK_AFTER_MS }), DEFAULT_SETTINGS, last, false)).toBe(
      'cooldown',
    );
  });

  for (const { label, push } of [
    { label: 'screen', push: false },
    { label: 'Web Push', push: true },
  ]) {
    it(`${label}: a question does not cool down a permission ask`, () => {
      const last = new Map<string, number>();
      expect(noticeVerdict(ev({ cause: 'question' }), DEFAULT_SETTINGS, last, false, push)).toBe('loud');
      expect(
        noticeVerdict(ev({ cause: 'permission', at: T0 + ASK_AFTER_MS }), DEFAULT_SETTINGS, last, false, push),
      ).toBe('loud');
    });

    it(`${label}: a permission ask does not cool down a question`, () => {
      const last = new Map<string, number>();
      expect(noticeVerdict(ev({ cause: 'permission' }), DEFAULT_SETTINGS, last, false, push)).toBe('loud');
      expect(
        noticeVerdict(ev({ cause: 'question', at: T0 + ASK_AFTER_MS }), DEFAULT_SETTINGS, last, false, push),
      ).toBe('loud');
    });

    it(`${label}: a permission ask still cools down another permission ask`, () => {
      const last = new Map<string, number>();
      expect(noticeVerdict(ev({ cause: 'permission' }), DEFAULT_SETTINGS, last, false, push)).toBe('loud');
      expect(
        noticeVerdict(ev({ cause: 'permission', at: T0 + ASK_AFTER_MS }), DEFAULT_SETTINGS, last, false, push),
      ).toBe('cooldown');
    });
  }

  it('each kind can be turned off', () => {
    const off = { ...DEFAULT_SETTINGS, kinds: { turnEnd: false, attention: true, job: false } };
    const last = new Map<string, number>();
    expect(noticeVerdict(ev(), off, last, false)).toBe('off');
    expect(noticeVerdict(ev({ cause: 'job' }), off, last, false)).toBe('off');
    expect(noticeVerdict(ev({ cause: 'permission' }), off, last, false)).toBe('loud');
    expect(last.size).toBe(1); // what was off does not start a cooldown
  });

  it('nothing loud for the character you are looking at', () => {
    const last = new Map<string, number>();
    expect(noticeVerdict(ev(), DEFAULT_SETTINGS, last, true)).toBe('quiet');
    // You saw it: the cooldown runs from there.
    expect(noticeVerdict(ev({ at: T0 + 1_000 }), DEFAULT_SETTINGS, last, false)).toBe('cooldown');
  });

  it('turn ends come from orchestrators only, unless sub-agents are asked for', () => {
    const last = new Map<string, number>();
    for (const who of ['subagent', 'teammate'] as const) {
      expect(noticeVerdict(ev({ who, target: who }), DEFAULT_SETTINGS, last, false)).toBe('off');
      // Their permission asks still count.
      expect(
        noticeVerdict(ev({ who, target: who, cause: 'permission' }), DEFAULT_SETTINGS, last, false),
      ).toBe('loud');
    }
    const withSubs = { ...DEFAULT_SETTINGS, subagents: true };
    expect(noticeVerdict(ev({ who: 'teammate', target: 'x' }), withSubs, last, false)).toBe('loud');
    expect(noticeVerdict(ev({ who: 'visitor', target: 'v' }), DEFAULT_SETTINGS, last, false)).toBe(
      'loud',
    );
  });
});

/** A office with `veteran` (agent 7) and the office's characters. */
function setup(selected: number | null = null) {
  noticesResetForTests();
  agtyResetForTests();
  agtyHandleMessage({
    type: 'officeSnapshot',
    capabilities: ['ls'],
    orchestrators: [{ name: 'veteran', agentId: 7 }],
    tabs: [],
  } as unknown as OfficeSnapshot);
  const characters = new Map<number, Record<string, unknown>>([
    [7, { id: 7 }],
    [8, { id: 8 }],
    [9, { id: 9, leadAgentId: 7, agentName: 'scout' }],
  ]);
  bindNoticeOffice(() => ({ characters, selectedAgentId: selected }) as unknown as OfficeState);
}

describe('notices in the office', () => {
  beforeEach(() => setup());

  it('a turn end: a toast naming the character, a pulse, an unread line', () => {
    expect(agtyNotice(7, 'turnEnd', T0)).toBe(true);
    const { toast, items } = noticeSnapshot();
    expect(toast).toMatchObject({
      name: 'veteran',
      text: 'Finished its work',
      cause: 'turnEnd',
    });
    expect(unread(items)).toBe(1);
    expect(noticePulse(7, T0 + 1_000)).toBe(1_000);
    expect(noticePulse(7, T0 + NOTICE_PULSE_MS)).toBeNull();
    // Within the cooldown: nothing new.
    agtyNotice(7, 'turnEnd', T0 + 1_000);
    expect(noticeSnapshot().items).toHaveLength(1);
  });

  it('a turn end names the Task the character works on, else its last activity, else the plain line', () => {
    agtyHandleMessage({
      type: 'taskBoard',
      tasks: [
        {
          id: 'T-1',
          project: 'veteran',
          title: '**Notice** UI',
          status: 'doing',
          updatedAt: '2026-11-01T00:00:00Z',
          assignee: { assignmentId: 'a', name: 'veteran' },
        },
      ],
    } as never);
    agtyNotice(7, 'turnEnd', T0);
    expect(noticeSnapshot().toast).toMatchObject({ text: "Finished 'Notice UI'" });
    agtyHandleMessage({ type: 'taskBoard', tasks: [] } as never);
    publishCharacterVisual(7, { icon: 'x', text: 'Running tests', prop: null, ring: 'working' });
    agtyNotice(7, 'turnEnd', T0 + NOTICE_COOLDOWN_MS);
    expect(noticeSnapshot().toast).toMatchObject({ text: 'Finished its work \u00b7 Running tests' });
    publishCharacterVisual(7, undefined);
  });

  it('K1: an engine Worker\'s turn end makes no owner notice; its permission ask comes at once', () => {
    agtyHandleMessage({
      type: 'engineState',
      projects: [{ name: 'veteran', role: 'worker', folder: '/w', room: 'r' }],
    } as never);
    try {
      agtyNotice(7, 'turnEnd', T0);
      expect(noticeSnapshot().items).toHaveLength(0);
      agtyNotice(7, 'permission', T0);
      expect(noticeSnapshot().toast).toMatchObject({ name: 'veteran', cause: 'permission' });
    } finally {
      agtyHandleMessage({ type: 'engineState', projects: [] } as never);
    }
    // Negative control: the same character as a Lead (no role) still notifies its turn end.
    agtyNotice(7, 'turnEnd', T0 + NOTICE_COOLDOWN_MS);
    expect(noticeSnapshot().toast).toMatchObject({ cause: 'turnEnd' });
  });

  it('a teammate turn end is noise by default; with the setting it is a notice', () => {
    agtyNotice(9, 'turnEnd', T0);
    expect(noticeSnapshot().items).toHaveLength(0);
    setNoticeSettings({ ...DEFAULT_SETTINGS, subagents: true });
    agtyNotice(9, 'turnEnd', T0);
    expect(noticeSnapshot().toast).toMatchObject({ name: 'scout' });
  });

  it('the selected character still toasts: selecting it is not reading its chat', () => {
    setup(7);
    agtyNotice(7, 'permission', T0);
    const { toast, items } = noticeSnapshot();
    expect(toast).toMatchObject({ text: 'Waiting for your permission' });
    expect(items[0]).toMatchObject({ text: 'Waiting for your permission', read: false });
  });

  it('no agty office: upstream keeps its chime', () => {
    agtyResetForTests();
    expect(agtyNotice(7, 'turnEnd', T0)).toBe(false);
  });

  it('a job that ended is a notice; the replayed history is not', () => {
    const base = { type: 'officeEvent' as const, source: null, name: 'veteran' };
    agtyNoticeReplay('h1', T0); // a connection's snapshot, its feed right behind
    agtyNoticeEvent(
      { ...base, ts: new Date(T0 - 1_000).toISOString(), kind: 'job_end', summary: 'old' },
      T0,
    );
    agtyNoticeEvent({ ...base, ts: new Date(T0).toISOString(), kind: 'turn_end', summary: 'x' }, T0);
    expect(noticeSnapshot().items).toHaveLength(0);
    agtyNoticeEvent(
      {
        ...base,
        ts: new Date(T0 + 5_000).toISOString(),
        kind: 'job_end',
        summary: '\uc791\uc5c5 \ub05d: veteran (exit 0)',
      },
      T0 + 5_000,
    );
    expect(noticeSnapshot().toast).toMatchObject({
      cause: 'job',
      agentId: 7,
      text: '\uc791\uc5c5 \ub05d: veteran (exit 0)',
    });
  });

  describe('a job end is announced once, when it ended (owner 11-06: #40 came back as new)', () => {
    const base = { type: 'officeEvent' as const, source: null, name: 'agent-tycoon' };
    const end = (at: number, summary: string): OfficeEvent => ({
      ...base,
      ts: new Date(at).toISOString(),
      kind: 'job_end',
      summary,
    });
    const HOUR = 3_600_000;

    it('a slow replay, a full list and a restart never bring an old end back', () => {
      agtyNoticeReplay('h1', T0);
      // The browser held the old end's notice, then 50 newer ones pushed it off the list.
      agtyNoticeEvent(end(T0 + 1_000, 'old #40'), T0 + 1_000);
      for (let i = 0; i < 50; i++) agtyNoticeEvent(end(T0 + HOUR * (i + 1), `n${i}`), T0 + HOUR * (i + 1));
      expect(noticeSnapshot().items.some((n) => n.text === 'old #40')).toBe(false);
      const shown = noticeSnapshot().items.length;
      // Daemon restart: the same feed again, oldest first, and the page was busy for far longer
      // than any replay window before the old end came through.
      const later = T0 + 60 * HOUR;
      agtyNoticeReplay('h1', later);
      agtyNoticeEvent(end(T0 + 1_000, 'old #40'), later + 30_000);
      for (let i = 0; i < 50; i++) agtyNoticeEvent(end(T0 + HOUR * (i + 1), `n${i}`), later + 30_000);
      expect(noticeSnapshot().items).toHaveLength(shown);
      expect(noticeSnapshot().items.some((n) => n.text === 'old #40')).toBe(false);
    });

    it('an end that happened while the browser was away is announced once, with its end time', () => {
      agtyNoticeReplay('h1', T0);
      agtyNoticeEvent(end(T0 + 1_000, 'seen'), T0 + 1_000);
      const ended = T0 + 10 * 60_000;
      const back = T0 + 20 * 60_000;
      agtyNoticeReplay('h1', back); // reconnect
      agtyNoticeEvent(end(T0 + 1_000, 'seen'), back);
      agtyNoticeEvent(end(ended, 'missed'), back);
      expect(noticeSnapshot().items.map((n) => [n.text, n.at])).toEqual([
        ['missed', ended],
        ['seen', T0 + 1_000],
      ]);
      agtyNoticeReplay('h1', back + 1_000); // and again: the same feed, nothing new
      agtyNoticeEvent(end(T0 + 1_000, 'seen'), back + 1_000);
      agtyNoticeEvent(end(ended, 'missed'), back + 1_000);
      expect(noticeSnapshot().items).toHaveLength(2);
    });
  });

  it('T-242: every job end is recorded unread; a second of one agent in the cooldown alerts nothing', () => {
    const base = { type: 'officeEvent' as const, source: null, name: 'veteran' };
    agtyNoticeEvent({ ...base, ts: new Date(T0).toISOString(), kind: 'job_end', summary: 'echo fail' }, T0);
    const first = noticeSnapshot().toast;
    agtyNoticeEvent({ ...base, ts: new Date(T0 + 1).toISOString(), kind: 'job_end', summary: 'train stop' }, T0 + 1);
    expect(noticeSnapshot().items.map((n) => [n.text, n.read])).toEqual([
      ['train stop', false],
      ['echo fail', false],
    ]);
    expect(noticeSnapshot().toast).toBe(first); // the second alerts nothing
  });

  it('T-242: two job ends in the same second (the feed keeps whole seconds) are two; a replay of them is none', () => {
    const base = { type: 'officeEvent' as const, source: null, name: 'veteran', ts: new Date(T0 + 5_000).toISOString() };
    agtyNoticeReplay('h1', T0);
    agtyNoticeEvent({ ...base, kind: 'job_end', summary: 'echo ok' }, T0 + 5_000);
    agtyNoticeEvent({ ...base, kind: 'job_end', summary: 'echo fail' }, T0 + 5_000);
    expect(noticeSnapshot().items.map((n) => n.text)).toEqual(['echo fail', 'echo ok']);
    agtyNoticeReplay('h1', T0 + 6_000); // the connection came back: the feed again
    agtyNoticeEvent({ ...base, kind: 'job_end', summary: 'echo ok' }, T0 + 6_000);
    agtyNoticeEvent({ ...base, kind: 'job_end', summary: 'echo fail' }, T0 + 6_000);
    expect(noticeSnapshot().items).toHaveLength(2);
  });

  it('T-242: one command ending twice (the same words, two refs) is two; the same ref again is one', () => {
    const base = { type: 'officeEvent' as const, source: null, name: 'veteran', kind: 'job_end', summary: 'echo ok' };
    agtyNoticeEvent({ ...base, ts: new Date(T0).toISOString(), ref: 'pid:1' }, T0);
    agtyNoticeEvent({ ...base, ts: new Date(T0 + 2_000).toISOString(), ref: 'pid:2' }, T0 + 2_000);
    expect(noticeSnapshot().items.map((n) => noticeGoesTo(n))).toEqual([
      { open: 'job', id: 'pid:2' },
      { open: 'job', id: 'pid:1' },
    ]);
    setup();
    agtyNoticeEvent({ ...base, ts: new Date(T0).toISOString(), ref: 'pid:1' }, T0);
    agtyNoticeEvent({ ...base, ts: new Date(T0 + 1).toISOString(), ref: 'pid:1' }, T0 + 1); // the other tab's
    expect(noticeSnapshot().items).toHaveLength(1);
  });

  it('NOTICE-DEDUP: a job or Codex run starting is no notice; its end is one', () => {
    const base = { type: 'officeEvent' as const, source: null, name: 'veteran' };
    for (const kind of ['job_start', 'codex_start'])
      agtyNoticeEvent({ ...base, ts: new Date(T0).toISOString(), kind, summary: 'start' }, T0);
    expect(noticeSnapshot()).toMatchObject({ items: [], toast: null });
    agtyNoticeEvent(
      { ...base, ts: new Date(T0 + 1).toISOString(), kind: 'job_end', summary: 'end' },
      T0 + 1,
    );
    expect(noticeSnapshot().items.map((n) => n.cause)).toEqual(['job']);
  });

  it('an owner sent message never makes an in-app notice', () => {
    agtyNoticeEvent(
      {
        type: 'officeEvent',
        source: 'gui:phone',
        name: null,
        ts: new Date(T0).toISOString(),
        kind: 'send',
        summary: 'owner message',
      },
      T0,
    );
    expect(noticeSnapshot()).toMatchObject({ items: [], toast: null });
  });

  it('C6: a delegation waiting for approval is an ask that opens the workbench on its project', () => {
    agtyNoticeEvent(
      { type: 'officeEvent', source: 'mcp', name: 'veteran', ts: new Date(T0).toISOString(), kind: 'delegation_approval', summary: 'x' },
      T0,
    );
    expect(noticeSnapshot().toast).toMatchObject({
      cause: 'permission',
      agentId: 7,
      text: t('approvals.notice'),
      target: { open: 'workbench', project: 'veteran' },
    });
  });

  it('C6: a new Worker that did not start is an ask naming it and its waiting Task', () => {
    agtyNoticeEvent(
      { type: 'officeEvent', source: 'mcp', name: 'veteran', ts: new Date(T0).toISOString(), kind: 'delegation_start_failed', summary: 'w1 T-5' },
      T0,
    );
    expect(noticeSnapshot().toast).toMatchObject({ cause: 'permission', text: 'w1 T-5', target: { open: 'workbench', project: 'veteran' } });
  });

  it('an early reset uses its structured provider and period, without repeating the name', () => {
    agtyNoticeEvent(
      {
        type: 'officeEvent',
        ts: new Date(T0).toISOString(),
        kind: 'usage_reset_early',
        summary: 'untrusted localized summary',
        provider: 'codex',
        providerName: 'Codex',
        period: '5h',
      },
      T0,
    );
    expect(noticeSnapshot().toast).toMatchObject({
      name: 'Codex',
      text: '5-hour usage was reset early',
    });
    expect(noticeSnapshot().toast?.text).not.toContain('Codex');
  });
});

describe('messenger replies (T-0043)', () => {
  beforeEach(() => {
    setup();
    closeMessenger();
  });
  const reply = (at: number, preview = '\ubc30\ud3ec \ub05d\ub0ac\uc5b4\uc694') =>
    agtyReplyNotice({ agentId: 7, name: 'veteran', preview }, at);

  it('a reply in a conversation not on screen: a 💬 notice with its first line', () => {
    reply(T0);
    expect(noticeSnapshot().toast).toMatchObject({
      cause: 'reply',
      name: 'veteran',
      text: '\ubc30\ud3ec \ub05d\ub0ac\uc5b4\uc694',
    });
    expect(noticePulse(7, T0)).toBe(0);
  });

  it('the new reply of a closed conversation reaches the notices from the messenger', () => {
    const contacts = (replies: string[]) =>
      agtyHandleMessage({
        type: 'messengerContacts',
        contacts: [{ agentId: 7, name: 'veteran', replies, preview: '\ub9ac\ubdf0 \ub05d' }],
      });
    contacts([`${T0}-a-0`]);
    contacts([`${T0}-a-0`, `${T0 + 1}-b-0`]);
    expect(noticeSnapshot().toast).toMatchObject({ cause: 'reply', text: '\ub9ac\ubdf0 \ub05d' });
  });

  it('T-238: reading its conversation in the messenger reads its reply and turn-end notices, not its asks', () => {
    agtyHandleMessage({
      type: 'messengerContacts',
      contacts: [{ agentId: 7, name: 'veteran', replies: [`${T0}-a-0`], lastAt: T0 }],
    });
    agtyNotice(7, 'turnEnd', T0);
    reply(T0 + NOTICE_COOLDOWN_MS);
    agtyNotice(7, 'permission', T0 + NOTICE_COOLDOWN_MS + 1_000);
    agtyNotice(8, 'permission', T0 + NOTICE_COOLDOWN_MS + 2_000); // another character's
    expect(unread(noticeSnapshot().items)).toBe(4);
    openMessenger(7);
    expect(noticeSnapshot().items.filter((n) => !n.read).map((n) => [n.agentId, n.cause])).toEqual([
      [8, 'permission'],
      [7, 'permission'],
    ]);
  });

  it('its conversation on screen: listed as read, no toast', () => {
    openMessenger(7);
    reply(T0);
    expect(noticeSnapshot().toast).toBeNull();
    expect(noticeSnapshot().items[0]).toMatchObject({ cause: 'reply', read: true });
  });

  it('\uba54\uc2e0\uc800 \ub2f5\uc7a5 can be turned off (the turn end then stays)', () => {
    setNoticeSettings({ ...DEFAULT_SETTINGS, kinds: { ...DEFAULT_SETTINGS.kinds, reply: false } });
    reply(T0);
    expect(noticeSnapshot().items).toHaveLength(0);
    agtyNotice(7, 'turnEnd', T0 + 1_000);
    expect(noticeSnapshot().toast).toMatchObject({ cause: 'turnEnd' });
  });

  it('a turn end and its reply together are one notice, the reply', () => {
    agtyNotice(7, 'turnEnd', T0);
    const turnEnd = noticeSnapshot().toast!;
    reply(T0 + 2_000);
    const { items, toast } = noticeSnapshot();
    expect(items.map((n) => n.cause)).toEqual(['reply']);
    expect(toast).toMatchObject({ cause: 'reply', text: '\ubc30\ud3ec \ub05d\ub0ac\uc5b4\uc694' });
    // Same toast, new words: no second toast mounts.
    expect(toast!.id).toBe(turnEnd.id);
    // The other order: the reply first, its turn end dropped.
    setup();
    reply(T0);
    agtyNotice(7, 'turnEnd', T0 + 3_000);
    expect(noticeSnapshot().items.map((n) => n.cause)).toEqual(['reply']);
    // Far apart they are two events.
    agtyNotice(7, 'turnEnd', T0 + NOTICE_PAIR_MS + 1);
    expect(noticeSnapshot().items.map((n) => n.cause)).toEqual(['turnEnd', 'reply']);
  });

  it('NOTICE-DEDUP: text written mid-turn, then the turn ends much later: the reply only', () => {
    reply(T0);
    agtyNotice(7, 'turnEnd', T0 + 10 * 60_000);
    expect(noticeSnapshot().items.map((n) => n.cause)).toEqual(['reply']);
    // The next turn wrote nothing: its end is a notice again.
    agtyNotice(7, 'turnEnd', T0 + 20 * 60_000);
    expect(noticeSnapshot().items.map((n) => n.cause)).toEqual(['turnEnd', 'reply']);
  });

  it('NOTICE-DEDUP: a reply that follows its turn end does not hide the next turn end', () => {
    agtyNotice(7, 'turnEnd', T0);
    reply(T0 + 2_000);
    expect(noticeSnapshot().items.map((n) => n.cause)).toEqual(['reply']);
    agtyNotice(7, 'turnEnd', T0 + 10 * 60_000);
    expect(noticeSnapshot().items.map((n) => n.cause)).toEqual(['turnEnd', 'reply']);
  });

  it('NOTICE-DEDUP: a turn with no text keeps its turn end', () => {
    agtyNotice(7, 'turnEnd', T0);
    expect(noticeSnapshot().items.map((n) => n.cause)).toEqual(['turnEnd']);
  });
});

describe('read marks and where a notice opens (T-0043, 10-22 01:3x)', () => {
  /** veteran (7) is a lead with a background session; 9 is its teammate scout. */
  function withChat(chat: boolean) {
    setup();
    agtyHandleMessage({
      type: 'officeSnapshot',
      capabilities: ['ls'],
      chat,
      orchestrators: [{ name: 'veteran', agentId: 7, bg: { id: 'a0000016', state: 'blocked' } }],
      tabs: [],
    } as unknown as OfficeSnapshot);
  }

  it('a notice is read when clicked (markRead); nothing else reads them', () => {
    withChat(true);
    agtyNotice(7, 'turnEnd', T0);
    agtyNotice(7, 'permission', T0 + 1);
    const [perm, turn] = noticeSnapshot().items;
    expect(unread(noticeSnapshot().items)).toBe(2);
    markRead(turn.id);
    expect(noticeSnapshot().items.map((n) => n.read)).toEqual([false, true]);
    expect(perm.id).not.toBe(turn.id);
  });

  it('targets: a lead → its conversation (a permission ask of a background session: the terminal too); others → the character', () => {
    withChat(true);
    agtyNotice(7, 'turnEnd', T0);
    agtyNotice(7, 'permission', T0 + 1);
    agtyNotice(9, 'permission', T0 + 2);
    const [scout, perm, turn] = noticeSnapshot().items;
    expect(noticeGoesTo(turn)).toEqual({ open: 'chat', lead: 'veteran', at: T0 });
    expect(noticeGoesTo(perm)).toEqual({
      open: 'chat',
      lead: 'veteran',
      terminal: true,
      at: T0 + 1,
    });
    expect(noticeGoesTo(scout)).toEqual({ open: 'agent', agentId: 9 });
    // Chat off: no messenger, the character as before.
    withChat(false);
    agtyNotice(7, 'turnEnd', T0);
    expect(noticeGoesTo(noticeSnapshot().items[0])).toEqual({ open: 'agent', agentId: 7 });
    // A list saved before targets existed: the character.
    expect(noticeGoesTo({ ...noticeSnapshot().items[0], target: undefined })).toEqual({
      open: 'agent',
      agentId: 7,
    });
  });

  it('targets: a job end → its card in \uc791\uc5c5, a Codex end → its task', () => {
    withChat(true);
    const base = { type: 'officeEvent' as const, source: null, name: 'veteran' };
    const ts = new Date(T0).toISOString();
    agtyNoticeEvent(
      { ...base, ts, kind: 'job_end', summary: '\uc791\uc5c5 \ub05d', ref: 'pid:4242' },
      T0,
    );
    agtyNoticeEvent(
      { ...base, name: null, ts, kind: 'codex_end', summary: 'Codex c1 \ub05d', ref: 'c1' },
      T0 + 1,
    );
    const [codex, job] = noticeSnapshot().items;
    expect(noticeGoesTo(job)).toEqual({ open: 'job', id: 'pid:4242' });
    expect(noticeGoesTo(codex)).toEqual({ open: 'codex', id: 'c1' });
  });

  it('a reply notice names the reply item, so its click lands on it, not on a neighbour', () => {
    withChat(true);
    agtyReplyNotice({ agentId: 7, name: 'veteran', preview: 'x', itemId: `${T0}-a-0` }, T0);
    expect(noticeSnapshot().toast?.target).toMatchObject({
      open: 'chat',
      lead: 'veteran',
      at: T0,
      id: `${T0}-a-0`,
    });
  });

  it('a new reply from the contacts carries the newest reply id', () => {
    withChat(true);
    messengerResetForTests();
    closeMessenger();
    const contacts = (replies: string[]) =>
      agtyHandleMessage({
        type: 'messengerContacts',
        contacts: [{ agentId: 7, name: 'veteran', replies, preview: 'p' }],
      });
    contacts([`${T0}-a-0`]);
    contacts([`${T0}-a-0`, `${T0 + 1}-b-0`]);
    expect(noticeSnapshot().toast?.target).toMatchObject({ id: `${T0 + 1}-b-0` });
  });

  it('opening: the conversation (with the hint), the panel, the character; not yet there → false', () => {
    withChat(true);
    closeMessenger();
    vi.stubGlobal('window', { dispatchEvent: () => true }); // a job opens the 작업실
    const calls: string[] = [];
    let held = false; // the character is out of sight while the page settles
    const deps = {
      goToAgent: (id: number) => !held && calls.push(`go ${id}`) > 0,
      officeHas: (id: number) => id === 7,
    };
    expect(openTarget({ open: 'chat', lead: 'veteran', terminal: true, at: T0 }, deps)).toBe(true);
    expect(hudGetSnapshot().open.messenger).toBe(true);
    expect(messengerGetSnapshot()).toMatchObject({
      active: 7,
      terminalHint: 7,
      pendingJump: { agentId: 7, at: T0 },
    });
    expect(openTarget({ open: 'chat', lead: 'nobody' }, deps)).toBe(false);
    expect(openTarget({ open: 'job', id: 'pid:1' }, deps)).toBe(false); // no jobs yet
    agtyHandleMessage({ type: 'officeJobs', jobs: [] });
    expect(openTarget({ open: 'job', id: 'pid:1' }, deps)).toBe(true);
    expect(openTarget({ open: 'agent', agentId: 7 }, deps)).toBe(true);
    expect(openTarget({ open: 'agent', agentId: 8 }, deps)).toBe(false);
    expect(calls).toEqual(['go 7']);
    // A character held out of sight is not followed: false, so the click is asked again.
    held = true;
    expect(openTarget({ open: 'agent', agentId: 7 }, deps)).toBe(false);
    held = false;
    expect(openTarget({ open: 'agent', agentId: 7 }, deps)).toBe(true);
  });
});

describe('UI-C1: a job or Codex notice opens the runs on the item', () => {
  const deps = { goToAgent: () => true, officeHas: () => true };
  beforeEach(() => {
    setup();
    vi.stubGlobal('window', { dispatchEvent: () => true });
    agtyHandleMessage({
      type: 'officeSnapshot',
      capabilities: ['ls'],
      chat: true,
      orchestrators: [{ name: 'veteran', agentId: 7 }],
      tabs: [],
    } as unknown as OfficeSnapshot);
    agtyHandleMessage({
      type: 'officeJobs',
      jobs: [
        { id: 'j1', project: 'veteran', pid: 1, cmd: 'a', started: null, ended: null },
        { id: 'j2', project: null, pid: 2, cmd: 'b', started: null, ended: null },
      ],
    } as never);
    agtyHandleMessage({
      type: 'codexTasks',
      tasks: [
        { id: 'c1', project: 'veteran', state: 'done' },
        { id: 'c2', project: 'ghost', state: 'running' },
      ],
    } as never);
  });

  it("a job or a Codex run: the status board's runs tab, on every project (owner 11-06 18:24), whatever was filtered", () => {
    setRunsProject('ghost');
    expect(openTarget({ open: 'job', id: 'j1' }, deps)).toBe(true);
    expect([hudGetSnapshot().open.office, hudGetSnapshot().officeTab, runsProject()]).toEqual([true, 'runs', null]);
    setRunsProject('veteran');
    expect(openTarget({ open: 'codex', id: 'c2' }, deps)).toBe(true);
    expect([hudGetSnapshot().officeTab, runsProject()]).toEqual(['runs', null]);
  });
});

describe('ROOM-NOTICE: each member\'s reply in a room is its own notice, like a DM reply', () => {
  const ROOM = '\ucd9c\uc2dc\ud300';
  const contactsAre = (
    room?: string,
    post = 'post0001',
    replies: Record<number, { id: string; text: string }> = {},
  ) =>
    agtyHandleMessage({
      type: 'messengerContacts',
      contacts: [
        { agentId: 7, name: 'veteran' },
        { agentId: 8, name: 'chief' },
      ].map((c) => ({
        ...c,
        replies: [],
        ...(room && { room, roomId: 'release', roomPost: post }),
        ...(replies[c.agentId] && { roomReply: replies[c.agentId] }),
      })),
    });
  const rooms = () =>
    agtyHandleMessage({
      type: 'groupRooms',
      rooms: [{ id: 'release', name: ROOM, members: ['veteran', 'chief'] }],
    });
  beforeEach(() => {
    setup();
    messengerResetForTests();
    agtyHandleMessage({
      type: 'officeSnapshot',
      capabilities: ['ls'],
      chat: true,
      orchestrators: [
        { name: 'veteran', agentId: 7 },
        { name: 'chief', agentId: 8 },
      ],
      tabs: [],
    } as unknown as OfficeSnapshot);
    closeMessenger();
  });

  it('two members answering one post give two notices with their names and previews, opening the room', () => {
    contactsAre(ROOM);
    contactsAre(ROOM, 'post0001', {
      7: { id: 'a1', text: 'I will take it' },
      8: { id: 'b1', text: 'I will review' },
    });
    const { items } = noticeSnapshot();
    expect(items.map((n) => [n.cause, n.agentId, n.name, n.text])).toEqual([
      ['reply', 8, `${ROOM} \u00b7 chief`, 'I will review'],
      ['reply', 7, `${ROOM} \u00b7 veteran`, 'I will take it'],
    ]);
    expect(noticeGoesTo(items[0])).toEqual({ open: 'room', room: 'release' });
    // The turn ends that come with them are the same notices, not more.
    agtyNotice(7, 'turnEnd', Date.now());
    agtyNotice(8, 'turnEnd', Date.now());
    expect(noticeSnapshot().items).toHaveLength(2);
  });

  it('a turn end before the text is the short line naming the member; the text then replaces it', () => {
    contactsAre(ROOM);
    agtyNotice(7, 'turnEnd', Date.now());
    expect(noticeSnapshot().items.map((n) => [n.cause, n.name])).toEqual([
      ['turnEnd', `${ROOM} \u00b7 veteran`],
    ]);
    contactsAre(ROOM, 'post0001', { 7: { id: 'a1', text: 'done, merged' } });
    expect(noticeSnapshot().items.map((n) => [n.cause, n.text])).toEqual([['reply', 'done, merged']]);
  });

  it('a turn end long after the member\'s text adds no second notice', () => {
    contactsAre(ROOM);
    contactsAre(ROOM, 'post0001', { 7: { id: 'a1', text: 'on it' } });
    agtyNotice(7, 'turnEnd', Date.now() + 60_000); // past the pairing window
    expect(noticeSnapshot().items.map((n) => n.cause)).toEqual(['reply']);
  });

  it('a tool-only turn (no text) stays the short line, one per member and post; another post notifies again', () => {
    contactsAre(ROOM);
    agtyNotice(7, 'turnEnd', T0);
    agtyNotice(8, 'turnEnd', T0 + 1_000);
    agtyNotice(7, 'turnEnd', T0 + 2_000); // the same member, the same post
    expect(noticeSnapshot().items.map((n) => n.name)).toEqual([`${ROOM} \u00b7 chief`, `${ROOM} \u00b7 veteran`]);
    contactsAre(ROOM, 'post0002');
    agtyNotice(7, 'turnEnd', T0 + 3_000);
    expect(noticeSnapshot().items).toHaveLength(3);
    contactsAre(ROOM, 'post0001');
    // A permission ask stays the lead's own.
    agtyNotice(7, 'permission', T0 + 4_000);
    expect(noticeGoesTo(noticeSnapshot().items[0])).toEqual({
      open: 'chat',
      lead: 'veteran',
      at: T0 + 4_000,
    });
  });

  it('the first sight of a reply is not news; the owner\'s chat being open does not hide a room reply', () => {
    contactsAre(ROOM, 'post0001', { 7: { id: 'a1', text: 'old' } });
    expect(noticeSnapshot().items).toHaveLength(0);
    openMessenger(7); // veteran's one-to-one chat is on screen
    contactsAre(ROOM, 'post0001', { 7: { id: 'a2', text: 'new' } });
    expect(noticeSnapshot().toast).toMatchObject({ text: 'new', read: false });
  });

  it("a DM turn (no room) notifies the lead as before, and its cooldown is not the room's", () => {
    contactsAre(ROOM);
    agtyNotice(7, 'turnEnd', T0);
    contactsAre();
    agtyNotice(7, 'turnEnd', T0 + 1_000);
    expect(noticeSnapshot().items.map((n) => n.name)).toEqual(['veteran', `${ROOM} \u00b7 veteran`]);
  });

  it('the room on screen: listed as read, no toast; its notice opens the room', () => {
    rooms();
    contactsAre(ROOM);
    showRoom('release');
    agtyNotice(7, 'turnEnd', T0);
    contactsAre(ROOM, 'post0001', { 8: { id: 'b1', text: 'hello' } });
    expect(noticeSnapshot().toast).toBeNull();
    expect(noticeSnapshot().items.map((n) => [n.name, n.read])).toEqual([
      [`${ROOM} \u00b7 chief`, true],
      [`${ROOM} \u00b7 veteran`, true],
    ]);
    showMessengerList();
    const deps = { goToAgent: () => true, officeHas: () => true };
    expect(openTarget({ open: 'room', room: 'nobody' }, deps)).toBe(false);
    expect(openTarget({ open: 'room', room: 'release' }, deps)).toBe(true);
    expect(hudGetSnapshot().open.messenger).toBe(true);
    expect(messengerGetSnapshot()).toMatchObject({
      active: null,
      activeRoom: 'release',
    });
  });
});

describe('U2.7: two tabs of one browser share the notice settings and list', () => {
  const store = new Map<string, string>();
  const fake = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
  };
  beforeEach(() => {
    store.clear();
    vi.stubGlobal('localStorage', fake);
    noticesResetForTests();
  });
  afterEach(() => vi.unstubAllGlobals());

  it('a setting or an emptied list written by the other tab is read, not written over by the next change here', () => {
    const mine = { ...DEFAULT_SETTINGS, sound: true };
    setNoticeSettings(mine);
    const n = (id: string): Notice => ({ id, cause: 'job', agentId: null, name: 'x', text: 't', at: T0, read: false });
    noticesResetForTests();
    store.set('agty.notice-settings', JSON.stringify({ ...mine, sound: false }));
    store.set('agty.notices', JSON.stringify([]));
    syncNoticesFromStorage();
    expect(noticeSnapshot().settings.sound).toBe(false);
    expect(noticeSnapshot().items).toEqual([]);
    // The list the other tab saved is the one this tab now builds on.
    store.set('agty.notices', JSON.stringify([n('a'), n('b')]));
    syncNoticesFromStorage();
    markRead('a');
    expect(JSON.parse(store.get('agty.notices')!).map((i: Notice) => [i.id, i.read])).toEqual([['a', true], ['b', false]]);
  });

  it('a list-only change keeps the settings object, so an open settings screen is not re-sent', () => {
    setNoticeSettings({ ...DEFAULT_SETTINGS, sound: true });
    const before = noticeSnapshot().settings;
    store.set('agty.notices', JSON.stringify([]));
    syncNoticesFromStorage();
    expect(noticeSnapshot().settings).toBe(before);
    expect(noticeSnapshot().settings.kinds).toBe(before.kinds);
  });

  it('the other tab\'s notice for the same cause and character a moment ago is not made twice', () => {
    setup();
    messengerResetForTests(); // earlier suites left a room on the contacts
    const theirs: Notice = { id: 'other-1', cause: 'turnEnd', agentId: 7, name: 'veteran', text: 'Finished its work', at: T0, read: false };
    store.set('agty.notices', JSON.stringify([theirs]));
    syncNoticesFromStorage();
    agtyNotice(7, 'turnEnd', T0 + 2_000);
    expect(noticeSnapshot().items).toEqual([theirs]);
    expect(noticeSnapshot().toast).toBeNull();
    // Minutes later it is a new turn end.
    agtyNotice(7, 'turnEnd', T0 + 2 * NOTICE_COOLDOWN_MS);
    expect(noticeSnapshot().items).toHaveLength(2);
  });

  it('a toast whose id the synced list lacks marks the notice read by where it goes', () => {
    setup();
    messengerResetForTests();
    agtyNotice(7, 'turnEnd', T0);
    const toast = noticeSnapshot().toast!;
    store.set('agty.notices', JSON.stringify([{ ...toast, id: 'other-id' }])); // the other tab's twin
    syncNoticesFromStorage();
    markNoticeRead(toast);
    expect(noticeSnapshot().items.map((i) => i.read)).toEqual([true]);
  });
});

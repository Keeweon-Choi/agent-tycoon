import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { t } from '../../i18n/index.js';
import type { PendingSend } from './messengerStore.js';
import { turnWaitOf } from './turnWait.js';

const q = (text: string, extra: Partial<PendingSend> = {}): PendingSend => ({
  requestId: text,
  text,
  state: 'queued',
  sentAt: 0,
  ...extra,
});

describe('turnWaitOf (T-226): what the waiting footer promises while the agent works', () => {
  it("an agent that takes typed input mid-turn: 'bound'; one that does not (ACP, Codex): 'end'", () => {
    expect(turnWaitOf([q('words')], 0, true)).toBe('bound');
    expect(turnWaitOf([q('words')], 0, false)).toBe('end');
  });

  it("a command of his (the messenger's raw rule) ahead or itself: 'end'; a slash text it would not take as one: 'bound'", () => {
    const line = [q('/compact'), q('after')];
    expect(turnWaitOf(line, 0, true)).toBe('end');
    expect(turnWaitOf(line, 1, true)).toBe('end');
    expect(turnWaitOf([q('/a\nb'), q('after')], 1, true)).toBe('bound'); // two lines: plain words
  });

  it("behind a typed, unconfirmed one (nothing goes in until it is settled): 'end', wherever it stands in the line", () => {
    const line = [q('waiting'), q('typed', { typed: true }), q('later')];
    expect([turnWaitOf(line, 0, true), turnWaitOf(line, 2, true)]).toEqual(['end', 'end']);
    expect(turnWaitOf([q('gone in', { state: 'sent', typed: true }), q('later')], 1, true)).toBe('bound');
  });

  it('behind a held message (open for editing): nothing promised', () => {
    const line = [q('held one', { held: true }), q('behind')];
    expect(turnWaitOf(line, 1, true)).toBeUndefined();
    expect(turnWaitOf(line, 1, false)).toBeUndefined();
  });
});

describe('a typed message (T-226): in the session already, read after its current step', () => {
  let Pending: typeof import('./Pending.js').Pending;
  let mergeQueued: typeof import('./messengerStore.js').mergeQueued;
  beforeAll(async () => {
    vi.stubGlobal('window', {
      location: { protocol: 'http:', host: 'localhost', search: '?agtyMock=1' },
      addEventListener: () => {},
      removeEventListener: () => {},
      matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
    });
    ({ Pending } = await import('./Pending.js'));
    ({ mergeQueued } = await import('./messengerStore.js'));
  });
  const none = () => undefined;
  const html = (p: PendingSend) =>
    renderToStaticMarkup(
      createElement(Pending, {
        p,
        turnWait: 'bound',
        agentId: 1,
        sendNow: none,
        approve: none,
        editingHere: false,
        edit: none,
        cancel: none,
        onQuote: none,
      }),
    );

  it('says so instead of the minute, keeps the send-now button until pressed, and offers no edit or cancel', () => {
    const typed = html(q('words', { queueId: '1-a.json', typed: true }));
    expect(typed).toContain(t('messenger.typedWait'));
    expect(typed).not.toContain(t('messenger.turnWaitBound', { minutes: 1 }));
    expect(typed).toContain(t('messenger.sendImmediately'));
    expect(typed).not.toContain(t('messenger.edit'));
    expect(typed).not.toContain(t('common.cancel'));
    const pressed = html(q('words', { queueId: '1-a.json', typed: true, now: true }));
    expect(pressed).not.toContain(t('messenger.sendImmediately'));
    expect(pressed).toContain(t('messenger.nowSuffix')); // both: in, and the press
    expect(pressed).toContain(t('messenger.typedWait'));
    expect(html(q('words', { queueId: '1-a.json' }))).toContain(
      t('messenger.turnWaitBound', { minutes: 1 }),
    );
  });

  it('a press the daemon no longer counts (its chord did nothing) is let go: the button is back', () => {
    const pressed = q('words', { queueId: '1-a.json', typed: true, now: true });
    const queued = { id: '1-a.json', text: 'words', at: 0, typed: true };
    expect(mergeQueued([pressed], [{ ...queued, now: true }])[0].now).toBe(true);
    const [p] = mergeQueued([pressed], [queued]);
    expect(html(p)).toContain(t('messenger.sendImmediately'));
    // Not typed yet: the press stands until the daemon lists it (as before).
    expect(mergeQueued([pressed], [{ ...queued, typed: undefined }])[0].now).toBe(true);
  });
});

// T-229: a conversation whose recorded file is not there says so in words; one that never was keeps its "no conversation".
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { en } from '../../../i18n/en.js';
import { ko } from '../../../i18n/ko.js';

let HistoryGone: typeof import('./HistoryGone.js').HistoryGone;
let EmptyRowText: typeof import('./HistoryGone.js').EmptyRowText;
let setLanguage: typeof import('../../../i18n/index.js').setLanguage;

beforeAll(async () => {
  vi.stubGlobal('window', {
    location: { protocol: 'http:', host: 'localhost', search: '?agtyMock=1' },
    addEventListener: () => {},
    removeEventListener: () => {},
  });
  ({ HistoryGone, EmptyRowText } = await import('./HistoryGone.js'));
  ({ setLanguage } = await import('../../../i18n/index.js'));
});

const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);

describe('T-229: a conversation no longer here', () => {
  for (const [lang, dict] of [['ko', ko], ['en', en]] as const)
    it(`${lang}: the row and the pane say what happened, the next step only when a message can go`, () => {
      setLanguage(lang);
      // The row: the sentence for a gone one, today's words for one that never had a conversation.
      expect(html(createElement(EmptyRowText, { historyGone: true }))).toBe(dict['messenger.historyGone.row']);
      expect(html(createElement(EmptyRowText, {}))).toBe(dict['uiaudit.noChat']);
      // The pane with nothing left: the sentence, and how to start again when sending is possible.
      const empty = html(createElement(HistoryGone, { after: false, canStart: true }));
      expect(empty).toContain(dict['messenger.historyGone.none']);
      expect(empty).toContain(dict['messenger.historyGone.start']);
      // A removed agent (nothing can be sent): the first sentence only.
      const removed = html(createElement(HistoryGone, { after: false, canStart: false }));
      expect(removed).toContain(dict['messenger.historyGone.none']);
      expect(removed).not.toContain(dict['messenger.historyGone.start']);
      // Older conversations shown above: the gap line instead of "nothing left".
      const gap = html(createElement(HistoryGone, { after: true, canStart: true }));
      expect(gap).toContain(dict['messenger.historyGone.after']);
      expect(gap).not.toContain(dict['messenger.historyGone.none']);
      expect(gap).toContain(dict['messenger.historyGone.start']);
    });
});

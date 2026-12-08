// T-246: an opened thread draws every reply line its fold row counts, or says in words how many it could not find.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import type { ChatItem, GroupPostItem } from '../../../../../core/src/messages.js';
import { en } from '../../../i18n/en.js';
import { ko } from '../../../i18n/ko.js';
import { threadReplies } from '../roomThreads.js';

// The faces and a line read the messenger's stores, which a server render cannot subscribe to: not what is tested.
vi.mock('../Faces.js', () => ({ SenderFace: () => null, OwnerFace: () => null }));
vi.mock('../Line.js', async (original) => ({ ...(await original<object>()), Line: () => null }));

let MemberReplies: typeof import('./GroupRoomRow.js').MemberReplies;
let setLanguage: typeof import('../../../i18n/index.js').setLanguage;

beforeAll(async () => {
  vi.stubGlobal('window', {
    location: { protocol: 'http:', host: 'localhost', search: '?agtyMock=1' },
    addEventListener: () => {},
    removeEventListener: () => {},
  });
  ({ MemberReplies } = await import('./GroupRoomRow.js'));
  ({ setLanguage } = await import('../../../i18n/index.js'));
});

const AT = 1_796_226_129_674;
const said = (id: string): ChatItem => ({ id, at: AT + 1000, kind: 'assistant', text: `line ${id}` });
// The owner's 12-03 thread: one member's line read back, five of another member's recorded but not found.
// (Made-up names: the export gate refuses a shipped file that names the owner's other projects.)
const lost = ['a1', 'a2', 'a3', 'a4', 'a5'];
const thread = (loaded: boolean): GroupPostItem => ({
  id: 'p',
  at: AT,
  sender: 'lead-c',
  text: 'p',
  targets: ['lead-a', 'lead-b'],
  delivery: { 'lead-a': 'delivered', 'lead-b': 'delivered' },
  replies: [
    { member: 'lead-a', items: [], seen: lost },
    { member: 'lead-b', items: loaded ? [said('r1')] : [], seen: ['r1'] },
  ],
  ...(loaded && { loaded: true as const }),
});
const html = (post: GroupPostItem) => renderToStaticMarkup(createElement(MemberReplies, { post }));
const drawn = (markup: string) => markup.split('data-chat-id=').length - 1;
const named = (markup: string) => Number(/data-unshown="(\d+)"/.exec(markup)?.[1] ?? 0);

describe('T-246: an opened thread shows or names every reply its fold row counts', () => {
  for (const [lang, dict] of [['ko', ko], ['en', en]] as const)
    it(`${lang}: six counted, one drawn, five said not found in the place of the member's lines`, () => {
      setLanguage(lang);
      const post = thread(true);
      const markup = html(post);
      expect(threadReplies({ posts: [post] }).count).toBe(6);
      expect(drawn(markup) + named(markup)).toBe(6);
      expect(markup).toContain(dict['roomReplies.unshown'].replace('{count}', '5'));
      expect(markup).toContain('lead-a'); // under the member's name, where its lines would be
    });

  it('a thread whose replies are still on their way says nothing is missing (the spinner is its row)', () => {
    const markup = html(thread(false));
    expect(named(markup)).toBe(0);
    expect(drawn(markup)).toBe(0);
  });
});

// T-231: a sub-agent run's screen: its head, what is drawn, what it says when there is nothing to draw.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import type { ChatItem, WorkRun } from '../../../../core/src/messages.js';
import { en } from '../../i18n/en.js';
import type { WorkSnapshot } from '../work/workStore.js';
import type { LeadRun } from './leadRuns.js';

// Static drawing: the stores are read once (some give no server snapshot).
vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  useSyncExternalStore: (_subscribe: unknown, get: () => unknown) => get(),
}));

let RunView: typeof import('./RunConversation.js').RunView;
let clock: typeof import('./parts.js').clock;

beforeAll(async () => {
  vi.stubGlobal('window', {
    location: { protocol: 'http:', host: 'localhost', search: '?agtyMock=1' },
    addEventListener: () => {},
    removeEventListener: () => {},
    matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
  });
  ({ RunView } = await import('./RunConversation.js'));
  ({ clock } = await import('./parts.js'));
  (await import('../../i18n/index.js')).setLanguage('en');
});

const NOW = new Date(2026, 11, 3, 12).getTime();
const MIN = 60_000;
const row = (over: Partial<LeadRun> = {}): LeadRun => ({
  execution: 'claude:a',
  run: { execution: 'claude:a', project: 'alpha', started: new Date(NOW - 12 * MIN).toISOString(), desc: 'Log dig', spawner: 'alpha', seen: 'spawn' },
  running: true,
  start: NOW - 12 * MIN,
  end: null,
  ...over,
});
let n = 0;
const item = (kind: ChatItem['kind'], text: string, over: Partial<ChatItem> = {}): ChatItem => ({ kind, text, id: `${++n}-x`, at: NOW, ...over });
const lead = (text: string) => item('user', text, { from: 'peer', fromName: 'alpha' });
const draw = (work: Partial<WorkSnapshot> & { run?: WorkRun }, r: LeadRun | null = row()) =>
  renderToStaticMarkup(
    createElement(RunView, { execution: 'claude:a', row: r, now: NOW, work: { open: null, items: null, title: null, error: null, ...work } }),
  );
const run = (over: Partial<WorkRun> = {}): WorkRun => ({ state: 'running', fileMissing: false, spawner: 'alpha', ...over });

describe('T-231: the run screen', () => {
  it("running: the head's facts, the Lead's prompt and later words as the Lead's, the tool work folded; no composer", () => {
    const html = draw({
      run: run(),
      items: [
        lead('dig through the logs'),
        item('assistant', 'looking now'),
        item('tool', 'ls', { toolName: 'Bash', args: 'ls' }),
        item('result', 'a b'),
        lead('look at B first'),
        item('user', '[Request interrupted by user]'),
      ],
    });
    expect(html).toContain('Log dig');
    expect(html).toContain('handed over by alpha · Running 12 min');
    expect(html.indexOf('dig through the logs')).toBeLessThan(html.indexOf('looking now'));
    expect(html.match(/data-from="peer"/g)).toHaveLength(2);
    expect(html).not.toContain('data-from="boss"'); // the interruption is a notice, never the owner's bubble
    expect(html).toContain('data-from="system"');
    expect(html).toContain('Commands 1');
    expect(html).not.toContain('<textarea');
    expect(html).toContain(en['msgRun.leadOnly']);
    expect(html).not.toContain('data-testid="run-cut"');
    expect(html).not.toContain('data-testid="run-nothing"');
  });

  it('finished and end not confirmed: the words and only the times there are', () => {
    const ended = draw({ run: run({ state: 'finished' }), items: [lead('p'), item('assistant', 'all done')] }, row({ running: false, end: NOW - 2 * MIN }));
    expect(ended).toContain(`handed over by alpha · started ${clock(NOW - 12 * MIN)} · Ended ${clock(NOW - 2 * MIN)}`);
    const unsure = draw({ run: run({ state: 'endUnconfirmed' }), items: [lead('p')] }, row({ running: false, start: null }));
    expect(unsure).toContain('handed over by alpha · End not confirmed');
  });

  it('a file that is gone, or nothing said yet: one sentence, never an empty pane', () => {
    const gone = draw({ run: run({ state: 'endUnconfirmed', fileMissing: true }), items: [] }, row({ running: false }));
    expect(gone).toContain(en['msgRun.gone']);
    expect(gone).not.toContain(en['work.empty']);
    expect(draw({ run: run({ fileMissing: true }), items: [] })).toContain(en['msgRun.notYet']);
    expect(draw({ run: run({ state: 'finished' }), items: [] }, row({ running: false }))).toContain(en['msgRun.gone']);
    expect(draw({ error: 'no record', items: [] }, null)).toContain('no record');
  });

  it('cut: one quiet line between the prompt and what is left', () => {
    const html = draw({ run: run(), cut: true, items: [lead('a long task'), item('assistant', 'later words')] });
    const at = html.indexOf(en['msgRun.cut']);
    expect(at).toBeGreaterThan(html.indexOf('a long task'));
    expect(at).toBeLessThan(html.indexOf('later words'));
  });
});

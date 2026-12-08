// T-231, T-240: a sub-agent run's screen (in the handed-over panel), and a Codex task's: its head, what is drawn, what it says when there is nothing to draw.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ChatItem, WorkRun, WorkRunWordState } from '../../../../core/src/messages.js';
import { en } from '../../i18n/en.js';
import type { WorkSnapshot } from '../work/workStore.js';
import type { LeadRun } from './leadRuns.js';
import { turnWaitOf } from './turnWait.js';

// Static drawing: the stores are read once (some give no server snapshot), and an effect runs at once
// (the sent line's end is one: the next drawing shows what it did).
vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  useSyncExternalStore: (_subscribe: unknown, get: () => unknown) => get(),
  useEffect: (effect: () => void) => void effect(),
}));

let RunView: typeof import('./RunConversation.js').RunView;
let clock: typeof import('./parts.js').clock;
let store: typeof import('./messengerStore.js');
let Line: typeof import('./Line.js').Line;
let Pending: typeof import('./Pending.js').Pending;

beforeAll(async () => {
  vi.stubGlobal('window', {
    location: { protocol: 'http:', host: 'localhost', search: '?agtyMock=1' },
    addEventListener: () => {},
    removeEventListener: () => {},
    matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
  });
  ({ RunView } = await import('./RunConversation.js'));
  ({ clock } = await import('./parts.js'));
  store = await import('./messengerStore.js');
  ({ Line } = await import('./Line.js'));
  ({ Pending } = await import('./Pending.js'));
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
/** The head's facts as read: who does it · how it stands (its mark is drawn, not said). */
const facts = (html: string) => /data-testid="run-facts">(.*?)<\/span><\/span><\/header>/.exec(html)?.[1].replace(/<[^>]+>/g, '');
const mark = (html: string) => /class="run-state[^"]*" data-state="(\w+)"/.exec(html)?.[1];
const run = (over: Partial<WorkRun> = {}): WorkRun => ({ state: 'running', fileMissing: false, spawner: 'alpha', ...over });

describe('T-231: the run screen', () => {
  it("running: the head's facts, the Lead's prompt and later words as the Lead's, the tool work folded; no composer once its Lead cannot reach it", () => {
    const html = draw({
      run: run(),
      items: [
        lead('dig through the logs'),
        item('assistant', 'looking now'),
        item('tool', 'ls', { toolName: 'Bash', args: 'ls' }),
        item('result', 'a b'),
        lead('look at B first'),
        item('user', '[Request interrupted by user]', { from: 'system' }), // the server names it a notice
        item('user', 'skip the slow tests'), // T-241: the owner's own words, handed over by a hook
      ],
    });
    expect(html).toContain('Log dig');
    expect(facts(html)).toBe('Sub-agent · Running 12 min'); // its panel is its Lead's: not who handed it over
    expect(mark(html)).toBe('live');
    expect(html).toContain(en['devroom.sub.working']); // the last line while it runs
    expect(html.indexOf('dig through the logs')).toBeLessThan(html.indexOf('looking now'));
    expect(html.match(/data-from="peer"/g)).toHaveLength(2);
    expect(html.match(/data-from="boss"/g)).toHaveLength(1); // only his words; the interruption is a notice
    expect(html.indexOf('data-from="boss"')).toBeGreaterThan(html.indexOf('look at B first'));
    expect(html).toContain('data-from="system"');
    expect(html).toContain('Commands 1');
    expect(html).not.toContain('<textarea');
    expect(html).toContain(en['msgRun.cannotTell']);
    expect(html).not.toContain('data-testid="run-cut"');
    expect(html).not.toContain('data-testid="run-nothing"');
  });

  it('finished, failed and end not confirmed: the words, the end time there is, and the mark', () => {
    const ended = draw({ run: run({ state: 'finished' }), items: [lead('p'), item('assistant', 'all done')] }, row({ running: false, end: NOW - 2 * MIN }));
    expect(facts(ended)).toBe(`Sub-agent · Ended ${clock(NOW - 2 * MIN)}`);
    expect(mark(ended)).toBe('done');
    expect(ended).not.toContain(en['devroom.sub.working']);
    const failed = draw({ run: run({ state: 'failed' }), items: [lead('p')] }, row({ running: false, end: NOW - MIN }));
    expect(facts(failed)).toBe(`Sub-agent · Failed ${clock(NOW - MIN)}`);
    expect(mark(failed)).toBe('bad');
    const unsure = draw({ run: run({ state: 'endUnconfirmed' }), items: [lead('p')] }, row({ running: false, start: null }));
    expect(facts(unsure)).toBe('Sub-agent · End not confirmed');
    expect(mark(unsure)).toBe('unknown'); // no ✓ for an end nobody saw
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

describe('T-231: a Codex task on the same screen', () => {
  const task: LeadRun = {
    execution: 'codex:c',
    task: { id: 'c', project: 'alpha', state: 'running', started: new Date(NOW - 12 * MIN).toISOString(), title: 'Fix the login' },
    running: true,
    start: NOW - 12 * MIN,
    end: null,
  };
  const codex = (work: Partial<WorkSnapshot> & { run?: WorkRun }, r: LeadRun | null = task) =>
    renderToStaticMarkup(
      createElement(RunView, { execution: 'codex:c', row: r, now: NOW, work: { open: null, items: null, title: null, error: null, ...work } }),
    );
  const at0 = { at: 0 };
  const items = [
    { ...lead('fix it'), ...at0 },
    item('assistant', 'reading first', at0),
    item('tool', 'Running: npm test', { toolName: 'Bash', args: 'npm test', call: 'item_1', ...at0 }),
    item('result', 'all passed', { call: 'item_1', ...at0 }),
    item('result', 'usage limit reached', { failed: true, ...at0 }),
    item('assistant', 'fixed', at0),
  ];

  it('what it is, who handed it over, how it stands; what it was asked, said and did; an error as a notice; no composer, one sentence', () => {
    const html = codex({ run: { state: 'running', fileMissing: false }, items });
    expect(html).toContain('Fix the login');
    expect(facts(html)).toBe('Codex \u00b7 Running 12 min');
    const order = ['fix it', 'reading first', 'Commands 1', 'usage limit reached', '>fixed'].map((x) => html.indexOf(x));
    expect(order.every((x) => x >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(html).not.toContain(en['devroom.sub.failed'].split('{')[0]); // the limit is no command of its that failed
    expect(html).not.toContain('<time');
    expect(html).not.toContain('<textarea');
    expect(html).toContain(en['msgRun.codexNoMessages']);
    expect(html).not.toContain(en['msgRun.cannotTell']);
  });

  it('nothing is claimed of what it was asked when no copy was kept; a missing stream and one older than the list say so', () => {
    expect(codex({ run: { state: 'running', fileMissing: false }, items: items.slice(1) })).not.toContain('data-from="peer"');
    const gone = codex({ run: { state: 'stopped', fileMissing: true, ended: new Date(NOW - MIN).toISOString() }, items: [] }, null);
    expect(gone).toContain(en['msgRun.gone']);
    expect(facts(gone)).toBe(`Codex \u00b7 Stopped ${clock(NOW - MIN)}`);
    expect(gone).toContain(en['msgRun.codexNoMessages']);
  });
});

describe('T-231: writing to it through its Lead', () => {
  const told = (over: Partial<WorkRun> = {}) => run({ tell: true, ...over });
  const type = (text: string) => store.runTellType('claude:a', text);
  /** Sends the box's words; what went on the wire. */
  const send = (after = NOW, connected = true) => {
    const sent: unknown[] = [];
    store.runTellSend((m) => sent.push(m), connected, 'claude:a', 'alpha', after);
    return sent as { requestId: string }[];
  };
  const answer = (requestId: string, over: Record<string, unknown> = {}) =>
    store.messengerHandleMessage({ type: 'chatSendResult', requestId, name: 'alpha', ok: true, delivered: 'queued', ...over } as never);
  const box = (html: string) => /<textarea[^>]*>([^<]*)</.exec(html)?.[1];
  beforeEach(() => store.messengerResetForTests());

  it('a composer while it can be told, the sentence when it cannot, neither before the first answer', () => {
    const can = draw({ run: told(), items: [lead('p')] });
    expect(can).toContain('placeholder="Goes through alpha"');
    expect(can).toContain(`>${en['messenger.sendButton']}</button>`);
    expect(can).not.toContain(en['msgRun.cannotTell']);
    const cannot = draw({ run: run(), items: [lead('p')] });
    expect(cannot).not.toContain('<textarea');
    expect(cannot).toContain(en['msgRun.cannotTell']);
    for (const early of [draw({ items: null }), draw({ error: 'no record', items: [] })]) {
      expect(early).not.toContain('<textarea');
      expect(early).not.toContain(en['msgRun.cannotTell']);
    }
    // Its file not there (yet, or any more): the pane says that already.
    for (const state of ['running', 'endUnconfirmed'] as const)
      expect(draw({ run: run({ state, fileMissing: true }), items: [] }, row({ running: state === 'running' }))).not.toContain(en['msgRun.cannotTell']);
  });

  it('the typed words stay with their run over other runs, and to be read once it cannot be told', () => {
    type('look at B');
    store.openRunPanel('alpha', 'claude:b');
    store.openRunPanel('alpha', 'claude:a');
    expect(box(draw({ run: told(), items: [] }))).toBe('look at B');
    expect(store.messengerGetSnapshot().runTells['claude:b']).toBeUndefined();
    const left = draw({ run: run(), items: [lead('p')] });
    expect(box(left)).toBe('look at B');
    expect(left).toContain('readOnly=""');
    expect(left).toContain(en['msgRun.cannotTell']);
    expect(left).not.toContain(`>${en['messenger.sendButton']}</button>`);
  });

  it('sent: the execution and the words go, the box empties only on the answer, and the line stays until newer words of the Lead', () => {
    type('look at B');
    const [m, ...more] = send();
    expect(more).toEqual([]);
    expect(m).toEqual({ type: 'chatSend', requestId: m.requestId, name: 'alpha', text: 'look at B', run: 'claude:a' });
    expect(send()).toEqual([]); // one at a time
    const items = [lead('p')];
    const onWay = draw({ run: told(), items });
    expect(box(onWay)).toBe('look at B');
    expect(onWay).not.toContain('data-testid="run-sent"');
    answer(m.requestId);
    const sent = draw({ run: told(), items });
    expect(box(sent)).toBe('');
    expect(sent).toContain('Sent to alpha · it shows here once passed on');
    const own = draw({ run: told(), items: [...items, item('assistant', 'busy', { at: NOW + MIN })] });
    expect(own).toContain('data-testid="run-sent"'); // the sub-agent's own words say nothing of it
    const passed = draw({ run: told(), items: [...items, item('user', 'look at B', { from: 'peer', fromName: 'alpha', at: NOW + MIN })] });
    expect(passed).not.toContain('data-testid="run-sent"');
  });
  const sendOk = (items: ChatItem[], over: Record<string, unknown> = {}) => {
    type('look at B');
    const [m] = send(Math.max(...items.map((i) => i.at)));
    answer(m.requestId, over);
  };
  it('once passed on, the sent line does not come back when the window of items moves past that bubble', () => {
    const p = lead('p');
    sendOk([p]);
    const relayed = item('user', 'look at B', { from: 'peer', fromName: 'alpha', at: NOW + MIN });
    expect(draw({ run: told(), items: [p, relayed] })).not.toContain('data-testid="run-sent"');
    const work = Array.from({ length: 150 }, (_, k) => item('assistant', `step ${k}`, { at: NOW + 2 * MIN }));
    expect(draw({ run: told(), cut: true, items: [p, ...work] })).not.toContain('data-testid="run-sent"');
  });
  it("only its Lead's words end the sent line: not the sub-agent's own background notice, not another peer", () => {
    const p = lead('p');
    sendOk([p]);
    const notice = item('user', '**Background command done**', { from: 'peer', fromName: 'task notice', at: NOW + MIN });
    expect(draw({ run: told(), items: [p, notice] })).toContain('data-testid="run-sent"');
  });
  it('a message of the Lead that was cancelled is no longer said to be sent', () => {
    const p = lead('p');
    sendOk([p], { messageId: 'abcd2345' });
    store.messengerHandleMessage({ type: 'messengerContacts', contacts: [{ agentId: 7, name: 'alpha', replies: [] }] } as never);
    const waiting = (cancelled: boolean) =>
      store.messengerHandleMessage({
        type: 'chatTranscript',
        agentId: 7,
        items: [],
        append: true,
        queued: [{ id: 'q1', text: 'look at B', at: NOW, toRun: 'Log dig', messageId: 'abcd2345', ...(cancelled && { cancelled }) }],
      } as never);
    waiting(false);
    expect(draw({ run: told(), items: [p] })).toContain('data-testid="run-sent"');
    waiting(true);
    expect(draw({ run: told(), items: [p] })).not.toContain('data-testid="run-sent"');
    waiting(false); // gone for good, whatever the queue shows later
    expect(draw({ run: told(), items: [p] })).not.toContain('data-testid="run-sent"');
  });

  it('T-241: a run that takes words straight says so, then the message waits for the sub-agent, then Delivered; relayed after all, the Lead line; dropped, says so', () => {
    const p = lead('p');
    expect(draw({ run: told({ direct: true }), items: [p] })).toContain(`placeholder="${en['msgRun.placeholderDirect']}"`);
    sendOk([p], { delivered: 'direct', messageId: 'abcd2345' });
    const at = (state: WorkRunWordState) =>
      draw({ run: told({ direct: true, words: [{ messageId: 'abcd2345', state }] }), items: [p] });
    expect(at('waiting')).toContain(en['msgRun.sentDirect']);
    expect(draw({ run: told({ direct: true }), items: [p] })).toContain(en['msgRun.sentDirect']); // not in the list yet
    const done = at('delivered');
    expect(done).toContain(`data-way="delivered">${en['msgRun.delivered']}</p>`);
    expect(done).not.toContain(en['msgRun.openLead']);
    expect(at('relayed')).toContain('Sent to alpha · it shows here once passed on');
    const dropped = at('dropped');
    expect(dropped).toContain(`data-way="dropped">${en['msgRun.dropped']}</p>`);
    expect(dropped).not.toContain(en['msgRun.sentDirect']);
  });

  it('the refusal is not said again beside the sentence that says the same', () => {
    type('look at B');
    const [m] = send();
    answer(m.requestId, { ok: false, delivered: undefined, error: 'ko', errorCode: 'run_untellable' });
    const html = draw({ run: run(), items: [lead('p')] });
    expect(html.split('You can only write to it while').length - 1).toBe(1);
    expect(html).not.toContain('role="alert"');
  });

  it('refused, or no connection: the reason, and the words stay', () => {
    type('look at B');
    const [m] = send();
    answer(m.requestId, { ok: false, delivered: undefined, error: 'ko', errorCode: 'run_untellable' });
    const refused = draw({ run: told(), items: [] });
    expect(refused).toContain('You can only write to it while');
    expect(box(refused)).toBe('look at B');
    expect(refused).not.toContain('data-testid="run-sent"');
    expect(send(NOW, false)).toEqual([]);
    expect(draw({ run: told(), items: [] })).toContain(en['messenger.error.disconnectedSend']);
    type('look at B now'); // typing on clears the refusal
    expect(draw({ run: told(), items: [] })).not.toContain('role="alert"');
    type('look at B');
    send();
    store.messengerConnectionLost();
    const lost = draw({ run: told(), items: [] });
    expect(lost).toContain(en['messenger.error.disconnectedResult']);
    expect(box(lost)).toBe('look at B');
  });

  it("the Lead's conversation: the owner's bubble and the waiting one say whom the words are for", () => {
    const line = (over: Partial<ChatItem>) =>
      renderToStaticMarkup(createElement(Line, { item: item('user', 'look at B', over), received: false }));
    expect(line({ toRun: 'Log dig' })).toContain('\u2192 Log dig');
    expect(line({ toRun: '' })).toContain(`\u2192 ${en['msgRun.who']}`);
    expect(line({})).not.toContain('data-testid="to-run"');
    const pending = store.mergeQueued([], [{ id: 'q1', text: '/go', at: NOW, toRun: 'Log dig' }]);
    const waiting = renderToStaticMarkup(
      createElement(Pending, { p: pending[0], agentId: 7, editingHere: false, sendNow: () => {}, edit: () => {}, cancel: () => {}, approve: () => {}, onQuote: () => {} }),
    );
    expect(waiting).toContain('\u2192 Log dig');
    expect(waiting).toContain(en['messenger.sendImmediately']); // a / here is no command
    expect(turnWaitOf(pending, 0, true)).toBe('bound');
  });
});

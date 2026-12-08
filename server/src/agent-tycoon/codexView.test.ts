/**
 * T-231: a Codex task in the messenger: its output's lines as chat items, the reader over the engine's own
 * records (never another file), how it stands, what it was asked first, secrets masked. All fixtures made up.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { WorkContent } from '../../../core/src/messages.js';
import { codexLineItems, codexLines } from './codexView.js';
import { type CodexRecord, readCodex, saveCodex } from './engine/codex.js';
import { OfficeChat } from './office/chat.js';
import { RESULT_MAX } from './transcriptView.js';
import { HEAD_MAX_BYTES, runReader, type RunRecords, seal, WORK_MAX_ITEMS, type WorkDelta, WorkViews } from './workView.js';

const ID = '1203-021500-fix-login';
const WORK = '/work/repo';
const j = (o: unknown) => JSON.stringify(o);
const started = (item: object) => j({ type: 'item.started', item });
const completed = (item: object) => j({ type: 'item.completed', item });
const say = (text: string, id = 'item_0') => completed({ id, type: 'agent_message', text });
const cmd = (id: string, command: string, over: object = {}) => ({
  id,
  type: 'command_execution',
  command,
  aggregated_output: '',
  exit_code: null,
  status: 'in_progress',
  ...over,
});
const ran = (id: string, command: string, aggregated_output: string, exit_code = 0) =>
  completed(cmd(id, command, { aggregated_output, exit_code, status: exit_code ? 'failed' : 'completed' }));
const bare = (lines: string[], parse = codexLines(WORK)) =>
  lines.flatMap((l, i) => parse(l, i + 1)).map(({ id: _id, at: _at, ...rest }) => rest);

describe("a line of Codex's output", () => {
  it.each<[string, string, unknown[]]>([
    ['its message', say('읽는 중이에요'), [{ kind: 'assistant', text: '읽는 중이에요' }]],
    ['a message only begun', started({ id: 'i', type: 'agent_message', text: 'x' }), []],
    ['a command begun', started(cmd('item_1', 'npm test')), [{ kind: 'tool', toolName: 'Bash', text: 'Running: npm test', args: 'npm test', call: 'item_1' }]],
    ['a command done', ran('item_1', 'npm test', '12 passed\n'), [{ kind: 'result', text: '12 passed', call: 'item_1' }]],
    ['a command done with nothing to show', ran('item_1', 'true', ''), []],
    ['a command that failed', ran('item_1', 'npm test', 'boom', 1), [{ kind: 'result', text: 'boom', failed: true, call: 'item_1' }]],
    ['one its status alone says failed', completed(cmd('item_1', 'x', { status: 'failed' })), [{ kind: 'result', text: '', failed: true, call: 'item_1' }]],
    [
      'file changes',
      completed({
        id: 'item_2',
        type: 'file_change',
        status: 'completed',
        changes: [
          { path: `${WORK}/src/a.ts`, kind: 'update' },
          { path: '/elsewhere/b.ts', kind: 'add' },
          { path: `${WORK}x/c.ts`, kind: 'delete' },
        ],
      }),
      [
        { kind: 'tool', toolName: 'Edit', text: 'Editing a.ts', args: `src/a.ts, /elsewhere/b.ts, ${WORK}x/c.ts`, call: 'item_2' },
        { kind: 'result', text: `update src/a.ts\nadd /elsewhere/b.ts\ndelete ${WORK}x/c.ts`, call: 'item_2' },
      ],
    ],
    [
      'a file change that failed',
      completed({ id: 'item_2', type: 'file_change', status: 'failed', changes: [{ path: 'a.ts', kind: 'update' }] }),
      [
        { kind: 'tool', toolName: 'Edit', text: 'Editing a.ts', args: 'a.ts', call: 'item_2' },
        { kind: 'result', text: 'update a.ts', failed: true, call: 'item_2' },
      ],
    ],
    ['a file change begun', started({ id: 'item_2', type: 'file_change', changes: [{ path: 'a.ts', kind: 'add' }], status: 'in_progress' }), []],
    ['an error item', completed({ id: 'item_3', type: 'error', message: 'no model' }), [{ kind: 'result', text: 'no model', failed: true }]],
    ['an error', j({ type: 'error', message: 'usage limit' }), [{ kind: 'result', text: 'usage limit', failed: true }]],
    ['a failed turn', j({ type: 'turn.failed', error: { message: 'usage limit' } }), [{ kind: 'result', text: 'usage limit', failed: true }]],
    ['a thread', j({ type: 'thread.started', thread_id: 't' }), []],
    ['a turn', j({ type: 'turn.started' }), []],
    ['a turn done', j({ type: 'turn.completed', usage: {} }), []],
    ['an unknown item', completed({ id: 'i', type: 'todo_list', items: [] }), []],
    ['an unknown event', j({ type: 'token_count', message: 'x' }), []],
    ['stderr', 'Reading prompt from stdin...', []],
    ['JSON that is no event', 'null', []],
    ['a wrong shape', j({ type: 'item.completed', item: { type: 'file_change', changes: [null, { path: 7 }] } }), []],
  ])('%s', (_what, line, want) => {
    expect(bare([line])).toEqual(want);
  });

  it('one error written twice is shown once; after other words it is shown again', () => {
    const twice = [j({ type: 'error', message: 'limit' }), j({ type: 'turn.failed', error: { message: 'limit' } })];
    expect(bare(twice).map((i) => i.text)).toEqual(['limit']);
    expect(bare([...twice, say('다시'), ...twice]).map((i) => i.text)).toEqual(['limit', '다시', 'limit']);
    expect(bare([...twice, j({ type: 'error', message: 'other' })]).map((i) => i.text)).toEqual(['limit', 'other']);
  });

  it('review: a secret cut by the result limit leaves no part of itself (masked before it is cut)', () => {
    const SECRET = 'sk-ant-api03-madeupmadeupmadeup0123456789';
    const out = `${'x'.repeat(RESULT_MAX - 24)} ${SECRET}`;
    const [r] = bare([ran('item_1', 'cat .env', out)]);
    expect(seal({ items: [{ ...r, id: 'a', at: 0 }] }).items[0].text).not.toContain(SECRET.slice(0, 20));
  });

  it('two laps with the same item ids are two items', () => {
    const lap = [j({ type: 'thread.started', thread_id: 't' }), say('한 번', 'item_0')];
    const ids = [...lap, ...lap].flatMap((l, n) => codexLineItems(l, n + 1, WORK)).map((i) => i.id);
    expect(ids).toEqual(['0-n2-0', '0-n4-0']);
  });
});

describe('the reader of a Codex task', () => {
  let root: string;
  let dir: string;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'agty-codex-view-'));
    dir = path.join(root, 'codex');
    fs.mkdirSync(dir);
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  const record = (over: Partial<CodexRecord> = {}): CodexRecord => ({
    id: ID,
    project: 'alpha',
    model: null,
    state: 'running',
    dir: WORK,
    worktree: null,
    branch: null,
    base: null,
    spec: '/work/spec.md',
    title: '로그인 고치기',
    started: '2026-12-03T02:15:00+09:00',
    ran: '2026-12-03T02:16:00+09:00',
    ended: null,
    exit: null,
    resetAt: null,
    sid: null,
    commits: null,
    jobId: ID,
    log: '/nowhere.log',
    pid: 1,
    source: 'cli',
    ...over,
  });
  const write = (over: Partial<CodexRecord> = {}) => saveCodex(dir, record(over));
  const stream = (lines: string[]) => fs.writeFileSync(path.join(dir, `${ID}.jsonl`), lines.map((l) => `${l}\n`).join(''));
  const ask = (text: string) => fs.writeFileSync(path.join(dir, `${ID}.prompt.md`), text);
  const records = (): RunRecords => ({
    codex: (id) => {
      const r = readCodex(dir, id);
      return r && { record: r, dir };
    },
    binding: () => null,
    transcriptOf: () => null,
    tellTranscriptOf: () => null,
    projectsRoot: root,
  });
  const open = async (): Promise<WorkDelta> => {
    const reader = runReader(`codex:${ID}`, records());
    if ('error' in reader) throw new Error(reader.error);
    await reader.poll();
    return reader.full();
  };

  it('what it was asked, what it said and did, then what it writes next; its state as its record says', async () => {
    write();
    ask('# 로그인 고치기\n고쳐 줘\n');
    stream([say('볼게요'), started(cmd('item_1', 'npm test'))]);
    const reader = runReader(`codex:${ID}`, records());
    if ('error' in reader) throw new Error(reader.error);
    const first = (await reader.poll())!;
    expect(first.items.map((i) => [i.kind, i.text])).toEqual([
      ['user', '# 로그인 고치기\n고쳐 줘'],
      ['assistant', '볼게요'],
      ['tool', 'Running: npm test'],
    ]);
    expect(first.items[0]).toMatchObject({ from: 'peer', fromName: 'alpha', at: 0 });
    expect(first.cut).toBeUndefined();
    expect(first.run).toEqual({ state: 'running', fileMissing: false, started: '2026-12-02T17:16:00.000Z' });
    expect(await reader.poll()).toBeNull();
    fs.appendFileSync(path.join(dir, `${ID}.jsonl`), `${ran('item_1', 'npm test', 'ok')}\n`);
    expect(await reader.poll()).toMatchObject({ append: true, items: [{ kind: 'result', text: 'ok' }] });
    write({ state: 'done', ended: '2026-12-03T02:30:00+09:00', exit: 0 });
    expect(await reader.poll()).toMatchObject({ append: true, items: [], run: { state: 'finished', ended: '2026-12-02T17:30:00.000Z' } });
  });

  it.each([
    ['running', 'running'],
    ['limit', 'running'],
    ['done', 'finished'],
    ['failed', 'failed'],
    ['stopped', 'stopped'],
  ] as const)('a record that says %s is %s', async (state, want) => {
    write({ state });
    stream([]);
    expect((await open()).run).toMatchObject({ state: want, fileMissing: false });
    expect((await open()).run).not.toHaveProperty('spawner');
    expect((await open()).run).not.toHaveProperty('tell');
  });

  it('review: a record whose state is no state of ours is endUnconfirmed, never a prototype member', async () => {
    write({ state: 'toString' as CodexRecord['state'] });
    stream([]);
    expect((await open()).run?.state).toBe('endUnconfirmed');
  });

  it('refused: an id that is none, no record, a record of another id, a Codex Worker’s run', () => {
    for (const bad of ['codex:../x', 'codex:', `codex:${ID}/../x`, 'codex:1203'])
      expect(runReader(bad, records()), bad).toMatchObject({ errorCode: 'work_run_bad_id' });
    expect(runReader(`codex:${ID}`, records())).toMatchObject({ errorCode: 'work_record_missing' });
    fs.writeFileSync(path.join(dir, `${ID}.json`), j(record({ id: '1203-021500-other' })));
    expect(runReader(`codex:${ID}`, records())).toMatchObject({ errorCode: 'work_record_missing' });
    write({ agent: 'alpha-w1', assignmentId: 'a_1' });
    expect(runReader(`codex:${ID}`, records())).toMatchObject({ errorCode: 'work_record_missing' });
  });

  it('no stream yet, and a stream or prompt that leads out of the folder: nothing of it is read', async () => {
    write();
    expect(await open()).toMatchObject({ items: [], run: { fileMissing: true } });
    const outside = path.join(root, 'outside');
    fs.writeFileSync(outside, `${say('OUTSIDE')}\n`);
    for (const ext of ['jsonl', 'prompt.md']) fs.symlinkSync(outside, path.join(dir, `${ID}.${ext}`));
    const d = await open();
    expect(d.run?.fileMissing).toBe(true);
    expect(d.items).toEqual([]);
  });

  it('a task from before the copy was kept has no first item; the copy is read at most HEAD_MAX_BYTES', async () => {
    write();
    stream([say('볼게요')]);
    expect((await open()).items.map((i) => i.kind)).toEqual(['assistant']);
    ask('가'.repeat(HEAD_MAX_BYTES));
    const [first] = (await open()).items;
    expect(first.kind).toBe('user');
    expect(first.text.length).toBeLessThan(HEAD_MAX_BYTES / 3);
  });

  it('what it was asked stays first when the window dropped the rest, and that is said', async () => {
    write();
    ask('고쳐 줘');
    const says = (n: number) => Array.from({ length: n }, (_, i) => say(`말 ${i}`));
    stream(says(WORK_MAX_ITEMS - 1));
    const whole = await open();
    expect([whole.items.length, whole.cut]).toEqual([WORK_MAX_ITEMS, undefined]);
    stream(says(WORK_MAX_ITEMS + 20));
    const d = await open();
    expect(d.items[0].text).toBe('고쳐 줘');
    expect(d.items.at(-1)!.text).toBe(`말 ${WORK_MAX_ITEMS + 19}`);
    expect([d.items.length, d.cut]).toEqual([WORK_MAX_ITEMS, true]);
  });

  it('through the office: the record found in the engine’s folder, secrets masked in what was asked, said, run and printed', async () => {
    const SECRET = 'sk-ant-madeup0123456789';
    write();
    ask(`토큰은 ${SECRET}`);
    stream([
      say(`보니 ${SECRET}`),
      started(cmd('item_1', `curl -H "Authorization: Bearer ${SECRET}" x`)),
      ran('item_1', 'curl', `token=${SECRET}`),
      completed({ id: 'item_2', type: 'file_change', status: 'completed', changes: [{ path: `${WORK}/${SECRET}.txt`, kind: 'add' }] }),
      j({ type: 'error', message: `bad key ${SECRET}` }),
    ]);
    const sent: WorkContent[] = [];
    let chat!: OfficeChat;
    const work = new WorkViews((t) => chat.workReader(t), () => undefined);
    chat = new OfficeChat({
      opts: { chat: true, home: root },
      work,
      codexDir: () => dir,
    } as unknown as ConstructorParameters<typeof OfficeChat>[0]);
    chat.onClientMessage(
      { type: 'workView', kind: 'run', id: `codex:${ID}`, on: true },
      { send: (m) => sent.push(m as unknown as WorkContent), privileged: true },
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(sent.at(-1)?.items.map((i) => i.kind)).toEqual(['user', 'assistant', 'tool', 'result', 'tool', 'result', 'result']);
    expect(JSON.stringify(sent)).not.toContain(SECRET);
    expect(sent.at(-1)?.items.filter((i) => i.text.includes('***'))).toHaveLength(7);
  });
});

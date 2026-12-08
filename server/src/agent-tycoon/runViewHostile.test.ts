/**
 * Review of T-231 step 1 (independent): hostile ids and records, symlinks, big and broken files,
 * and the honesty of `run` against what is recorded. Every file lives in a temp HOME.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { WorkContent } from '../../../core/src/messages.js';
import type { Binding } from './roster.js';
import { leadTranscript, writeSubagent } from './testSubagentFiles.js';
import {
  HEAD_MAX_BYTES,
  parseRunId,
  parseWorkView,
  runReader,
  type RunRecords,
  usableTranscript,
  WorkViews,
} from './workView.js';

const T0 = Date.parse('2026-12-03T01:00:00Z');
let home: string;
let root: string;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'agty-runrev-'));
  root = path.join(home, '.claude', 'projects');
  fs.mkdirSync(root, { recursive: true });
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

const bind = (over: Partial<Binding> = {}): Binding => ({
  employee: 'e',
  started: T0,
  first: T0,
  ended: null,
  paid: [],
  seen: 'spawn',
  spawner: 'alpha',
  ...over,
});
const records = (b: Binding | null, lead: string | null = null): RunRecords => ({
  binding: () => b,
  codex: () => null,
  transcriptOf: () => lead,
  tellTranscriptOf: () => null,
  projectsRoot: root,
});
async function first(id: string, r: RunRecords) {
  const reader = runReader(id, r);
  if ('error' in reader) return reader;
  await reader.poll();
  return reader.full();
}

describe('review: from the wire to a path', () => {
  it.each([
    'CLAUDE:toolu_1',
    'claude:toolu_1\n',
    'claude: toolu_1',
    'claude:toolu\u00001',
    'claude:ｔｏｏｌｕ',
    'claude:toolu_1:x',
    'claude:toolu%2F1',
    'claude:.',
    'claude:..',
    'codex:..',
    'codex:/etc/passwd',
  ])('refuses %j', (id) => {
    expect(parseRunId(id)).toBeNull();
  });

  it('an agentId (or any extra field) sent with kind run is not kept in the target', () => {
    const r = parseWorkView({ type: 'workView', kind: 'run', on: true, id: 'claude:x', agentId: 3, file: '/etc/passwd' });
    expect(r?.target).toEqual({ kind: 'run', id: 'claude:x' });
    expect(parseWorkView({ type: 'workView', kind: 'run', on: true, id: 'x'.repeat(201) })).toBeNull();
  });

  it('__proto__ / constructor ids resolve to no record (own keys only)', () => {
    // Through the resolver with a binding lookup that would hit the prototype if it used `in`.
    const executions: Record<string, Binding> = {};
    const r: RunRecords = {
      binding: (e) => (Object.hasOwn(executions, e) ? executions[e] : null),
      codex: () => null,
      transcriptOf: () => null,
      tellTranscriptOf: () => null,
      projectsRoot: root,
    };
    for (const id of ['claude:__proto__', 'claude:constructor', 'claude:hasOwnProperty'])
      expect(runReader(id, r), id).toMatchObject({ errorCode: 'work_record_missing' });
  });

  it('usableTranscript: a sibling folder that only looks inside, a directory named .jsonl, a symlink out', () => {
    const evil = path.join(home, '.claude', 'projects-evil', 'p', 's.jsonl');
    fs.mkdirSync(path.dirname(evil), { recursive: true });
    fs.writeFileSync(evil, '');
    expect(usableTranscript(evil, root)).toBeNull();
    const outside = path.join(home, 'outside.jsonl');
    fs.writeFileSync(outside, 'SECRET\n');
    const link = path.join(root, 'p', 'link.jsonl');
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.symlinkSync(outside, link);
    expect(usableTranscript(link, root)).toBeNull();
    // The projects folder itself a symlink is fine (realpath both sides).
    expect(usableTranscript(`${root}/p/../../projects/p/x.jsonl`, root)).toBeNull(); // missing: outside
  });

  it('a sidecar that is a symlink out of the project is never read, and says so', async () => {
    const lead = leadTranscript(root, 'p', 'sess');
    const outside = path.join(home, 'secret.jsonl');
    fs.writeFileSync(outside, `${JSON.stringify({ type: 'user', isSidechain: true, uuid: 'u1', timestamp: new Date(T0).toISOString(), message: { content: 'OUTSIDE-SECRET' } })}\n`);
    const { file } = writeSubagent(lead, { agentId: 's1', toolUseId: 'toolu_S1', prompt: 'p' });
    fs.rmSync(file);
    fs.symlinkSync(outside, file);
    const d = await first('claude:toolu_S1', records(bind({ transcript: lead })));
    expect(JSON.stringify(d)).not.toContain('OUTSIDE-SECRET');
    // Nothing readable: the run should not claim its file was found.
    expect((d as { run?: { fileMissing: boolean } }).run?.fileMissing).toBe(true);
  });

  it('a recorded transcript that is a directory named x.jsonl: no crash, file missing', async () => {
    const dir = path.join(root, 'p', 'x.jsonl');
    fs.mkdirSync(dir, { recursive: true });
    const d = await first('claude:toolu_D1', records(bind({ transcript: dir })));
    expect((d as { run?: { fileMissing: boolean } }).run?.fileMissing).toBe(true);
  });
});

describe('review: what is read and how much', () => {
  it('a first line longer than the head budget: no crash, no head, the view still answers', async () => {
    const lead = leadTranscript(root, 'p', 'sess');
    const { file } = writeSubagent(lead, { agentId: 'b1', toolUseId: 'toolu_B1', prompt: 'p' });
    fs.writeFileSync(file, `{"type":"user","message":{"content":"${'x'.repeat(HEAD_MAX_BYTES + 10)}"}}`); // no newline
    const d = await first('claude:toolu_B1', records(bind({ transcript: lead })));
    expect((d as { items: unknown[] }).items).toEqual([]);
  });

  it('binary garbage and torn JSON: ignored, never a throw', async () => {
    const lead = leadTranscript(root, 'p', 'sess');
    const { file, meta } = writeSubagent(lead, { agentId: 'g1', toolUseId: 'toolu_G1', prompt: 'p' });
    fs.appendFileSync(file, Buffer.from([0, 255, 254, 10, 123, 34, 10]));
    fs.appendFileSync(meta, '{{{'); // a torn meta after it was found
    const d = await first('claude:toolu_G1', records(bind({ transcript: lead })));
    expect((d as { run?: { state: string } }).run?.state).toBe('running');
  });
});

describe('review: honesty of the answer', () => {
  it('a sidecar deleted after it was found is said to be missing', async () => {
    const lead = leadTranscript(root, 'p', 'sess');
    const { file } = writeSubagent(lead, { agentId: 'd1', toolUseId: 'toolu_D2', prompt: 'p', at: T0 });
    const reader = runReader('claude:toolu_D2', records(bind({ transcript: lead })));
    if ('error' in reader) throw new Error('refused');
    await reader.poll();
    expect(reader.full().run?.fileMissing).toBe(false);
    fs.rmSync(file);
    await reader.poll();
    expect(reader.full().run?.fileMissing).toBe(true);
  });

  it('a hand-edited record with a time that is not a number never breaks the other open views', async () => {
    const lead = leadTranscript(root, 'p', 'sess');
    writeSubagent(lead, { agentId: 'h1', toolUseId: 'toolu_H1', prompt: 'p' });
    const bad = bind({ transcript: lead, first: 'not-a-time' as unknown as number, started: 'x' as unknown as number });
    const good = bind({ transcript: lead });
    const views = new WorkViews(
      (t) => runReader(t.id!, records(t.id === 'claude:toolu_BAD' ? bad : good)),
      () => undefined,
    );
    const a: WorkContent[] = [];
    const b: WorkContent[] = [];
    views.view((m) => a.push(m as unknown as WorkContent), { kind: 'run', id: 'claude:toolu_BAD' }, true);
    views.view((m) => b.push(m as unknown as WorkContent), { kind: 'run', id: 'claude:toolu_H1' }, true);
    await new Promise((r) => setTimeout(r, 30));
    await views.poll().catch(() => undefined);
    expect(b.length, 'the good view got its answer').toBeGreaterThan(0);
  });

  it('a spawner that is not a string (a hand edit) never reaches the wire as one', async () => {
    const lead = leadTranscript(root, 'p', 'sess');
    writeSubagent(lead, { agentId: 'n1', toolUseId: 'toolu_N1', prompt: 'p' });
    const d = await first('claude:toolu_N1', records(bind({ transcript: lead, spawner: { x: 1 } as unknown as string })));
    const spawner = (d as { run?: { spawner?: unknown } }).run?.spawner;
    expect(spawner === undefined || typeof spawner === 'string').toBe(true);
  });

  it('the started time of an inline (no sidecar) run is the spawn, not the first item still in the window', async () => {
    const lead = leadTranscript(root, 'p', 'sess');
    const spawnId = 'toolu_I1';
    const lines: string[] = [];
    const ts = (k: number) => new Date(T0 + k * 1000).toISOString();
    lines.push(JSON.stringify({ type: 'assistant', uuid: 'u0', timestamp: ts(0), message: { content: [{ type: 'tool_use', id: spawnId, name: 'Agent', input: { prompt: 'go', description: 'd' } }] } }));
    for (let k = 1; k <= 400; k++)
      lines.push(JSON.stringify({ type: 'progress', uuid: `p${k}`, parentToolUseID: spawnId, timestamp: ts(k), data: { type: 'agent_progress', message: { type: 'assistant', uuid: `m${k}`, isSidechain: true, timestamp: ts(k), message: { content: [{ type: 'text', text: `s${k}` }] } } } }));
    fs.writeFileSync(lead, `${lines.join('\n')}\n`);
    const d = await first(`claude:${spawnId}`, records(bind({ transcript: lead, seen: 'replay' })));
    const started = (d as { run?: { started?: string } }).run?.started;
    expect(started === undefined || started === ts(0), `started ${started}`).toBe(true);
  });
});

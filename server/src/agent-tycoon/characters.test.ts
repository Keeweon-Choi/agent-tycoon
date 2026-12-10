import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentRuntime } from '../agentRuntime.js';
import { createAgentState } from '../agentState.js';
import { AgentStateStore } from '../agentStateStore.js';
import { reassignAgentToFile } from '../fileWatcher.js';
import { claudeProvider } from '../providers/hook/claude/claude.js';
import type { AgentState } from '../types.js';
import { CharacterBinder } from './characters.js';

let store: AgentStateStore;
let runtime: AgentRuntime;
let dir: string;
let messages: Array<Record<string, unknown>>;

beforeEach(() => {
  store = new AgentStateStore();
  runtime = new AgentRuntime(store, claudeProvider);
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agty-chars-'));
  messages = [];
  store.on('broadcast', (m) => messages.push(m));
});
afterEach(() => {
  vi.useRealTimers();
  runtime.dispose();
});

const transcript = (name: string, content = '') => {
  const p = path.join(dir, `${name}.jsonl`);
  fs.writeFileSync(p, content);
  return p;
};

describe('character binder', () => {
  it('keeps one agent per key across refreshes, labeled with the name', () => {
    const b = new CharacterBinder(runtime, store);
    const t = transcript('s1');
    b.reconcile([
      { key: 'engine:alpha', label: 'alpha', transcript: t },
      { key: 'engine:gamma', label: 'gamma', transcript: null },
    ]);
    const alpha = b.idOf('engine:alpha')!;
    const gamma = b.idOf('engine:gamma')!;
    b.reconcile([
      { key: 'engine:gamma', label: 'gamma', transcript: null },
      { key: 'engine:alpha', label: 'alpha', transcript: t },
    ]);
    expect([b.idOf('engine:alpha'), b.idOf('engine:gamma')]).toEqual([alpha, gamma]);
    expect(store.size).toBe(2);
    expect(store.get(alpha)).toMatchObject({
      directoryName: 'alpha',
      jsonlFile: t,
      isExternal: false,
    });
    expect(store.get(gamma)).toMatchObject({ directoryName: 'gamma', jsonlFile: '' });
    expect(runtime.pollingTimers.has(alpha)).toBe(true);
    expect(runtime.pollingTimers.has(gamma)).toBe(false);
    expect(b.keyOf(alpha)).toBe('engine:alpha');
  });

  it('re-binds the same agent to a new session, and unbinds when it goes off', () => {
    const b = new CharacterBinder(runtime, store);
    const old = transcript('old', '{"type":"user"}\n');
    b.reconcile([{ key: 'k', label: 'alpha', transcript: old }]);
    const id = b.idOf('k')!;
    expect(store.get(id)!.fileOffset).toBe(fs.statSync(old).size); // history not replayed
    const renewed = transcript('new');
    b.reconcile([{ key: 'k', label: 'alpha', transcript: renewed }]);
    expect(b.idOf('k')).toBe(id);
    expect(store.get(id)).toMatchObject({ jsonlFile: renewed, sessionId: 'new' });
    expect(runtime.knownJsonlFiles.has(renewed)).toBe(true);
    b.reconcile([{ key: 'k', label: 'alpha', transcript: null }]);
    expect(store.get(id)).toMatchObject({ jsonlFile: '', sessionId: 'agty:k' });
    expect(runtime.pollingTimers.has(id)).toBe(false);
    expect(messages.some((m) => m.type === 'agentToolsClear' && m.id === id)).toBe(true);
  });

  it('a re-bound session counts its compactions afresh (renew, /clear)', () => {
    const b = new CharacterBinder(runtime, store);
    const boundary = '{"type":"system","subtype":"compact_boundary"}\n';
    b.reconcile([{ key: 'k', label: 'alpha', transcript: transcript('old', boundary + boundary) }]);
    const id = b.idOf('k')!;
    expect(store.get(id)!.compactions?.count).toBe(2);
    b.reconcile([{ key: 'k', label: 'alpha', transcript: transcript('new', boundary) }]);
    expect(store.get(id)!.compactions?.count).toBe(1); // the new transcript's own, not 2 + 1
    expect(messages.filter((m) => m.type === 'agentCompactions').map((m) => m.count)).toEqual([2, 0, 1]);
  });

  it('a bound transcript animates its agent through the upstream parser', async () => {
    const b = new CharacterBinder(runtime, store);
    const t = transcript('live');
    b.reconcile([{ key: 'k', label: 'alpha', transcript: t }]);
    const id = b.idOf('k')!;
    fs.appendFileSync(
      t,
      JSON.stringify({
        type: 'assistant',
        message: {
          content: [{ type: 'tool_use', id: 'tu1', name: 'Read', input: { file_path: '/x/a.ts' } }],
        },
      }) + '\n',
    );
    await vi.waitFor(
      () => expect(messages.some((m) => m.type === 'agentToolStart' && m.id === id)).toBe(true),
      {
        timeout: 3000,
      },
    );
  });

  it('removes vanished characters (after a grace period for contractors)', () => {
    vi.useFakeTimers();
    const people = new CharacterBinder(runtime, store);
    const contractors = new CharacterBinder(runtime, store, 5000);
    people.reconcile([{ key: 'a', label: 'a', transcript: null }]);
    contractors.reconcile([{ key: 'codex:1', label: 'codex·a', transcript: null }]);
    const c = contractors.idOf('codex:1')!;
    people.reconcile([]);
    contractors.reconcile([]);
    expect(people.idOf('a')).toBeNull();
    expect(store.has(c)).toBe(true);
    vi.advanceTimersByTime(5001);
    expect(store.has(c)).toBe(false);
    expect(messages).toEqual(expect.arrayContaining([]));
  });

  it('a contractor that comes back within the grace period keeps its agent', () => {
    vi.useFakeTimers();
    const contractors = new CharacterBinder(runtime, store, 5000);
    contractors.reconcile([{ key: 'codex:1', label: 'codex·a', transcript: null }]);
    const c = contractors.idOf('codex:1');
    contractors.reconcile([]);
    vi.advanceTimersByTime(2000);
    contractors.reconcile([{ key: 'codex:1', label: 'codex·a', transcript: null }]);
    vi.advanceTimersByTime(10_000);
    expect(contractors.idOf('codex:1')).toBe(c);
  });

  // S8-2: a background spawn of the old conversation, as the parser leaves it on the Lead.
  const seedSpawn = (a: AgentState) => {
    a.backgroundAgentToolIds.add('toolu_S');
    a.activeToolIds.add('toolu_S');
    a.activeToolStatuses.set('toolu_S', 'Subtask: S');
    a.activeToolNames.set('toolu_S', 'Agent');
    (a.backgroundTaskIds ??= new Map()).set('aS', 'toolu_S');
    (a.spawnSidecars ??= new Map()).set('toolu_S', path.join(dir, 'agent-aS.jsonl'));
    (a.teammateSpawnToolIds ??= new Set()).add('toolu_S');
  };
  const reSent = (id: number) => messages.filter((m) => m.type === 'agentToolStart' && m.id === id && m.toolId === 'toolu_S');
  const spawnsOf = (a: AgentState) => [
    [...a.backgroundAgentToolIds],
    [...a.activeToolIds],
    a.backgroundTaskIds?.size ?? 0,
    a.spawnSidecars?.size ?? 0,
    a.teammateSpawnToolIds?.size ?? 0,
  ];

  it.each([
    ['re-bound straight to', false],
    ['off, then bound to', true],
  ])('a character %s another conversation starts with no spawns (S8-2)', (_how, viaOff) => {
    const b = new CharacterBinder(runtime, store);
    b.reconcile([{ key: 'k', label: 'alpha', transcript: transcript('c1') }]);
    const id = b.idOf('k')!;
    const a = store.get(id)!;
    seedSpawn(a);
    if (viaOff) b.reconcile([{ key: 'k', label: 'alpha', transcript: null }]);
    messages.length = 0;
    b.reconcile([{ key: 'k', label: 'alpha', transcript: transcript('c2') }]);
    expect(spawnsOf(a)).toEqual([[], [], 0, 0, 0]);
    expect(reSent(id)).toEqual([]); // no ghost Subtask
    expect(messages).toContainEqual({ type: 'subagentClear', id, parentToolId: 'toolu_S' });
  });

  it('an off and on again of the same conversation keeps its spawns (S8-2)', () => {
    const b = new CharacterBinder(runtime, store);
    const c1 = transcript('c1');
    b.reconcile([{ key: 'k', label: 'alpha', transcript: c1 }]);
    const a = store.get(b.idOf('k')!)!;
    seedSpawn(a);
    b.reconcile([{ key: 'k', label: 'alpha', transcript: null }]);
    b.reconcile([{ key: 'k', label: 'alpha', transcript: c1 }]);
    expect(spawnsOf(a)).toEqual([['toolu_S'], ['toolu_S'], 1, 1, 1]);
    expect(messages.some((m) => m.type === 'subagentClear')).toBe(false);
  });

  it('a /clear or /resume into another conversation drops the old spawns (S8-2)', () => {
    const id = store.nextAgentId.current++;
    const c1 = transcript('c1');
    const a = createAgentState({ id, sessionId: 'c1', isExternal: true, projectDir: dir, jsonlFile: c1 });
    store.set(id, a);
    seedSpawn(a);
    messages.length = 0;
    const r = runtime;
    const reassign = (to: string) =>
      reassignAgentToFile(id, to, store, r.fileWatchers, r.pollingTimers, r.waitingTimers, r.permissionTimers, () => {});
    reassign(c1); // the same conversation: kept
    expect(spawnsOf(a)).toEqual([['toolu_S'], ['toolu_S'], 1, 1, 1]);
    messages.length = 0;
    reassign(transcript('c2'));
    expect(spawnsOf(a)).toEqual([[], [], 0, 0, 0]);
    expect(reSent(id)).toEqual([]);
    expect(messages).toContainEqual({ type: 'subagentClear', id, parentToolId: 'toolu_S' });
  });

  // B4.3: a removed or re-bound engine Lead takes its Teammates and watched Sub-agents with it.
  it.each(['removed', 'rebound'] as const)('a %s lead leaves no orphan children', (how) => {
    const b = new CharacterBinder(runtime, store);
    b.reconcile([{ key: 'engine:alpha', label: 'alpha', transcript: transcript('lead') }]);
    const lead = b.idOf('engine:alpha')!;
    const sub = transcript('agent-sub');
    runtime.subagentWatch.watch(store.get(lead)!, lead, { jsonlPath: sub, toolUseId: 'toolu_sub' });
    const mate = store.nextAgentId.current++;
    store.set(
      mate,
      createAgentState({ id: mate, sessionId: 'mate', isExternal: true, projectDir: dir, jsonlFile: transcript('mate'), leadAgentId: lead }),
    );
    b.reconcile(how === 'removed' ? [] : [{ key: 'engine:alpha', label: 'alpha', transcript: transcript('lead2') }]);
    expect(runtime.subagentWatch.isWatching(sub)).toBe(false);
    expect(store.has(mate)).toBe(false);
  });
});

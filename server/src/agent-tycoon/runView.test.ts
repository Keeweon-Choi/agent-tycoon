/**
 * T-231: a sub-agent run's work view by its execution id (`run`): the id check, the resolver over the
 * daemon's own records (roster binding with the spawner's transcript), how the run stands as far as it
 * is recorded, the Lead's prompt kept past the cut, the Lead's later words marked as the Lead's.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { WorkContent } from '../../../core/src/messages.js';
import { AgentRuntime } from '../agentRuntime.js';
import { createAgentState } from '../agentState.js';
import { AgentStateStore } from '../agentStateStore.js';
import { readNewLines, recoverBackgroundAgents } from '../fileWatcher.js';
import { claudeProvider } from '../providers/hook/claude/claude.js';
import { LevelStore } from './levels.js';
import { OfficeChat } from './office/chat.js';
import { RosterStore } from './roster.js';
import { TempStaff } from './tempStaff.js';
import {
  appendSubagent,
  finishSubagent,
  leadTranscript,
  type SubagentStep,
  writeSubagent,
} from './testSubagentFiles.js';
import { parseRunId, runReader, type RunRecords, WORK_MAX_ITEMS, WorkViews } from './workView.js';

const LEAD = 7;
const T0 = Date.parse('2026-12-03T01:00:00Z');
let home: string;
let root: string;
let clock: number;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'agty-run-'));
  root = path.join(home, '.claude', 'projects');
  clock = T0 + 60_000;
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

/** The office's records as the daemon keeps them: a roster bound by TempStaff from the Lead's broadcasts. */
function office(
  opts: {
    transcript?: () => string | null;
    sidecar?: (leadId: number, spawnId: string) => string | null;
    live?: boolean;
  } = {},
) {
  const roster = new RosterStore(path.join(home, 'roster.json'), { now: () => clock });
  const levels = new LevelStore(path.join(home, 'levels.json'), () => undefined, 60_000);
  const temps = new TempStaff({
    roster,
    levels,
    projectOf: () => 'alpha',
    nameOf: (id) => (id === LEAD ? 'alpha' : null),
    transcriptOf: () => opts.transcript?.() ?? null,
    sidecarOf: opts.sidecar,
    projectsRoot: root,
    live: () => opts.live ?? true,
    changed: () => undefined,
    runsChanged: () => undefined,
    now: () => clock,
  });
  const spawn = (toolId: string) =>
    temps.observe({
      type: 'agentToolStart',
      id: LEAD,
      toolId,
      toolName: 'Agent',
      status: 'Subtask: x',
      desc: 'dig',
    });
  const end = (toolId: string) =>
    temps.observe({ type: 'subagentClear', id: LEAD, parentToolId: toolId });
  return { roster, temps, spawn, end };
}

/** The resolver as the office wires it (office/chat.ts workReader), over `roster` and the Lead's transcript now. */
function chatOver(
  roster: RosterStore,
  leadNow: () => string | null,
  store: Pick<AgentStateStore, 'get'> = { get: () => undefined },
) {
  const sent: WorkContent[] = [];
  let chat!: OfficeChat;
  const work = new WorkViews(
    (t) => chat.workReader(t),
    () => undefined,
  );
  chat = new OfficeChat({
    opts: { chat: true, store: store as AgentStateStore, home },
    work,
    entryOf: () => null,
    leads: () => [
      { agentId: LEAD, key: 'engine:alpha', name: 'alpha', transcript: leadNow(), canSend: true },
    ],
    binding: (execution: string) => roster.bindingOf(execution)?.binding ?? null,
  } as unknown as ConstructorParameters<typeof OfficeChat>[0]);
  const send = (m: unknown) => sent.push(m as WorkContent);
  const open = async (msg: Record<string, unknown>) => {
    chat.onClientMessage({ type: 'workView', on: true, ...msg }, { send, privileged: true });
    await new Promise((r) => setTimeout(r, 20)); // the poll the opening starts, to its end
    return sent.at(-1)!;
  };
  return { open, sent, work, send };
}

const steps = (n: number): SubagentStep[] =>
  Array.from({ length: n }, (_, i) => ({ say: `step ${i}` }));

describe('the run id', () => {
  it.each([
    ['claude:toolu_01ABCdef', { provider: 'claude', spawnId: 'toolu_01ABCdef' }],
    ['codex:1203-021500-fix-login', { provider: 'codex', taskId: '1203-021500-fix-login' }],
  ])('reads %s', (id, want) => {
    expect(parseRunId(id)).toEqual(want);
  });

  it.each([
    'toolu_01',
    'claude:',
    'claude:../../etc/passwd',
    'claude:a/b',
    'claude:a b',
    'claude:%2e%2e',
    `claude:${'x'.repeat(129)}`,
    'codex:../x',
    'codex:x',
    'gemini:abc',
    ':abc',
  ])('refuses %j', (id) => {
    expect(parseRunId(id)).toBeNull();
  });

  it('the resolver says why: a bad id, a Codex task (not yet), a run with no record', () => {
    const records: RunRecords = {
      binding: () => null,
      transcriptOf: () => null,
      projectsRoot: root,
    };
    expect(runReader('claude:../../etc/passwd', records)).toMatchObject({
      errorCode: 'work_run_bad_id',
    });
    expect(runReader('codex:1203-021500-fix-login', records)).toMatchObject({
      errorCode: 'work_run_not_yet',
    });
    expect(runReader('claude:toolu_NONE', records)).toMatchObject({
      errorCode: 'work_record_missing',
    });
  });

  it('a workView of kind run with no usable id is answered with a refusal, never a crash or a dump', async () => {
    const { roster } = office();
    const { open, sent } = chatOver(roster, () => null);
    for (const id of [
      undefined,
      42,
      '',
      'x'.repeat(500),
      { path: '/etc/passwd' },
      'claude:../x',
      '__proto__',
      'claude:__proto__',
    ]) {
      const reply = await open({ kind: 'run', ...(id !== undefined && { id }) });
      expect(reply, JSON.stringify(id)).toMatchObject({
        type: 'workContent',
        kind: 'run',
        items: [],
      });
      expect(reply.errorCode, JSON.stringify(id)).toMatch(/^work_(run_bad_id|record_missing)$/);
      expect(JSON.stringify(reply)).not.toContain('/etc/passwd');
    }
    expect(sent.every((m) => m.items.length === 0)).toBe(true);
  });
});

describe('a run, opened by its id', () => {
  it('records the spawner transcript at the spawn and reads the sub-agent from it: running, then finished by its own file', async () => {
    const lead = leadTranscript(root, '-w-alpha', 'sess-1');
    const o = office({ transcript: () => lead });
    o.spawn('toolu_A1');
    expect(o.roster.bindingOf('claude:toolu_A1')?.binding.transcript).toBe(lead);
    const { meta } = writeSubagent(lead, {
      agentId: 'a1',
      toolUseId: 'toolu_A1',
      prompt: '로그를 조사해 줘',
      at: T0,
      steps: [{ say: '보는 중' }, { tool: 'Bash', input: { command: 'ls' }, result: 'a\nb' }],
    });
    const { open, work, sent } = chatOver(o.roster, () => lead);
    const first = await open({ kind: 'run', id: 'claude:toolu_A1' });
    expect(first.run).toEqual({
      state: 'running',
      fileMissing: false,
      started: new Date(T0).toISOString(),
      spawner: 'alpha',
    });
    expect(first.items.map((i) => i.kind)).toEqual(['user', 'assistant', 'tool', 'result']);
    expect(first.items[0]).toMatchObject({
      text: '로그를 조사해 줘',
      from: 'peer',
      fromName: 'alpha',
    });
    expect(first.cut).toBeUndefined();

    // It ends: the daemon saw the end, but only its own file says it finished.
    clock += 5_000;
    o.end('toolu_A1');
    await work.poll();
    expect(sent.at(-1)).toMatchObject({
      append: true,
      items: [],
      run: { state: 'endUnconfirmed', ended: new Date(clock).toISOString() },
    });
    finishSubagent(meta);
    await work.poll();
    expect(sent.at(-1)?.run?.state).toBe('finished');
    const n = sent.length;
    await work.poll();
    expect(sent.length).toBe(n); // nothing changed: nothing sent
  });

  it('still opens after its Lead was renewed (a new session) and after a daemon restart', async () => {
    const before = leadTranscript(root, '-w-alpha', 'sess-old');
    const o = office({ transcript: () => before });
    o.spawn('toolu_R1');
    writeSubagent(before, {
      agentId: 'r1',
      toolUseId: 'toolu_R1',
      prompt: '이전 세션의 일',
      at: T0,
      finished: true,
    });
    // Renewed: the Lead has a fresh transcript, none of the old one's sub-agents beside it.
    const renewed = leadTranscript(root, '-w-alpha', 'sess-new');
    // A restart: a new roster read from the file (the open binding is released by the start).
    const restarted = new RosterStore(path.join(home, 'roster.json'), { now: () => clock });
    const { open } = chatOver(restarted, () => renewed);
    const reply = await open({ kind: 'run', id: 'claude:toolu_R1' });
    expect(reply.items[0]?.text).toBe('이전 세션의 일');
    expect(reply.run).toMatchObject({ state: 'finished', fileMissing: false });
    // The dev room's view by the Lead's character and the spawn id gets the same fix.
    const dev = await open({ kind: 'subagent', agentId: LEAD, id: 'toolu_R1' });
    expect(dev.items[0]?.text).toBe('이전 세션의 일');
  });

  it('a released-by-restart run whose file says nothing is "end not confirmed", without an end time', async () => {
    const lead = leadTranscript(root, '-w-alpha', 'sess-1');
    const o = office({ transcript: () => lead });
    o.spawn('toolu_X1');
    writeSubagent(lead, { agentId: 'x1', toolUseId: 'toolu_X1', prompt: 'p', at: T0 });
    const restarted = new RosterStore(path.join(home, 'roster.json'), { now: () => clock });
    const { open } = chatOver(restarted, () => lead);
    const reply = await open({ kind: 'run', id: 'claude:toolu_X1' });
    expect(reply.run).toEqual({
      state: 'endUnconfirmed',
      fileMissing: false,
      started: new Date(T0).toISOString(),
      spawner: 'alpha',
    });
  });

  it('a missing file is said to be missing (never an empty conversation), and a start only read is not given', async () => {
    const lead = leadTranscript(root, '-w-alpha', 'sess-1');
    // First seen in the start-up history read: its time is the read's.
    const o = office({ transcript: () => lead, live: false });
    o.spawn('toolu_M1');
    expect(o.roster.bindingOf('claude:toolu_M1')?.binding.seen).toBe('replay');
    const { open } = chatOver(o.roster, () => lead);
    const reply = await open({ kind: 'run', id: 'claude:toolu_M1' });
    expect(reply.items).toEqual([]);
    expect(reply.run).toEqual({ state: 'running', fileMissing: true, spawner: 'alpha' });
  });

  it('a record whose transcript is not one the daemon may read is never followed', async () => {
    const outside = path.join(home, 'elsewhere', 'sess.jsonl');
    fs.mkdirSync(path.dirname(outside), { recursive: true });
    fs.writeFileSync(outside, '');
    writeSubagent(outside, { agentId: 'o1', toolUseId: 'toolu_O1', prompt: 'OUTSIDE-CONTENT' });
    const o = office({ transcript: () => outside });
    o.spawn('toolu_O1');
    expect(o.roster.bindingOf('claude:toolu_O1')?.binding).not.toHaveProperty('transcript');
    const lead = leadTranscript(root, '-w-alpha', 'sess-1');
    // A hand-edited record: a relative path, a non-transcript, a traversal.
    const { open } = chatOver(o.roster, () => lead);
    const reply = await open({ kind: 'run', id: 'claude:toolu_O1' });
    expect(JSON.stringify(reply)).not.toContain('OUTSIDE-CONTENT');
    expect(reply.run?.fileMissing).toBe(true);
    for (const bad of ['sess.jsonl', '/etc/passwd', `${root}/../elsewhere/sess.jsonl`]) {
      const r = runReader('claude:toolu_O1', {
        binding: () => ({ employee: 'e', started: T0, ended: null, paid: [], transcript: bad }),
        transcriptOf: () => lead,
        projectsRoot: root,
      });
      const d = 'error' in r ? null : await r.poll();
      expect(d?.run?.fileMissing, bad).toBe(true);
      expect(JSON.stringify(d)).not.toContain('OUTSIDE-CONTENT');
    }
  });

  it('keeps the Lead prompt first when the run is longer than the view, and says items were left out', async () => {
    const lead = leadTranscript(root, '-w-alpha', 'sess-1');
    const o = office({ transcript: () => lead });
    o.spawn('toolu_L1');
    writeSubagent(lead, {
      agentId: 'l1',
      toolUseId: 'toolu_L1',
      prompt: '긴 일의 지시',
      at: T0,
      steps: steps(WORK_MAX_ITEMS + 40),
    });
    const { open } = chatOver(o.roster, () => lead);
    const reply = await open({ kind: 'run', id: 'claude:toolu_L1' });
    expect(reply.items).toHaveLength(WORK_MAX_ITEMS);
    expect(reply.items[0]).toMatchObject({ kind: 'user', text: '긴 일의 지시', from: 'peer' });
    expect(reply.items[1].text).toBe(`step ${40 + 1}`);
    expect(reply.items.at(-1)?.text).toBe(`step ${WORK_MAX_ITEMS + 39}`);
    expect(reply.cut).toBe(true);
  });

  it("keeps a forked sub-agent's prompt first: its file opens with a reference to the Lead's conversation", async () => {
    const lead = leadTranscript(root, '-w-alpha', 'sess-1');
    const o = office({ transcript: () => lead });
    o.spawn('toolu_F1');
    const { file } = writeSubagent(lead, {
      agentId: 'f1',
      toolUseId: 'toolu_F1',
      prompt: '갈라져 나와 할 일',
      at: T0,
      steps: steps(WORK_MAX_ITEMS + 40),
    });
    // The reference, then a bookkeeping record, neither with any words; the prompt after them.
    const before = [{ type: 'fork-context-ref', parentSessionId: 'sess-1' }, { type: 'api-request', requestId: 'r0' }];
    fs.writeFileSync(file, before.map((r) => `${JSON.stringify(r)}\n`).join('') + fs.readFileSync(file, 'utf8'));
    const { open } = chatOver(o.roster, () => lead);
    const reply = await open({ kind: 'run', id: 'claude:toolu_F1' });
    expect(reply.items[0]).toMatchObject({ kind: 'user', text: '갈라져 나와 할 일', from: 'peer' });
    expect(reply.items).toHaveLength(WORK_MAX_ITEMS);
    expect(reply.cut).toBe(true);
    expect(reply.run?.started).toBe(new Date(T0).toISOString());
  });

  it('an end of a run only read of at start-up is not given as one the daemon saw', async () => {
    const lead = leadTranscript(root, '-w-alpha', 'sess-1');
    const o = office({ transcript: () => lead, live: false });
    o.spawn('toolu_E1');
    o.end('toolu_E1');
    expect(o.roster.bindingOf('claude:toolu_E1')?.binding).toMatchObject({ seen: 'replay', endedBy: 'end' });
    const { open } = chatOver(o.roster, () => lead);
    const reply = await open({ kind: 'run', id: 'claude:toolu_E1' });
    expect(reply.run).toEqual({ state: 'endUnconfirmed', fileMissing: true, spawner: 'alpha' });
  });

  it("marks the Lead's later message as the Lead's (its words out of Claude Code's wrapper), the interruption line not", async () => {
    const lead = leadTranscript(root, '-w-alpha', 'sess-1');
    const o = office({ transcript: () => lead });
    o.spawn('toolu_C1');
    const { file, next } = writeSubagent(lead, {
      agentId: 'c1',
      toolUseId: 'toolu_C1',
      prompt: '처음 지시',
      at: T0,
      steps: [{ say: '하는 중' }],
    });
    const { open, work, sent } = chatOver(o.roster, () => lead);
    await open({ kind: 'run', id: 'claude:toolu_C1' });
    appendSubagent(
      file,
      { agentId: 'c1', at: T0 },
      [{ lead: '방향을 바꿔: B 먼저' }, { say: '알겠어요' }],
      next,
    );
    fs.appendFileSync(
      file,
      `${JSON.stringify({ type: 'user', isSidechain: true, uuid: 'c1-int', timestamp: new Date(T0 + 99_000).toISOString(), message: { content: '[Request interrupted by user]' } })}\n`,
    );
    await work.poll();
    const added = sent.at(-1)!;
    expect(added.append).toBe(true);
    expect(
      added.items.map(({ kind, text, from, fromName }) => ({ kind, text, from, fromName })),
    ).toEqual([
      { kind: 'user', text: '방향을 바꿔: B 먼저', from: 'peer', fromName: 'alpha' },
      { kind: 'assistant', text: '알겠어요', from: undefined, fromName: undefined },
      { kind: 'user', text: '[Request interrupted by user]', from: undefined, fromName: undefined },
    ]);
  });

  it('a record from before T-231 (no transcript of its own) answers as before: from its Lead now, else missing', async () => {
    const lead = leadTranscript(root, '-w-alpha', 'sess-1');
    const o = office({ transcript: () => null });
    o.spawn('toolu_P1');
    expect(o.roster.bindingOf('claude:toolu_P1')?.binding).not.toHaveProperty('transcript');
    writeSubagent(lead, { agentId: 'p1', toolUseId: 'toolu_P1', prompt: '옛 기록의 일', at: T0 });
    const found = await chatOver(o.roster, () => lead).open({ kind: 'run', id: 'claude:toolu_P1' });
    expect(found.items[0]?.text).toBe('옛 기록의 일');
    expect(found.run?.fileMissing).toBe(false);
    // Its Lead was renewed since: the old file is not beside the new transcript; said so.
    const renewed = leadTranscript(root, '-w-alpha', 'sess-2');
    const gone = await chatOver(o.roster, () => renewed).open({
      kind: 'run',
      id: 'claude:toolu_P1',
    });
    expect(gone.items).toEqual([]);
    expect(gone.run).toMatchObject({ state: 'running', fileMissing: true });
  });

  it('a Codex task id is reserved: refused as not yet, nothing read', async () => {
    const { open } = chatOver(office().roster, () => null);
    expect(await open({ kind: 'run', id: 'codex:1203-021500-fix-login' })).toMatchObject({
      kind: 'run',
      id: 'codex:1203-021500-fix-login',
      items: [],
      errorCode: 'work_run_not_yet',
    });
  });
});

/** The real hook handler, parser and shadow watch over one Lead, with the office's TempStaff on their broadcasts. */
function daemon(leadFile: string) {
  const store = new AgentStateStore();
  const runtime = new AgentRuntime(store, claudeProvider);
  const o = office({
    transcript: () => store.get(LEAD)?.jsonlFile || null,
    sidecar: (leadId, spawnId) => store.get(leadId)?.spawnSidecars?.get(spawnId) ?? null,
  });
  store.on('broadcast', (m) => o.temps.observe(m));
  const sessionId = path.basename(leadFile, '.jsonl');
  const agent = createAgentState({
    id: LEAD,
    sessionId,
    isExternal: false,
    projectDir: path.dirname(leadFile),
    jsonlFile: leadFile,
  });
  store.set(LEAD, agent);
  agent.hookDelivered = true;
  runtime.registerAgent(sessionId, LEAD);
  const hook = (e: Record<string, unknown>) => runtime.handleHookEvent('claude', e);
  /** `/clear`'s two hooks: the old session ends, the new one starts at `transcript`. */
  const ended = () => hook({ hook_event_name: 'SessionEnd', session_id: sessionId, reason: 'clear' });
  const started = (transcript: string) =>
    hook({
      hook_event_name: 'SessionStart',
      session_id: path.basename(transcript, '.jsonl'),
      source: 'clear',
      transcript_path: transcript,
    });
  return { ...o, store, runtime, hook, ended, started };
}

const spawnLine = (id: string) =>
  `${JSON.stringify({
    type: 'assistant',
    uuid: `u-${id}`,
    timestamp: new Date(T0).toISOString(),
    message: {
      role: 'assistant',
      content: [{ type: 'tool_use', id, name: 'Agent', input: { description: 'dig', prompt: 'p' } }],
    },
  })}\n`;

describe('the transcript a spawn is recorded with', () => {
  it('a spawn after /clear whose hooks arrive before the switch: the new session, never the old one', async () => {
    const old = leadTranscript(root, '-w-alpha', 'sess-old');
    const fresh = leadTranscript(root, '-w-alpha', 'sess-new');
    const d = daemon(old);
    try {
      // A character whose session is not registered yet: hooks of unknown sessions are kept, and
      // handed over when the new session is registered, which is before the file is switched.
      d.store.set(
        LEAD + 1,
        createAgentState({ id: LEAD + 1, sessionId: 'unregistered', isExternal: false, projectDir: '', jsonlFile: '' }),
      );
      d.ended();
      // The new session's own hooks come first: the store still holds the old session's file.
      const spawnHook = {
        session_id: 'sess-new',
        transcript_path: fresh,
        cwd: '/w/alpha',
        tool_name: 'Agent',
        tool_input: { description: 'dig', prompt: 'p' },
        tool_use_id: 'toolu_H1',
      };
      d.hook({ ...spawnHook, hook_event_name: 'PreToolUse' });
      d.hook({ ...spawnHook, hook_event_name: 'SubagentStart', agent_type: 'general-purpose' });
      expect(d.store.get(LEAD)?.jsonlFile).toBe(old);
      expect(d.roster.bindingOf('claude:toolu_H1')).toBeNull();
      // The switch: the parser reads the spawn from the new file, and that is the record's.
      fs.writeFileSync(fresh, spawnLine('toolu_H1'));
      d.started(fresh);
      expect(d.store.get(LEAD)?.jsonlFile).toBe(fresh);
      expect(d.roster.bindingOf('claude:toolu_H1')?.binding.transcript).toBe(fresh);
      // A hook's own start of that run afterwards changes nothing in the record.
      d.hook({ ...spawnHook, hook_event_name: 'SubagentStart', agent_type: 'general-purpose' });
      expect(d.roster.bindingOf('claude:toolu_H1')?.binding.transcript).toBe(fresh);
    } finally {
      d.runtime.dispose();
    }
    writeSubagent(fresh, { agentId: 'h1', toolUseId: 'toolu_H1', prompt: '새 세션의 일', at: T0 });
    // Renewed again since: the record still names the session of the spawn, for both kinds.
    const { open } = chatOver(d.roster, () => leadTranscript(root, '-w-alpha', 'sess-later'));
    for (const msg of [
      { kind: 'run', id: 'claude:toolu_H1' },
      { kind: 'subagent', agentId: LEAD, id: 'toolu_H1' },
    ])
      expect((await open(msg)).items[0]?.text, msg.kind).toBe('새 세션의 일');
  });

  it('a spawn the parser reads live from the new session, after the switch: that file', async () => {
    const old = leadTranscript(root, '-w-alpha', 'sess-old');
    const fresh = leadTranscript(root, '-w-alpha', 'sess-new');
    const d = daemon(old);
    try {
      fs.writeFileSync(old, spawnLine('toolu_P0'));
      d.ended();
      d.started(fresh);
      fs.appendFileSync(fresh, spawnLine('toolu_P1'));
      const { waitingTimers, permissionTimers } = d.runtime as unknown as {
        waitingTimers: Map<number, NodeJS.Timeout>;
        permissionTimers: Map<number, NodeJS.Timeout>;
      };
      readNewLines(LEAD, d.store, waitingTimers, permissionTimers);
      expect(d.roster.bindingOf('claude:toolu_P1')?.binding.transcript).toBe(fresh);
      // The old file is no longer read: its spawn is not recorded with the new session's path.
      expect(d.roster.bindingOf('claude:toolu_P0')).toBeNull();
    } finally {
      d.runtime.dispose();
    }
    writeSubagent(fresh, { agentId: 'p1', toolUseId: 'toolu_P1', prompt: '읽은 일', at: T0 });
    const { open } = chatOver(d.roster, () => fresh);
    expect((await open({ kind: 'run', id: 'claude:toolu_P1' })).items[0]?.text).toBe('읽은 일');
    expect((await open({ kind: 'subagent', agentId: LEAD, id: 'toolu_P1' })).items[0]?.text).toBe(
      '읽은 일',
    );
  });

  it("a background spawn first seen by its own transcript after its Lead's renewal: the session it is in", async () => {
    const old = leadTranscript(root, '-w-alpha', 'sess-old');
    const renewed = leadTranscript(root, '-w-alpha', 'sess-new');
    const { file } = writeSubagent(old, {
      agentId: 'w1',
      toolUseId: 'toolu_W1',
      prompt: '옛 세션의 배경 일',
      at: T0,
      steps: [{ tool: 'Bash', input: { command: 'ls' }, result: 'a' }],
    });
    const d = daemon(renewed); // the Lead is in the new session; this TempStaff never saw the spawn
    try {
      d.runtime.subagentWatch.watch(d.store.get(LEAD)!, LEAD, {
        jsonlPath: file,
        toolUseId: 'toolu_W1',
      });
      expect(d.roster.bindingOf('claude:toolu_W1')?.binding).toMatchObject({
        seen: 'tool',
        transcript: old,
      });
    } finally {
      d.runtime.dispose();
    }
    const { open } = chatOver(d.roster, () => renewed);
    for (const msg of [
      { kind: 'run', id: 'claude:toolu_W1' },
      { kind: 'subagent', agentId: LEAD, id: 'toolu_W1' },
    ])
      expect((await open(msg)).items[0]?.text, msg.kind).toBe('옛 세션의 배경 일');
  });

  it('a running sub-agent found by its sidecar in a session the Lead file is not yet on: its own session', async () => {
    const old = leadTranscript(root, '-w-alpha', 'sess-old');
    const fresh = leadTranscript(root, '-w-alpha', 'sess-new');
    writeSubagent(fresh, { agentId: 'c0', toolUseId: 'toolu_V1', prompt: '찾은 일' });
    const d = daemon(old);
    try {
      d.ended();
      // A /clear whose SessionStart names no transcript: the session id moves, the file does not.
      d.hook({
        hook_event_name: 'SessionStart',
        session_id: 'sess-new',
        source: 'clear',
        cwd: path.dirname(old),
      });
      expect(d.store.get(LEAD)).toMatchObject({ sessionId: 'sess-new', jsonlFile: old });
      recoverBackgroundAgents(LEAD, d.store);
      expect(d.roster.bindingOf('claude:toolu_V1')?.binding.transcript).toBe(fresh);
    } finally {
      d.runtime.dispose();
    }
    const { open } = chatOver(d.roster, () => old);
    for (const msg of [
      { kind: 'run', id: 'claude:toolu_V1' },
      { kind: 'subagent', agentId: LEAD, id: 'toolu_V1' },
    ])
      expect((await open(msg)).items[0]?.text, msg.kind).toBe('찾은 일');
  });

  it.each(['outside the folder', 'a link out', 'not a .jsonl'])(
    "a hook's transcript_path that is %s is never stored, nor read",
    async (kind) => {
      const dir = kind === 'outside the folder' ? path.join(home, 'elsewhere') : path.join(root, '-w-alpha');
      fs.mkdirSync(dir, { recursive: true });
      const old = path.join(dir, 'sess-old.jsonl');
      fs.writeFileSync(old, '');
      const hostile = path.join(dir, kind === 'not a .jsonl' ? 'sess-bad.txt' : 'sess-bad.jsonl');
      const target = kind === 'a link out' ? path.join(home, 'secret.jsonl') : hostile;
      fs.writeFileSync(target, spawnLine('toolu_E1'));
      if (target !== hostile) fs.symlinkSync(target, hostile);
      const d = daemon(old);
      try {
        d.ended();
        d.started(hostile);
        expect(d.store.get(LEAD)?.jsonlFile).toBe(hostile); // the hook's path became the Lead's file
        const b = d.roster.bindingOf('claude:toolu_E1')?.binding;
        expect(b).toBeTruthy(); // the spawn is on record
        expect(b).not.toHaveProperty('transcript');
        // Nor read, though it is the Lead's file now.
        const { open } = chatOver(d.roster, () => hostile, d.store);
        const run = await open({ kind: 'run', id: 'claude:toolu_E1' });
        expect(run).toMatchObject({ items: [], run: { fileMissing: true } });
        const sub = await open({ kind: 'subagent', agentId: LEAD, id: 'toolu_E1' });
        expect(sub).toMatchObject({ items: [], errorCode: 'work_record_missing' });
      } finally {
        d.runtime.dispose();
      }
    },
  );
});

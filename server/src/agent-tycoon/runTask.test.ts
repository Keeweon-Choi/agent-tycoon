/**
 * T-261: what a sub-agent run was given (`subagentTask`), for the 타임라인's card: read on demand from the
 * daemon's own records (the run's binding and its spawner's transcript), masked, bounded, behind the
 * work view's gate (--allow-chat and a privileged client).
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { SubagentTaskResult } from '../../../core/src/messages.js';
import { SUBAGENT_TASK_MAX_CHARS, SUBAGENT_TASK_SCAN_BYTES } from '../constants.js';
import { OfficeChat } from './office/chat.js';
import { RosterStore } from './roster.js';
import { leadTranscript, writeSubagent } from './testSubagentFiles.js';

const T0 = Date.parse('2026-12-09T01:00:00Z');
const SECRET = 'sk-ant-api03-AbCdEf123456789';
let home: string;
let root: string;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'agty-task-'));
  root = path.join(home, '.claude', 'projects');
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

const rec = (r: Record<string, unknown>) => `${JSON.stringify(r)}\n`;
/** The spawner's call of a sub-agent, as its own transcript records it. */
const spawnLine = (id: string, prompt: string) =>
  rec({
    type: 'assistant',
    uuid: `a-${id}`,
    timestamp: new Date(T0).toISOString(),
    message: { content: [{ type: 'tool_use', id, name: 'Agent', input: { description: 'dig', prompt } }] },
  });

/** The office: a roster run bound with its spawner's transcript, and the chat routes over it. */
function office(opts: { chat?: boolean; transcript?: string } = {}) {
  const roster = new RosterStore(path.join(home, 'roster.json'), { now: () => T0 });
  const bind = (spawnId: string, transcript: string | null) =>
    roster.bind('alpha', `claude:${spawnId}`, { provider: 'claude', model: null, desc: 'dig', seen: 'spawn', spawner: 'alpha', transcript }, true);
  const chat = new OfficeChat({
    opts: { chat: opts.chat ?? true, store: { get: () => undefined }, home },
    work: {},
    entryOf: () => null,
    leads: () => [],
    binding: (execution: string) => roster.bindingOf(execution)?.binding ?? null,
  } as unknown as ConstructorParameters<typeof OfficeChat>[0]);
  const ask = async (execution: unknown, privileged = true) => {
    const sent: SubagentTaskResult[] = [];
    chat.onClientMessage({ type: 'subagentTask', requestId: 'r1', execution }, { send: (m: unknown) => sent.push(m as SubagentTaskResult), privileged });
    for (let i = 0; i < 50 && !sent.length; i++) await new Promise((r) => setTimeout(r, 10));
    return sent[0];
  };
  return { bind, ask };
}

describe('what a sub-agent was given', () => {
  it("reads its own transcript's first record, line breaks kept, a secret masked", async () => {
    const lead = leadTranscript(root, '-w-alpha', 'sess-1');
    writeSubagent(lead, { agentId: 'a1', toolUseId: 'toolu_A1', prompt: `로그를 조사해 줘\n키: ${SECRET}\n셋째 줄`, at: T0, steps: [{ say: '보는 중' }] });
    const o = office();
    o.bind('toolu_A1', lead);
    const r = await o.ask('claude:toolu_A1');
    expect(r).toEqual({ type: 'subagentTaskResult', requestId: 'r1', execution: 'claude:toolu_A1', text: '로그를 조사해 줘\n키: ***\n셋째 줄' });
  });

  it("without a transcript of its own: the spawn's call in its spawner's newest bytes, else nothing (never a guess)", async () => {
    const lead = leadTranscript(root, '-w-alpha', 'sess-1');
    fs.appendFileSync(lead, spawnLine('toolu_OLD', '아주 오래된 일') + rec({ type: 'assistant', uuid: 'pad', message: { content: [{ type: 'text', text: 'x'.repeat(SUBAGENT_TASK_SCAN_BYTES) }] } }));
    fs.appendFileSync(lead, spawnLine('toolu_B1', `테스트를 돌려 줘 ${SECRET}`));
    const o = office();
    o.bind('toolu_B1', lead);
    o.bind('toolu_OLD', lead);
    expect(await o.ask('claude:toolu_B1')).toMatchObject({ text: '테스트를 돌려 줘 ***' });
    // Further back than the read: said as not found (no text, no error).
    const old = await o.ask('claude:toolu_OLD');
    expect(old).toEqual({ type: 'subagentTaskResult', requestId: 'r1', execution: 'claude:toolu_OLD' });
  });

  it('a task longer than the cap comes cut, masked before the cut', async () => {
    const lead = leadTranscript(root, '-w-alpha', 'sess-1');
    // The secret straddles the cap in the raw text: it is masked whole first (a line past 2000 characters
    // the masker cuts itself, as everywhere chat text is shown).
    const lines = Array.from({ length: 39 }, () => '가'.repeat(100));
    const long = [...lines, `${'나'.repeat(50)} ${SECRET}`, ...lines].join('\n');
    expect(long.indexOf(SECRET)).toBeLessThan(SUBAGENT_TASK_MAX_CHARS);
    expect(long.indexOf(SECRET) + SECRET.length).toBeGreaterThan(SUBAGENT_TASK_MAX_CHARS);
    fs.appendFileSync(lead, spawnLine('toolu_C1', long));
    const o = office();
    o.bind('toolu_C1', lead);
    const r = await o.ask('claude:toolu_C1');
    expect(r.cut).toBe(true);
    expect(r.text).toHaveLength(SUBAGENT_TASK_MAX_CHARS);
    expect(r.text).not.toContain('sk-ant');
  });

  it('a run with no record, a bad id, a transcript that is gone: said, never a crash', async () => {
    const o = office();
    expect(await o.ask('claude:toolu_NONE')).toMatchObject({ errorCode: 'work_record_missing' });
    expect(await o.ask('claude:../../etc/passwd')).toMatchObject({ errorCode: 'work_run_bad_id' });
    o.bind('toolu_GONE', path.join(root, '-w-alpha', 'gone.jsonl'));
    expect(await o.ask('claude:toolu_GONE')).toEqual({ type: 'subagentTaskResult', requestId: 'r1', execution: 'claude:toolu_GONE' });
    expect(await o.ask(42)).toBeUndefined(); // malformed: dropped
  });

  it('behind the gate: a daemon without --allow-chat and a client without the right say why, with no text', async () => {
    const lead = leadTranscript(root, '-w-alpha', 'sess-1');
    fs.appendFileSync(lead, spawnLine('toolu_D1', '비밀 작업'));
    const off = office({ chat: false });
    off.bind('toolu_D1', lead);
    const r = await off.ask('claude:toolu_D1');
    expect(r).toMatchObject({ errorCode: 'chat_off' });
    expect(r.text).toBeUndefined();
    const on = office();
    on.bind('toolu_D1', lead);
    expect(await on.ask('claude:toolu_D1', false)).toMatchObject({ errorCode: 'no_permission' });
    expect(await on.ask('claude:toolu_D1')).toMatchObject({ text: '비밀 작업' });
  });
});

/**
 * T-280: the leak guard of the owner's direct words alone (outsideHooks, LeakScan), on records shaped as
 * Claude Code 2.1.339-340 write them (types, fields and block counts from real transcripts; every string made up).
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { Binding } from '../roster.js';
import { leadTranscript, subagentLines, subagentsDir, toolAddition } from '../testSubagentFiles.js';
import { DirectWords, LeakScan, outsideHooks, recordShape } from './directWords.js';

const MARK = 'abcd1234';
const NOTE = `the owner's mark is ⟨owner ${MARK}⟩`;
const CTX = `SubagentStart hook additional context: ${NOTE}`;
const tools = ['Bash', 'Read', 'Edit'].map(toolAddition);
const blob = (role: string, content: unknown[]) =>
  JSON.stringify({ type: 'api-request-blob', agentId: 'a1', hash: 'h1', sessionId: 's1', message: { role, content } });
/** The sub-agent's first request: the start's context beside the tools it is given (47 of 49 real cases). */
const REAL = JSON.stringify({
  type: 'api-request-blob',
  agentId: 'a1',
  hash: 'h1',
  sessionId: 's1',
  message: { role: 'system', content: [{ type: 'text', text: CTX }, ...tools], output_config: { effort: 'high' } },
});
const has = (line: string) => outsideHooks(line).includes(MARK);

describe('outsideHooks: what of a record the leak scan judges', () => {
  it('the real first request, the single-block one, a tool call’s and SubagentStop’s copies: no mark outside the hook', () => {
    expect(has(REAL)).toBe(false);
    expect(has(blob('system', [{ type: 'text', text: CTX }]))).toBe(false); // 2 of 49 real cases
    expect(has(blob('system', [{ type: 'text', text: `PostToolUse:mcp__agty__send_message hook additional context: ${NOTE}` }]))).toBe(false);
    expect(has(blob('user', [{ type: 'text', text: `<system-reminder>\nSubagentStop hook additional context: ${NOTE}\n</system-reminder>` }]))).toBe(false);
    // Two hooks' contexts joined in one block (another hook of the user's beside ours): still the hook's.
    expect(has(blob('system', [{ type: 'text', text: `SubagentStart hook additional context: other hook\n${NOTE}` }]))).toBe(false);
  });

  it('hook attachments are the hook’s own, their record’s other fields are not', () => {
    const att = (a: Record<string, unknown>, extra = {}) => JSON.stringify({ type: 'attachment', uuid: 'u1', attachment: a, ...extra });
    expect(has(att({ type: 'hook_success', stdout: NOTE, content: '' }))).toBe(false);
    expect(has(att({ type: 'hook_additional_context', content: ['x', NOTE] }, { rendered: [{ content: CTX }], renderedRole: 'system' }))).toBe(false);
    expect(has(att({ type: 'hook_success', stdout: '' }, { gitBranch: `b-${MARK}` }))).toBe(true);
    expect(has(att({ type: 'queued_command', prompt: NOTE }))).toBe(true);
  });

  it('a mark anywhere else in the blob is found: a text block that is no hook line, a tool_addition, another field', () => {
    expect(has(blob('system', [{ type: 'text', text: CTX }, { type: 'text', text: `you said ${MARK}` }, ...tools]))).toBe(true);
    expect(has(blob('system', [{ type: 'text', text: `see SubagentStart hook additional context: ${MARK}` }]))).toBe(true); // not at the start
    const described = { ...toolAddition('Bash'), tool: { type: 'tool_definition', definition: { name: 'Bash', description: `runs ${MARK}` } } };
    expect(has(blob('system', [{ type: 'text', text: CTX }, described]))).toBe(true);
    expect(has(blob('system', [{ type: 'text', text: CTX }, { type: 'tool_addition', text: 5, note: MARK }]))).toBe(true);
    expect(has(JSON.stringify({ type: 'api-request-blob', hash: MARK, message: { role: 'system', content: [{ type: 'text', text: CTX }] } }))).toBe(true);
    expect(has(JSON.stringify({ type: 'api-request-blob', message: { role: 'system', content: CTX } }))).toBe(true); // not a block list
  });

  it('user, assistant and tool result records, and a hook line the model wrote, are never a hook’s', () => {
    expect(has(JSON.stringify({ type: 'user', message: { role: 'user', content: `PostToolUse hook additional context: ${NOTE}` } }))).toBe(true);
    expect(has(JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: CTX }] } }))).toBe(true);
    expect(has(JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: CTX }] } }))).toBe(true);
    expect(has(blob('assistant', [{ type: 'text', text: CTX }]))).toBe(true);
    expect(has(blob('user', [{ type: 'tool_result', tool_use_id: 't', content: CTX }]))).toBe(true);
    expect(has(blob('user', [{ type: 'tool_result', tool_use_id: 't', content: [{ type: 'text', text: CTX }] }]))).toBe(true);
    expect(has(`not json ${MARK}`)).toBe(true);
  });
});

describe('recordShape: what the log says of the record that closed the way', () => {
  it('kinds only, never text or the mark', () => {
    expect(recordShape(REAL)).toBe('type api-request-blob, role system, blocks text+tool_addition+tool_addition+tool_addition');
    expect(recordShape(JSON.stringify({ type: 'attachment', attachment: { type: 'queued_command', prompt: NOTE } }))).toBe(
      'type attachment, attachment queued_command',
    );
    expect(recordShape(JSON.stringify({ type: 'user', message: { role: 'user', content: NOTE } }))).toBe('type user, role user, content string');
    expect(recordShape(JSON.stringify({ type: NOTE, message: { role: MARK, content: [{ type: 'x y' }, null] } }))).toBe(
      'type ?, role ?, blocks ?+?',
    );
    expect(recordShape(`not json ${MARK}`)).toBe('not JSON');
  });
});

describe('LeakScan over a session’s files', () => {
  let home: string;
  let lead: string;
  let sub: string;
  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'agty-leak-'));
    lead = leadTranscript(path.join(home, 'projects'), '-w-a', 'sess');
    fs.mkdirSync(subagentsDir(lead), { recursive: true });
    sub = path.join(subagentsDir(lead), 'agent-a1.jsonl');
  });
  afterEach(() => fs.rmSync(home, { recursive: true, force: true }));
  const append = (f: string, ...lines: string[]) => fs.appendFileSync(f, lines.map((l) => `${l}\n`).join(''));

  it('the fixture’s hook records (the real shapes) are no leak; a tool call that writes the mark is', () => {
    const scan = new LeakScan(lead);
    fs.writeFileSync(sub, subagentLines({ agentId: 'a1' }, [{ hook: 'SubagentStart', context: NOTE }, { hook: 'PostToolUse:Bash', context: NOTE }, { hook: 'SubagentStop', context: NOTE }], 1, 0));
    expect(fs.readFileSync(sub, 'utf8')).toContain('"tool_addition"');
    expect(scan.scan([MARK]).size).toBe(0);
    append(sub, subagentLines({ agentId: 'a1' }, [{ tool: 'Bash', input: { command: `echo ${MARK}` }, result: 'ok' }], 9, 0).trimEnd());
    expect([...scan.scan([MARK])]).toEqual([[MARK, 'type assistant, role assistant, blocks tool_use']]);
  });

  it('the mark in the Lead’s file, in a non-hook block of a hook’s blob: found', () => {
    const scan = new LeakScan(lead);
    append(sub, REAL);
    expect(scan.scan([MARK]).size).toBe(0);
    append(sub, blob('system', [{ type: 'text', text: CTX }, { type: 'text', text: `and ${MARK}` }, ...tools]));
    expect(scan.scan([MARK]).size).toBe(1);
    const again = new LeakScan(lead); // files read from their ends at its making
    append(lead, JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: MARK }] } }));
    expect(again.scan([MARK]).size).toBe(1);
  });

  it('reads whole lines after a long first line in the same look', () => {
    fs.writeFileSync(sub, '');
    const scan = new LeakScan(lead, 64);
    const long = 'x'.repeat(280);
    const marked = JSON.stringify({ type: 'assistant', text: MARK });
    append(sub, long, marked);

    expect([...scan.scan([MARK])]).toEqual([[MARK, 'type assistant']]);
    expect(scan.behind).toBe(false);
  });

  const filler = (i: number) => JSON.stringify({ type: 'progress', n: i, pad: 'p'.repeat(40) });
  const leak = JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: `x ${MARK}` }] } });

  it('defers later changed transcripts after one look reaches its total bound', () => {
    const second = path.join(subagentsDir(lead), 'agent-a2.jsonl');
    fs.writeFileSync(sub, '');
    fs.writeFileSync(second, '');
    const scan = new LeakScan(lead, 64);
    const ordinary = JSON.stringify({ type: 'progress', text: 'p'.repeat(70) });
    const marked = JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: MARK }] }, pad: 'p'.repeat(20) });
    append(lead, ordinary);
    append(sub, marked);
    append(second, marked);

    expect(scan.scan([MARK]).size).toBe(0);
    expect(scan.behind).toBe(true);

    let found = false;
    for (let look = 0; look < 4; look++) {
      found = scan.scan([MARK]).has(MARK) || found;
      if (!scan.behind) break;
    }
    expect(found).toBe(true);
    expect(scan.behind).toBe(false);
  });

  it('one look reads a bounded part of a file; a mark past it is found at a later look', () => {
    const MAX = 256;
    const scan = new LeakScan(lead, MAX);
    append(sub, ...Array.from({ length: 20 }, (_, i) => filler(i)), leak);
    expect(fs.statSync(sub).size).toBeGreaterThan(4 * MAX);
    let look = 0;
    for (; look < 40; look++) {
      if (scan.scan([MARK]).size) break;
      expect(scan.behind).toBe(true); // whole lines are left: the leak line among them
    }
    expect(look).toBeGreaterThan(3);
    expect(look).toBeLessThan(40);
    expect(scan.behind).toBe(false);
    expect(scan.scan([MARK]).size).toBe(0); // and once only
  });

  it('a line cut at the bound, or longer than it, is read whole at a look of its own', () => {
    const scan = new LeakScan(lead, 64);
    const long = blob('system', [{ type: 'text', text: CTX }, { type: 'text', text: `${'q'.repeat(300)} ${MARK}` }]);
    append(sub, filler(1), long, filler(2));
    expect(scan.scan([MARK]).size).toBe(0); // the first line (64 bytes cut the second)
    expect(scan.behind).toBe(true);
    expect([...scan.scan([MARK])]).toEqual([[MARK, 'type api-request-blob, role system, blocks text+text']]);
    // A long line still being written waits whole, then is read.
    const half = blob('user', [{ type: 'text', text: `${'r'.repeat(500)} ${MARK}` }]);
    fs.appendFileSync(sub, half.slice(0, 300));
    scan.scan([MARK]);
    expect(scan.scan([MARK]).size).toBe(0);
    fs.appendFileSync(sub, `${half.slice(300)}\n`);
    expect(scan.scan([MARK]).size).toBe(1);
  });

  it('a look stays linear in what it reads: 100 kB+ lines, plain and of an awkward repeated pattern', () => {
    const big = 300_000;
    const lines = [
      blob('system', [{ type: 'text', text: CTX }, { type: 'text', text: 'x'.repeat(big) }]), // plain, no mark
      blob('system', [{ type: 'text', text: `PostToolUse:${'abcd123:'.repeat(big / 8)}` }, ...tools]), // near-misses of the mark and of a hook line
      blob('user', [{ type: 'text', text: `<system-reminder>\n${'a'.repeat(big)} hook additional ${MARK}` }]), // a letter run before no hook line
      blob('system', [{ type: 'text', text: `${'Subagent'.repeat(big / 8)}:${'\\u0000 '.repeat(big / 8)}` }]),
    ];
    for (const max of [4096, undefined]) {
      fs.rmSync(sub, { force: true });
      const scan = new LeakScan(lead, max);
      append(sub, ...lines);
      const t0 = performance.now();
      let found = 0;
      for (let i = 0; i < 10 && (i === 0 || scan.behind); i++) found += scan.scan([MARK]).size;
      expect(performance.now() - t0).toBeLessThan(1_000);
      expect(found).toBe(1); // the third line
    }
  });
});

const DIRECT_TO = 'alpha';
const DIRECT_AGENT = 'a1b2';
const DIRECT_SPAWN = 'toolu_direct';

const deferred = () => {
  let resolve: (written: boolean) => void = () => undefined;
  const written = new Promise<boolean>((done) => (resolve = done));
  return { written, resolve };
};

describe('DirectWords hook hand-overs', () => {
  let home: string;
  let transcript: string;
  const directs: DirectWords[] = [];

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'agty-direct-words-'));
    transcript = leadTranscript(path.join(home, 'transcripts'), '-w-alpha', 'session');
  });
  afterEach(() => {
    for (const direct of directs.splice(0)) direct.stop();
    fs.rmSync(home, { recursive: true, force: true });
  });

  const setup = () => {
    const binding: Binding = { employee: 'e', started: 1, ended: null, paid: [], spawner: DIRECT_TO };
    const relayed: string[] = [];
    const logs: string[] = [];
    const direct = new DirectWords({
      file: path.join(home, 'direct-words.json'),
      transcriptOf: () => transcript,
      binding: (execution) => (execution === `claude:${DIRECT_SPAWN}` ? binding : null),
      relay: async (word) => (relayed.push(word.messageId), true),
      tellLead: async () => true,
      log: (line) => logs.push(line),
      sweepMs: 60_000,
      now: () => 1,
    });
    directs.push(direct);
    const start = () => {
      const note = direct.hook(DIRECT_TO, 'SubagentStart', { agent: DIRECT_AGENT }) ?? '';
      return /⟨owner ([0-9a-f]{8})⟩/.exec(note)?.[1] ?? '';
    };
    const add = (messageId: string, text: string) =>
      direct.add({
        messageId,
        to: DIRECT_TO,
        agent: DIRECT_AGENT,
        spawnId: DIRECT_SPAWN,
        desc: 'check the change',
        text,
        created: 1,
        source: 'messenger:test',
      });
    const saved = () =>
      (JSON.parse(fs.readFileSync(path.join(home, 'direct-words.json'), 'utf8')) as { words: { messageId: string }[] }).words.map(
        (word) => word.messageId,
      );
    return { binding, relayed, logs, direct, start, add, saved };
  };

  it('keeps words waiting until the hook answer carrying them was written', async () => {
    const o = setup();
    const mark = o.start();
    o.add('m1', 'first words');
    const handOver = deferred();

    expect(o.direct.hook(DIRECT_TO, 'PostToolUse', { agent: DIRECT_AGENT }, handOver.written)).toBe(
      `⟨owner ${mark}⟩ first words`,
    );
    expect(o.direct.wordsOf(DIRECT_SPAWN)).toEqual([{ messageId: 'm1', state: 'waiting' }]);
    expect(o.saved()).toEqual(['m1']);

    handOver.resolve(true);
    await handOver.written;
    expect(o.direct.wordsOf(DIRECT_SPAWN)).toEqual([{ messageId: 'm1', state: 'delivered' }]);
    expect(o.saved()).toEqual([]);
    expect(o.direct.hook(DIRECT_TO, 'PostToolUse', { spawn: DIRECT_SPAWN })).toContain('first words');
  });

  it('keeps an unwritten hand-over waiting, then delivers it once', async () => {
    const o = setup();
    const mark = o.start();
    o.add('m1', 'try again');
    const failed = deferred();
    const first = o.direct.hook(DIRECT_TO, 'PostToolUse', { agent: DIRECT_AGENT }, failed.written);

    failed.resolve(false);
    await failed.written;
    expect(o.direct.wordsOf(DIRECT_SPAWN)).toEqual([{ messageId: 'm1', state: 'waiting' }]);
    expect(o.saved()).toEqual(['m1']);
    expect(o.logs).toHaveLength(1);
    expect(o.logs[0]).toContain('did not arrive');
    expect(o.direct.hook(DIRECT_TO, 'PostToolUse', { spawn: DIRECT_SPAWN })).toBeNull();

    const written = deferred();
    expect(o.direct.hook(DIRECT_TO, 'PostToolUse', { agent: DIRECT_AGENT }, written.written)).toBe(first);
    expect(first).toBe(`⟨owner ${mark}⟩ try again`);
    written.resolve(true);
    await written.written;
    expect(o.direct.wordsOf(DIRECT_SPAWN)).toEqual([{ messageId: 'm1', state: 'delivered' }]);
  });

  it('does not hand open words out twice, but gives a later message to a later hook', () => {
    const o = setup();
    const mark = o.start();
    o.add('m1', 'first');
    const first = deferred();
    expect(o.direct.hook(DIRECT_TO, 'PostToolUse', { agent: DIRECT_AGENT }, first.written)).toBe(
      `⟨owner ${mark}⟩ first`,
    );

    expect(o.direct.hook(DIRECT_TO, 'PostToolUse', { agent: DIRECT_AGENT }, deferred().written)).toBeNull();
    o.add('m2', 'later');
    expect(o.direct.hook(DIRECT_TO, 'PostToolUse', { agent: DIRECT_AGENT }, deferred().written)).toBe(
      `⟨owner ${mark}⟩ later`,
    );
  });

  it('leaves an open hand-over alone until a failed write lets the sweep relay it', async () => {
    const o = setup();
    o.start();
    o.add('m1', 'relay after failure');
    const handOver = deferred();
    o.direct.hook(DIRECT_TO, 'PostToolUse', { agent: DIRECT_AGENT }, handOver.written);
    o.binding.ended = 2;

    await o.direct.sweep();
    expect(o.relayed).toEqual([]);
    handOver.resolve(false);
    await handOver.written;
    await o.direct.sweep();
    expect(o.relayed).toEqual(['m1']);
    expect(o.direct.wordsOf(DIRECT_SPAWN)).toEqual([{ messageId: 'm1', state: 'relayed' }]);
  });

  it('never relays words once their open hand-over was written', async () => {
    const o = setup();
    o.start();
    o.add('m1', 'write before relay');
    const handOver = deferred();
    o.direct.hook(DIRECT_TO, 'PostToolUse', { agent: DIRECT_AGENT }, handOver.written);
    o.binding.ended = 2;

    handOver.resolve(true);
    await handOver.written;
    await o.direct.sweep();
    expect(o.relayed).toEqual([]);
    expect(o.direct.wordsOf(DIRECT_SPAWN)).toEqual([{ messageId: 'm1', state: 'delivered' }]);
  });
});

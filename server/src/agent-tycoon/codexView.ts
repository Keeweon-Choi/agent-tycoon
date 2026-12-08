/**
 * T-231: a Codex task (`agty codex`) as the messenger reads it: Codex's own `--json` output
 * (`<codex folder>/<id>.jsonl`) as chat items, what it was asked before them, and how it stands by its
 * record. Read-only: a running Codex takes no words. The stream carries no time, so no item has one.
 */
import * as fs from 'fs';
import * as path from 'path';

import { type Refused, refused } from '../../../core/src/agent-tycoon/serverText.js';
import type { ChatItem, WorkRun, WorkRunState } from '../../../core/src/messages.js';
import { formatToolStatus } from '../providers/hook/claude/claude.js';
import type { CodexRecord } from './engine/codex.js';
import { clip, RESULT_MAX, TEXT_MAX, toolArgs } from './transcriptView.js';
import { HEAD_MAX_BYTES, type RunRecords, windowReader, within, withRun, type WorkReader } from './workView.js';

/** Codex's item id, as it pairs a call with its result. */
const CALL_RE = /^[A-Za-z0-9_-]{1,64}$/;

interface CodexItem {
  type?: unknown;
  id?: unknown;
  text?: unknown;
  message?: unknown;
  command?: unknown;
  aggregated_output?: unknown;
  exit_code?: unknown;
  status?: unknown;
  changes?: unknown;
}

/** `p` as seen from `dir`: relative when it lies inside. */
function shown(p: string, dir: string): string {
  const rel = path.relative(dir, p);
  return path.isAbsolute(p) && rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : p;
}

/** The chat items of one line of Codex's output (none for anything but its words, commands, file changes and
 *  errors). `n` names them: Codex starts its item ids again with every thread (each limit lap). */
export function codexLineItems(line: string, n: number, dir: string): ChatItem[] {
  let e: { type?: unknown; message?: unknown; error?: { message?: unknown } | null; item?: CodexItem | null };
  try {
    e = JSON.parse(line) as typeof e;
  } catch {
    return []; // stderr, or a torn line
  }
  if (!e || typeof e !== 'object') return [];
  const items: ChatItem[] = [];
  const add = (item: Omit<ChatItem, 'id' | 'at'>) => items.push({ at: 0, ...item, id: `0-n${n}-${items.length}` });
  const error = (message: unknown) => {
    if (typeof message === 'string' && message.trim()) add({ kind: 'result', text: clip(message.trim(), RESULT_MAX), failed: true });
  };
  if (e.type === 'error') error(e.message);
  else if (e.type === 'turn.failed') error(e.error?.message);
  const item = e.item;
  const done = e.type === 'item.completed';
  if (!item || typeof item !== 'object' || (!done && e.type !== 'item.started')) return items;
  const call = typeof item.id === 'string' && CALL_RE.test(item.id) ? { call: item.id } : {};
  const tool = (toolName: string, input: Record<string, string>, args: string | undefined) =>
    add({ kind: 'tool', toolName, text: formatToolStatus(toolName, input), ...(args && { args }), ...call });
  const result = (text: string, failed: boolean) => {
    if (text || failed) add({ kind: 'result', text: clip(text, RESULT_MAX), ...(failed && { failed }), ...call });
  };
  if (item.type === 'command_execution') {
    const command = typeof item.command === 'string' ? item.command : '';
    if (!done) tool('Bash', { command }, toolArgs({ command }));
    else {
      const failed = item.status === 'failed' || (typeof item.exit_code === 'number' && item.exit_code !== 0);
      result(typeof item.aggregated_output === 'string' ? item.aggregated_output.trim() : '', failed);
    }
  } else if (done && item.type === 'agent_message') {
    if (typeof item.text === 'string' && item.text.trim()) add({ kind: 'assistant', text: clip(item.text.trim(), TEXT_MAX) });
  } else if (done && item.type === 'file_change') {
    const changes = (Array.isArray(item.changes) ? (item.changes as ({ path?: unknown; kind?: unknown } | null)[]) : []).flatMap(
      (c) => (typeof c?.path === 'string' && c.path ? [{ file: shown(c.path, dir), kind: typeof c.kind === 'string' ? c.kind : '' }] : []),
    );
    if (!changes.length) return items;
    tool('Edit', { file_path: changes[0].file }, toolArgs({ file_path: changes.map((c) => c.file).join(', ') }));
    result(changes.map((c) => `${c.kind} ${c.file}`.trim()).join('\n'), item.status === 'failed');
  } else if (done && item.type === 'error') error(item.message);
  return items;
}

/** The lines of one task's stream. Codex writes one error twice (`error`, then `turn.failed`), and again each
 *  time it runs into it: an error is shown once until something else came after it. */
export function codexLines(dir: string): ((line: string, n: number) => ChatItem[]) & { reset: () => void } {
  let last: string | null = null;
  const parse = (line: string, n: number): ChatItem[] => {
    const items = codexLineItems(line, n, dir);
    if (!items.length) return items;
    const error = items[0].kind === 'result' && items[0].call === undefined && items[0].failed ? items[0].text : null;
    if (error !== null && error === last) return [];
    last = error;
    return items;
  };
  return Object.assign(parse, { reset: () => (last = null) });
}

/** What the task was asked, as it was sent (none for a task from before the copy was kept). */
function promptItems(file: string, dir: string, project: string | null): ChatItem[] {
  if (!within(file, dir)) return [];
  let fd: number | null = null;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(Math.min(fs.fstatSync(fd).size, HEAD_MAX_BYTES));
    const text = buf.toString('utf8', 0, fs.readSync(fd, buf, 0, buf.length, 0)).trim();
    if (!text) return [];
    return [{ kind: 'user', text: clip(text, TEXT_MAX), from: 'peer', ...(project && { fromName: project }), id: '0-prompt', at: 0 }];
  } catch {
    return [];
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

const STATES: Record<CodexRecord['state'], WorkRunState> = {
  running: 'running',
  limit: 'running', // it waits and goes on by itself
  done: 'finished',
  failed: 'failed',
  stopped: 'stopped',
};

const iso = (v: string | null | undefined): string | null => {
  const ms = v ? Date.parse(v) : NaN;
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
};

/** How a Codex task stands, by its record. */
export function codexRun(r: CodexRecord, fileMissing: boolean): WorkRun {
  const started = iso(r.ran ?? r.started);
  const ended = iso(r.ended);
  const state = Object.hasOwn(STATES, r.state) ? STATES[r.state] : 'endUnconfirmed'; // a hand-edited record names no prototype member
  return { state, fileMissing, ...(started && { started }), ...(ended && { ended }) };
}

/** The reader of Codex task `id` (checked: parseRunId), or why there is none. A Codex Worker's run is its Worker's. */
export function codexReader(id: string, records: RunRecords): WorkReader | Refused {
  const found = records.codex(id);
  if (!found || found.record.agent) return refused('work_record_missing');
  const { dir } = found;
  let { record } = found;
  const stream = path.join(dir, `${id}.jsonl`);
  const file = () => (within(stream, dir) ? stream : null);
  const prompt = promptItems(path.join(dir, `${id}.prompt.md`), dir, record.project);
  return withRun(windowReader(file, codexLines(record.dir), () => prompt, true), () => {
    record = records.codex(id)?.record ?? record;
    return codexRun(record, file() === null);
  });
}

/**
 * The read-only work view of a temp (T-0056): what a sub-agent or a teammate
 * is doing, for a client that opened it from the character or
 * from the lead's "+N" list. Not a conversation: nothing here sends (words for a sub-agent run go to
 * the agent that started it, office/chat.ts chatSend, when `tellTarget` finds it).
 * T-231: also a run by its execution id alone (`run`: a sub-agent's, or a Codex task, codexView.ts),
 * resolved from the daemon's own records, with how it stands as far as it is recorded.
 *
 * Like the messenger (conversations.ts) it costs nothing while nobody looks:
 * a reader exists only while a client has its view open (at most MAX_OPEN_PER_CLIENT
 * per client, MAX_READERS per daemon), and polls with the office's chat timer.
 * Every string that leaves goes through the secret masker in `seal`, the one
 * choke point; nothing is masked anywhere else, so nothing can skip it.
 */
import * as fs from 'fs';
import * as path from 'path';

import { type Refused, refused } from '../../../core/src/agent-tycoon/serverText.js';
import type { ChatItem, WorkKind, WorkRun } from '../../../core/src/messages.js';
import { SUBAGENT_TASK_MAX_CHARS, SUBAGENT_TASK_SCAN_BYTES } from '../constants.js';
import { codexReader } from './codexView.js';
import { type CodexRecord, ID_RE as CODEX_ID_RE } from './engine/codex.js';
import type { WsSend } from './hooks.js';
import { maskText } from './mask.js';
import type { DirectWords } from './office/directWords.js';
import type { Binding } from './roster.js';
import { lineItems, type LineOptions, spawnLineItems, TranscriptTail } from './transcriptView.js';

export const MAX_OPEN_PER_CLIENT = 2;
export const MAX_READERS = 8;
/** More than the messenger holds: a task's whole run is the point. */
export const WORK_MAX_ITEMS = 150;
const META_MAX_FILES = 400;
const META_MAX_BYTES = 8 * 1024;
/** T-231: how much of a transcript's start is read for its first record (the Lead's prompt). */
export const HEAD_MAX_BYTES = 1024 * 1024;

export interface WorkTarget {
  kind: WorkKind;
  agentId?: number;
  id?: string;
}

/** What one poll found: the items (replacing, or `append`ed). */
export interface WorkDelta {
  items: ChatItem[];
  append?: boolean;
  title?: string;
  /** T-231: the first item (the prompt) was kept and items after it were left out. */
  cut?: boolean;
  /** T-231: how a `run` stands. */
  run?: WorkRun;
}

export interface WorkReader {
  /** Catch up; null when nothing changed. */
  poll(): Promise<WorkDelta | null>;
  /** Everything it holds now (a client that just opened the view). */
  full(): WorkDelta;
}

const KINDS: readonly string[] = ['subagent', 'teammate', 'run'];
const ID_MAX = 200;

/** A well-formed workView: its target and on/off, or null. A `run` keeps only its id (checked by
 *  `parseRunId` when it is resolved, so a bad one is refused with a reason). */
export function parseWorkView(
  msg: Record<string, unknown>,
): { target: WorkTarget; on: boolean } | null {
  const { kind, agentId, id, on } = msg;
  if (typeof on !== 'boolean' || typeof kind !== 'string' || !KINDS.includes(kind)) return null;
  if (agentId !== undefined && !Number.isInteger(agentId)) return null;
  if (id !== undefined && (typeof id !== 'string' || !id || id.length > ID_MAX)) return null;
  if (kind === 'run') return id === undefined ? null : { on, target: { kind: 'run', id: id as string } };
  const needsId = kind !== 'teammate';
  if (agentId === undefined || (needsId && id === undefined)) return null;
  return {
    on,
    target: {
      kind: kind as WorkKind,
      agentId: agentId as number,
      ...(needsId && { id: id as string }),
    },
  };
}

/** A reader for the target, or why there is none. */
export type WorkResolver = (t: WorkTarget) => WorkReader | Refused;

/** `file` is `root` or inside it, symlinks resolved (a missing file is outside). */
export function within(file: string, root: string): boolean {
  try {
    const rel = path.relative(fs.realpathSync(root), fs.realpathSync(file));
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  } catch {
    return false;
  }
}

/** The text a client may see: every field of a delta, masked. */
export function seal(d: WorkDelta): WorkDelta {
  const out: WorkDelta = {
    ...d,
    items: d.items.map((i) => ({
      ...i,
      text: maskText(i.text),
      ...(i.args !== undefined && { args: maskText(i.args) }),
      ...(i.call !== undefined && { call: maskText(i.call) }),
    })),
  };
  if (d.title !== undefined) out.title = maskText(d.title);
  return out;
}

// ── Readers of Claude transcripts ────────────────────────────

/** Who spawned a sub-agent: its user lines are marked as that agent's (transcriptView `lead`). */
export interface SubOptions {
  lead?: LineOptions['lead'];
}

/** A transcript file's first record (a fork's: the one after its context reference), read once per file
 *  (same path and inode). */
export class Head {
  private seen: { file: string; ino: number; items: ChatItem[]; at: number | null } | null = null;
  constructor(private readonly parse: (line: string, n: number) => ChatItem[]) {}

  read(file: string | null): { items: ChatItem[]; at: number | null } {
    if (!file) return { items: [], at: null };
    let fd: number | null = null;
    try {
      const st = fs.statSync(file);
      if (!st.isFile()) return { items: [], at: null };
      if (this.seen?.file === file && this.seen.ino === st.ino) return this.seen;
      fd = fs.openSync(file, 'r');
      const buf = Buffer.alloc(Math.min(st.size, HEAD_MAX_BYTES));
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      let fork = false;
      // The forward reader numbers the first line 1: the same ids for records without a uuid.
      for (let from = 0, no = 1; ; no++) {
        const end = buf.subarray(0, n).indexOf(0x0a, from);
        // No whole line within the budget (still being written, or too long): none, and look again.
        if (end < 0) return { items: [], at: null };
        const line = buf.subarray(from, end).toString('utf8');
        from = end + 1;
        let at: number | null = null;
        try {
          const r = JSON.parse(line) as { type?: unknown; timestamp?: unknown };
          // A forked sub-agent's file opens with a reference to its Lead's conversation: no words, no time.
          // Its prompt is the next record that has any.
          if (no === 1 && r.type === 'fork-context-ref') {
            fork = true;
            continue;
          }
          at = typeof r.timestamp === 'string' ? Date.parse(r.timestamp) || null : null;
        } catch {
          /* a torn first line: no time */
        }
        const items = this.parse(line, no);
        if (fork && !items.length) continue;
        this.seen = { file, ino: st.ino, items, at };
        break;
      }
      return this.seen;
    } catch {
      return { items: [], at: null };
    } finally {
      if (fd !== null) fs.closeSync(fd);
    }
  }
}

/** A transcript reader that also tells when its first record was written. */
export interface FileReader extends WorkReader {
  /** The first record's time (null: none readable). */
  firstAt(): number | null;
}

/** One transcript file, a temp's own (sidechain top to bottom). `root`: where
 *  it must live (the lead's project dir, or the sessions root). Its first record (a sub-agent's
 *  prompt) stays first when the window of WORK_MAX_ITEMS has dropped it (`cut`). */
export function fileReader(file: () => string | null, root: string, opts: SubOptions = {}): FileReader {
  const parse = (l: string, n: number) =>
    lineItems(l, n, { sidechain: true, results: true, ...(opts.lead && { lead: opts.lead }) });
  const head = new Head(parse);
  let current: string | null = null;
  const pick = () => {
    const f = file();
    return (current = f && within(f, root) ? f : null);
  };
  return {
    ...windowReader(pick, parse, () => head.read(current).items),
    firstAt: () => head.read(current).at,
  };
}

/** The newest WORK_MAX_ITEMS of what `pick` names, `head`'s items kept first when the window dropped them (`cut`).
 *  `apart`: they are not the file's own first record (a Codex task's prompt is a file of its own). */
export function windowReader(
  pick: () => string | null,
  parse: ((line: string, n: number) => ChatItem[]) & { reset?: () => void },
  head: () => ChatItem[],
  apart = false,
): WorkReader {
  const tail = new TranscriptTail(WORK_MAX_ITEMS, parse);
  // ponytail: `cut` is said whenever the first record is not in the window, also when the window
  // happens to start right after it (nothing left out); exact counts need a whole-file read. Apart, it
  // is said by the window's count alone: not when only the tail's byte limit left items out.
  const view = (): WorkDelta => {
    const first = head();
    const items = tail.items;
    if (!first.length || items.some((i) => i.id === first[0].id)) return { items };
    const room = WORK_MAX_ITEMS - first.length;
    return { items: [...first, ...items.slice(-room)], ...((!apart || items.length > room) && { cut: true }) };
  };
  return {
    async poll() {
      const d = tail.poll(pick());
      if (!d) return null;
      return d.reset ? { ...view(), append: false } : { items: d.added, append: true };
    },
    full: view,
  };
}

/** The sub-agent's own transcript among a lead's sidecars:
 *  `<lead transcript minus .jsonl>/subagents/*.meta.json` naming the spawn's tool_use id. */
export class SidecarFinder {
  private found: string | null = null;
  private readonly seen = new Set<string>();
  constructor(
    private readonly leadTranscript: string,
    private readonly spawnId: string,
  ) {}

  get dir(): string {
    const { dir, name } = path.parse(this.leadTranscript);
    return path.join(dir, name, 'subagents');
  }

  /** The transcript file once a sidecar names the spawn, else null. Reads only sidecars not seen before. */
  find(): string | null {
    if (this.found && fs.existsSync(this.found)) return this.found;
    let names: string[];
    try {
      names = fs.readdirSync(this.dir);
    } catch {
      return null;
    }
    for (const name of names.filter((n) => n.endsWith('.meta.json') && !this.seen.has(n)).slice(0, META_MAX_FILES)) {
      const meta = path.join(this.dir, name);
      try {
        if (fs.statSync(meta).size > META_MAX_BYTES) {
          this.seen.add(name);
          continue;
        }
        const j = JSON.parse(fs.readFileSync(meta, 'utf8')) as { toolUseId?: unknown };
        this.seen.add(name);
        if (j.toolUseId !== this.spawnId) continue;
        const file = path.join(this.dir, name.replace(/\.meta\.json$/, '.jsonl'));
        if (!fs.existsSync(file)) {
          this.seen.delete(name); // the transcript is not written yet: look again
          continue;
        }
        return (this.found = file);
      } catch {
        // Torn or unreadable: look again next time.
      }
    }
    return null;
  }
}

/** A sub-agent reader that also says what it found. */
export interface SubagentReader extends WorkReader {
  /** Its own transcript (the sidecar's), once found. */
  file(): string | null;
  /** Something of it was found: its own transcript, or records in the lead's. */
  found(): boolean;
  /** When its first record was written: its own transcript's first line, else the spawn in the lead's. */
  firstAt(): number | null;
}

/**
 * A sub-agent by its lead and the spawn's tool_use id: its sidecar transcript
 * when the harness wrote one (background spawns), else the sidechain records
 * the lead logged for it. Both stay inside the lead's project dir.
 */
export function subagentReader(leadTranscript: string, spawnId: string, opts: SubOptions = {}): SubagentReader {
  const root = path.dirname(leadTranscript);
  const finder = new SidecarFinder(leadTranscript, spawnId);
  const inline = new TranscriptTail(WORK_MAX_ITEMS, (l, n) => spawnLineItems(l, spawnId, n, opts.lead));
  let own: FileReader | null = null;
  let ownFile: string | null = null;
  const now = () => own ?? inlineView;
  const inlineView = {
    async poll(): Promise<WorkDelta | null> {
      const d = inline.poll(within(leadTranscript, root) ? leadTranscript : null);
      return d && { items: d.reset ? inline.items : d.added, append: !d.reset };
    },
    full: (): WorkDelta => ({ items: inline.items }),
  };
  return {
    async poll() {
      if (!own) {
        const file = finder.find();
        if (file) {
          ownFile = file;
          own = fileReader(() => file, root, opts);
          const first = await own.poll(); // a whole new view: replaces the inline one
          return first ?? { items: [] };
        }
      }
      return now().poll();
    },
    full: () => now().full(),
    file: () => ownFile,
    found: () => (own ? !!ownFile && within(ownFile, root) : inline.items.length > 0),
    firstAt: () => (own ? own.firstAt() : inline.items[0]?.id.endsWith('-prompt') ? inline.items[0].at || null : null),
  };
}

// ── T-231: a run by its execution id ─────────────────────────

/** A `run` id: a Claude spawn's (its tool_use id), or a Codex task's. */
const CLAUDE_SPAWN_RE = /^[A-Za-z0-9_-]{1,128}$/;
export type RunId = { provider: 'claude'; spawnId: string } | { provider: 'codex'; taskId: string };

export function parseRunId(id: string): RunId | null {
  const colon = id.indexOf(':');
  if (colon < 0) return null;
  const kind = id.slice(0, colon);
  const rest = id.slice(colon + 1);
  if (kind === 'claude' && CLAUDE_SPAWN_RE.test(rest)) return { provider: 'claude', spawnId: rest };
  if (kind === 'codex' && CODEX_ID_RE.test(rest)) return { provider: 'codex', taskId: rest };
  return null;
}

/** What a run's resolver reads: the daemon's own records, nothing the page sent. */
export interface RunRecords {
  /** The roster's binding of an execution (`claude:<spawn id>`), or null. */
  binding(execution: string): Binding | null;
  /** A Codex task's record and the folder it lies in (its output and prompt beside it), or null. */
  codex(id: string): { record: CodexRecord; dir: string } | null;
  /** A named agent's transcript now (a record from before T-231 keeps none of its own). */
  transcriptOf(name: string): string | null;
  /** The transcript of the conversation the owner's words to `name` go into now (an agent chatSend reaches), or null. */
  tellTranscriptOf(name: string): string | null;
  /** Claude Code's projects folder: every transcript read lives inside it. */
  projectsRoot: string;
  /** T-241: the owner's direct way to a running sub-agent (office/directWords.ts), when there is one. */
  direct?: Pick<DirectWords, 'ready' | 'wordsOf'>;
}

/** A recorded transcript path, if it is one the daemon may read: absolute, a `.jsonl`, inside `root`. */
export function usableTranscript(file: unknown, root: string): string | null {
  return typeof file === 'string' && path.isAbsolute(file) && file.endsWith('.jsonl') && within(file, root) && isFile(file)
    ? file
    : null;
}

const isFile = (f: string): boolean => {
  try {
    return fs.statSync(f).isFile();
  } catch {
    return false;
  }
};

/** Whether a sidecar's meta (`agent-<id>.meta.json` beside the transcript) says the sub-agent finished. */
class MetaWatch {
  private sig = '';
  private finished = false;
  read(transcript: string | null): boolean {
    if (!transcript) return false;
    const meta = transcript.replace(/\.jsonl$/, '.meta.json');
    try {
      const st = fs.statSync(meta);
      const sig = `${meta}|${st.ino}|${st.size}|${st.mtimeMs}`;
      if (sig === this.sig) return this.finished;
      this.sig = sig;
      this.finished =
        st.isFile() &&
        st.size <= META_MAX_BYTES &&
        (JSON.parse(fs.readFileSync(meta, 'utf8')) as { finished?: unknown }).finished === true;
    } catch {
      this.sig = '';
      this.finished = false;
    }
    return this.finished;
  }
}

/** A sub-agent's id as SendMessage takes it: its transcript's file name, `agent-<id>.jsonl`. */
const AGENT_FILE = /^agent-([A-Za-z0-9_-]{1,64})\.jsonl$/;

/** Where the owner's words for a run go: its spawner, the sub-agent's id and how it was described. */
export interface TellTarget {
  spawner: string;
  agent: string;
  desc: string;
}

/**
 * T-231: whether run `spawnId` can be told now, the one rule for the composer (WorkRun `tell`) and the
 * send's refusal: its spawner can be written to, and the sub-agent's sidecar lies under the transcript of
 * the conversation that agent is in now (one renewed since cannot reach it). The returned look keeps
 * what it read of the folder while that transcript stays.
 */
export function tellTarget(spawnId: string, records: RunRecords): () => TellTarget | null {
  let finder: { transcript: string; sidecar: SidecarFinder } | null = null;
  return () => {
    const b = records.binding(`claude:${spawnId}`);
    if (typeof b?.spawner !== 'string' || !b.spawner) return null;
    const transcript = usableTranscript(records.tellTranscriptOf(b.spawner), records.projectsRoot);
    if (!transcript) return null;
    if (finder?.transcript !== transcript) finder = { transcript, sidecar: new SidecarFinder(transcript, spawnId) };
    const file = finder.sidecar.find();
    const agent = file && within(file, transcript.replace(/\.jsonl$/, '')) ? AGENT_FILE.exec(path.basename(file))?.[1] : undefined;
    return agent ? { spawner: b.spawner, agent, desc: b.desc ?? '' } : null;
  };
}

/** How a run stands, only as far as it is recorded (WorkRun). */
export function runState(b: Binding | null, finished: boolean, found: boolean, firstAt: number | null): WorkRun {
  const iso = (ms: number) => new Date(ms).toISOString();
  const time = (v: unknown) => (typeof v === 'number' && !Number.isNaN(new Date(v).getTime()) ? v : null);
  // The daemon's own sighting is a start only when it saw the spawn itself, live (`seen: spawn`);
  // `tool`, `replay` and records from before T-185 hold the time it first read of it.
  const sawSpawn = b?.seen === 'spawn' ? time(b.first ?? b.started) : null;
  const started = firstAt ?? sawSpawn;
  // An end the daemon saw itself; a restart's is not one, nor one of a run it read of at start-up or
  // re-bound then (that end may be the read's: the 타임라인's rule).
  const ended = b && b.endedBy === 'end' && !b.rebound && b.seen !== 'replay' ? time(b.ended) : null;
  return {
    state: finished ? 'finished' : b && b.ended === null ? 'running' : 'endUnconfirmed',
    fileMissing: !found,
    ...(started !== null && { started: iso(started) }),
    ...(ended !== null && { ended: iso(ended) }),
    ...(typeof b?.spawner === 'string' && b.spawner && { spawner: b.spawner }),
  };
}

/** The reader of a run, or why there is none. Every path comes from the records, checked. */
export function runReader(id: string, records: RunRecords): WorkReader | Refused {
  const run = parseRunId(id);
  if (!run) return refused('work_run_bad_id');
  if (run.provider === 'codex') return codexReader(run.taskId, records);
  const execution = `claude:${run.spawnId}`;
  const record = () => records.binding(execution);
  const b = record();
  if (!b) return refused('work_record_missing');
  const lead =
    usableTranscript(b.transcript, records.projectsRoot) ??
    (b.transcript === undefined && b.spawner
      ? usableTranscript(records.transcriptOf(b.spawner), records.projectsRoot)
      : null);
  const inner = lead ? subagentReader(lead, run.spawnId, { lead: { ...(b.spawner && { name: b.spawner }) } }) : null;
  const meta = new MetaWatch();
  const tell = tellTarget(run.spawnId, records);
  const state = (): WorkRun => {
    const target = tell();
    const words = records.direct?.wordsOf(run.spawnId) ?? [];
    return {
      ...runState(record(), meta.read(inner?.file() ?? null), inner?.found() ?? false, inner?.firstAt() ?? null),
      ...(target && { tell: true }),
      ...(target && records.direct?.ready(target.spawner, target.agent, run.spawnId) && { direct: true }),
      ...(words.length && { words }),
    };
  };
  return withRun(inner, state);
}

/**
 * T-261: what sub-agent run `id` was given, for the 타임라인's card: the first record of its own transcript
 * (a sidecar), else the spawn's call in its spawner's transcript, searched in the newest
 * SUBAGENT_TASK_SCAN_BYTES only (read asynchronously; only the lines naming the spawn are parsed). Masked,
 * then cut at SUBAGENT_TASK_MAX_CHARS. `{}`: no text of it can be found. A Codex run has no such task here.
 */
export async function runTask(id: string, records: RunRecords): Promise<{ text?: string; cut?: boolean } | Refused> {
  const run = parseRunId(id);
  if (!run) return refused('work_run_bad_id');
  if (run.provider !== 'claude') return {};
  const b = records.binding(`claude:${run.spawnId}`);
  if (!b) return refused('work_record_missing');
  const lead =
    usableTranscript(b.transcript, records.projectsRoot) ??
    (b.transcript === undefined && b.spawner ? usableTranscript(records.transcriptOf(b.spawner), records.projectsRoot) : null);
  if (!lead) return {};
  const own = new SidecarFinder(lead, run.spawnId).find();
  const first =
    own && within(own, path.dirname(lead))
      ? new Head((l, n) => lineItems(l, n, { sidechain: true, lead: {} })).read(own).items.filter((i) => i.kind === 'user')
      : await spawnPrompt(lead, run.spawnId);
  const text = maskText(first.map((i) => i.text).join('\n\n')).trim();
  if (!text) return {};
  return text.length > SUBAGENT_TASK_MAX_CHARS ? { text: text.slice(0, SUBAGENT_TASK_MAX_CHARS), cut: true } : { text };
}

/** The spawn's prompt out of the newest SUBAGENT_TASK_SCAN_BYTES of its spawner's transcript (none: not in there). */
async function spawnPrompt(file: string, spawnId: string): Promise<ChatItem[]> {
  let fh: fs.promises.FileHandle | null = null;
  try {
    fh = await fs.promises.open(file, 'r');
    const size = (await fh.stat()).size;
    const start = Math.max(0, size - SUBAGENT_TASK_SCAN_BYTES);
    const buf = Buffer.alloc(size - start);
    const { bytesRead } = await fh.read(buf, 0, buf.length, start);
    const data = buf.subarray(0, bytesRead);
    // The spawn's call is the first line naming it (its progress records and result come after it).
    for (let at = data.indexOf(spawnId); at >= 0; at = data.indexOf(spawnId, at + 1)) {
      const from = data.lastIndexOf(0x0a, at) + 1;
      const to = data.indexOf(0x0a, at);
      const prompt = spawnLineItems(data.subarray(from, to < 0 ? data.length : to).toString('utf8'), spawnId).filter((i) => i.id.endsWith('-prompt'));
      if (prompt.length) return prompt;
      if (to < 0) break;
      at = to;
    }
    return [];
  } catch {
    return [];
  } finally {
    await fh?.close();
  }
}

/** `inner` (null: nothing to read) with how its run stands: said again whenever that changed. */
export function withRun(inner: WorkReader | null, state: () => WorkRun): WorkReader {
  let told = '';
  return {
    async poll() {
      const d = inner ? await inner.poll() : null;
      const now = state();
      const sig = JSON.stringify(now);
      if (!d && sig === told) return null;
      told = sig;
      return d ? { ...d, run: now } : { items: [], append: true, run: now };
    },
    full: () => ({ ...(inner?.full() ?? { items: [] }), run: state() }),
  };
}

// ── The views ────────────────────────────────────────────────

interface Open {
  target: WorkTarget;
  reader: WorkReader;
  sends: Set<WsSend>;
  /** Sends that still need the whole state. */
  fresh: Set<WsSend>;
}

const keyOf = (t: WorkTarget) => `${t.kind}:${t.agentId ?? ''}:${t.id ?? ''}`;

export class WorkViews {
  private readonly open = new Map<string, Open>();
  private polling = false;
  private again = false;

  constructor(
    private readonly resolve: WorkResolver,
    private readonly log: (line: string) => void = (l) => console.log(`[agty] work view: ${l}`),
  ) {}

  /** workView: open, or close. A refusal is answered with `error` and no items. */
  view(send: WsSend, target: WorkTarget, on: boolean): void {
    const key = keyOf(target);
    const entry = this.open.get(key);
    if (!on) {
      this.release(send, key);
      return;
    }
    // DEVROOM-SUBVIEW: the same client opening it again (the dev room beside the work sheet) gets it whole.
    // ponytail: one subscription per client, so either closing stops both; count per client if that bites.
    if (entry?.sends.has(send)) {
      entry.fresh.add(send);
      void this.poll();
      return;
    }
    const refuse = (why: Refused) =>
      send({ type: 'workContent', ...echo(target), items: [], ...why });
    const mine = [...this.open.values()].filter((o) => o.sends.has(send));
    if (mine.length >= MAX_OPEN_PER_CLIENT) {
      this.log(`${key} refused: ${MAX_OPEN_PER_CLIENT} already open`);
      return refuse(refused('work_view_limit', { max: MAX_OPEN_PER_CLIENT }));
    }
    if (entry) {
      entry.sends.add(send);
      entry.fresh.add(send);
    } else {
      if (this.open.size >= MAX_READERS) return refuse(refused('work_view_busy'));
      const reader = this.resolve(target);
      if ('error' in reader) return refuse(reader);
      this.open.set(key, {
        target,
        reader,
        sends: new Set([send]),
        fresh: new Set([send]),
      });
    }
    void this.poll();
  }

  /** A client left. */
  drop(send: WsSend): void {
    for (const key of [...this.open.keys()]) this.release(send, key);
  }

  get size(): number {
    return this.open.size;
  }

  private release(send: WsSend, key: string): void {
    const entry = this.open.get(key);
    if (!entry) return;
    entry.sends.delete(send);
    entry.fresh.delete(send);
    if (!entry.sends.size) this.open.delete(key);
  }

  /** Catch every open reader up and tell its clients (one poll at a time). */
  async poll(): Promise<void> {
    if (this.polling) {
      this.again = true; // a view opened meanwhile gets its answer right after
      return;
    }
    this.polling = true;
    try {
      for (const entry of [...this.open.values()]) {
        let delta: WorkDelta | null = null;
        try {
          delta = await entry.reader.poll();
        } catch (err) {
          this.log(`${keyOf(entry.target)}: ${err instanceof Error ? err.message : String(err)}`);
        }
        for (const send of entry.sends) {
          const first = entry.fresh.has(send);
          let body: WorkDelta | null = delta;
          try {
            if (first) body = entry.reader.full();
          } catch (err) {
            this.log(`${keyOf(entry.target)}: ${err instanceof Error ? err.message : String(err)}`);
            continue;
          }
          if (!body) continue;
          const out = seal(body);
          send({
            type: 'workContent',
            ...echo(entry.target),
            ...(out.title !== undefined && { title: out.title }),
            items: out.items,
            ...(!first && out.append && { append: true }),
            ...(out.cut && { cut: true }),
            ...(out.run && { run: out.run }),
          });
          entry.fresh.delete(send);
        }
      }
    } finally {
      this.polling = false;
    }
    if (this.again) {
      this.again = false;
      await this.poll();
    }
  }
}

export const echo = (t: WorkTarget) => ({
  kind: t.kind,
  ...(t.agentId !== undefined && { agentId: t.agentId }),
  ...(t.id !== undefined && { id: t.id }),
});

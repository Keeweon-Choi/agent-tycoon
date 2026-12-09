/**
 * T-185: the 현황판's 타임라인 tab, pure. Who ran what, when, on one time axis, from the records the
 * page already holds: jobs (officeJobs), Codex tasks (codexTasks), sub-agents (tempStaff.runs, when the
 * daemon saw them start and end) and the executions recorded on issues (taskBoard). Nothing is
 * summarised or guessed: a run without a known start is not drawn, an end that was not recorded is not
 * made up (a mark, or "still running" only when the record says so). Connectors follow recorded facts
 * only: a Lead's spawn to the sub-agents it started (each run carries its project, the spawn time is
 * its start), and the runs recorded on one issue in time order, a return where the issue's history
 * says it went from 검토 back to work in between. No connector between runs that share nothing.
 */
import type {
  BoardExecution,
  BoardTask,
  BoardTaskStatus,
  CodexTask,
  MessengerContact,
  OfficeJob,
  SubagentRun,
} from '../../../../core/src/messages.js';
import {
  TIMELINE_DAY_MS,
  TIMELINE_DAY_TICK_MS,
  TIMELINE_FUTURE_MS,
  TIMELINE_HOUR_MS,
  TIMELINE_HOUR_TICK_MS,
  TIMELINE_OWNER_GROUP_MS,
  TIMELINE_PERIOD_DAYS,
  TIMELINE_SPAWN_GROUP_MS,
  TIMELINE_TIME_SLACK_MS,
} from '../../constants.js';
import { t, type TranslationKey } from '../../i18n/index.js';
import { codexKind, jobStatus } from './jobs.js';

/** The rows, in their fixed order. */
export const TIMELINE_ROWS = ['owner', 'lead', 'subagent', 'codex', 'job'] as const;
export type TimelineRow = (typeof TIMELINE_ROWS)[number];
/** 1시간 and 오늘 draw the chart; 7일 and 30일 (T-228) list their days, a past day opens as the chart. */
export const TIMELINE_SPANS = ['hour', 'today', 'week', 'month'] as const;
export type TimelineSpan = (typeof TIMELINE_SPANS)[number];
export type TimelinePeriod = 'week' | 'month';
export const isPeriod = (span: TimelineSpan): span is TimelinePeriod => span === 'week' || span === 'month';

/** Where a run's facts come from (the card reads them there). */
export type RunSource =
  | { kind: 'job'; job: OfficeJob }
  | { kind: 'codex'; task: CodexTask }
  | { kind: 'subagent'; run: SubagentRun }
  /** An execution recorded on an issue whose own record the page no longer has (or an agent's). */
  | { kind: 'execution'; execution: BoardExecution; by?: string }
  /** The boss's messages to one Lead, close together (times only; T-261: each one's chat item id, when the daemon sent it). */
  | { kind: 'owner'; name: string; agentId: number; times: number[]; ids: (string | null)[] }
  /** A Lead started these sub-agents, close together (their spawner, as recorded). */
  | { kind: 'spawn'; spawner: string; runs: SubagentRun[] }
  /** Questions waiting on the boss, each since the Lead's message that asked it. */
  | { kind: 'wait'; asks: Ask[] };

/** A question waiting on the boss: the Lead's last message (stored) and when it was written. */
export interface Ask {
  name: string;
  agentId: number;
  since: number;
  text: string | null;
  /** T-261: the chat item id of that message (the contact's newest reply), when known. */
  id?: string;
}

export interface TimelineRun {
  /** `job:<id>`, `codex:<id>`, `claude:<spawn id>`, `agent:<assignment id>`. */
  key: string;
  row: TimelineRow;
  /** The stored description or title, as it is (null: the row's own word stands in). */
  label: string | null;
  start: number;
  /** null: still running (the record says so), drawn open to now. */
  end: number | null;
  /** Only a start is recorded (no end will come): drawn as a mark, not a bar. */
  mark: boolean;
  failed: boolean;
  /** The issue the run is recorded on. */
  issue: BoardTask | null;
  source: RunSource;
  /** A waiting stretch (the boss's row): drawn dashed. */
  dashed?: boolean;
  /** Its start was not seen (a sub-agent first met by a tool or in the start-up read): `start` is when it was first seen. */
  startUnseen?: boolean;
  /** It ended, but when is not known (a daemon restart in between): drawn as a start mark. */
  endUnknown?: boolean;
}

const time = (v: string | null | undefined): number | null => {
  const n = v ? Date.parse(v) : NaN;
  return Number.isFinite(n) ? n : null;
};

const jobRef = (job: OfficeJob) => job.id ?? `pid:${job.pid}`;

/** The history line `attach` wrote for an execution: who attached it. */
export const attachedBy = (task: BoardTask, e: BoardExecution): string | undefined =>
  task.history.find((h) => h.change === `execution ${e.id}`)?.by;

export interface RunInput {
  jobs: readonly OfficeJob[];
  codex: readonly CodexTask[];
  subagents: readonly SubagentRun[];
  tasks: readonly BoardTask[];
  /** The office's Leads: an issue handed to an agent is drawn on the 리드 row only when one of them did it. */
  leads: ReadonlySet<string>;
  /** The messenger's contacts: when the boss wrote to each (ownerAt). */
  contacts?: readonly MessengerContact[];
  /** The questions waiting on the boss. */
  asks?: readonly Ask[];
  /** Draw the executions recorded on issues whose own record the page lacks (T-228: off for a past day,
   *  whose records come whole from the daemon: an issue's execution alone would be a partial picture). */
  executions?: boolean;
  now: number;
}

/** Times split where the gap from a group's first exceeds `gap` (sorted). */
function groups<T>(items: readonly T[], at: (x: T) => number, gap: number): T[][] {
  const out: T[][] = [];
  for (const x of [...items].sort((a, b) => at(a) - at(b))) {
    const last = out.at(-1);
    if (last && at(x) - at(last[0]) <= gap) last.push(x);
    else out.push([x]);
  }
  return out;
}

/** Every run the records hold a start for, each once. */
export function timelineRuns({ jobs, codex, subagents, tasks, leads, contacts = [], asks = [], executions = true, now }: RunInput): TimelineRun[] {
  const issueOf = new Map<string, BoardTask>();
  for (const task of tasks) for (const e of task.executions ?? []) if (!issueOf.has(e.id)) issueOf.set(e.id, task);
  const taskById = new Map(tasks.map((x) => [x.id, x]));
  const linked = (key: string, id?: string) => issueOf.get(key) ?? (id ? taskById.get(id) : undefined) ?? null;
  const out: TimelineRun[] = [];
  const seen = new Set<string>();

  for (const job of jobs) {
    const start = time(job.started);
    if (start === null) continue;
    const key = `job:${jobRef(job)}`;
    const end = job.ended ? time(job.ended) : null;
    const kind = jobStatus(job, now).kind;
    seen.add(key);
    out.push({
      key,
      row: 'job',
      label: job.label ?? null,
      start,
      end,
      mark: !!job.ended && end === null,
      failed: kind === 'failed' || kind === 'timeout',
      issue: linked(key, job.run?.task),
      source: { kind: 'job', job },
    });
  }

  for (const task of codex) {
    const start = time(task.started);
    const kind = codexKind(task);
    if (start === null || kind === 'queued') continue;
    const key = `codex:${task.id}`;
    const end = time(task.ended);
    const open = kind === 'running' || kind === 'limit';
    seen.add(key);
    out.push({
      key,
      row: 'codex',
      label: task.title ?? task.spec ?? null,
      start,
      end: open ? null : end,
      // Over, with no end on the record: a start mark.
      mark: !open && end === null,
      failed: kind === 'failed',
      issue: linked(key, task.task),
      source: { kind: 'codex', task },
    });
  }

  // The boss's messages, grouped per Lead: marks (when, how many; never the words).
  for (const c of contacts) {
    const ids = c.ownerIds?.length === c.ownerAt?.length ? c.ownerIds : undefined;
    const sent = (c.ownerAt ?? []).map((at, i) => ({ at, id: ids?.[i] ?? null }));
    for (const g of groups(sent, (x) => x.at, TIMELINE_OWNER_GROUP_MS))
      out.push({
        key: `owner:${c.name}:${g[0].at}`,
        row: 'owner',
        label: null,
        start: g[0].at,
        end: null,
        mark: true,
        failed: false,
        issue: null,
        source: { kind: 'owner', name: c.name, agentId: c.agentId, times: g.map((x) => x.at), ids: g.map((x) => x.id) },
      });
  }
  if (asks.length) {
    const since = Math.min(...asks.map((a) => a.since));
    out.push({ key: 'wait', row: 'owner', label: null, start: since, end: null, mark: false, failed: false, issue: null, source: { kind: 'wait', asks: [...asks] }, dashed: true });
  }

  // A Lead's spawns: the sub-agents it started close together are one mark on the 리드 row. Only a
  // spawn the daemon saw live (not re-bound after a restart), and only a Lead's: a Worker or an
  // outside session has no row of its own here, so its sub-agents get no mark.
  const bySpawner = new Map<string, SubagentRun[]>();
  for (const run of subagents)
    if (run.seen === 'spawn' && !run.rebound && run.spawner && leads.has(run.spawner) && time(run.started) !== null)
      bySpawner.set(run.spawner, [...(bySpawner.get(run.spawner) ?? []), run]);
  for (const [spawner, list] of bySpawner)
    for (const g of groups(list, (r) => time(r.started)!, TIMELINE_SPAWN_GROUP_MS))
      out.push({
        key: `spawn:${g[0].execution}`,
        row: 'lead',
        label: null,
        start: time(g[0].started)!,
        end: null,
        mark: true,
        failed: false,
        issue: null,
        source: { kind: 'spawn', spawner, runs: g },
      });

  for (const run of subagents) {
    const start = time(run.started);
    if (start === null) continue;
    // An end is observed only for a run the daemon followed live from its binding on.
    const endUnknown = !!run.ended && (run.rebound === true || run.endedBy === 'restart' || run.seen === 'replay');
    const end = endUnknown ? null : time(run.ended);
    out.push({
      key: run.execution,
      row: 'subagent',
      label: run.desc ?? null,
      start,
      end,
      mark: !!run.ended && end === null,
      failed: false, // the daemon records no outcome for a sub-agent
      issue: null,
      source: { kind: 'subagent', run },
      ...(run.seen !== 'spawn' && { startUnseen: true }),
      ...(endUnknown && { endUnknown: true }),
    });
  }

  if (!executions) return out;
  for (const task of tasks)
    for (const e of task.executions ?? []) {
      if (seen.has(e.id)) continue;
      const start = time(e.startedAt);
      if (start === null) continue;
      seen.add(e.id);
      if (e.kind === 'agent') {
        // Handed to an agent: only the moment is recorded (no end), and only a Lead's hand is the 리드 row's.
        const by = attachedBy(task, e);
        if (!by || !leads.has(by)) continue;
        out.push({ key: e.id, row: 'lead', label: task.title, start, end: null, mark: true, failed: false, issue: task, source: { kind: 'execution', execution: e, by } });
        continue;
      }
      const end = time(e.endedAt?.value);
      const exit = e.exit?.value;
      out.push({
        key: e.id,
        row: e.kind === 'job' ? 'job' : 'codex',
        label: task.title,
        start,
        // The record is gone and no end was observed: nothing says it still runs.
        end,
        mark: end === null,
        failed: typeof exit === 'number' && exit !== 0,
        issue: task,
        source: { kind: 'execution', execution: e },
      });
    }
  return out;
}

// ── Connectors ───────────────────────────────────────────────

export interface TimelineLink {
  from: string;
  to: string;
  /** spawn: a Lead started it; next: the issue's next run; back: the issue went from 검토 back to work between them. */
  kind: 'spawn' | 'next' | 'back';
  /** back: the status it went to. */
  status?: BoardTaskStatus;
}

const BACK = /(?:^|, )status review → (\w+)/;

/** The connectors the records support, nothing else. */
export function timelineLinks(runs: readonly TimelineRun[]): TimelineLink[] {
  const out: TimelineLink[] = [];
  for (const r of runs)
    if (r.source.kind === 'spawn') for (const s of r.source.runs) out.push({ from: r.key, to: s.execution, kind: 'spawn' });
  const byIssue = new Map<BoardTask, TimelineRun[]>();
  for (const r of runs) if (r.issue) byIssue.set(r.issue, [...(byIssue.get(r.issue) ?? []), r]);
  for (const [task, list] of byIssue) {
    // A job's start is whole seconds: runs started in one second go in the order they were recorded on the
    // issue (T-253: the daemon lists `<id>-2` before `<id>`, so a retry came first and its pair was lost).
    const order = new Map((task.executions ?? []).map((e, i) => [e.id, i]));
    const at = (r: TimelineRun) => order.get(r.key) ?? order.size;
    const sorted = [...list].sort((a, b) => a.start - b.start || at(a) - at(b));
    for (let i = 1; i < sorted.length; i++) {
      const [a, b] = [sorted[i - 1], sorted[i]];
      const aEnd = a.mark ? a.start : a.end;
      // Only one after another: a run still going (or overlapping) hands nothing on.
      if (aEnd === null || aEnd > b.start) continue;
      const back = task.history
        .filter((h) => {
          const at = Date.parse(h.at);
          return at >= aEnd && at < b.start + TIMELINE_TIME_SLACK_MS;
        })
        .map((h) => BACK.exec(h.change)?.[1])
        // Only a move back to work is a return (검토 → 막힘 is not).
        .find((x) => x === 'doing');
      out.push(back ? { from: a.key, to: b.key, kind: 'back', status: back as BoardTaskStatus } : { from: a.key, to: b.key, kind: 'next' });
    }
  }
  return out;
}

// ── The axis ─────────────────────────────────────────────────

export interface TimeWindow {
  from: number;
  to: number;
  now: number;
}

/** The host's midnight before `now` (ms). */
export const hostMidnight = (now: number, offsetMin: number): number => {
  const off = offsetMin * 60_000;
  return Math.floor((now + off) / 86_400_000) * 86_400_000 - off;
};

/** 1시간: the last hour and a little future; 오늘: the host's day, midnight to midnight. */
export function timeWindow(span: TimelineSpan, now: number, offsetMin: number): TimeWindow {
  if (span === 'hour') return { from: now - TIMELINE_HOUR_MS, to: now + TIMELINE_FUTURE_MS, now };
  const from = hostMidnight(now, offsetMin);
  return { from, to: from + 86_400_000, now };
}

/** Where `at` sits on the window, 0 (left edge) to 1 (right edge), clamped. */
export const xOf = (at: number, w: TimeWindow): number => Math.min(1, Math.max(0, (at - w.from) / (w.to - w.from)));

/** The tick times inside the window: every 10 minutes on 1시간, every 2 hours on 오늘 (host time). */
export function ticks(w: TimeWindow, span: TimelineSpan, offsetMin: number): number[] {
  const step = span === 'hour' ? TIMELINE_HOUR_TICK_MS : TIMELINE_DAY_TICK_MS;
  const off = offsetMin * 60_000;
  const out: number[] = [];
  for (let at = Math.ceil((w.from + off) / step) * step - off; at <= w.to; at += step) out.push(at);
  return out;
}

/** "14:05" in the host's time. */
export function clockText(at: number, offsetMin: number): string {
  const d = new Date(at + offsetMin * 60_000);
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}

// ── 7일 and 30일 (T-228): one row per host day ───────────────

/**
 * The period's host days, newest first, today included: each one's midnight (ms).
 * ponytail: one UTC offset (the host's today) for every day: on a host with daylight saving the days
 * across a change are an hour off. Per-day offsets from the host if one ever needs them.
 */
export function periodDays(period: TimelinePeriod, now: number, offsetMin: number): number[] {
  const today = hostMidnight(now, offsetMin);
  return Array.from({ length: TIMELINE_PERIOD_DAYS[period] }, (_, i) => today - i * TIMELINE_DAY_MS);
}

/** A past day's chart: its host midnight to the next (a run still going is drawn to its edge). */
export const dayWindow = (day: number, now: number): TimeWindow => ({ from: day, to: day + TIMELINE_DAY_MS, now });

/** What the chart's sentence and a day's row count as a run: a bar (a mark or the boss's wait is not one). */
export const isRun = (r: TimelineRun): boolean => !r.mark && !r.dashed;

export interface DayRow {
  day: number;
  runs: number;
  failed: number;
  /** The share of the day each run ran (0..1, cut at the day's ends; a run still going to now), the failed ones last (drawn on top). */
  spans: { x0: number; x1: number; failed: boolean }[];
}

/** Each day's runs: the runs its chart would count (the same `inWindow`), what failed, where they ran. */
export function dayRows(runs: readonly TimelineRun[], days: readonly number[], now: number): DayRow[] {
  return days.map((day) => {
    const w = dayWindow(day, now);
    const mine = runs.filter((r) => isRun(r) && inWindow(r, w));
    return {
      day,
      runs: mine.length,
      failed: mine.filter((r) => r.failed).length,
      spans: mine
        .map((r) => ({ x0: xOf(r.start, w), x1: xOf(r.end ?? now, w), failed: r.failed }))
        .sort((a, b) => Number(a.failed) - Number(b.failed)),
    };
  });
}

/** The period's runs, each once (a run across a midnight is on two days' rows), and how many failed. */
export function periodCount(runs: readonly TimelineRun[], from: number, to: number, now: number): { runs: number; failed: number } {
  const mine = runs.filter((r) => isRun(r) && inWindow(r, { from, to, now }));
  return { runs: mine.length, failed: mine.filter((r) => r.failed).length };
}

/** The period's sentence: how many ran and, when any did, how many of them failed. */
export function periodSay(span: TimelinePeriod, c: { runs: number; failed: number }): string {
  const title = t(`timeline.title.${span}`);
  if (!c.runs) return t(`timeline.empty.${span}`);
  return c.failed ? t('timeline.say.periodFailed', { span: title, total: c.runs, failed: c.failed }) : t('timeline.say.period', { span: title, total: c.runs });
}

const hostDate = (at: number, offsetMin: number) => {
  const d = new Date(at + offsetMin * 60_000);
  return { month: t(`clock.month${d.getUTCMonth()}` as TranslationKey), day: d.getUTCDate(), weekday: t(`clock.day${d.getUTCDay()}` as TranslationKey) };
};

/** A day's name: 오늘 for today, else its date ("12월 2일 (화)"). */
export const dayText = (day: number, now: number, offsetMin: number): string =>
  day === hostMidnight(now, offsetMin) ? t('timeline.title.today') : t('timeline.date', hostDate(day, offsetMin));

/** A time on a past day's chart: "14:05", with its date when it is on another day ("12월 1일 23:10"). */
export function timeOn(at: number, w: TimeWindow, offsetMin: number): string {
  const time = clockText(at, offsetMin);
  return at >= w.from && at < w.to ? time : t('timeline.dateTime', { ...hostDate(at, offsetMin), time });
}

// ── Placing the runs ─────────────────────────────────────────
// The chart's own pixels: a label is drawn only where all of it fits without touching another label or
// bar on its lane (on the row's first lanes only), else its run stands alone (its name a hover or a
// click away, never cut to a stub);
// every run keeps a bar of a least width and a hit area of its own, and runs on one lane keep a gap, so
// a burst still reads as several.

export interface Placed {
  run: TimelineRun;
  /** Its times on the chart, 0..1 (x1 = x0 for a mark). */
  x0: number;
  x1: number;
  /** Its drawn bar, px: at least the least width, however short (a mark's: its time). */
  bar0: number;
  bar1: number;
  /** What it holds on its lane, px: its bar or hit area, its end mark and, labelled, its label. */
  left: number;
  right: number;
  /** Its label's left, px: at its start, or pulled left so it ends at the now line (or the edge). */
  labelAt: number;
  /** The label ends at its time or the now line instead of starting there. */
  leftward: boolean;
  labelled: boolean;
  /** It began before the window: drawn from the left edge. */
  clipped: boolean;
  lane: number;
}

export interface PlaceOptions {
  /** The chart's width, px. */
  width: number;
  /** A run's whole label, px (0: not measured yet: drawn without one). */
  labelPx: (run: TimelineRun) => number;
  /** What a labelled finished run's end mark takes past its bar (its tick, or the cross and its word), px. */
  endPx: (run: TimelineRun) => number;
  /** The least drawn bar, px. */
  minBarPx: number;
  /** The least clickable width of a run without a label (a mark: around its dot), px. */
  hitPx: number;
  /** Kept free between two things on one lane, px. */
  gapPx: number;
  /** A mark's pill begins this far before its time (its dot sits on the time), px. */
  pinInsetPx: number;
  /** At most this many lanes a row; the rest folds into one "+N". */
  maxLanes: number;
  /** Words go on at most this many lanes of a row (a mark's on the first only). */
  labelLanes: number;
  /** Where a label may end: the now line, or (a narrow chart, whose heads cover its left) the right edge. */
  edge: 'now' | 'end';
}

export interface PlacedRow {
  row: TimelineRow;
  lanes: number;
  items: Placed[];
  /** The runs past the lane cap, folded into one "+N" on the last lane. */
  overflow: TimelineRun[];
}

/** The runs seen in the window: a bar crosses it, a mark is inside it. */
export function inWindow(run: TimelineRun, w: TimeWindow): boolean {
  if (run.mark) return run.start >= w.from && run.start <= w.to;
  return run.start <= w.to && (run.end ?? w.now) >= w.from;
}

type Span = { left: number; right: number };

/** A run's place without a label and, when one fits inside the chart, with it. */
function shapes(run: TimelineRun, w: TimeWindow, o: PlaceOptions) {
  const W = o.width;
  const a = xOf(run.start, w) * W;
  const now = xOf(w.now, w) * W;
  const b = run.mark ? a : xOf(run.end ?? w.now, w) * W;
  const edge = Math.max(b, o.edge === 'now' ? now : W);
  const label = o.labelPx(run);
  let bar1 = a;
  let bare: Span;
  let box: Span;
  let leftward: boolean;
  if (run.mark) {
    bare = { left: a - o.hitPx / 2, right: a + o.hitPx / 2 };
    // Its pill grows right from its dot, or left when that would pass the edge.
    leftward = a - o.pinInsetPx + label > edge;
    box = leftward ? { left: a + o.pinInsetPx - label, right: a + o.pinInsetPx } : { left: a - o.pinInsetPx, right: a - o.pinInsetPx + label };
  } else if (run.dashed) {
    bar1 = Math.max(now, a);
    bare = { left: a, right: Math.max(bar1, a + o.hitPx) };
    // The wait's words end on the now line (on a narrow chart they start at its start).
    leftward = o.edge === 'now';
    box = leftward ? { left: Math.min(a, now - label), right: now } : { left: a, right: a + label };
  } else {
    bar1 = Math.max(b, a + o.minBarPx);
    bare = { left: a, right: Math.max(bar1, a + o.hitPx) };
    const at = Math.max(0, Math.min(a, edge - label));
    leftward = at < a;
    const end = run.end === null ? 0 : o.endPx(run);
    box = { left: at, right: Math.max(at + label, bar1 + end) };
  }
  // Inside the chart. A run's words end by the now line (`at` above); its end mark sits at its end and may
  // reach into the future stretch: a run that failed just now keeps its cross and its word.
  const fits = label > 0 && box.left >= 0 && box.right <= W;
  const full: Span = { left: Math.min(bare.left, box.left), right: Math.max(bare.right, box.right) };
  return { a, bar1, bare, full: fits ? full : null, labelAt: box.left, leftward };
}

/** The window's runs by row (fixed order, empty rows left out), each on its lane, labelled where it fits. */
export function placeRuns(runs: readonly TimelineRun[], w: TimeWindow, o: PlaceOptions): PlacedRow[] {
  return TIMELINE_ROWS.flatMap((row) => {
    const mine = runs.filter((r) => r.row === row && inWindow(r, w)).sort((p, q) => p.start - q.start);
    if (!mine.length) return [];
    const ends: number[] = [];
    // The first lane whose last thing ends a gap before `left`; a new one while `cap` allows.
    const laneFor = (left: number, cap: number) => {
      const free = ends.findIndex((end, i) => i < cap && end + o.gapPx <= left);
      return free >= 0 ? free : ends.length < cap ? ends.length : -1;
    };
    const items: Placed[] = mine.map((run) => {
      const s = shapes(run, w, o);
      // Words take at most `labelLanes` lanes of a row, a mark's only the first: a busy day would otherwise
      // stack a staircase of names (or a column of the same pill); past them a run is its bar, a mark its dot.
      let lane = s.full ? laneFor(s.full.left, run.mark ? 1 : Math.min(o.labelLanes, o.maxLanes)) : -1;
      const labelled = lane >= 0;
      if (!labelled) lane = laneFor(s.bare.left, Infinity);
      const held = labelled ? s.full! : s.bare;
      ends[lane] = held.right;
      const x0 = xOf(run.start, w);
      return {
        run,
        x0,
        x1: run.mark ? x0 : xOf(run.end ?? w.now, w),
        bar0: s.a,
        bar1: s.bar1,
        left: held.left,
        right: held.right,
        labelAt: s.labelAt,
        leftward: s.leftward,
        labelled,
        clipped: run.start < w.from,
        lane,
      };
    });
    const used = ends.length;
    if (used <= o.maxLanes) return [{ row, lanes: used, items, overflow: [] }];
    // Past the cap: the last lane holds the "+N", the runs that would go there or further fold into it.
    const kept = items.filter((p) => p.lane < o.maxLanes - 1);
    const overflow = items.filter((p) => p.lane >= o.maxLanes - 1).map((p) => p.run);
    return [{ row, lanes: o.maxLanes, items: kept, overflow }];
  });
}

/**
 * Which ticks write their time: a tick's words sit centred on it and are left out where they would
 * reach past the chart's left edge (under the row heads) or come within `gapPx` of the now tag; ticks
 * closer than their words and the gap write every second (third, ...) time, counted from the first tick.
 * `xs` px, evenly spaced.
 */
export function tickLabels(xs: readonly number[], o: { tickPx: number; nowPx: number; nowTagPx: number; gapPx: number }): boolean[] {
  const nowL = o.nowPx - o.nowTagPx / 2 - o.gapPx;
  const nowR = o.nowPx + o.nowTagPx / 2 + o.gapPx;
  const step = xs.length > 1 ? Math.max(1, Math.ceil((o.tickPx + o.gapPx) / (xs[1] - xs[0]))) : 1;
  return xs.map((x, i) => i % step === 0 && x - o.tickPx / 2 >= 0 && (x + o.tickPx / 2 <= nowL || x - o.tickPx / 2 >= nowR));
}

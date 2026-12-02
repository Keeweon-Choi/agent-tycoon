/**
 * T-207: the 현황판's 실행 tab, pure. One list of every run (jobs, Codex tasks, sub-agents), built on the
 * 타임라인's own model (timeline.ts `timelineRuns`) so the two never disagree, plus the live waits that
 * model leaves out because they have no start yet (a GPU job in the queue, a Codex task asked for). What
 * a row and the detail say is a fixed template filled with stored facts; a bar fills only from a measured
 * count (a tqdm bar from the job's `bars`, or `runFill`'s median rule), otherwise nothing fills.
 */
import type { BoardTask, CodexTask, JobProgress, OfficeJob, SubagentRun } from '../../../../core/src/messages.js';
import { RUNS_BAR_STALE_MS, RUNS_WAITED_MS } from '../../constants.js';
import { t } from '../../i18n/index.js';
import { runFill } from '../game/gameState.js';
import { codexKind, jobStatus, spanText } from './jobs.js';
import { attachedBy, type RunSource, type TimelineRun, timelineRuns } from './timeline.js';

export type RunKind = 'job' | 'codex' | 'subagent';
export type RunChip = 'all' | RunKind;
export const RUN_CHIPS: readonly RunChip[] = ['all', 'job', 'codex', 'subagent'];
/** `wait`: live but not running (a GPU job in the queue, a Codex task asked for or at its limit). `ended`: over, no outcome recorded. */
export type RunState = 'running' | 'wait' | 'done' | 'failed' | 'stopped' | 'timeout' | 'ended';

export interface RunItem {
  /** The 타임라인's key: `job:<id or pid:n>`, `codex:<id>`, a sub-agent's execution, an issue's execution id. */
  key: string;
  kind: RunKind;
  state: RunState;
  /** The stored description or title, as it is. */
  label: string | null;
  project: string | null;
  issue: BoardTask | null;
  /** When it began running (null: a wait that has not started). */
  start: number | null;
  /** A wait: since it was asked for. */
  since: number | null;
  /** When it ended (null: live, or the end is not known). */
  end: number | null;
  source: RunSource;
  /** A job's main tqdm bar (mainBar) and the rest, in the order of `bars`. */
  bar: JobProgress | null;
  bars: readonly JobProgress[];
  /** What fills the bar: a tqdm count, or the median of earlier runs; null: nothing measured. */
  fill: { pct: number; source: 'tqdm' | 'median' } | null;
}

const time = (v: string | null | undefined): number | null => {
  const n = v ? Date.parse(v) : NaN;
  return Number.isFinite(n) ? n : null;
};

/** The bar that changed last (`at`) is the main one; ties go to the last in `bars`. */
export function mainBar(bars: readonly JobProgress[] | null | undefined): number {
  let best = -1;
  let at = -Infinity;
  (bars ?? []).forEach((b, i) => {
    const n = time(b.at) ?? -Infinity;
    if (best < 0 || n >= at) [best, at] = [i, n];
  });
  return best;
}

/** A job that waited before it started (a GPU queue): its 생성 · 시작 line says something only then. */
export function waited(job: OfficeJob): boolean {
  const [c, s] = [time(job.created), time(job.started)];
  return c !== null && s !== null && s - c >= RUNS_WAITED_MS;
}

/** A bar that has not changed for RUNS_BAR_STALE_MS (or says no time) is drawn quiet. */
export const staleBar = (bar: JobProgress, now: number): boolean => {
  const at = time(bar.at);
  return at === null || now - at > RUNS_BAR_STALE_MS;
};

const jobState = (job: OfficeJob, now: number): RunState => {
  const kind = jobStatus(job, now).kind;
  return kind === 'gpuWait' ? 'wait' : kind;
};

const codexState = (task: CodexTask): RunState => {
  const kind = codexKind(task);
  return kind === 'queued' || kind === 'limit' ? 'wait' : kind;
};

const jobRef = (job: OfficeJob) => job.id ?? `pid:${job.pid}`;

function jobFill(job: OfficeJob, bars: readonly JobProgress[], i: number): RunItem['fill'] {
  if (job.ended || job.gpu === 'queued') return null;
  if (i >= 0) return { pct: Math.max(0, Math.min(100, bars[i].pct)), source: 'tqdm' };
  return runFill(job);
}

/** The runs of the list: the 타임라인's jobs, Codex tasks and sub-agents (and executions recorded on
 *  issues whose own record is gone), and the live waits it does not draw. */
export function runItems(runs: readonly TimelineRun[], waits: { jobs: readonly OfficeJob[]; codex: readonly CodexTask[] }, now: number): RunItem[] {
  const out: RunItem[] = [];
  for (const r of runs) {
    if (r.row !== 'job' && r.row !== 'codex' && r.row !== 'subagent') continue;
    const s = r.source;
    const base = { key: r.key, label: r.label, issue: r.issue, start: r.start, since: null, end: r.end, source: s, bar: null, bars: [], fill: null };
    if (s.kind === 'job') {
      const bars = s.job.ended ? [] : (s.job.bars ?? []);
      const i = mainBar(bars);
      out.push({ ...base, kind: 'job', state: jobState(s.job, now), project: s.job.project, bars, bar: i >= 0 ? bars[i] : null, fill: jobFill(s.job, bars, i) });
    } else if (s.kind === 'codex') out.push({ ...base, kind: 'codex', state: codexState(s.task), project: s.task.project });
    else if (s.kind === 'subagent') out.push({ ...base, kind: 'subagent', state: r.end === null && !r.mark ? 'running' : 'ended', project: s.run.project });
    else if (s.kind === 'execution') {
      const exit = s.execution.exit?.value;
      const state: RunState = typeof exit === 'number' ? (exit === 0 ? 'done' : 'failed') : 'ended';
      out.push({ ...base, kind: r.row === 'job' ? 'job' : 'codex', state, project: r.issue?.project ?? null, end: r.end ?? r.start });
    }
  }
  for (const job of waits.jobs)
    if (!job.ended && time(job.started) === null)
      out.push({ key: `job:${jobRef(job)}`, kind: 'job', state: 'wait', label: job.label ?? null, project: job.project, issue: null, start: null, since: time(job.created), end: null, source: { kind: 'job', job }, bar: null, bars: [], fill: null });
  for (const task of waits.codex)
    if (codexKind(task) === 'queued')
      out.push({ key: `codex:${task.id}`, kind: 'codex', state: 'wait', label: task.title ?? task.spec ?? null, project: task.project, issue: null, start: null, since: time(task.created), end: null, source: { kind: 'codex', task }, bar: null, bars: [], fill: null });
  return out;
}

/** 실행 중, as the 실행 tab's head counts it for every project: jobs and Codex tasks running, sub-agents
 *  started and not ended (T-212). The top bar, the phone's control centre, the billboard and the 요약 say
 *  this one number; their waits stay `workCounts`'. Issues are left out: an execution recorded on one is
 *  never running. No clock: whether a run runs is read from its record alone (start, end, GPU lease), so
 *  the counters need no tick of their own. */
export function runningCount(src: { jobs: readonly OfficeJob[]; codex: readonly CodexTask[]; subagents: readonly SubagentRun[] }): number {
  const runs = timelineRuns({ ...src, tasks: [], leads: new Set(), now: 0 });
  return runItems(runs, src, 0).filter((i) => i.state === 'running').length;
}

export const isLive = (i: RunItem) => i.state === 'running' || i.state === 'wait';
export const isFailed = (i: RunItem) => i.state === 'failed' || i.state === 'timeout';
/** When an ended run ended (or, its end not known, began). */
const endedAt = (i: RunItem) => i.end ?? i.start ?? 0;

export interface RunList {
  /** The chips' counts: what runs now and what ended today, by kind. */
  counts: Record<RunChip, number>;
  /** Running with a measured bar, newest first. */
  measured: RunItem[];
  /** Running with nothing measured, newest first; then the waits. */
  unmeasured: RunItem[];
  running: number;
  waiting: number;
  /** The live runs per project, most first. */
  projects: { name: string | null; count: number }[];
  /** Ended today: the failed first, then newest first. */
  ended: RunItem[];
  /** Ended before today, newest first. */
  earlier: RunItem[];
}

export function runList(items: readonly RunItem[], chip: RunChip, dayStart: number): RunList {
  const counts: Record<RunChip, number> = { all: 0, job: 0, codex: 0, subagent: 0 };
  const today = (i: RunItem) => isLive(i) || endedAt(i) >= dayStart;
  for (const i of items)
    if (today(i)) {
      counts.all++;
      counts[i.kind]++;
    }
  const shown = items.filter((i) => chip === 'all' || i.kind === chip);
  const newest = (a: RunItem, b: RunItem) => (b.start ?? b.since ?? 0) - (a.start ?? a.since ?? 0);
  const running = shown.filter((i) => i.state === 'running').sort(newest);
  const waits = shown.filter((i) => i.state === 'wait').sort(newest);
  const ended = shown.filter((i) => !isLive(i));
  const perProject = new Map<string | null, number>();
  for (const i of [...running, ...waits]) perProject.set(i.project, (perProject.get(i.project) ?? 0) + 1);
  return {
    counts,
    measured: running.filter((i) => i.fill),
    unmeasured: [...running.filter((i) => !i.fill), ...waits],
    running: running.length,
    waiting: waits.length,
    projects: [...perProject].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || (a.name ?? '').localeCompare(b.name ?? '')),
    ended: ended
      .filter((i) => endedAt(i) >= dayStart)
      .sort((a, b) => Number(isFailed(b)) - Number(isFailed(a)) || endedAt(b) - endedAt(a)),
    earlier: ended.filter((i) => endedAt(i) < dayStart).sort((a, b) => endedAt(b) - endedAt(a)),
  };
}

// ── Words: fixed templates filled with what the records hold ──

const join = (parts: readonly (string | null | undefined | false)[]) => parts.filter(Boolean).join(' · ');

/** A tqdm bar's own text, as it printed it: "train 1480/4000 · 21:19 남음 · 1.97it/s · loss=0.412". */
export const barText = (b: JobProgress): string =>
  join([[b.label, b.count].filter(Boolean).join(' '), b.eta && t('runs.bar.left', { eta: b.eta }), b.rate, b.postfix]);

/** What a measured bar shows beside it: the count as printed, else the percent. */
export const barMeasure = (item: RunItem): string | null =>
  item.bar?.count ?? (item.fill ? t('runs.pct', { pct: Math.floor(item.fill.pct) }) : null);

/** Who started the run, as the records say (an issue's attach line, the dev room's 실행 row, the spawner). */
export function starter(item: RunItem): string | null {
  const s = item.source;
  if (s.kind === 'subagent') return s.run.spawner ? t('runs.by.spawner', { name: s.run.spawner }) : null;
  if (s.kind === 'codex') return s.task.agent ? t('runs.by.worker', { name: s.task.agent }) : null;
  if (s.kind === 'execution') return s.by ? t('runs.by.name', { name: s.by }) : null;
  if (s.kind !== 'job') return null;
  const e = item.issue?.executions?.find((x) => x.id === item.key);
  const by = item.issue && e ? attachedBy(item.issue, e) : undefined;
  if (by) return t('runs.by.name', { name: by });
  return s.job.run ? t('runs.by.devroom') : null;
}

/** A row's second line without a tqdm bar: who started it and the issue's title, the Codex commits; else when it began. */
export function factLine(item: RunItem, clock: (ms: number) => string): string {
  const s = item.source;
  const facts = [
    starter(item),
    item.issue?.title,
    s.kind === 'codex' && s.task.progressTotal != null && t('runs.codexProgress', { done: s.task.progressDone ?? '—', total: s.task.progressTotal }),
    s.kind === 'codex' && s.task.commits ? t('panel.commits', { count: s.task.commits }) : null,
  ];
  if (facts.some(Boolean)) return join(facts);
  if (item.start !== null) return t('runs.startedAt', { time: clock(item.start) });
  return item.since !== null ? t('runs.askedAt', { time: clock(item.since) }) : '';
}

/** The big elapsed figure: its number and its unit ("12" "분째"). */
export function bigElapsed(ms: number, wholeMinutes = false): { n: string; unit: string } {
  const s = Math.floor(Math.max(0, ms) / 1000);
  if (s < 60 && !wholeMinutes) return { n: String(s), unit: t('runs.big.sec') };
  const m = Math.floor(s / 60);
  if (m < 60) return { n: m === 0 ? '<1' : String(m), unit: t('runs.big.min') }; // a whole-minute clock: never "0 min"
  return { n: String(Math.floor(m / 60)), unit: m % 60 ? t('runs.big.hourMin', { m: m % 60 }) : t('runs.big.hour') };
}

/** The result word of an ended run, in the words the app already uses there. */
export function resultWord(item: RunItem): string {
  const s = item.source;
  const exit = s.kind === 'job' ? s.job.exit : s.kind === 'codex' ? s.task.exit : s.kind === 'execution' ? s.execution.exit?.value : undefined;
  const st = item.state;
  const word = st === 'ended' || st === 'running' || st === 'wait' ? t('timeline.legend.done') : t(`jobs.outcome.${st}`);
  return isFailed(item) && typeof exit === 'number' ? t('runs.failedExit', { word, code: exit }) : word;
}

/** An ended row's "12분 · 19:58": how long it took (when both ends are known) and when it ended. */
export const tookText = (item: RunItem, clock: (ms: number) => string): string =>
  join([item.start !== null && item.end !== null && item.end > item.start && spanText(item.end - item.start), item.end !== null && clock(item.end)]);

// ── A row as it is drawn: the list re-renders only the rows whose drawing changed ──

export interface RowView {
  key: string;
  kind: RunKind;
  state: RunState;
  title: string;
  issue: string | null;
  project: string | null;
  /** The second line: a tqdm bar's own text, a failed run's stop line, or the stored facts. */
  line: string;
  lineKind: 'bar' | 'stop' | 'facts';
  model: string | null;
  /** The bar: a measured fill (0-100), else null (the stripe while it runs). */
  pct: number | null;
  measure: string | null;
  /** Live: the big elapsed figure (whole minutes); a wait: its word and how long. */
  big: { n: string; unit: string } | null;
  waitWord: string | null;
  /** Ended: the result word and "12분 · 19:58". */
  result: string | null;
  took: string | null;
}

/** What a row draws; equal views draw the same row (RunsPanel memoises rows on it). */
export function rowView(item: RunItem, now: number, clock: (ms: number) => string, model: string | null): RowView {
  const s = item.source;
  const live = isLive(item);
  const stop = isFailed(item) && s.kind === 'job' ? (s.job.stopLine ?? null) : null;
  return {
    key: item.key,
    kind: item.kind,
    state: item.state,
    title: item.label ?? t(`timeline.row.${item.kind}`),
    issue: item.issue?.id ?? null,
    project: item.project,
    line: item.bar ? barText(item.bar) : stop ? t('game.run.stopAt', { line: stop }) : factLine(item, clock),
    lineKind: item.bar ? 'bar' : stop ? 'stop' : 'facts',
    model,
    pct: item.fill ? item.fill.pct : null,
    measure: live ? barMeasure(item) : null,
    big: item.state === 'running' && item.start !== null ? bigElapsed(now - item.start, true) : null,
    waitWord: item.state === 'wait' ? waitWord(item, now) : null,
    result: live ? null : resultWord(item),
    took: live ? null : tookText(item, clock),
  };
}

/** A wait in words: "GPU 대기 · 3분째", "실행 대기 · 1분째", "한도 대기". */
function waitWord(item: RunItem, now: number): string {
  const s = item.source;
  const word = s.kind === 'job' ? t('jobs.gpuWait') : s.kind === 'codex' && s.task.state === 'limit' ? t('jobs.outcome.limit') : t('jobs.queued');
  const from = item.since ?? item.start;
  return from === null ? word : t('jobs.waitFor', { word, duration: spanText(Math.floor((now - from) / 60_000) * 60_000) });
}

export const viewKey = (v: RowView): string => JSON.stringify(v);

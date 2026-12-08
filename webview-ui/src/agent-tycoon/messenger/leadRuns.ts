/**
 * T-231: a Lead's sub-agent runs and Codex tasks as the messenger lists them under its row (맡긴 일). Read
 * through the 현황판's own model (timelineRuns), so the list never says another start, end or count than it does:
 * a start that was not seen and an end that was not seen are not drawn.
 */
import type { CodexTask, SubagentRun, TempEmployee, WorkRun } from '../../../../core/src/messages.js';
import { MESSENGER_RUNS_TODAY_MAX, MSG_RUN_ELAPSED_MIN_MS } from '../../constants.js';
import { t } from '../../i18n/index.js';
import { employeeName } from '../employees.js';
import { elapsedDuration } from '../kinds.js';
import { useAgtyStore } from '../officeStore.js';
import { codexKind, codexStatus } from '../panels/jobs.js';
import { type RunSource, timelineRuns } from '../panels/timeline.js';
import { clock } from './parts.js';

export interface LeadRun {
  execution: string;
  /** Its record as the page holds it: a sub-agent's run, or a Codex task. */
  run?: SubagentRun;
  task?: CodexTask;
  running: boolean;
  /** When it began, if the daemon saw that. */
  start: number | null;
  /** When it ended, if the daemon saw that. */
  end: number | null;
  /** How a Codex task ended, as its record says. */
  finished?: boolean;
  outcome?: 'failed' | 'stopped';
}

/** An execution that is a Codex task's. */
export const isCodexRun = (execution: string): boolean => execution.startsWith('codex:');

export interface LeadRuns {
  /** Longest running first. */
  running: LeadRun[];
  /** Ended today, newest first: all of them, and the few the fold shows. */
  today: LeadRun[];
  shownToday: LeadRun[];
}

/** The runs of the project `lead` leads, a Codex Worker's own left out (its conversation is the Worker's);
 *  `dayStart`: the host's midnight, as the 현황판 counts 오늘. */
export function leadRuns(runs: readonly SubagentRun[], lead: string, dayStart: number, codex: readonly CodexTask[] = []): LeadRuns {
  const mine = runs.filter((r) => r.project === lead);
  const tasks = codex.filter((x) => x.project === lead && !x.agent);
  const all = timelineRuns({ jobs: [], codex: tasks, subagents: mine, tasks: [], leads: new Set(), now: dayStart });
  const running: (LeadRun & { at: number })[] = [];
  const ended: (LeadRun & { at: number })[] = [];
  for (const r of all) {
    if (r.source.kind !== 'subagent' && r.source.kind !== 'codex') continue;
    const row = { execution: r.key, ...recordOf(r.source), running: r.end === null && !r.mark, start: r.startUnseen ? null : r.start, end: r.end };
    // Ordered (never drawn) by the recorded start, or, over, by the end or the start where the end is not known.
    if (row.running) running.push({ ...row, at: r.start });
    else if ((r.end ?? r.start) >= dayStart) ended.push({ ...row, at: r.end ?? r.start });
  }
  running.sort((a, b) => a.at - b.at);
  ended.sort((a, b) => b.at - a.at);
  return { running, today: ended, shownToday: ended.slice(0, MESSENGER_RUNS_TODAY_MAX) };
}

function recordOf(source: Extract<RunSource, { kind: 'subagent' | 'codex' }>): Pick<LeadRun, 'run' | 'task' | 'finished' | 'outcome'> {
  if (source.kind === 'subagent') return { run: source.run };
  const kind = codexKind(source.task);
  return { task: source.task, finished: kind === 'done', ...((kind === 'failed' || kind === 'stopped') && { outcome: kind }) };
}

/** The head button's words; null: nothing to show. T-248: a Lead with Workers and no run is just `맡긴 일`. */
export function foldHead({ running, today }: LeadRuns, workers = 0): string | null {
  if (running.length) return t('msgRun.foldRunning', { count: running.length });
  if (today.length) return t('msgRun.foldToday', { count: today.length });
  return workers > 0 ? t('msgRun.panelTitle') : null;
}

/** The list line's words: the head's, then the Workers apart (a working Worker is not a run). */
export function lineHead(runs: LeadRuns, workers: number): string | null {
  const head = foldHead(runs, workers);
  return head !== null && workers > 0 ? `${head} \u00b7 ${t('msgRun.workers', { count: workers })}` : head;
}

/** What it was asked to do, as the Lead described it; without that, what it is and when it began. */
export function runTitle(desc: string | undefined, start: number | null): string {
  if (desc) return desc;
  return [t('msgRun.who'), start !== null && t('runs.startedAt', { time: clock(start) })].filter(Boolean).join(' · ');
}

export type RunState = Pick<LeadRun, 'running' | 'start' | 'end' | 'task' | 'finished' | 'outcome'>;

/** How it stands, in words. `finished`: its own record says so, with no time the daemon saw. */
export function runStateText({ running, start, end, task, finished, outcome }: RunState, now: number): string {
  if (running) {
    if (task && codexKind(task) === 'limit') return codexStatus(task, now);
    const took = start === null ? 0 : now - start;
    return took >= MSG_RUN_ELAPSED_MIN_MS ? t('msgRun.runningFor', { time: elapsedDuration(took) }) : t('devroom.sub.running');
  }
  if (outcome) return [t(`msgRun.${outcome}`), end !== null && clock(end)].filter(Boolean).join(' ');
  if (end !== null) return t('msgRun.endedAt', { time: clock(end) });
  return finished ? t('devroom.sub.done') : t('msgRun.endUnknown');
}

const ms = (iso: string | undefined): number | null => (iso ? Date.parse(iso) || null : null);

/** The pane's state: the daemon's answer (`run`) once it came, over the list's row. The times the list drew stay. */
export function paneState(row: LeadRun | null, run: WorkRun | undefined): RunState {
  return {
    running: run ? run.state === 'running' : (row?.running ?? false),
    start: row?.start ?? ms(run?.started),
    end: row?.end ?? ms(run?.ended),
    task: row?.task,
    finished: run ? run.state === 'finished' : row?.finished,
    outcome: run ? (run.state === 'failed' || run.state === 'stopped' ? run.state : undefined) : row?.outcome,
  };
}

/** Which run an execution is, as the page's own list holds it (null: older than it keeps). */
export function useRunRow(execution: string): LeadRun | null {
  const { subagentRuns, codexTasks } = useAgtyStore();
  const codex = codexTasks?.tasks ?? [];
  const project = (subagentRuns.find((r) => r.execution === execution) ?? codex.find((x) => `codex:${x.id}` === execution))?.project;
  if (project === undefined) return null;
  const { running, today } = leadRuns(subagentRuns, project, 0, codex); // every ended one, not today's only
  return [...running, ...today].find((r) => r.execution === execution) ?? null;
}

/** The run's name in its row and its head. */
export const runName = (row: LeadRun | null, execution: string): string =>
  isCodexRun(execution) ? (row?.task?.title ?? row?.task?.spec ?? t('msgRun.codex')) : runTitle(row?.run?.desc, row?.start ?? null);

/** Who does it: Codex, the temporary employee the office gave the sub-agent, else what it is. */
export const runWho = (codex: boolean, employee?: Pick<TempEmployee, 'nameId'>): string =>
  codex ? t('msgRun.codex') : employee ? employeeName(employee) : t('msgRun.who');

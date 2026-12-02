/**
 * T-231: a Lead's sub-agent runs as the messenger lists them under its row (맡긴 일). Read through the
 * 현황판's own model (timelineRuns), so the list never says another start, end or count than it does:
 * a start that was not seen and an end that was not seen are not drawn.
 */
import type { SubagentRun, WorkRun } from '../../../../core/src/messages.js';
import { MESSENGER_RUNS_TODAY_MAX, MSG_RUN_ELAPSED_MIN_MS } from '../../constants.js';
import { t } from '../../i18n/index.js';
import { elapsedDuration } from '../kinds.js';
import { useAgtyStore } from '../officeStore.js';
import { timelineRuns } from '../panels/timeline.js';
import { clock } from './parts.js';

export interface LeadRun {
  execution: string;
  run: SubagentRun;
  running: boolean;
  /** When it began, if the daemon saw that. */
  start: number | null;
  /** When it ended, if the daemon saw that. */
  end: number | null;
}

export interface LeadRuns {
  /** Longest running first. */
  running: LeadRun[];
  /** Ended today, newest first: all of them, and the few the fold shows. */
  today: LeadRun[];
  shownToday: LeadRun[];
}

/** The runs of the project `lead` leads; `dayStart`: the host's midnight, as the 현황판 counts 오늘. */
export function leadRuns(runs: readonly SubagentRun[], lead: string, dayStart: number): LeadRuns {
  const mine = runs.filter((r) => r.project === lead);
  const all = timelineRuns({ jobs: [], codex: [], subagents: mine, tasks: [], leads: new Set(), now: dayStart });
  const running: (LeadRun & { at: number })[] = [];
  const ended: (LeadRun & { at: number })[] = [];
  for (const r of all) {
    if (r.source.kind !== 'subagent') continue;
    const row = { execution: r.key, run: r.source.run, running: r.end === null && !r.mark, start: r.startUnseen ? null : r.start, end: r.end };
    // Ordered (never drawn) by the recorded start, or, over, by the end or the start where the end is not known.
    if (row.running) running.push({ ...row, at: r.start });
    else if ((r.end ?? r.start) >= dayStart) ended.push({ ...row, at: r.end ?? r.start });
  }
  running.sort((a, b) => a.at - b.at);
  ended.sort((a, b) => b.at - a.at);
  return { running, today: ended, shownToday: ended.slice(0, MESSENGER_RUNS_TODAY_MAX) };
}

/** The closed fold's one line; null: no fold. */
export function foldHead({ running, today }: LeadRuns): string | null {
  if (running.length) return t('msgRun.foldRunning', { count: running.length });
  return today.length ? t('msgRun.foldToday', { count: today.length }) : null;
}

/** What it was asked to do, as the Lead described it; without that, what it is and when it began. */
export function runTitle(desc: string | undefined, start: number | null): string {
  if (desc) return desc;
  return [t('msgRun.who'), start !== null && t('runs.startedAt', { time: clock(start) })].filter(Boolean).join(' · ');
}

/** How it stands, in words. `finished`: its own record says so, with no time the daemon saw. */
export function runStateText(
  { running, start, end, finished }: Pick<LeadRun, 'running' | 'start' | 'end'> & { finished?: boolean },
  now: number,
): string {
  if (running) {
    const took = start === null ? 0 : now - start;
    return took >= MSG_RUN_ELAPSED_MIN_MS ? t('msgRun.runningFor', { time: elapsedDuration(took) }) : t('devroom.sub.running');
  }
  if (end !== null) return t('msgRun.endedAt', { time: clock(end) });
  return finished ? t('devroom.sub.done') : t('msgRun.endUnknown');
}

const ms = (iso: string | undefined): number | null => (iso ? Date.parse(iso) || null : null);

/** The pane's state: the daemon's answer (`run`) once it came, over the list's row. The times the list drew stay. */
export function paneState(row: LeadRun | null, run: WorkRun | undefined): Pick<LeadRun, 'running' | 'start' | 'end'> & { finished: boolean } {
  return {
    running: run ? run.state === 'running' : (row?.running ?? false),
    start: row?.start ?? ms(run?.started),
    end: row?.end ?? ms(run?.ended),
    finished: run?.state === 'finished',
  };
}

/** Which run an execution is, as the page's own list holds it (null: older than it keeps). */
export function useRunRow(execution: string): LeadRun | null {
  const { subagentRuns } = useAgtyStore();
  const project = subagentRuns.find((r) => r.execution === execution)?.project;
  if (project === undefined) return null;
  const { running, today } = leadRuns(subagentRuns, project, 0); // every ended one, not today's only
  return [...running, ...today].find((r) => r.execution === execution) ?? null;
}

/** The run's name in its tab and its head. */
export const runName = (row: LeadRun | null): string => runTitle(row?.run.desc, row?.start ?? null);

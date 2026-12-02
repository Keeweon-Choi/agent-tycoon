/**
 * T-228: the 타임라인's 7일 and 30일 ask for the runs of a range (`runHistory`), answered to the asking
 * socket only (`runHistoryResult`): the jobs and Codex tasks the daemon keeps on disk (30 days past their
 * end) and the roster's sub-agent runs. Read on demand, nothing kept: the pushed 24-hour lists stay as
 * they are. The input is checked here, where it arrives; a range it cannot read is refused with a code.
 */
import { refused } from '../../../../core/src/agent-tycoon/serverText.js';
import type { CodexTask, OfficeJob, RunHistoryResult, SubagentRun } from '../../../../core/src/messages.js';
import { RUN_HISTORY_ID_MAX, RUN_HISTORY_MAX_MS } from '../../constants.js';

export interface RunHistoryDeps {
  jobs(keep: Keep): OfficeJob[];
  codex(keep: Keep): Array<Omit<CodexTask, 'agentId'>>;
  subagents(from: number, to: number): { runs: SubagentRun[]; whole?: number };
}

/** A run's start (ms; NaN unreadable) and end (null: still running): whether it belongs. */
type Keep = (start: number, end: number | null) => boolean;

/** A run belongs to [from, to) when it overlaps it: started before `to`, and ended at or after `from` or still running. */
export const overlaps = (from: number, to: number): Keep => (start, end) => start < to && (end === null || end >= from);

/** The answer to a `runHistory` request; null when it names no request to answer (dropped). */
export function runHistoryReply(msg: Record<string, unknown>, deps: RunHistoryDeps): RunHistoryResult | null {
  const { requestId, from, to } = msg;
  if (typeof requestId !== 'string' || !requestId || requestId.length > RUN_HISTORY_ID_MAX) return null;
  const echo = {
    type: 'runHistoryResult' as const,
    requestId,
    from: typeof from === 'number' && Number.isFinite(from) ? from : 0,
    to: typeof to === 'number' && Number.isFinite(to) ? to : 0,
    jobs: [],
    codex: [],
    subagents: [],
  };
  if (
    typeof from !== 'number' ||
    typeof to !== 'number' ||
    !Number.isFinite(from) ||
    !Number.isFinite(to) ||
    from >= to ||
    to - from > RUN_HISTORY_MAX_MS
  )
    return { ...echo, ...refused('run_history_bad_range') };
  try {
    const keep = overlaps(from, to);
    const sub = deps.subagents(from, to);
    return {
      ...echo,
      jobs: deps.jobs(keep),
      codex: deps.codex(keep),
      subagents: sub.runs,
      ...(sub.whole !== undefined && { subagentsFrom: new Date(sub.whole).toISOString() }),
    };
  } catch (err) {
    console.warn(`[agty] run history: ${String(err)}`);
    return { ...echo, ...refused('run_history_failed') };
  }
}

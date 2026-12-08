/** T-231: under a Lead's row, one closed line for the sub-agents and Codex tasks it handed work to (맡긴 일); open, what runs
 *  now and the last few that ended today. A row opens the run's own screen. Nothing is read for the list. */
import { t } from '../../i18n/index.js';
import { openTimelineToday } from '../game/openJobs.js';
import { useAgtyStore } from '../officeStore.js';
import { hostMidnight } from '../panels/timeline.js';
import { foldHead, leadRuns, runName, runStateText } from './leadRuns.js';
import { showRun, useMessenger } from './messengerStore.js';

export function RunFold({ lead, now }: { lead: string; now: number }) {
  const { subagentRuns, codexTasks, hostInfo } = useAgtyStore();
  const { activeRun } = useMessenger();
  const runs = leadRuns(subagentRuns, lead, hostMidnight(now, hostInfo?.utcOffsetMin ?? -new Date().getTimezoneOffset()), codexTasks?.tasks);
  const head = foldHead(runs);
  if (head === null) return null;
  return (
    <li>
      <details data-testid={`runs-${lead}`}>
        <summary className="mx-8 pl-20 pr-8 py-4 text-xs text-text-muted cursor-pointer hover:text-text">{head}</summary>
        <ul>
          {[...runs.running, ...runs.shownToday].map((r) => {
            const title = runName(r, r.execution);
            const on = activeRun === r.execution;
            return (
              <li key={r.execution} className="msg-row flex items-stretch" data-on={on || undefined}>
                <button
                  type="button"
                  className="flex-1 min-w-0 flex flex-col justify-center pl-20 pr-8 py-4 text-left pointer-coarse:min-h-44"
                  aria-current={on || undefined}
                  title={title}
                  data-testid="run-row"
                  onClick={() => showRun(r.execution)}
                >
                  <span className="w-full text-sm truncate">{title}</span>
                  <span className="msg-row-sub w-full text-xs text-text-muted truncate">{[r.task && t('msgRun.codex'), runStateText(r, now)].filter(Boolean).join(' · ')}</span>
                </button>
              </li>
            );
          })}
          {runs.today.length > runs.shownToday.length && (
            <li>
              <button
                type="button"
                className="mx-8 pl-20 pr-8 py-4 text-xs text-text-muted hover:text-text pointer-coarse:min-h-44"
                data-testid="runs-more"
                onClick={() => openTimelineToday(lead)}
              >
                {t('msgRun.more')}
              </button>
            </li>
          )}
        </ul>
      </details>
    </li>
  );
}

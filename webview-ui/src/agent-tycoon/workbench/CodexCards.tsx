/**
 * UI-C1, T-207: what the 실행 tab's detail tells of a picked Codex run, the facts its card showed: the step
 * its CODEX_PROGRESS.md is on, project · model · 엔진, its progress and commits, its times, the limit it
 * waits on, and 자세히 (id, PID, exit code, spec, model).
 */
import type { CodexTask } from '../../../../core/src/messages.js';
import { t } from '../../i18n/index.js';
import { useAgtyStore } from '../officeStore.js';
import { codexStatus, codexWord, timesText } from '../panels/jobs.js';

const muted = 'text-text-muted';

export function CodexFacts({ task, now }: { task: CodexTask; now: number }) {
  // U-48: the step its CODEX_PROGRESS.md is on (only while the run works), so the card says what it is doing now.
  const { tracked } = useAgtyStore();
  const step = (task.project ? tracked[task.project]?.items : undefined)?.find(
    (i) => i.parentKey === `codex:${task.id}` && i.status === 'doing',
  );
  return (
    <div className="run-facts" data-testid="workbench-codex" data-codex-state={task.state}>
      <p data-testid="codex-state">{codexWord(task)}</p>
      {step && (
        <p className="break-words" data-testid="codex-step">
          {t('workbench.codexStep', { step: step.title })}
        </p>
      )}
      <p className={muted}>
        {[task.project, task.model, task.provider === 'engine' && t('status.engineBadge')].filter(Boolean).join(' · ')}
      </p>
      <p>
        {/* The engine counts commits only: it adds no progress file to the spec (ADR-0014). */}
        {task.progressTotal != null && t('panel.codexProgress', { done: task.progressDone ?? '—', total: task.progressTotal })}
        {t('panel.commits', { count: task.commits ?? 0 })}
      </p>
      <p className={muted} data-testid="codex-times">
        {timesText(task.created ?? task.started, task.started, now)}
      </p>
      {task.state === 'limit' && (
        <p className="text-yellow-300" data-testid="codex-status">
          {codexStatus(task, now)}
        </p>
      )}
      <details className={muted} data-testid="codex-details">
        <summary className="cursor-pointer">{t('panel.details')}</summary>
        <p>
          {t('panel.taskId')} {task.id}
        </p>
        <p>PID {task.pid ?? t('panel.none')}</p>
        <p>
          {t('panel.exitCode')} {task.exit ?? t('panel.none')}
        </p>
        <p>
          {t('panel.spec')} {task.spec ?? t('panel.none')}
        </p>
        <p>
          {t('panel.model')} {task.model ?? t('panel.noInfo')}
        </p>
      </details>
    </div>
  );
}

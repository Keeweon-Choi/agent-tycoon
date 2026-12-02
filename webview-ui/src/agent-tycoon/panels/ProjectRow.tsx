/**
 * T-212: one project in a row (the 요약's body; the 프로젝트 tab's list will reuse it): its Lead's face and
 * name, its state in the app's words (warm when the owner is the one waited for), its issue in progress,
 * and what runs for it now. The row opens the project; the issue chip that issue; the run chips the 실행 tab
 * on that project; 막힘 its blocked issues. Facts from summaryModel.ts `projectRows`; nothing written here.
 */
import './projectRow.css';

import { CharacterMugShot } from '../../components/CharacterMugShot.js';
import { BOARD_LOOK_FACE_PX } from '../../constants.js';
import { t, type TranslationKey } from '../../i18n/index.js';
import { lookByName } from '../characters/looks.js';
import { timeAgo } from '../format.js';
import { PixelIcon } from '../game/parts.js';
import { showOffice } from '../hud/hudStore.js';
import { useAgtyStore } from '../officeStore.js';
import { openIssue, openTab, openWorkbench } from '../workbench/workbenchStore.js';
import { setRunsProject } from './runsFilter.js';
import { KindIcon } from './RunsPanel.js';
import type { ProjectRow as Row, ProjectState } from './summaryModel.js';

/** The words the app already says for these states (the party's, the old board's pills, the process's). */
const STATE_WORD: Record<ProjectState, TranslationKey> = {
  permission: 'boardLook.pill.permission',
  question: 'boardLook.pill.question',
  working: 'game.party.state.work',
  idle: 'game.party.state.rest',
  off: 'format.state.off',
};

/** The Lead's mug shot (the look the office draws for that name), or its initial in the same tile. */
function LeadFace({ name, live, small }: { name: string; live: boolean; small: boolean }) {
  const look = lookByName(name, useAgtyStore().characterPresets);
  return (
    <span className="run-who pr-who" data-size={small ? 'end' : 'row'} aria-hidden="true">
      <span className="run-tile" data-face={look ? '' : undefined}>
        {look ? <CharacterMugShot palette={look.palette} hueShift={look.hueShift} size={BOARD_LOOK_FACE_PX + (small ? 8 : 16)} /> : [...name][0]}
      </span>
      {live && <i className="run-dot" />}
    </span>
  );
}

export function ProjectRow({ row, now }: { row: Row; now: number }) {
  const compact = row.state === 'idle' || row.state === 'off';
  const open = t('summary.row.open', { name: row.name });
  const issue = row.issue && (
    <span className="pr-issue-wrap">
      <button
        type="button"
        className="pr-issue"
        data-testid="summary-issue"
        data-task={row.issue.id}
        title={t('summary.row.issueOpen', { id: row.issue.id })}
        aria-label={t('summary.row.issueOpen', { id: row.issue.id })}
        onClick={() => openIssue(row.issue!.project, row.issue!.id)}
      >
        <span className="run-role pr-id">{row.issue.id}</span>
        <span className="pr-title">{row.issue.title}</span>
      </button>
      {row.more > 0 && <span className="pr-more">{t('summary.row.more', { count: row.more })}</span>}
    </span>
  );
  const runsLabel = t('summary.row.runsOpen', { name: row.name });
  const blockedLabel = t('summary.row.blockedOpen', { name: row.name });
  return (
    <li className="pr" data-testid="summary-row" data-project={row.name} data-state={row.state} data-compact={compact || undefined}>
      <button type="button" className="pr-open" data-testid="summary-row-open" title={open} aria-label={open} onClick={() => openWorkbench(row.name)} />
      <LeadFace name={row.name} live={row.state === 'working'} small={compact} />
      <span className="pr-main">
        <span className="pr-r1">
          <b className="pr-name">{row.name}</b>
          <span className="pr-state" data-state={row.state} data-testid="summary-row-state">
            <i className="pr-dot" />
            {t(STATE_WORD[row.state])}
          </span>
          {compact && issue}
          {compact && row.lastAt !== null && (
            <span className="pr-last" data-testid="summary-row-last">
              {t('summary.row.last', { ago: timeAgo(new Date(row.lastAt).toISOString(), now) })}
            </span>
          )}
        </span>
        {!compact && <span className="pr-r2">{issue || <span className="pr-none">{t('summary.row.noIssue')}</span>}</span>}
      </span>
      <span className="pr-side">
        {row.moving.length > 0 && (
          <button
            type="button"
            className="pr-moving"
            data-testid="summary-moving"
            title={runsLabel}
            aria-label={`${runsLabel}: ${row.moving.map((m) => `${t(`runs.chip.${m.kind}`)} ${m.count}`).join(', ')}`}
            onClick={() => {
              setRunsProject(row.name);
              showOffice('runs');
            }}
          >
            {row.moving.map((m) => (
              <span key={m.kind} className="pr-chip" data-kind={m.kind}>
                <KindIcon kind={m.kind} size={14} />
                {t(`runs.chip.${m.kind}`)}
                <b>{m.count}</b>
              </span>
            ))}
          </button>
        )}
        {row.blocked > 0 && (
          <button
            type="button"
            className="pr-chip pr-blocked"
            data-testid="summary-blocked"
            title={blockedLabel}
            aria-label={blockedLabel}
            onClick={() => {
              openWorkbench(row.name);
              openTab('tasks', 'status:blocked');
            }}
          >
            {t('summary.row.blocked', { count: row.blocked })}
          </button>
        )}
        <PixelIcon name="right" className="pr-go" />
      </span>
    </li>
  );
}

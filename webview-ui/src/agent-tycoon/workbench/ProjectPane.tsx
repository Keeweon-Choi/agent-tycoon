/**
 * T-213: the 프로젝트 tab's two frames around its sub-tabs. On the left (a wide window only) the projects as
 * the 요약 lists them (ProjectRow, `projectRows`' order), a row picks the project the tab shows; 프로젝트 없음
 * and + 프로젝트 추가 end the list. On top of the right the picked project's head: its Lead's face, name, state
 * word and what runs for it (the row's), the Lead's model and folder, the Lead's context gauge when a figure
 * is known, and while the owner is waited for the to-do card's rows (what is asked, who, since when, 답하기);
 * the sub-tabs close it. Facts only, nothing guessed.
 */
import './project.css';

import type { ReactNode } from 'react';

import { t } from '../../i18n/index.js';
import type { ToolActivity } from '../../office/types.js';
import { ProjectAdd } from '../EngineControls.js';
import { useEngineStore } from '../engineStore.js';
import { FatigueBar } from '../ez/Fatigue.js';
import { PixelIcon } from '../game/parts.js';
import { Icon } from '../icons/Icon.js';
import { useMessenger } from '../messenger/messengerStore.js';
import { modelBadge, modelName } from '../modelBadges.js';
import { fatigueFor, useAgtyStore } from '../officeStore.js';
import { approvals, questionAsks } from '../panels/dashboardModel.js';
import { WaitRow } from '../panels/OwnerToDo.js';
import { LeadFace, MovingChips, ProjectRow, StateWord } from '../panels/ProjectRow.js';
import type { ProjectRow as Row } from '../panels/summaryModel.js';
import { useWaitReasons } from '../waiting.js';
import { homeShort, type Member, NO_PROJECT } from './workbenchState.js';
import { setWorkbenchProject } from './workbenchStore.js';

export function ProjectList({ rows, project, unowned, now }: { rows: readonly Row[]; project: string | null; unowned: boolean; now: number }) {
  return (
    <section className="run-pane pj-list" aria-label={t('summary.projects')} data-testid="project-list">
      <h3 className="run-grp pj-grp">
        <Icon name="folder" size={17} pixel={<PixelIcon name="case" />} />
        {t('summary.projects')}
        <span className="run-cnt">{rows.length}</span>
      </h3>
      <div className="run-scroll">
        <ul className="run-rows">
          {rows.map((row) => (
            <ProjectRow key={row.name} row={row} now={now} picked={row.name === project} onPick={setWorkbenchProject} />
          ))}
        </ul>
        {unowned && (
          <button type="button" className="pj-unowned" data-testid="project-unowned" aria-pressed={project === NO_PROJECT} onClick={() => setWorkbenchProject(NO_PROJECT)}>
            {t('workbench.unowned')}
          </button>
        )}
        <ProjectAdd />
      </div>
    </section>
  );
}

export function ProjectHead({
  project,
  row,
  team,
  agentTools,
  now,
  children,
}: {
  project: string;
  row: Row | undefined;
  team: readonly Member[];
  agentTools: Readonly<Record<number, ToolActivity[]>>;
  now: number;
  /** The sub-tabs, at the head's foot. */
  children: ReactNode;
}) {
  const store = useAgtyStore();
  const reasons = useWaitReasons();
  const engine = useEngineStore().state?.projects;
  const { contacts } = useMessenger();
  const lead = store.officeSnapshot?.orchestrators.find((o) => o.name === project);
  const model = team[0]?.model;
  const folder = engine?.find((p) => p.name === project)?.folder ?? lead?.dir;
  const names = new Set(team.map((m) => m.name));
  // The to-do card's own rule and rows: permissions first, each answered in its conversation.
  const waits = approvals(reasons, store.officeSnapshot?.orchestrators ?? [], agentTools, (name) => names.has(name));
  const asks = questionAsks(waits, contacts);
  const fatigue = lead?.agentId != null ? fatigueFor(lead.agentId, store) : null;
  const home = store.hostInfo;
  return (
    <header className="run-pane pj-head" data-testid="project-head" data-project={project} data-state={row?.state}>
      <div className="pj-top">
        <LeadFace name={project} live={row?.state === 'working'} size="xl" />
        <div className="pj-who">
          <div className="pj-r1">
            <h2 className="pj-name" data-testid="project-name">
              {project}
            </h2>
            {fatigue && (
              <span className="pj-gauge">
                <FatigueBar look={fatigue} />
              </span>
            )}
          </div>
          <div className="pj-r2">
            {row && <StateWord state={row.state} />}
            {row && <MovingChips name={project} moving={row.moving} />}
            {model && (
              <span className="run-model" data-testid="project-model">
                {modelName(modelBadge(model), model) ?? model}
              </span>
            )}
            {folder && (
              <span className="pj-folder" title={folder} data-testid="project-folder">
                {homeShort(folder, home?.home, home?.sep ?? '/')}
              </span>
            )}
          </div>
          {waits.length > 0 && (
            <div className="pj-waits" data-testid="project-waits">
              {waits.map((w, i) => (
                <WaitRow key={w.agentId} wait={w} ask={asks.find((x) => x.agentId === w.agentId)} now={now} first={i === 0} />
              ))}
            </div>
          )}
        </div>
      </div>
      {children}
    </header>
  );
}

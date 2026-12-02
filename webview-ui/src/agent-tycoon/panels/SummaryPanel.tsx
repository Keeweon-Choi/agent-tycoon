/**
 * T-212: the 현황판's 요약 answers one question, "how is the office, and is there something for me to do?",
 * in three zones: on top one sentence (summaryModel.ts `headline`, a fixed template filled with counts) with
 * the office's counts and the usage left as quiet chips; on the left 사장님이 할 일 (OwnerToDo.tsx, the
 * 타임라인's same card); on the right one row per project (ProjectRow.tsx). The feed waits behind a closed
 * fold at the bottom (it holds what the 타임라인 does not draw: delegations, usage limits, restarts). While
 * 차례대로 확인하기 is open the whole tab is that flow.
 */
import './summary.css';

import { Fragment, useMemo, useState } from 'react';

import { BOARD_LOOK_BAD_FRAC, BOARD_LOOK_WARN_FRAC } from '../../constants.js';
import { t } from '../../i18n/index.js';
import type { ToolActivity } from '../../office/types.js';
import { openBoard } from '../board/boardOpen.js';
import { ProjectAdd } from '../EngineControls.js';
import { useEngineStore } from '../engineStore.js';
import { gaugeWindows, windowLeft } from '../game/gameState.js';
import { PixelIcon, type SegTone } from '../game/parts.js';
import { Icon } from '../icons/Icon.js';
import { useMessenger } from '../messenger/messengerStore.js';
import { ezContext, useAgtyStore } from '../officeStore.js';
import { serverLine } from '../serverText.js';
import { useWaitReasons } from '../waiting.js';
import { projectOfAgent, workbenchProjects } from '../workbench/workbenchState.js';
import { openTab, openWorkbench, setWorkbenchTab } from '../workbench/workbenchStore.js';
import { ConfirmFlow } from './ConfirmFlow.js';
import { closeConfirm, useConfirmOpen } from './confirmStore.js';
import { ActivityFold } from './Dashboard.js';
import { approvals, blockedCount, type Kpi, type KpiId, kpiProject, kpis, questionAsks } from './dashboardModel.js';
import { workCounts } from './jobs.js';
import { OwnerToDo } from './OwnerToDo.js';
import { ProjectRow } from './ProjectRow.js';
import { useNarrow } from './runsFilter.js';
import { runItems, runningCount } from './runsModel.js';
import { groupRooms, rowLook, rowState } from './statusTree.js';
import { agentsAtWork, headline, projectRows, type SayLine } from './summaryModel.js';
import { clockText, inWindow, timelineRuns, timeWindow } from './timeline.js';

/** The counts shown as chips: the sentence already says who works and what runs, and 나를 기다림 is the
 *  to-do card's own number. */
const CHIPS = ['blocked', 'doneToday'] as const;
type ChipId = (typeof CHIPS)[number];

/** Where a template's count goes, so the number can be drawn on its own. */
const MARK = '\u0001';

/** One template of the sentence, its count drawn apart. */
function Say({ line }: { line: SayLine }) {
  const [before, after] = t(line.key, { count: MARK }).split(MARK);
  return (
    <span className="sm-line">
      {before}
      {after !== undefined && (
        <>
          <b className="sm-n">{line.count}</b>
          {after}
        </>
      )}
    </span>
  );
}

/** What is left of a window: plenty reads quiet, then warn, then bad as it runs out. */
const leftTone = (left: number | null): SegTone | undefined =>
  left === null ? undefined : 1 - left / 100 >= BOARD_LOOK_BAD_FRAC ? 'bad' : 1 - left / 100 >= BOARD_LOOK_WARN_FRAC ? 'warn' : undefined;

export function SummaryPanel({ agentTools, now }: { agentTools: Record<number, ToolActivity[]>; now: number }) {
  const store = useAgtyStore();
  const { officeSnapshot: office, taskBoard, officeJobs, codexTasks, subagentRuns, usageState, hostInfo } = store;
  const confirm = useConfirmOpen();
  const reasons = useWaitReasons();
  const engineState = useEngineStore().state;
  const engine = engineState?.projects;
  const { contacts } = useMessenger();
  const [told, setTold] = useState<ChipId | null>(null);
  // A phone has its own usage bar right under the board: the chips would say it twice.
  const narrow = useNarrow();
  const runs = useMemo(
    () =>
      timelineRuns({
        jobs: officeJobs?.jobs ?? [],
        codex: codexTasks?.tasks ?? [],
        subagents: subagentRuns,
        tasks: taskBoard?.tasks ?? [],
        leads: new Set(workbenchProjects(office, engine)),
        now,
      }),
    [officeJobs, codexTasks, subagentRuns, taskBoard, office, engine, now],
  );
  // Opened from the to-do card it covers every project; from an issue board, that project's.
  if (confirm.open) return <ConfirmFlow shown={(x) => confirm.project === null || x.project === confirm.project} onBack={closeConfirm} now={now} />;
  if (!office) return <p className="text-text-muted text-sm py-20 text-center">{t('panel.empty')}</p>;

  const tasks = taskBoard?.tasks ?? [];
  const jobs = officeJobs?.jobs ?? [];
  const codex = codexTasks?.tasks ?? [];
  const offset = hostInfo?.utcOffsetMin ?? -new Date().getTimezoneOffset();
  const workers = new Set((engine ?? []).filter((p) => p.role).map((p) => p.name));
  // Every agent as its office character reads (statusTree rowLook), with what it waits on the owner for.
  const ctx = ezContext(store);
  const members = office.orchestrators.map((o) => {
    const wait = (o.agentId != null && reasons[o.agentId]) || null;
    const ring = rowLook(o, o.agentId != null ? agentTools[o.agentId] : undefined, ctx, wait === 'question').ring;
    return { name: o.name, state: rowState(ring), wait };
  });
  const waits = approvals(reasons, office.orchestrators, agentTools, () => true);
  // 실행 중 is the 실행 tab's count: jobs, Codex tasks and sub-agents running; the waits are the jobs' and Codex's.
  const work = { ...workCounts(jobs, codex), running: runningCount({ jobs, codex, subagents: subagentRuns }) };
  const working = agentsAtWork(members);
  const hour = timeWindow('hour', now, offset);
  const failed = runs.filter((r) => r.failed && !r.mark && !r.dashed && inWindow(r, hour)).length;
  const say = headline({ waiting: waits.length, blocked: blockedCount(tasks), failed, working, running: work.running });
  const cards = kpis({ working, waiting: waits.length, tasks, work, now }).filter((k): k is Kpi & { id: ChipId } => (CHIPS as readonly KpiId[]).includes(k.id));
  const rows = projectRows({
    projects: groupRooms(office, workers).flatMap((room) => room.rows.map((o) => o.name)),
    members,
    projectOf: (name) => projectOfAgent(name, engine),
    tasks,
    live: runItems(runs, { jobs, codex }, now)
      .filter((i) => i.state === 'running')
      .map((i) => ({ project: i.project, kind: i.kind })),
    lastAt: new Map(contacts.flatMap((c) => (c.lastAt !== undefined ? [[c.name, c.lastAt] as const] : []))),
  });

  // 막힌 이슈 and 오늘 끝난 이슈 open the issue board on that status's column (T-208).
  const status = (id: 'blocked' | 'doneToday', column: string) => () => {
    const project = kpiProject(id, tasks, now);
    if (!project) return;
    openWorkbench(project);
    openTab('tasks', `status:${column}`);
  };
  const press: Record<ChipId, () => void> = { blocked: status('blocked', 'blocked'), doneToday: status('doneToday', 'done') };
  const warnings = engineState?.warnings ?? [];

  return (
    <div className="sb sm-root" data-testid="summary">
      <header className="sm-head">
        <p className="sm-kicker">
          <i className="sm-kick-dot" data-rank={say.rank} />
          {t('summary.kicker', { time: clockText(now, offset) })}
        </p>
        <h2 className="sm-say" data-testid="summary-say" data-rank={say.rank}>
          <Say line={say.top} />
        </h2>
        {say.rest.length > 0 && (
          <p className="sm-say2" data-testid="summary-say-now">
            {say.rest.map((line, i) => (
              <Fragment key={line.key}>
                {i > 0 && ' '}
                <Say line={line} />
              </Fragment>
            ))}
          </p>
        )}
        <div className="sm-chips">
          {cards.map((k) => {
            const go = k.value > 0 ? press[k.id] : undefined;
            const label = t(`boardLook.kpi.${k.id}`);
            return (
              <button
                key={k.id}
                type="button"
                className="sm-chip"
                data-testid="board-kpi"
                data-kpi={k.id}
                data-count={k.value}
                data-tone={k.tone}
                data-on={k.value > 0 || undefined}
                title={t(`boardLook.hint.${k.id}`)}
                aria-label={`${label} ${k.value}`}
                {...(!go && { 'aria-expanded': told === k.id })}
                onClick={go ?? (() => setTold(told === k.id ? null : k.id))}
              >
                <PixelIcon name={k.icon} />
                {label}
                <b>{k.value}</b>
              </button>
            );
          })}
          {!narrow && !!usageState?.providers.length && <i className="sm-sep" aria-hidden="true" />}
          {!narrow && usageState?.providers.map((p) => {
            const left = windowLeft(gaugeWindows(p.windows, true).main);
            return (
              <span
                key={p.id}
                className="sm-chip sm-usage"
                data-testid="summary-usage"
                data-tone={leftTone(left)}
                title={left === null ? t('boardLook.hint.usageUnknown', { name: p.name }) : t('boardLook.hint.usage', { name: p.name })}
              >
                {t('boardLook.sys.left', { name: p.name })}
                <b>{left === null ? t('usage.unknownShort') : `${left}%`}</b>
              </span>
            );
          })}
          <button type="button" className="sm-link" onClick={() => openBoard('hw')}>
            {t('boardLook.hwMore')} <PixelIcon name="right" />
          </button>
        </div>
        {told && <p className="sm-told">{t(`boardLook.hint.${told}`)}</p>}
        {warnings.map((w) => (
          <p key={w} className="sm-warn" data-testid="summary-warning">
            ⚠ {serverLine(w)}
          </p>
        ))}
      </header>
      <div className="sm-cols">
        <OwnerToDo className="sm-todo" waits={waits} asks={questionAsks(waits, contacts)} project={null} now={now} />
        <section className="run-pane sm-projects" aria-label={t('summary.projects')} data-testid="summary-projects">
          <h3 className="run-grp sm-grp">
            <Icon name="folder" size={17} pixel={<PixelIcon name="case" />} />
            {t('summary.projects')}
            <span className="run-cnt">{rows.length}</span>
            <span className="run-sp" />
            <button
              type="button"
              className="sm-link"
              data-testid="board-issues-open"
              onClick={() => {
                setWorkbenchTab('tasks');
                openWorkbench();
              }}
            >
              {t('boardLook.issuesOpen')} <PixelIcon name="right" />
            </button>
          </h3>
          <div className="run-scroll">
            <ul className="run-rows sm-rows">
              {rows.map((row) => (
                <ProjectRow key={row.name} row={row} now={now} />
              ))}
            </ul>
            <ProjectAdd />
          </div>
        </section>
      </div>
      <ActivityFold now={now} />
    </div>
  );
}

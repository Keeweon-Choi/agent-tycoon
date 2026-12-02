/**
 * T-213: one row per project (summaryModel.ts `projectRows`), built one way for the 요약 and the 프로젝트
 * tab: every agent as its office character reads (statusTree `rowLook`, with its live tools) and what it
 * waits on the owner for, the issues, the runs going now (the 실행 tab's items) and each Lead's last
 * message. `officeRows` is the pure part; `useProjectRows` reads the stores into it.
 */
import { useMemo } from 'react';

import type { BoardTask, CodexTask, EngineProject, OfficeJob, OfficeSnapshot } from '../../../../core/src/messages.js';
import type { ToolActivity } from '../../office/types.js';
import { useEngineStore } from '../engineStore.js';
import type { EzContext } from '../ez/activity.js';
import { useMessenger } from '../messenger/messengerStore.js';
import { ezContext, useAgtyStore } from '../officeStore.js';
import { useWaitReasons, type WaitReason } from '../waiting.js';
import { projectOfAgent, workbenchProjects } from '../workbench/workbenchState.js';
import { type RunItem, runItems } from './runsModel.js';
import { groupRooms, rowLook, rowState } from './statusTree.js';
import { type ProjectRow, projectRows, type RowsInput } from './summaryModel.js';
import { type TimelineRun, timelineRuns } from './timeline.js';

export interface OfficeRowsSource {
  office: OfficeSnapshot;
  engine: readonly EngineProject[] | undefined;
  agentTools: Readonly<Record<number, ToolActivity[]>>;
  reasons: Readonly<Record<number, WaitReason>>;
  ctx: EzContext;
  runs: readonly TimelineRun[];
  jobs: readonly OfficeJob[];
  codex: readonly CodexTask[];
  tasks: readonly BoardTask[];
  contacts: readonly { name: string; lastAt?: number }[];
  now: number;
}

export interface OfficeRows {
  /** Every agent of the office, Leads and Workers. */
  members: RowsInput['members'];
  /** The runs going now, as the 실행 tab draws them. */
  live: RunItem[];
  rows: ProjectRow[];
}

export function officeRows(s: OfficeRowsSource): OfficeRows {
  const workers = new Set((s.engine ?? []).filter((p) => p.role).map((p) => p.name));
  const members = s.office.orchestrators.map((o) => {
    const wait = (o.agentId != null && s.reasons[o.agentId]) || null;
    const ring = rowLook(o, o.agentId != null ? s.agentTools[o.agentId] : undefined, s.ctx, wait === 'question').ring;
    return { name: o.name, state: rowState(ring), wait };
  });
  const live = runItems(s.runs, { jobs: s.jobs, codex: s.codex }, s.now).filter((i) => i.state === 'running');
  const rows = projectRows({
    projects: groupRooms(s.office, workers).flatMap((room) => room.rows.map((o) => o.name)),
    members,
    projectOf: (name) => projectOfAgent(name, s.engine),
    tasks: s.tasks,
    live: live.map((i) => ({ project: i.project, kind: i.kind })),
    lastAt: new Map(s.contacts.flatMap((c) => (c.lastAt !== undefined ? [[c.name, c.lastAt] as const] : []))),
  });
  return { members, live, rows };
}

/** The rows and the 타임라인's runs they were read from; null until the office is known. */
export function useProjectRows(agentTools: Readonly<Record<number, ToolActivity[]>>, now: number): (OfficeRows & { runs: TimelineRun[] }) | null {
  const store = useAgtyStore();
  const { officeSnapshot: office, taskBoard, officeJobs, codexTasks, subagentRuns } = store;
  const reasons = useWaitReasons();
  const engine = useEngineStore().state?.projects;
  const { contacts } = useMessenger();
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
  if (!office) return null;
  const rows = officeRows({
    office,
    engine,
    agentTools,
    reasons,
    ctx: ezContext(store),
    runs,
    jobs: officeJobs?.jobs ?? [],
    codex: codexTasks?.tasks ?? [],
    tasks: taskBoard?.tasks ?? [],
    contacts,
    now,
  });
  return { ...rows, runs };
}

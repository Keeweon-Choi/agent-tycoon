/**
 * The 실행 tab's project filter (RunsPanel.tsx), kept while the window is open and reset by whoever
 * opens the tab on one run (game/openJobs.ts). Apart from the panel so a notice can set it without
 * loading the job cards. T-207: also the picked run and the kind chip, so a notice can pick its run
 * (notify/openTarget.ts `reveal`) before the tab is drawn.
 */
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';

import { useEngineStore } from '../engineStore.js';
import { useAgtyStore } from '../officeStore.js';
import { scopeToProject, teamOf, workbenchProjects } from '../workbench/workbenchState.js';
import type { RunChip } from './runsModel.js';
import { TIMELINE_SPANS, type TimelineSpan } from './timeline.js';

let picked: string | null = null;
const listeners = new Set<() => void>();
export function setRunsProject(project: string | null): void {
  picked = project;
  listeners.forEach((l) => l());
}
export const runsProject = () => picked;

/** The picked run (its 타임라인 key) and whether the phone shows its page; the kind chip. */
export interface RunsPick {
  key: string | null;
  open: boolean;
  chip: RunChip;
}
let pick: RunsPick = { key: null, open: false, chip: 'all' };
/** Pick a run (and, on the phone, open its page). A notice's pick shows every kind, so the run is in the list. */
export function setRunsPick(key: string | null, open = key !== null, chip?: RunChip): void {
  pick = { key, open, chip: chip ?? (key === null ? pick.chip : 'all') };
  listeners.forEach((l) => l());
}
/** A row's click (on a phone it opens the run's page): the kind chip stays as it is. */
export const pickRun = (key: string, open: boolean): void => setRunsPick(key, open, pick.chip);
export const setRunsChip = (chip: RunChip): void => setRunsPick(pick.key, false, chip);
export const closeRun = (): void => setRunsPick(pick.key, false, pick.chip);
export const useRunsPick = () => useSyncExternalStore(subscribe, () => pick);
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};
export const useRunsProject = () => useSyncExternalStore(subscribe, runsProject);

/** The 실행 tab's project pick and the snapshot narrowed to it; the 타임라인 follows the same pick (T-185). */
export function useRunsScope() {
  const { officeSnapshot } = useAgtyStore();
  const engine = useEngineStore().state?.projects;
  const project = useRunsProject();
  const projects = useMemo(() => workbenchProjects(officeSnapshot, engine), [officeSnapshot, engine]);
  const shown = project !== null && projects.includes(project) ? project : null;
  const names = shown ? teamOf(shown, officeSnapshot, engine).map((m) => m.name).join('\n') : '';
  const list = useMemo(() => (shown ? names.split('\n') : null), [shown, names]);
  const scope = useMemo(() => (list ? scopeToProject(list) : null), [list]);
  return { projects, shown, names: list, scope };
}

/** T-228: the 타임라인's picked period, kept in this browser like the screen style (junk or a blocked store:
 *  1시간). Here so a door to it can pick the period (game/openJobs.ts `openTimelineToday`). */
const TIMELINE_SPAN_KEY = 'agty.timeline-span';
let span: TimelineSpan | null = null;
function savedSpan(): TimelineSpan {
  try {
    const raw = localStorage.getItem(TIMELINE_SPAN_KEY);
    return TIMELINE_SPANS.find((s) => s === raw) ?? 'hour';
  } catch {
    return 'hour';
  }
}
const timelineSpan = (): TimelineSpan => (span ??= savedSpan());
export const useTimelineSpan = () => useSyncExternalStore(subscribe, timelineSpan);
export function setTimelineSpan(next: TimelineSpan): void {
  span = next;
  try {
    localStorage.setItem(TIMELINE_SPAN_KEY, next);
  } catch {
    // A blocked store: the pick lasts while the page is open.
  }
  listeners.forEach((l) => l());
}

const NARROW = '(max-width: 640px)';
/** A phone-wide screen: the row heads cover the chart's left, so labels may run to its right edge. */
export function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(() => typeof window !== 'undefined' && window.matchMedia?.(NARROW).matches === true);
  useEffect(() => {
    const m = window.matchMedia?.(NARROW);
    if (!m) return;
    const on = () => setNarrow(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return narrow;
}

/**
 * T-264: the state behind the 이슈 tab's picker (GroupPicker.tsx): the releases asked for `project` when
 * the tab opens and when one of its issues changes status (answered once, nothing polls), the way chosen
 * on this device (버전 | 주, only with a release that holds an issue), the groups and the picked one. `ready` is false while the
 * answer is on its way (at most ISSUE_GROUPS_WAIT_MS): the board waits, so nothing jumps when it comes.
 */
import { useEffect, useMemo, useState } from 'react';

import { ISSUE_GROUPS_WAIT_MS } from '../../constants.js';
import { transport } from '../../transport/index.js';
import { defaultGroup, type GroupWay, type IssueGroup, offersVersions, type ReleaseFacts, versionGroups, weekGroups } from './issueGroups.js';
import { type BoardItem, releasesAsk, useReleaseAnswer } from './taskBoardState.js';

const WAY_KEY = 'agty.issue-groups.way';

function savedWay(): GroupWay | null {
  try {
    const v = localStorage.getItem(WAY_KEY);
    return v === 'version' || v === 'week' ? v : null;
  } catch {
    return null;
  }
}

function saveWay(way: GroupWay): void {
  try {
    localStorage.setItem(WAY_KEY, way);
  } catch {
    // A locked-down browser keeps this visit's choice only.
  }
}

export interface IssueGroupsView {
  ready: boolean;
  way: GroupWay;
  /** The project has releases: 버전 | 주 is offered. */
  switchable: boolean;
  groups: IssueGroup[];
  picked: IssueGroup;
  choose: (way: GroupWay) => void;
  pick: (key: string) => void;
}

/** `items` are the project's; `focus` a notice's ask for one issue's card (its group is picked). */
export function useIssueGroups(
  items: readonly BoardItem[],
  project: string | null,
  now: number,
  focus: { id: string; ask: object } | null,
): IssueGroupsView {
  const statuses = items.flatMap((i) => (i.task ? [`${i.task.id}=${i.task.status}`] : [])).join('\n');
  useEffect(() => {
    if (project) transport.send(releasesAsk(project));
  }, [project, statuses]);
  const answer = useReleaseAnswer(project);
  const [late, setLate] = useState<string | null>(null);
  useEffect(() => {
    if (!project || answer) return;
    const timer = window.setTimeout(() => setLate(project), ISSUE_GROUPS_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [project, answer]);
  const ready = !project || !!answer || late === project;
  const facts = useMemo<ReleaseFacts | null>(() => {
    if (!answer?.ok || !answer.releases?.length) return null;
    const f = { releases: answer.releases, shipped: answer.shipped ?? {}, pending: answer.pending ?? [] };
    return offersVersions(items, f) ? f : null;
  }, [answer, items]);
  const [chosen, setChosen] = useState(savedWay);
  const way: GroupWay = facts ? (chosen ?? 'version') : 'week';
  const groups = useMemo(() => (facts && way === 'version' ? versionGroups(items, facts) : weekGroups(items, now)), [items, facts, way, now]);
  const [picks, setPicks] = useState<{ key: string | null; want: string | null; seen: object | null }>({ key: null, want: null, seen: null });
  // A notice asked for one issue's card (T-73): its group, until a row is pressed.
  if (focus && focus.ask !== picks.seen) setPicks({ key: null, want: focus.id, seen: focus.ask });
  const { key, want } = picks;
  const picked =
    groups.find((g) => g.key === key) ??
    (want !== null ? groups.find((g) => g.keys.has(want)) : undefined) ??
    groups.find((g) => g.key === defaultGroup(way))!;
  return {
    ready,
    way,
    switchable: !!facts,
    groups,
    picked,
    choose: (next) => {
      setChosen(next);
      saveWay(next);
      setPicks((p) => ({ ...p, key: null, want: null }));
    },
    pick: (k) => setPicks((p) => ({ ...p, key: k, want: null })),
  };
}

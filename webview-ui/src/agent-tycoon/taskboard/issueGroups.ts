/**
 * T-264, pure: the 이슈 tab's groups, by version or by calendar week (the owner's pick from the T-262
 * mockups). Nobody writes anything on an issue: its moment comes from its own history, the versions from
 * the project's version tags (the daemon's `taskReleasesResult`).
 *
 * - The moment of an issue: its last move to 검토, else its first move to 끝남, else `updatedAt`.
 * - Week: 할 일 and 제안 are the 백로그, 하는 중 and 막힘 this week, 검토 and 끝남 the Monday-to-Sunday
 *   week of their moment (the viewer's time zone).
 * - Version: 할 일 and 제안 are the 백로그, 하는 중 and 막힘 the 다음 버전; 검토 and 끝남 the release the
 *   daemon saw their branch in (`shipped`), else 다음 버전 when it saw the branch outside every release
 *   (`pending`), else the first release made at or after their moment (an estimate), else 다음 버전.
 */
import type { BoardTaskStatus } from '../../../../core/src/messages.js';
import { ISSUE_GROUPS_RECENT } from '../../constants.js';
import type { BoardItem } from './taskBoardState.js';

export type GroupWay = 'version' | 'week';

export interface Release {
  version: string;
  /** When the tag was made (ISO). */
  at: string;
}

/** The daemon's answer, as the picker uses it. */
export interface ReleaseFacts {
  releases: readonly Release[];
  /** Task id → the version its branch was seen in. */
  shipped: Readonly<Record<string, string>>;
  /** Task ids whose branch no release contains yet. */
  pending: readonly string[];
}

export interface IssueGroup {
  /** `next`, `backlog`, `older`, `v:<version>`, `w0` (this week), `w1`, `w2`. */
  key: string;
  kind: 'next' | 'release' | 'week' | 'older' | 'backlog';
  /** The board items' keys. */
  keys: Set<string>;
  /** A release row: its version and time. */
  release?: Release;
  /** A week row: its Monday (local midnight, ms) and how many weeks ago (0: this week). */
  week?: { start: number; ago: number };
  /** The older row: how many releases or weeks hold issues in it, and the newest of them. */
  older?: { count: number; newest: Release | number };
}

type Item = Pick<BoardItem, 'key' | 'status' | 'task' | 'updatedAt'>;

const STATUS_MOVE = /(?:^|, )status \S+ → ([a-z]+)/;
export const DAY_MS = 86_400_000;

/** When an issue reached where it is: the last move to review, else the first move to done, else its last change. */
export function issueMoment(item: Pick<Item, 'task' | 'updatedAt'>): number {
  let review: string | undefined;
  let done: string | undefined;
  for (const h of item.task?.history ?? []) {
    const to = STATUS_MOVE.exec(h.change)?.[1];
    if (to === 'review') review = h.at;
    else if (to === 'done') done ??= h.at;
  }
  return Date.parse(review ?? done ?? item.updatedAt ?? '') || 0;
}

const backlog = (s: BoardTaskStatus) => s === 'todo' || s === 'proposed';
const moving = (s: BoardTaskStatus) => s === 'doing' || s === 'blocked';

/** The Monday 00:00 (local time) of the week `ms` falls in. */
export function weekStart(ms: number): number {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7)).getTime();
}

/** The Sunday (local midnight) that ends the week starting at `monday`. */
export const weekEnd = (monday: number): number => {
  const d = new Date(monday);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 6).getTime();
};

/** Whole weeks between two Mondays (a daylight-saving change makes a week an hour off). */
const weeksBetween = (later: number, earlier: number) => Math.round((later - earlier) / (7 * DAY_MS));

const put = (map: Map<string, Set<string>>, k: string, key: string) => {
  const s = map.get(k) ?? new Set<string>();
  s.add(key);
  map.set(k, s);
};

/** The week view: 이번 주 (always), 지난주 and the week before when they hold issues, one row for every older week, 백로그. */
export function weekGroups(items: readonly Item[], now: number): IssueGroup[] {
  const thisWeek = weekStart(now);
  const byWeek = new Map<string, Set<string>>();
  const back = new Set<string>();
  for (const i of items) {
    if (backlog(i.status)) back.add(i.key);
    // A moment ahead of this PC's clock is this week.
    else put(byWeek, String(moving(i.status) ? thisWeek : Math.min(weekStart(issueMoment(i)), thisWeek)), i.key);
  }
  const groups: IssueGroup[] = [];
  const older = new Set<string>();
  let olderWeeks = 0;
  let newestOlder = 0;
  for (const [k, keys] of [...byWeek].sort(([a], [b]) => Number(b) - Number(a))) {
    const start = Number(k);
    const ago = weeksBetween(thisWeek, start);
    if (ago < ISSUE_GROUPS_RECENT) groups.push({ key: `w${ago}`, kind: 'week', keys, week: { start, ago } });
    else {
      keys.forEach((x) => older.add(x));
      olderWeeks++;
      newestOlder = Math.max(newestOlder, start);
    }
  }
  if (!groups.some((g) => g.key === 'w0')) groups.unshift({ key: 'w0', kind: 'week', keys: new Set(), week: { start: thisWeek, ago: 0 } });
  if (older.size) groups.push({ key: 'older', kind: 'older', keys: older, older: { count: olderWeeks, newest: newestOlder } });
  if (back.size) groups.push({ key: 'backlog', kind: 'backlog', keys: back });
  return groups;
}

/** The release an issue belongs to (its version), or null for 다음 버전. `releases` oldest first. */
function versionOf(i: Item, releases: readonly Release[], facts: ReleaseFacts, known: ReadonlySet<string>, pending: ReadonlySet<string>): string | null {
  const id = i.task?.id;
  const seen = id ? facts.shipped[id] : undefined;
  if (seen && known.has(seen)) return seen;
  if (id && pending.has(id)) return null;
  const m = issueMoment(i);
  // No usable time (a tracked line that never changed): 다음 버전, not the oldest release.
  return m ? (releases.find((r) => Date.parse(r.at) >= m)?.version ?? null) : null;
}

/** The version view: 다음 버전 (always), the three newest releases holding issues (a release without one is
 *  neither a row nor counted in the older row), one row for the older ones, 백로그. */
export function versionGroups(items: readonly Item[], facts: ReleaseFacts): IssueGroup[] {
  const releases = [...facts.releases].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const known = new Set(releases.map((r) => r.version));
  const pending = new Set(facts.pending);
  const next = new Set<string>();
  const back = new Set<string>();
  const byVersion = new Map<string, Set<string>>();
  for (const i of items) {
    if (backlog(i.status)) back.add(i.key);
    else if (moving(i.status)) next.add(i.key);
    else {
      const v = versionOf(i, releases, facts, known, pending);
      if (v) put(byVersion, v, i.key);
      else next.add(i.key);
    }
  }
  const holding = releases.filter((r) => byVersion.has(r.version)).reverse();
  const groups: IssueGroup[] = [{ key: 'next', kind: 'next', keys: next }];
  for (const r of holding.slice(0, ISSUE_GROUPS_RECENT))
    groups.push({ key: `v:${r.version}`, kind: 'release', keys: byVersion.get(r.version)!, release: r });
  const rest = holding.slice(ISSUE_GROUPS_RECENT);
  if (rest.length)
    groups.push({
      key: 'older',
      kind: 'older',
      keys: new Set(rest.flatMap((r) => [...byVersion.get(r.version)!])),
      older: { count: rest.length, newest: rest[0] },
    });
  if (back.size) groups.push({ key: 'backlog', kind: 'backlog', keys: back });
  return groups;
}

/** The version view is offered only when some issue shipped (observed or estimated) in a release: a project whose
 *  tags hold none of its issues reads as a repository without tags (weeks only). */
export const offersVersions = (items: readonly Item[], facts: ReleaseFacts): boolean =>
  versionGroups(items, facts).some((g) => g.kind === 'release' || g.kind === 'older');

export interface GroupCounts {
  review: number;
  blocked: number;
  doing: number;
  done: number;
  backlog: number;
  total: number;
}

/** What a row says: how many of its issues wait for the owner, are stuck, move, are done. */
export function groupCounts(items: readonly Item[], g: IssueGroup): GroupCounts {
  const c: GroupCounts = { review: 0, blocked: 0, doing: 0, done: 0, backlog: 0, total: 0 };
  for (const i of items) {
    if (!g.keys.has(i.key)) continue;
    c.total++;
    if (i.status === 'review' || i.status === 'blocked' || i.status === 'doing' || i.status === 'done') c[i.status]++;
    else c.backlog++;
  }
  return c;
}

/** The row to show at first: 다음 버전 / 이번 주. */
export const defaultGroup = (way: GroupWay): string => (way === 'version' ? 'next' : 'w0');

/**
 * T-264 (the owner's pick from the T-262 mockups): the 이슈 tab's picker, in the place of the old count
 * tiles and goal summary. One row per group (versions, or calendar weeks), each saying in words what is
 * left for the owner, at most one bar (the share already confirmed); a narrow board lists them, a wide one
 * lays them side by side as cards. The board below shows the picked group only. 버전 | 주 is offered when
 * the project has releases (the daemon's answer to `taskReleases`, asked when the tab opens and when an
 * issue of the project changes status) and remembered on this device; without releases it is the week view
 * (the state: useIssueGroups.ts).
 */
import { getLanguage, t } from '../../i18n/index.js';
import { type IconName, PixelIcon } from '../game/parts.js';
import { DAY_MS, groupCounts, type GroupWay, type IssueGroup, weekEnd } from './issueGroups.js';
import type { BoardItem } from './taskBoardState.js';
import type { IssueGroupsView } from './useIssueGroups.js';

const pad = (n: number) => String(n).padStart(2, '0');
const dayOf = (ms: number) => {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
};
const date = (ms: number) => {
  const d = new Date(ms);
  return t('issueGroups.date', { month: d.getMonth() + 1, day: d.getDate() });
};

/** A release's time: 오늘 17:09, 어제 04:51, else its date. */
function when(iso: string, now: number): string {
  const ms = Date.parse(iso);
  const d = new Date(ms);
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const days = Math.round((dayOf(now) - dayOf(ms)) / DAY_MS);
  return days === 0
    ? t('issueGroups.today', { time })
    : days === 1
      ? t('issueGroups.yesterday', { time })
      : date(ms);
}

/** A week's days: 12월 7일~13일, 11월 30일~12월 6일. */
function range(monday: number): string {
  const end = weekEnd(monday);
  const to =
    new Date(end).getMonth() === new Date(monday).getMonth()
      ? t('issueGroups.day', { day: new Date(end).getDate() })
      : date(end);
  return t('issueGroups.range', { from: date(monday), to });
}

/** The row's name and the small words after it. */
function naming(g: IssueGroup, way: GroupWay, now: number): { title: string; sub?: string } {
  if (g.kind === 'next') return { title: t('issueGroups.next') };
  if (g.kind === 'backlog')
    return {
      title: t('issueGroups.backlog'),
      sub: t(way === 'version' ? 'issueGroups.backlogVersion' : 'issueGroups.backlogWeek'),
    };
  if (g.release) return { title: g.release.version, sub: when(g.release.at, now) };
  if (g.week) {
    const { start, ago } = g.week;
    if (ago === 0) return { title: t('issueGroups.thisWeek'), sub: range(start) };
    if (ago === 1) return { title: t('issueGroups.lastWeek'), sub: range(start) };
    // The week is the month's that holds its Thursday.
    const s = new Date(start);
    const thu = new Date(s.getFullYear(), s.getMonth(), s.getDate() + 3);
    const monthName = thu.toLocaleString(getLanguage(), { month: 'short' });
    return {
      title: t('issueGroups.weekOfMonth', {
        month: thu.getMonth() + 1,
        monthName,
        n: Math.ceil(thu.getDate() / 7),
      }),
      sub: range(start),
    };
  }
  const o = g.older!;
  return typeof o.newest === 'number'
    ? {
        title: t('issueGroups.olderWeeks', { count: o.count }),
        sub: t('issueGroups.until', { what: date(weekEnd(o.newest)) }),
      }
    : {
        title: t('issueGroups.olderVersions', { count: o.count }),
        sub: t('issueGroups.until', { what: o.newest.version }),
      };
}

function GroupRow({
  g,
  items,
  way,
  now,
  picked,
  onPick,
}: {
  g: IssueGroup;
  items: readonly BoardItem[];
  way: GroupWay;
  now: number;
  picked: boolean;
  onPick: () => void;
}) {
  const c = groupCounts(items, g);
  const backlog = g.kind === 'backlog';
  const parts = backlog
    ? [t('issueGroups.todo', { count: c.backlog })]
    : [
        c.review && t('issueGroups.review', { count: c.review }),
        c.blocked && t('issueGroups.blocked', { count: c.blocked }),
        c.doing && t('issueGroups.doing', { count: c.doing }),
      ].filter((p): p is string => !!p);
  const empty = c.total === 0;
  const clear = !backlog && !empty && parts.length === 0;
  const tone =
    backlog || empty ? 'muted' : clear ? 'ok' : c.review ? 'review' : c.blocked ? 'bad' : 'busy';
  const icon: IconName = backlog
    ? 'board'
    : clear
      ? 'check'
      : g.kind === 'older'
        ? 'scroll'
        : c.review
          ? 'lens'
          : 'gear';
  const bar = !backlog && !clear && c.done + c.review > 0;
  const { title, sub } = naming(g, way, now);
  return (
    <li>
      <button
        type="button"
        className="quest-ver-row"
        data-tone={tone}
        data-fold={clear || backlog || empty || undefined}
        aria-pressed={picked}
        data-testid="issue-group"
        data-group={g.key}
        data-count={c.total}
        onClick={onPick}
      >
        <span className="quest-ver-icon">
          <PixelIcon name={icon} size={16} />
        </span>
        <span className="quest-ver-line">
          <span className="quest-ver-name">
            <strong>{title}</strong>
            {sub && <span className="quest-ver-sub">{sub}</span>}
          </span>
          <span className="quest-ver-words" data-testid="issue-group-words">
            {empty ? t('issueGroups.empty') : clear ? t('issueGroups.clear') : parts.join(' · ')}
          </span>
        </span>
        {bar && (
          <span className="quest-bar" aria-hidden="true">
            <span style={{ width: `${(c.done / c.total) * 100}%` }} />
            <span data-active style={{ width: `${(c.review / c.total) * 100}%` }} />
          </span>
        )}
      </button>
    </li>
  );
}

/** The picker of `useIssueGroups`' view over `items` (the project's). */
export function GroupPicker({ view, items, now }: { view: IssueGroupsView; items: readonly BoardItem[]; now: number }) {
  const { ready, way, switchable, groups, picked, choose, pick } = view;
  return (
    <section className="quest-tile quest-ver" data-testid="issue-groups" data-way={ready ? way : undefined} aria-busy={!ready}>
      <div className="quest-ver-head">
        <span>{ready && t(way === 'version' ? 'issueGroups.headVersion' : 'issueGroups.headWeek')}</span>
        {ready && switchable && (
          <span className="quest-ver-way" role="group" aria-label={t('issueGroups.way')} data-testid="issue-groups-way">
            {(['version', 'week'] as const).map((w) => (
              <button key={w} type="button" aria-pressed={way === w} onClick={() => choose(w)}>
                {t(w === 'version' ? 'issueGroups.version' : 'issueGroups.week')}
              </button>
            ))}
          </span>
        )}
      </div>
      {ready && (
        <ul className="quest-ver-rows">
          {groups.map((g) => (
            <GroupRow key={g.key} g={g} items={items} way={way} now={now} picked={g === picked} onPick={() => pick(g.key)} />
          ))}
        </ul>
      )}
    </section>
  );
}

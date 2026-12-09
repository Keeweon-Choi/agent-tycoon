/**
 * T-185: the 현황판's 타임라인 tab (mock-up board4-gantt-desktop): every run whose start the daemon holds,
 * on one time axis, by kind of worker, with the boss's own row and his to-dos on the right
 * (panels/timeline.ts has the rules). It follows the 실행 tab's project pick. Every word is a fixed
 * template filled with facts, or text that is stored as it is (a job's description, a Codex title, a
 * sub-agent's description, an issue title, the Lead's question). A bar opens a card with its facts and
 * the way to its 실행 entry. On a phone the same chart scrolls sideways inside its panel with the row
 * heads fixed: one view, the same bars and connectors (a second, list layout would be a second thing
 * to keep true, and would lose the connectors).
 */
import './timeline.css';

import { type CSSProperties, type ReactNode, type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import {
  TIMELINE_AXIS_PX,
  TIMELINE_BAR_PX,
  TIMELINE_CARD_POINT_AT,
  TIMELINE_CARD_ROOM_PX,
  TIMELINE_CARD_SHARE,
  TIMELINE_DAY_MARK_HOURS,
  TIMELINE_DAY_MS,
  TIMELINE_DAY_VIEW_PAD_PX,
  TIMELINE_HIT_PX,
  TIMELINE_LABEL_LANES,
  TIMELINE_LABEL_PX,
  TIMELINE_LANE_GAP_PX,
  TIMELINE_LANE_PX,
  TIMELINE_LINK_TEXT_DY,
  TIMELINE_MAX_LANES,
  TIMELINE_MIN_BAR_PX,
  TIMELINE_NOW_VIEW_AT,
  TIMELINE_PIN_INSET_PX,
  TIMELINE_ROW_MIN_PX,
  TIMELINE_ROW_PAD_PX,
  TIMELINE_TASK_FOLD_CHARS,
  TIMELINE_TASK_LINES,
  TIMELINE_TICK_GAP_PX,
  TIMELINE_TICK_MS,
} from '../../constants.js';
import { t } from '../../i18n/index.js';
import type { ToolActivity } from '../../office/types.js';
import { transport } from '../../transport/index.js';
import { useEngineStore } from '../engineStore.js';
import { timeAgo } from '../format.js';
import { type IconName, PixelIcon } from '../game/parts.js';
import { showOffice } from '../hud/hudStore.js';
import { openMessenger, useMessenger } from '../messenger/messengerStore.js';
import { reveal } from '../notify/openTarget.js';
import { useAgtyStore } from '../officeStore.js';
import { serverText } from '../serverText.js';
import { useWaitReasons } from '../waiting.js';
import { workbenchProjects } from '../workbench/workbenchState.js';
import { Face } from './Dashboard.js';
import { approvals, questionAsks } from './dashboardModel.js';
import { codexKind, codexStatus, jobStatus, spanText } from './jobs.js';
import { OwnerToDo } from './OwnerToDo.js';
import { askRunHistoryAgain, type SendRunHistory, useRunHistory } from './runHistory.js';
import { setTimelineSpan, useNarrow, useRunsScope, useTimelineSpan } from './runsFilter.js';
import { RunsProjectSelect } from './RunsPanel.js';
import {
  clockText,
  type DayRow,
  dayRows,
  dayText,
  dayWindow,
  hostMidnight,
  inWindow,
  isPeriod,
  isRun,
  periodCount,
  periodDays,
  periodSay,
  type Placed,
  type PlacedRow,
  placeRuns,
  tickLabels,
  ticks,
  TIMELINE_SPANS,
  type TimelineLink,
  timelineLinks,
  type TimelineRow,
  type TimelineRun,
  timelineRuns,
  type TimelineSpan,
  timeOn,
  type TimeWindow,
  timeWindow,
  xOf,
} from './timeline.js';

const pct = (x: number) => `${(x * 100).toFixed(3)}%`;
const NO_RUNS: TimelineRun[] = [];
const sendRunHistory: SendRunHistory = (msg) => transport.send(msg);

/** The clock, read again every TIMELINE_TICK_MS while `on` (a past day's chart has nothing that moves). */
function useTicking(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const timer = window.setInterval(() => setNow(Date.now()), TIMELINE_TICK_MS);
    return () => window.clearInterval(timer);
  }, [on]);
  return now;
}

const iso = (ms: number) => new Date(ms).toISOString();

type BarState = 'mark' | 'wait' | 'failed' | 'running' | 'done';
const stateOf = (run: TimelineRun): BarState =>
  run.dashed ? 'wait' : run.mark ? 'mark' : run.failed ? 'failed' : run.end === null ? 'running' : 'done';

/** A finished run whose record says it went well (exit 0, Codex done): the tick at its end. */
function passed(run: TimelineRun): boolean {
  const s = run.source;
  if (s.kind === 'job') return jobStatus(s.job, run.end ?? 0).kind === 'done';
  if (s.kind === 'codex') return codexKind(s.task) === 'done';
  return s.kind === 'execution' && s.execution.exit?.value === 0;
}

/** The app's word for a failed run (실패, or 시간 초과 for a job that ran out of time). */
function failedWord(run: TimelineRun, now: number): string {
  if (run.source.kind === 'job' && jobStatus(run.source.job, now).kind === 'timeout') return t('jobs.outcome.timeout');
  return t('jobs.outcome.failed');
}

/** The run's words on the chart: its stored label, or a template for the marks. */
function labelOf(run: TimelineRun): string {
  const s = run.source;
  if (s.kind === 'owner') return t('timeline.owner.sent', { count: s.times.length });
  if (s.kind === 'spawn') return t('timeline.lead.spawned', { count: s.runs.length });
  return run.label ?? t(`timeline.row.${run.row}`);
}

/** The end mark a labelled finished run carries, as a key of its measured width (none: nothing past its bar). */
function endKey(run: TimelineRun, now: number): 'end:ok' | 'end:failed' | 'end:timeout' | null {
  if (run.mark || run.dashed || run.end === null) return null;
  if (run.failed) return run.source.kind === 'job' && jobStatus(run.source.job, now).kind === 'timeout' ? 'end:timeout' : 'end:failed';
  return passed(run) ? 'end:ok' : null;
}

/** What a bar's end shows: the tick, or the cross and the word. */
function EndMark({ run, now }: { run: TimelineRun; now: number }) {
  const key = endKey(run, now);
  if (key === 'end:ok') return <Cap kind="ok" />;
  if (!key) return null;
  return (
    <>
      <Cap kind="bad" />
      <b className="tl-failed">{failedWord(run, now)}</b>
    </>
  );
}

/** The boss's wait in words: how many questions, since when. */
const waitWords = (run: TimelineRun, now: number) =>
  t('timeline.wait.label', { count: run.source.kind === 'wait' ? run.source.asks.length : 0, duration: spanText(now - run.start) });

/** A run's words over its bar (a mark's inside its pill): its face, issue, stored label, elapsed time. */
function LabelBody({ run, now }: { run: TimelineRun; now: number }) {
  const s = run.source;
  if (run.dashed) return <>{waitWords(run, now)}</>;
  return (
    <>
      {run.mark && <i className="tl-pin-dot" />}
      {s.kind === 'subagent' && s.run.employeeId && <Face name={`emp:${s.run.employeeId}`} />}
      {run.issue && <span className="ui-chip tl-chip">{run.issue.id}</span>}
      <span className="tl-text">{labelOf(run)}</span>
      {!run.mark && run.end === null && <b className="tl-elapsed">{t('timeline.elapsed', { duration: spanText(now - run.start) })}</b>}
    </>
  );
}

/**
 * T-204: a hidden copy of every label, end mark, the axis' words and the card's least width, read after
 * each render: the layout places labels by what they really take in this screen style and font.
 */
function Measure({ runs, now, nowText, box }: { runs: TimelineRun[]; now: number; nowText: string; box: RefObject<HTMLDivElement | null> }) {
  const zero = { '--tl-off': '0px', '--tl-bar': '0px' } as CSSProperties;
  return (
    <div className="tl-measure" ref={box} aria-hidden="true">
      {runs.map((run) =>
        run.dashed ? (
          <span key={run.key} data-k={run.key} className="tl-wait-label">
            <LabelBody run={run} now={now} />
          </span>
        ) : (
          <span key={run.key} data-k={run.key} className={run.mark ? 'tl-pin' : 'tl-label'}>
            <LabelBody run={run} now={now} />
          </span>
        ),
      )}
      <span data-k="end:ok" className="tl-track" style={zero}>
        <span className="tl-bar" />
        <Cap kind="ok" />
      </span>
      {(['failed', 'timeout'] as const).map((k) => (
        <span key={k} data-k={`end:${k}`} className="tl-track" style={zero}>
          <span className="tl-bar" />
          <Cap kind="bad" />
          <b className="tl-failed">{t(`jobs.outcome.${k}`)}</b>
        </span>
      ))}
      <span data-k="tick" className="tl-tick">
        {clockText(0, 0)}
      </span>
      <span data-k="now" className="tl-now-tag">
        {nowText}
      </span>
      <span data-k="card" className="tl-card-min" />
    </div>
  );
}

/** The widths `Measure` holds (px, by key) and the chart's own width, read again after each render and on a resize. */
function useWidths(): { box: RefObject<HTMLDivElement | null>; chart: RefObject<HTMLDivElement | null>; widths: Record<string, number>; chartW: number } {
  const box = useRef<HTMLDivElement>(null);
  const chart = useRef<HTMLDivElement>(null);
  const [widths, setWidths] = useState<Record<string, number>>({});
  const [chartW, setChartW] = useState(0);
  const read = useRef(() => {});
  read.current = () => {
    const next: Record<string, number> = {};
    for (const el of Array.from(box.current?.children ?? [])) {
      const k = (el as HTMLElement).dataset.k;
      if (k) next[k] = Math.ceil(el.getBoundingClientRect().width);
    }
    setWidths((prev) => (Object.keys(next).length === Object.keys(prev).length && Object.entries(next).every(([k, v]) => prev[k] === v) ? prev : next));
    const w = chart.current?.clientWidth ?? 0;
    setChartW((prev) => (prev === w ? prev : w));
  };
  const ro = useRef<ResizeObserver | null>(null);
  useLayoutEffect(() => {
    read.current();
    // Each copy is watched: a font that loads late or a switched screen style changes its width, not the chart's.
    for (const el of Array.from(box.current?.children ?? [])) ro.current?.observe(el);
    // T-228: the chart is not there while a period lists its days: watched once it is drawn.
    if (chart.current) ro.current?.observe(chart.current);
  });
  useEffect(() => {
    const watch = new ResizeObserver(() => read.current());
    ro.current = watch;
    if (chart.current) watch.observe(chart.current);
    for (const el of Array.from(box.current?.children ?? [])) watch.observe(el);
    return () => watch.disconnect();
  }, []);
  return { box, chart, widths, chartW };
}

/** The small marks at a bar's end. */
function Cap({ kind }: { kind: 'ok' | 'bad' | 'back' }) {
  return (
    <svg className="tl-cap" data-cap={kind} viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
      <circle cx="8" cy="8" r="6.5" />
      {kind === 'ok' && <path d="M5 8.2l2 2 4-4.2" />}
      {kind === 'bad' && <path d="M5.6 5.6l4.8 4.8M10.4 5.6l-4.8 4.8" />}
      {kind === 'back' && <path d="M10.6 6.2A3.2 3.2 0 1 0 11 9M10.8 4v2.4H8.4" />}
    </svg>
  );
}

function Tile({ icon, tone }: { icon: IconName; tone?: string }) {
  return (
    <span className="tl-tile" data-tone={tone}>
      <PixelIcon name={icon} />
    </span>
  );
}

interface Layout {
  rows: (PlacedRow & { top: number; height: number; moreY: number })[];
  height: number;
  /** Each placed run and the y of its bar's centre. */
  at: Map<string, { p: Placed; y: number }>;
}

function layout(placed: PlacedRow[]): Layout {
  let top = 0;
  const at = new Map<string, { p: Placed; y: number }>();
  const rows = placed.map((r) => {
    const height = Math.max(TIMELINE_ROW_MIN_PX, 2 * TIMELINE_ROW_PAD_PX + r.lanes * TIMELINE_LANE_PX);
    const pad = (height - r.lanes * TIMELINE_LANE_PX) / 2;
    for (const p of r.items)
      at.set(p.run.key, { p, y: top + pad + p.lane * TIMELINE_LANE_PX + TIMELINE_LABEL_PX + TIMELINE_BAR_PX / 2 });
    const row = { ...r, top, height, moreY: pad + (r.lanes - 1) * TIMELINE_LANE_PX + TIMELINE_LABEL_PX + TIMELINE_BAR_PX / 2 };
    top += height;
    return row;
  });
  return { rows, height: top, at };
}

export function TimelinePanel({ agentTools }: { agentTools: Record<number, ToolActivity[]> }) {
  const full = useAgtyStore();
  const engine = useEngineStore().state?.projects;
  const reasons = useWaitReasons();
  const { contacts } = useMessenger();
  const { projects, shown, names, scope } = useRunsScope();
  const span = useTimelineSpan();
  /** T-228: the past day opened from the 7일 / 30일 list (its host midnight); not kept. */
  const [day, setDay] = useState<number | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const period = isPeriod(span) ? span : null;
  const past = period !== null && day !== null;
  const now = useTicking(!past);
  const offset = full.hostInfo?.utcOffsetMin ?? -new Date().getTimezoneOffset();
  const setSpan = (s: TimelineSpan) => {
    // The period on screen picked again asks again (no other way to retry).
    if (s === span && isPeriod(s)) askRunHistoryAgain();
    setTimelineSpan(s);
    setDay(null);
  };
  const openDay = (d: number) => {
    if (d === hostMidnight(now, offset)) return setSpan('today');
    setPicked(null);
    setDay(d);
  };

  const inScope = (name: string, project?: string) => !names || names.includes(name) || (!!project && names.includes(project));
  const waits = approvals(reasons, full.officeSnapshot?.orchestrators ?? [], agentTools, (name) => inScope(name));
  const asks = questionAsks(waits, contacts);
  const asksKey = asks.map((a) => `${a.agentId}:${a.since}`).join();
  const scopedContacts = contacts.filter((c) => inScope(c.name, c.project));
  const contactsKey = scopedContacts.map((c) => `${c.name}:${(c.ownerAt ?? []).join('.')}`).join();

  const runs = useMemo(() => {
    const snap = scope ? scope(full) : full;
    return timelineRuns({
      jobs: snap.officeJobs?.jobs ?? [],
      codex: snap.codexTasks?.tasks ?? [],
      subagents: names ? full.subagentRuns.filter((r) => names.includes(r.project)) : full.subagentRuns,
      tasks: snap.taskBoard?.tasks ?? [],
      leads: new Set(workbenchProjects(full.officeSnapshot, engine)),
      contacts: scopedContacts,
      asks,
      now,
    });
    // The contacts and asks are rebuilt each render; their keys say when they changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [full, scope, names, engine, now, contactsKey, asksKey]);
  // T-228: 7일 / 30일 and a past day come from the daemon's records alone (runHistory), never from the
  // pushed 24 hours; the issues only name what a run is recorded on (their executions are not drawn).
  const days = period ? periodDays(period, now, offset) : [];
  const range = period ? { from: days[days.length - 1], to: days[0] + TIMELINE_DAY_MS } : null;
  const history = useRunHistory(sendRunHistory, range, full.officeJobs, full.codexTasks, full.subagentRuns);
  const result = history?.result ?? null;
  const pastRuns = useMemo(() => {
    if (!result) return [];
    const snap = { ...full, officeJobs: { type: 'officeJobs' as const, jobs: result.jobs }, codexTasks: { type: 'codexTasks' as const, tasks: result.codex } };
    const scoped = scope ? scope(snap) : snap;
    return timelineRuns({
      jobs: scoped.officeJobs?.jobs ?? [],
      codex: scoped.codexTasks?.tasks ?? [],
      subagents: names ? result.subagents.filter((r) => names.includes(r.project)) : result.subagents,
      tasks: scoped.taskBoard?.tasks ?? [],
      leads: new Set(workbenchProjects(full.officeSnapshot, engine)),
      executions: false,
      now,
    });
    // The board's issues change often; they only name a run's issue here, read when the records come.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result, scope, names, engine, now]);
  const chartRuns = period ? (past ? pastRuns : NO_RUNS) : runs;
  // A past day's door to 실행 only where the 실행 tab holds that run (it keeps 24 hours).
  const liveKeys = useMemo(() => new Set(runs.map((r) => r.key)), [runs]);
  const links = useMemo(() => timelineLinks(chartRuns), [chartRuns]);
  const w: TimeWindow = period && day !== null ? dayWindow(day, now) : timeWindow(span, now, offset);
  const narrow = useNarrow();
  const { box, chart, widths, chartW } = useWidths();
  const inView = chartRuns.filter((r) => inWindow(r, w));
  const lay = layout(
    placeRuns(inView, w, {
      width: chartW,
      labelPx: (r) => widths[r.key] ?? 0,
      endPx: (r) => {
        const k = endKey(r, now);
        return k ? (widths[k] ?? 0) : 0;
      },
      minBarPx: TIMELINE_MIN_BAR_PX,
      hitPx: TIMELINE_HIT_PX,
      gapPx: TIMELINE_LANE_GAP_PX,
      pinInsetPx: TIMELINE_PIN_INSET_PX,
      maxLanes: TIMELINE_MAX_LANES,
      labelLanes: TIMELINE_LABEL_LANES,
      edge: narrow ? 'end' : 'now',
    }),
  );
  const pruned = full.subagentRunsPrunedBefore ? Date.parse(full.subagentRunsPrunedBefore) : NaN;
  const pickedAt = picked ? lay.at.get(picked) : undefined;
  // The card goes under the picked run's row (the rows below it stay readable), its pointer up at the run.
  const pickedRow = pickedAt && lay.rows.find((r) => r.items.includes(pickedAt.p));
  const cardTop = pickedRow ? pickedRow.top + pickedRow.height + TIMELINE_ROW_PAD_PX : 0;
  const nowX = xOf(now, w);
  const nowText = t('timeline.now', { time: clockText(now, offset) });
  const tickAts = ticks(w, past ? 'today' : span, offset);
  // A past day has no now tag for a tick's time to keep clear of.
  const tickShown = tickLabels(
    tickAts.map((at) => xOf(at, w) * chartW),
    past
      ? { tickPx: widths.tick ?? 0, nowPx: -Infinity, nowTagPx: 0, gapPx: TIMELINE_TICK_GAP_PX }
      : { tickPx: widths.tick ?? 0, nowPx: nowX * chartW, nowTagPx: widths.now ?? 0, gapPx: TIMELINE_TICK_GAP_PX },
  );
  // Opened (or switched), a chart wider than its panel (a phone) brings the now line into view, past its middle.
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = scroller.current;
    const line = el?.querySelector<HTMLElement>('.tl-now');
    if (!el || !line) return;
    const x = line.getBoundingClientRect().left - el.getBoundingClientRect().left + el.scrollLeft;
    el.scrollLeft = x - el.clientWidth * TIMELINE_NOW_VIEW_AT;
  }, [span]);
  // A past day (no now line) opens on its first run, beside the row heads, once the chart has its width.
  const laid = chartW > 0 && lay.rows.length > 0;
  useEffect(() => {
    const el = scroller.current;
    if (!past || !laid || !el) return;
    const lefts = Array.from(el.querySelectorAll<HTMLElement>('[data-testid="timeline-bar"]'), (b) => b.getBoundingClientRect().left);
    const heads = el.querySelector('.tl-corner')?.getBoundingClientRect().width ?? 0;
    if (lefts.length) el.scrollLeft += Math.min(...lefts) - el.getBoundingClientRect().left - heads - TIMELINE_DAY_VIEW_PAD_PX;
    // Once per opened day: a later re-layout must not take the reader's scroll away.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [day, laid]);

  // The sentence under the head: counts of the window's runs (marks and the wait are not runs).
  const shownRuns = inView.filter(isRun);
  const ended = shownRuns.filter((r) => r.end !== null).length;
  const failed = shownRuns.filter((r) => r.failed).length;
  const running = shownRuns.length - ended;
  const permissions = waits.filter((a) => a.reason === 'permission').length;
  const chartH = Math.max(lay.height, TIMELINE_ROW_MIN_PX);
  const list = period !== null && day === null;
  const title = period && day !== null ? dayText(day, now, offset) : t(`timeline.title.${span}`);
  // From when the roster has every sub-agent run, when that is after the start of what is shown.
  const subagentsFrom = result?.subagentsFrom ? Date.parse(result.subagentsFrom) : NaN;
  const shownFrom = list && range ? range.from : w.from;
  // The sentence: 7일 / 30일 count the period's runs; a past day its own (nothing runs "now" there).
  let say: ReactNode;
  if (period && !result)
    say = <span className="tl-say-quiet" data-testid="timeline-history-state">{t(history?.failed ? 'timeline.loadFailed' : 'timeline.loading')}</span>;
  else if (list && range) say = periodSay(period!, periodCount(pastRuns, range.from, range.to, now));
  else if (past)
    say =
      shownRuns.length === 0 ? (
        <span data-testid="timeline-empty">{t('timeline.empty.day')}</span>
      ) : failed ? (
        t('timeline.say.dayFailed', { total: shownRuns.length, failed })
      ) : (
        t('timeline.say.day', { total: shownRuns.length })
      );
  else
    say =
      shownRuns.length === 0 ? (
        // Nothing yet: the one sentence that says so (not "0 runs, 0 ended" over a second one).
        <span data-testid="timeline-empty">{t(`timeline.empty.${span}`)}</span>
      ) : (
        <>
          {t('timeline.say.ran', { span: t(`timeline.title.${span}`), total: shownRuns.length, ended })}
          {failed > 0 && t('timeline.say.failed', { failed })}{' '}
          <span className="tl-say-now">{running > 0 ? t('timeline.say.running', { running }) : t('timeline.say.idle')}</span>
        </>
      );

  return (
    <div className="sb tl-root" data-testid="timeline" data-span={span} data-past={past || undefined}>
      <div className="tl-cols">
        <section className="sb-panel tl-panel" aria-label={title} data-testid="timeline-panel">
          <header className="tl-head-bar">
            {past ? (
              <button type="button" className="tl-back" data-testid="timeline-back" aria-label={t('timeline.backTo', { span: t(`timeline.span.${span}`) })} onClick={() => setDay(null)}>
                <PixelIcon name="left" />
                {t(`timeline.span.${span}`)}
              </button>
            ) : (
              <PixelIcon name="clock" className="sb-head-icon" />
            )}
            <h3 className="tl-title">{title}</h3>
            <span className="tl-caption">{t('timeline.sub')}</span>
            <span className="tl-tools">
              <RunsProjectSelect projects={projects} shown={shown} />
              <span className="tl-switch" role="group" aria-label={t('timeline.span')}>
                {TIMELINE_SPANS.map((s) => (
                  <button key={s} type="button" className="tl-seg" aria-pressed={span === s} onClick={() => setSpan(s)}>
                    {t(`timeline.span.${s}`)}
                  </button>
                ))}
              </span>
            </span>
          </header>
          <p className="tl-say" data-testid="timeline-say">
            {say}
          </p>
          {list ? (
            result && <DayList rows={dayRows(pastRuns, days, now)} now={now} offset={offset} onPick={openDay} />
          ) : (
            <>
            <div className="tl-scroll" ref={scroller}>
              <div className="tl-canvas">
                <div className="tl-axisrow" style={{ height: TIMELINE_AXIS_PX }}>
                  <div className="tl-corner" />
                  <div className="tl-axis" aria-hidden="true">
                    {/* A tick whose time would reach under the row heads or touch the now tag: its line stays, its time goes. */}
                    {tickAts.map((at, i) =>
                      tickShown[i] ? (
                        <span key={at} className="tl-tick" data-testid="timeline-tick" style={{ left: pct(xOf(at, w)) }}>
                          {clockText(at, offset)}
                        </span>
                      ) : null,
                    )}
                    {!past && (
                      <span className="tl-now-tag" style={{ left: pct(nowX) }} data-testid="timeline-now">
                        {nowText}
                      </span>
                    )}
                  </div>
                </div>
                <div className="tl-body" style={{ height: pickedAt ? Math.max(chartH, cardTop + TIMELINE_CARD_ROOM_PX) : chartH }}>
                  <div className="tl-heads">
                    {lay.rows.map((r) => (
                      <RowHead key={r.row} row={r.row} items={r.items} height={r.height} names={names} />
                    ))}
                  </div>
                  <div className="tl-chart" ref={chart}>
                    <Measure runs={inView} now={now} nowText={nowText} box={box} />
                    <div className="tl-under" style={{ height: chartH }} aria-hidden="true">
                      {tickAts.map((at) => (
                        <i key={at} className="tl-gridline" style={{ left: pct(xOf(at, w)) }} />
                      ))}
                      {lay.rows.map((r) => (
                        <i key={r.row} className="tl-rowline" style={{ top: r.top + r.height }} />
                      ))}
                      {!past && <i className="tl-future" style={{ left: pct(nowX) }} />}
                      {!past && <i className="tl-now" style={{ left: pct(nowX) }} />}
                    </div>
                    <Links links={links} lay={lay} height={chartH} />
                    {lay.rows.map((r) => (
                      <div key={r.row} data-testid="timeline-row" data-row={r.row} className="tl-row" style={{ top: r.top, height: r.height }}>
                        {r.items.map((p) => (
                          <Bar
                            key={p.run.key}
                            p={p}
                            y={lay.at.get(p.run.key)!.y - r.top}
                            now={now}
                            picked={picked === p.run.key}
                            onPick={() => setPicked(picked === p.run.key ? null : p.run.key)}
                          />
                        ))}
                        {r.overflow.length > 0 && past && !r.overflow.every((x) => liveKeys.has(x.key)) ? (
                          // A past day's fold: the 실행 tab does not hold these runs, so it is a count, not a door.
                          <span className="tl-more" data-testid="timeline-more" style={{ top: r.moreY }}>
                            {t('timeline.more', { count: r.overflow.length })}
                          </span>
                        ) : r.overflow.length > 0 && (
                          <button
                            type="button"
                            className="tl-more"
                            data-testid="timeline-more"
                            title={t('timeline.moreTitle', { count: r.overflow.length })}
                            style={{ top: r.moreY }}
                            onClick={() => showOffice('runs')}
                          >
                            {t('timeline.more', { count: r.overflow.length })}
                          </button>
                        )}
                      </div>
                    ))}
                    {pickedAt && (
                      <RunCard
                        p={pickedAt.p}
                        top={cardTop}
                        width={Math.max(chartW * TIMELINE_CARD_SHARE, widths.card ?? 0)}
                        chartW={chartW}
                        links={links}
                        runs={chartRuns}
                        now={now}
                        offset={offset}
                        w={past ? w : null}
                        doors={!past || liveKeys.has(pickedAt.p.run.key)}
                        onPick={(key) => (lay.at.has(key) ? () => setPicked(key) : null)}
                        onClose={() => setPicked(null)}
                      />
                    )}
                  </div>
                </div>
              </div>
            </div>
            <footer className="tl-legend">
              <span><i className="tl-swatch" data-state="done" />{t('timeline.legend.done')}</span>
              <span><i className="tl-swatch" data-state="running" />{t('jobs.running')}</span>
              <span><Cap kind="bad" />{t('jobs.outcome.failed')}</span>
              <span><Cap kind="back" />{t('timeline.legend.back')}</span>
              <span><i className="tl-swatch" data-state="link" />{t('timeline.legend.link')}</span>
              {!past && <span><i className="tl-swatch" data-state="wait" />{t('timeline.legend.wait')}</span>}
              <span className="tl-hint">{t('timeline.hint')}</span>
            </footer>
            </>
          )}
          {period && subagentsFrom > shownFrom && (
            <p className="sb-note" data-testid="timeline-subagents-from">
              {t('timeline.subagentsFrom', { date: dayText(hostMidnight(subagentsFrom, offset), now, offset) })}
            </p>
          )}
          {!period && pruned > w.from && (
            <p className="sb-note" data-testid="timeline-pruned">
              {t('timeline.pruned', { time: clockText(pruned, offset) })}
            </p>
          )}
          {!period && permissions > 0 && (
            <p className="sb-note" data-testid="timeline-waiting-note">
              {t('timeline.waitingNoStart', { count: permissions })}
            </p>
          )}
        </section>
        <OwnerToDo className="tl-todo" waits={waits} asks={asks} project={shown} now={now} />
      </div>
    </div>
  );
}

/**
 * T-228: 7일 / 30일, one row per host day, newest first: its name, a strip of its 24 hours where each run
 * paints the time it ran (the failed on top), and its counts in words. The whole row opens that day.
 */
function DayList({ rows, now, offset, onPick }: { rows: DayRow[]; now: number; offset: number; onPick: (day: number) => void }) {
  return (
    <ul className="tl-days" data-testid="timeline-days">
      {/* One quiet row of hours over the strips, in the strips' column (not per row, no grid lines). */}
      <li className="tl-day-marks" aria-hidden="true" data-testid="timeline-day-marks">
        <span className="tl-day-axis">
          {TIMELINE_DAY_MARK_HOURS.map((h) => (
            <span key={h} className="tl-tick" style={{ left: pct(h / TIMELINE_DAY_MARK_HOURS[TIMELINE_DAY_MARK_HOURS.length - 1]) }}>
              {t('timeline.day.hour', { hour: h })}
            </span>
          ))}
        </span>
      </li>
      {rows.map((r) => (
        <li key={r.day}>
          <button type="button" className="tl-day" data-testid="timeline-day" data-empty={!r.runs || undefined} onClick={() => onPick(r.day)}>
            <span className="tl-day-date">{dayText(r.day, now, offset)}</span>
            <span className="tl-day-strip" aria-hidden="true">
              {r.spans.map((x, i) => (
                <i key={i} data-failed={x.failed || undefined} style={{ left: pct(x.x0), width: pct(x.x1 - x.x0) }} />
              ))}
            </span>
            <span className="tl-day-words" data-testid="timeline-day-words">
              {r.runs ? t('timeline.day.runs', { count: r.runs }) : t('timeline.day.none')}
              {r.failed > 0 && (
                <>
                  {' · '}
                  <b className="tl-day-bad">{t('timeline.day.failed', { count: r.failed })}</b>
                </>
              )}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** A row's head: a face or a tile, its name, a quiet second line of facts. */
function RowHead({ row, items, height, names }: { row: TimelineRow; items: Placed[]; height: number; names: readonly string[] | null }) {
  let face: ReactNode;
  let second: string | null = null;
  const sources = items.map((p) => p.run.source);
  if (row === 'owner') face = <Tile icon="person" tone="warn" />;
  else if (row === 'lead') {
    const leads = [...new Set(sources.flatMap((s) => (s.kind === 'spawn' ? [s.spawner] : s.kind === 'execution' && s.by ? [s.by] : [])))];
    const first = names?.[0] ?? leads[0];
    face = first ? <Face name={first} /> : <Tile icon="person" />;
    second = leads.length > 1 ? t('timeline.head.more', { name: leads[0], count: leads.length - 1 }) : (first ?? null);
  } else if (row === 'subagent') {
    const faces = [...new Set(sources.flatMap((s) => (s.kind === 'subagent' && s.run.employeeId ? [s.run.employeeId] : [])))].slice(-2);
    face = faces.length ? (
      <span className="tl-faces">
        {faces.map((id) => (
          <Face key={id} name={`emp:${id}`} />
        ))}
      </span>
    ) : (
      <Tile icon="person" />
    );
    second = t('timeline.head.claude');
  } else if (row === 'codex') {
    face = <Tile icon="term" />;
    const models = [...new Set(sources.flatMap((s) => (s.kind === 'codex' && s.task.model ? [s.task.model] : [])))];
    second = models.length ? models.join(' · ') : t('timeline.head.count', { count: items.length });
  } else {
    face = <Tile icon="case" />;
    second = t('timeline.head.count', { count: items.length });
  }
  return (
    <div className="tl-rowhead" style={{ height }} data-testid="timeline-row-head" data-row={row}>
      {face}
      <span className="tl-rowhead-text">
        <b>{t(`timeline.row.${row}`)}</b>
        {second && <small>{second}</small>}
      </span>
    </div>
  );
}

/** The connectors, right-angled: down (or up) from where one ends, across to where the next begins. */
function Links({ links, lay, height }: { links: TimelineLink[]; lay: Layout; height: number }) {
  return (
    <svg className="tl-links" width="100%" height={height} aria-hidden="true">
      <defs>
        <marker id="tl-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto">
          <path d="M0 0L8 4L0 8z" className="tl-arrowhead" />
        </marker>
        <marker id="tl-arrow-back" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto">
          <path d="M0 0L8 4L0 8z" className="tl-arrowhead-back" />
        </marker>
      </defs>
      {links.map((l) => {
        const a = lay.at.get(l.from);
        const b = lay.at.get(l.to);
        // Only between two things drawn with their names: a line from or to an unnamed dot or bar is
        // clutter, not a story (the dot sits right over what it started anyway).
        if (!a || !b || !a.p.labelled || !b.p.labelled) return null;
        const x0 = l.kind === 'spawn' || a.p.run.mark ? a.p.bar0 : a.p.bar1;
        const x1 = b.p.bar0;
        const cls = `tl-link tl-link-${l.kind}`;
        const marker = `url(#${l.kind === 'back' ? 'tl-arrow-back' : 'tl-arrow'})`;
        const across = Math.abs(x1 - x0) > 1;
        return (
          <g key={`${l.from}>${l.to}`} data-testid="timeline-link" data-kind={l.kind}>
            <line className={cls} x1={x0} y1={a.y} x2={x0} y2={b.y} markerEnd={across ? undefined : marker} />
            {across && <line className={cls} x1={x0} y1={b.y} x2={x1} y2={b.y} markerEnd={marker} />}
            {l.kind === 'back' && l.status && (
              <text className="tl-link-text" x={(x0 + x1) / 2} y={b.y + TIMELINE_LINK_TEXT_DY} textAnchor="middle">
                {t('timeline.back', { status: t(`tasks.status.${l.status}`) })}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}

function Bar({ p, y, now, picked, onPick }: { p: Placed; y: number; now: number; picked: boolean; onPick: () => void }) {
  const { run } = p;
  const state = stateOf(run);
  const label = labelOf(run);
  const top = y - TIMELINE_LABEL_PX - TIMELINE_BAR_PX / 2;
  // Its place on its lane (px): the button holds its bar, end mark and label; the bar and the label sit inside it.
  const place = {
    left: p.left,
    width: p.right - p.left,
    '--tl-off': `${p.bar0 - p.left}px`,
    '--tl-bar': `${p.bar1 - p.bar0}px`,
    '--tl-lab': `${p.labelAt - p.left}px`,
  } as CSSProperties;
  const common = {
    type: 'button' as const,
    'data-testid': 'timeline-bar',
    'data-state': state,
    'data-key': run.key,
    'data-bare': !p.labelled || undefined,
    'aria-pressed': picked,
    title: run.dashed ? waitWords(run, now) : label,
    onClick: onPick,
  };
  if (state === 'mark') {
    // Its dot on its time: with its words a pill (grown left near the edge), without them the dot alone.
    const s = run.source;
    return (
      <button
        {...common}
        className="tl-pin"
        data-tone={s.kind === 'owner' ? 'owner' : 'lead'}
        data-leftward={(p.labelled && p.leftward) || undefined}
        style={p.labelled ? { left: p.labelAt, top: y } : { left: p.left, width: p.right - p.left, top: y }}
      >
        {p.labelled ? <LabelBody run={run} now={now} /> : <i className="tl-pin-dot" />}
      </button>
    );
  }
  if (state === 'wait')
    return (
      <button {...common} className="tl-wait" style={{ ...place, top }}>
        <span className="tl-wait-label">{p.labelled && <LabelBody run={run} now={now} />}</span>
        <span className="tl-wait-line" />
      </button>
    );
  return (
    <button {...common} className="tl-run" data-clipped={p.clipped || undefined} data-start-unseen={run.startUnseen || undefined} style={{ ...place, top }}>
      {/* Without room for all of its words: its bar alone, its name on hover and in its card. */}
      <span className="tl-label">{p.labelled && <LabelBody run={run} now={now} />}</span>
      <span className="tl-track">
        <span className="tl-bar" />
        {p.labelled && <EndMark run={run} now={now} />}
        {state === 'running' && <i className="tl-run-dot" />}
      </span>
    </button>
  );
}

/** The picked run's stored facts, under its row with a pointer up at it. */
function RunCard({
  p,
  top,
  width,
  chartW,
  links,
  runs,
  now,
  offset,
  w,
  doors,
  onPick,
  onClose,
}: {
  p: Placed;
  top: number;
  /** Its width and the chart's (px): it stays inside the chart. */
  width: number;
  chartW: number;
  links: TimelineLink[];
  runs: TimelineRun[];
  now: number;
  offset: number;
  /** A past day's window: a time on another day carries its date. */
  w: TimeWindow | null;
  /** Its door may be shown: the 실행 tab holds the run (a past day's older runs it does not). */
  doors: boolean;
  /** T-261: how to open another run's card (null: it is not on the chart). */
  onPick: (key: string) => (() => void) | null;
  onClose: () => void;
}) {
  const { taskBoard } = useAgtyStore();
  const run = p.run;
  const self = useRef<HTMLElement>(null);
  // Opened under a low row, it is scrolled into view.
  // (A block body: Chromium's scrollIntoView returns a promise, which React would take for a cleanup.)
  useEffect(() => {
    self.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [run.key]);
  const s = run.source;
  const at = (ms: number) => (w ? timeOn(ms, w, offset) : clockText(ms, offset));
  const range = run.mark
    ? at(run.start)
    : run.end !== null
      ? t('timeline.card.range', { from: at(run.start), to: at(run.end), duration: spanText(run.end - run.start) })
      : t('timeline.card.rangeOpen', { from: at(run.start), duration: spanText(now - run.start) });
  const facts: { text: string; bad?: boolean }[] = [];
  let door: { label: string; go: () => void } | null = null;
  let sent: ReactNode = null;
  let task: ReactNode = null;
  if (s.kind === 'job') {
    // The time is said once, in the head beside the times (T-228 review): the fact is the outcome alone.
    facts.push({ text: jobStatus(s.job, now, false).text + exitText(s.job.exit), bad: run.failed });
    door = { label: t('timeline.card.openRuns'), go: () => openRun('job', s.job.id ?? `pid:${s.job.pid}`) };
  } else if (s.kind === 'codex') {
    facts.push({ text: (codexKind(s.task) === 'running' ? t('jobs.running') : codexStatus(s.task, now)) + exitText(s.task.exit), bad: run.failed });
    door = { label: t('timeline.card.openRuns'), go: () => openRun('codex', s.task.id) };
  } else if (s.kind === 'subagent') {
    // What is and is not known about it, as the record says.
    if (run.startUnseen) facts.push({ text: t(s.run.seen === 'replay' ? 'timeline.card.replay' : 'timeline.card.startUnseen', { time: at(run.start) }) });
    if (run.endUnknown) facts.push({ text: t('timeline.card.endUnknown') });
    if (s.run.spawner) facts.push({ text: t('timeline.card.spawnedBy', { name: s.run.spawner }) });
    facts.push({ text: t('timeline.card.noOutcome') });
    task = <TaskText key={s.run.execution} execution={s.run.execution} />;
  } else if (s.kind === 'owner') {
    // T-261: the door and each time open the conversation at that message (its id when the daemon sent it).
    const goTo = (i: number) => openMessenger(s.agentId, { at: s.times[i], ...(s.ids[i] && { id: s.ids[i] }) });
    sent = (
      <p data-testid="timeline-card-fact">
        {t('timeline.card.sent', { name: s.name, count: s.times.length })}{' '}
        {s.times.map((ms, i) => (
          <span key={i}>
            {i > 0 && ', '}
            <button type="button" className="tl-time" data-testid="timeline-card-time" aria-label={t('timeline.card.goTo', { time: at(ms) })} onClick={() => goTo(i)}>
              {at(ms)}
            </button>
          </span>
        ))}
      </p>
    );
    door = { label: t('timeline.card.openChat'), go: () => goTo(0) };
  } else if (s.kind === 'spawn') {
    facts.push({ text: t('timeline.card.spawned', { name: s.spawner, count: s.runs.length }) });
    // T-261: each run's line opens its own card, which says what it was given (one read, one task at a time:
    // a line per run stays a line).
    sent = s.runs.map((r) => {
      const time = at(Date.parse(r.started));
      const desc = r.desc ?? t('timeline.row.subagent');
      const go = onPick(r.execution);
      return (
        <p key={r.execution} data-testid="timeline-card-fact">
          {go ? (
            <button type="button" className="tl-time" data-testid="timeline-card-run" aria-label={t('timeline.card.pickRun', { time, desc })} onClick={go}>
              {time} · {desc}
            </button>
          ) : (
            `${time} · ${desc}`
          )}
        </p>
      );
    });
  } else if (s.kind === 'wait') {
    for (const a of s.asks) facts.push({ text: t('timeline.card.waitAsk', { name: a.name, ago: timeAgo(iso(a.since), now) }) });
    const first = s.asks[0];
    // T-261: at the Lead's message that asked (its id: the contact's newest reply).
    if (first) door = { label: t('timeline.card.openChat'), go: () => openMessenger(first.agentId, { at: first.since, ...(first.id && { id: first.id }) }) };
  } else if (s.execution.kind === 'agent') {
    const who = run.issue?.assignee?.assignmentId === s.execution.ref ? run.issue.assignee.name : null;
    if (who) facts.push({ text: t('timeline.card.handedTo', { name: who }) });
    if (s.by) facts.push({ text: t('timeline.card.handedBy', { name: s.by }) });
    facts.push({ text: t('timeline.card.noEnd') });
  } else {
    const exit = s.execution.exit?.value;
    if (typeof exit === 'number') facts.push({ text: t(exit === 0 ? 'jobs.outcome.done' : 'jobs.outcome.failed') + exitText(exit), bad: exit !== 0 });
    if (run.end === null) facts.push({ text: t('timeline.card.noEnd') });
  }
  // What came next on the same issue (recorded): the mock-up's "→ ... 2차".
  const next = links.find((l) => l.from === run.key && l.kind !== 'spawn');
  const nextRun = next && runs.find((r) => r.key === next.to);
  if (next && nextRun)
    facts.push({
      text:
        next.kind === 'back' && next.status
          ? t('timeline.card.back', { status: t(`tasks.status.${next.status}`), time: at(nextRun.start) })
          : t('timeline.card.next', { time: at(nextRun.start) }),
    });
  if (!doors) door = null;
  const parent = run.issue?.parentId ? taskBoard?.tasks.find((x) => x.id === run.issue!.parentId) : undefined;
  // Under the bar, kept inside the chart (px); the pointer at the bar's middle.
  const mid = (p.bar0 + p.bar1) / 2;
  const left = Math.max(0, Math.min(mid - width * TIMELINE_CARD_POINT_AT, chartW - width));
  return (
    <section
      className="tl-card"
      data-testid="timeline-card"
      data-key={run.key}
      data-state={stateOf(run)}
      aria-label={t('timeline.card.label')}
      ref={self}
      style={{ left, top, width, '--tl-point': `${mid - left}px` } as CSSProperties}
    >
      <header className="tl-card-head">
        <strong className="tl-card-title" data-testid="timeline-card-title">
          {labelOf(run)}
        </strong>
        <span className="tl-card-when" data-testid="timeline-card-when">
          {range}
        </span>
        <button type="button" className="tl-card-x" aria-label={t('common.close')} onClick={onClose}>
          ×
        </button>
      </header>
      {task}
      {facts.map((f, i) => (
        <p key={i} className={f.bad ? 'tl-card-bad' : undefined} data-testid="timeline-card-fact">
          {f.text}
        </p>
      ))}
      {sent}
      {(run.issue || door) && (
        <footer className="tl-card-foot">
          {run.issue && (
            <span className="tl-card-issue" data-testid="timeline-card-issue">
              {t('timeline.card.issue')}: <span className="ui-chip tl-chip">{run.issue.id}</span> {run.issue.title}
              {run.issue.parentId && ` · ${t('tasks.parent', { id: run.issue.parentId })}${parent ? ` ${parent.title}` : ''}`}
            </span>
          )}
          {door && (
            <button type="button" className="tl-door" data-testid="timeline-open-runs" onClick={door.go}>
              {door.label} <PixelIcon name="right" />
            </button>
          )}
        </footer>
      )}
    </section>
  );
}

type TaskState = { kind: 'loading' } | { kind: 'text'; text: string; cut: boolean } | { kind: 'missing' } | { kind: 'error'; text: string };
let taskSeq = 0;

/** T-261: what a sub-agent run was given, asked of the daemon once per card (only with chat on: it is conversation content). */
function useRunTask(execution: string, on: boolean): TaskState {
  const [got, setGot] = useState<TaskState>({ kind: 'loading' });
  useEffect(() => {
    if (!on) return;
    const requestId = `subagent-task-${++taskSeq}`;
    const off = transport.onMessage((m) => {
      if (m.type !== 'subagentTaskResult' || m.requestId !== requestId) return;
      setGot(m.text ? { kind: 'text', text: m.text, cut: !!m.cut } : m.error || m.errorCode ? { kind: 'error', text: serverText(m) } : { kind: 'missing' });
    });
    transport.send({ type: 'subagentTask', requestId, execution });
    return off;
  }, [execution, on]);
  return got;
}

/** 맡긴 일: the task as its spawner wrote it, its first lines and 더 보기 for the rest; or why it is not shown. */
function TaskText({ execution }: { execution: string }) {
  const chat = useAgtyStore().officeSnapshot?.chat === true;
  const task = useRunTask(execution, chat);
  const [open, setOpen] = useState(false);
  let body: ReactNode;
  if (!chat) body = <p className="tl-task-note">{t('timeline.task.chatOff')}</p>;
  else if (task.kind === 'loading') body = <p className="tl-task-note">{t('timeline.task.loading')}</p>;
  else if (task.kind === 'missing') body = <p className="tl-task-note">{t('timeline.task.missing')}</p>;
  else if (task.kind === 'error') body = <p className="tl-task-note">{task.text}</p>;
  else {
    const long = task.cut || task.text.length > TIMELINE_TASK_FOLD_CHARS || task.text.split('\n').length > TIMELINE_TASK_LINES;
    body = (
      <>
        <p className="tl-task-text" data-testid="timeline-card-task-text" data-open={open || undefined} style={{ '--tl-task-lines': TIMELINE_TASK_LINES } as CSSProperties}>
          {task.text}
          {open && task.cut && <span className="tl-task-note"> … {t('timeline.task.cut')}</span>}
        </p>
        {long && (
          <button type="button" className="tl-time tl-task-more" data-testid="timeline-card-task-more" aria-expanded={open} onClick={() => setOpen(!open)}>
            {t(open ? 'timeline.task.fold' : 'timeline.task.more')}
          </button>
        )}
      </>
    );
  }
  return (
    <div className="tl-task" data-testid="timeline-card-task">
      <span className="tl-task-head">{t('timeline.task.head')}</span>
      {body}
    </div>
  );
}

function openRun(panel: 'job' | 'codex', id: string): void {
  showOffice('runs');
  reveal(panel, id);
}

const exitText = (exit: number | null | undefined) => (typeof exit === 'number' ? ` · ${t('tasks.exec.exit', { code: exit })}` : '');

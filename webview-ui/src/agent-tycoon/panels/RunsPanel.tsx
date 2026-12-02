/**
 * The 현황판's 실행 tab, second version (T-207, mock-up board4-runs-desktop): on the left one list of every
 * run (jobs, Codex tasks, sub-agents) by what it is doing now: 실행 중 (measured bars first, then one
 * sentence and the runs nothing measures, as a moving stripe), 오늘 끝남 (the failed first, red, with the
 * line where it stopped), older ones behind 더 보기; on the right the picked run: its bars as its log's tqdm
 * lines print them, live, its numbers, its log, 로그 열기 and 멈추기. The list is built on the 타임라인's
 * model (panels/runsModel.ts on timeline.ts), narrowed by the same project pick. Every word is a fixed
 * template filled with facts, or text stored as it is. A notice (notify/openTarget.ts `reveal`) picks its
 * run. On a phone the list is the page and a tap opens the run's own page (‹ back), as the 개발실's issue
 * view does.
 */
import './runs.css';

import { memo, useEffect, useMemo, useState } from 'react';

import type { AgentAppearance } from '../../components/AgentCard.js';
import { CharacterMugShot } from '../../components/CharacterMugShot.js';
import { Button } from '../../components/ui/Button.js';
import { BOARD_LOOK_FACE_PX, RUNS_ENDED_SHOWN, RUNS_LIST_TICK_MS, RUNS_TICK_MS } from '../../constants.js';
import { t } from '../../i18n/index.js';
import { lookByName } from '../characters/looks.js';
import { useEngineStore } from '../engineStore.js';
import { useGameLooks } from '../game/gameLooks.js';
import { stopCells } from '../game/gameState.js';
import { RunLane, RunPlate } from '../game/JobRun.js';
import { type IconName, PixelIcon } from '../game/parts.js';
import { Icon, type LucideName } from '../icons/Icon.js';
import { modelBadge, modelName } from '../modelBadges.js';
import { AgtyScope, useAgtyStore, virtualAgentId } from '../officeStore.js';
import { CodexFacts } from '../workbench/CodexCards.js';
import { FOCUSED, JobDetails, JobLog, JobStop } from '../workbench/JobsTab.js';
import { workbenchProjects } from '../workbench/workbenchState.js';
import { gpuBadge, jobStatus, MAX_JOB_CARDS, spanText, timesText } from './jobs.js';
import { closeRun, pickRun, setRunsChip, setRunsProject, useNarrow, useRunsPick, useRunsScope } from './runsFilter.js';
import {
  bigElapsed,
  isFailed,
  isLive,
  resultWord,
  type RowView,
  rowView,
  RUN_CHIPS,
  type RunItem,
  runItems,
  runList,
  staleBar,
  starter,
  tookText,
  viewKey,
  waited,
} from './runsModel.js';
import { clockText, hostMidnight, timelineRuns } from './timeline.js';

export function RunsProjectSelect({ projects, shown }: { projects: readonly string[]; shown: string | null }) {
  return (
    <label className="flex items-center gap-4 text-xs min-w-0">
      <span className="shrink-0">{t('workbench.project')}</span>
      <select
        aria-label={t('runs.filter')}
        className="bg-bg border border-border px-4 py-2 text-xs min-w-0 pointer-coarse:min-h-44"
        value={shown ?? ''}
        onChange={(e) => setRunsProject(e.target.value || null)}
      >
        <option value="">{t('runs.all')}</option>
        {projects.map((name) => (
          <option key={name} value={name}>
            {name}
          </option>
        ))}
      </select>
    </label>
  );
}

function useTick(ms: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), ms);
    return () => window.clearInterval(timer);
  }, [ms]);
  return now;
}

const KIND_ICON: Record<'job' | 'codex' | 'subagent', { pixel: IconName; lucide: LucideName }> = {
  job: { pixel: 'case', lucide: 'package' },
  codex: { pixel: 'term', lucide: 'square-terminal' },
  subagent: { pixel: 'person', lucide: 'users' },
};

export function KindIcon({ kind, size = 16 }: { kind: 'job' | 'codex' | 'subagent'; size?: number }) {
  return <Icon name={KIND_ICON[kind].lucide} size={size} pixel={<PixelIcon name={KIND_ICON[kind].pixel} />} />;
}

/** A row's or the head's tile: the worker's face (a sub-agent), else the kind's icon. */
function Tile({ kind, face, tone, live, size }: { kind: 'job' | 'codex' | 'subagent'; face: AgentAppearance | null; tone?: 'job' | 'bad'; live: boolean; size: 'row' | 'end' | 'xl' }) {
  return (
    <span className="run-who" data-size={size}>
      <span className="run-tile" data-tone={tone} data-face={face ? '' : undefined}>
        {face ? <CharacterMugShot palette={face.palette} hueShift={face.hueShift} size={size === 'end' ? BOARD_LOOK_FACE_PX + 8 : BOARD_LOOK_FACE_PX + 16} /> : <KindIcon kind={kind} size={size === 'xl' ? 26 : 20} />}
      </span>
      {live && <i className="run-dot" />}
    </span>
  );
}

const sameLook = (a: AgentAppearance | null, b: AgentAppearance | null) => a?.palette === b?.palette && a?.hueShift === b?.hueShift;

interface RowProps {
  view: RowView;
  sig: string;
  face: AgentAppearance | null;
  runner: AgentAppearance | null;
  picked: boolean;
  walk: boolean;
  /** A phone: a tap opens the run's own page. */
  phone: boolean;
}

/** Equal drawings, equal rows: a new job list re-renders only the rows whose drawing changed (T-207). */
const sameRow = (a: RowProps, b: RowProps): boolean =>
  a.sig === b.sig && a.picked === b.picked && a.walk === b.walk && a.phone === b.phone && sameLook(a.face, b.face) && sameLook(a.runner, b.runner);

const refAttrs = (key: string) =>
  key.startsWith('job:') ? { 'data-job-ref': key.slice(4) } : key.startsWith('codex:') ? { 'data-codex-ref': key.slice(6) } : {};

const RunRow = memo(function RunRow({ view: v, face, runner, picked, walk, phone }: RowProps) {
  const live = v.state === 'running' || v.state === 'wait';
  const failed = v.state === 'failed' || v.state === 'timeout';
  return (
    <li>
      <button
        type="button"
        className={`run-row ${FOCUSED}`}
        data-testid="run-row"
        data-key={v.key}
        data-kind={v.kind}
        data-state={v.state}
        data-measured={v.pct !== null || undefined}
        data-live={live || undefined}
        aria-pressed={picked}
        {...refAttrs(v.key)}
        onClick={() => pickRun(v.key, phone)}
      >
        <Tile kind={v.kind} face={face} tone={failed ? 'bad' : v.kind === 'job' ? 'job' : undefined} live={live} size={live ? 'row' : 'end'} />
        <span className="run-main">
          <span className="run-r1">
            <span className="run-title" data-testid="run-title">
              {v.title}
            </span>
            {v.kind === 'job' && <span className="run-role">{t('timeline.row.job')}</span>}
            {v.issue && <span className="run-id">{v.issue}</span>}
            <span className="run-sp" />
            <span className="run-pj">
              <Icon name="folder" size={11} pixel={null} />
              {v.project ?? t('jobs.outsideProject')}
            </span>
          </span>
          <span className="run-r2" data-testid="run-line" data-line={v.lineKind}>
            {v.model && <span className="run-model">{v.model}</span>}
            {v.lineKind === 'stop' && <Icon name="x" size={13} pixel={null} />}
            <span className="run-ell">{v.line}</span>
          </span>
        </span>
        {live ? (
          <>
            <span className="run-bar">
              <RunLane pct={v.pct} live={v.state === 'running'} look={runner} cart={v.kind === 'codex'} walk={walk} label={t('game.run.track', { name: v.title })} />
              <span className="run-measure" data-testid="run-measure">
                {v.measure}
              </span>
            </span>
            {v.big ? (
              <span className="run-el" data-testid="run-elapsed">
                <b>{v.big.n}</b>
                <small>{v.big.unit}</small>
              </span>
            ) : (
              <span className="run-wait" data-testid="run-wait">
                {v.waitWord}
              </span>
            )}
          </>
        ) : (
          <span className="run-res">
            <span className="run-rs" data-tone={failed ? 'bad' : v.state === 'done' ? 'ok' : undefined} data-testid="run-result">
              {failed ? <Icon name="x" size={14} pixel={null} /> : v.state === 'done' ? <Icon name="check" size={14} pixel={null} /> : null}
              {v.result}
            </span>
            <span className="run-dur">{v.took}</span>
          </span>
        )}
      </button>
    </li>
  );
}, sameRow);

export function RunsPanel() {
  const full = useAgtyStore();
  const engine = useEngineStore().state?.projects;
  const looks = useGameLooks();
  const { projects, shown, names, scope } = useRunsScope();
  const pick = useRunsPick();
  const now = useTick(RUNS_LIST_TICK_MS);
  const narrow = useNarrow();
  const [more, setMore] = useState(false);
  const offset = full.hostInfo?.utcOffsetMin ?? -new Date().getTimezoneOffset();
  const clock = (ms: number) => clockText(ms, offset);

  const snap = scope ? scope(full) : full;
  const items = useMemo(() => {
    const runs = timelineRuns({
      jobs: snap.officeJobs?.jobs ?? [],
      codex: snap.codexTasks?.tasks ?? [],
      subagents: names ? full.subagentRuns.filter((r) => names.includes(r.project)) : full.subagentRuns,
      tasks: snap.taskBoard?.tasks ?? [],
      leads: new Set(workbenchProjects(full.officeSnapshot, engine)),
      now,
    });
    return runItems(runs, { jobs: snap.officeJobs?.jobs ?? [], codex: snap.codexTasks?.tasks ?? [] }, now);
  }, [snap.officeJobs, snap.codexTasks, snap.taskBoard, full.subagentRuns, full.officeSnapshot, names, engine, now]);
  const dayStart = hostMidnight(now, offset);
  const list = runList(items, pick.chip, dayStart);
  const shownItems = [...list.measured, ...list.unmeasured, ...list.ended];
  const picked = items.find((i) => i.key === pick.key) ?? list.measured[0] ?? list.unmeasured[0] ?? list.ended[0] ?? list.earlier[0] ?? null;

  // The runner of a job is the owner of its project's room; a sub-agent runs as itself; Codex rides a terminal tile.
  const lookOf = (item: RunItem): { face: AgentAppearance | null; runner: AgentAppearance | null } => {
    const s = item.source;
    if (s.kind === 'subagent' && s.run.employeeId) {
      const look = lookByName(`emp:${s.run.employeeId}`, full.characterPresets);
      return { face: look, runner: look };
    }
    if (item.kind !== 'job' || !item.project) return { face: null, runner: null };
    const owner = full.officeSnapshot?.orchestrators.find((o) => o.name === item.project);
    const id = owner ? (owner.agentId ?? virtualAgentId(`orch:${owner.name}`)) : null;
    return { face: null, runner: id !== null ? (looks?.getAppearance(id) ?? null) : null };
  };
  const modelOf = (item: RunItem) => {
    const m = item.source.kind === 'codex' ? item.source.task.model : null;
    return m ? (modelName(modelBadge(m), m) ?? m) : null;
  };
  const top = list.measured[0] ?? list.unmeasured.find((i) => i.state === 'running');
  const row = (item: RunItem) => {
    const view = rowView(item, now, clock, modelOf(item));
    const { face, runner } = lookOf(item);
    return <RunRow key={item.key} view={view} sig={viewKey(view)} face={face} runner={runner} picked={!narrow && picked?.key === item.key} walk={item === top} phone={narrow} />;
  };

  const endedShown = list.ended.slice(0, RUNS_ENDED_SHOWN);
  const hidden = [...list.ended.slice(RUNS_ENDED_SHOWN), ...list.earlier];
  const hiddenToday = list.ended.slice(RUNS_ENDED_SHOWN);
  const hiddenEarlier = list.earlier.slice(0, Math.max(0, MAX_JOB_CARDS - hiddenToday.length));
  const cut = hidden.length - hiddenToday.length - hiddenEarlier.length;
  const refs = (prefix: string) =>
    hidden
      .filter((i) => i.key.startsWith(prefix))
      .map((i) => i.key.slice(prefix.length))
      .join(' ');
  const date = new Date(now + offset * 60_000);
  const day = `${String(date.getUTCMonth() + 1).padStart(2, '0')}.${String(date.getUTCDate()).padStart(2, '0')}`;

  const listPane = (
    <section className="run-pane run-list" aria-label={t('runs.list')} data-testid="runs-list">
      <div className="run-filters">
        <span className="run-chips" role="group" aria-label={t('runs.chips')}>
          {RUN_CHIPS.map((c) => (
            <button key={c} type="button" className="run-chip" aria-pressed={pick.chip === c} data-testid="runs-chip" data-chip={c} onClick={() => setRunsChip(c)}>
              {c !== 'all' && <KindIcon kind={c} size={14} />}
              {t(`runs.chip.${c}`)}
              <b>{list.counts[c]}</b>
            </button>
          ))}
        </span>
        <span className="run-sp" />
        <RunsProjectSelect projects={projects} shown={shown} />
        <span className="run-day">
          <Icon name="clock" size={13} pixel={<PixelIcon name="clock" />} />
          {t('runs.today', { date: day })}
        </span>
      </div>
      <div className="run-scroll">
        <h3 className="run-grp" data-testid="runs-live-head">
          <i className="run-dot run-dot-head" />
          {t('runs.live')}
          <span className="run-cnt" data-tone="live">
            {list.running}
          </span>
          {list.waiting > 0 && <span className="run-meta">{t('runs.waiting', { count: list.waiting })}</span>}
          <span className="run-sp" />
          {list.projects.length > 1 && (
            <span className="run-meta" data-testid="runs-per-project">
              {list.projects.map((p) => t('runs.projectCount', { name: p.name ?? t('jobs.outsideProject'), count: p.count })).join(' · ')}
            </span>
          )}
        </h3>
        {list.running + list.waiting === 0 && <p className="run-empty">{t('runs.noneLive')}</p>}
        <ul className="run-rows">{list.measured.map(row)}</ul>
        {list.unmeasured.length > 0 && (
          <p className="run-unk" data-testid="runs-unmeasured-note">
            <span className="run-unk-sw" />
            {t('runs.unmeasured', { count: list.unmeasured.length })}
          </p>
        )}
        <ul className="run-rows">{list.unmeasured.map(row)}</ul>
        <h3 className="run-grp" data-testid="runs-ended-head">
          <Icon name="rotate-ccw" size={17} pixel={<PixelIcon name="clock" />} className="run-ok" />
          {t('runs.ended')}
          <span className="run-cnt">{list.ended.length}</span>
          {/* No last-seen time is kept for runs: the mock-up's "새 N" corner stays empty. */}
        </h3>
        {list.ended.length === 0 && <p className="run-empty">{t('runs.noneEnded')}</p>}
        <ul className="run-rows">{endedShown.map(row)}</ul>
        {hidden.length > 0 && (
          <>
            <button
              type="button"
              className="run-more"
              data-testid="runs-more"
              aria-expanded={more}
              data-job-refs={refs('job:')}
              data-codex-refs={refs('codex:')}
              onClick={() => setMore(!more)}
            >
              <b>{t('runs.moreCount', { count: hidden.length })}</b>
              <span className="run-ell">
                {hidden
                  .slice(0, 2)
                  .map((i) => t('runs.moreItem', { name: i.label ?? t(`timeline.row.${i.kind}`), time: clock(i.end ?? i.start ?? 0) }))
                  .join(' · ')}
              </span>
              <span className="run-sp" />
              {more ? t('runs.less') : t('runs.more')}
              <Icon name={more ? 'chevron-up' : 'chevron-down'} size={14} pixel={more ? '▲' : '▼'} />
            </button>
            {more && (
              <>
                <ul className="run-rows">{hiddenToday.map(row)}</ul>
                {hiddenEarlier.length > 0 && (
                  <>
                    <h4 className="run-sub-grp">{t('runs.earlier')}</h4>
                    <ul className="run-rows">{hiddenEarlier.map(row)}</ul>
                  </>
                )}
                {cut > 0 && <p className="run-empty">{t('temp.more', { count: cut })}</p>}
              </>
            )}
          </>
        )}
      </div>
    </section>
  );

  const detail = picked ? <RunDetail key={picked.key} item={picked} offset={offset} {...lookOf(picked)} model={modelOf(picked)} phone={narrow} /> : null;

  if (narrow && pick.open && picked)
    return (
      <AgtyScope.Provider value={scope}>
        <div className="run-root" data-testid="runs-panel" data-phone>
          <div className="run-back-bar">
            <button type="button" className="run-back" data-testid="runs-back" onClick={closeRun}>
              <Icon name="chevron-left" size={18} pixel="‹" />
              {t('runs.back')}
            </button>
          </div>
          {detail}
        </div>
      </AgtyScope.Provider>
    );
  return (
    <AgtyScope.Provider value={scope}>
      <div className="run-root" data-testid="runs-panel" data-phone={narrow || undefined} data-shown={shownItems.length}>
        {listPane}
        {!narrow && (detail ?? <section className="run-pane run-det run-empty">{t('runs.pickHint')}</section>)}
      </div>
    </AgtyScope.Provider>
  );
}

// ── The picked run ───────────────────────────────────────────

function RunDetail({
  item,
  offset,
  face,
  runner,
  model,
  phone,
}: {
  item: RunItem;
  offset: number;
  face: AgentAppearance | null;
  runner: AgentAppearance | null;
  model: string | null;
  phone: boolean;
}) {
  const now = useTick(RUNS_TICK_MS);
  const [full, setFull] = useState(false);
  const [more, setMore] = useState(false);
  const clock = (ms: number) => clockText(ms, offset);
  const s = item.source;
  const job = s.kind === 'job' ? s.job : null;
  const live = isLive(item);
  const failed = isFailed(item);
  const by = starter(item);
  const big = item.state === 'running' && item.start !== null ? bigElapsed(now - item.start) : null;
  const gpu = job ? gpuBadge(job) : null;
  return (
    <section className="run-pane run-det" aria-label={t('runs.detail')} data-testid="run-detail" data-key={item.key} data-state={item.state}>
      <header className="run-dh">
        <Tile kind={item.kind} face={face} tone={failed ? 'bad' : item.kind === 'job' ? 'job' : undefined} live={false} size="xl" />
        <div className="run-dm">
          <div className="run-d1">
            <span className="run-d-title" data-testid="run-detail-title">
              {item.label ?? t(`timeline.row.${item.kind}`)}
            </span>
            <span className="run-role">{t(`timeline.row.${item.kind}`)}</span>
            {item.issue && <span className="run-role">{item.issue.id}</span>}
            <span className="run-pj">
              <Icon name="folder" size={11} pixel={null} />
              {item.project ?? t('jobs.outsideProject')}
            </span>
            {gpu && (
              <span className="run-pj run-warn" data-testid="job-gpu">
                {gpu}
              </span>
            )}
          </div>
          <div className="run-d2" data-testid="run-detail-who">
            {[by, item.start !== null ? t('runs.startedAt', { time: clock(item.start) }) : item.since !== null ? t('runs.askedAt', { time: clock(item.since) }) : null]
              .filter(Boolean)
              .join(' · ')}
          </div>
        </div>
        {big ? (
          <div className="run-big" data-testid="run-detail-elapsed">
            <i className="run-dot run-dot-head" />
            <b>{big.n}</b>
            <small>{big.unit}</small>
          </div>
        ) : (
          <div className="run-big-res">
            <span className="run-rs" data-tone={failed ? 'bad' : item.state === 'done' ? 'ok' : undefined}>
              {live ? rowView(item, now, clock, model).waitWord : resultWord(item)}
            </span>
            {!live && <span className="run-dur">{tookText(item, clock)}</span>}
          </div>
        )}
      </header>
      <div className="run-sec" data-testid="run-bars">
        <Progress item={item} now={now} runner={runner} onLog={() => setFull(true)} />
        {item.issue && (
          <p className="run-issue" data-testid="run-detail-issue">
            {t('timeline.card.issue')}: <span className="run-role">{item.issue.id}</span> {item.issue.title}
          </p>
        )}
        {s.kind === 'codex' && <CodexFacts task={s.task} now={now} />}
        {s.kind === 'subagent' && <SubagentFacts item={item} clock={clock} />}
        {s.kind === 'execution' && typeof s.execution.exit?.value !== 'number' && <p className="run-src">{t('timeline.card.noEnd')}</p>}
        {job && waited(job) && <p className="run-faint">{timesText(job.created, job.started, now)}</p>}
      </div>
      {job?.id && (
        <div className="run-sec run-sec-log">
          <JobLog job={job} full={full} />
        </div>
      )}
      {job && (
        <footer className="run-acts" data-phone={phone || undefined}>
          {job.id && (
            <Button size="sm" aria-pressed={full} data-testid="run-open-log" onClick={() => setFull(!full)}>
              <Icon name="file-text" size={15} pixel={<PixelIcon name="log" />} />
              {full ? t('runs.closeLog') : t('runs.openLog')}
            </Button>
          )}
          <Button size="sm" aria-expanded={more} data-testid="run-details-toggle" onClick={() => setMore(!more)}>
            {t('panel.details')}
          </Button>
          <span className="run-sp" />
          <JobStop job={job} />
          {more && <JobDetails job={job} />}
        </footer>
      )}
    </section>
  );
}

/** A sub-agent's record as it stands: who handed it over, what of its start and end was seen. */
function SubagentFacts({ item, clock }: { item: RunItem; clock: (ms: number) => string }) {
  if (item.source.kind !== 'subagent') return null;
  const run = item.source.run;
  const facts = [
    run.seen && run.seen !== 'spawn' && item.start !== null && t(run.seen === 'replay' ? 'timeline.card.replay' : 'timeline.card.startUnseen', { time: clock(item.start) }),
    item.state === 'ended' && item.end === null && t('timeline.card.endUnknown'),
    run.spawner && t('timeline.card.spawnedBy', { name: run.spawner }),
    t('timeline.card.noOutcome'),
  ].filter((x): x is string => !!x);
  return (
    <div className="run-facts" data-testid="run-subagent-facts">
      {facts.map((f) => (
        <p key={f}>{f}</p>
      ))}
    </div>
  );
}

/** The picked run's progress: every tqdm bar of a job (the one that changed last large), else what runFill
 *  allows or the stripe; an ended job's bar where it stopped and its end plate; and where the numbers come from. */
function Progress({ item, now, runner, onLog }: { item: RunItem; now: number; runner: AgentAppearance | null; onLog: () => void }) {
  const s = item.source;
  const name = item.label ?? t(`timeline.row.${item.kind}`);
  const label = t('game.run.track', { name });
  if (s.kind === 'job' && !isLive(item)) {
    const kind = jobStatus(s.job, now).kind;
    const failed = kind === 'failed' || kind === 'timeout';
    const stop = failed ? stopCells(s.job, 100) : null;
    return (
      <>
        <RunLane size="big" pct={kind === 'done' ? 100 : stop && s.job.stopPct != null ? stop.lit : null} live={false} tone={kind === 'done' ? 'ok' : failed ? 'bad' : undefined} mark={stop?.mark !== undefined} look={runner} walk={false} label={label} />
        <RunPlate job={s.job} kind={kind} onLog={s.job.id ? onLog : undefined} />
      </>
    );
  }
  if (s.kind === 'job' && item.bar) {
    const i = item.bars.indexOf(item.bar);
    return (
      <>
        <MainBar bar={item.bar} now={now} runner={runner} label={label} />
        {item.bars.map((b, j) => (j === i ? null : <SmallBar key={`${j}-${b.label ?? ''}`} bar={b} now={now} />))}
        <p className="run-src" data-testid="run-source">
          <Icon name="file-text" size={12} pixel={null} />
          {t('runs.src.tqdm')}
        </p>
      </>
    );
  }
  const fill = item.fill;
  const running = item.state === 'running';
  return (
    <>
      <div className="run-tq-h">
        <span className="run-sp" />
        {fill && <span className="run-pct">{t('runs.pct', { pct: Math.floor(fill.pct) })}</span>}
      </div>
      <RunLane size="big" pct={fill ? fill.pct : null} live={running} look={runner} cart={item.kind === 'codex'} walk={running} label={label} />
      <p className="run-src" data-testid="run-source">
        <Icon name="file-text" size={12} pixel={null} />
        {item.kind === 'job' ? t(`game.run.${fill?.source ?? 'none'}`) : t('runs.src.agent')}
      </p>
    </>
  );
}

function MainBar({ bar, now, runner, label }: { bar: NonNullable<RunItem['bar']>; now: number; runner: AgentAppearance | null; label: string }) {
  const stale = staleBar(bar, now);
  const stats = [
    bar.elapsed && { v: bar.elapsed, w: t('runs.stat.elapsed') },
    bar.eta && { v: bar.eta, w: t('runs.stat.left') },
    bar.rate && { v: bar.rate, w: '' },
  ].filter((x): x is { v: string; w: string } => !!x);
  return (
    <div className="run-tq" data-testid="run-main-bar" data-label={bar.label ?? ''} data-stale={stale || undefined}>
      <div className="run-tq-h">
        {bar.label && <span className="run-mono">{bar.label}</span>}
        {bar.count && (
          <span className="run-muted" data-testid="run-main-count">
            {bar.count}
          </span>
        )}
        {stale && <StaleNote bar={bar} now={now} />}
        <span className="run-sp" />
        <span className="run-pct" data-testid="run-main-pct">
          {t('runs.pct', { pct: Math.floor(bar.pct) })}
        </span>
      </div>
      <RunLane size="big" pct={bar.pct} live={!stale} tone={stale ? 'quiet' : undefined} look={runner} walk label={label} />
      {(stats.length > 0 || bar.postfix) && (
        <div className="run-stats" data-testid="run-main-stats">
          {stats.map((x) => (
            <span key={x.w || 'rate'}>
              <b>{x.v}</b> {x.w}
            </span>
          ))}
          {bar.postfix && (
            <span className="run-postfix">
              <b>{bar.postfix}</b>
            </span>
          )}
        </div>
      )}
    </div>
  );
}

function StaleNote({ bar, now }: { bar: NonNullable<RunItem['bar']>; now: number }) {
  const at = bar.at ? Date.parse(bar.at) : NaN;
  return <span className="run-faint">{Number.isFinite(at) ? t('runs.bar.stale', { duration: spanText(now - at) }) : t('runs.bar.staleUnknown')}</span>;
}

function SmallBar({ bar, now }: { bar: NonNullable<RunItem['bar']>; now: number }) {
  const stale = staleBar(bar, now);
  return (
    <div className="run-tq run-tq-small" data-testid="run-bar" data-label={bar.label ?? ''} data-stale={stale || undefined}>
      <div className="run-tq-h">
        {bar.label && <span className="run-mono">{bar.label}</span>}
        {stale && <StaleNote bar={bar} now={now} />}
        <span className="run-sp" />
        <span className="run-muted">{bar.count ?? t('runs.pct', { pct: Math.floor(bar.pct) })}</span>
      </div>
      <RunLane size="small" pct={bar.pct} live={false} tone={stale ? 'quiet' : undefined} walk={false} label={bar.label ?? ''} />
    </div>
  );
}

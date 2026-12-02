/**
 * The 프로젝트 tab's 지금 상황 (T-213, on SPT-P3-OVERVIEW): "how is this project, and what moves?" in three
 * blocks, each number once. The five lines (ResumeLines.tsx) on top; 열린 이슈 (how many are open, one bar
 * by status in the board's colours, each count opening the 이슈 sub-tab at its column, a zero no button,
 * and 지난 7일 끝남) beside 지금 움직이는 것 (this project's running runs as the 실행 tab draws them; a row
 * opens that tab with the run picked). Behind one fold, closed at first, the rest of the old cockpit as it
 * was: 요구사항 and 확인할 것 (tracking on), 진행 중 이슈 with their evidence lights, 최근 본 요구사항,
 * 최근 근거 and the 명세 추적 card. Light on purpose (it is the default tab): no graph code, the summary and
 * recent requests, plus one `…/task/:id` per Task shown while tracking is on; never polled.
 */
import '../../i18n/specStrings.js';
import './overview.css';
import '../panels/dashboard.css';

import { type ReactNode, useState } from 'react';

import type { TraceRecent, TraceRecentReq, TraceTaskReqs } from '../../../../core/src/agent-tycoon/spec/trace.js';
import type { BoardTask } from '../../../../core/src/messages.js';
import { SPEC_LIST_SHOWN, SPEC_OVERVIEW_REFETCH_MS } from '../../constants.js';
import { t } from '../../i18n/index.js';
import { timeAgo } from '../format.js';
import { openRunsOf } from '../game/openJobs.js';
import { DataText, HudCounter, type IconName, Led, LedLegend, PixelIcon, SegBar } from '../game/parts.js';
import { Icon } from '../icons/Icon.js';
import { useAgtyStore } from '../officeStore.js';
import { useRunLooks } from '../panels/runLooks.js';
import { rowView, type RunItem, runList, viewKey } from '../panels/runsModel.js';
import { RunRow } from '../panels/RunsPanel.js';
import { clockText } from '../panels/timeline.js';
import { openTab, setWorkbenchTab, useNow } from '../workbench/workbenchStore.js';
import { WeekPanel } from './GameScore.js';
import { openIssues, questLights, readViewed, type TaskColumn, taskCounts } from './overviewModel.js';
import { ResumeLines } from './ResumeLines.js';
import { SpecCard, type Summary, useSpec } from './SpecTabs.js';
import { AXIS_TEXT } from './traceModel.js';

const OPEN = ['doing', 'review', 'blocked'] as const;
const AXES = ['integration', 'test', 'deploy'] as const;
const ACC = ['validate', 'none', 'rejected'] as const; // 수락 is the HI-SCORE, once
const STATUS_ICON: Record<TaskColumn, IconName> = { todo: 'board', doing: 'gear', review: 'lens', blocked: 'stop', done: 'check' };
const ACC_ICON: Record<(typeof ACC)[number], IconName> = { validate: 'lens', none: 'clock', rejected: 'stop' };

const toReqs = (key: string) => openTab('reqs', key);

/** A number in the data face that opens its list; '—' (not a button) when the daemon does not count it yet. */
function Num({ n, onClick, id, children, className = '' }: { n: number | undefined; onClick: () => void; id: string; children?: ReactNode; className?: string }) {
  if (n === undefined)
    return (
      <span className={`ov-num ${className}`} data-testid={`ov-${id}`} data-zero>
        {children} —
      </span>
    );
  return (
    <button type="button" className={`ov-num ${className}`} onClick={onClick} data-testid={`ov-${id}`} data-count={n} data-zero={!n || undefined}>
      {children}
      <span className="ov-d">{n}</span>
    </button>
  );
}

function Panel({ icon, title, id, count, children }: { icon: IconName; title: string; id: string; count?: number; children: ReactNode }) {
  return (
    <section className="ov-panel" data-testid={`ov-${id}`}>
      <h3>
        <PixelIcon name={icon} />
        {title}
        {count !== undefined && <span className="ov-cnt ov-d">{count}</span>}
      </h3>
      {children}
    </section>
  );
}

/** A requirement chip: opens its detail; an observed one carries the '관측' tag. */
function Chip({ r }: { r: TraceRecentReq }) {
  return (
    <button type="button" className="ov-chip" onClick={() => toReqs(`item:${r.uid}`)} data-testid="ov-chip" data-uid={r.uid} data-status={r.status}>
      {r.label}
      {r.status === 'observed' && <span className="ov-tag">{t('spec.link.observed')}</span>}
    </button>
  );
}

/** One 진행 중 작업 row, quest-like: id, requirement, title, status, owner; its four lights; why a light is half. */
function Quest({ task, link }: { task: BoardTask; link?: TraceTaskReqs }) {
  const edge = link?.edges.find((e) => e.status === 'confirmed') ?? link?.edges.find((e) => e.status === 'observed');
  const node = edge && link?.nodes.find((n) => n.id === (edge.from === task.id ? edge.to : edge.from));
  const lights = questLights(task, node?.state?.evidence);
  return (
    <li className="ov-quest" data-testid="ov-task" data-id={task.id} data-status={task.status}>
      <p className="ov-quest-head">
        <span className="ov-d">{task.id}</span>
        {node && edge && <Chip r={{ uid: node.id, label: node.label, status: edge.status === 'confirmed' ? 'confirmed' : 'observed' }} />}
        <span className="ov-quest-title">{task.title}</span>
        <span className="ov-state">
          <PixelIcon name={STATUS_ICON[task.status as TaskColumn] ?? 'gear'} />
          {t(`tasks.status.${task.status}`)}
        </span>
        {task.assignee && (
          <span className="ov-muted">
            {t('game.ov.assignee')} <span className="ov-dp">{task.assignee.name}</span>
          </span>
        )}
      </p>
      <p className="ov-evbar">
        {lights.map((l) => (
          <span key={l.axis} data-axis={l.axis}>
            <Led state={l.led} reason={l.why} />
            {t(AXIS_TEXT[l.axis])}
          </span>
        ))}
      </p>
      {lights
        .filter((l) => l.led === 'half')
        .map((l) => (
          <p key={l.axis} className="ov-why" data-testid="ov-why" data-axis={l.axis}>
            <Led state="half" reason={l.why} />
            <span>
              <b>
                {t('game.ov.reportedOnly', { axis: t(AXIS_TEXT[l.axis]) })}
                {l.why && ':'}
              </b>
              {l.why && (
                <>
                  {' '}
                  <DataText text={l.why} />
                </>
              )}
            </span>
          </p>
        ))}
    </li>
  );
}
/** A Quest with its requirement (`…/task/:id`, tracking on only). */
function TrackedQuest({ project, task }: { project: string; task: BoardTask }) {
  const { data } = useSpec<TraceTaskReqs>(project, `task/${encodeURIComponent(task.id)}`, SPEC_OVERVIEW_REFETCH_MS);
  return <Quest task={task} link={data?.enabled ? data : undefined} />;
}

/** 열린 이슈: the open count large, one bar by status, the four counts as its legend (each opens its column). */
function OpenIssues({ counts }: { counts: ReturnType<typeof taskCounts> }) {
  const o = openIssues(counts);
  return (
    <section className="run-pane pj-block" data-testid="project-issues" data-open={o.open}>
      <h3 className="run-grp">
        <Icon name="clipboard-list" size={17} pixel={<PixelIcon name="board" />} />
        {t('project.issues.title')}
        <span className="run-sp" />
        <button type="button" className="sm-link" data-testid="project-issues-open" onClick={() => setWorkbenchTab('tasks')}>
          {t('project.issues.open')} <PixelIcon name="right" />
        </button>
      </h3>
      <div className="pj-sec">
        <b className="pj-big" data-testid="project-open">
          {o.open}
        </b>
        <span className="pj-bar" aria-hidden="true">
          {o.parts.map((p) => p.count > 0 && <i key={p.status} data-status={p.status} style={{ flexGrow: p.count }} />)}
        </span>
        <ul className="pj-legend">
          {o.parts.map((p) => {
            const body = (
              <>
                <i className="pj-sw" data-status={p.status} />
                {t(`tasks.status.${p.status}`)}
                <b>{p.count}</b>
              </>
            );
            const attrs = { 'data-testid': 'project-count', 'data-status': p.status, 'data-count': p.count } as const;
            const target = p.target;
            return (
              <li key={p.status}>
                {target ? (
                  <button type="button" className="pj-count" {...attrs} onClick={() => openTab('tasks', target)}>
                    {body}
                  </button>
                ) : (
                  <span className="pj-count" data-zero {...attrs}>
                    {body}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
        {counts.doneWeek > 0 && (
          <p className="pj-week" data-testid="project-done-week" data-count={counts.doneWeek}>
            {t('project.issues.doneWeek', { count: counts.doneWeek })}
          </p>
        )}
      </div>
    </section>
  );
}

/** 지금 움직이는 것: this project's running runs, the 실행 tab's own rows in its order; a row opens that tab on it. */
function MovingNow({ project, live, phone, now }: { project: string; live: readonly RunItem[]; phone: boolean; now: number }) {
  const { lookOf, modelOf } = useRunLooks();
  const offset = useAgtyStore().hostInfo?.utcOffsetMin ?? -new Date().getTimezoneOffset();
  const list = runList(live, 'all', 0);
  const items = [...list.measured, ...list.unmeasured];
  return (
    <section className="run-pane pj-block" data-testid="project-moving" data-count={items.length}>
      <h3 className="run-grp">
        <i className="run-dot run-dot-head" />
        {t('project.moving.title')}
        {items.length > 0 && (
          <span className="run-cnt" data-tone="live">
            {items.length}
          </span>
        )}
        <span className="run-sp" />
        <button type="button" className="sm-link" data-testid="project-moving-open" onClick={() => openRunsOf(project)}>
          {t('project.moving.open')} <PixelIcon name="right" />
        </button>
      </h3>
      {items.length === 0 ? (
        <p className="run-empty pj-idle">{t('timeline.say.idle')}</p>
      ) : (
        <ul className="run-rows">
          {items.map((item, i) => {
            const view = rowView(item, now, (ms) => clockText(ms, offset), modelOf(item));
            const { face, runner } = lookOf(item);
            return <RunRow key={item.key} view={view} sig={viewKey(view)} face={face} runner={runner} picked={false} walk={i === 0} phone={phone} away={project} />;
          })}
        </ul>
      )}
    </section>
  );
}

export function Overview({ project, live, phone }: { project: string; live: readonly RunItem[]; phone: boolean }) {
  const { taskBoard } = useAgtyStore();
  const now = useNow();
  const { data: s, error } = useSpec<Summary>(project, 'summary', SPEC_OVERVIEW_REFETCH_MS);
  const { data: recent } = useSpec<TraceRecent>(project, 'recent', SPEC_OVERVIEW_REFETCH_MS);
  const [viewed] = useState(() => readViewed(project));
  const tasks = (taskBoard?.tasks ?? []).filter((x) => x.project === project);
  const c = taskCounts(tasks, project, now);
  const on = !!s?.enabled && !s.corrupt;
  const working = tasks.filter((x) => (OPEN as readonly string[]).includes(x.status));
  const shown = working.slice(0, SPEC_LIST_SHOWN * 2);
  return (
    <div className="ov" data-testid="spec-cockpit" data-enabled={on}>
      {/* 지금 상황 first (owner 11-06 18:10: the 프로젝트 tab opens on how the project goes). */}
      <ResumeLines project={project} />
      <div className="pj-blocks">
        <OpenIssues counts={c} />
        <MovingNow project={project} live={live} phone={phone} now={now} />
      </div>
      <details className="sb-fold pj-fold" data-testid="project-fold">
        <summary>
          <PixelIcon name="scroll" className="sb-head-icon" />
          {t('project.fold')}
        </summary>
        <div className="pj-fold-body">
          {on && (
            <div className="ov-cols">
              <Panel icon="scroll" title={t('spec.tab.reqs')} id="col-reqs">
                <div className="ov-lrow">
                  <span className="ov-muted">{t('spec.reqs.colAcceptance')}</span>
                  <div className="ov-tiles ov-t3">
                    {ACC.map((a) => (
                      <HudCounter key={a} icon={ACC_ICON[a]} label={t(`spec.acc.${a}`)} value={s.acceptance?.[a]} onClick={() => toReqs(`acc:${a}`)} testId={`ov-acc-${a}`} />
                    ))}
                  </div>
                </div>
                <div className="ov-lrow">
                  <span className="ov-muted">{t('spec.reqs.colEvidence')}</span>
                  <div className="ov-tiles ov-t3">
                    {AXES.map((a) => (
                      <div key={a} className="game-hud">
                        <span className="game-hud-k">{t(AXIS_TEXT[a])}</span>
                        <span className="ov-pairs">
                          <Num id={`ev-${a}`} n={s.evidence?.[a]} onClick={() => toReqs(`show:ev:${a}`)} className="ov-pair">
                            <Led state="on" />
                          </Num>
                          <Num id={`evr-${a}`} n={s.evidenceReported?.[a]} onClick={() => toReqs(`show:evr:${a}`)} className="ov-pair">
                            <Led state="half" />
                          </Num>
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
                <div className="ov-meter">
                  <span className="ov-muted ov-meter-k">{t('spec.reqs.colWork')}</span>
                  <span>{t('spec.overview.linked')}</span>
                  <SegBar value={s.work?.linked ?? 0} max={s.work?.total ?? 0} label={t('game.ov.linkedBar', { count: s.work?.linked ?? 0, total: s.work?.total ?? 0 })} />
                  <span className="ov-pair">
                    <Num id="work-linked" n={s.work?.linked} onClick={() => toReqs('show:linked')} />
                    <Num id="work-total" n={s.work?.total} onClick={() => toReqs('all')} className="ov-of">
                      /
                    </Num>
                  </span>
                  <Num id="observed" n={s.observedOnly} onClick={() => toReqs('show:observed')} className="ov-muted">
                    {t('spec.overview.show.observed')}{' '}
                  </Num>
                </div>
                {s.week && <WeekPanel week={s.week} />}
              </Panel>
              <Panel icon="eye" title={t('spec.overview.check')} id="col-check">
                <ul className="ov-list">
                  {(
                    [
                      ['review', t('spec.fresh.review'), s.reviewNeeded, () => toReqs('show:review')],
                      ['missing', t('spec.fresh.missing'), s.missing, () => toReqs('show:missing')],
                      ['unlinked', t('spec.overview.unlinked'), s.unlinked, () => toReqs('show:unlinked')],
                      ['newdocs', t('spec.overview.newDocs'), s.newDocs, () => toReqs('sheet')],
                      ['same', t('spec.fresh.unresolved'), s.questions, () => toReqs('check')],
                    ] as const
                  ).map(([id, label, n, go]) => (
                    <li key={id}>
                      <Num id={`check-${id}`} n={n} onClick={go} className="ov-leader">
                        <span>{label}</span>
                        <span className="ov-dots" />
                      </Num>
                      <PixelIcon name="play" className="ov-muted" />
                    </li>
                  ))}
                </ul>
              </Panel>
            </div>
          )}

          <div className="ov-lower">
            <div className="ov-stack">
              <Panel icon="gear" title={t('spec.overview.inProgress')} id="working" count={working.length}>
                {!working.length && <p className="ov-muted">{t('spec.noTasks')}</p>}
                <ul className="ov-quests">{shown.map((x) => (on ? <TrackedQuest key={x.id} project={project} task={x} /> : <Quest key={x.id} task={x} />))}</ul>
                <LedLegend />
              </Panel>
              {on && (
                <Panel icon="star" title={t('spec.overview.viewed')} id="viewed">
                  {!viewed.length && <p className="ov-muted">{t('spec.overview.noViewed')}</p>}
                  <p className="ov-viewed">
                    {viewed.map((v) => (
                      <button key={v.uid} type="button" className="ov-chip" data-status="observed" onClick={() => openTab('reqs', `item:${v.uid}`)} data-testid="ov-viewed" data-uid={v.uid}>
                        {v.label}
                      </button>
                    ))}
                  </p>
                </Panel>
              )}
            </div>
            <Panel icon="flag" title={t('spec.overview.evidence')} id="recent">
              <h4 className="ov-sub">
                {t('spec.commits')}
                {s?.git.branch && (
                  <>
                    {' · '}
                    <span className="ov-dp">{s.git.branch}</span>
                  </>
                )}
              </h4>
              {recent && !recent.commits.length && <p className="ov-muted">{t('spec.noCommits')}</p>}
              <ul className="ov-ev ov-ev-scroll">
                {recent?.commits.map((x) => (
                  <li key={x.sha} data-testid="ov-commit" data-sha={x.sha}>
                    <Led state="on" />
                    <span className="ov-d">{x.sha.slice(0, 8)}</span>
                    <span className="ov-s ov-dp">{x.subject}</span>
                    <span className="ov-tail">
                      <span className="ov-chips">
                        {x.reqs.map((r) => (
                          <Chip key={r.uid} r={r} />
                        ))}
                      </span>
                      <span className="ov-at">
                        <DataText text={timeAgo(x.at, now)} />
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
              <h4 className="ov-sub">{t('spec.jobs')}</h4>
              {recent && !recent.jobs.length && <p className="ov-muted">{t('spec.noJobs')}</p>}
              <ul className="ov-ev">
                {recent?.jobs.map((j) => (
                  <li key={j.id} data-testid="ov-job" data-id={j.id} data-exit={j.exit ?? ''}>
                    <Led state={j.exit !== 0 ? 'off' : j.reported ? 'half' : 'on'} reason={j.reported ? t('game.why.jobDeploy') : undefined} />
                    <span className="ov-d">{t('spec.exit', { code: j.exit ?? '?' })}</span>
                    <span className="ov-s ov-dp">{j.desc}</span>
                    <span className="ov-tail">
                      <span className="ov-chips">
                        {j.reqs.map((r) => (
                          <Chip key={r.uid} r={r} />
                        ))}
                      </span>
                      <span className="ov-at">
                        <DataText text={timeAgo(j.at, now)} />
                      </span>
                    </span>
                    {j.reported && (
                      <span className="ov-wy">
                        {t('game.ov.reportedOnly', { axis: t('spec.ev.deploy') })}: <DataText text={t('game.why.jobDeploy')} />
                      </span>
                    )}
                  </li>
                ))}
              </ul>
              <h4 className="ov-sub">{t('spec.overview.merges')}</h4>
              {recent && !recent.merges.length && <p className="ov-muted">{t('spec.overview.noMerges')}</p>}
              <ul className="ov-merges">
                {recent?.merges.map((m, i) => (
                  <li key={`${m.at}:${i}`} data-testid="ov-merge" data-ok={m.ok}>
                    {m.ok ? '✔' : '✖'} {t('spec.overview.merge', { task: m.task ?? m.branch ?? '?', target: m.target })}
                    {m.sha && <span className="ov-dp"> {m.sha.slice(0, 8)}</span>}
                    <span className="ov-muted"> · {timeAgo(m.at, now)}</span>
                    {m.error && <span className="ov-muted ov-block">{m.error}</span>}
                  </li>
                ))}
              </ul>
            </Panel>
          </div>

          {error && (
            <p className="text-red-400" role="alert">
              {error}
            </p>
          )}
          {s && <SpecCard project={project} summary={s} onOpenDocs={() => toReqs('sheet')} onOpenReqs={() => toReqs('all')} />}
        </div>
      </details>
    </div>
  );
}

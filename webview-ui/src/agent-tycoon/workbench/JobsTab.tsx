/**
 * The 프로젝트 tab's 이슈 (the task board), and a job's log viewer, 멈추기 and 자세히, which the 현황판's
 * own 실행 tab shows for the picked job (panels/RunsPanel.tsx, T-207; owner 11-06 18:24: no 이슈 | 실행
 * toggle any more).
 */
import { useEffect, useRef, useState } from 'react';

import type { OfficeJob } from '../../../../core/src/messages.js';
import { Button } from '../../components/ui/Button.js';
import { RUNS_LOG_LINES } from '../../constants.js';
import { t } from '../../i18n/index.js';
import { transport } from '../../transport/index.js';
import { PixelIcon } from '../game/parts.js';
import { Icon } from '../icons/Icon.js';
import { jobPollLog, jobRequest, useJobStore } from '../jobStore.js';
import { useAgtyStore } from '../officeStore.js';
import { serverLine } from '../serverText.js';
import { TaskBoardView } from '../taskboard/TaskBoard.js';

function useNow() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

const muted = 'text-text-muted text-xs';
/** A card a notice just opened (data-focused, notify/openTarget.ts). */
export const FOCUSED = 'data-[focused=true]:outline-2 data-[focused=true]:outline-accent';

const LOG_POLL_MS = 3_000;

/** A job's key for a notice (T-0043): the engine's id, or `pid:<n>` (office's events' `ref`). */
const jobRef = (job: OfficeJob) => job.id ?? `pid:${job.pid}`;

/**
 * T-207: the picked job's log, read now and every few seconds while it runs and this is shown (jobPollLog):
 * the log's own last lines (a tqdm line as the terminal last showed it, never redrawn), or the readable
 * digest. `full` (로그 열기): the whole read, from its start, in a taller box.
 */
export function JobLog({ job, full }: { job: OfficeJob; full: boolean }) {
  const { officeReadOnly } = useAgtyStore();
  const { logs } = useJobStore();
  const [raw, setRaw] = useState(true);
  const ref = jobRef(job);
  const running = !job.ended;
  const box = useRef<HTMLPreElement>(null);
  useEffect(() => {
    if (!officeReadOnly) return jobPollLog(transport, ref, running, LOG_POLL_MS);
  }, [officeReadOnly, running, ref]);
  const log = logs[ref];
  const lines = log?.text.split('\n') ?? [];
  const text = full ? log?.text : lines.slice(-RUNS_LOG_LINES).join('\n');
  // The last line in view as the log grows, as a terminal does (the full view opens at its start).
  useEffect(() => {
    if (!full && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [text, full, raw]);
  if (officeReadOnly) return null;
  return (
    <div className="run-log" data-full={full || undefined}>
      <div className="run-log-head">
        <PixelIcon name="log" />
        <b>{t('panel.log')}</b>
        <span className="run-faint">{full ? t('runs.log.all') : t('runs.log.tail')}</span>
        <Button size="sm" className="ml-auto" onClick={() => setRaw(!raw)}>
          {raw ? t('panel.readableLog') : t('panel.rawLog')}
        </Button>
      </div>
      {raw ? (
        <pre ref={box} className="run-log-box" data-testid="job-raw" data-selectable="always">
          {log ? `${log.truncated && full ? '…\n' : ''}${text}` : t('panel.reading')}
        </pre>
      ) : (
        <div className="run-log-box" data-testid="job-digest">
          {!log && t('panel.reading')}
          {log?.digest?.steps.map((step, i) => (
            <p key={`${i}-${step.name}`} className={step.state === 'failed' ? 'text-red-400' : undefined}>
              {step.state === 'done' ? '✓' : step.state === 'failed' ? '✗' : step.state === 'running' ? '…' : '·'} {serverLine(step.name)}
            </p>
          ))}
          {log?.digest?.lines.map((line, i) => (
            <p key={i} className={`break-all ${line.error ? 'text-red-400' : muted}`}>
              {line.text}
            </p>
          ))}
        </div>
      )}
      {full && <p className={muted}>{t('panel.logHelp')}</p>}
    </div>
  );
}

/** 멈추기 with its question, for an engine job that still runs and a connection that may change things. */
export function JobStop({ job }: { job: OfficeJob }) {
  const { officeSnapshot: officeState, officeReadOnly } = useAgtyStore();
  const { stopping, errors } = useJobStore();
  const [asking, setAsking] = useState(false);
  const ref = jobRef(job);
  const canStop = !!job.id && officeState?.readOnly === false && !officeReadOnly && !job.ended;
  return (
    <>
      {canStop && !asking && (
        <Button size="sm" disabled={!!stopping[ref]} onClick={() => setAsking(true)}>
          <Icon name="circle-stop" size={15} pixel={<PixelIcon name="stop" />} />
          {stopping[ref] ? t('panel.stopping') : t('panel.stop')}
        </Button>
      )}
      {asking && (
        <span className="flex flex-wrap items-center gap-8 text-xs" role="alertdialog">
          {t('panel.stopQuestion')}
          <Button
            size="sm"
            className="text-red-400"
            onClick={() => {
              setAsking(false);
              jobRequest((m) => transport.send(m), 'stop', ref);
            }}
          >
            {t('panel.stop')}
          </Button>
          <Button size="sm" onClick={() => setAsking(false)}>
            {t('common.cancel')}
          </Button>
        </span>
      )}
      {errors[ref] && <p className="text-xs text-red-400 basis-full">{errors[ref]}</p>}
    </>
  );
}

/** 자세히, unfolded: the command, the PID, the exit code and the log's path. Mounted only while asked for. */
export function JobDetails({ job }: { job: OfficeJob }) {
  const { logs } = useJobStore();
  const ref = jobRef(job);
  const log = logs[ref];
  useEffect(() => {
    if (!log) jobRequest((m) => transport.send(m), 'log', ref);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per unfold: the path does not change
  }, [ref]);
  return (
    <div className="text-xs space-y-2 break-all text-text-muted run-details" data-testid="job-details">
      <p>
        {t('panel.command')} {job.cmd}
      </p>
      <p>PID {job.pid}</p>
      <p>
        {t('panel.exitCode')} {job.exit ?? t('panel.none')}
      </p>
      <p>
        {t('panel.log')} {log?.path ?? t('panel.reading')}
      </p>
    </div>
  );
}

/** DEV-BOARD: the 이슈 tab's board. */
export function JobsTab() {
  const now = useNow();
  return (
    <div className="space-y-8 min-w-0">
      <TaskBoardView now={now} />
    </div>
  );
}

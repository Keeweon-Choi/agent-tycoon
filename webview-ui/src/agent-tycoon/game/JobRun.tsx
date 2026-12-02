/**
 * GAME-UI-1 G3, 06 (specs/ui-mock-1103/ideas/agents/06-job-run), T-207: a run's progress as a bar with its
 * worker running along it to a flag. The fill is honest (runsModel: a tqdm bar in the log, or
 * gameState.runFill's median of the last five successful runs); with nothing measured nothing fills, the
 * bar is a moving stripe and the runner jogs in place at its start. It walks (8 fps) only while game motion
 * is on, its caller lets it (the list's top running row, the picked run) and it is on screen. A new value
 * slides in by a CSS width transition (--ui-fill-ms), no timer. The end: CLEAR · exit 0 and three coins once
 * (0.8 s), or GAME OVER · exit N with 로그, the bar filled to where it stopped (gameState.stopCells' basis,
 * the server's stopPct) with that place marked red, and the log line that says why (the server's stopLine).
 */
import { type CSSProperties, type RefObject, useEffect, useRef, useState } from 'react';

import type { OfficeJob } from '../../../../core/src/messages.js';
import type { AgentAppearance } from '../../components/AgentCard.js';
import { Button } from '../../components/ui/Button.js';
import { GAME_RUN_FIGURE_ZOOM, GAME_RUN_WALK_MS } from '../../constants.js';
import { t } from '../../i18n/index.js';
import { Direction } from '../../office/types.js';
import type { JobKind } from '../panels/jobs.js';
import { GameFigure } from './GameFigure.js';
import { useChangeKey } from './gameLooks.js';
import { useGameMotion } from './gameMotion.js';
import { PixelIcon } from './parts.js';

/** True while `ref` is on screen and the page is visible (no timer runs otherwise). */
function useOnScreen(ref: RefObject<HTMLElement | null>, enabled: boolean): boolean {
  const [seen, setSeen] = useState(false);
  const [visible, setVisible] = useState(() => typeof document === 'undefined' || !document.hidden);
  useEffect(() => {
    const el = ref.current;
    if (!enabled || !el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(([e]) => setSeen(e.isIntersecting));
    io.observe(el);
    const onVis = () => setVisible(!document.hidden);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      io.disconnect();
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [ref, enabled]);
  return enabled && seen && visible;
}

/**
 * One run's bar. `pct` null: nothing measured (the stripe while `live`, an empty bar after). `mark`: a failed
 * run stopped there (red). `cart`: no figure (a Codex run rides a terminal tile).
 */
export function RunLane({
  pct,
  live,
  tone,
  mark = false,
  look,
  cart = false,
  walk,
  size = 'row',
  label,
}: {
  pct: number | null;
  live: boolean;
  tone?: 'ok' | 'bad' | 'quiet';
  mark?: boolean;
  look?: AgentAppearance | null;
  cart?: boolean;
  walk: boolean;
  size?: 'row' | 'big' | 'small';
  label: string;
}) {
  const motion = useGameMotion();
  const track = useRef<HTMLDivElement>(null);
  const moving = useOnScreen(track, live && walk && motion && (!!look || cart));
  const [step, setStep] = useState(0);
  useEffect(() => {
    if (!moving) return;
    const timer = window.setInterval(() => setStep((n) => n + 1), GAME_RUN_WALK_MS);
    return () => window.clearInterval(timer);
  }, [moving]);
  const p = pct === null ? 0 : Math.max(0, Math.min(100, pct));
  const stripe = pct === null && live;
  const rider = size !== 'small' && (look || cart);
  return (
    <div
      ref={track}
      className="run-lane"
      data-size={size}
      data-stripe={stripe || undefined}
      data-tone={tone}
      data-walking={moving || undefined}
      data-testid="run-lane"
      data-fill={pct === null ? undefined : Math.floor(p)}
      style={{ '--p': p / 100 } as CSSProperties}
    >
      {size !== 'small' && (
        <span className="run-lane-goal" aria-hidden="true">
          <PixelIcon name="flag" />
        </span>
      )}
      {rider && (
        <span className="run-lane-rider" data-testid="job-runner" aria-hidden="true">
          {look ? (
            <GameFigure look={look} zoom={GAME_RUN_FIGURE_ZOOM} dir={live ? Direction.RIGHT : Direction.DOWN} step={moving ? step : undefined} />
          ) : (
            <span className="run-lane-cart">
              <PixelIcon name="term" />
            </span>
          )}
        </span>
      )}
      <span
        className="run-lane-bar"
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct === null ? undefined : Math.floor(p)}
      >
        <i className="run-lane-fill" />
        {mark && <b className="run-lane-mark" data-testid="run-lane-mark" />}
      </span>
    </div>
  );
}

const COINS = [0, 1, 2];

/** The end of a job: CLEAR · exit 0 and its coins, or GAME OVER · exit N with 로그 and the line it stopped at. */
export function RunPlate({ job, kind, onLog }: { job: OfficeJob; kind: JobKind; onLog?: () => void }) {
  const motion = useGameMotion();
  const ended = useChangeKey(kind, (a, b) => a === 'running' && b !== 'running');
  const failed = kind === 'failed' || kind === 'timeout';
  if (kind !== 'done' && !failed) return null;
  return (
    <div className="game-run" data-kind={kind}>
      {kind === 'done' && (
        <div key={ended} className="game-run-plate" data-ok="" data-pop={ended ? '' : undefined} data-testid="job-plate">
          <PixelIcon name="trophy" />
          <span className="game-run-big">{t('game.run.clear')}</span>
          {ended > 0 && motion && (
            <span key={ended} className="game-run-coins" aria-hidden="true">
              {COINS.map((i) => (
                <span key={i} className="game-coin" data-coin={i}>
                  <PixelIcon name="coin" />
                </span>
              ))}
            </span>
          )}
        </div>
      )}
      {failed && (
        <div key={ended} className="game-run-plate" data-bad="" data-pop={ended ? '' : undefined} data-testid="job-plate">
          <span className="game-run-big">{job.exit == null ? t('game.run.overNoCode') : t('game.run.over', { code: job.exit })}</span>
          {onLog && (
            <Button size="sm" className="ml-auto" onClick={onLog}>
              <PixelIcon name="log" />
              {t('game.run.log')}
            </Button>
          )}
        </div>
      )}
      {failed && job.stopLine && (
        <p className="game-run-why" data-testid="job-stop-line">
          {t('game.run.stopAt', { line: job.stopLine })}
        </p>
      )}
    </div>
  );
}

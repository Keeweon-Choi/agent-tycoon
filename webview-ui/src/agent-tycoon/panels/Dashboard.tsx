/**
 * The 현황판's small shared parts: an agent's face (the 요약, the 타임라인, 차례대로 확인하기) and the 요약's
 * feed behind its fold (T-212: the 타임라인 tells what ran; the feed keeps the rest, delegations, usage limits,
 * restarts, closed at first). The board's styles of these live in dashboard.css.
 */
import './dashboard.css';

import { CharacterMugShot } from '../../components/CharacterMugShot.js';
import { BOARD_LOOK_ACTIVITY_ROWS, BOARD_LOOK_FACE_PX } from '../../constants.js';
import { t } from '../../i18n/index.js';
import { lookByName } from '../characters/looks.js';
import { timeAgo } from '../format.js';
import { PixelIcon } from '../game/parts.js';
import { isFeedNoise } from '../notify/feedNoise.js';
import { useAgtyStore } from '../officeStore.js';
import { serverLine } from '../serverText.js';
import { activityIcon } from './dashboardModel.js';

/** An agent's mug shot (the look the office draws for that name), or its initial in the same square. */
export function Face({ name }: { name: string }) {
  const look = lookByName(name, useAgtyStore().characterPresets);
  return (
    <span className="sb-face" aria-hidden="true">
      {look ? <CharacterMugShot palette={look.palette} hueShift={look.hueShift} size={BOARD_LOOK_FACE_PX} /> : [...name][0]}
    </span>
  );
}

/** 최근 활동: the feed's latest lines, behind a fold that starts closed. */
export function ActivityFold({ now }: { now: number }) {
  const { events } = useAgtyStore();
  const shown = events.filter((event) => !isFeedNoise(event.kind)).slice(0, BOARD_LOOK_ACTIVITY_ROWS);
  return (
    <details className="sb-fold" data-testid="summary-feed">
      <summary>
        <PixelIcon name="log" className="sb-head-icon" />
        {t('status.recent')}
      </summary>
      {shown.length === 0 ? (
        <p className="sb-empty">{t('hudpc.log.empty')}</p>
      ) : (
        <ol className="sb-feed">
          {shown.map((event, i) => (
            <li key={`${event.ts}-${i}`} data-testid="board-activity" data-kind={event.kind}>
              <span className="sb-feed-icon" data-icon={activityIcon(event.kind)}>
                <PixelIcon name={activityIcon(event.kind)} />
              </span>
              <span className="sb-ttitle">
                <b title={serverLine(event.summary)}>{serverLine(event.summary)}</b>
                <small title={event.name ?? undefined}>
                  {event.name ? `${event.name} · ` : ''}
                  {timeAgo(event.ts, now)}
                </small>
              </span>
            </li>
          ))}
        </ol>
      )}
    </details>
  );
}

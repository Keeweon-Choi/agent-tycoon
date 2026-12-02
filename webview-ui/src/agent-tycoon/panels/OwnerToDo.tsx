/**
 * 사장님이 할 일 (T-185, shared by the 요약 and the 타임라인 since T-212): each question and permission
 * waiting on the boss with who asks, since when and the stored text, answered in its conversation; and the
 * issues waiting in 검토 for him to try, which start 차례대로 확인하기 (T-182) on the same issues the flow shows.
 */
import './todo.css';

import { Button } from '../../components/ui/Button.js';
import { t } from '../../i18n/index.js';
import { timeAgo } from '../format.js';
import { PixelIcon } from '../game/parts.js';
import { Icon } from '../icons/Icon.js';
import { openMessenger } from '../messenger/messengerStore.js';
import { useAgtyStore } from '../officeStore.js';
import { serverLine } from '../serverText.js';
import { confirmQueue } from './confirmModel.js';
import { openConfirm } from './confirmStore.js';
import { Face } from './Dashboard.js';
import type { Approval } from './dashboardModel.js';
import type { Ask } from './timeline.js';

const iso = (ms: number) => new Date(ms).toISOString();

/** One question or permission waiting on the boss: what is asked (the stored text, or the permission's call),
 *  who asks and since when, 답하기 in its conversation. The 프로젝트 tab's head draws its project's rows too. */
export function WaitRow({ wait: a, ask, now, first }: { wait: Approval; ask: Ask | undefined; now: number; first: boolean }) {
  return (
    <article className="td-ask" data-testid="todo-card" data-reason={a.reason}>
      <Face name={a.name} />
      <span className="td-ask-body">
        <b className="td-ask-text">
          {a.reason === 'question'
            ? (ask?.text ?? t('boardLook.approval.questionWhat'))
            : a.what
              ? serverLine(a.what)
              : t('boardLook.approval.permissionWhat')}
        </b>
        <small className="td-ask-who">
          {t(a.reason === 'question' ? 'timeline.todo.asked' : 'timeline.todo.permission', {
            name: a.name,
          })}
          {ask && <> · {timeAgo(iso(ask.since), now)}</>}
        </small>
      </span>
      <Button
        size="sm"
        variant={first ? 'accent' : 'default'}
        title={t('boardLook.approval.answerTitle')}
        onClick={() => openMessenger(a.agentId)}
      >
        {t('boardLook.approval.answer')}
      </Button>
    </article>
  );
}

export function OwnerToDo({
  waits,
  asks,
  project,
  now,
  className = '',
}: {
  waits: readonly Approval[];
  asks: readonly Ask[];
  /** The one project the tab shows, else every project: the 검토 row counts and opens that. */
  project: string | null;
  now: number;
  className?: string;
}) {
  const { taskBoard } = useAgtyStore();
  // The number the flow will really show: its own queue over the same issues.
  const review = confirmQueue(
    taskBoard?.tasks ?? [],
    (x) => project === null || x.project === project,
    {},
  ).length;
  const warm = waits.length > 0;
  return (
    // Warm (amber, the count) only while a question or a permission waits: warm means "answer now".
    <section
      className={`sb-panel td ${className}`}
      aria-label={t('timeline.todo.title')}
      data-testid="todo"
      data-warm={warm || undefined}
    >
      <header className="td-head">
        <PixelIcon name="person" className="sb-head-icon" />
        <h3>{t('timeline.todo.title')}</h3>
        {warm && (
          <span className="td-count" data-testid="todo-count">
            {waits.length}
          </span>
        )}
      </header>
      {!warm && <p className="sb-empty td-empty">{t('timeline.todo.empty')}</p>}
      {waits.map((a, i) => (
        <WaitRow key={a.agentId} wait={a} ask={asks.find((x) => x.agentId === a.agentId)} now={now} first={i === 0} />
      ))}
      {review > 0 && (
        <button
          type="button"
          className="td-review"
          data-testid="confirm-entry"
          data-count={review}
          title={t('confirm.start')}
          onClick={() => openConfirm(project)}
        >
          <span className="td-tile">
            <Icon name="stamp" size={18} pixel={<PixelIcon name="check" />} />
          </span>
          <b className="td-rv-title">
            {t('confirm.entry.title')} <span className="sb-num">{review}</span>
          </b>
          <span className="td-go" data-testid="confirm-start">
            {t('confirm.start')}
            <PixelIcon name="right" />
          </span>
          <small className="td-rv-hint">{t('confirm.entry.hint')}</small>
        </button>
      )}
    </section>
  );
}

/**
 * T-229: a conversation whose recorded file is not there (`MessengerContact.historyGone`). Words that
 * are always true: never "deleted", no cause, nothing to restore. `after`: older conversations are
 * shown above and this marks what came after them; else nothing is left. `canStart`: a message can be sent.
 */
import { t } from '../../../i18n/index.js';

export function HistoryGone({ after, canStart }: { after: boolean; canStart: boolean }) {
  return (
    <div className="text-text-muted text-sm" data-testid="history-gone">
      {after ? (
        <p className="msg-day text-xs">
          <span>{t('messenger.historyGone.after')}</span>
        </p>
      ) : (
        <p>{t('messenger.historyGone.none')}</p>
      )}
      {canStart && <p className={after ? 'text-center text-xs' : undefined}>{t('messenger.historyGone.start')}</p>}
    </div>
  );
}

/** The list row's line when it has no last message: none left, or never a conversation. */
export function EmptyRowText({ historyGone }: { historyGone?: boolean }) {
  return t(historyGone ? 'messenger.historyGone.row' : 'uiaudit.noChat');
}

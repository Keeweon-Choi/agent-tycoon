import { useContext, useEffect, useState } from 'react';

import type { MessengerContact } from '../../../../core/src/messages.js';
import { MSG_DELIVERED_BADGE_MS } from '../../constants.js';
import { t } from '../../i18n/index.js';
import { PixelIcon } from '../game/parts.js';
import { useAgtyStore } from '../officeStore.js';
import { serverLine } from '../serverText.js';
import { WaitMark } from '../WaitMark.js';
import { EmptyRowText } from './conversation/HistoryGone.js';
import { shownName } from './goneNames.js';
import { MessengerLooks } from './looksContext.js';
import { contactKey, heldNote, openMessenger, unreadCount, useMessenger } from './messengerStore.js';
import { clock, Mug, PinButton, senderLabel, StateDot } from './parts.js';

/**
 * One person in the messenger: face, state, name, time, last words (or the held note), held edits, unread count and
 * the pin. The list draws it, and (T-248) the 맡긴 일 panel draws a Lead's Workers with it, so a Worker looks the
 * same in both. `nested`: indented under its Lead; `onOpen`: what a press does (default: open its conversation).
 */
export function ContactRow({
  c,
  nested = false,
  onOpen,
  testId,
}: {
  c: MessengerContact;
  nested?: boolean;
  onOpen?: () => void;
  testId?: string;
}) {
  const m = useMessenger();
  const looks = useContext(MessengerLooks);
  const { officeReadOnly, officeSnapshot } = useAgtyStore();
  const unread = unreadCount(c.replies, m.read[c.name]);
  // MSG-HOLD2: edits left held show here too, so a forgotten one cannot hide in its chat.
  const heldEdits = officeSnapshot?.orchestrators.find((o) => o.agentId === c.agentId)?.heldEdits ?? 0;
  const on = m.active === c.agentId;
  if (!looks) return null;
  return (
    <li className="msg-row flex items-stretch" data-on={on || undefined} data-testid={testId}>
      <button
        type="button"
        className={`flex-1 min-w-0 flex items-center gap-10 ${nested ? 'pl-20 pr-8' : 'px-8'} py-6 text-left`}
        aria-current={on || undefined}
        aria-label={`${shownName(c.name)}${unread ? t('messenger.unread', { count: unread }) : ''}`}
        onClick={onOpen ?? (() => openMessenger(c.agentId))}
      >
        <span className="shrink-0 flex">
          <Mug agentId={c.agentId} getAppearance={looks.getAppearance} />
        </span>
        <span className="flex-1 min-w-0">
          <span className="flex items-center gap-4 min-w-0">
            <StateDot agentId={c.agentId} statusFor={looks.statusFor} />
            <strong className="text-sm truncate">{shownName(c.name)}</strong>
            <WaitMark agentId={c.agentId} />
            <RowTime lastAt={c.lastAt} delivered={m.delivered[c.agentId]} />
          </span>
          <span className="flex items-center gap-4 min-w-0">
            <span
              className={`text-xs truncate flex-1 min-w-0 ${c.held ? 'text-accent-text' : 'msg-row-sub text-text-muted'}`}
            >
              {c.held
                ? heldNote()
                : c.preview
                  ? `${senderLabel(c)}${serverLine(c.preview)}`
                  : <EmptyRowText historyGone={c.historyGone} />}
            </span>
            {heldEdits > 0 && (
              <span
                className="shrink-0 text-2xs px-4 border border-accent text-accent-text"
                data-testid="held-edits"
              >
                {t('messenger.heldEdits', { count: heldEdits })}
              </span>
            )}
            {unread > 0 && <span className="msg-count ui-notch text-2xs">{unread > 99 ? '99+' : unread}</span>}
          </span>
        </span>
      </button>
      <PinButton
        id={contactKey(c)}
        pinned={m.pinned.includes(contactKey(c))}
        readOnly={officeReadOnly}
        className=""
      />
    </li>
  );
}

/** A row's time, or (GAME-UI-1 G1, 04) ✓ 전달됨 popping in for MSG_DELIVERED_BADGE_MS after a confirmed
 *  delivery, then the time again (one timer, no polling). */
function RowTime({ lastAt, delivered }: { lastAt?: number; delivered?: number }) {
  const [shownFor, setShownFor] = useState<number | undefined>(undefined);
  useEffect(() => {
    const left = delivered === undefined ? 0 : delivered + MSG_DELIVERED_BADGE_MS - Date.now();
    if (left <= 0) return;
    setShownFor(delivered);
    const id = window.setTimeout(() => setShownFor(undefined), left);
    return () => window.clearTimeout(id);
  }, [delivered]);
  if (shownFor !== undefined && shownFor === delivered)
    return (
      <span className="mail-badge ml-auto shrink-0 text-2xs" data-testid="delivered-badge">
        <PixelIcon name="check" size={12} />
        {t('game.msg.delivered')}
      </span>
    );
  return lastAt ? <span className="ml-auto shrink-0 text-2xs text-text-muted">{clock(lastAt)}</span> : null;
}

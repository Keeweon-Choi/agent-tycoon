import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { MessengerContact } from '../../../../core/src/messages.js';
import { Button } from '../../components/ui/Button.js';
import { MESSENGER_SPLIT_MIN_PX, MSG_DELIVERED_BADGE_MS } from '../../constants.js';
import { t } from '../../i18n/index.js';
import { PixelIcon } from '../game/parts.js';
import { usePageStyle } from '../hud/hudStore.js';
import { Icon } from '../icons/Icon.js';
import { useAgtyStore } from '../officeStore.js';
import { serverLine } from '../serverText.js';
import { WaitMark } from '../WaitMark.js';
import { useNow } from '../workbench/workbenchStore.js';
import { AllSearchResults } from './AllSearchResults.js';
import { useChatView } from './chatView.js';
import { Conversation } from './conversation/Conversation.js';
import { EmptyRowText } from './conversation/HistoryGone.js';
import { shownName } from './goneNames.js';
import { runName, useRunRow } from './leadRuns.js';
import { MessengerLooks } from './looksContext.js';
import {
  closeConversation,
  closeMessenger,
  closeMessengerPane,
  closeRoomTab,
  closeRunTab,
  contactKey,
  conversationSections,
  focusMessengerPane,
  heldNote,
  openMessenger,
  roomKey,
  setMessengerLayout,
  setMessengerWide,
  showConversation,
  showMessengerList,
  showRoom,
  showRun,
  unreadCount,
  useMessenger,
} from './messengerStore.js';
import { PANE_LAYOUTS, panesShown, paneTarget } from './panes.js';
import { clock, type MessengerProps, Mug, PinButton, senderLabel, StateDot } from './parts.js';
import { GroupRooms, RoomConversation, RoomRow } from './rooms/GroupRooms.js';
import { RunConversation } from './RunConversation.js';
import { RunFold } from './RunFold.js';
import { keepPlacesOf } from './useKeepPlace.js';


/** Each open conversation's chatView, while the panel is up (the transport
 *  re-sends it after a reconnect; a 개발실 pane may hold the same one: chatView.ts). */
function Subscription({ agentId }: { agentId: number }) {
  useChatView(agentId);
  return null;
}

/**
 * The office messenger (T-0043). Desktop: a panel beside the office, the
 * contacts on the left and the open conversations as tabs (one readable
 * column; four side by side would leave each ~120 px). Phone: a page over the
 * office, the list, then a conversation with the open ones as chips.
 */
export function Messenger(props: MessengerProps) {
  const looks = useMemo(
    () => ({ getAppearance: props.getAppearance, statusFor: props.statusFor }),
    [props.getAppearance, props.statusFor],
  );
  return (
    <MessengerLooks.Provider value={looks}>
      <MessengerBody {...props} />
    </MessengerLooks.Provider>
  );
}

function MessengerBody({ mobile, visualViewportHeight, statusFor, getAppearance }: MessengerProps) {
  const m = useMessenger();
  const pageStyle = usePageStyle('messenger');
  const subs = m.open.map((id) => <Subscription key={id} agentId={id} />);
  const room = m.rooms.find((item) => item.id === m.activeRoom);
  const wideRef = useSplitWide();
  // T-170: a room whose tab closed, or every room once the messenger goes, opens at its newest end again.
  useEffect(() => keepPlacesOf(m.openRooms), [m.openRooms]);
  useEffect(() => () => keepPlacesOf([]), []);
  if (mobile) {
    return (
      <section
        aria-label={t('messenger.title')}
        className="msg-shell absolute inset-x-0 top-0 bottom-0 z-50 bg-bg flex flex-col min-h-0 pl-(--agty-safe-left) pr-(--agty-safe-right)"
        style={pageStyle}
      >
        {subs}
        {m.active === null && !room && m.activeRun === null ? (
          <>
            <header className="msg-head shrink-0 px-12 py-8 flex items-center justify-between">
              <strong className="text-lg text-devroom-title">{t('messenger.title')}</strong>
              {/* WINMODEL: the way home; the page is kept (a phone has no minimize and no close). */}
              <Button size="sm" onClick={closeMessenger}>
                {t('messenger.office')}
              </Button>
            </header>
            <div className="msg-rail border-r-0! flex-1 min-h-0 flex flex-col">
              <Contacts statusFor={statusFor} getAppearance={getAppearance} />
            </div>
          </>
        ) : (
          <>
            <nav
              className="msg-tabs shrink-0 flex items-center gap-6 px-8 py-6 overflow-x-auto"
              aria-label={t('messenger.openConversations')}
            >
              <Button size="sm" className="shrink-0" onClick={showMessengerList}>
                {t('messenger.backToList')}
              </Button>
              {m.open.map((id) => (
                <Tab key={id} agentId={id} chip />
              ))}
              {m.openRooms.map((id) => (
                <RoomTab key={id} roomId={id} chip />
              ))}
              {m.openRuns.map((id) => (
                <RunTab key={id} execution={id} />
              ))}
            </nav>
            {m.activeRun !== null ? (
              <RunConversation key={m.activeRun} execution={m.activeRun} />
            ) : room ? (
              <RoomConversation key={room.id} room={room} />
            ) : (
              <Conversation
                key={m.active}
                agentId={m.active!}
                visualViewportHeight={visualViewportHeight}
                statusFor={statusFor}
                getAppearance={getAppearance}
              />
            )}
          </>
        )}
      </section>
    );
  }
  // T-0077: the window's title bar (HudWindow) carries the title and the × now.
  const shown = panesShown(m.split, m.splitWide);
  return (
    <section
      ref={wideRef}
      aria-label={t('messenger.title')}
      className="msg-shell flex-1 min-h-0 flex flex-col"
    >
      {subs}
      <div className="flex flex-1 min-h-0">
        <div className="msg-rail w-[min(260px,32%)] shrink-0 flex flex-col min-h-0">
          <Contacts statusFor={statusFor} getAppearance={getAppearance} />
        </div>
        <div className="flex-1 min-w-0 flex flex-col min-h-0">
          {(m.splitWide || (m.open.length + m.openRooms.length + m.openRuns.length > 0)) && (
            <div className="msg-tabs shrink-0 flex items-center gap-6 px-10 py-6">
              {shown === 1 && (
                <nav
                  className="flex-1 min-w-0 flex gap-6 overflow-x-auto"
                  aria-label={t('messenger.openConversations')}
                >
                  {m.open.map((id) => (
                    <Tab key={id} agentId={id} />
                  ))}
                  {m.openRooms.map((id) => (
                    <RoomTab key={id} roomId={id} />
                  ))}
                  {m.openRuns.map((id) => (
                    <RunTab key={id} execution={id} />
                  ))}
                </nav>
              )}
              {/* MSG-SPLIT: 1 · 2 · 2×2, only where the panes fit (never on the phone). */}
              {m.splitWide && (
                <div className="ml-auto shrink-0 flex gap-4" role="group" aria-label={t('msgSplit.layout')}>
                  {PANE_LAYOUTS.map((n) => (
                    <Button
                      key={n}
                      size="sm"
                      variant={m.split.layout === n ? 'active' : 'default'}
                      aria-pressed={m.split.layout === n}
                      data-testid={`split-layout-${n}`}
                      onClick={() => setMessengerLayout(n)}
                    >
                      {t(`msgSplit.layout${n}`)}
                    </Button>
                  ))}
                </div>
              )}
            </div>
          )}
          {shown > 1 ? (
            <div
              className={`flex-1 min-h-0 grid grid-cols-2 ${shown === 4 ? 'grid-rows-2' : 'grid-rows-1'}`}
            >
              {m.split.panes.slice(0, shown).map((key, i) => (
                <Pane
                  key={i}
                  index={i}
                  convKey={key}
                  focused={m.split.focus === i}
                  visualViewportHeight={visualViewportHeight}
                  statusFor={statusFor}
                  getAppearance={getAppearance}
                />
              ))}
            </div>
          ) : m.activeRun !== null ? (
            <RunConversation key={m.activeRun} execution={m.activeRun} />
          ) : m.active === null && !room ? (
            <p className="msg-timeline flex-1 text-sm text-text-muted p-16">{t('messenger.chooseLead')}</p>
          ) : room ? (
            <RoomConversation key={room.id} room={room} />
          ) : (
            <Conversation
              key={m.active}
              agentId={m.active!}
              visualViewportHeight={visualViewportHeight}
              statusFor={statusFor}
              getAppearance={getAppearance}
            />
          )}
        </div>
      </div>
    </section>
  );
}

/** MSG-SPLIT: whether the desktop messenger is wide enough for panes; reported to the store
 *  (resize events only, no polling), and false again when it leaves the screen. */
function useSplitWide() {
  const observer = useRef<ResizeObserver | null>(null);
  useEffect(() => () => setMessengerWide(false), []);
  return useCallback((el: HTMLElement | null) => {
    observer.current?.disconnect();
    observer.current = null;
    if (!el) return;
    observer.current = new ResizeObserver(() =>
      setMessengerWide(el.clientWidth >= MESSENGER_SPLIT_MIN_PX),
    );
    observer.current.observe(el);
  }, []);
}

/** MSG-SPLIT: one pane: the single conversation view of its lead, room or run, or a hint when empty.
 *  A press or focus inside gives it the focus (the accent border). */
function Pane({
  index,
  convKey,
  focused,
  visualViewportHeight,
  statusFor,
  getAppearance,
}: { index: number; convKey: string | null; focused: boolean } & Omit<MessengerProps, 'mobile'>) {
  const m = useMessenger();
  const target = paneTarget(convKey, m.contacts, m.rooms);
  const room = target && 'room' in target ? m.rooms.find((r) => r.id === target.room) : undefined;
  const close = () => closeMessengerPane(index);
  const take = () => {
    if (!focused) focusMessengerPane(index);
  };
  return (
    <div
      className={`min-w-0 min-h-0 flex flex-col border-ui rounded-ui-card ${focused ? 'border-(--msg-mine-line)' : 'border-devroom-card-line'}`}
      data-testid={`split-pane-${index}`}
      data-focused={focused || undefined}
      onPointerDownCapture={take}
      onFocusCapture={take}
    >
      {target && 'run' in target ? (
        <RunConversation key={target.run} execution={target.run} onClose={close} />
      ) : room ? (
        <RoomConversation key={room.id} room={room} onClose={close} />
      ) : target && 'agentId' in target ? (
        <Conversation
          key={target.agentId}
          agentId={target.agentId}
          visualViewportHeight={visualViewportHeight}
          statusFor={statusFor}
          getAppearance={getAppearance}
          onClose={close}
        />
      ) : (
        <p className="msg-timeline flex-1 text-sm text-text-muted p-16">{t('msgSplit.emptyPane')}</p>
      )}
    </div>
  );
}

function Contacts({ statusFor, getAppearance }: Omit<MessengerProps, 'mobile'>) {
  const m = useMessenger();
  const { officeReadOnly, officeSnapshot } = useAgtyStore();
  const now = useNow(); // the runs' elapsed times and 오늘 (RunFold)
  // FEAT-MESSENGER-GPT-LOOK: the list's find field keeps the rooms and people whose name holds the words.
  const [findText, setFindText] = useState('');
  const find = findText.trim().toLocaleLowerCase();
  const { pinned: allPinned, direct: all, workers } = conversationSections(m.contacts, m.rooms, m.pinned);
  const named = (c: MessengerContact) => shownName(c.name).toLocaleLowerCase().includes(find);
  const kept = (c: MessengerContact) => !find || named(c) || !!workers[c.name]?.some(named);
  const sorted = all.filter(kept);
  // T-227: the pinned rooms and people, above the sections they left (each counted once, here).
  const pinned = allPinned.filter((p) =>
    'room' in p ? serverLine(p.room.name).toLocaleLowerCase().includes(find) : kept(p.contact),
  );
  const unreadOf = (c: MessengerContact) => unreadCount(c.replies, m.read[c.name]);
  const unreadDirect = sorted.reduce((sum, c) => sum + unreadOf(c), 0);
  const unreadPinned = pinned.reduce(
    (sum, p) => sum + ('room' in p ? unreadCount(p.room.updates ?? [], m.read[roomKey(p.room)]) : unreadOf(p.contact)),
    0,
  );
  if (!all.length && !m.rooms.length && !allPinned.length)
    return <p className="text-sm text-text-muted p-12">{t('messenger.noLeads')}</p>;
  const row = (c: MessengerContact, nested = false) => {
    const unread = unreadCount(c.replies, m.read[c.name]);
    // MSG-HOLD2: edits left held show here too, so a forgotten one cannot hide in its chat.
    const heldEdits =
      officeSnapshot?.orchestrators.find((o) => o.agentId === c.agentId)?.heldEdits ?? 0;
    const on = m.active === c.agentId;
    return (
      <li key={c.agentId} className="msg-row flex items-stretch" data-on={on || undefined}>
        <button
          type="button"
          className={`flex-1 min-w-0 flex items-center gap-10 ${nested ? 'pl-20 pr-8' : 'px-8'} py-6 text-left`}
          aria-current={on || undefined}
          aria-label={`${shownName(c.name)}${unread ? t('messenger.unread', { count: unread }) : ''}`}
          onClick={() => openMessenger(c.agentId)}
        >
          <span className="shrink-0 flex">
            <Mug agentId={c.agentId} getAppearance={getAppearance} />
          </span>
          <span className="flex-1 min-w-0">
            <span className="flex items-center gap-4 min-w-0">
              <StateDot agentId={c.agentId} statusFor={statusFor} />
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
              {unread > 0 && (
                <span className="msg-count ui-notch text-2xs">{unread > 99 ? '99+' : unread}</span>
              )}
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
  };
  // A Lead's row and, D3 (F-7), its project's Workers (an advanced chat) collapsed under it, wherever it stands;
  // then (T-231) the sub-agents it handed work to, as closed.
  const withWorkers = (c: MessengerContact) => {
    const team = workers[c.name];
    return [
      row(c),
      ...(team
        ? [
            <li key={`workers:${c.name}`}>
              <details data-testid={`workers-${c.name}`} open={find ? true : undefined}>
                <summary className="mx-8 pl-20 pr-8 py-4 text-xs text-text-muted cursor-pointer hover:text-text">
                  {t('messenger.workers', { count: team.length })}
                </summary>
                <ul>{team.map((w) => row(w, true))}</ul>
              </details>
            </li>,
          ]
        : []),
      ...(c.project ? [] : [<RunFold key={`runs:${c.name}`} lead={c.name} now={now} />]),
    ];
  };
  return (
    <>
      <div className="shrink-0 px-8 pt-8 pb-4">
        <label className="ui-input flex items-center gap-6 h-32 px-8 focus-within:border-accent-bright pointer-coarse:h-44">
          <Icon name="search" size={16} className="text-text-muted" pixel={<span className="material-symbols-sharp text-[16px] text-text-muted" aria-hidden="true">
            search
          </span>} />
          <input
            type="search"
            className="flex-1 min-w-0 bg-transparent text-sm outline-none placeholder:text-text-muted"
            placeholder={t('messengerLook.find')}
            aria-label={t('messengerLook.findLabel')}
            value={findText}
            onChange={(e) => setFindText(e.target.value)}
          />
        </label>
      </div>
    <div className="flex-1 min-h-0 overflow-y-auto pb-8">
      {pinned.length > 0 && (
        <section className="pb-6" aria-label={t('msgPinned.head')}>
          <div className="msg-section text-xs">
            <h2>
              {t('msgPinned.head')}
              <span className="text-2xs">{pinned.length}</span>
            </h2>
            {unreadPinned > 0 && (
              <span className="msg-count ui-notch text-2xs" aria-label={t('messenger.unread', { count: unreadPinned })}>
                {unreadPinned > 99 ? '99+' : unreadPinned}
              </span>
            )}
          </div>
          <ul aria-label={t('msgPinned.list')}>
            {pinned.flatMap((p) => ('room' in p ? [<RoomRow key={roomKey(p.room)} room={p.room} />] : withWorkers(p.contact)))}
          </ul>
        </section>
      )}
      <GroupRooms find={find} />
      {sorted.length > 0 && (
        <div className="msg-section text-xs">
          <h2>
            {t('messenger.directChats')}
            <span className="text-2xs">{sorted.length}</span>
          </h2>
          {unreadDirect > 0 && (
            <span className="msg-count ui-notch text-2xs" aria-label={t('messenger.unread', { count: unreadDirect })}>
              {unreadDirect > 99 ? '99+' : unreadDirect}
            </span>
          )}
        </div>
      )}
      {find && !sorted.length && !pinned.length && <p className="px-12 py-8 text-xs text-text-muted">{t('messengerLook.noMatch')}</p>}
      <ul aria-label={t('messenger.contacts')}>
        {sorted.flatMap(withWorkers)}
      </ul>
      <AllSearchResults findText={findText} getAppearance={getAppearance} />
    </div>
    </>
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

/** The open tab is in sight: the row scrolls sideways, and a tab can open beyond its end. */
function useTabInSight(on: boolean) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (on) ref.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [on]);
  return ref;
}

function Tab({ agentId }: { agentId: number; chip?: boolean }) {
  const m = useMessenger();
  const c = m.contacts.find((x) => x.agentId === agentId);
  const name = c ? shownName(c.name) : `#${agentId}`;
  const unread = c ? unreadCount(c.replies, m.read[c.name]) : 0;
  const on = m.active === agentId;
  const ref = useTabInSight(on);
  return (
    <span ref={ref} className="msg-tab text-xs" data-on={on || undefined}>
      <button
        type="button"
        role="tab"
        aria-selected={on}
        className="self-stretch flex items-center max-w-[160px] truncate"
        onClick={() => showConversation(agentId)}
      >
        {name}
        {unread > 0 && ` (${unread})`}
      </button>
      <Button
        size="icon_md"
        variant="ghost"
        aria-label={t('messenger.closeConversation', { name })}
        onClick={() => closeConversation(agentId)}
      >
        ×
      </Button>
    </span>
  );
}

/** MSG-UI2: a room kept in the tab row (a room left for the list stays here, minimized). */
function RoomTab({ roomId }: { roomId: string; chip?: boolean }) {
  const m = useMessenger();
  const room = m.rooms.find((x) => x.id === roomId);
  const on = m.activeRoom === roomId;
  const ref = useTabInSight(on);
  if (!room) return null;
  const unread = unreadCount(room.updates ?? [], m.read[roomKey(room)]);
  return (
    <span ref={ref} className="msg-tab text-xs" data-on={on || undefined}>
      <button
        type="button"
        role="tab"
        aria-selected={on}
        data-testid={`room-tab-${roomId}`}
        className="self-stretch flex items-center max-w-[160px] truncate"
        onClick={() => showRoom(roomId)}
      >
        {serverLine(room.name)}
        {unread > 0 && ` (${unread})`}
      </button>
      <Button
        size="icon_md"
        variant="ghost"
        aria-label={t('messenger.closeRoom', { name: serverLine(room.name) })}
        onClick={() => closeRoomTab(roomId)}
      >
        ×
      </Button>
    </span>
  );
}

/** T-231: a sub-agent run or a Codex task kept in the tab row. */
function RunTab({ execution }: { execution: string }) {
  const m = useMessenger();
  const name = runName(useRunRow(execution), execution);
  const on = m.activeRun === execution;
  const ref = useTabInSight(on);
  return (
    <span ref={ref} className="msg-tab text-xs" data-on={on || undefined}>
      <button
        type="button"
        role="tab"
        aria-selected={on}
        title={name}
        data-testid="run-tab"
        className="self-stretch flex items-center max-w-[160px] truncate"
        onClick={() => showRun(execution)}
      >
        {name}
      </button>
      <Button
        size="icon_md"
        variant="ghost"
        aria-label={t('messenger.closeConversation', { name })}
        onClick={() => closeRunTab(execution)}
      >
        ×
      </Button>
    </span>
  );
}

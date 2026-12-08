/**
 * T-242: the 알림 window, "who waits for me" (mockups-1208 notice5). One row per person who waits (whoWaits.ts):
 * up to NOTICE_OPEN_ALL_MAX all open in one amber zone, past it the top one (or the picked one) open and the rest
 * folded. A permission is answered here (허용 / 거부, once), a text question with a one-line reply; anything else
 * opens the conversation. An answer folds to a quiet line for NOTICE_DONE_MS, then the next request shows.
 * Safety (owner rule): no key answers, no button is focused by code, a request's buttons ignore presses for
 * NOTICE_ANSWER_GUARD_MS after it shows, and every answer names its toolId. The bottom line counts finished
 * work not looked at yet and opens the 현황판. The phone's page (NoticePhonePage) is the same window.
 */
import './noticeWindow.css';

import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { CharacterMugShot } from '../../components/CharacterMugShot.js';
import { Button } from '../../components/ui/Button.js';
import { NOTICE_DONE_MS, NOTICE_FACE_PX, NOTICE_QUESTION_UNITS } from '../../constants.js';
import { t } from '../../i18n/index.js';
import { transport } from '../../transport/index.js';
import { employeeName } from '../employees.js';
import { useGameLooks } from '../game/gameLooks.js';
import { useGameMotion } from '../game/gameMotion.js';
import { openJobs } from '../game/openJobs.js';
import { PixelIcon } from '../game/parts.js';
import { Icon } from '../icons/Icon.js';
import {
  messengerAnswerPermission,
  messengerGetSnapshot,
  messengerSend,
  openMessenger,
  useMessenger,
} from '../messenger/messengerStore.js';
import { useAgtyStore } from '../officeStore.js';
import { useNow } from '../workbench/workbenchStore.js';
import { NoticeSettingsView } from './NoticeLayer.js';
import { markRead, useNotices } from './notices.js';
import {
  answersHere,
  askFit,
  askingSentence,
  byWait,
  chatSpot,
  endedWork,
  markAnswered,
  openOnes,
  type Person,
  pressReady,
  requestKey,
  tailFit,
  useWhoWaits,
  waitedFor,
} from './whoWaits.js';

/** An answer on its way: the person as they were asked (they may leave the list before the result). */
interface Ask {
  person: Person;
  kind: 'allow' | 'deny' | 'reply';
  requestId: string;
}
/** A quiet line after an answer (or a red one when the request was gone). */
interface Done {
  id: number;
  agentId: number;
  name: string;
  words: string;
  bad?: boolean;
}

const DONE_WORDS = { allow: 'notice.doneAllowed', deny: 'notice.doneDenied', reply: 'notice.doneSent' } as const;
let doneSeq = 0;

/** `record` without `id`'s entry. */
function without<T>(record: Record<number, T>, id: number): Record<number, T> {
  const { [id]: _gone, ...rest } = record; // eslint-disable-line @typescript-eslint/no-unused-vars
  return rest;
}

/** A waiting person's face, in the amber ring of someone who waits. */
function Face({ agentId }: { agentId: number }) {
  const looks = useGameLooks();
  const a = looks?.getAppearance(agentId);
  return (
    <span className="nw-face" aria-hidden="true">
      {a && <CharacterMugShot palette={a.palette} hueShift={a.hueShift} size={NOTICE_FACE_PX} />}
    </span>
  );
}

/** "alpha 허락을 기다려요 · 3분 전" (a sub-agent's request names who asks). */
function FirstLine({ person, now, onOpen }: { person: Person; now: number; onOpen: () => void }) {
  const asker = person.card?.asker;
  const state = asker
    ? t('permPrompt.noticeSub', { name: employeeName({ nameId: asker }) })
    : t(person.why === 'permission' ? 'notice.waitsPermission' : 'notice.waitsAnswer');
  return (
    <div className="nw-l1">
      <button type="button" className="nw-name" onClick={onOpen} data-testid="notice-who-name">
        {person.name}
      </button>
      <span className="nw-state">{state}</span>
      {person.since !== null && <span className="nw-time">{waitedFor(person.since, now)}</span>}
    </div>
  );
}

/** The quiet words that say a bubble opens the conversation (the whole bubble is the press). */
const OpenInChat = () => (
  <span className="nw-go-label">
    {t('notice.openInChat')}
    <Icon name="chevron-right" size={12} pixel={<PixelIcon name="right" />} />
  </span>
);

/** "외 2건": the person's other requests, waiting behind this one. */
const More = ({ person }: { person: Person }) =>
  person.card?.more ? <span className="nw-more">{t('notice.more', { count: person.card.more })}</span> : null;

/** One person, whole: what they ask and the answer. Mounted afresh for every new request (its guard starts then). */
function OpenPart({
  person,
  now,
  busy,
  error,
  draft,
  onDraft,
  onAnswer,
  onOpen,
}: {
  person: Person;
  now: number;
  busy: boolean;
  error: string | null;
  draft: string;
  onDraft: (text: string) => void;
  onAnswer: (kind: Ask['kind'], text?: string) => void;
  onOpen: () => void;
}) {
  const [shownAt] = useState(() => Date.now());
  /** A press counts only once the request has been on screen the guard time (a double press never answers the next). */
  const guarded = (run: () => void) => () => {
    if (!busy && pressReady(shownAt, Date.now())) run();
  };
  const card = person.card;
  const words = person.question?.text;
  let body: ReactNode;
  if (person.why === 'permission' && card && answersHere(card)) {
    body = (
      <>
        {card.tool && (
          <button type="button" className="nw-bubble nw-cmd nw-go" onClick={onOpen} data-testid="notice-who-call">
            <span className="nw-chip">{card.tool}</span>
            {card.detail && <span className="nw-code">{card.detail}</span>}
            <OpenInChat />
          </button>
        )}
        <div className="nw-answer">
          <Button size="md" variant="accent" className="nw-btn" disabled={busy} onClick={guarded(() => onAnswer('allow'))} data-testid="notice-who-allow">
            {t('permPrompt.allow')}
          </Button>
          <Button size="md" variant="ghost" className="nw-btn nw-btn-line" disabled={busy} onClick={guarded(() => onAnswer('deny'))} data-testid="notice-who-deny">
            {t('permPrompt.deny')}
          </Button>
          <More person={person} />
        </div>
      </>
    );
  } else if (person.why === 'question' && !person.question?.tool) {
    const text = draft.trim();
    body = (
      <>
        {words && (
          <button type="button" className="nw-bubble nw-ask nw-go" onClick={onOpen} data-testid="notice-who-question">
            {askFit(words, NOTICE_QUESTION_UNITS)}
            <OpenInChat />
          </button>
        )}
        <form
          className="nw-reply"
          onSubmit={(e) => {
            e.preventDefault();
            if (text) guarded(() => onAnswer('reply', text))();
          }}
        >
          <input
            className="nw-input"
            value={draft}
            placeholder={t('notice.replyTo', { name: person.name })}
            aria-label={t('notice.replyTo', { name: person.name })}
            onChange={(e) => onDraft(e.target.value)}
            data-testid="notice-who-reply"
          />
          <Button
            type="submit"
            size="icon_md"
            variant="accent"
            className="nw-send"
            disabled={busy || !text}
            title={t('messenger.sendButton')}
            aria-label={t('messenger.sendButton')}
            data-testid="notice-who-send"
          >
            <Icon name="send" pixel={<PixelIcon name="right" />} />
          </Button>
        </form>
      </>
    );
  } else {
    // The question tool's choices, a permission without a card here, or an ACP card without both
    // once-options: the conversation answers it.
    body = (
      <>
        {(words ?? card?.detail) && <div className="nw-bubble nw-ask">{tailFit(words ?? card?.detail ?? '', NOTICE_QUESTION_UNITS)}</div>}
        <div className="nw-answer">
          <Button size="md" variant="accent" className="nw-btn" onClick={guarded(onOpen)} data-testid="notice-who-open">
            {t('game.msg.answer')}
          </Button>
        </div>
      </>
    );
  }
  return (
    <div className="nw-person" data-testid="notice-who-open-row" data-agent={person.agentId}>
      <button type="button" className="nw-face-btn" onClick={onOpen} aria-label={person.name} tabIndex={-1}>
        <Face agentId={person.agentId} />
      </button>
      <div className="nw-text">
        <FirstLine person={person} now={now} onOpen={onOpen} />
        {body}
        {error && (
          <p className="nw-error" data-testid="notice-who-error">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}

/** One person folded: no buttons; pressing the row opens it in place. */
function FoldedRow({ person, now, onPick }: { person: Person; now: number; onPick: () => void }) {
  const card = person.card;
  const line =
    person.why === 'permission' && card?.tool ? (
      <>
        {card.tool}
        {card.detail && (
          <>
            {' · '}
            <span className="nw-mono">{card.detail.split('\n').find((l) => l.trim())?.trim()}</span>
          </>
        )}
      </>
    ) : (
      person.question && askingSentence(person.question.text)
    );
  return (
    <button type="button" className="nw-person nw-folded" onClick={onPick} data-testid="notice-who-folded" data-agent={person.agentId}>
      <Face agentId={person.agentId} />
      <span className="nw-text">
        <span className="nw-l1">
          <span className="nw-name">{person.name}</span>
          <span className="nw-state">
            {t(person.why === 'permission' ? 'notice.waitsPermission' : 'notice.waitsAnswer')}
          </span>
          {person.since !== null && <span className="nw-time">{waitedFor(person.since, now)}</span>}
        </span>
        <span className="nw-l2">
          <span className="nw-preview">{line}</span>
          <More person={person} />
        </span>
      </span>
    </button>
  );
}

function DoneLine({ done }: { done: Done }) {
  return (
    <div className={`nw-done${done.bad ? ' nw-done-bad' : ''}`} data-testid="notice-who-done">
      <span className="nw-check" aria-hidden="true">
        <Icon name="check" size={13} pixel={<PixelIcon name="check" size={12} />} />
      </span>
      <span>
        <b>{done.name}</b> {'·'} {done.words}
      </span>
    </div>
  );
}

/** The bottom line: finished work not looked at yet; pressing it opens the 현황판 and reads them. */
function EndedLine({ onLeave }: { onLeave: () => void }) {
  const { items } = useNotices();
  const { officeJobs, codexTasks } = useAgtyStore();
  const ended = endedWork(items, officeJobs?.jobs ?? [], codexTasks?.tasks ?? []);
  if (!ended.ids.length) return null;
  return (
    <button
      type="button"
      className="nw-foot"
      data-testid="notice-who-ended"
      onClick={() => {
        ended.ids.forEach(markRead);
        openJobs();
        onLeave();
      }}
    >
      <Icon name="presentation" size={15} pixel={<PixelIcon name="board" />} />
      <span>{t('notice.endedWork')}</span>
      <span className="nw-foot-n">{ended.ids.length}</span>
      {ended.failed > 0 && (
        <>
          <span>{'·'}</span>
          <span className="nw-foot-bad">
            {t('jobs.outcome.failed')} <b>{ended.failed}</b> {ended.failedName}
          </span>
        </>
      )}
      <span className="nw-grow" />
      <span className="nw-foot-go">
        {t('hud.office')}
        <Icon name="chevron-right" size={14} pixel={<PixelIcon name="right" />} />
      </span>
    </button>
  );
}

function GearButton({ phone, onPress }: { phone: boolean; onPress: () => void }) {
  return phone ? (
    <button type="button" className="nw-gear-words" onClick={onPress} data-testid="notice-who-settings">
      {t('notice.settings')}
    </button>
  ) : (
    <Button size="icon_md" variant="ghost" onClick={onPress} title={t('notice.settingsShort')} aria-label={t('notice.settings')} data-testid="notice-who-settings">
      <PixelIcon name="gear" />
    </Button>
  );
}

export function NoticeWindow({ phone = false, onClose }: { phone?: boolean; onClose: () => void }) {
  const live = useWhoWaits();
  const m = useMessenger();
  const motion = useGameMotion();
  const now = useNow();
  const [settings, setSettings] = useState(false);
  const [picked, setPicked] = useState<number | null>(null);
  const [asks, setAsks] = useState<Record<number, Ask>>({});
  const [failed, setFailed] = useState<Record<number, { key: string; text: string }>>({});
  const [dones, setDones] = useState<Done[]>([]);
  const [drafts, setDrafts] = useState<Record<number, string>>({});
  const list = useRef<HTMLDivElement>(null);
  const [moreBelow, setMoreBelow] = useState(false);

  // An answer's result: a confirmed one folds to its quiet line, a refused one stays with its words.
  useEffect(() => {
    const settled: number[] = [];
    for (const ask of Object.values(asks)) {
      const id = ask.person.agentId;
      let result: { ok: true } | { ok: false; text: string } | null = null;
      if (ask.kind === 'reply') {
        const p = m.pending[id]?.find((x) => x.requestId === ask.requestId);
        if (!p || p.state === 'sent' || p.state === 'queued' || p.state === 'inbox') result = { ok: true };
        else if (p.state === 'failed' || p.state === 'cancelled') result = { ok: false, text: p.error ?? t('messenger.send.failed') };
      } else {
        const a = m.permissionAnswers[id];
        if (a?.toolId !== ask.person.card?.toolId) result = { ok: false, text: t('permPrompt.result.gone') };
        else if (a.error) result = { ok: false, text: a.error };
        else if (a.result) result = a.result === 'answered' ? { ok: true } : { ok: false, text: t(`permPrompt.result.${a.result}`) };
      }
      if (!result) continue;
      settled.push(id);
      const key = requestKey(ask.person);
      const stillHere = live.some((p) => p.agentId === id && requestKey(p) === key);
      if (result.ok) {
        markAnswered(ask.person);
        addDone(id, ask.person.name, t(DONE_WORDS[ask.kind]));
        setPicked(null);
        list.current?.scrollTo({ top: 0 });
      } else if (stillHere) {
        setFailed((f) => ({ ...f, [id]: { key, text: result.text } }));
      } else addDone(id, ask.person.name, result.text, true);
    }
    if (settled.length) setAsks((cur) => settled.reduce(without, cur));
  }, [asks, m.pending, m.permissionAnswers, live]);

  function addDone(agentId: number, name: string, words: string, bad = false) {
    const done: Done = { id: ++doneSeq, agentId, name, words, ...(bad && { bad }) };
    setDones((d) => [...d, done]);
    window.setTimeout(() => setDones((d) => d.filter((x) => x.id !== done.id)), NOTICE_DONE_MS);
  }

  const answer = (person: Person, kind: Ask['kind'], text?: string) => {
    if (transport.state !== 'connected') {
      setFailed((f) => ({ ...f, [person.agentId]: { key: requestKey(person), text: t('permNotice.offline') } }));
      return;
    }
    setFailed((f) => without(f, person.agentId));
    let requestId: string;
    if (kind === 'reply') {
      requestId = messengerSend((msg) => transport.send(msg), true, person.agentId, person.name, text ?? '');
      setDrafts((d) => without(d, person.agentId));
    } else {
      const card = person.card!;
      const option = card.options?.find((o) => o.kind === (kind === 'allow' ? 'allow_once' : 'reject_once'));
      messengerAnswerPermission((msg) => transport.send(msg), person.agentId, card, kind === 'allow', option?.optionId);
      const sent = messengerGetSnapshot().permissionAnswers[person.agentId];
      if (sent?.toolId !== card.toolId) return; // another answer of this person is still on its way
      requestId = sent.requestId;
    }
    setAsks((cur) => ({ ...cur, [person.agentId]: { person, kind, requestId } }));
  };

  // Who shows: the waiting people, those whose answer is on its way (they may have left the list), not
  // those whose quiet line shows (their next request comes after it).
  const quiet = new Set(dones.map((d) => d.agentId));
  const asked = Object.values(asks).map((a) => a.person);
  const rows = [...live.filter((p) => !asks[p.agentId]), ...asked].filter((p) => !quiet.has(p.agentId)).sort(byWait);
  const open = openOnes(rows, picked);
  const count = live.length;

  // The fade shows while there is more below (after every change of the rows; a scroll updates it too).
  const shape = `${rows.map((p) => p.agentId).join()}|${dones.length}|${picked}|${settings}`;
  useLayoutEffect(() => {
    const el = list.current;
    if (el) setMoreBelow(el.scrollHeight - el.scrollTop - el.clientHeight > 1);
  }, [shape]);

  // The conversation opens at the message the notice is about; nothing is answered by it.
  const openChat = (p: Person) => {
    openMessenger(p.agentId, chatSpot(p));
    onClose();
  };

  if (settings)
    return (
      <div className="nw" data-phone={phone || undefined} data-testid="notice-panel">
        <div className="nw-head">
          <Button size="sm" variant="ghost" onClick={() => setSettings(false)} data-testid="notice-who-back">
            <PixelIcon name="left" />
            {t('notice.list')}
          </Button>
          <strong className="nw-title nw-title-plain">{t('notice.settings')}</strong>
        </div>
        <div className="nw-list">
          <NoticeSettingsView />
        </div>
      </div>
    );

  if (!rows.length && !dones.length)
    return (
      <div className="nw nw-empty" data-phone={phone || undefined} data-testid="notice-panel">
        <span className="nw-empty-gear">
          <GearButton phone={phone} onPress={() => setSettings(true)} />
        </span>
        <span className="nw-ok" aria-hidden="true">
          <Icon name="check" size={20} pixel={<PixelIcon name="check" />} />
        </span>
        <p className="nw-say" data-testid="notice-who-empty">
          {t('notice.nobody')}
        </p>
        <EndedLine onLeave={onClose} />
      </div>
    );

  // The open people sit in one amber zone; the quiet lines lead it (after an answer the top one is open again).
  const parts: ReactNode[] = [];
  let zone: ReactNode[] | null = dones.length ? dones.map((d) => <DoneLine key={`d${d.id}`} done={d} />) : null;
  const closeZone = () => {
    if (zone) parts.push(<div key={`z${parts.length}`} className="nw-zone" data-testid="notice-who-zone">{zone}</div>);
    zone = null;
  };
  rows.forEach((p, i) => {
    if (open.has(p.agentId)) {
      (zone ??= []).push(
        <OpenPart
          key={`${p.agentId}:${requestKey(p)}:${i}`}
          person={p}
          now={now}
          busy={!!asks[p.agentId]}
          error={failed[p.agentId]?.key === requestKey(p) ? failed[p.agentId].text : null}
          draft={drafts[p.agentId] ?? ''}
          onDraft={(text) => setDrafts((d) => ({ ...d, [p.agentId]: text }))}
          onAnswer={(kind, text) => answer(p, kind, text)}
          onOpen={() => openChat(p)}
        />,
      );
      return;
    }
    closeZone();
    parts.push(<FoldedRow key={`f${p.agentId}`} person={p} now={now} onPick={() => setPicked(p.agentId)} />);
  });
  closeZone();

  return (
    <div className="nw" data-phone={phone || undefined} data-motion={motion ? undefined : 'off'} data-testid="notice-panel">
      <div className="nw-head">
        <strong className="nw-title" data-testid="notice-who-count" data-count={count}>
          {t('notice.waiting', { count })}
        </strong>
        <GearButton phone={phone} onPress={() => setSettings(true)} />
      </div>
      <div className="nw-list" ref={list} onScroll={(e) => setMoreBelow(e.currentTarget.scrollHeight - e.currentTarget.scrollTop - e.currentTarget.clientHeight > 1)}>
        {parts}
      </div>
      {moreBelow && <div className="nw-fade" aria-hidden="true" />}
      <EndedLine onLeave={onClose} />
    </div>
  );
}

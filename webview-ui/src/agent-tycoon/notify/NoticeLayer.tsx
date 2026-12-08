/**
 * T-0039: the notice toast (mounted once, at the app's top level) and the notice settings (the 알림
 * window's gear, T-242). A tap on the toast marks that notice read and opens where it came from (T-0043, the app's `onOpen`):
 * a lead's conversation in the messenger, the 작업 or Codex card, or the
 * character (selected and followed; on a phone, back to the office).
 */
import { useEffect, useRef, useState } from 'react';

import { CharacterMugShot } from '../../components/CharacterMugShot.js';
import { Button } from '../../components/ui/Button.js';
import { NOTICE_TOAST_MS } from '../../constants.js';
import { t, useLanguage } from '../../i18n/index.js';
import type { OfficeState } from '../../office/engine/officeState.js';
import { transport } from '../../transport/index.js';
import { FloatingToast } from '../FloatingToast.js';
import {
  bindNoticeOffice,
  dismissNoticeToast,
  KIND_LABEL,
  markNoticeRead,
  markReadFor,
  type Notice,
  NOTICE_ICON,
  noticeGoesTo,
  type NoticeKind,
  type NoticeTarget,
  setNoticeSettings,
  useNotices,
} from './notices.js';
import {
  listenForPushClicks,
  PUSH_HINT,
  pushSupport,
  resendPush,
  resendPushOnLanguage,
  subscribePush,
  unsubscribePush,
} from './push.js';

const MUG_PX = 28;

/** Open a notice's target; false while it is not there yet (a push opened the page). */
export type OpenTarget = (target: NoticeTarget) => boolean;

function Mug({ notice, getOfficeState }: { notice: Notice; getOfficeState: () => OfficeState }) {
  const ch = notice.agentId === null ? undefined : getOfficeState().characters.get(notice.agentId);
  return ch ? (
    <CharacterMugShot palette={ch.palette} hueShift={ch.hueShift} size={MUG_PX} />
  ) : (
    <span className="text-lg leading-none w-28 text-center">{NOTICE_ICON[notice.cause]}</span>
  );
}

const lineText = (n: Notice) => `${NOTICE_ICON[n.cause]} ${n.name} · ${n.text}`;

/** The newest notice for a few seconds; a tap opens where it came from. */
export function NoticeToast({
  getOfficeState,
  onOpen,
}: {
  getOfficeState: () => OfficeState;
  onOpen: OpenTarget;
}) {
  const { toast } = useNotices();
  useEffect(() => {
    bindNoticeOffice(getOfficeState);
    return () => bindNoticeOffice(null);
  }, [getOfficeState]);
  // A push notification's click: its url, or the service worker's message. Listened for once:
  // `onOpen` changes with every render of the app, and each change used to tear the listener down
  // with the retries of a target the office had not loaded yet (the url was already cleaned from
  // the address, so nothing asked again and the character was never followed).
  const openRef = useRef(onOpen);
  useEffect(() => {
    openRef.current = onOpen;
  }, [onOpen]);
  useEffect(() => resendPushOnLanguage(send), []);
  useEffect(
    () =>
      listenForPushClicks((t) => {
        const opened = openRef.current(t);
        if (opened) markReadFor(t); // the notice it came from is read, as a tap in the app
        return opened;
      }),
    [],
  );
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => dismissNoticeToast(toast.id), NOTICE_TOAST_MS);
    return () => clearTimeout(timer);
  }, [toast]);
  if (!toast) return null;
  return (
    <FloatingToast
      key={toast.id}
      testId="notice-toast"
      data-cause={toast.cause}
      data-agent-id={toast.agentId ?? undefined}
      className="w-max max-w-[min(420px,calc(100vw-32px))] cursor-pointer text-left"
      frameClassName="px-10 py-6 text-sm"
      onDismiss={() => dismissNoticeToast(toast.id)}
      onTap={() => {
        dismissNoticeToast(toast.id);
        markNoticeRead(toast);
        onOpen(noticeGoesTo(toast));
      }}
    >
      <div className="flex items-center gap-8" title={t('notice.open')}>
        <Mug notice={toast} getOfficeState={getOfficeState} />
        <span className="min-w-0 break-words">{lineText(toast)}</span>
      </div>
    </FloatingToast>
  );
}

function Row({
  label,
  note,
  on,
  onToggle,
}: {
  label: string;
  note?: string;
  on: boolean;
  onToggle: () => void;
}) {
  return (
    <div className="flex items-center gap-16 py-4">
      <div className="flex-1 min-w-0">
        <p className="text-base">{label}</p>
        {note && <p className="text-sm text-text-muted">{note}</p>}
      </div>
      <Button
        size="sm"
        variant={on ? 'active' : 'default'}
        aria-pressed={on}
        aria-label={label}
        onClick={onToggle}
      >
        {on ? t('notice.on') : t('notice.off')}
      </Button>
    </div>
  );
}

const send = (msg: Parameters<typeof transport.send>[0]) => transport.send(msg);

/** 알림 받기 (Web Push): this device gets the notices while no page of it is showing. */
function PushRow() {
  const { push, settings } = useNotices();
  useLanguage(); // its words follow the language; the push itself is re-sent by resendPushOnLanguage
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const support = pushSupport();
  const subscribed = push?.subscribed === true;
  // The kinds changed while subscribed: the daemon gets them (not on the first render).
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (subscribed && support === 'ok') void resendPush(settings, send);
  }, [settings.kinds, settings.subagents, settings.remoteTurnEnds]); // eslint-disable-line react-hooks/exhaustive-deps
  const hint =
    support !== 'ok'
      ? t(PUSH_HINT[support])
      : !push?.available
        ? t('notice.pushUnavailable')
        : null;
  return (
    <div className="mt-12 border-t border-border pt-8" data-testid="push-row">
      <div className="flex items-center gap-16 py-4">
        <div className="flex-1 min-w-0">
          <p className="text-base">{t('notice.push')}</p>
          <p className="text-sm text-text-muted">{t('notice.pushDescription')}</p>
        </div>
        <Button
          size="sm"
          variant={subscribed ? 'active' : 'default'}
          aria-pressed={subscribed}
          aria-label={t('notice.push')}
          disabled={busy || hint !== null}
          onClick={() => {
            setBusy(true);
            setError(null);
            const run = subscribed
              ? unsubscribePush(send)
              : subscribePush(push!.publicKey!, settings, send);
            run
              .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)))
              .finally(() => setBusy(false));
          }}
        >
          {subscribed ? t('notice.on') : t('notice.off')}
        </Button>
      </div>
      {(hint ?? error ?? push?.error) && (
        <p className="text-sm text-warning" data-testid="push-hint">
          {hint ?? error ?? push?.error}
        </p>
      )}
      {subscribed && (
        <Row
          label={t('notice.remoteControl')}
          note={t('notice.remoteControlNote')}
          on={settings.remoteTurnEnds}
          onToggle={() =>
            setNoticeSettings({ ...settings, remoteTurnEnds: !settings.remoteTurnEnds })
          }
        />
      )}
    </div>
  );
}

export function NoticeSettingsView() {
  const { settings } = useNotices();
  const kinds = Object.keys(KIND_LABEL) as NoticeKind[];
  return (
    <div className="px-10 pb-8 max-w-[420px]" data-testid="notice-settings">
      <Row
        label={t('notice.sound')}
        on={settings.sound}
        onToggle={() => setNoticeSettings({ ...settings, sound: !settings.sound })}
      />
      <label className="flex items-center gap-12 py-4">
        <span className="text-base shrink-0">{t('notice.volume')}</span>
        <input
          type="range"
          min={0}
          max={100}
          value={Math.round(settings.volume * 100)}
          aria-label={t('notice.volume')}
          disabled={!settings.sound}
          className="flex-1 accent-accent"
          onChange={(e) => setNoticeSettings({ ...settings, volume: Number(e.target.value) / 100 })}
        />
      </label>
      <h3 className="text-xs text-text-muted mt-8 mb-2">{t('notice.notifyWhen')}</h3>
      {kinds.map((kind) => (
        <Row
          key={kind}
          label={t(KIND_LABEL[kind])}
          on={settings.kinds[kind]}
          onToggle={() =>
            setNoticeSettings({
              ...settings,
              kinds: { ...settings.kinds, [kind]: !settings.kinds[kind] },
            })
          }
        />
      ))}
      <Row
        label={t('notice.subagents')}
        note={t('notice.subagentsNote')}
        on={settings.subagents}
        onToggle={() => setNoticeSettings({ ...settings, subagents: !settings.subagents })}
      />
      <p className="text-sm text-text-muted mt-8">{t('notice.cooldownNote')}</p>
      <PushRow />
    </div>
  );
}

import { type ReactNode, useCallback, useEffect, useState } from 'react';

import { Button } from '../../components/ui/Button.js';
import { Modal } from '../../components/ui/Modal.js';
import {
  ACCESS_PHASE_POLL_MS,
  ACCESS_RECHECK_FOR_MS,
  ACCESS_RECHECK_MS,
  ACCESS_SECRET_MASK,
} from '../../constants.js';
import { useIsMobile } from '../../hooks/useIsMobile.js';
import { t, type TranslationKey, useLanguage } from '../../i18n/index.js';
import { writeClipboardText } from '../../terminal/clipboard.js';
import { openExternal } from '../externalLinks.js';
import { type IconName, PixelIcon } from '../game/parts.js';
import { Icon, type LucideName } from '../icons/Icon.js';
import { useAgtyStore } from '../officeStore.js';
import { serverLine } from '../serverText.js';
import { AddDeviceButton, OutsideDeviceInvite } from './AddDevice.js';
import { type AdminSetup, canRunAdminSetup, runAdminSetup } from './adminSetup.js';
import { authFetch, type Me } from './authApi.js';
import { CustomAddressCard, type CustomStatus } from './CustomAddress.js';
import { canMoveFrom, phoneState } from './phoneAccess.js';
import type { ConnectorStatus } from './Remote.js';

type Connector = ConnectorStatus['connector'];
type Choice = 'local' | 'lan' | 'direct' | 'ssh' | 'duckdns' | 'tailscale' | 'funnel' | 'tunnel';
/** A row of 다른 방법: a way the daemon switches to, or the address the person already has. */
type Way = Choice | 'custom';
type Via = 'local' | 'lan' | 'direct' | 'tailscale' | 'funnel' | 'tunnel';
type Action =
  { kind: 'open'; url: string; label: string } | { kind: 'copy'; text: string; label: string };
interface Step {
  ok: boolean;
  text: string;
  /** A further line (a reason, a session seen, the next thing to do). */
  fix?: string;
  /** A typed Windows administrator action; the desktop app builds its own PowerShell. */
  admin?: AdminSetup;
  guide?: string;
  actions?: Action[];
  suggest?: Choice;
  /** The person says they ran `actions`: nothing on this PC can read the rule back. */
  confirm?: boolean;
  /** Passed, but not checkable from this PC. */
  unknown?: boolean;
}
/** How far a running setup has got (server remote/setup.ts SetupPhase). */
interface Phase {
  kind: string;
  at: number;
  total: number;
}
interface SetupResult {
  ok: boolean;
  steps: Step[];
  url?: string;
  connector?: Connector | 'duckdns' | 'funnel' | 'tunnel';
  pending?: boolean;
  test?: { checkedAt: number; steps?: Step[] };
  phase?: Phase;
}
interface AccessStatus extends ConnectorStatus {
  setup?: SetupResult | null;
  remoteTest?: { ok: boolean; checkedAt: number; url: string; steps?: Step[] } | null;
  maySetup: boolean;
  /** The card O6 and the other changes: this device may change connectors. */
  mayAct?: boolean;
  custom?: CustomStatus | null;
  start: boolean;
  direct:
    (NonNullable<ConnectorStatus['direct']> & { name: string | null; ip: string | null }) | null;
  /** A DuckDNS name saved on this PC, also while it runs by IP (never the token). */
  duckdns?: { name: string } | null;
  ssh?: { port: number; open: boolean; banner: string; user: string };
  tailscale?: { host: string; serving: { host: string; funnel: boolean } | null } | null;
}
const LOOPBACK = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/;
/** The three rows of 다른 방법, then the rare ones behind 더 보기 (the owner's pick, T-342 A). */
const MAIN: Way[] = ['duckdns', 'tailscale', 'direct'];
/** The first run (nothing chosen yet): the one-button way first. */
const FIRST: Way[] = ['direct', 'duckdns', 'tailscale'];
const RARE: Way[] = ['lan', 'ssh', 'tunnel', 'funnel', 'custom', 'local'];
/** How many rare ways 더 보기 names before "외 n개". */
const MORE_NAMED = 3;
/** Each way's outline icon and the pixel glyph 픽셀 감성 draws instead. */
const WAY_ICON: Record<Way, [LucideName, IconName]> = {
  duckdns: ['tag', 'pin'],
  tailscale: ['shield-check', 'shield'],
  direct: ['router', 'home'],
  lan: ['wifi', 'device'],
  ssh: ['square-terminal', 'term'],
  funnel: ['globe', 'eye'],
  tunnel: ['hourglass', 'clock'],
  custom: ['link', 'log'],
  local: ['lock', 'lock'],
};
/** One sentence per setup phase (remoteSetupPlan kinds, and the outside check); another kind draws the bar alone. */
const PHASE_TEXT: Partial<Record<string, TranslationKey>> = {
  direct: 'access.phase.direct',
  'tailscale-serve': 'access.phase.tailscale',
  'tailscale-funnel': 'access.phase.funnel',
  tunnel: 'access.phase.tunnel',
  switch: 'access.phase.switch',
  test: 'access.phase.test',
};
/** Targets that keep the current connection until their outside check passed. */
const REMOTE_TARGETS: Choice[] = ['direct', 'duckdns', 'tailscale', 'funnel', 'tunnel'];
const outsideOf = (status: AccessStatus) =>
  status.remoteTest?.ok ? status.remoteTest.url : status.direct?.enabled ? status.direct.url : null;
/** The address as shown: its secret path masked (copying takes the whole address). */
const masked = (url: string) => {
  const parsed = new URL(url);
  return parsed.pathname.length > 1 ? `${parsed.origin}/${ACCESS_SECRET_MASK}/` : parsed.href;
};
/** A step the person has to do something about (an install, a relay, a firewall rule). */
const needsHand = (step: Step) =>
  !!(step.guide || step.actions?.length || step.admin || step.confirm);

const CARD = 'border-ui border-(--win-line) rounded-ui-win bg-devroom-rail shadow-[var(--bevel)]';

function Caption({ children }: { children: ReactNode }) {
  return <h3 className="m-0 pl-2 text-2xs font-normal text-text-muted">{children}</h3>;
}

/** The ✔/✖ lines, folded: the page says the outcome in words first. */
function Details({ steps }: { steps: Step[] }) {
  return (
    <details className="mt-10 text-xs text-text-muted">
      <summary className="cursor-pointer w-fit">{t('access.details')}</summary>
      <div className="mt-8 text-text">
        <StepActions steps={steps} onSuggest={() => undefined} />
      </div>
    </details>
  );
}

function StepActions({
  steps,
  onSuggest,
  onAdminSuccess,
}: {
  steps: Step[];
  onSuggest: (choice: Choice) => void;
  onAdminSuccess?: () => Promise<void>;
}) {
  const [copied, setCopied] = useState('');
  const [adminMessage, setAdminMessage] = useState('');
  const [adminBusy, setAdminBusy] = useState(false);
  const runAdmin = async (request: AdminSetup) => {
    setAdminBusy(true);
    setAdminMessage('');
    try {
      const result = await runAdminSetup(request);
      if (result.canceled) setAdminMessage(t('access.admin.canceled'));
      else if (!result.ok) setAdminMessage(t('access.admin.failed', { code: result.exitCode }));
      else await onAdminSuccess?.();
    } catch {
      setAdminMessage(t('access.admin.error'));
    } finally {
      setAdminBusy(false);
    }
  };
  return (
    <ul className="m-0 p-0 list-none flex flex-col gap-6 text-xs" data-testid="access-steps">
      {steps.map((step, index) => (
        <li key={index} className="flex flex-col gap-3">
          <span className={step.ok ? 'text-accent-text' : 'text-text'}>
            {step.unknown ? '?' : step.ok ? '✔' : '✖'} {serverLine(step.text)}
          </span>
          {step.fix && (
            <p className="m-0 whitespace-pre-wrap text-text-muted">
              {step.fix.split('\n').map(serverLine).join('\n')}
            </p>
          )}
          {step.guide && (
            <p className="m-0 whitespace-pre-wrap text-text-muted">
              {step.guide.split('\n').map(serverLine).join('\n')}
            </p>
          )}
          {step.admin && canRunAdminSetup() && (
            <div className="flex flex-col gap-3">
              <Button
                size="sm"
                variant="accent"
                disabled={adminBusy}
                onClick={() => void runAdmin(step.admin!)}
                data-testid="access-run-admin"
              >
                {t('access.admin.run')}
              </Button>
              {adminMessage && (
                <p className="m-0 text-xs text-red-400" role="alert">
                  {adminMessage}
                </p>
              )}
            </div>
          )}
          {(step.actions ?? []).map((action, item) => (
            <div key={item} className="flex flex-col gap-3">
              {action.kind === 'copy' && (
                <pre
                  className="m-0 p-6 text-xs bg-bg-dark border-ui border-border rounded-ui-card whitespace-pre-wrap break-all select-text"
                  data-testid="access-commands"
                >
                  {action.text}
                </pre>
              )}
              <Button
                size="sm"
                onClick={() => {
                  if (action.kind === 'open') openExternal(action.url);
                  else void writeClipboardText(action.text).then(() => setCopied(action.label));
                }}
              >
                {copied === action.label ? t('access.copied') : serverLine(action.label)}
              </Button>
            </div>
          ))}
          {step.suggest && (
            <Button size="sm" variant="accent" onClick={() => onSuggest(step.suggest!)}>
              {t('access.otherMethod', { name: t(`access.card.${step.suggest}.title`) })}
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}

export function AccessPanel({
  onSwitched,
  start = false,
}: {
  onSwitched?: (to: Connector) => void;
  start?: boolean;
}) {
  const language = useLanguage();
  const phone = useIsMobile();
  const [status, setStatus] = useState<AccessStatus | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<Choice | null>(null);
  const [run, setRun] = useState<SetupResult | null>(null);
  const [busy, setBusy] = useState(false);
  /** A press (not a timed re-check) is in flight: its page draws the bar. */
  const [running, setRunning] = useState(false);
  const [phase, setPhase] = useState<Phase | null>(null);
  /** The step lines the server has so far, while running (behind 자세히). */
  const [live, setLive] = useState<Step[]>([]);
  const [waiting, setWaiting] = useState<{
    choice: Choice;
    until: number;
    confirmCut: boolean;
  } | null>(null);
  /** S6: the server asked first — this change would cut the page's own connection. */
  const [cut, setCut] = useState<{ choice: Choice; via: Via } | null>(null);
  /** LAN is deliberately a second, informed choice before opening a listener. */
  const [lanWarning, setLanWarning] = useState(false);
  const [duckdnsName, setDuckdnsName] = useState('');
  const [duckdnsToken, setDuckdnsToken] = useState('');
  /** Ways in this PC already has (a read-only scan, once per open): they show as row states. */
  const [existing, setExisting] = useState<Step[] | null>(null);
  /** The way whose own page is open in this window (null: the three zones). */
  const [page, setPage] = useState<Way | null>(null);
  const [more, setMore] = useState(false);
  const [copied, setCopied] = useState(false);
  /** T-351: the phone's move failed because this browser does not hold the device key. */
  const [lostKey, setLostKey] = useState(false);
  /** The phone's folds: the ways (방법 보기) and the invitation (다른 기기 추가). */
  const [ways, setWays] = useState(false);
  const [adding, setAdding] = useState(false);

  const load = useCallback(async () => {
    try {
      const [loaded, identity] = await Promise.all([
        authFetch<AccessStatus>('/api/agty/connector?access=1'),
        authFetch<Me>('/api/auth/me'),
      ]);
      setStatus(loaded);
      setMe(identity);
      setError('');
      return { loaded, identity };
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return null;
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    authFetch<{ found: Step[] }>('/api/agty/connector/existing').then(
      (r) => setExisting(r.found),
      () => setExisting([]),
    );
  }, []);

  const move = useCallback(async () => {
    try {
      const { url } = await authFetch<{ url: string }>('/api/auth/move-code', { method: 'POST' });
      window.location.assign(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setLostKey((err as { stepUp?: string }).stepUp === 'lostKey');
    }
  }, []);

  const setup = useCallback(
    async (choice: Choice, retry = false, confirmCut = false, firewallDone = false) => {
      setSelected(choice);
      setBusy(true);
      // A timed re-check keeps what the page shows (the step to do) until its answer comes.
      if (!retry) {
        setRun(null);
        setPhase(null);
        setLive([]);
        setRunning(true);
      }
      try {
        const result = await authFetch<SetupResult>('/api/agty/connector/setup', {
          method: 'POST',
          body: {
            choice,
            ...(confirmCut ? { confirmCut: true } : {}),
            ...(firewallDone ? { firewallDone: true } : {}),
            ...(choice === 'duckdns' && duckdnsName && duckdnsToken
              ? { duckdnsName, duckdnsToken }
              : {}),
          },
        });
        setRun(result);
        if (result.pending)
          setWaiting((previous) =>
            previous?.choice === choice && retry
              ? previous
              : { choice, until: Date.now() + ACCESS_RECHECK_FOR_MS, confirmCut },
          );
        else setWaiting(null);
        if (result.ok && result.connector && result.connector !== 'tunnel')
          onSwitched?.(
            result.connector === 'duckdns'
              ? 'direct'
              : result.connector === 'funnel'
                ? 'tailscale'
                : result.connector,
          );
        const fresh = await load();
        // This page's own connection closes in a few seconds: move only with the server-approved target.
        if (confirmCut && result.ok) {
          if (
            fresh?.identity.moveTo &&
            fresh.identity.deviceId &&
            new URL(fresh.identity.moveTo).origin !== window.location.origin
          )
            await move();
        }
      } catch (err) {
        const answer = err as Error & { status?: number; data?: { error?: string; via?: Via } };
        if (answer.status === 409 && answer.data?.error === 'cut') {
          setCut({ choice, via: answer.data.via ?? 'local' });
          setRun(null);
          setWaiting(null);
          return;
        }
        setRun({
          ok: false,
          steps: [{ ok: false, text: err instanceof Error ? err.message : String(err) }],
        });
        setWaiting(null);
      } finally {
        setBusy(false);
        setRunning(false);
      }
    },
    [duckdnsName, duckdnsToken, load, move, onSwitched],
  );

  useEffect(() => {
    if (!waiting || busy) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      if (Date.now() >= waiting.until) {
        setWaiting(null);
        return;
      }
      void setup(waiting.choice, true, waiting.confirmCut);
    }, ACCESS_RECHECK_MS);
    return () => window.clearInterval(timer);
  }, [waiting, busy, setup]);

  // The POST answers only at the end: meanwhile the bar follows the server's phase.
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => {
      authFetch<{ setup?: SetupResult | null }>('/api/agty/connector').then(
        (read) => {
          setPhase(read.setup?.phase ?? null);
          setLive(read.setup?.steps ?? []);
        },
        () => undefined,
      );
    }, ACCESS_PHASE_POLL_MS);
    return () => window.clearInterval(timer);
  }, [running]);

  /** A suggestion (another way) opens that way's page, fresh. */
  const moveTo = (choice: Choice) => {
    setRun(null);
    setWaiting(null);
    setSelected(choice);
    setPage(choice);
  };
  if (!status)
    return (
      <p className="m-0 px-20 pb-20 text-sm" data-testid="access-panel">
        {error || t('access.loading')}
      </p>
    );
  const outside = outsideOf(status);
  const canMove = canMoveFrom(me, window.location.origin);
  /** T-351: the phone's own page (the first-run window keeps the T-342 zones). */
  const phoneLayout = phone && !start;
  const active = (way: Way) =>
    way === 'custom'
      ? !!status.custom?.preferred
      : way === 'duckdns'
        ? status.connector === 'direct' && !!status.direct?.name
        : way === 'direct'
          ? status.connector === 'direct' && !status.direct?.name
          : way === 'tunnel'
            ? !!status.remoteTest?.ok && status.remoteTest.url.includes('trycloudflare.com')
            : way === 'tailscale'
              ? status.connector === 'tailscale' && !status.tailscale?.serving?.funnel
              : way === 'funnel'
                ? status.connector === 'tailscale' && !!status.tailscale?.serving?.funnel
                : way === 'ssh'
                  ? false
                  : status.connector === way;
  /** A DuckDNS name is saved while this PC runs by IP: switching keeps the address when the IP changes. */
  const hint = !!status.duckdns && status.connector === 'direct' && !status.direct?.name;
  const found = new Set((existing ?? []).map((step) => step.suggest));
  const title = (way: Way) => t(`access.card.${way}.title`);
  const clock = (at: number) =>
    new Date(at).toLocaleTimeString(language === 'ko' ? 'ko-KR' : 'en-US', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  const current = (['duckdns', 'direct', 'funnel', 'tailscale', 'tunnel', 'lan'] as const).find(
    active,
  );
  const verified =
    !!status.remoteTest?.ok && !status.remoteTest.steps?.some((step) => step.unknown);
  const shownUrl =
    outside ??
    (status.connector === 'local'
      ? null
      : status.lanUrl && status.connector === 'lan'
        ? status.lanUrl
        : status.canonicalUrl);
  const host = (url: string) => new URL(url).host;
  const badge = (at: number) => (
    <span className="inline-flex items-center gap-5 text-devroom-ok" role="status">
      <Icon name="circle-check" size={14} pixel={<PixelIcon name="check" size={10} />} />
      {t('access.outside.verified', { time: clock(at) })}
    </span>
  );
  const addressBox = (url: string, margin: string) => (
    <div
      className={`flex items-center gap-8 h-44 ${margin} pl-14 pr-6 bg-devroom-card border-ui border-devroom-box-line rounded-ui-win shadow-[var(--bevel-in)]`}
    >
      <span className="flex-1 min-w-0 font-mono text-[calc(var(--text-xs)*var(--ui-face-adjust))] truncate">
        {masked(url)}
      </span>
      <Button
        size={phone ? 'icon_md' : 'md'}
        className="text-xs"
        aria-label={t('auth.copyAddress')}
        onClick={() => void writeClipboardText(url).then(setCopied)}
      >
        <Icon name="copy" size={14} pixel={null} />
        {!phone && (copied ? t('access.copied') : t('auth.copyAddress'))}
      </Button>
    </div>
  );

  const stateOf = (way: Way): ReactNode => {
    const plain = (text: string, accent = false) => (
      <span
        className={`text-xs whitespace-nowrap ${accent ? 'text-accent-text font-(--ui-weight-strong)' : 'text-text-muted'}`}
      >
        {text}
      </span>
    );
    if (active(way))
      return (
        <span className="inline-flex items-center gap-6 h-24 px-10 rounded-ui-pill bg-review-add-bg text-devroom-ok text-2xs font-(--ui-weight-strong) whitespace-nowrap">
          <i className="size-6 rounded-ui-pill bg-devroom-ok" />
          {t('access.inUse')}
        </span>
      );
    // While the hint names the saved name, the row does not name it a second time.
    if (way === 'duckdns')
      return status.duckdns && !hint ? plain(t('access.state.saved'), true) : null;
    if (way === 'ssh')
      return status.ssh?.open || found.has('ssh') ? plain(t('access.state.here')) : null;
    if (way === 'tailscale')
      return found.has('tailscale')
        ? plain(t('access.state.here'))
        : start
          ? null
          : plain(t('access.notConfigured'));
    return null;
  };

  const wayIcon = (way: Way) => (
    <span className="size-36 shrink-0 flex items-center justify-center rounded-ui-card bg-devroom-box border-ui border-devroom-card-line text-text">
      <Icon name={WAY_ICON[way][0]} size={18} pixel={<PixelIcon name={WAY_ICON[way][1]} />} />
    </span>
  );
  const chevron = (name: 'chevron-right' | 'chevron-down') => (
    <span className="flex text-text-muted">
      <Icon
        name={name}
        size={16}
        pixel={
          <PixelIcon
            name="next"
            size={10}
            className={name === 'chevron-right' ? '-rotate-90' : ''}
          />
        }
      />
    </span>
  );
  const row = (way: Way) => (
    <button
      type="button"
      key={way}
      onClick={() => setPage(way)}
      className="w-full grid grid-cols-[36px_minmax(0,1fr)_auto_16px] gap-x-12 items-center min-h-62 px-14 py-10 text-left bg-transparent border-0 [&+&]:border-t-ui [&+&]:border-(--win-line) cursor-pointer hover:bg-white/3"
      data-testid={`access-card-${way}`}
    >
      {wayIcon(way)}
      <span className="min-w-0">
        <span className="block text-sm font-(--ui-weight-strong) text-devroom-title">
          {title(way)}
        </span>
        <span className="block mt-1 text-xs text-text-muted">{t(`access.way.${way}.say`)}</span>
      </span>
      <span data-testid={`access-state-${way}`}>{stateOf(way)}</span>
      {chevron('chevron-right')}
    </button>
  );

  // Zone 1, 지금: one sentence, the way and its address, the check time, at most one hint.
  const nowZone = (
    <section className="flex flex-col gap-8 min-w-0" data-testid="access-one-click">
      <Caption>{t(phoneLayout ? 'access.phone.zone' : 'access.zone.now')}</Caption>
      <div
        className={`${CARD} overflow-hidden ${outside ? 'border-devroom-resolved-line bg-devroom-resolved-bg' : ''}`}
      >
        <div className="grid grid-cols-[44px_minmax(0,1fr)] gap-x-14 items-center px-18 pt-16 pb-14">
          <span
            className={`size-44 rounded-ui-pill flex items-center justify-center ${outside ? 'bg-review-add-bg text-devroom-ok' : 'bg-devroom-box text-text-muted'}`}
          >
            <Icon
              name={outside ? 'globe' : 'monitor'}
              size={22}
              pixel={<PixelIcon name={outside ? 'eye' : 'home'} />}
            />
          </span>
          <div className="min-w-0">
            <p
              className="m-0 text-lg font-(--ui-weight-strong) text-devroom-title"
              data-testid={current ? undefined : 'access-current'}
            >
              {outside
                ? t('access.now.open')
                : status.connector === 'local'
                  ? t('access.now.local')
                  : status.connector === 'lan'
                    ? t('access.now.lan')
                    : t('access.now.unchecked')}
            </p>
            {current ? (
              <p className="m-0 mt-2 flex flex-wrap items-center gap-x-6 text-xs text-text-muted">
                <b className="text-text font-(--ui-weight-strong)" data-testid="access-current">
                  {title(current)}
                </b>
                {verified && outside && (
                  <>
                    <span>·</span>
                    {badge(status.remoteTest!.checkedAt)}
                  </>
                )}
              </p>
            ) : (
              status.connector === 'local' && (
                <p className="m-0 mt-2 text-xs text-text-muted">{t('access.start.help')}</p>
              )
            )}
          </div>
        </div>
        {shownUrl && addressBox(shownUrl, 'mx-18 mb-16')}
        {/* The phone changes ways behind 방법 보기 only (T-351): no hint on its first screen. */}
        {hint && !phoneLayout && (
          <div
            className={`grid gap-x-10 items-center px-18 py-14 bg-accent/10 border-t-ui border-accent/30 ${phone ? 'grid-cols-[22px_minmax(0,1fr)] gap-y-12' : 'grid-cols-[22px_minmax(0,1fr)_auto]'}`}
          >
            <span className="self-start mt-2 flex text-accent-text">
              <Icon name="sparkles" size={18} pixel={<PixelIcon name="star" />} />
            </span>
            <p className="m-0 text-xs">
              {t('access.hint.duckdns').split('{name}')[0]}
              <b className="font-(--ui-weight-strong) text-devroom-title">{status.duckdns!.name}</b>
              {t('access.hint.duckdns').split('{name}')[1]}
            </p>
            {status.maySetup && (
              <Button
                size="md"
                variant="accent"
                className={`text-xs ${phone ? 'col-span-2' : ''}`}
                disabled={busy}
                onClick={() => {
                  setPage('duckdns');
                  void setup('duckdns');
                }}
              >
                <Icon name="arrow-right-left" size={14} pixel={null} />
                {t('access.hint.switch')}
              </Button>
            )}
          </div>
        )}
        {error && (
          <p className="m-0 px-18 pb-14 text-xs text-red-400" role="alert">
            {error}
          </p>
        )}
      </div>
    </section>
  );

  const invite = outside ? (
    <OutsideDeviceInvite targetUrl={outside} phone={phone} />
  ) : (
    <div className="grid grid-cols-[72px_minmax(0,1fr)] gap-x-20 items-center p-16">
      <span className="size-72 flex items-center justify-center rounded-ui-card border-ui border-dashed border-devroom-card-line text-text-muted">
        <Icon name="smartphone" size={28} pixel={<PixelIcon name="device" />} />
      </span>
      <div className="flex flex-col items-start gap-4 min-w-0">
        <p className="m-0 text-sm">{t('access.devices.waiting')}</p>
        <p className="m-0 text-xs text-text-muted">{t('access.devices.waitingHelp')}</p>
        {/* A device on this Wi-Fi registers here; it never touches the connector. */}
        <AddDeviceButton zIndex={70} />
      </div>
    </div>
  );

  // Zone 2, 폰·노트북 추가: the invitation for the outside address; on another address, the move.
  const devicesZone = (
    <section className="flex flex-col gap-8 min-w-0">
      <Caption>{t('access.zone.devices')}</Caption>
      <div className={CARD}>
        {canMove ? (
          <div className="flex flex-col gap-12 p-16">
            <p className="m-0 text-sm">
              {t('access.devices.moveHelp').split('{host}')[0]}
              <b className="font-(--ui-weight-strong)">{window.location.host}</b>
              {t('access.devices.moveHelp').split('{host}')[1]}
            </p>
            <Button
              size="md"
              variant="accent"
              className="w-full text-sm"
              onClick={() => void move()}
            >
              <Icon name="arrow-right" size={14} pixel={null} />
              {t('access.outside.move')}
            </Button>
          </div>
        ) : (
          invite
        )}
      </div>
    </section>
  );

  // Zone 3, 다른 방법: one row per way; the rare ones behind 더 보기.
  const waysZone = (
    <section className="flex flex-col gap-8 min-w-0">
      <Caption>{t(start ? 'access.zone.start' : 'access.zone.ways')}</Caption>
      <div className={`${CARD} overflow-hidden`}>
        {(start ? FIRST : MAIN).map(row)}
        {more && RARE.map(row)}
        {!more && (
          <button
            type="button"
            onClick={() => setMore(true)}
            className="w-full grid grid-cols-[minmax(0,1fr)_16px] items-center min-h-44 pl-62 pr-14 text-left bg-transparent border-0 border-t-ui border-(--win-line) cursor-pointer hover:bg-white/3"
            data-testid="access-more"
          >
            <span className="truncate text-xs font-(--ui-weight-strong)">
              {t('access.more')}
              <span className="ml-6 font-normal text-text-muted">
                {t('access.moreNames', {
                  names: RARE.slice(0, MORE_NAMED).map(title).join(', '),
                  n: RARE.length - MORE_NAMED,
                })}
              </span>
            </span>
            {chevron('chevron-down')}
          </button>
        )}
      </div>
    </section>
  );

  // T-351, the phone: 이 폰 (where this phone is open, the move when the address changed),
  // the ways behind 방법 보기 (changed on the PC), the invitation behind 다른 기기 추가.
  const here = phoneState(window.location.origin, outside, me, lostKey);
  const strong = (key: TranslationKey, bold: TranslationKey) => {
    const [before, after] = t(key).split('{b}');
    return (
      <>
        {before}
        <b className="font-(--ui-weight-strong) text-devroom-title">{t(bold)}</b>
        {after}
      </>
    );
  };
  const disc = (name: LucideName, pixel: IconName, tone: string) => (
    <span className={`size-44 rounded-ui-pill flex items-center justify-center ${tone}`}>
      <Icon name={name} size={22} pixel={<PixelIcon name={pixel} />} />
    </span>
  );
  const boxIcon = (name: LucideName, pixel: IconName, dashed = false) => (
    <span
      className={`size-36 shrink-0 flex items-center justify-center rounded-ui-card border-ui border-devroom-card-line text-text ${dashed ? 'border-dashed' : 'bg-devroom-box'}`}
    >
      <Icon name={name} size={18} pixel={<PixelIcon name={pixel} />} />
    </span>
  );
  const newUrl = here === 'moved' || here === 'lostKey' ? me!.moveTo! : '';
  const newVerified =
    verified && !!outside && !!newUrl && new URL(outside).origin === new URL(newUrl).origin;
  const thisPhone =
    here === 'other' ? (
      nowZone
    ) : (
      <section
        className="flex flex-col gap-8 min-w-0"
        data-testid="access-this-phone"
        data-state={here}
      >
        <Caption>{t('access.phone.zone')}</Caption>
        {here === 'outside' ? (
          <div
            className={`${CARD} overflow-hidden border-devroom-resolved-line bg-devroom-resolved-bg`}
          >
            <div className="grid grid-cols-[44px_minmax(0,1fr)] gap-x-14 items-center px-14 pt-14 pb-12">
              {disc('smartphone', 'device', 'bg-review-add-bg text-devroom-ok')}
              <div className="min-w-0">
                <p className="m-0 text-lg font-(--ui-weight-strong) text-devroom-title">
                  {t('access.phone.outside')}
                </p>
                <p className="m-0 mt-2 flex flex-wrap items-center gap-x-6 text-xs text-text-muted">
                  {current && (
                    <b className="text-text font-(--ui-weight-strong)" data-testid="access-current">
                      {title(current)}
                    </b>
                  )}
                  {verified && (
                    <>
                      {current && <span>·</span>}
                      {badge(status.remoteTest!.checkedAt)}
                    </>
                  )}
                </p>
              </div>
            </div>
            {addressBox(outside!, 'mx-14 mb-12')}
            <p className="m-0 px-14 pb-14 text-xs text-text-muted">
              {t('access.phone.outsideFoot')}
            </p>
          </div>
        ) : (
          <div className={`${CARD} overflow-hidden border-devroom-accent-line bg-accent/10`}>
            <div className="grid grid-cols-[44px_minmax(0,1fr)] gap-x-14 items-center px-14 pt-14 pb-12">
              {disc('arrow-right', 'right', 'bg-accent text-white shadow-[var(--bevel)]')}
              <div className="min-w-0">
                <p className="m-0 text-lg font-(--ui-weight-strong) text-devroom-title">
                  {t('access.phone.moved')}
                </p>
                <p className="m-0 mt-2 text-xs">
                  {t('access.phone.moveHelp').split('{host}')[0]}
                  <b className="font-(--ui-weight-strong)">{window.location.host}</b>
                  {t('access.phone.moveHelp').split('{host}')[1]}
                </p>
              </div>
            </div>
            <p className="m-0 mx-14 mb-8 flex flex-wrap items-center gap-x-6 text-2xs text-text-muted">
              <span>{t('access.phone.newAddress')}</span>
              {current && (
                <b className="text-text font-(--ui-weight-strong)" data-testid="access-current">
                  {title(current)}
                </b>
              )}
              {newVerified && (
                <>
                  <span>·</span>
                  {badge(status.remoteTest!.checkedAt)}
                </>
              )}
            </p>
            {addressBox(newUrl, 'mx-14 mb-12')}
            <div className="mx-14 mb-12">
              <Button
                size="md"
                variant="accent"
                className="w-full text-sm"
                disabled={here === 'lostKey'}
                onClick={() => void move()}
              >
                <Icon name="arrow-right" size={14} pixel={null} />
                {t('access.phone.move')}
              </Button>
            </div>
            {here === 'lostKey' ? (
              <div
                className="mx-14 mb-14 p-14 border-ui border-devroom-bad/30 rounded-ui-win bg-review-del-bg/60"
                role="alert"
                data-testid="access-move-failed"
              >
                <p className="m-0 flex items-center gap-8 text-sm font-(--ui-weight-strong) text-devroom-title">
                  <span className="flex text-devroom-bad">
                    <Icon name="circle-x" size={17} pixel="x" />
                  </span>
                  {t('access.phone.failTitle')}
                </p>
                <p className="m-0 mt-4 text-xs">{t('access.move.lostKey')}</p>
                <ol className="m-0 mt-12 p-0 list-none flex flex-col gap-10">
                  {[
                    strong('access.phone.step1', 'access.phone.step1Bold'),
                    strong('access.phone.step2', 'access.phone.step2Bold'),
                  ].map((text, index) => (
                    <li
                      key={index}
                      className="grid grid-cols-[22px_minmax(0,1fr)] gap-x-10 text-xs"
                    >
                      <span className="size-22 rounded-ui-pill flex items-center justify-center bg-accent text-white text-2xs font-(--ui-weight-strong)">
                        {index + 1}
                      </span>
                      <span>{text}</span>
                    </li>
                  ))}
                </ol>
                <p className="m-0 mt-10 text-2xs text-text-muted">{t('access.phone.noCamera')}</p>
                <Button
                  size="md"
                  className="mt-12 w-full text-sm"
                  onClick={() => openExternal(newUrl)}
                >
                  <Icon name="link" size={14} pixel={null} />
                  {t('access.phone.openNew')}
                </Button>
              </div>
            ) : (
              <>
                {error && (
                  <p className="m-0 mx-14 mb-8 text-xs text-red-400" role="alert">
                    {error}
                  </p>
                )}
                <p
                  className="m-0 mx-14 mb-14 grid grid-cols-[16px_minmax(0,1fr)] gap-x-8 text-xs text-text-muted"
                  data-testid="access-move-fallback"
                >
                  <span className="mt-2 flex">
                    <Icon name="camera" size={15} pixel={null} />
                  </span>
                  {t('access.phone.fallback')}
                </p>
              </>
            )}
          </div>
        )}
      </section>
    );
  const onPcZone = (
    <section className="min-w-0" data-testid="access-on-pc">
      <div className={`${CARD} overflow-hidden`}>
        <div className="grid grid-cols-[36px_minmax(0,1fr)] gap-x-12 items-center min-h-64 px-12 py-10">
          {boxIcon('monitor', 'home', true)}
          <span className="min-w-0">
            <span className="block text-sm font-(--ui-weight-strong) text-devroom-title">
              {t('access.phone.onPc')}
            </span>
            <span className="block mt-1 text-xs text-text-muted">{t('access.phone.onPcHelp')}</span>
          </span>
        </div>
        <button
          type="button"
          onClick={() => setWays(!ways)}
          aria-expanded={ways}
          className="w-full grid grid-cols-[minmax(0,1fr)_16px] items-center min-h-48 pl-60 pr-12 text-left bg-transparent border-0 border-t-ui border-(--win-line) cursor-pointer hover:bg-white/3"
          data-testid="access-ways-open"
        >
          <span className="truncate text-xs font-(--ui-weight-strong)">
            {t('access.phone.ways')}
            <span className="ml-6 font-normal text-text-muted">
              {t('access.moreNames', { names: MAIN.map(title).join(', '), n: RARE.length })}
            </span>
          </span>
          {chevron(ways ? 'chevron-down' : 'chevron-right')}
        </button>
      </div>
    </section>
  );
  const addZone = (
    <section className="min-w-0" data-testid="access-add-device">
      <div className={`${CARD} overflow-hidden`}>
        <button
          type="button"
          onClick={() => setAdding(!adding)}
          aria-expanded={adding}
          className="w-full grid grid-cols-[36px_minmax(0,1fr)_16px] gap-x-12 items-center min-h-64 px-12 py-10 text-left bg-transparent border-0 cursor-pointer hover:bg-white/3"
          data-testid="access-add-device-open"
        >
          {boxIcon('qr-code', 'grid')}
          <span className="min-w-0">
            <span className="block text-sm font-(--ui-weight-strong) text-devroom-title">
              {t('access.phone.add')}
            </span>
            <span className="block mt-1 text-xs text-text-muted">{t('access.phone.addHelp')}</span>
          </span>
          {chevron(adding ? 'chevron-down' : 'chevron-right')}
        </button>
        {/* Making the code needs the step-up too: it is asked for only when the person opens this. */}
        {adding && <div className="border-t-ui border-(--win-line)">{invite}</div>}
      </div>
    </section>
  );

  return (
    <div
      className={`flex flex-col gap-22 min-w-0 ${phone ? 'pb-10' : 'w-[640px] max-w-full px-20 pb-22'}`}
      data-testid="access-panel"
    >
      {page ? (
        <WayPage
          way={page}
          status={status}
          title={title(page)}
          onBack={() => setPage(null)}
          running={running && selected === page}
          busy={busy}
          run={selected === page ? run : null}
          phase={phase}
          live={live}
          active={active(page)}
          duckdns={{
            name: duckdnsName,
            token: duckdnsToken,
            setName: setDuckdnsName,
            setToken: setDuckdnsToken,
          }}
          onChoose={() =>
            page === 'lan' ? setLanWarning(true) : page !== 'custom' && void setup(page)
          }
          onSetup={(retry, firewallDone) =>
            page !== 'custom' && void setup(page, retry, false, firewallDone)
          }
          onSuggest={moveTo}
          onLoad={load}
          verifiedAt={clock}
          keptHost={host(status.canonicalUrl)}
        />
      ) : phoneLayout ? (
        <>
          {thisPhone}
          {onPcZone}
          {ways && waysZone}
          {addZone}
        </>
      ) : (
        <>
          {nowZone}
          {devicesZone}
          {waysZone}
        </>
      )}
      {cut && (
        <Modal isOpen onClose={() => setCut(null)} title={t('access.cut.title')} zIndex={80}>
          <div
            className="px-10 pb-10 flex flex-col gap-8 text-sm max-w-[480px]"
            data-testid="access-cut"
          >
            <p className="m-0">{t('access.cut.body', { name: t(`access.via.${cut.via}`) })}</p>
            {REMOTE_TARGETS.includes(cut.choice) && (
              <p className="m-0 text-text-muted">{t('access.cut.remote')}</p>
            )}
            <div className="flex flex-wrap gap-6 justify-end">
              <Button size="sm" onClick={() => setCut(null)}>
                {t('access.cut.keep')}
              </Button>
              <Button
                size="sm"
                variant="accent"
                onClick={() => {
                  const { choice } = cut;
                  setCut(null);
                  void setup(choice, false, true);
                }}
              >
                {t('access.cut.confirm')}
              </Button>
            </div>
          </div>
        </Modal>
      )}
      {lanWarning && (
        <Modal
          isOpen
          onClose={() => setLanWarning(false)}
          title={t('access.lanWarning.title')}
          zIndex={80}
        >
          <div
            className="px-10 pb-10 flex flex-col gap-8 text-sm max-w-[480px]"
            data-testid="access-lan-warning"
          >
            <p className="m-0">{t('access.lanWarning.body')}</p>
            <p className="m-0 text-text-muted">{t('access.lanWarning.prefer')}</p>
            <div className="flex flex-wrap gap-6 justify-end">
              <Button size="sm" onClick={() => setLanWarning(false)}>
                {t('access.lanWarning.cancel')}
              </Button>
              <Button
                size="sm"
                variant="accent"
                disabled={busy}
                onClick={() => {
                  setLanWarning(false);
                  void setup('lan');
                }}
              >
                {t('access.lanWarning.confirm')}
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

/** One way's own page in the same window: what it needs in plain words, its one button, and while it runs one bar. */
function WayPage({
  way,
  status,
  title,
  onBack,
  running,
  busy,
  run,
  phase,
  live,
  active,
  duckdns,
  onChoose,
  onSetup,
  onSuggest,
  onLoad,
  verifiedAt,
  keptHost,
}: {
  way: Way;
  status: AccessStatus;
  title: string;
  onBack: () => void;
  running: boolean;
  busy: boolean;
  run: SetupResult | null;
  phase: Phase | null;
  live: Step[];
  active: boolean;
  duckdns: {
    name: string;
    token: string;
    setName: (v: string) => void;
    setToken: (v: string) => void;
  };
  onChoose: () => void;
  /** A timed or pressed re-check (`retry`), or a fresh run (with the firewall acknowledged). */
  onSetup: (retry: boolean, firewallDone?: boolean) => void;
  onSuggest: (choice: Choice) => void;
  onLoad: () => Promise<unknown>;
  verifiedAt: (at: number) => string;
  keptHost: string;
}) {
  const tailscaleOn = !!status.tailscale;
  const sshHere = !!status.ssh?.open;
  const needs: Array<[boolean, string, string]> =
    way === 'duckdns'
      ? [
          [
            !!status.duckdns,
            t('access.need.duckdns'),
            status.duckdns
              ? t('access.need.duckdnsSaved', { name: status.duckdns.name })
              : t('access.need.duckdnsNew'),
          ],
          [false, t('access.need.router'), t('access.need.routerSame')],
        ]
      : way === 'direct'
        ? [[false, t('access.need.router'), t('access.need.routerAuto')]]
        : way === 'tailscale'
          ? [
              [tailscaleOn, t('access.need.tailscale'), t('access.need.tailscaleNote')],
              [false, t('access.need.tailscalePhone'), t('access.need.tailscalePhoneNote')],
            ]
          : way === 'funnel'
            ? [
                [tailscaleOn, t('access.need.tailscale'), t('access.need.tailscaleNote')],
                [false, t('access.need.funnel'), t('access.need.funnelNote')],
              ]
            : way === 'lan'
              ? [[false, t('access.need.wifi'), t('access.need.wifiNote')]]
              : way === 'ssh'
                ? [
                    [false, t('access.need.terminal'), t('access.need.terminalNote')],
                    [
                      sshHere,
                      t('access.need.sshd'),
                      sshHere ? t('access.need.sshdHere') : t('access.need.sshdNew'),
                    ],
                  ]
                : way === 'tunnel'
                  ? [[false, t('access.need.cloudflared'), t('access.need.cloudflaredNote')]]
                  : [];
  const failed = run && !run.ok && !run.pending && !run.steps.some(needsHand) ? run : null;
  const failing = failed && [...failed.steps].reverse().find((step) => !step.ok);
  const suggestion = failed?.steps.find((step) => step.suggest)?.suggest;
  const phaseText = phase && PHASE_TEXT[phase.kind];
  const next =
    phase?.kind === 'direct'
      ? way === 'duckdns'
        ? t('access.phase.duckdnsNext')
        : t('access.phase.directNext')
      : null;

  return (
    <section className="flex flex-col gap-16 min-w-0" data-testid={`access-card-${way}`}>
      <div className="flex items-center gap-6 -ml-6">
        <Button
          variant="ghost"
          size="icon_md"
          aria-label={t('access.back')}
          onClick={onBack}
          data-testid="access-back"
        >
          <Icon name="arrow-left" size={18} pixel="<" />
        </Button>
        <h3 className="m-0 text-lg font-(--ui-weight-strong) text-devroom-title">{title}</h3>
      </div>
      <p className="m-0 text-sm">
        {t(
          way === 'duckdns' || way === 'funnel'
            ? `access.way.${way}.page`
            : `access.way.${way}.say`,
        )}
      </p>
      {needs.length > 0 && (
        <div className="flex flex-col gap-8">
          <Caption>{t('access.requirements')}</Caption>
          {needs.map(([ok, label, note]) => (
            <p key={label} className="m-0 flex items-center gap-10 text-sm">
              <span
                className={`size-22 shrink-0 flex items-center justify-center rounded-ui-pill ${ok ? 'bg-review-add-bg text-devroom-ok' : 'border-ui border-devroom-card-line text-text-muted'}`}
              >
                <Icon
                  name={ok ? 'check' : 'chevron-right'}
                  size={13}
                  pixel={ok ? <PixelIcon name="check" size={10} /> : '>'}
                />
              </span>
              <span>
                <b className="font-(--ui-weight-strong)">{label}</b>{' '}
                <span className="text-xs text-text-muted">{note}</span>
              </span>
            </p>
          ))}
        </div>
      )}
      {way === 'duckdns' && !status.duckdns && (
        <div className="flex flex-col gap-6">
          <input
            aria-label={t('access.duckdns.subdomain')}
            placeholder="myoffice.duckdns.org"
            value={duckdns.name}
            onChange={(e) => duckdns.setName(e.target.value)}
            className="bg-bg-dark border-ui border-border rounded-ui-card p-6 text-xs"
          />
          <input
            aria-label={t('access.duckdns.token')}
            type="password"
            placeholder={t('access.duckdns.token')}
            value={duckdns.token}
            onChange={(e) => duckdns.setToken(e.target.value)}
            className="bg-bg-dark border-ui border-border rounded-ui-card p-6 text-xs"
          />
        </div>
      )}
      {way === 'tailscale' && (
        <div className="flex flex-wrap gap-8">
          <Button
            size="md"
            className="text-xs"
            onClick={() => openExternal('https://tailscale.com/download/ios')}
          >
            {t('access.tailscale.ios')}
          </Button>
          <Button
            size="md"
            className="text-xs"
            onClick={() => openExternal('https://tailscale.com/download/android')}
          >
            {t('access.tailscale.android')}
          </Button>
        </div>
      )}
      {way === 'custom' && (
        <CustomAddressCard
          key={status.custom?.url ?? ''}
          custom={status.custom ?? null}
          mayAct={status.mayAct === true}
          onChanged={onLoad}
        />
      )}
      {(running || run) && (
        <div data-testid={`access-run-${way}`}>
          {running ? (
            <div className="px-18 py-16 border-ui border-accent/30 rounded-ui-win bg-accent/10 shadow-[var(--bevel)]">
              <p className="m-0 flex items-baseline justify-between text-xs text-text-muted">
                <span>{t('access.run.title', { name: title })}</span>
                {phase && (
                  <b className="text-text font-(--ui-weight-strong) tabular-nums">{`${phase.at}/${phase.total}`}</b>
                )}
              </p>
              <div className="h-10 my-10 rounded-ui-pill bg-devroom-box overflow-hidden shadow-[var(--bevel-in)]">
                <i
                  className="block h-full rounded-ui-pill bg-linear-to-r from-accent to-devroom-accent-line transition-[width]"
                  style={{ width: `${phase ? (phase.at / phase.total) * 100 : 0}%` }}
                />
              </div>
              {phaseText && (
                <p className="m-0 text-base font-(--ui-weight-strong) text-devroom-title">
                  {t(phaseText)}
                </p>
              )}
              {next && <p className="m-0 mt-4 text-xs">{next}</p>}
              <Details steps={live} />
            </div>
          ) : failed ? (
            <div
              className="px-18 py-16 border-ui border-devroom-bad/30 rounded-ui-win bg-review-del-bg/60"
              role="alert"
            >
              <p className="m-0 flex items-center gap-8 text-base font-(--ui-weight-strong) text-devroom-title">
                <span className="flex text-devroom-bad">
                  <Icon name="circle-x" size={18} pixel="x" />
                </span>
                {t('access.fail.title', { name: title })}
              </p>
              {failing && (
                <p className="m-0 mt-6 text-sm whitespace-pre-wrap">
                  {serverLine(failing.text)}
                  {failing.fix ? `\n${failing.fix.split('\n').map(serverLine).join('\n')}` : ''}
                </p>
              )}
              <p className="m-0 mt-6 flex items-center gap-6 text-xs text-devroom-ok">
                <Icon name="circle-check" size={14} pixel={<PixelIcon name="check" size={10} />} />
                {t('access.fail.kept', { host: keptHost })}
              </p>
              <div className="mt-12 flex flex-wrap gap-8">
                {status.maySetup && (
                  <Button
                    size="md"
                    variant="accent"
                    className="text-xs"
                    disabled={busy}
                    onClick={() => onSetup(false)}
                  >
                    {t('access.fail.retry')}
                  </Button>
                )}
                {suggestion && (
                  <Button size="md" className="text-xs" onClick={() => onSuggest(suggestion)}>
                    {t('access.fail.see', { name: t(`access.card.${suggestion}.title`) })}
                  </Button>
                )}
              </div>
              <Details steps={failed.steps} />
            </div>
          ) : run && run.ok && run.test ? (
            <div>
              {!run.test.steps?.some((step) => step.unknown) && (
                <p className="m-0 text-xs text-accent-text" role="status">
                  {t('access.outside.verified', { time: verifiedAt(run.test.checkedAt) })} ·{' '}
                  {run.url}
                </p>
              )}
              <Details steps={run.steps} />
            </div>
          ) : (
            run && (
              <div className="flex flex-col gap-5">
                <StepActions
                  steps={run.steps}
                  onSuggest={onSuggest}
                  onAdminSuccess={async () => onSetup(true)}
                />
                {run.pending && (
                  <Button size="sm" disabled={busy} onClick={() => onSetup(true)}>
                    {t('access.recheck')}
                  </Button>
                )}
                {run.steps.at(-1)?.confirm && (
                  <Button
                    size="sm"
                    variant="accent"
                    disabled={busy}
                    onClick={() => onSetup(false, true)}
                  >
                    {t('access.firewallDone')}
                  </Button>
                )}
              </div>
            )
          )}
        </div>
      )}
      {way === 'funnel' && (
        <p
          className="m-0 flex items-start gap-8 px-14 py-12 border-ui border-devroom-confirm-line rounded-ui-win bg-devroom-confirm-bg text-xs"
          data-testid="access-funnel-warning"
        >
          <span className="mt-2 flex text-devroom-conf">
            <Icon name="triangle-alert" size={16} pixel="!" />
          </span>
          {t('access.funnel.warning')}
        </p>
      )}
      {status.maySetup && way !== 'custom' && !failed && (
        <div>
          <Button
            size="md"
            variant={
              running ? 'accent' : active ? 'active' : way === 'local' ? 'default' : 'accent'
            }
            className="text-xs"
            disabled={busy}
            onClick={onChoose}
            aria-label={way === 'local' ? undefined : `${title} — ${t('access.openWith')}`}
          >
            {way !== 'local' && !running && <Icon name="globe" size={14} pixel={null} />}
            {running
              ? t('access.run.busy')
              : way === 'local'
                ? t('access.local.switch')
                : t('access.openWith')}
          </Button>
        </div>
      )}
    </section>
  );
}

/** 설정 → 접속 방식 (a PC: a window; the phone puts the panel in its 접속 tab). */
export function AccessButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)}>
        {t('access.open')}
      </Button>
      {open && (
        <Modal
          isOpen
          onClose={() => setOpen(false)}
          title={t('access.title')}
          zIndex={62}
          className="max-h-[90vh]!"
        >
          <AccessPanel />
        </Modal>
      )}
    </>
  );
}

/** The host's first open on localhost, before choosing a connection. */
export function AccessStart() {
  const [open, setOpen] = useState(false);
  // Owner 10-27: without Claude Code the install notice comes first; this grew over it and took its clicks.
  const waitingForCli = useAgtyStore().agentCli !== null;
  useEffect(() => {
    if (!LOOPBACK.test(window.location.hostname)) return;
    authFetch<AccessStatus>('/api/agty/connector').then(
      (s) => setOpen(s.start && s.maySetup),
      () => undefined,
    );
  }, []);
  if (!open || waitingForCli) return null;
  const later = () => {
    setOpen(false);
    void authFetch('/api/agty/connector/chosen', { method: 'POST', body: {} }).catch(
      () => undefined,
    );
  };
  return (
    <Modal
      isOpen
      onClose={later}
      title={t('access.start.title')}
      zIndex={62}
      className="max-h-[90vh]!"
    >
      <AccessPanel start />
      <div className="sticky bottom-0 flex justify-end px-20 py-12 border-t-ui border-(--win-line) bg-surface-body">
        <Button size="md" className="text-xs" onClick={later}>
          {t('access.later')}
        </Button>
      </div>
    </Modal>
  );
}

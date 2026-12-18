/**
 * 설정's 켜짐·복구 (R3, T-350 direction A): three lines under 접속 방식, 지금 / PC를 다시 켜면 / 에이전트,
 * each a mark, one sentence, one plain line and at most one button (startLines.ts decides them). The
 * start policy sits behind the second line's `바꾸기` (only when it can change); linger is never turned
 * on without asking there first; the technical facts are behind 자세히. A remote device is asked for its
 * step-up by authFetch.
 */
import { type ReactNode, useEffect, useState } from 'react';

import { Button } from '../components/ui/Button.js';
import { t } from '../i18n/index.js';
import { authFetch } from './auth/authApi.js';
import { engineAsk, useEngineStore } from './engineStore.js';
import { PixelIcon } from './game/parts.js';
import { Icon } from './icons/Icon.js';
import { SettingRow } from './SettingRow.js';
import {
  agentsLine,
  bootLine,
  type Mark,
  nowLine,
  POLICIES,
  type Policy,
  POLICY_KEY,
  startFacts,
  type StartLine,
  type StartPolicyView,
} from './startLines.js';

/** `always` needs linger on systemd and it is not on: ask before turning it on. */
const lingerMissing = (v: StartPolicyView) => !!v.linger && !v.linger.on;

const MARK = {
  ok: 'bg-review-add-bg text-devroom-ok',
  warn: 'bg-devroom-conf-bg text-devroom-conf',
  info: 'bg-devroom-box text-text-muted',
} as const;

function MarkDisc({ mark }: { mark: Mark }) {
  return (
    <span
      className={`size-34 shrink-0 self-start mt-2 rounded-ui-pill flex items-center justify-center ${MARK[mark]}`}
      data-mark={mark}
    >
      {mark === 'ok' ? (
        <Icon name="check" size={17} pixel={<PixelIcon name="check" size={10} />} />
      ) : mark === 'warn' ? (
        <Icon name="triangle-alert" size={17} pixel="!" />
      ) : (
        <Icon name="info" size={17} pixel="i" />
      )}
    </span>
  );
}

/** One line: the question small, the answer as a sentence, one plain line, the button on the right. */
function Line({
  testId,
  label,
  line,
  side,
  button,
  children,
}: {
  testId: string;
  label: string;
  line: StartLine;
  side?: ReactNode;
  button?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div
      data-testid={testId}
      data-mark={line.mark}
      className={`grid grid-cols-[34px_minmax(0,1fr)] sm:grid-cols-[34px_minmax(0,1fr)_auto] gap-x-14 items-center px-16 py-14 [&+&]:border-t-ui [&+&]:border-(--win-line) ${line.mark === 'warn' ? 'bg-linear-to-r from-devroom-conf-bg/50 to-transparent' : ''}`}
    >
      <MarkDisc mark={line.mark} />
      <div className="min-w-0">
        <p className="m-0 flex flex-wrap items-baseline justify-between gap-x-10 text-2xs text-text-muted">
          <span className="whitespace-nowrap">{label}</span>
          {side}
        </p>
        <p className="m-0 mt-2 text-base font-(--ui-weight-strong) text-devroom-title">
          {line.say}
        </p>
        {line.sub && <p className="m-0 mt-2 text-xs text-text-muted">{line.sub}</p>}
      </div>
      {/* The phone: the button under the words, not squeezing them. */}
      {button ? (
        <div className="col-start-2 mt-10 flex sm:col-start-auto sm:mt-0 sm:self-center">
          {button}
        </div>
      ) : (
        <span className="hidden sm:block" />
      )}
      {children && <div className="col-start-2 min-w-0 sm:col-end-4">{children}</div>}
    </div>
  );
}

export function StartPolicyOption() {
  const [view, setView] = useState<StartPolicyView | null>(null);
  const [changing, setChanging] = useState(false);
  const [asking, setAsking] = useState(false);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const engine = useEngineStore();

  useEffect(() => {
    authFetch<StartPolicyView>('/api/agty/start-policy', { noStepUp: true }).then(
      setView,
      () => undefined,
    );
  }, []);
  if (!view) return null;

  const change = async (policy: Policy, linger = false) => {
    setAsking(false);
    setBusy(true);
    setNote('');
    try {
      const r = await authFetch<{ view: StartPolicyView }>('/api/agty/start-policy', {
        method: 'POST',
        body: { policy, linger },
      });
      setView(r.view);
      setChanging(false);
      setNote(t('startPolicy.changed', { policy: t(`startPolicy.${POLICY_KEY[policy]}`) }));
    } catch (err) {
      setNote(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  const choose = (policy: Policy) => {
    if (policy === 'always' && lingerMissing(view)) setAsking(true);
    else void change(policy);
  };

  const projects = engine.state?.projects ?? [];
  const now = nowLine(view, new Date());
  const boot = bootLine(view);
  const agents = agentsLine(projects);
  const policy = view.policy;
  const canChange = view.canChange && !!policy;
  const allGood = now.mark === 'ok' && boot.mark === 'ok' && agents.mark === 'ok';
  const quiet = 'p-0 bg-transparent border-0 cursor-pointer text-2xs';

  const side = canChange && (
    <span className="whitespace-nowrap">
      {t(`startPolicy.${POLICY_KEY[policy]}`)} ·{' '}
      <button
        type="button"
        data-testid="start-policy-change"
        aria-expanded={changing}
        className={`${quiet} text-accent-text font-(--ui-weight-strong)`}
        onClick={() => {
          setChanging(!changing);
          setAsking(false);
        }}
      >
        {t(changing ? 'startPolicy.close' : 'startPolicy.change')}
      </button>
    </span>
  );

  const bootButton =
    boot.action === 'retry' ? (
      <Button
        size="md"
        variant="accent"
        disabled={busy}
        onClick={() => choose('always')}
        data-testid="start-policy-retry"
      >
        <Icon name="refresh-cw" size={14} pixel={null} />
        {t('startPolicy.retry')}
      </Button>
    ) : boot.action === 'linger' && !asking ? (
      <Button
        size="md"
        disabled={busy}
        onClick={() => setAsking(true)}
        data-testid="start-policy-linger-fix"
      >
        {t('startPolicy.lingerFix')}
      </Button>
    ) : undefined;

  const picked = asking ? 'always' : null;
  const choices = changing && canChange && (
    <div className="mt-12 flex flex-col gap-10" data-testid="start-policy-choices">
      <div
        role="group"
        aria-label={t('startPolicy.title')}
        className="grid gap-8 grid-cols-1 sm:grid-cols-3"
      >
        {POLICIES.map((p) => {
          const current = p === policy;
          const on = p === picked;
          return (
            <button
              key={p}
              type="button"
              data-policy={p}
              aria-pressed={current}
              disabled={busy || current}
              onClick={() => choose(p)}
              className={`grid grid-cols-[16px_minmax(0,1fr)] gap-x-10 p-12 text-left border-ui rounded-ui-card cursor-pointer disabled:cursor-default ${on ? 'border-devroom-accent-line bg-accent/10' : 'border-(--win-line) bg-white/2 hover:bg-white/4'}`}
            >
              <span
                className={`size-16 mt-2 rounded-ui-pill border-devroom-card-line ${on ? 'border-[5px] border-devroom-accent-line' : 'border-ui'}`}
              />
              <span className="min-w-0">
                <span className="flex items-center gap-6 text-sm font-(--ui-weight-strong) text-devroom-title">
                  {t(`startPolicy.${POLICY_KEY[p]}`)}
                  {current && (
                    <span className="px-6 text-2xs font-normal text-text-muted border-ui border-(--win-line) rounded-ui-pill">
                      {t('startPolicy.nowTag')}
                    </span>
                  )}
                </span>
                <span className="block mt-2 text-2xs text-text-muted">
                  {t(
                    p === 'always' && view.platform === 'linux'
                      ? 'startPolicy.always.helpLinux'
                      : `startPolicy.${POLICY_KEY[p]}.help`,
                  )}
                </span>
              </span>
            </button>
          );
        })}
      </div>
      <p className="m-0 flex items-center gap-6 text-2xs text-devroom-ok">
        <Icon name="circle-check" size={13} pixel={<PixelIcon name="check" size={10} />} />
        {t('startPolicy.changeHelp')}
      </p>
    </div>
  );

  const ask = asking && (
    <div
      className="mt-10 p-14 border-ui border-accent/30 rounded-ui-card bg-accent/10"
      data-testid="start-policy-linger-ask"
    >
      <div className="grid grid-cols-[18px_minmax(0,1fr)] gap-x-10 text-xs">
        <span className="mt-2 flex text-accent-text">
          <Icon name="lock" size={16} pixel={null} />
        </span>
        <div>
          <p className="m-0 mb-2 text-sm font-(--ui-weight-strong) text-devroom-title">
            {t('startPolicy.lingerTitle')}
          </p>
          <p className="m-0">{t('startPolicy.lingerAsk')}</p>
        </div>
      </div>
      <div className="mt-12 pl-28 flex flex-wrap items-center gap-8">
        <Button
          size="md"
          variant="accent"
          disabled={busy}
          onClick={() => void change('always', true)}
        >
          {t('startPolicy.lingerYes')}
        </Button>
        <Button size="md" disabled={busy} onClick={() => void change('always', false)}>
          {t('startPolicy.lingerNo')}
        </Button>
        <Button size="md" variant="ghost" onClick={() => setAsking(false)}>
          {t('stepup.cancel')}
        </Button>
      </div>
      <p className="m-0 mt-8 pl-28 text-2xs text-text-muted">{t('startPolicy.lingerNoNote')}</p>
    </div>
  );

  const stopped = agents.stopped.length > 0 && (
    <div
      className="mt-12 flex flex-col border-ui border-devroom-conf-line rounded-ui-card bg-black/15 overflow-hidden"
      data-testid="start-policy-stopped"
    >
      {agents.stopped.map((a) => (
        <div
          key={a.name}
          data-agent={a.name}
          className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-12 items-center min-h-52 py-8 pl-14 pr-10 [&+&]:border-t-ui [&+&]:border-(--win-line)"
        >
          <p className="m-0 flex flex-col gap-1 text-xs">
            <b className="text-sm font-(--ui-weight-strong) text-devroom-title">{a.name}</b>
            <span>{a.why}</span>
          </p>
          {a.start ? (
            <Button
              size="md"
              disabled={!!engine.busy[a.name]}
              onClick={() => engineAsk('start', a.name)}
            >
              <Icon name="play" size={14} pixel={null} />
              {t('partyV2.act.start')}
            </Button>
          ) : (
            <span />
          )}
        </div>
      ))}
    </div>
  );

  const facts = more && (
    <dl
      className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-14 gap-y-5 px-16 pt-12 pb-14 border-ui border-t-0 border-(--win-line) rounded-b-ui-win bg-black/18 text-2xs"
      data-testid="start-policy-facts"
    >
      {startFacts(view, projects).map((f) => (
        <div key={f.key} className="contents" data-fact={f.key}>
          <dt className="text-text-muted whitespace-nowrap">{f.label}</dt>
          <dd className={`m-0 ${f.warn ? 'text-devroom-conf' : 'text-text'}`}>{f.value}</dd>
        </div>
      ))}
    </dl>
  );

  return (
    <SettingRow
      testId="start-policy-option"
      title={t('startPolicy.title')}
      help={t('startPolicy.help')}
      note={
        <div className="pt-6">
          <div
            className={`border-ui overflow-hidden shadow-[var(--bevel)] ${more ? 'rounded-t-ui-win' : 'rounded-ui-win'} ${allGood ? 'border-devroom-resolved-line bg-linear-to-b from-devroom-resolved-bg to-devroom-rail' : 'border-(--win-line) bg-devroom-rail'}`}
            data-testid="start-policy-lines"
          >
            <Line testId="start-policy-now" label={t('startPolicy.now')} line={now} />
            <Line
              testId="start-policy-boot"
              label={t('startPolicy.boot')}
              line={boot}
              side={side}
              button={bootButton}
            >
              {choices}
              {ask}
              {note && (
                <p className="m-0 mt-8 text-xs" role="status" data-testid="start-policy-note">
                  {note}
                </p>
              )}
            </Line>
            <Line testId="start-policy-agents" label={t('startPolicy.agents')} line={agents}>
              {stopped}
            </Line>
          </div>
          {facts}
        </div>
      }
    >
      <button
        type="button"
        data-testid="start-policy-more"
        aria-expanded={more}
        className="p-0 bg-transparent border-0 cursor-pointer inline-flex items-center gap-4 text-xs text-text-muted hover:text-text"
        onClick={() => setMore(!more)}
      >
        {t(more ? 'startPolicy.less' : 'access.details')}
        <Icon name={more ? 'chevron-up' : 'chevron-down'} size={14} pixel={more ? '^' : 'v'} />
      </button>
    </SettingRow>
  );
}

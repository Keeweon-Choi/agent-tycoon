/**
 * T-240: the sub-agents and Codex tasks a Lead handed work to (맡긴 일), in a panel beside its conversation
 * (mockup B, agent-tycoon/artifacts/mockups-1208/runs-inline-b-*): a column on the right of the pane on a desktop,
 * over the conversation where the pane is too narrow for both (gameMessenger.css .runs-wrap), a sheet from the
 * bottom on a phone. Its list is what runs now, then what ended today (leadRuns, the 현황판's own count and
 * midnight); a row turns the panel into that run's conversation (RunConversation), ‹ 맡긴 일 back.
 * Nothing is read for the list.
 * T-248: a Lead's Workers are in it too, as a first group of the people's own rows (ContactRow), so they are told
 * apart from the runs, which are pieces of work. T-376: on a desktop showing one conversation a Worker's row (and
 * any other way to its conversation, messengerStore panelHost) turns the panel into that Worker's own conversation,
 * as a run's; a phone and split panes open it in its own page or pane.
 */
import { type ReactNode, useContext } from 'react';

import type { MessengerContact } from '../../../../core/src/messages.js';
import { Button } from '../../components/ui/Button.js';
import { t } from '../../i18n/index.js';
import { openTimelineToday } from '../game/openJobs.js';
import { Icon } from '../icons/Icon.js';
import { useAgtyStore } from '../officeStore.js';
import { hostMidnight } from '../panels/timeline.js';
import { useNow } from '../workbench/workbenchStore.js';
import { ContactRow } from './ContactRow.js';
import { SenderFace } from './Faces.js';
import { foldHead, type LeadRun, type LeadRuns, leadRuns, lineHead, runName, runWho } from './leadRuns.js';
import { MessengerLooks } from './looksContext.js';
import { closeRunPanel, conversationSections, leadState, openMessenger, openRunPanel, unreadCount, useMessenger } from './messengerStore.js';
import { rowOf } from './parts.js';
import { RunConversation, RunStateMark } from './RunConversation.js';

function useLeadRuns(lead: string, now: number): LeadRuns {
  const { subagentRuns, codexTasks, hostInfo } = useAgtyStore();
  return leadRuns(subagentRuns, lead, hostMidnight(now, hostInfo?.utcOffsetMin ?? -new Date().getTimezoneOffset()), codexTasks?.tasks);
}

/** The Workers of the project `lead` leads, pinned first (the list's own order). */
function useLeadWorkers(lead: string): MessengerContact[] {
  const m = useMessenger();
  return conversationSections(m.contacts, m.rooms, m.pinned).workers[lead] ?? [];
}

/** One of them is at work now: a tool running, or busy without one (what its own row's dot says). */
function useAtWork(team: readonly MessengerContact[]): boolean {
  const rows = useAgtyStore().officeSnapshot?.orchestrators;
  const looks = useContext(MessengerLooks);
  return team.some((w) => {
    const state = leadState(rowOf(rows, w.agentId), looks?.statusFor(w.agentId) ?? null, w.held === true);
    return state === 'working' || state === 'thinking';
  });
}

/** Before the words: blue while a run or a Worker is at work, grey when nothing is (T-254: the words never stand alone). */
const RunsDot = ({ idle }: { idle?: boolean }) => <span className="runs-live-dot" data-idle={idle || undefined} aria-hidden="true" />;

/** Under a Lead's row in the list: the one closed line; it opens the Lead's conversation with the panel open. */
export function LeadRunsLine({ lead, agentId, now }: { lead: string; agentId: number; now: number }) {
  const runs = useLeadRuns(lead, now);
  const m = useMessenger();
  const team = useLeadWorkers(lead);
  const atWork = useAtWork(team);
  const head = lineHead(runs, team.length);
  if (head === null) return null;
  const live = runs.running.length > 0 || atWork;
  // Where the owner is: one of this Lead's Workers is open. Their new words are not hidden by the closed line.
  const here = team.some((w) => w.agentId === m.active);
  const unread = team.reduce((sum, w) => sum + unreadCount(w.replies, m.read[w.name]), 0);
  return (
    <li>
      <button
        type="button"
        className="runs-line flex items-center gap-6 mx-8 pl-52 pr-8 py-4 text-xs text-left pointer-coarse:min-h-44"
        data-live={live || undefined}
        aria-current={here || undefined}
        data-testid={`runs-${lead}`}
        onClick={() => {
          openMessenger(agentId);
          openRunPanel(lead);
        }}
      >
        <RunsDot idle={!live} />
        <span className="flex-1 min-w-0 truncate">{head}</span>
        {unread > 0 && <span className="msg-count ui-notch text-2xs">{unread > 99 ? '99+' : unread}</span>}
      </button>
    </li>
  );
}

/** The conversation head's button: the same words; it opens and closes the panel. */
export function LeadRunsButton({ lead }: { lead: string }) {
  const runs = useLeadRuns(lead, useNow());
  const open = useMessenger().runPanel[lead] !== undefined;
  const team = useLeadWorkers(lead);
  const atWork = useAtWork(team);
  const head = foldHead(runs, team.length);
  if (head === null) return null;
  const live = runs.running.length > 0 || atWork;
  return (
    <button
      type="button"
      className="runs-btn shrink-0 inline-flex items-center gap-6 h-28 px-9 text-xs whitespace-nowrap pointer-coarse:min-h-40"
      data-live={live || undefined}
      aria-expanded={open}
      data-testid="runs-open"
      onClick={() => (open ? closeRunPanel(lead) : openRunPanel(lead))}
    >
      <RunsDot idle={!live} />
      {head}
    </button>
  );
}

/** `worker`: draws the conversation of a Worker chosen in it (T-376: on a desktop it opens here, not in a tab). */
export function LeadRunsPanel({ lead, phone, worker }: { lead: string; phone: boolean; worker: (agentId: number) => ReactNode }) {
  const chosen = useMessenger().runPanel[lead];
  const now = useNow();
  const runs = useLeadRuns(lead, now);
  const { tempStaff } = useAgtyStore();
  const team = useLeadWorkers(lead);
  // Closed, or nothing left to list (a new day) with no run chosen.
  if (chosen === undefined || (chosen === null && foldHead(runs, team.length) === null)) return null;
  const close = () => closeRunPanel(lead);
  const row = (r: LeadRun) => {
    const title = runName(r, r.execution);
    const employee = tempStaff.find((e) => e.employeeId === r.run?.employeeId);
    const who = runWho(!!r.task, employee);
    return (
      <li key={r.execution}>
        <button
          type="button"
          className="runs-row w-full min-w-0 flex items-center gap-10 p-8 text-left"
          data-live={r.running || undefined}
          data-testid="run-row"
          title={title}
          onClick={() => openRunPanel(lead, r.execution)}
        >
          <SenderFace name={who} employee={employee} />
          <span className="flex-1 min-w-0 flex flex-col gap-3">
            <span className="runs-row-title text-sm truncate">{title}</span>
            <span className="flex items-center gap-4 min-w-0 text-2xs text-text-muted whitespace-nowrap">
              <span className="shrink-0">{who}</span>
              {' · '}
              <RunStateMark state={r} now={now} />
            </span>
          </span>
          <Icon name="chevron-right" size={14} className="shrink-0 text-text-muted" pixel="›" />
        </button>
      </li>
    );
  };
  return (
    <>
      {phone && <div className="runs-dim absolute inset-0 z-30" aria-hidden="true" onClick={close} />}
      <aside
        role="complementary"
        aria-label={t('msgRun.panelTitle')}
        data-testid="lead-runs-panel"
        className={`runs-panel flex flex-col min-h-0 ${phone ? `runs-sheet absolute inset-x-0 bottom-0 z-30 ${chosen !== null ? 'top-56' : 'max-h-[88%]'}` : 'runs-side w-384 shrink-0'}`}
      >
        {phone && <span className="sideq-handle shrink-0 self-center mt-8 mb-2" aria-hidden="true" />}
        <header className="runs-head shrink-0 h-46 flex items-center gap-8 pl-16 pr-10">
          {chosen !== null ? (
            <button
              type="button"
              className="runs-back inline-flex items-center gap-4 text-sm pointer-coarse:min-h-44"
              aria-label={t('msgRun.backToList')}
              data-testid="runs-back"
              onClick={() => openRunPanel(lead)}
            >
              <Icon name="chevron-left" size={15} pixel="‹" />
              {t('msgRun.panelTitle')}
            </button>
          ) : (
            <strong className="text-base text-devroom-title">{t('msgRun.panelTitle')}</strong>
          )}
          <span className="flex-1" />
          <Button size="icon_md" variant="ghost" aria-label={t('msgRun.panelClose')} onClick={close}>
            <Icon name="x" size={15} pixel="×" />
          </Button>
        </header>
        {typeof chosen === 'number' ? (
          <div className="flex-1 min-h-0 flex flex-col" data-testid="runs-worker-conversation">
            {worker(chosen)}
          </div>
        ) : chosen !== null ? (
          <RunConversation key={chosen} execution={chosen} />
        ) : (
          <div className="min-h-0 overflow-y-auto px-8 pt-8 pb-12 flex flex-col gap-2" data-testid="runs-list">
            {team.length > 0 && (
              <section aria-label={t('msgRun.panelWorkers')} data-testid="runs-workers">
                <h3 className="runs-group flex items-center gap-7 h-32 px-8 text-sm">
                  <strong>{t('msgRun.panelWorkers')}</strong>
                  <span className="text-text-muted tabular-nums">{team.length}</span>
                </h3>
                <ul className="runs-people">
                  {team.map((w) => (
                    <ContactRow
                      key={w.agentId}
                      c={w}
                      testId={`runs-worker-${w.name}`}
                      onOpen={() => {
                        if (phone) closeRunPanel(lead); // the sheet gives way to the conversation
                        openMessenger(w.agentId);
                      }}
                    />
                  ))}
                </ul>
              </section>
            )}
            {runs.running.length > 0 && (
              <section aria-label={t('msgRun.panelRunning')} className={team.length > 0 ? 'mt-6' : undefined}>
                <h3 className="runs-group flex items-center gap-7 h-32 px-8 text-sm">
                  <RunsDot />
                  <strong>{t('msgRun.panelRunning')}</strong>
                  <span className="text-text-muted tabular-nums">{runs.running.length}</span>
                </h3>
                <ul className="flex flex-col gap-2">{runs.running.map(row)}</ul>
              </section>
            )}
            {runs.today.length > 0 && (
              // Open on a desktop, folded on a phone (the sheet stays short).
              <details className="runs-today mt-6" open={phone ? undefined : true} data-testid="runs-today">
                <summary className="runs-group flex items-center gap-7 h-32 px-8 text-sm cursor-pointer">
                  <Icon name="chevron-right" size={13} className="runs-chev" pixel={<span className="runs-chev inline-block">›</span>} />
                  <strong>{t('msgRun.panelToday')}</strong>
                  <span className="text-text-muted tabular-nums">{runs.today.length}</span>
                </summary>
                <ul className="flex flex-col gap-2">{runs.shownToday.map(row)}</ul>
                {runs.today.length > runs.shownToday.length && (
                  <button
                    type="button"
                    className="runs-more p-8 text-xs pointer-coarse:min-h-44"
                    data-testid="runs-more"
                    onClick={() => openTimelineToday(lead)}
                  >
                    {t('msgRun.more')}
                  </button>
                )}
              </details>
            )}
          </div>
        )}
      </aside>
    </>
  );
}

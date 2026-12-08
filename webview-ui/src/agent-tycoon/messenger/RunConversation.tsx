/**
 * T-231, T-240: a Lead's sub-agent run, read like a conversation in the 맡긴 일 panel beside the Lead's own: what the Lead asked, what the sub-agent said
 * and did (the dev room's blocks), its final report last. The work view of kind `run` is watched while
 * this is on screen. Only its Lead can write to the sub-agent, so the composer's words go to the Lead,
 * who is asked to pass them on (chatSend `run`), while the daemon says it can (`tell`). A Codex task is read
 * the same way and takes no words at all.
 */
import { useEffect, useMemo, useRef } from 'react';

import type { ChatItem, TempEmployee, WorkRunWord } from '../../../../core/src/messages.js';
import { Button } from '../../components/ui/Button.js';
import { t } from '../../i18n/index.js';
import { transport } from '../../transport/index.js';
import { foldTranscript } from '../devroom/subChat.js';
import { SubBlocks } from '../devroom/SubTranscript.js';
import { Icon } from '../icons/Icon.js';
import { useAgtyStore } from '../officeStore.js';
import { serverLine } from '../serverText.js';
import { useWorkView } from '../work/useWorkView.js';
import type { WorkSnapshot } from '../work/workStore.js';
import { useNow } from '../workbench/workbenchStore.js';
import { AGENT_GUTTER_RIGHT, FACE_GUTTER_LEFT, SenderFace } from './Faces.js';
import { isCodexRun, type LeadRun, paneState, runName, type RunState, runStateText, runWho, useRunRow } from './leadRuns.js';
import { Line } from './Line.js';
import { closeRunPanel, runTellSend, runTellSentOver, runTellType, showConversation, useMessenger } from './messengerStore.js';
import { atBottom } from './scrollJump.js';
import { senderKey, startsRun } from './senderFace.js';
import { enterSends, isTouchDevice } from './sendKey.js';

export function RunConversation({ execution }: { execution: string }) {
  const row = useRunRow(execution);
  const work = useWorkView({ kind: 'run', id: execution }, true);
  const { tempStaff } = useAgtyStore();
  const now = useNow();
  const employee = tempStaff.find((e) => e.employeeId === row?.run?.employeeId);
  return <RunView execution={execution} row={row} work={work} now={now} employee={employee} />;
}

/** The words for the sub-agent, sent to the agent that started it (`spawner`), or, T-241, straight to the
 *  sub-agent while the daemon says that way is open (`direct`; `words`: how each such message went). Without
 *  `tell` only what was typed before is left here, to be read and copied. */
function RunComposer({
  execution,
  spawner,
  tell,
  direct,
  words,
  leadAt,
}: {
  execution: string;
  spawner: string;
  tell: boolean;
  direct: boolean;
  words: WorkRunWord[];
  leadAt: number;
}) {
  const m = useMessenger();
  const { text, sending, error, sent } = m.runTells[execution] ?? { text: '' };
  const name = serverLine(spawner);
  const lead = m.contacts.find((c) => c.name === sent?.name);
  // T-241: a message that went straight waits for the sub-agent, unless it was relayed after all (the run ended).
  const way = sent?.direct ? (words.find((w) => w.messageId === sent.messageId)?.state ?? 'waiting') : null;
  // Over once the Lead's words came after the send (the relay), or its queued message was cancelled.
  const over =
    !!sent &&
    (leadAt > sent.after ||
      (!!lead && !!sent.messageId && !!m.pending[lead.agentId]?.some((p) => p.messageId === sent.messageId && p.state === 'cancelled')));
  useEffect(() => {
    if (over) runTellSentOver(execution);
  }, [over, execution]);
  const submit = () => runTellSend((msg) => transport.send(msg), transport.state === 'connected', execution, spawner, leadAt);
  return (
    <>
      {sent && !over && way === 'delivered' && (
        <p className="pb-6 text-xs text-text-muted" role="status" data-testid="run-sent" data-way="delivered">
          {t('msgRun.delivered')}
        </p>
      )}
      {sent && !over && way === 'dropped' && (
        <p className="pb-6 text-xs text-danger" role="status" data-testid="run-sent" data-way="dropped">
          {t('msgRun.dropped')}
        </p>
      )}
      {sent && !over && way === 'waiting' && (
        <p className="pb-6 text-xs text-text-muted" role="status" data-testid="run-sent" data-way="waiting">
          {t('msgRun.sentDirect')}
        </p>
      )}
      {sent && !over && (way === null || way === 'relayed') && (
        <p className="pb-6 text-xs text-text-muted" role="status" data-testid="run-sent">
          {t('msgRun.sent', { name: serverLine(sent.name) })}
          {lead && (
            <button
              type="button"
              className="ml-8 underline text-accent-text pointer-coarse:min-h-44"
              onClick={() => {
                // Back to the Lead's own conversation: the panel steps aside (on a phone it covers it).
                closeRunPanel(lead.name);
                showConversation(lead.agentId);
              }}
            >
              {t('msgRun.openLead')}
            </button>
          )}
        </p>
      )}
      {(tell || text) && (
        <form
          className="msg-composer flex flex-col"
          data-testid="run-composer"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <textarea
            rows={2}
            aria-label={t('msgRun.input')}
            className="block w-full px-10 pt-8 pb-4 text-sm resize-none placeholder:text-text-muted pointer-coarse:min-h-44"
            placeholder={direct ? t('msgRun.placeholderDirect') : t('msgRun.placeholder', { name })}
            value={text}
            readOnly={!tell || !!sending}
            onChange={(e) => runTellType(execution, e.target.value)}
            onKeyDown={(e) => {
              if (!enterSends({ key: e.key, shiftKey: e.shiftKey, isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode }, isTouchDevice())) return;
              e.preventDefault();
              if (tell) submit();
            }}
          />
          {tell && (
            <span className="flex justify-end px-8 pb-8">
              <Button type="submit" size="sm" variant={sending || !text.trim() ? 'disabled' : 'accent'} disabled={!!sending || !text.trim()}>
                {t('messenger.sendButton')}
              </Button>
            </span>
          )}
        </form>
      )}
      {error && tell && (
        <p className="pt-4 text-xs text-danger" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

/** The screen for what is known now (RunConversation watches; this only draws). */
export function RunView({
  execution,
  row,
  work,
  now,
  employee,
}: {
  execution: string;
  row: LeadRun | null;
  work: WorkSnapshot;
  now: number;
  employee?: Pick<TempEmployee, 'employeeId' | 'nameId'>;
}) {
  const list = useRef<HTMLDivElement>(null);
  const stuck = useRef(true);
  const state = paneState(row, work.run);
  const title = runName(row, execution);
  const codex = isCodexRun(execution);
  const spawner = codex ? row?.task?.project : (work.run?.spawner ?? row?.run?.spawner);
  // In a Codex task nobody is the owner: a line no one is named for is a notice, not his bubble. An error
  // of Codex itself belongs to no command of its: a notice too. A Claude run names every line but the
  // owner's own words, handed straight to the sub-agent (T-241): those stay his bubbles.
  const items = useMemo(
    () =>
      work.items?.map((i): ChatItem => {
        if (codex && i.kind === 'result' && !i.call) return { ...i, kind: 'user', from: 'system' };
        return codex && i.kind === 'user' && !i.from ? { ...i, from: 'system' } : i;
      }) ?? null,
    [work.items, codex],
  );
  const leadAt = Math.max(0, ...(items ?? []).map((i) => (i.kind === 'user' && i.from === 'peer' && i.fromName === spawner ? i.at : 0)));
  const folded = useMemo(() => (items ? foldTranscript(items) : null), [items]);
  const who = runWho(codex, employee);
  const starts = useMemo(() => {
    const says = [...(folded?.prompt ? [folded.prompt] : []), ...(folded?.blocks.flatMap((b) => (b.kind === 'say' ? [b.item] : [])) ?? [])];
    return new Set(says.filter((_, i) => startsRun(says, i)).map((i) => i.id));
  }, [folded]);
  const faceOf = (item: ChatItem) => {
    if (senderKey(item) === null) return undefined;
    const show = starts.has(item.id);
    if (item.kind === 'user') return { show, name: serverLine(item.fromName ?? spawner ?? row?.run?.project ?? '') };
    return { show, name: who, employee };
  };
  useEffect(() => {
    const el = list.current;
    if (el && stuck.current) el.scrollTop = el.scrollHeight; // follows its newest line, unless read further up
  }, [items]);
  return (
    <section aria-label={t('messenger.conversation', { name: title })} className="relative flex-1 min-h-0 flex flex-col" data-testid="run-conversation">
      <header className="msg-head shrink-0 px-12 py-8 min-w-0 flex items-center gap-10">
        <SenderFace name={who} employee={employee} portrait />
        <span className="msg-head-text flex-1 min-w-0 flex flex-col gap-4">
          <strong className="text-lg leading-none truncate text-devroom-title" title={title}>
            {title}
          </strong>
          {/* Who does it and how it stands, as its row in the list says (the panel is its Lead's: no 맡김). */}
          <span className="flex items-center gap-4 min-w-0 text-2xs text-text-muted whitespace-nowrap" data-testid="run-facts">
            <span className="shrink-0">{who}</span>
            {(row || work.run) && (
              <>
                {' · '}
                <RunStateMark state={state} now={now} />
              </>
            )}
          </span>
        </span>
      </header>
      <div
        ref={list}
        className="msg-timeline msg-band flex-1 min-h-0 overflow-y-auto py-10 space-y-10"
        data-testid="run-scroll"
        onScroll={(e) => {
          stuck.current = atBottom(e.currentTarget);
        }}
      >
        {work.error ? (
          <p className="text-sm text-danger" role="alert">
            {work.error}
          </p>
        ) : !items || !folded ? (
          <p className="text-sm text-text-muted">{t('messenger.loadingConversation')}</p>
        ) : (
          <>
            {folded.prompt && <Line item={folded.prompt} received={false} face={faceOf(folded.prompt)} />}
            {work.cut && (
              <p className="text-center text-2xs text-text-muted" data-testid="run-cut">
                {t('msgRun.cut')}
              </p>
            )}
            <SubBlocks
              viewKey={execution}
              items={items}
              blocks={folded.blocks}
              faceOf={faceOf}
              stepsClass={`${FACE_GUTTER_LEFT} ${AGENT_GUTTER_RIGHT} text-xs`}
            />
            {state.running && items.length > 0 && (
              <p className={`${FACE_GUTTER_LEFT} text-xs text-text-muted`} data-testid="run-working">
                {t('devroom.sub.working')}
              </p>
            )}
            {(items.length === 0 || work.run?.fileMissing) && (
              <p className="text-sm text-text-muted" data-testid="run-nothing">
                {t(state.running ? 'msgRun.notYet' : 'msgRun.gone')}
              </p>
            )}
          </>
        )}
      </div>
      {work.run && codex && (
        <footer className="shrink-0 msg-timeline px-12 pt-6 pb-10">
          <p className="text-xs text-text-muted" data-testid="run-codex-reads-only">
            {t('msgRun.codexNoMessages')}
          </p>
        </footer>
      )}
      {work.run && !codex && (
        <footer className="shrink-0 msg-timeline px-12 pt-6 pb-10">
          <RunComposer
            execution={execution}
            spawner={spawner ?? ''}
            tell={!!work.run.tell}
            direct={!!work.run.direct}
            words={work.run.words ?? []}
            leadAt={leadAt}
          />
          {!work.run.tell && !work.run.fileMissing && (
            <p className="text-xs text-text-muted" data-testid="run-no-composer">
              {t('msgRun.cannotTell')}
            </p>
          )}
        </footer>
      )}
    </section>
  );
}

/** How a run stands, with its mark: the live dot while it runs, ✓ once it ended, ! when it failed or was stopped. */
export function RunStateMark({ state, now }: { state: RunState; now: number }) {
  const kind = state.running ? 'live' : state.outcome ? 'bad' : state.end !== null || state.finished ? 'done' : 'unknown';
  return (
    <span className="run-state inline-flex items-center gap-4 min-w-0" data-state={kind}>
      {kind === 'live' && <span className="runs-live-dot" aria-hidden="true" />}
      {kind === 'done' && <Icon name="check" size={13} pixel="✓" />}
      {kind === 'bad' && <Icon name="circle-alert" size={13} pixel="!" />}
      <span className="truncate">{runStateText(state, now)}</span>
    </span>
  );
}

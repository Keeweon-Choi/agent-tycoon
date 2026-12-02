/**
 * T-231: a Lead's sub-agent run, read like a conversation and read-only: what the Lead asked, what the
 * sub-agent said and did (the dev room's blocks), its final report last. The work view of kind `run` is
 * watched while this is on screen, and nothing is sent to the sub-agent: only its Lead can.
 */
import { useEffect, useMemo, useRef } from 'react';

import type { ChatItem, TempEmployee } from '../../../../core/src/messages.js';
import { t } from '../../i18n/index.js';
import { foldTranscript } from '../devroom/subChat.js';
import { SubBlocks } from '../devroom/SubTranscript.js';
import { employeeName } from '../employees.js';
import { useAgtyStore } from '../officeStore.js';
import { serverLine } from '../serverText.js';
import { useWorkView } from '../work/useWorkView.js';
import type { WorkSnapshot } from '../work/workStore.js';
import { useNow } from '../workbench/workbenchStore.js';
import { AGENT_GUTTER_RIGHT, FACE_GUTTER_LEFT, SenderFace } from './Faces.js';
import { type LeadRun, paneState, runName, runStateText, useRunRow } from './leadRuns.js';
import { Line } from './Line.js';
import { clock, PaneClose } from './parts.js';
import { atBottom } from './scrollJump.js';
import { senderKey, startsRun } from './senderFace.js';

export function RunConversation({ execution, onClose }: { execution: string; onClose?: () => void }) {
  const row = useRunRow(execution);
  const work = useWorkView({ kind: 'run', id: execution }, true);
  const { tempStaff } = useAgtyStore();
  const now = useNow();
  const employee = tempStaff.find((e) => e.employeeId === row?.run.employeeId);
  return <RunView execution={execution} row={row} work={work} now={now} employee={employee} onClose={onClose} />;
}

/** The screen for what is known now (RunConversation watches; this only draws). */
export function RunView({
  execution,
  row,
  work,
  now,
  employee,
  onClose,
}: {
  execution: string;
  row: LeadRun | null;
  work: WorkSnapshot;
  now: number;
  employee?: Pick<TempEmployee, 'employeeId' | 'nameId'>;
  onClose?: () => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const stuck = useRef(true);
  const state = paneState(row, work.run);
  const title = runName(row);
  const spawner = work.run?.spawner ?? row?.run.spawner;
  // Nobody here is the owner: a line no one is named for (an interruption) is a notice, not his bubble.
  const items = useMemo(
    () => work.items?.map((i): ChatItem => (i.kind === 'user' && !i.from ? { ...i, from: 'system' } : i)) ?? null,
    [work.items],
  );
  const folded = useMemo(() => (items ? foldTranscript(items) : null), [items]);
  const who = employee ? employeeName(employee) : t('msgRun.who');
  const starts = useMemo(() => {
    const says = [...(folded?.prompt ? [folded.prompt] : []), ...(folded?.blocks.flatMap((b) => (b.kind === 'say' ? [b.item] : [])) ?? [])];
    return new Set(says.filter((_, i) => startsRun(says, i)).map((i) => i.id));
  }, [folded]);
  const faceOf = (item: ChatItem) => {
    if (senderKey(item) === null) return undefined;
    const show = starts.has(item.id);
    if (item.kind === 'user') return { show, name: serverLine(item.fromName ?? spawner ?? row?.run.project ?? '') };
    return { show, name: who, employee };
  };
  useEffect(() => {
    const el = list.current;
    if (el && stuck.current) el.scrollTop = el.scrollHeight; // follows its newest line, unless read further up
  }, [items]);
  const facts = [
    spawner && t('runs.by.spawner', { name: serverLine(spawner) }),
    // Without a description the name says when it began.
    !state.running && state.start !== null && !(row?.start && !row.run.desc) && t('runs.startedAt', { time: clock(state.start) }),
    (row || work.run) && runStateText(state, now),
  ].filter(Boolean);
  return (
    <section aria-label={t('messenger.conversation', { name: title })} className="relative flex-1 min-h-0 flex flex-col" data-testid="run-conversation">
      <header className="msg-head shrink-0 px-12 py-8 min-w-0 flex items-center gap-10">
        <SenderFace name={who} employee={employee} portrait />
        <span className="msg-head-text flex-1 min-w-0 flex flex-col gap-4">
          <strong className="text-lg leading-none truncate text-devroom-title" title={title}>
            {title}
          </strong>
          <span className="text-2xs text-text-muted truncate" data-testid="run-facts">
            {facts.join(' · ')}
          </span>
        </span>
        {onClose && <PaneClose onClose={onClose} />}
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
            {(items.length === 0 || work.run?.fileMissing) && (
              <p className="text-sm text-text-muted" data-testid="run-nothing">
                {t(state.running ? 'msgRun.notYet' : 'msgRun.gone')}
              </p>
            )}
          </>
        )}
      </div>
      <footer className="shrink-0 msg-timeline px-12 pt-6 pb-10">
        <p className="text-xs text-text-muted" data-testid="run-no-composer">
          {t('msgRun.leadOnly')}
        </p>
      </footer>
    </section>
  );
}

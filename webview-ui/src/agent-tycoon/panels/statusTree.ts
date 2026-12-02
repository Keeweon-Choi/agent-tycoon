/**
 * The office's rooms (an engine project's room, or a project folder) → orchestrators, and how an
 * orchestrator reads like its office character (pure). (The orchestrator tree and the 현황판's room
 * filter it once kept are gone: the party is the one list, and the 요약 has a row per project.)
 */
import type { OfficeOrchestrator, OfficeSnapshot } from '../../../../core/src/messages.js';
import { t } from '../../i18n/index.js';
import type { ToolActivity } from '../../office/types.js';
import { describeActivity, type EzContext } from '../ez/activity.js';
import { characterVisual, type RingState } from '../ez/visuals.js';
import { isOff, stateLabel } from '../format.js';
import { type AgtySnapshot, ezContext } from '../officeStore.js';
import { engineTurn, rowBusy } from '../turnState.js';
import type { WaitReason } from '../waiting.js';

export interface Room {
  name: string;
  /** An orchestrator room (tab kind orch): cards may be dropped on it and it may be renamed. */
  rows: OfficeOrchestrator[];
}

/** Rooms in tab order, rows in their own order; 기타 gathers rows whose room
 *  is not a tab. Empty rooms are left out. */
export function groupRooms(office: OfficeSnapshot, workers: ReadonlySet<string> = new Set()): Room[] {
  const tabs = [...office.tabs].sort((a, b) => a.order - b.order);
  const names = new Set(tabs.map((tab) => tab.name));
  // D3b: the 현황판 lists projects (= their Leads); a Worker shows under its project in the
  // 작업실 and the messenger only (its character stays in the office).
  const rowsWhere = (test: (o: OfficeOrchestrator) => boolean) =>
    office.orchestrators
      .filter((o) => !workers.has(o.name) && test(o))
      .sort((a, b) => a.order - b.order);
  return [
    ...tabs.map((tab) => ({
      name: tab.name,
      rows: rowsWhere((o) => o.tab === tab.name),
    })),
    { name: t('status.other'), rows: rowsWhere((o) => !names.has(o.tab)) },
  ].filter((room) => room.rows.length > 0);
}

export interface RowLook {
  /** The state ring its office character wears (T-0026). */
  ring: RingState;
  /** EZ mode's line: the activity in words, 💤 꺼져 있음 when off. */
  ez: string;
  /** 자세히 mode's line: the raw tool status, or the process state when off. */
  raw: string;
}

/** A row read like its office character: the live tool, else the last one;
 *  no tool and not busy reads as idle; a turn that ended asking (`question`, agent-tycoon/waiting.ts)
 *  reads as waiting for the user. */
export function rowLook(
  o: OfficeOrchestrator,
  tools: ToolActivity[] | undefined,
  ctx: EzContext,
  question = false,
): RowLook {
  const tool = tools && ([...tools].reverse().find((t) => !t.done) ?? tools.at(-1));
  const activity = describeActivity(
    {
      toolName: tool?.toolName,
      status: tool?.status,
      desc: tool?.desc,
      permission: !!tool?.permissionWait && !tool.done,
      waitingInput: question,
      idle: !tool,
      busy: o.busy === true,
      jobWait: engineTurn(o) === 'job',
    },
    ctx,
  );
  const off = isOff(o);
  const visual = characterVisual(activity, off);
  return {
    ring: visual.ring,
    ez: off ? `${visual.icon} ${visual.text}` : `${activity.emoji} ${activity.text}`,
    raw: off ? stateLabel(o.state, rowBusy(o)) : (tool?.status ?? t('status.noTool')),
  };
}

export type RowState = 'working' | 'waiting' | 'idle' | 'off';

/** A ring in the 현황판's words: a permission and a question both wait for
 *  the user; an activity nobody named is still work. */
export function rowState(ring: RingState): RowState {
  if (ring === 'waiting' || ring === 'permission') return 'waiting';
  if (ring === 'idle' || ring === 'off') return ring;
  return 'working';
}

/** Every project's Lead (its Workers left out, as the rooms leave them) as its character's ring. */
export function leadRings(
  snap: AgtySnapshot,
  tools: Readonly<Record<number, ToolActivity[]>>,
  reasons: Readonly<Record<number, WaitReason>>,
  workers: ReadonlySet<string>,
): RingState[] {
  const ctx = ezContext(snap);
  return (snap.officeSnapshot?.orchestrators ?? [])
    .filter((o) => !workers.has(o.name))
    .map((o) => rowLook(o, o.agentId != null ? tools[o.agentId] : undefined, ctx, o.agentId != null && reasons[o.agentId] === 'question').ring);
}

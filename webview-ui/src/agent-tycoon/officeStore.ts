import { createContext, useContext, useMemo, useSyncExternalStore } from 'react';

import { applyBoardDelta } from '../../../core/src/agent-tycoon/taskBoardDelta.js';
import type {
  AgentCliState,
  CharacterPack,
  CharacterPart,
  CharacterPresets,
  CodexTasks,
  DiskUsage,
  EzRules,
  FolderList,
  GpuBoard,
  HostInfo,
  HwSample,
  OfficeEvent,
  OfficeJobs,
  OfficeLevel,
  OfficeSnapshot,
  PersonPreset,
  ServerMessage,
  SubagentRun,
  TaskBoard,
  TempEmployee,
  TrackedItems,
  UsageState,
} from '../../../core/src/messages.js';
import { FX_LEVELUP_LIVE, FX_REBIRTH_LIVE, OWNER_CHARACTER_ID, REST_SETTLE_MS } from '../constants.js';
import { getLanguage, subscribeLanguage, t } from '../i18n/index.js';
import { recordHw } from './board/hwHistory.js';
import { whiteboardHandleMessage } from './board/whiteboard.js';
import { bypassHandleMessage } from './bypass.js';
import { devroomHandleResult, devroomSetStats } from './devroom/devroomStore.js';
import { mergeHandleMessage, mergeHandleResult } from './devroom/mergeStore.js';
import { runHandleMessage } from './devroom/runStore.js';
import { seatHandleResult } from './devroom/seatStore.js';
import { subWhereHandle } from './devroom/subWhere.js';
import { CompactBreakWatch, director, InheritWatch, TempStaffWatch } from './director/director.js';
import { engineGetSnapshot, engineHandleMessage } from './engineStore.js';
import { type EzContext, PLAIN_CONTEXT } from './ez/activity.js';
import {
  basisOf,
  type CompactionLog,
  contextPct,
  type ContextSample,
  type FatigueLook,
  fatigueLook,
  fatigueRules,
} from './ez/fatigueState.js';
import { floorsHandleMessage } from './floors.js';
import { isOff, type OfficePanel } from './format.js';
import { backgroundHandleMessage } from './gfx/bg/settings.js';
import { agentUpdateHandleMessage } from './hud/agentUpdate.js';
import { sensorToolHandleMessage } from './hwSensorTool.js';
import { jobHandleMessage, jobKeepOnly } from './jobStore.js';
import { messengerConnectionLost, messengerHandleMessage } from './messenger/messengerStore.js';
import { threadLoadResult } from './messenger/roomThreadLoad.js';
import { sideConnectionLost, sideHandleMessage, sideModelsCame } from './messenger/sideQuestionStore.js';
import { wakeHandleMessage, wakeSettled } from './messenger/wake.js';
import { agtyNoticeEvent, agtyNoticeReplay, agtyPreviewOpen, agtyPushState } from './notify/notices.js';
import { runHistoryCame } from './panels/runHistory.js';
import { partiesHandleMessage } from './party/parties.js';
import { repoHandleMessage } from './repo/repoStore.js';
import { askedByWorker, newlyInReview, reviewHandleMessage } from './repo/reviewStore.js';
import { openTaskReview } from './repo/reviewToast.js';
import { compactHolds, levelWatch, rebirthWatch, restWatch } from './rest.js';
import { serverLine, serverText } from './serverText.js';
import { specHandleMessage } from './spec/specStore.js';
import { docSourcesHandleMessage, releasesHandleMessage } from './taskboard/taskBoardState.js';
import { workHandleMessage } from './work/workStore.js';
import { approvalsHandleMessage } from './workbench/approvals.js';

export interface ActionToast {
  id: number;
  name: string;
  text: string;
  tone: 'ok' | 'info' | 'error';
  duration?: number;
  /** Pressing the toast does this (T-73): `label` is the button that says so. */
  open?: { label: string; run: () => void };
  /** The answer to the user's own click (agtyOwnToast): drawn over every window and the viewer. */
  own?: boolean;
}

export interface AgtySnapshot {
  /** T-0017: preset sheets and the look chosen per character name. */
  characterPresets: CharacterPresets | null;
  /** CHAR-HUMAN: the owner's imported parts. */
  characterParts: CharacterPart[];
  /** CHAR-HUMAN: the named person looks saved from the looks window. */
  personPresets: PersonPreset[];
  /** CHAR-FACTORY: the content packs. */
  characterPacks: CharacterPack[];
  officeSnapshot: OfficeSnapshot | null;
  codexTasks: CodexTasks | null;
  officeJobs: OfficeJobs | null;
  /** 작업 현황 (DEV-BOARD): the reported tasks (the daemon sends them on every connection). */
  taskBoard: TaskBoard | null;
  /** U-48: what the agents' own work lists say, per project (the daemon sends them only while this page shows). */
  tracked: Record<string, TrackedItems>;
  hwSample: HwSample | null;
  /** The hardware page's on-demand, cached disk-card snapshot. */
  diskUsage: DiskUsage | null;
  usageState: UsageState | null;
  /** An on-demand Codex usage probe is running for this client. */
  codexUsageChecking: boolean;
  /** AGENT-CLI: the plain office's notice to install the agent CLI; null in a full office. */
  agentCli: AgentCliState | null;
  /** T-0046: the GPU reservations (holders, the line, recent endings). */
  gpuBoard: GpuBoard | null;
  /** The user's EZ phrase rules; null until (unless) the daemon sends some. */
  ezRules: EzRules | null;
  events: OfficeEvent[];
  /** officeAccess: this connection may change nothing (its action controls are hidden). */
  officeReadOnly: boolean;
  terminalEnabled: boolean;
  /** T-0032: how the daemon's host writes folders. */
  hostInfo: HostInfo | null;
  /** T-0032: the folder picker's latest answer. */
  folderList: FolderList | null;
  toast: ActionToast | null;
  /** T-0026: agentId -> its context for 피로도 (agentContextUsage). */
  contexts: Record<number, ContextSample>;
  /** agentId -> the compactions the daemon counted in its transcript (agentCompactions). */
  compactions: Record<number, CompactionLog>;
  /** TEMP-PLATES: roster employees with the execution each was last bound to. */
  tempStaff: TempEmployee[];
  /** T-185: when the daemon saw each sub-agent start and end (the 타임라인), and from when that record is whole. */
  subagentRuns: SubagentRun[];
  subagentRunsPrunedBefore: string | null;
}

const empty: AgtySnapshot = {
  characterPresets: null,
  characterParts: [],
  personPresets: [],
  characterPacks: [],
  officeSnapshot: null,
  codexTasks: null,
  officeJobs: null,
  taskBoard: null,
  tracked: {},
  hwSample: null,
  diskUsage: null,
  usageState: null,
  codexUsageChecking: false,
  agentCli: null,
  gpuBoard: null,
  ezRules: null,
  events: [],
  officeReadOnly: true,
  terminalEnabled: false,
  hostInfo: null,
  folderList: null,
  toast: null,
  contexts: {},
  compactions: {},
  tempStaff: [],
  subagentRuns: [],
  subagentRunsPrunedBefore: null,
};
let snapshot = empty;
const listeners = new Set<() => void>();

/** The board a whole `taskBoard` or a `taskBoardDelta` left, and the review-waiting toast for each
 *  Task it newly puts in review (one path for both). */
function setTaskBoard(board: TaskBoard, error?: string): void {
  const before = snapshot.taskBoard;
  snapshot = { ...snapshot, taskBoard: board };
  if (error) agtyToast(t('tasks.toast'), error, 'error');
  // ponytail: the 검토 대기 notice is this screen's toast only; a bell/push entry needs a new notice cause.
  // T-73: only a Worker's ask (not a Lead's own to-do), and pressing it opens that Task's review.
  const engine = engineGetSnapshot().state?.projects ?? [];
  for (const task of newlyInReview(before, board).filter((x) => askedByWorker(x, engine)))
    agtyToast(
      t('review.waitingToast'),
      t('review.waitingLine', { name: task.assignee?.name ?? task.project, id: task.id }),
      'info',
      undefined,
      undefined,
      { label: t('review.toastOpen'), run: () => openTaskReview(task) },
    );
}

export const agtySubscribe = (listener: () => void) => {
  listeners.add(listener);
  const offLanguage = subscribeLanguage(listener);
  return () => {
    listeners.delete(listener);
    offLanguage();
  };
};
/**
 * The snapshot as this page reads it: the words the daemon wrote for job names
 * (a table text, see core serverText) in the page's language. Memoized per snapshot and language.
 */
let shown: { snap: AgtySnapshot; language: string; out: AgtySnapshot } | null = null;
export const agtyGetSnapshot = (): AgtySnapshot => {
  const language = getLanguage();
  if (shown && shown.snap === snapshot && shown.language === language) return shown.out;
  const jobs = snapshot.officeJobs;
  const out = jobs
    ? {
        ...snapshot,
        officeJobs: {
          ...jobs,
          jobs: jobs.jobs.map((job) => ({
            ...job,
            ...(job.label && { label: serverLine(job.label) }),
          })),
        },
      }
    : snapshot;
  shown = { snap: snapshot, language, out };
  return out;
};
/** W1: a subtree that sees a narrowed snapshot (the 작업실's Task tab shows one project's tasks). */
export const AgtyScope = createContext<((s: AgtySnapshot) => AgtySnapshot) | null>(null);
export function useAgtyStore(): AgtySnapshot {
  const snap = useSyncExternalStore(agtySubscribe, agtyGetSnapshot, agtyGetSnapshot);
  const scope = useContext(AgtyScope);
  return useMemo(() => (scope ? scope(snap) : snap), [scope, snap]);
}

// Rows without a live agentId still need a stable office character. Keep
// their IDs well below the office's -1, -2, … subagent range.
const virtualIds = new Map<string, number>();
export function virtualAgentId(key: string): number {
  let id = virtualIds.get(key);
  if (id === undefined) {
    id = -1_000_000_000 - virtualIds.size;
    virtualIds.set(key, id);
  }
  return id;
}

/** A panel whose data kind the provider never sends is hidden, not left empty (NFR-CMP-003). */
export const panelAvailable = (id: OfficePanel, snap: AgtySnapshot = snapshot): boolean =>
  id === 'terminal' ? snap.terminalEnabled : true;

let ezCache: { rules: EzRules | null; ctx: EzContext } | null = null;
/** What the EZ phrase table is read against: the built-in rules plus the user's own. */
export function ezContext(snap: AgtySnapshot = snapshot): EzContext {
  if (ezCache && ezCache.rules === snap.ezRules) return ezCache.ctx;
  const ctx: EzContext = snap.ezRules ? { user: snap.ezRules } : PLAIN_CONTEXT;
  ezCache = { rules: snap.ezRules, ctx };
  return ctx;
}

export function agtyHandleMessage(msg: ServerMessage): void {
  subWhereHandle(msg); // DEVROOM-SIDEBAR: where each sub-agent works
  switch (msg.type) {
    case 'characterPresets':
      snapshot = { ...snapshot, characterPresets: msg };
      break;
    case 'characterParts':
      snapshot = {
        ...snapshot,
        characterParts: msg.parts,
        personPresets: msg.presets,
        characterPacks: msg.packs,
      };
      break;
    case 'characterRefused':
      agtyToast(msg.key, t(`character.refused.${msg.reason}`), 'error');
      return;
    case 'officeSnapshot':
      snapshot = { ...snapshot, officeSnapshot: msg };
      noteRests();
      break;
    case 'codexTasks':
      snapshot = { ...snapshot, codexTasks: msg };
      break;
    case 'officeJobs':
      snapshot = { ...snapshot, officeJobs: msg };
      jobKeepOnly(msg.jobs.map((job) => job.id ?? `pid:${job.pid}`)); // P1.4: the job tab's refs
      break;
    case 'taskBoard': {
      // `error` answers only this screen's refused edit: a toast, not part of the board.
      const { error, ...board } = msg;
      setTaskBoard(board, error);
      break;
    }
    case 'taskBoardDelta':
      // T-299: the Tasks one change touched. No board yet: this screen's webviewReady answer brings
      // it whole. corrupt and removedAssignees stay as the last whole board gave them.
      if (snapshot.taskBoard)
        setTaskBoard({ ...snapshot.taskBoard, tasks: applyBoardDelta(snapshot.taskBoard.tasks, msg) });
      break;
    case 'trackedItems': {
      const tracked = { ...snapshot.tracked };
      if (msg.items.length) tracked[msg.project] = msg;
      else delete tracked[msg.project];
      snapshot = { ...snapshot, tracked };
      break;
    }
    case 'trackingSources':
      docSourcesHandleMessage(msg);
      break;
    case 'taskReleasesResult':
      releasesHandleMessage(msg);
      break;
    case 'specChanged':
      specHandleMessage(msg);
      break;
    case 'delegationApprovals':
      // C6: the cards live in their own store; this screen's decision gets a toast.
      approvalsHandleMessage(msg, (text, tone) => agtyToast(t('approvals.title'), text, tone));
      break;
    case 'hwSample':
      snapshot = { ...snapshot, hwSample: msg };
      recordHw(msg); // T-0046: the board's graphs
      break;
    case 'diskUsage':
      snapshot = { ...snapshot, diskUsage: msg };
      break;
    case 'gpuBoard':
      snapshot = { ...snapshot, gpuBoard: msg };
      break;
    case 'usageState':
      snapshot = { ...snapshot, usageState: msg };
      break;
    case 'codexUsageCheckResult':
      snapshot = { ...snapshot, codexUsageChecking: false };
      if (!msg.ok)
        agtyToast(t('usage.checkCodex'), serverText(msg, t('usage.checkFailed')), 'error');
      break;
    case 'subagentRuns':
      snapshot = { ...snapshot, subagentRuns: msg.runs, subagentRunsPrunedBefore: msg.prunedBefore ?? null };
      break;
    case 'tempStaff':
      snapshot = { ...snapshot, tempStaff: msg.staff };
      noteTemps();
      break;
    case 'ezRules':
      snapshot = { ...snapshot, ezRules: msg };
      break;
    case 'agentContextUsage':
      snapshot = {
        ...snapshot,
        contexts: {
          ...snapshot.contexts,
          [msg.id]: { tokens: msg.contextTokens, max: msg.maxContextTokens, basis: basisOf(msg.limitBasis) },
        },
      };
      noteRests();
      break;
    case 'agentCompactions':
      snapshot = {
        ...snapshot,
        compactions: {
          ...snapshot.compactions,
          [msg.id]: { count: msg.count, partial: msg.partial === true, recent: msg.recent },
        },
      };
      noteRests();
      break;
    case 'officeEvent':
      // A reconnect's resync replays the whole feed (T-0025): keep each event once.
      if (snapshot.events.some((e) => e.ts === msg.ts && e.summary === msg.summary)) break;
      snapshot = { ...snapshot, events: [msg, ...snapshot.events].slice(0, 200) };
      agtyNoticeEvent(msg); // T-0039: a job or Codex task that ended
      break;
    case 'previewOpen':
      agtyPreviewOpen(msg); // P4 S6: a phone asked this PC for a 미리보기
      break;
    case 'agentCliState':
      snapshot = { ...snapshot, agentCli: msg };
      break;
    case 'officeAccess':
      restWatch.connected(performance.now()); // the handshake: what follows is replay (REST-ANIM)
      rebirthWatch.connected(performance.now());
      levelWatch.connected(performance.now());
      inheritWatch.connected(performance.now(), REST_SETTLE_MS);
      tempWatch.connected(performance.now(), REST_SETTLE_MS);
      snapshot = {
        ...snapshot,
        agentCli: null, // a full office never sends one; a plain one sends it again after this
        officeReadOnly: msg.readOnly,
        terminalEnabled: msg.terminal === true,
      };
      break;
    case 'hostInfo':
      agtyNoticeReplay(msg.hostId); // a connection's snapshot: its feed is a replay (T-0039)
      snapshot = { ...snapshot, hostInfo: msg };
      break;
    case 'folderList':
      snapshot = { ...snapshot, folderList: msg };
      break;
    case 'workContent':
      workHandleMessage(msg); // the temp work view (T-0056) keeps its own store
      return;
    case 'chatTranscript':
    case 'chatHistoryResult':
    case 'chatSearchResult':
    case 'chatSearchAllResult':
    case 'chatSendResult':
    case 'chatPendingResult':
    case 'permissionAnswerResult':
    case 'messengerContacts':
    case 'groupRooms':
    case 'groupTimeline':
    case 'groupActionResult':
    case 'pinnedConversations':
    case 'goneConversationDeleteResult':
      messengerHandleMessage(msg); // the office messenger (T-0043) keeps its own store
      return;
    case 'slashCommandsList':
      sideModelsCame(msg.models); // T-115: the side question's picker lists what the CLI lists
      messengerHandleMessage(msg);
      return;
    case 'runHistoryResult':
      runHistoryCame(msg); // T-228: the 타임라인's 7일 / 30일 keep their own records
      return;
    case 'chatWakeResult':
      wakeHandleMessage(msg); // T-210: the messenger's 깨우기
      return;
    case 'sideAnswer':
      sideHandleMessage(msg); // T-115: the side question drawer keeps its own store
      return;
    case 'groupThreadResult':
      threadLoadResult(msg); // T-113: an opened room thread's replies came (or did not)
      return;
    case 'officeBackground':
      backgroundHandleMessage(msg); // BACKGROUND: the isometric surroundings keep their own store
      return;
    case 'pushState':
      agtyPushState(msg); // T-0039 (the notices keep it)
      return;
    case 'engineState':
    case 'engineActionResult':
    case 'engineMoveAllResult':
      engineHandleMessage(msg);
      return;
    case 'newAgentPermission':
      bypassHandleMessage(msg); // O4: the permission mode new agents start with
      return;
    case 'hwSensorToolState':
      sensorToolHandleMessage(msg); // hw-every-os: the missing-sensor fixes
      return;
    case 'agentCliUpdateState':
      agentUpdateHandleMessage(msg); // AGENT-UPDATE: an agent CLI's own update
      return;
    case 'buildingState':
      floorsHandleMessage(msg); // the floors keep their own state (T-0027)
      if (msg.error) agtyToast(t('office.floor'), serverText(msg), 'error');
      return;
    case 'parties':
      partiesHandleMessage(msg); // FEAT-PARTY-V2: the composed parties keep their own store
      return;
    case 'whiteboardMemos':
      whiteboardHandleMessage(msg); // the memos keep their own state (T-0065)
      return;
    case 'repoState':
    case 'repoDiff':
    case 'repoWorktreeDetail':
    case 'repoActionResult':
      repoHandleMessage(msg, agtyToast); // the repository panel (T-0020) keeps its own state
      if (msg.type === 'repoActionResult') {
        devroomHandleResult(msg, agtyToast); // the dev room's 따라잡기
        mergeHandleResult(msg); // its 머지 tab's own writes
        seatHandleResult(msg); // DV4: its 새 워크트리 and 앉히기
      }
      return;
    case 'repoMergeCheckResult':
    case 'repoConflictsResult':
    case 'repoCleanupListResult':
    case 'devroomSettings':
      mergeHandleMessage(msg); // the dev room's 머지 tab keeps its own state
      return;
    case 'devroomStats':
      devroomSetStats(msg); // the dev room's footer
      return;
    case 'reviewNotes':
    case 'reviewNoteResult':
    case 'reviewSendResult':
      reviewHandleMessage(msg, agtyToast); // the review loop keeps its own state too
      return;
    case 'jobActionResult':
      jobHandleMessage(msg, agtyToast); // the engine's job logs and stops (T-0019)
      return;
    case 'runScriptsResult':
    case 'jobStartResult':
      runHandleMessage(msg); // DV2: the dev room's 실행 row
      return;
    default:
      return;
  }
  emit();
}

/** A line of this screen's own among the events of the 알림 list (T-0041: a temp went home). */
export function agtyLocalEvent(summary: string, name: string | null): void {
  const event: OfficeEvent = {
    type: 'officeEvent',
    ts: new Date().toISOString(),
    kind: 'temp',
    name,
    summary,
  };
  snapshot = { ...snapshot, events: [event, ...snapshot.events].slice(0, 200) };
  emit();
}

/** Starts the local affordance before the daemon acknowledges the probe. */
export function codexUsageCheckStarted(): void {
  if (snapshot.codexUsageChecking) return;
  snapshot = { ...snapshot, codexUsageChecking: true };
  emit();
}

/** The app's one toast (repository writes and the engine's results). */
export function agtyToast(
  name: string,
  text: string,
  tone: ActionToast['tone'],
  duration?: number,
  own?: boolean,
  open?: ActionToast['open'],
): void {
  snapshot = {
    ...snapshot,
    toast: { id: ++toastSeq, name, text, tone, duration, ...(own && { own }), ...(open && { open }) },
  };
  emit();
}

/**
 * DESKTOP-ACTIONS: the answer to the user's own click (복사, 내려받기, ...). Only this goes over the
 * windows and the attachment viewer (owner 11-01); a notice the server pushes or a later result keeps
 * the slot under the windows (UI-FIX 2).
 */
export function agtyOwnToast(
  name: string,
  text: string,
  tone: ActionToast['tone'],
  duration?: number,
): void {
  agtyToast(name, text, tone, duration, true);
}

/** Existing callers keep their familiar four-second notices and eight-second errors. */
export function actionToastDuration({
  tone,
  duration,
  open,
}: Pick<ActionToast, 'tone' | 'duration' | 'open'>): number {
  // A toast with something to press gets the time to read and press it.
  return duration ?? (tone === 'error' || open ? 8_000 : 4_000);
}

function emit(): void {
  listeners.forEach((listener) => listener());
}

let toastSeq = 0;

/** The socket dropped: the messenger's pending requests can no longer be answered here. */
export function agtyConnectionLost(): void {
  messengerConnectionLost();
  sideConnectionLost();
  wakeSettled(); // T-210: no answer can come; the next engineState shows what happened
  // A project that emptied while the socket was down would stay: the daemon resends what exists.
  if (Object.keys(snapshot.tracked).length) {
    snapshot = { ...snapshot, tracked: {} };
    emit();
  }
}

export function agtyDismissToast(id: number): void {
  if (snapshot.toast?.id !== id) return;
  snapshot = { ...snapshot, toast: null };
  emit();
}

/** Test helper: restore the empty snapshot without carrying events between tests. */
export function agtyResetForTests(): void {
  snapshot = empty;
  listeners.forEach((listener) => listener());
}

const pick = <T>(list: readonly T[]): T => list[Math.floor(Math.random() * list.length)];

/** REST-ANIM + C1: every row's 휴식 count as fatigueFor counts it (the daemon's, or the drops
 *  seen), its Lv and its 환생 count; one that went up live plays a coffee break, a level-up or a
 *  rebirth (director). */
const inheritWatch = new InheritWatch();
const compactWatch = new CompactBreakWatch();

function noteRests(): void {
  const now = performance.now();
  compactHolds.clear();
  for (const o of snapshot.officeSnapshot?.orchestrators ?? []) {
    const id = o.agentId ?? virtualAgentId(`orch:${o.name}`);
    // COMPACT-COFFEE: the break starts with the compaction and drinks on while it lasts; the
    // boundary's 휴식 +1 of the same compaction plays no second one. T-258: only a conversation
    // already watched running rises; waking one resumes its old compactions (off said 0).
    // ponytail: the character's count of a swap's resumed conversation arrives before the row's new
    // sessionId (reconcile, then the snapshot), so one with more compactions than the old still
    // plays; agentCompactions needs its conversation on the wire to close it.
    const conv = o.state === 'off' ? null : (o.sessionId ?? '');
    const count = Math.max(o.compactions, snapshot.compactions[id]?.count ?? 0);
    const rose = restWatch.observe(id, count, now, conv);
    if (o.compacting) compactHolds.add(id);
    if (compactWatch.observe(id, o.compacting === true, rose, now)) director.play(id, { kind: 'coffee' });
    if (!o.level) continue;
    if (levelWatch.observe(id, o.level.level, now))
      director.play(id, { kind: pick(FX_LEVELUP_LIVE), count: o.level.level });
    if (rebirthWatch.observe(id, o.level.rebirths, now))
      director.play(id, { kind: pick(FX_REBIRTH_LIVE), count: o.level.rebirths });
    // INHERIT: a new agent that took a removed one's records over, once it has its character
    if (inheritWatch.observe(o.name, o.level.inherit ?? 0, o.agentId !== null, now))
      director.play(id, { kind: 'inherit', count: o.level.inherit });
  }
  const owner = snapshot.officeSnapshot?.owner?.level.level; // OWNER-STATS: the owner levels up too
  if (owner !== undefined && levelWatch.observe(OWNER_CHARACTER_ID, owner, now))
    director.play(OWNER_CHARACTER_ID, { kind: pick(FX_LEVELUP_LIVE), count: owner });
}

/** FX-ALL: the character of a temp execution on screen now, or null (staff.ts knows the office). */
let tempCharacter: (execution: string) => number | null = () => null;
export function setTempCharacterLookup(fn: (execution: string) => number | null): void {
  tempCharacter = fn;
}
const tempWatch = new TempStaffWatch();

/** FX-ALL: the temp staff (sub-agents, Codex temporaries) level up and take coffee breaks too,
 *  on the execution's character while it is on screen (none now: skipped). */
function noteTemps(): void {
  for (const m of tempWatch.observe(snapshot.tempStaff, performance.now())) {
    const id = tempCharacter(m.execution);
    if (id === null) continue;
    director.play(
      id,
      m.kind === 'coffee' ? { kind: 'coffee' } : { kind: pick(FX_LEVELUP_LIVE), count: m.count },
    );
  }
}

/** The officeState row (an engine project or a Claude session) of a character. */
export function rowOf(id: number, office: OfficeSnapshot | null) {
  return office?.orchestrators.find((o) => (o.agentId ?? virtualAgentId(`orch:${o.name}`)) === id);
}

/**
 * A character's 피로도 (T-0026), or null before its first context report and while the
 * window is unknown (a model the daemon has no window for: tokens only, never a percent).
 * Compactions: the daemon's count of the transcript's compact_boundary records, or the
 * row's (the engine's, the same number the board's 컴팩션 N회 shows) when that is more.
 */
export function fatigueFor(id: number, snap: AgtySnapshot = snapshot): FatigueLook | null {
  const sample = snap.contexts[id];
  if (!sample || sample.basis === 'unknown') return null;
  const { count, partial } = compactionsFor(id, snap);
  const rules = fatigueRules(snap.ezRules?.fatigue);
  return fatigueLook(contextPct(sample), count, rules, renewThreshold(id, snap), sample.basis, partial);
}

/** The compactions of a character: the larger of the row's (engine) and the daemon's count of its transcript. */
export function compactionsFor(id: number, snap: AgtySnapshot = snapshot): { count: number; partial: boolean } {
  const rowCount = rowOf(id, snap.officeSnapshot)?.compactions ?? 0;
  const counted = snap.compactions[id];
  if (!counted || counted.count <= rowCount) return { count: rowCount, partial: false };
  return { count: counted.count, partial: counted.partial };
}

/** What the stat card says of a character's compactions, or null while none was counted. */
export function restsOf(id: number, snap: AgtySnapshot = snapshot): CompactionLog | null {
  const { count, partial } = compactionsFor(id, snap);
  return count > 0 ? { count, partial, recent: snap.compactions[id]?.recent ?? [] } : null;
}

/**
 * M in "압축 N/M" (T-0045): an engine project has its own `compactionNudge`
 * (off by default); a plain Claude session has none.
 */
function renewThreshold(id: number, snap: AgtySnapshot): number | null {
  const row = rowOf(id, snap.officeSnapshot);
  const project = row && engineGetSnapshot().state?.projects.find((p) => p.name === row.name);
  return project ? project.compactionNudge || null : null;
}

export interface OfficeIdentity {
  label: string;
  off: boolean;
  /** The provider says a turn is in progress (T-0045): a character with no tool running thinks, not rests. */
  busy?: boolean;
  /** Due for a hand-over: the engine's nudge (the stat's renew). */
  handoff: boolean;
  background: boolean;
  /** A project of the built-in engine (T-0018). */
  engine?: boolean;
  /** U-15: Lv, XP and 환생, when the daemon keeps them for this row. */
  level?: OfficeLevel;
}

export function identityForAgent(
  id: number,
  office: OfficeSnapshot | null,
  tasks: CodexTasks | null,
): OfficeIdentity | null {
  if (!office) return null;
  const orch = rowOf(id, office);
  if (orch) {
    const engine = !!engineGetSnapshot().state?.projects.some((p) => p.name === orch.name);
    return {
      label: orch.name,
      off: isOff(orch),
      busy: orch.busy === true,
      handoff: engine ? (fatigueFor(id)?.renew ?? false) : false,
      background: orch.bg?.state === 'working' || orch.bg?.state === 'blocked',
      engine,
      ...(orch.level && { level: orch.level }),
    };
  }
  const task = tasks?.tasks.find(
    (item) => (item.agentId ?? virtualAgentId(`codex:${item.id}`)) === id,
  );
  if (task)
    return {
      label: `codex·${task.project}`,
      off: ['done', 'failed', 'stopped'].includes(task.state),
      handoff: false,
      background: false,
    };
  return null;
}

/**
 * agty send (T-0019, agent-tycoon/docs/design/agty-cli.md §5): a message for an
 * engine project's orchestrator, typed into its background session the way a
 * user types it, through `claude attach` (the Typist: T-0014's shared PTY).
 * Not Claude Code's cross-session socket: there a message from anything that
 * is not a Claude session in the same permission class is held for approval
 * by a session that bypasses permissions, and it arrives as another agent's
 * <cross-session-message>, not as the user's input.
 *
 * A message goes in only while the session is idle: its turn is done
 * (~/.claude/sessions status `idle`) and the input line is empty (the
 * Typist's screen check). A `now` message (the boss's 즉시 보내기 in the app:
 * Ctrl+Enter, or 지금 보내기 on a waiting one, promote) also goes in while the
 * session works (status `busy`, the working screen allowed), with Claude Code's
 * chat:sendNow; ahead of older messages that wait for idle; an empty input line
 * and no dialog are still required. The chord (2.1.334) sends Claude Code's whole
 * queue now, by default without cancelling: a running tool is moved to the
 * background where it can be, else the request or the turn is aborted. With an
 * empty queue it does nothing.
 * T-226: the boss's direct message (no room post, no `--if-idle`) to an agent
 * that takes typed input mid-turn (its caps' attach 'pty', read from the engine
 * state the page reads too: midTurnInput) goes in too once it waited
 * OWNER_BUSY_MS (core constants) for a turn that goes on, with his other waiting
 * direct ones, in the order written (one paste), but with a plain Enter: Claude
 * Code queues it and takes it after a tool step, or at the end of the turn (a
 * step with no tool call, the fold suspended, the last allowed iteration, a
 * text that starts with `/`). Never a command (nor his words behind one), a held or a
 * failed message. Agent messages, engine notices and room posts still wait for idle.
 * A paste whose mark is not in the transcript yet (unconfirmed) is written into its
 * queue files (`awaiting`): a daemon started meanwhile looks for its mark instead
 * of typing it again, and types it again only once the turn ended without it. While
 * the turn goes on (status `busy`, whatever the transcript's end looks like) no time
 * makes it delivered or lost; 지금 보내기 on it presses chat:sendNow alone (no second
 * paste; again at the earliest pressAgainMs later), and one on another message goes past it.
 * A session whose status stays `busy` while background sub-agents run counts
 * as idle once its transcript says the main turn ended (turnOver: a
 * `turn_duration` record after the latest prompt, or a text-only reply 5 s
 * old); the Typist's screen check (no working line) still has the last word,
 * and the transcript is read first, so no attach is spent on a running turn.
 * A session `claude agents` lists as `blocked` after it answered since its
 * start, with its turn still open on a tool call (a question or permission
 * only its terminal shows), gets no attach: its messages wait, held() says so
 * for the app, and it is asked again after each retry pause. `blocked` with
 * the turn over is a session waiting for a reply: the message goes in.
 * Otherwise it waits in ~/.config/agent-tycoon/queue/
 * (checked every 2 s; `--if-idle` gives up after 10 minutes) and
 * moves to the inbox when the session goes off. queuedFor lists the boss's
 * waiting messages for the app (보냄(대기 중), also after a reload). The inbox,
 * ~/.config/agent-tycoon/inbox/<name>/<ts>.md, is typed in as the first message
 * after the engine next starts that session (the start hook calls
 * deliverInbox), then moved to delivered/.
 *
 * Queue files are written by `agty send` too while the daemon is off (same
 * format: QueuedSend), and picked up at start and when they appear.
 */
import { randomBytes } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

import {
  quoteLine,
  REPLY_FULL_MAX,
  REPLY_ID,
  REPLY_QUOTE_MAX,
  replySender,
  snippet,
} from '../../../../core/src/agent-tycoon/reply.js';
import { type Coded, INBOX_LINE_END, INBOX_LINE_START, refused, ROOM_NOTICE_END, ROOM_NOTICE_LINE, RUN_LINE_END, RUN_LINE_START } from '../../../../core/src/agent-tycoon/serverText.js';
import { slashTextProblem } from '../../../../core/src/agent-tycoon/slashText.js';
import { OWNER_BUSY_MS } from '../../../../core/src/constants.js';
import type { ChatReply } from '../../../../core/src/messages.js';
import { LABEL } from '../labels.js';
import { maskText } from '../mask.js';
import { turnEnded } from '../providers/claudeProvider.js';
import type { DeliverResult } from './agents/types.js';
import type { EngineEvents } from './events.js';
import { configDir, shortStamp } from './events.js';
import type { TurnLedger } from './turnLedger.js';

export const MESSENGER_TIMING = {
  tickMs: 2_000,
  /** `--if-idle`: 10 minutes, then the inbox. */
  ifIdleMs: 10 * 60_000,
  /** After an attach that found no empty input line (or failed): wait before the next.
   *  TOKEN-GUARD: doubled per miss in a row, up to RETRY_MAX_FACTOR times. */
  retryMs: 30_000,
  /** turnOver: a text-only reply this old ends its turn (no turn_duration for those). */
  quietMs: 5_000,
  /** K1 (F-12): an action-needed notice waits this long for others, so a burst wakes a resting
   *  session once (one paste, one turn). */
  noticeBatchMs: 30_000,
  /** MSG-RECALL: a message waiting this long for the input box says why and that 지금 보내기 goes. */
  inputWaitNoteMs: 2 * 60_000,
  /** T-165: messages waiting this long for the input box are reported once (event send_input_wait).
   *  T-290: the same for a dialog or picker on the terminal (held: event send_held). */
  inputWaitAlertMs: 10 * 60_000,
  /** MSG-RECALL: an unconfirmed paste of a session that says nothing (no status, no transcript) is
   *  taken as delivered after this long. One whose turn goes on is never (T-226). */
  awaitMaxMs: 10 * 60_000,
  /** T-226: the boss's direct words go into a turn that goes on once they waited this long (OWNER_BUSY_MS). */
  ownerBusyMs: OWNER_BUSY_MS,
  /** T-226: chat:sendNow pressed for a typed message whose mark still does not show after this long
   *  (Claude Code ignores the chord in a sub-agent's view, say): 지금 보내기 can press it again. */
  pressAgainMs: 30_000,
  /** T-230: this long after a session's start (its start hook, deliverInbox), a try that finds it
   *  not ready yet (no status, no OSC idle: Claude Code still starting) is no miss: the next tick
   *  looks again, instead of retryMs later. */
  startGraceMs: 30_000,
};
/** TOKEN-GUARD: misses in a row stretch the retry pause up to this many retryMs (2 min). */
const RETRY_MAX_FACTOR = 4;
/** TOKEN-GUARD: this many misses in a row are reported once (event send_stuck). */
const STUCK_MISSES = 5;
/** T-230: what a refused try's result means, for its log line (noteRefusal). The Typist's and the
 *  providers' notReady is any of these: they do not say which. */
const REFUSED: Partial<Record<TypeResult, string>> = {
  notReady: 'not ready (no idle status yet, a dialog or a picker)',
  inputBusy: 'its input box is not empty (a draft, or a dialog after our paste)',
  failed: 'the delivery failed',
};
/** turnOver reads this much of the transcript's end. */
const TAIL_BYTES = 256 * 1024;
/** T-88 typedSince: read in chunks this big, and at most this much in one look (the next tick goes on). */
const SCAN_CHUNK_BYTES = 4 * 1024 * 1024;
const SCAN_LOOK_BYTES = 32 * 1024 * 1024;
/** Bytes: SEND_TEXT_MAX (20,000) Hangul characters are 60 KB, plus the header. */
export const TEXT_MAX = 64 * 1024;

/** One message on its way (a queue file; `agty send` writes the same shape). */
export interface QueuedSend {
  v: 1;
  to: string;
  /** The sender's text without the header line (cleanText). */
  text: string;
  from: string | null;
  source: string;
  ifIdle: boolean;
  /** ms since the epoch: the header's time, and the start of `--if-idle`'s wait. */
  created: number;
  /** The start hook's delivery of these inbox files: `text` is their content as is, plus the engine's
   *  own line that carries `messageId` (inboxDelivery). */
  inbox?: string[];
  /** A validated boss slash command: type it without the normal messenger header. */
  raw?: true;
  /** 즉시 보내기: may go in while the session works too. */
  now?: boolean;
  /** A room post's identity: lets its append-only timeline follow delivery.
   *  `group.messageId` is the room POST's id (shared by every member's delivery);
   *  the delivery's own id is the top-level `messageId`. */
  group?: { roomId: string; roomName: string; messageId: string };
  /** C2: this message's id, made at enqueue and kept in the queue/inbox file, so
   *  retries, the inbox and restarts keep it. The header ends with its mark
   *  (` ⟨m:<id>⟩`). Absent in files written before C2: those go in with an
   *  unmarked header, matched by its text as before. */
  messageId?: string;
  /** The boss changed this before it reached the Typist. */
  edited?: true;
  /** C6: the Task a delegate_task hands over; the header names it (`… · Task <id> · …`). */
  task?: string;
  /** MSG-ACTIONS (답글): the message this one answers, as replyRef made it. The header gets
   *  ` ⟨re:<id>⟩` after the C2 mark and the body starts with its quote line. */
  replyTo?: ChatReply;
  /** REPLY-FULL: the body's quote line when it is not quoteLine's short one (one line): the replied
   *  message whole (fullQuote), or the short quote marked NO_ORIGINAL. */
  quote?: string;
  /** T-231: the boss's words are for a sub-agent of `to`: its id (SendMessage takes it) and how its run
   *  was described. The header gets ` ⟨run:<id>⟩` after the C2 mark and the body starts with runLine's
   *  line, which asks `to` to relay the words. Never together with `replyTo`. */
  run?: { id: string; desc: string };
  /** MSG-HOLD2: the boss opened it for editing. Kept in the queue file (a daemon restart keeps
   *  it), never expires and survives a page reload or a closed socket: only a decision ends it
   *  (the edit saved, the edit cancelled, the original approved, the message cancelled). */
  held?: true;
  /** S-05: the engine's compaction nudge for the conversation it was made for: dropped, never
   *  delivered later, once a renewal is under way or the session is gone. */
  kind?: 'nudge';
  /** K1 (F-12): a notice the daemon makes for an agent (never the owner's words), by what it asks:
   *  'action' — a failure, an approval to give, a question, a finished Task to decide on: wakes a
   *  resting session, after waiting noticeBatchMs for the rest of its burst (one paste);
   *  'fyi' — progress the agent may want to know: never wakes, never goes to the inbox; it waits
   *  in the queue and rides in the next agent/engine paste to that session. Absent: as before.
   *  ROOM-MODES: an untagged room post is a 'fyi' for each member (the owner's too): it rides in
   *  that member's next paste of any kind but a command, after ROOM_NOTICE_LINE (roomNotice). */
  notice?: 'action' | 'fyi';
  /** MSG-RECALL: the boss's message lost to another prompt twice (its mark never in the
   *  transcript): it waits for 다시 보내기 (promote), never typed by itself again. */
  failed?: true;
  /** T-88: its last paste: the transcript and that file's size just before it, so a daemon that
   *  starts meanwhile still looks for its mark in everything written since (Messenger.seen). */
  pasted?: { file: string; at: number };
  /** T-226: typed into a working session and not seen in its transcript yet (Messenger.awaiting):
   *  `id` the mark of the paste's first message, `since` when it was typed. A daemon started
   *  meanwhile looks for that mark and never types it again while the turn goes on. */
  awaiting?: { id: string; since: number };
}

export type SendCode =
  | 'unknown_project'
  | 'empty_message'
  | 'too_large'
  | 'queue_failed'
  | 'not_queued'
  | 'not_running'
  | 'typing'
  | 'unknown_provider'
  | 'no_direct_chat'
  | 'self_send';
export type SendResult =
  | {
      ok: true;
      delivered: 'pane' | 'queued' | 'inbox';
      reason?: string;
      id?: string;
      /** C2: the message's id (its header's mark). */
      messageId?: string;
      /** T-81: the command went in and opened a picker; the session's messages wait until it closes. */
      screen?: 'picker';
    }
  | ({ ok: false; code: SendCode; error: string } & Coded);

/** What a typing attempt found: typed, a draft or dialog on screen, or no attach. */
export type TypeResult = DeliverResult;
/** whileWorking: a running turn's screen ("esc to interrupt") counts as ready too. */
export type TypeOptions = {
  whileWorking?: boolean;
  /** Earlier messages actually pasted into this session, newest last. */
  earlier?: string[];
  /** The current message reached the session's input box (even if its submit is still uncertain). */
  onTyped?: () => void;
  /** The engine sees the session working (status busy): a 즉시 보내기 goes in with chat:sendNow even
   *  when the screen's spinner text is not recognised (U-31: Claude Code changed it). */
  busy?: boolean;
  /** T-226: with whileWorking, Enter only (never chat:sendNow): Claude Code queues the paste (read
   *  after a tool step, or at the turn's end). */
  queue?: boolean;
};
export interface Typist {
  type(id: string, text: string, o?: TypeOptions): Promise<TypeResult>;
  /** PERM-PROMPT: answer the permission dialog about the call whose words are `match`, only when it
   *  is on the screen right now (chat.ts). */
  answerPermission?(id: string, match: PermissionMatch, allow: boolean): Promise<PermissionAnswer>;
  /** PERM-PROMPT: the permission dialog on the session's screen now, whole (its rule visible), or
   *  null. One attach, read, detach. */
  readPermissionDialog?(id: string): Promise<string | null>;
}
/** What an answer from the messenger did: answered, nothing (no or another dialog), pressed but the
 *  dialog stayed, or no attach. */
export type PermissionAnswer = 'answered' | 'noDialog' | 'otherDialog' | 'notCleared' | 'failed';
/** What the dialog on screen must be about: the call's words (each inside it, from its transcript),
 *  or exactly the dialog text read off the screen before (readPermissionDialog). */
export type PermissionMatch = string[] | { dialog: string };

/** A project's live session as the messenger needs it. */
export type SessionInfo = { id: string; status?: string; transcript?: string } | 'terminal' | null;
export interface MessengerEngine {
  names(): string[];
  /** Why the registry could not be read, or null. While set, names() says nothing about
   *  which agents exist (it is empty or partial), so pending messages wait untouched. */
  registryProblem?(): string | null;
  sessionOf(name: string): SessionInfo;
  /** Wake a session Claude retired for idleness before its message is delivered. */
  wake?(name: string): Promise<{ ok: boolean }>;
  /** Start an ordinarily off session after its message reached the inbox; false leaves it there for a later start. */
  startFromInbox?(name: string): Promise<boolean>;
  /** A renew is between its turn's end and the new conversation, or a Lead swap holds the
   *  name (D3b): hold its messages. */
  renewing(name: string): boolean;
  /** T-303: a try at `name` in flight until `run` settles: an action that stops the session waits for it. */
  trying?(name: string, run: Promise<unknown>): void;
  /** Asked just before an attach: the session waits on something only someone at
   *  its terminal can answer (`claude agents`: blocked). Its messages are held,
   *  with no attach, and checked again after the retry pause. */
  held?(name: string): Promise<boolean>;
  /** D5: a message to `name` refused before anything is queued (an agent this build has no
   *  provider for: its queue files wait untouched for a build that has it), or null. */
  refuses?(
    name: string,
    m: { from: string | null; source: string; group?: QueuedSend['group'] },
  ): ({ code: SendCode; error: string } & Coded) | null;
  /** D5: an agent that takes a message itself (a Codex Worker: one run per message), instead
   *  of the Typist: its result, or null (the Typist types it). `text` carries the header. */
  deliver?(
    name: string,
    text: string,
    o: { task?: string; group?: QueuedSend['group']; messageId?: string; now?: boolean; force?: boolean },
  ): Promise<TypeResult> | null; // an empty text with `now`: chat:sendNow alone, for what the session's queue holds
  /** REPLY-FULL: the message reply `id` names, as `name`'s session has it (Engine.replied). */
  replied?(name: string, id: string): Promise<'recent' | 'missing' | { text: string } | null>;
}

/** Newlines as \n, no control characters but newline and tab (nothing can leave a paste). */
export function cleanText(raw: string): string {
  return raw.replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');
}

/** C2: a message id, 8 random lowercase base32 characters (40 bits). */
export const MESSAGE_ID = /^[a-z2-7]{8}$/;
/** The ids of the marks a paste carries: those header() wrote (body text holds none: defang). */
export const marksIn = (text: string): string[] => [...text.matchAll(/ ⟨m:([a-z2-7]{8})⟩/g)].map((x) => x[1]);
/** T-231: a sub-agent's id (workView.ts AGENT_FILE). */
const RUN_AGENT = /^[A-Za-z0-9_-]{1,64}$/;
/** A Task id as tasks.ts makes and takes them. */
const TASK_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,40}$/;
const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';
export const newMessageId = (): string => [...randomBytes(8)].map((b) => BASE32[b & 31]).join('');

/** Who the boss is in a reply's quote line (an absent `sender`). */
export const BOSS_NAME = '사장';

/** MSG-ACTIONS: a reply reference from the app, made safe to type: a valid id, the sender on
 *  one line, the quote masked (mask.ts) and cut to REPLY_QUOTE_MAX. Undefined: not a reference. */
export function replyRef(r: unknown): ChatReply | undefined {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return undefined;
  const { id, sender, text } = r as Record<string, unknown>;
  if (typeof id !== 'string' || !REPLY_ID.test(id) || typeof text !== 'string') return undefined;
  if (sender !== undefined && typeof sender !== 'string') return undefined;
  const name = sender ? replySender(maskText(cleanText(sender))) : '';
  return {
    id,
    ...(name && name !== BOSS_NAME && { sender: name }),
    text: snippet(maskText(cleanText(text)), REPLY_QUOTE_MAX),
  };
}

/** REPLY-FULL: after the short quote of a replied message that is nowhere to be found. */
export const NO_ORIGINAL = '(원문 없음)';

/** REPLY-FULL: the quote line of a replied message the agent no longer has (older than its session
 *  or its last compaction): the message whole on one line (line breaks as ⏎), REPLY_FULL_MAX
 *  characters at most, a longer one cut and its length said. */
export function fullQuote(sender: string, text: string): string {
  const chars = [...text.trim().replace(/\s*\n\s*/g, ' ⏎ ')];
  const body =
    chars.length > REPLY_FULL_MAX
      ? `${chars.slice(0, REPLY_FULL_MAX).join('')}… (원문 ${chars.length}자 중 ${REPLY_FULL_MAX}자)`
      : chars.join('');
  return `> ${replySender(sender)}: ${body}`;
}

/** T-231: a header's sub-agent mark opens with this (` ⟨run:<id>⟩`); a body's `⟨` is defanged, so only our header has it. */
const RUN_MARK = ' ⟨run:';

/** T-231: the line above words for a sub-agent: what their reader is asked to do with them. */
const RUN_DESC_MAX = 200;
const runDesc = (run: NonNullable<QueuedSend['run']>): string =>
  [...defang(cleanText(run.desc)).replace(/\s+/g, ' ').trim()].slice(0, RUN_DESC_MAX).join(''); // by code point: no half a pair
export function runLine(run: NonNullable<QueuedSend['run']>): string {
  return `${RUN_LINE_START}${run.id} ("${runDesc(run)}${RUN_LINE_END}`;
}

/** The line in front of a message. `<from>에게서` reads right for any sender (an
 *  orchestrator, ops agent, codex) without a name list (NFR-CMP-009). With an id,
 *  it ends with the machine mark ` ⟨m:<id>⟩` (C2) that binds the replies to it. */
export function header(
  m: Pick<QueuedSend, 'from' | 'source' | 'created' | 'group' | 'messageId' | 'task' | 'replyTo' | 'run'>,
): string {
  const line = headerText(m);
  if (!m.messageId) return line;
  return `${line} ⟨m:${m.messageId}⟩${m.run ? `${RUN_MARK}${m.run.id}⟩` : m.replyTo ? ` ⟨re:${m.replyTo.id}⟩` : ''}`;
}

function headerText(
  m: Pick<QueuedSend, 'from' | 'source' | 'created' | 'group' | 'task'>,
): string {
  const when = shortStamp(m.created);
  if ('group' in m && m.group) {
    const sender = m.from ?? (m.source.startsWith('messenger:') ? '사장' : LABEL);
    return `[${sender} · 단톡방 '${m.group.roomName}' · ${when}]`;
  }
  if (m.from && m.task) return `[${LABEL} · ${m.from}에게서 · Task ${m.task} · ${when}]`;
  if (m.from) return `[${LABEL} · ${m.from}에게서 · ${when}]`;
  // The office messenger (T-0043): the boss, through the app.
  if (m.source.startsWith('messenger:')) return `[사장 · 메신저 · ${when}]`;
  if (m.source.startsWith('gui:')) return `[사용자 · 앱(${m.source}) · ${when}]`;
  return `[${LABEL} · 보냄 · ${when}]`;
}

/** The boss's words from the app (the office messenger). */
const fromApp = (m: QueuedSend): boolean =>
  !m.from && (m.source.startsWith('messenger:') || m.source.startsWith('gui:'));

/** The boss's words from anywhere (the app or the terminal): no sender, and not the engine. */
const fromOwner = (m: QueuedSend): boolean => !m.from && m.source !== 'engine';

/** T-226: the boss's words to this agent alone: not a room post (it waits like every post) and not
 *  `--if-idle` (only if idle, never mid-turn). */
const ownerDirect = (m: QueuedSend): boolean => fromOwner(m) && !m.group && !m.ifIdle;


/** T-226: `p` may share the paste `first` (the owner's words) begins: not tried before, or tried with it.
 *  What was tried goes again exactly as it was, as the input box may hold it (then its Enter only:
 *  claudePty boxOf 'ours'). ponytail: a try that put nothing in counts too (its later words then go by
 *  themselves after it); tell the two apart by the refusal if that wait ever matters. */
const joins = (first: QueuedSend, p: QueuedSend): boolean =>
  !first.pasted || (first.pasted.file === p.pasted?.file && first.pasted.at === p.pasted.at);

/** TOKEN-GUARD (TG-04): an agent's or the engine's plain message, which may share one paste (one
 *  turn) with the ones waiting next to it. Commands, room posts, Task hand-overs, replies and inbox
 *  deliveries always go alone (their turn is bound to them by their header). The boss's words (no
 *  sender and not the engine: the app or the terminal) share a paste only with his own (T-226, tick). */
const mergeable = (m: QueuedSend): boolean =>
  !!m.messageId && !fromOwner(m) && !m.raw && !m.inbox && !m.now && !m.group && (!m.task || !!m.notice) && !m.replyTo;
/** K1: a notice that never wakes its session (the owner's words are never one, but a room 공지). */
const fyi = (m: QueuedSend): boolean => m.notice === 'fyi' && (!fromOwner(m) || !!m.group);
/** ROOM-MODES: a room's 공지 (an untagged post): rides with any message, after ROOM_NOTICE_LINE. */
const roomNotice = (m: QueuedSend): boolean => m.notice === 'fyi' && !!m.group;
/** ROOM-MODES: what a 공지 may ride with (mergeable's rules, the owner's words and an inbox delivery
 *  allowed: the tail's marks never bind the turn). Not a command, a Task hand-over, a reply or a
 *  room post: those turns are bound to their own header. */
const carriesNotices = (m: QueuedSend): boolean => !m.raw && !m.task && !m.replyTo && !m.group;

/** TOKEN-GUARD: the message's mark is in a main-chain user turn of the transcript's end: it was
 *  typed already (a paste whose submit looked unsure, a daemon that died before it removed the
 *  queue file). Typing it again would be a second paid turn for the same message. */
export function alreadyTyped(text: string, messageId: string): boolean {
  const mark = ` ⟨m:${messageId}⟩`;
  for (const line of text.split('\n')) {
    if (!line.includes(mark)) continue;
    try {
      const r = JSON.parse(line) as TranscriptRecord;
      // A typed paste is the user's own words, never a tool result (a log or transcript the agent read),
      // never Claude's own meta text or compaction summary (as lastPrompt): those may quote a header,
      // while the prompt itself stays an ordinary user record in the file (a compaction appends).
      if (r && r.type === 'user' && !r.isSidechain && !r.isMeta && !r.isCompactSummary && !blocks(r).some((b) => b.type === 'tool_result'))
        return true;
      // MSG-RECALL: or the prompt a busy session took mid-turn (queuedPrompt).
      if (r && !r.isSidechain && queuedPrompt(r)?.includes(mark)) return true;
    } catch {
      /* the cut first line */
    }
  }
  return false;
}

/** T-88: alreadyTyped over every line written to `file` since byte `from`, never only its last
 *  TAIL_BYTES: Claude Code (2.1.322) writes `api-request-blob` records of hundreds of KB next to
 *  the prompt, so a tail read just after can already miss it (11-10 20:58: a bundle judged lost and
 *  typed twice). Read in SCAN_CHUNK_BYTES chunks, at most SCAN_LOOK_BYTES a look (ending at a line's
 *  end; a longer line is read whole); only lines holding the mark are parsed. `next`: where the
 *  next look starts (past the last complete line read); `done`: it read to the file's end. */
export function typedSince(
  file: string,
  from: number,
  messageId: string,
  budget = SCAN_LOOK_BYTES,
): { typed: boolean; next: number; done: boolean } {
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    if (size <= from) return { typed: false, next: size, done: true };
    const mark = Buffer.from(` ⟨m:${messageId}⟩`);
    let carry = Buffer.alloc(0); // the line the last chunk cut, from its start (at `next`)
    let next = from;
    let read = from;
    while (read < size) {
      const chunk = Buffer.alloc(Math.min(SCAN_CHUNK_BYTES, size - read));
      fs.readSync(fd, chunk, 0, chunk.length, read);
      read += chunk.length;
      const buf = carry.length ? Buffer.concat([carry, chunk]) : chunk;
      const last = buf.lastIndexOf(0x0a);
      for (let i = buf.indexOf(mark); i >= 0 && i < last; i = buf.indexOf(mark, i + 1)) {
        const end = buf.indexOf(0x0a, i);
        if (alreadyTyped(buf.subarray(buf.lastIndexOf(0x0a, i) + 1, end).toString('utf-8'), messageId))
          return { typed: true, next: size, done: true };
        i = end;
      }
      next += last + 1;
      carry = buf.subarray(last + 1);
      if (read - from >= budget && next > from) break;
    }
    return { typed: false, next, done: read >= size };
  } catch {
    return { typed: false, next: from, done: true };
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/** A prompt Claude Code (2.1.316) took mid-turn: no `user` record, but (after a `queue-operation`
 *  enqueue) an `attachment` of type `queued_command`, commandMode `prompt` (a task notification is
 *  another mode), not meta; its text, or null. Not `humanTurn`: Claude sets that only under a
 *  remote flag (tengu_parsed_willow) that may go off, and then every message to a busy agent would
 *  read as lost and go in twice. transcriptView's display keeps its own humanTurn check. */
export function queuedPrompt(r: unknown): string | null {
  if (!r || typeof r !== 'object') return null;
  const rec = r as {
    type?: unknown;
    attachment?: { type?: unknown; commandMode?: unknown; isMeta?: unknown; prompt?: unknown };
  };
  const a = rec.type === 'attachment' ? rec.attachment : undefined;
  return a?.type === 'queued_command' && a.commandMode === 'prompt' && a.isMeta !== true && typeof a.prompt === 'string'
    ? a.prompt
    : null;
}

/** MSG-RECALL: the newest prompt a person submitted in the transcript's end (main chain, not meta,
 *  not tool results, not a task notification): its uuid (else its line) and whether a busy session
 *  took it mid-turn (queuedPrompt), or null. A delivery that
 *  sees this change without its own mark lost its paste to another prompt (11-01 14:51: Up in the
 *  terminal recalled an older one and our Enter submitted that). */
export function lastPrompt(text: string): { key: string; queued: boolean } | null {
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    let r: TranscriptRecord & { uuid?: unknown; origin?: { kind?: unknown } };
    try {
      r = JSON.parse(lines[i]) as typeof r;
    } catch {
      continue;
    }
    const key = typeof r?.uuid === 'string' ? r.uuid : lines[i];
    if (r && !r.isSidechain && queuedPrompt(r) !== null) return { key, queued: true };
    // A compaction's summary is a user record too, but nobody's prompt.
    if (!r || r.type !== 'user' || r.isSidechain || r.isMeta || r.isCompactSummary) continue;
    if (blocks(r).some((b) => b.type === 'tool_result')) continue;
    if (r.origin?.kind !== undefined && r.origin.kind !== 'human') continue;
    return { key, queued: false };
  }
  return null;
}

interface TranscriptRecord {
  type?: string;
  subtype?: string;
  isSidechain?: boolean;
  isMeta?: boolean;
  isCompactSummary?: boolean;
  timestamp?: string;
  message?: { content?: unknown };
}
const blocks = (r: TranscriptRecord): Array<{ type?: string }> =>
  Array.isArray(r.message?.content) ? (r.message.content as Array<{ type?: string }>) : [];

/**
 * The main conversation's turn is over (`text`: the transcript's end, oldest
 * first): newest first, a `system` `turn_duration` record comes before any
 * prompt (a user record that is not only tool results, not meta, not a
 * compaction's summary), or the
 * newest message is an assistant reply without a tool call, at least
 * `quietMs` old (text-only turns write no turn_duration). Sub-agents'
 * sidechain records do not count. ponytail: Claude Code's record shapes
 * (2.1.306); when they change this says "running", and messages wait for idle.
 */
export function turnOver(text: string, now: number, quietMs: number): boolean {
  const lines = text.split('\n');
  let newest = true;
  for (let i = lines.length - 1; i >= 0; i--) {
    let r: TranscriptRecord;
    try {
      r = JSON.parse(lines[i]) as TranscriptRecord;
    } catch {
      continue; // the cut first line, a line being written
    }
    if (!r || typeof r !== 'object' || r.isSidechain) continue;
    if (r.type === 'system' && r.subtype === 'turn_duration') return true;
    if (r.type === 'user') {
      // T-290: a compaction's summary is nobody's prompt (as lastPrompt): the records before it decide.
      if (r.isMeta || r.isCompactSummary || (blocks(r).length && blocks(r).every((b) => b.type === 'tool_result')))
        continue;
      return false;
    }
    if (r.type === 'assistant' && newest) {
      newest = false;
      const at = Date.parse(r.timestamp ?? '');
      if (!blocks(r).some((b) => b.type === 'tool_use') && now - at >= quietMs) return true;
    }
  }
  return false;
}

/** The session answered something since it started (`since`, ms): a main-chain
 *  assistant record that new. A fresh or just resumed session has not; it reads
 *  `blocked` while it waits for its first message (T-0014), which is no question. */
export function answeredSince(text: string, since: number): boolean {
  for (const line of text.split('\n').reverse()) {
    let r: TranscriptRecord;
    try {
      r = JSON.parse(line) as TranscriptRecord;
    } catch {
      continue;
    }
    if (r && r.type === 'assistant' && !r.isSidechain && Date.parse(r.timestamp ?? '') >= since)
      return true;
  }
  return false;
}

/** The end of a transcript file, or '' when it cannot be read. */
export function tail(file: string): string {
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const n = Math.min(size, TAIL_BYTES);
    const buf = Buffer.alloc(n);
    fs.readSync(fd, buf, 0, n, size - n);
    return buf.toString('utf-8');
  } catch {
    return '';
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/** Only a header the server wrote carries our mark opener `⟨` (` ⟨m:<id>⟩`, ` ⟨re:<id>⟩`,
 *  ` ⟨run:<id>⟩`): in body text it becomes `〈`, so no sender can forge a header, a reply reference or a quote (transcriptView). */
const defang = (s: string): string => s.replaceAll('⟨', '〈');

/** What is typed in: the header and the text, or an inbox delivery as is (an inbox file is a join of
 *  messages this function already composed). */
export const messageOf = (m: QueuedSend): string =>
  m.inbox || (m.raw && fromApp(m) && slashTextProblem(m.text) === null)
    ? m.text
    : `${header(m)}\n${leadLine(m)}${defang(m.text)}`;
/** The daemon's own line between a marked header and the words (a sub-agent's, a reply's quote), or none. */
function leadLine(m: QueuedSend): string {
  if (!m.messageId || !(m.run || m.replyTo)) return '';
  if (m.run) return `${runLine(m.run)}\n`;
  return `${defang(m.quote ?? quoteLine(m.replyTo!.sender ?? BOSS_NAME, m.replyTo!.text))}\n`;
}

/** T-293: the first line of a message toInbox wrote (header(): one of our header lines, which holds no `]`
 *  inside, as transcriptView's header shapes, and its marks). It only chooses where the engine's line goes
 *  (inboxDelivery): a false match changes how a delivery looks, never whether it is typed. */
const MARKED_FIRST_LINE =
  /^\[[^\]\n]*\] ⟨m:[a-z2-7]{8}⟩(?: ⟨(?:re:[A-Za-z0-9._:-]{1,64}|run:[A-Za-z0-9_-]{1,64})⟩)?$/;

/** T-293: a start's inbox delivery (each file's text as it is, in order) and the id it is guarded by
 *  like any message (attempt, seen, deliver): always a fresh one, on a line of the engine's own (the
 *  header an engine send gets), so a mark found in a transcript proves that this very delivery was typed.
 *  No file's own mark is ever the delivery's: it proves only that its file went in once, in some paste
 *  (a typed file can wait in the inbox again, behind or before others, or edited: review-t293 F1-F3).
 *  Where the line goes: when the last file is a message that waited (it keeps its own header and mark,
 *  and the turn binds to it, as before T-293), in a part of its own in front of the delivery, with
 *  INBOX_LINE_* saying how many files follow; otherwise (a hand-over, the 자동 복구 line, a job notice,
 *  a Lead swap prompt) directly in front of the last file. A daemon restart finds the same queue item
 *  (same id); a delivery made again at a later start gets a new id and is typed again: the files of a
 *  session that went with its paste unread (or with no paste offset) are typed a second time. */
export function inboxDelivery(texts: string[], created: number, id = newMessageId()): { text: string; messageId: string } {
  const last = texts.at(-1) ?? '';
  const nl = last.indexOf('\n');
  const line = header({ from: null, source: 'engine', created, messageId: id });
  const text = MARKED_FIRST_LINE.test(nl < 0 ? last : last.slice(0, nl))
    ? [`${line}\n${INBOX_LINE_START}${texts.length}${INBOX_LINE_END}`, ...texts].join('\n\n')
    : [...texts.slice(0, -1), `${line}\n${last}`].join('\n\n');
  return { text, messageId: id };
}

/** The paste carries the item's mark, so the transcript can tell it was typed (the restart guard,
 *  seen, deliver's id). Not a raw command: it has no header to carry one, and stays unguarded. Not an
 *  inbox delivery queued before T-293: its fresh id is in no text, and it is typed unguarded as then. */
const guarded = (m: QueuedSend): boolean =>
  !!m.messageId && !m.raw && (!m.inbox || m.text.includes(` ⟨m:${m.messageId}⟩`));

/** What one paste types: the messages joined by a blank line, then the room 공지 among them after
 *  ROOM_NOTICE_LINE, one line apart, closed by ROOM_NOTICE_END (so none starts a part of the turn:
 *  turnParts cuts exactly those lines from the DM, and the turn binds its own message, not a 공지:
 *  unmark). */
export function pasteOf(items: QueuedSend[]): string {
  const main = items.filter((i) => !roomNotice(i)).map(messageOf).join('\n\n');
  // No blank line inside the tail: nothing in a 공지's body can start a part of its own.
  const notices = items.filter(roomNotice).map((i) => messageOf(i).trim().replace(/\n\s*\n/g, '\n'));
  return notices.length ? `${main}\n\n${ROOM_NOTICE_LINE}\n${notices.join('\n')}\n${ROOM_NOTICE_END}` : main;
}

const preview = (text: string) => text.split('\n', 1)[0].slice(0, 80);

/** The messenger UI stores uploaded attachments as final `[첨부]` lines. An
 * edit changes the words before them and may add files; it never drops the already-uploaded ones. */
function withoutAttachmentTail(text: string): { body: string; attachments: string[] } {
  const lines = text.split('\n');
  const attachments: string[] = [];
  while (/^\[첨부\] (?:\/|[A-Za-z]:[\\/]|\\\\)[^\n]+ \([^(),]+, \d+ KB\)$/.test(lines.at(-1) ?? ''))
    attachments.unshift(lines.pop()!);
  return { body: lines.join('\n').trimEnd(), attachments };
}

/** A queue file's content, or null when it is not one. */
export function parseQueued(raw: string): QueuedSend | null {
  let j: Partial<QueuedSend>;
  try {
    j = JSON.parse(raw) as Partial<QueuedSend>;
  } catch {
    return null;
  }
  const ok =
    j &&
    j.v === 1 &&
    typeof j.to === 'string' &&
    typeof j.text === 'string' &&
    (j.from === null || typeof j.from === 'string') &&
    typeof j.source === 'string' &&
    typeof j.ifIdle === 'boolean' &&
    typeof j.created === 'number' &&
    (j.inbox === undefined ||
      (Array.isArray(j.inbox) && j.inbox.every((f) => typeof f === 'string'))) &&
    (j.now === undefined || typeof j.now === 'boolean') &&
    (j.group === undefined ||
      (!!j.group &&
        typeof j.group === 'object' &&
        typeof (j.group as NonNullable<QueuedSend['group']>).roomId === 'string' &&
        typeof (j.group as NonNullable<QueuedSend['group']>).roomName === 'string' &&
        typeof (j.group as NonNullable<QueuedSend['group']>).messageId === 'string')) &&
    (j.messageId === undefined ||
      (typeof j.messageId === 'string' && MESSAGE_ID.test(j.messageId))) &&
    (j.raw === undefined || j.raw === true) &&
    (j.task === undefined || (typeof j.task === 'string' && TASK_ID.test(j.task))) &&
    (j.replyTo === undefined ||
      JSON.stringify(replyRef(j.replyTo)) === JSON.stringify(j.replyTo)) &&
    (j.quote === undefined || (typeof j.quote === 'string' && !/[\n\r]/.test(j.quote))) &&
    (j.run === undefined ||
      (!!j.run && typeof j.run === 'object' && typeof j.run.id === 'string' && RUN_AGENT.test(j.run.id) && typeof j.run.desc === 'string'));
  // `edited` is deliberately part of the on-disk item, so a reload still
  // tells every messenger that this is the replacement text.
  if (ok && j.edited !== undefined && j.edited !== true) return null;
  if (ok && j.held !== undefined && j.held !== true) return null;
  if (ok && j.failed !== undefined && j.failed !== true) return null;
  if (ok && j.kind !== undefined && j.kind !== 'nudge') return null;
  if (ok && j.notice !== undefined && j.notice !== 'action' && j.notice !== 'fyi') return null;
  // A bad `pasted` only loses the hint (the tail is still read), never the message.
  const pasted = j.pasted as { file?: unknown; at?: unknown } | undefined;
  if (ok && pasted !== undefined && !(typeof pasted?.file === 'string' && Number.isSafeInteger(pasted.at) && (pasted.at as number) >= 0))
    delete j.pasted;
  // A bad `awaiting` loses only the guard: the transcript's marks still keep a typed one from a second paste.
  const awaiting = j.awaiting as { id?: unknown; since?: unknown } | undefined;
  if (ok && awaiting !== undefined && !(typeof awaiting?.id === 'string' && MESSAGE_ID.test(awaiting.id) && Number.isSafeInteger(awaiting.since)))
    delete j.awaiting;
  return ok ? (j as QueuedSend) : null;
}

/** Write a file atomically (tmp in the same folder, then rename), 0600. */
export function writeAtomic(file: string, data: string | Uint8Array): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${randomBytes(3).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, data, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

let seq = 0;
/** `<ms>-<n>-<hex>`: names sort in the order they were made (the same ms included). */
const stampName = (t: number, ext: string) =>
  `${t}-${String(++seq % 1_000_000).padStart(6, '0')}${randomBytes(2).toString('hex')}${ext}`;

/** A stamped name's time (`<ms>-…`, stampName), or null: an engine notice's `0-…` name has none. */
const stampOf = (name: string): number | null => {
  const m = /^([1-9]\d*)-/.exec(name);
  return m ? Number(m[1]) : null;
};

/**
 * D3b (design-d3b §3.2 5c), files only: what was on its way to `from` before `before` (a Lead
 * swap's commit) is for the agent that now answers to `to`. Queue files with `to: from` and
 * `created < before` get `to`; inbox/<from>/ files stamped before it move to inbox/<to>/ (a
 * boss message's sidecar with them, re-addressed). A start hook's pending inbox delivery to
 * either name is dropped (its files stay for the next start, which delivers the swap's prompt
 * first). Idempotent: a re-run finds nothing left to move.
 */
export function readdressFiles(
  home: string,
  from: string,
  to: string,
  before: number,
  log: (line: string) => void = () => undefined,
): void {
  const queueDir = path.join(configDir(home), 'queue');
  const inboxDir = path.join(configDir(home), 'inbox');
  let names: string[] = [];
  try {
    names = fs.readdirSync(queueDir).filter((n) => n.endsWith('.json'));
  } catch {
    /* no queue */
  }
  for (const n of names) {
    const file = path.join(queueDir, n);
    let item: QueuedSend | null;
    try {
      item = parseQueued(fs.readFileSync(file, 'utf-8'));
    } catch {
      continue;
    }
    if (!item || (item.to !== from && item.to !== to)) continue;
    if (item.inbox) fs.rmSync(file, { force: true });
    else if (item.to === from && item.created < before)
      // T-226: typed into the session before the swap: not a paste to look for in the new one.
      writeAtomic(file, JSON.stringify({ ...item, to, awaiting: undefined }));
  }
  let files: string[] = [];
  try {
    files = fs.readdirSync(path.join(inboxDir, from), { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.endsWith('.md'))
      .map((e) => e.name);
  } catch {
    return; // no inbox
  }
  for (const f of files) {
    const at = stampOf(f);
    if (at === null || at >= before) continue;
    const src = path.join(inboxDir, from, f);
    fs.mkdirSync(path.join(inboxDir, to), { recursive: true, mode: 0o700 });
    try {
      const meta = parseQueued(fs.readFileSync(`${src}.meta.json`, 'utf-8'));
      if (meta) writeAtomic(path.join(inboxDir, to, `${f}.meta.json`), JSON.stringify({ ...meta, to }));
      fs.rmSync(`${src}.meta.json`, { force: true });
    } catch {
      /* an engine notice has no sidecar */
    }
    fs.renameSync(src, path.join(inboxDir, to, f));
    log(`inbox ${from}/${f} -> ${to}/ (lead swap)`);
  }
}

export interface MessengerOptions {
  home: string;
  engine: MessengerEngine;
  typist: Typist;
  events: EngineEvents;
  log?: (line: string) => void;
  timing?: Partial<typeof MESSENGER_TIMING>;
  now?: () => number;
  /** C3: told, at the moment a message is typed, which turn it starts (a room's or a one-to-one). */
  ledger?: TurnLedger;
  /** ROOM-MODES: false drops a waiting 공지 (its room deleted, its member gone from it). */
  noticeLive?: (item: QueuedSend) => boolean;
  /** T-226: `name` takes typed input while it works (its provider's caps say attach 'pty'), so the
   *  boss's direct words go in after OWNER_BUSY_MS. Absent or false: they wait for the turn's end. */
  midTurnInput?: (name: string) => boolean;
  /** A room timeline observes its member's queue/typed/inbox progress. */
  onDelivery?: (
    item: QueuedSend,
    delivered: 'pane' | 'queued' | 'inbox' | 'held',
    reason?: string,
  ) => void;
}

interface Pending {
  file: string;
  item: QueuedSend;
}

interface InboxPending extends Pending {
  /** The inbox's `.md`; `file` is its metadata sidecar. */
  messageFile: string;
  id: string;
}

interface CancelledPending {
  id: string;
  text: string;
  at: number;
  cancelled: true;
  toRun?: string;
}

/** MSG-RECALL: an unconfirmed paste (Messenger.awaiting). */
interface Awaiting {
  id: string;
  items: QueuedSend[];
  /** When it was typed: looked for awaitMaxMs at most. */
  since: number;
  /** When its turn was first seen over (never while its status is `busy`). */
  overAt?: number;
  /** Since when nothing can be read of its session (no status, or no transcript). */
  silentAt?: number;
  /** Since when its session is not there at all. */
  goneAt?: number;
  /** T-226: 지금 보내기 on it: chat:sendNow is to be pressed, or was at `pressedAt` (pressAgainMs). */
  cut?: 'asked' | 'pressed';
  pressedAt?: number;
}

interface TypedMessage {
  text: string;
  at: number;
}


const TYPED_LIMIT = 20;

export class Messenger {
  readonly queueDir: string;
  readonly inboxDir: string;
  readonly typedDir: string;
  /** Pending sends in delivery order (file names sort by creation; inbox deliveries first). */
  private pending: Pending[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private watcher: fs.FSWatcher | null = null;
  private ticking = false;
  /** One attach types at a time. */
  private typing: Promise<unknown> = Promise.resolve();
  /** The messages being entered now (a Typist paste, a provider's own delivery): unchangeable. */
  private readonly typingItems = new Set<QueuedSend>();
  private readonly retryAt = new Map<string, number>();
  /** TOKEN-GUARD: attaches in a row that did not type, per target (the retry backoff). */
  private readonly misses = new Map<string, number>();
  /** T-230: when each target's session last started (deliverInbox, the engine's start hook). */
  private readonly startedAt = new Map<string, number>();
  /** T-230: per target, the refusal last logged (noteRefusal). */
  private readonly refusal = new Map<string, string>();
  /** Targets whose last look found them waiting on their terminal (held), since when (ms). */
  private readonly heldNow = new Map<string, number>();
  /** T-290: targets whose current hold was reported (send_held). */
  private readonly heldAlerted = new Set<string>();
  /** T-81: projects where a command of ours opened a picker (chatSendResult screen: 'picker'): held
   *  until a look finds the session no longer waiting on its terminal, messages queued or not. */
  private readonly pickerOpen = new Set<string>();
  /** MSG-RECALL: projects whose input box held a draft or a recalled prompt, since when (ms). */
  private readonly inputWait = new Map<string, number>();
  /** T-165: targets whose current input wait was reported (send_input_wait). */
  private readonly inputWaitAlerted = new Set<string>();
  /** TYPIST-STALE: per project held by its input box, the transcript's last prompt at that try
   *  (lastPrompt's key, '' for none): once another one is there, the box went in. */
  private readonly boxPrompt = new Map<string, string>();
  /** MSG-RECALL: message ids lost to another prompt once (the next loss is the last). */
  private readonly lostOnce = new Set<string>();
  /** MSG-RECALL: message ids the owner sent with 지금 보내기 while they waited for the box. */
  private readonly forced = new Set<string>();
  /** MSG-RECALL: per project, the pastes whose Enter went in while the session worked: each mark is
   *  looked for until the turn is over (overAt: when it was first seen over). Only a 지금 보내기 goes
   *  in meanwhile, and its messages stay listed but cannot be held or cancelled (being typed).
   *  T-226: also in its queue files (QueuedSend.awaiting), read back by loadQueue after a restart. */
  private readonly awaiting = new Map<string, Awaiting[]>();
  /** T-88: per message id typed in by this daemon, the transcript and the offset its mark is looked
   *  for from (typedSince): its size before the paste, moved on past every complete line looked at. */
  private readonly pastedAt = new Map<string, { file: string; at: number }>();
  private readonly whyWaiting = new Map<string, string>();
  private readonly typed = new Map<string, TypedMessage[]>();
  /** Kept for this daemon lifetime so every open messenger sees a cancellation. */
  private readonly cancelled = new Map<string, CancelledPending[]>();
  private disposed = false;
  private registryHeld: string | null = null;
  private readonly t: typeof MESSENGER_TIMING;
  private readonly now: () => number;

  constructor(private readonly opts: MessengerOptions) {
    this.queueDir = path.join(configDir(opts.home), 'queue');
    this.inboxDir = path.join(configDir(opts.home), 'inbox');
    this.typedDir = path.join(configDir(opts.home), 'typed');
    this.t = { ...MESSENGER_TIMING, ...opts.timing };
    this.now = opts.now ?? Date.now;
  }

  /** Pick up queue files (also those `agty send` wrote while the daemon was off). */
  start(): void {
    this.loadQueue();
    try {
      fs.mkdirSync(this.queueDir, { recursive: true, mode: 0o700 });
      this.watcher = fs.watch(this.queueDir, (_e, name) => {
        if (name && name.endsWith('.json')) this.loadQueue();
      });
      this.watcher.on('error', () => undefined);
    } catch {
      // No watch: files written while the daemon runs wait for the next start.
    }
  }

  dispose(): void {
    this.disposed = true;
    this.watcher?.close();
    if (this.timer) clearTimeout(this.timer);
  }

  /** A `agty send`. Never rejects. */
  async send(req: {
    to: string;
    text: string;
    ifIdle: boolean;
    from: string | null;
    source: string;
    now?: boolean;
    created?: number;
    group?: QueuedSend['group'];
    /** Office-only: a catalogue-validated command from the privileged boss. */
    raw?: boolean;
    /** A room delivery's id, made by the room (it records it in the post). */
    messageId?: string;
    /** C6: the delegated Task this message hands over (named in the header). */
    task?: string;
    /** MSG-ACTIONS: the message this one answers (replyRef makes it safe). */
    replyTo?: unknown;
    /** T-231: the sub-agent of `to` the boss's words are for (office-only). */
    run?: QueuedSend['run'];
    /** S-05: the compaction nudge (engine only). */
    kind?: 'nudge';
    /** K1: a daemon-made notice's class (QueuedSend.notice); ignored on the owner's words and room posts. */
    notice?: 'action' | 'fyi';
  }): Promise<SendResult> {
    // TOKEN-GUARD (TG-09): a message to oneself is a paid turn nobody asked for (a self-reminder
    // loop). MCP refuses it too; this covers every path (the CLI, rooms, the daemon's own sends).
    if (req.from && req.from === req.to) {
      this.guard({ trigger: 'send', to: req.to, from: req.from, source: req.source, allowed: false, reason: 'self_send' });
      return { ok: false, code: 'self_send', ...refused('send_self') };
    }
    const text = cleanText(req.text);
    if (!text.trim()) return { ok: false, code: 'empty_message', ...refused('message_empty') };
    if (Buffer.byteLength(text) > TEXT_MAX)
      return {
        ok: false,
        code: 'too_large',
        ...refused('message_too_long', { kb: TEXT_MAX / 1024 }),
      };
    if (!this.opts.engine.names().includes(req.to))
      return {
        ok: false,
        code: 'unknown_project',
        ...refused('send_project_unknown', { name: req.to, names: this.opts.engine.names().join(' ') }),
      };
    const refusal = this.opts.engine.refuses?.(req.to, req);
    if (refusal) return { ok: false, ...refusal };
    const replyTo = replyRef(req.replyTo); // a raw command has no header to carry it (messageOf)
    // REPLY-FULL: a room post's reply keeps the short quote (its original is a room post, not this
    // agent's transcript). ponytail: look rooms up in their own store if that ever matters.
    const quote = replyTo && !req.group ? await this.replyQuote(req.to, replyTo) : undefined;
    const item: QueuedSend = {
      v: 1,
      to: req.to,
      text,
      from: req.from,
      source: req.source,
      ifIdle: req.ifIdle,
      created: req.created ?? this.now(),
      messageId: req.messageId ?? newMessageId(),
      // Commands follow the ordinary idle-turn queue: they never interrupt a turn.
      ...(req.now && !req.raw && { now: true }),
      ...(req.group && { group: req.group }),
      ...(req.task && req.from && TASK_ID.test(req.task) && { task: req.task }),
      ...(replyTo && { replyTo }),
      ...(quote && { quote }),
      ...(req.run && { run: req.run }),
      ...(req.kind === 'nudge' && !req.from && { kind: 'nudge' as const }),
      ...(req.notice &&
        (req.group ? req.notice === 'fyi' : req.from || req.source === 'engine') && { notice: req.notice }),
      ...(req.raw &&
      req.from === null &&
      req.source.startsWith('messenger:') &&
      slashTextProblem(text) === null
        ? { raw: true as const }
        : {}),
    };
    let s = this.opts.engine.sessionOf(req.to);
    // An idle-retired project resumes before delivery, so this very message is
    // typed into its resumed conversation. K1: an FYI never starts anything.
    if (s === null && !item.raw && !fyi(item) && (await this.opts.engine.wake?.(req.to))?.ok)
      s = this.opts.engine.sessionOf(req.to);
    // An ordinarily off project takes the inbox-first path. Its start hook
    // makes that inbox the first prompt; a burst while Claude starts makes one
    // start, not many. A crash-guarded or idle-retired project leaves it there.
    // A raw command still needs a live session.
    if (s === null && !item.raw && !fyi(item)) {
      const id = this.toInbox(item, 'off');
      if (!id) return { ok: false, code: 'queue_failed', ...refused('inbox_write_failed') };
      await this.opts.engine.startFromInbox?.(req.to);
      return {
        ok: true,
        delivered: 'inbox',
        reason: 'off',
        ...(fromApp(item) && { id }),
        ...this.idOf(item),
      };
    }
    if ((s === null || s === 'terminal') && !fyi(item)) {
      // A command acts on a live session; an inbox file would run it at some later start.
      if (item.raw)
        return {
          ok: false,
          code: 'not_running',
          ...refused('command_needs_live'),
        };
      const reason = s === 'terminal' ? 'terminal' : 'off';
      const id = this.toInbox(item, reason);
      if (!id) return { ok: false, code: 'queue_failed', ...refused('inbox_write_failed') };
      return {
        ok: true,
        delivered: 'inbox',
        reason,
        ...(fromApp(item) && { id }),
        ...this.idOf(item),
      };
    }
    // Behind messages already waiting for this session (they keep their order).
    // K1: a notice always waits for the tick (its batch window, or a paste to ride in). A message
    // behind a waiting FYI (a room 공지 too) goes in from the tick, with the FYIs along.
    const line = [...this.pending.filter((p) => p.item.to === req.to), { item }];
    let tried: TypeResult | undefined;
    if (!item.notice && typeof s === 'object' && s && this.next(req.to, s, line)?.item === item) {
      tried = await this.attempt(s, [item]);
      if (tried === 'typed' || tried === 'pickerOpen') {
        if (tried === 'pickerOpen') {
          this.pickerOpen.add(req.to);
          this.schedule(this.t.tickMs);
        }
        if (item.messageId) this.pastedAt.delete(item.messageId);
        this.record(item, 'pane');
        return { ok: true, delivered: 'pane', ...this.idOf(item), ...(tried === 'pickerOpen' && { screen: 'picker' as const }) };
      }
    }
    const name = stampName(item.created, '.json');
    if (!this.enqueue(item, name))
      return { ok: false, code: 'queue_failed', ...refused('queue_write_failed') };
    if (tried === 'lost' || tried === 'unsubmitted')
      this.lost(req.to, this.pending.filter((p) => p.item === item), tried === 'unsubmitted');
    if (tried === 'unconfirmed') this.await(req.to, [item]);
    this.record(item, 'queued');
    return { ok: true, delivered: 'queued', id: name, ...this.idOf(item) };
  }

  /** ROOM-MODES: the room 공지 waiting for `to` that fit in a paste of `bytes` so far (oldest first).
   *  `skip`: one already typed (it leaves the queue there). The tick is their only way in: a send
   *  behind a waiting FYI is queued (send). */
  private riders(to: string, bytes: number, skip: (p: Pending) => boolean): Pending[] {
    const out: Pending[] = [];
    bytes += Buffer.byteLength(ROOM_NOTICE_LINE) + Buffer.byteLength(ROOM_NOTICE_END) + 3;
    for (const p of this.pending.filter((x) => x.item.to === to && roomNotice(x.item))) {
      if (this.typingItems.has(p.item)) continue;
      // Its room is gone, or the member left it: it is no longer theirs to get.
      if (this.opts.noticeLive && !this.opts.noticeLive(p.item)) {
        this.drop(p, 'its room is gone or the member left it');
        continue;
      }
      if (skip(p)) continue;
      bytes += Buffer.byteLength(messageOf(p.item)) + 1;
      if (bytes > TEXT_MAX) break;
      out.push(p);
    }
    return out;
  }

  /** REPLY-FULL: the quote line for `r` when the short one will not do (see Engine.replied). */
  private async replyQuote(to: string, r: ChatReply): Promise<string | undefined> {
    const found = await (this.opts.engine.replied?.(to, r.id) ?? Promise.resolve(null)).catch(() => null);
    const sender = r.sender ?? BOSS_NAME;
    if (found === 'missing') return `${quoteLine(sender, r.text)} ${NO_ORIGINAL}`;
    return found && typeof found === 'object' ? fullQuote(sender, maskText(cleanText(found.text))) : undefined;
  }

  /** The id a result reports: only a message whose header carries the mark has one to bind. */
  private idOf(item: QueuedSend): { messageId?: string } {
    return item.messageId && messageOf(item) !== item.text ? { messageId: item.messageId } : {};
  }

  /** TOKEN-GUARD (directive §4): one event per input the engine blocked or dropped: what made it,
   *  for whom, why. Ids and names only: never a message body or a token. */
  guard(fields: Record<string, unknown>): void {
    this.opts.events.append('token_guard', 'engine', fields);
    this.log(`token guard: ${String(fields.reason)} (${String(fields.trigger)} → ${String(fields.to ?? '')})`);
  }

  /** The boss's messages waiting for `to` (the app's 보냄(대기 중) after a reload). */
  queuedFor(to: string): Array<{
    id: string;
    text: string;
    at: number;
    now?: boolean;
    edited?: boolean;
    cancelled?: boolean;
    held?: boolean;
    inputWait?: boolean;
    inputWaitLong?: boolean;
    typed?: boolean;
    failed?: boolean;
    messageId?: string;
    replyTo?: ChatReply;
    toRun?: string;
  }> {
    const queued = this.pending
      .filter((p) => p.item.to === to && fromApp(p.item) && !roomNotice(p.item)) // never in a DM
      .map((p) => this.queuedView(path.basename(p.file), p.item));
    return [...queued, ...this.inboxQueuedFor(to), ...(this.cancelled.get(to) ?? [])];
  }

  /** 지금 보내기: the boss's waiting message `id` becomes a `now` one (goes in at the next check). */
  promote(to: string, id: string): SendResult {
    const p = this.pending.find(
      (x) => x.item.to === to && path.basename(x.file) === id && fromApp(x.item),
    );
    if (!p) return { ok: false, code: 'not_queued', ...refused('not_waiting') };
    if (p.item.raw)
      return { ok: false, code: 'not_queued', ...refused('command_after_turn') };
    // T-226: typed already (Claude Code holds it for its next step): another paste would be a second
    // copy, so chat:sendNow alone is pressed (tick, pressNow), once however often this is asked.
    if (this.isTyping(p)) {
      const w = this.awaitingOf(p.item);
      if (!w || !this.opts.midTurnInput?.(to)) return this.typingRefusal();
      w.cut ??= 'asked';
      void this.tick();
      return { ok: true, delivered: 'queued', id };
    }
    // MSG-RECALL: 지금 보내기 on one waiting for the input box: the owner's choice, no box check.
    if (p.item.messageId && this.inputWait.has(to)) this.forced.add(p.item.messageId);
    if (p.item.failed) {
      // MSG-RECALL: 다시 보내기 on a lost one: it goes in again as it was (the box check, the mark).
      const { failed: _failed, ...item } = p.item;
      try {
        writeAtomic(p.file, JSON.stringify(item));
      } catch (err) {
        this.log(`queue ${to}: ${err instanceof Error ? err.message : String(err)}`);
        return { ok: false, code: 'queue_failed', ...refused('queue_write_failed') };
      }
      p.item = item;
    } else if (!p.item.now) {
      const item = { ...p.item, now: true };
      try {
        writeAtomic(p.file, JSON.stringify(item));
      } catch (err) {
        this.log(`queue ${to}: ${err instanceof Error ? err.message : String(err)}`);
        return { ok: false, code: 'queue_failed', ...refused('queue_write_failed') };
      }
      p.item = item;
    }
    this.retryAt.delete(to); // 즉시 skips the pause after a miss (misses stay: a session that keeps refusing backs off)
    void this.tick();
    return { ok: true, delivered: 'queued', id };
  }

  /** MSG-HOLD2: keep the boss's queued message `id` from delivery while it is edited (`on`), or
   *  let it go again (the edit cancelled, the original approved). Any privileged page may decide:
   *  the page that started the edit may be gone (a reload, a daemon restart). False: not a waiting
   *  message any more, or the Typist is entering it already (nothing to hold back). */
  hold(to: string, id: string, on: boolean): boolean {
    const target = this.pending.find(
      (p) => p.item.to === to && path.basename(p.file) === id && fromApp(p.item),
    );
    if (!target || this.isTyping(target)) return false;
    if (!!target.item.held === on) return true;
    const { held: _held, ...rest } = target.item;
    const item: QueuedSend = on ? { ...rest, held: true } : rest;
    try {
      writeAtomic(target.file, JSON.stringify(item));
    } catch (err) {
      this.log(`hold ${to}: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
    target.item = item;
    this.opts.events.append('send_hold', item.source, { to, id, on });
    if (!on) void this.tick();
    return true;
  }

  /** Cancel a boss message before the Typist has started entering it. */
  cancel(to: string, id: string): SendResult {
    const target = this.pendingTarget(to, id);
    if (!target) return { ok: false, code: 'not_queued', ...refused('message_gone') };
    if (this.isTyping(target)) return this.typingRefusal();
    try {
      fs.rmSync(target.file, { force: true });
      if ('messageFile' in target) fs.rmSync(target.messageFile, { force: true });
    } catch (err) {
      this.log(`cancel ${to}: ${err instanceof Error ? err.message : String(err)}`);
      return { ok: false, code: 'queue_failed', ...refused('queue_write_failed') };
    }
    if ('messageFile' in target) this.requeueInbox(to, path.basename(target.messageFile));
    else this.pending = this.pending.filter((p) => p !== target);
    this.holdOver(to);
    this.cancelled.set(to, [
      ...(this.cancelled.get(to) ?? []).filter((p) => p.id !== id),
      { id, text: target.item.text, at: target.item.created, cancelled: true, ...(target.item.run && { toRun: runDesc(target.item.run) }) },
    ]);
    this.opts.events.append('send_cancel', target.item.source, { to, id });
    void this.tick();
    return { ok: true, delivered: 'queued', id };
  }

  /** Replace a boss message in place before the Typist has started entering it (and, given one, the message it answers). */
  edit(to: string, id: string, rawText: string, replyTo?: ChatReply): SendResult {
    const target = this.pendingTarget(to, id);
    if (!target) return { ok: false, code: 'not_queued', ...refused('message_gone') };
    if (this.isTyping(target)) return this.typingRefusal();
    const edited = withoutAttachmentTail(cleanText(rawText));
    if (!edited.body.trim())
      return { ok: false, code: 'empty_message', ...refused('message_empty') };
    const kept = withoutAttachmentTail(target.item.text).attachments;
    const added = edited.attachments.filter((line) => !kept.includes(line));
    const text = [edited.body, ...kept, ...added].join('\n');
    if (Buffer.byteLength(text) > TEXT_MAX)
      return {
        ok: false,
        code: 'too_large',
        ...refused('message_too_long', { kb: TEXT_MAX / 1024 }),
      };
    const { raw, held: _held, quote, ...rest } = target.item; // saving the edit ends its hold
    const item: QueuedSend = {
      ...rest,
      text,
      edited: true,
      ...(replyTo && !rest.run && { replyTo }),
      // REPLY-FULL: the quote stays with the message it was made for.
      ...(quote && (!replyTo || replyTo.id === rest.replyTo?.id) && { quote }),
      ...(raw && slashTextProblem(text) === null && { raw: true }),
    };
    try {
      if ('messageFile' in target) {
        // Inbox delivery reads this exact file, so its stable name and any
        // adjacent attachment paths survive the atomic replacement.
        writeAtomic(target.messageFile, messageOf({ ...item, raw: undefined }));
      }
      writeAtomic(target.file, JSON.stringify(item));
    } catch (err) {
      this.log(`edit ${to}: ${err instanceof Error ? err.message : String(err)}`);
      return { ok: false, code: 'queue_failed', ...refused('queue_write_failed') };
    }
    if ('messageFile' in target) this.requeueInbox(to, path.basename(target.messageFile));
    else target.item = item;
    this.opts.events.append('send_edit', item.source, { to, id });
    void this.tick();
    return { ok: true, delivered: 'queued', id };
  }

  /** E1's start hook: the inbox as the first message, once the session is idle. */
  deliverInbox(name: string): void {
    this.startedAt.set(name, this.now());
    this.refusal.delete(name); // each start tells its first refusal again
    this.queueInbox(name);
  }

  /** T-226: a start already queued inbox file `file` (queueInbox copies its text) and it was cancelled
   *  or edited since: that delivery is made anew from the files as they are now. */
  private requeueInbox(name: string, file: string): void {
    const p = this.pending.find((x) => x.item.to === name && x.item.inbox?.includes(file));
    if (!p) return;
    this.done(p);
    this.queueInbox(name);
  }

  /** The inbox as one queued delivery. */
  private queueInbox(name: string): void {
    const dir = path.join(this.inboxDir, name);
    const queued = new Set(this.pending.flatMap((p) => p.item.inbox ?? []));
    let files: string[];
    try {
      files = fs
        .readdirSync(dir)
        .filter((f) => f.endsWith('.md') && !queued.has(f))
        .sort();
    } catch {
      return;
    }
    if (!files.length) return;
    const texts = files
      .map((f) => {
        try {
          return fs.readFileSync(path.join(dir, f), 'utf-8').trimEnd();
        } catch {
          return '';
        }
      })
      .filter(Boolean);
    const created = this.now();
    // "0-" sorts before every timestamped name: the first message of the session.
    this.enqueue(
      { v: 1, to: name, ...inboxDelivery(texts, created), from: null, source: 'engine', ifIdle: false, created, inbox: files },
      `0-${stampName(created, '.json')}`,
    );
  }

  /** A message straight to the inbox (renew's handoff, revive's notice). TYPIST-STALE: `replaces`, a
   *  notice's first words: such notices still waiting there go, so only the newest one is delivered
   *  (11-04: every reboot's 자동 복구 piled up before one start delivered them all). */
  writeInbox(name: string, text: string, replaces?: string | readonly string[]): boolean {
    try {
      if (replaces) {
        const dir = path.join(this.inboxDir, name);
        let files: string[] = [];
        try {
          files = fs.readdirSync(dir).filter((f) => f.endsWith('.md'));
        } catch {
          /* no inbox yet */
        }
        const gone = new Set<string>();
        const heads = typeof replaces === 'string' ? [replaces] : replaces;
        for (const f of files)
          if (heads.some((h) => fs.readFileSync(path.join(dir, f), 'utf-8').startsWith(h))) {
            fs.rmSync(path.join(dir, f), { force: true });
            gone.add(f);
            this.log(`inbox ${name}/${f}: an older notice, replaced by a new one`);
          }
        // A start already queued them (deliverInbox copies the text): that delivery goes too, unless
        // it is being typed; the inbox files it held still wait there for the next start.
        for (const p of this.pending)
          if (p.item.to === name && p.item.inbox?.some((f) => gone.has(f)) && !this.typingItems.has(p.item))
            this.done(p);
      }
      writeAtomic(path.join(this.inboxDir, name, stampName(this.now(), '.md')), text);
      return true;
    } catch (err) {
      this.log(`inbox ${name}: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  }

  /** Take back one exact inbox entry when its sender's action could not continue, or (T-277) a
   *  daemon notice with that text still in the queue and not being typed. */
  takeInbox(name: string, text: string): boolean {
    const clean = cleanText(text);
    const queued = this.pending.find(
      (p) =>
        p.item.to === name &&
        p.item.source === 'engine' &&
        !p.item.inbox && // an inbox delivery: its files are the entry
        p.item.text === clean &&
        !this.isTyping(p),
    );
    if (queued) {
      this.done(queued);
      this.log(`queue ${name}/${path.basename(queued.file)}: taken back`);
      return true;
    }
    const dir = path.join(this.inboxDir, name);
    let files: string[];
    try {
      files = fs.readdirSync(dir).filter((f) => f.endsWith('.md')).sort();
    } catch {
      return false;
    }
    for (const f of files) {
      const file = path.join(dir, f);
      try {
        if (fs.readFileSync(file, 'utf-8') !== text) continue;
        fs.rmSync(file, { force: true });
        this.log(`inbox ${name}/${f}: taken back`);
        return true;
      } catch {
        /* a concurrent delivery may have removed it */
      }
    }
    return false;
  }

  /** D3b: after a Lead swap (readdressFiles ran): forget what this daemon held in memory for
   *  `names` (pending items, typed hints, retry pauses) and read their queue files again. */
  resync(names: string[]): void {
    // T-226: typed and unconfirmed is nothing being typed now: read again from its file, as the rest.
    for (const name of names) {
      for (const w of this.awaiting.get(name) ?? []) for (const i of w.items) this.typingItems.delete(i);
      this.awaiting.delete(name);
    }
    // The one being typed stays as it is (its own tick finishes it).
    this.pending = this.pending.filter((p) => !names.includes(p.item.to) || this.typingItems.has(p.item));
    for (const name of names) {
      this.typed.delete(name);
      this.retryAt.delete(name);
      this.misses.delete(name);
      this.heldNow.delete(name);
      this.heldAlerted.delete(name);
      this.pickerOpen.delete(name);
      this.whyWaiting.delete(name);
    }
    this.loadQueue();
  }

  /** Waiting messages (tests, status). */
  get queued(): QueuedSend[] {
    return this.pending.map((p) => p.item);
  }

  // ── Internals ───────────────────────────────────────────────

  private queuedView(id: string, item: QueuedSend) {
    const w = this.awaitingOf(item);
    const typed = !!w;
    return {
      id,
      text: item.text,
      at: item.created,
      // T-226: of a typed one, whether its chord counts as pressed (the page offers 지금 보내기 otherwise).
      ...((w ? w.cut : item.now) && { now: true }),
      ...(item.edited && { edited: true }),
      ...(item.held && { held: true }),
      ...(item.failed && { failed: true }),
      ...(typed && { typed: true }),
      ...(!item.failed && !typed && this.inputWait.has(item.to) && { inputWait: true }),
      ...(!item.failed &&
        !typed &&
        this.now() - (this.inputWait.get(item.to) ?? Infinity) >= this.t.inputWaitNoteMs && { inputWaitLong: true }),
      ...(item.replyTo && { replyTo: item.replyTo }),
      ...(item.run && { toRun: runDesc(item.run) }),
      ...this.idOf(item),
    };
  }

  /** Boss inbox entries carry metadata beside their unchanged `.md` delivery file. */
  private inboxQueuedFor(to: string) {
    const dir = path.join(this.inboxDir, to);
    let names: string[];
    try {
      names = fs
        .readdirSync(dir)
        .filter((name) => name.endsWith('.md.meta.json'))
        .sort();
    } catch {
      return [];
    }
    return names.flatMap((meta) => {
      const file = meta.slice(0, -'.meta.json'.length);
      const p = this.inboxPending(to, `inbox:${file}`);
      return p ? [this.queuedView(p.id, p.item)] : [];
    });
  }

  private inboxPending(to: string, id: string): InboxPending | null {
    if (!id.startsWith('inbox:')) return null;
    const file = id.slice('inbox:'.length);
    if (!file.endsWith('.md') || path.basename(file) !== file) return null;
    const messageFile = path.join(this.inboxDir, to, file);
    const metaFile = `${messageFile}.meta.json`;
    let item: QueuedSend | null;
    try {
      if (!fs.statSync(messageFile).isFile()) return null;
      item = parseQueued(fs.readFileSync(metaFile, 'utf-8'));
    } catch {
      return null;
    }
    return item && item.to === to && fromApp(item)
      ? { file: metaFile, messageFile, item, id }
      : null;
  }

  private pendingTarget(to: string, id: string): Pending | InboxPending | null {
    const queued = this.pending.find(
      (p) => p.item.to === to && path.basename(p.file) === id && fromApp(p.item),
    );
    return queued ?? this.inboxPending(to, id);
  }

  private isTyping(target: Pending | InboxPending): boolean {
    return [...this.typingItems].some(
      (t) =>
        t === target.item ||
        ('messageFile' in target && !!t.inbox?.includes(path.basename(target.messageFile))),
    );
  }

  /** T-226: the unconfirmed paste `item` is in. */
  private awaitingOf(item: QueuedSend): Awaiting | undefined {
    return this.awaiting.get(item.to)?.find((w) => w.items.includes(item));
  }

  private typingRefusal(): SendResult {
    return { ok: false, code: 'typing', ...refused('already_typing') };
  }

  /** What goes into `to` now from its `line` (in order): the first when the session is
   *  idle (or busy only with background work: its main turn is over); while it
   *  works, the first `now` one (the others wait for idle). */
  private next<T extends { item: QueuedSend }>(
    to: string,
    s: { status?: string; transcript?: string },
    line: T[],
  ): T | undefined {
    const pick = this.pickNext(to, s, line);
    // Say why a message waits, once per change: a silent hold cost 90 s of guessing (10-22).
    const why = pick || !line.length ? '' : this.waitReason(to, s);
    if (why !== (this.whyWaiting.get(to) ?? '')) {
      if (why) this.log(`"${to}": messages wait: ${why}`);
      if (why) this.whyWaiting.set(to, why);
      else this.whyWaiting.delete(to);
    }
    return pick;
  }

  private pickNext<T extends { item: QueuedSend }>(
    to: string,
    s: { status?: string; transcript?: string },
    line: T[],
  ): T | undefined {
    if (this.opts.engine.renewing(to) || (this.retryAt.get(to) ?? 0) > this.now()) return undefined;
    // TYPIST-STALE: the one the owner pressed 지금 보내기 on while the box held them back goes first:
    // the head (an agent's or the engine's message, a start's notice) would only find the box
    // taken again, and only the pressed one goes in with what the box holds (force).
    const forced = line.find((p) => !!p.item.messageId && this.forced.has(p.item.messageId));
    if (turnEnded(s.status)) return forced ?? line[0]; // idle, or `shell` (RENEW-STUCK)
    // Only `busy` takes a 즉시 message. Any other status (`waiting`, none at all)
    // is judged by the transcript like a busy one: is its main turn over?
    // 지금 보내기 before the boss's words due (T-226): only his own press asks for chat:sendNow.
    const urgent = s.status === 'busy' ? (forced ?? line.find((p) => p.item.now) ?? this.ownerHead(line)) : undefined;
    if (urgent || !line.length || !s.transcript) return urgent;
    return turnOver(tail(s.transcript), this.now(), this.t.quietMs) ? (forced ?? line[0]) : undefined;
  }

  /** T-226: the boss's oldest waiting direct message to a working session, once it waited
   *  ownerBusyMs. Not when that one is a command of his (it waits for idle, and his later words keep
   *  their order). */
  private ownerHead<T extends { item: QueuedSend }>(line: T[]): T | undefined {
    const head = line.find((p) => ownerDirect(p.item));
    return head && this.ownerDue(head.item) ? head : undefined;
  }

  /** T-226: the boss's direct words (not a command) that waited ownerBusyMs, to an agent that takes
   *  typed input mid-turn. The page shows its bound label by the same caps (midTurnInput). */
  private ownerDue(m: QueuedSend): boolean {
    return ownerDirect(m) && !m.raw && this.now() - m.created >= this.t.ownerBusyMs && !!this.opts.midTurnInput?.(m.to);
  }

  /** What may go in while the session works: 즉시 보내기, or the boss's words due (T-226). */
  private cutsIn(m: QueuedSend): boolean {
    return (!!m.now && !m.raw) || this.ownerDue(m);
  }

  private waitReason(to: string, s: { status?: string }): string {
    if (this.opts.engine.renewing(to)) return 'its renewal or a Lead swap is under way';
    if (this.inputWait.has(to)) return 'its input box holds a draft or a recalled prompt';
    if ((this.retryAt.get(to) ?? 0) > this.now()) return 'pause after a miss';
    return `session ${s.status ?? 'without status'}, main turn running`;
  }

  /** Projects whose messages are held: their session needs an answer at its terminal. */
  held(to: string): boolean {
    // A waiting FYI is no held message: it waits for a paste, not for the terminal.
    return this.pickerOpen.has(to) || (this.heldNow.has(to) && this.pending.some((p) => p.item.to === to && !fyi(p.item)));
  }

  /** T-141: the picker a command of ours opened is up (held, and the app shows its notice). */
  pickerUp(to: string): boolean {
    return this.pickerOpen.has(to);
  }

  /** T-230: `to`'s session started (deliverInbox, the start hook) less than startGraceMs ago. */
  private inStartGrace(to: string): boolean {
    return this.now() - (this.startedAt.get(to) ?? -Infinity) < this.t.startGraceMs;
  }

  /** T-230: why tries at `to` are refused (REFUSED, or held), logged once per change of reason or of
   *  the start grace, never per tick; null: a try went in (the next refusal is told again). Never the
   *  message. */
  private noteRefusal(to: string, why: string | null): void {
    const line = why === null ? '' : `${why}; ${this.inStartGrace(to) ? 'inside' : 'outside'} its start grace`;
    if (line === (this.refusal.get(to) ?? '')) return;
    if (!line) return void this.refusal.delete(to);
    this.refusal.set(to, line);
    this.log(`"${to}": try refused: ${line}`);
  }

  /** typeIn, unless the session waits on its terminal (held): then no attach, and the
   *  usual pause before the next look. */
  private attempt(s: { id: string; transcript?: string }, items: QueuedSend[]): Promise<TypeResult> {
    // T-303: told in the same synchronous step as the look that picked it (renewing()), until its verdict.
    const run = this.tryOnce(s, items);
    this.opts.engine.trying?.(items[0].to, run);
    return run;
  }

  private async tryOnce(s: { id: string; transcript?: string }, items: QueuedSend[]): Promise<TypeResult> {
    const item = items[0];
    const to = item.to;
    const id = s.id;
    const queued = items.filter((i) => this.pending.some((p) => p.item === i));
    const held = await (this.opts.engine.held?.(to) ?? Promise.resolve(false)).catch(() => false);
    if (held) {
      if (!this.heldNow.has(to)) {
        this.log(`"${to}" waits on its terminal; its messages wait too`);
        this.heldNow.set(to, this.now());
      } else if (!this.heldAlerted.has(to) && this.now() - this.heldNow.get(to)! >= this.t.inputWaitAlertMs) {
        // T-290: only someone at that terminal can answer it, and no notice reaches the agent meanwhile
        // (it waits in the same queue): told once per hold, as a long input wait (send_input_wait).
        const waiting = this.pending.filter((p) => p.item.to === to && !fyi(p.item)).length;
        if (waiting) {
          this.heldAlerted.add(to);
          this.log(`"${to}": ${waiting} message(s) waited ${this.t.inputWaitAlertMs} ms on a dialog at its terminal; reported`);
          this.opts.events.append('send_held', 'engine', { to, waiting });
        }
      }
      this.noteRefusal(to, 'a dialog or picker waits on its terminal (held)');
      this.retryAt.set(to, this.now() + this.t.retryMs);
      for (const i of items) this.opts.onDelivery?.(i, 'held');
      return 'notReady';
    }
    this.heldNow.delete(to);
    this.heldAlerted.delete(to);
    // T-303: an action that stops the session (renewing()) began during that look: nothing typed, no miss.
    if (this.opts.engine.renewing(to)) return 'notReady';
    // TYPIST-STALE: the prompt the transcript ends with before this try (boxPrompt).
    const before = s.transcript ? (lastPrompt(tail(s.transcript))?.key ?? '') : undefined;
    // T-226: on disk before the paste: a daemon stopped while it waits for the verdict leaves it too.
    const guard = guarded(item) ? { id: item.messageId!, since: this.now() } : undefined;
    if (guard) this.markAwaiting(items, guard);
    // T-88: where this paste's marks are looked for from (seen), whatever the turn writes after it.
    if (s.transcript) {
      const size = fs.statSync(s.transcript, { throwIfNoEntry: false })?.size ?? 0;
      const pasted = { file: s.transcript, at: size };
      for (const i of items) {
        if (!i.messageId) continue;
        this.pastedAt.set(i.messageId, pasted);
        // Into the item (a send typed at once is queued with it) and its queue file: a restart
        // before the mark is seen still reads from here. The file as it is, plus this only.
        i.pasted = pasted;
        const p = this.pending.find((x) => x.item === i);
        if (!p) continue;
        try {
          const onDisk = parseQueued(fs.readFileSync(p.file, 'utf-8'));
          if (onDisk && onDisk.text === i.text) writeAtomic(p.file, JSON.stringify({ ...onDisk, pasted }));
        } catch {
          /* gone meanwhile: heldOnDisk says so next */
        }
      }
    }
    const r = await this.typeIn(id, items, queued);
    // Typed: its file goes. Unconfirmed: Claude may hold it (await). Anything else was not submitted: at
    // most its text is in the input box, which the next try's box check finds. T-306: unsubmitted keeps
    // the guard on disk: a person may enter that paste, and a daemon started in the pause knows of no
    // paste in the box (the provider's memory is gone), so it looks for the mark as for an unconfirmed one.
    if (guard && r !== 'typed' && r !== 'unconfirmed' && r !== 'pickerOpen' && r !== 'unsubmitted') this.markAwaiting(items);
    if (r === 'inputBusy' && before !== undefined) this.boxPrompt.set(to, before);
    return r;
  }

  /** After an attempt: a miss stretches the next pause (doubling, capped) and is reported once
   *  when it keeps missing; a typed message resets both. The message itself always stays queued. */
  private settle(to: string, r: TypeResult, typist = false): void {
    const why = REFUSED[r];
    if (why) this.noteRefusal(to, why);
    else if (r === 'typed' || r === 'unconfirmed' || r === 'pickerOpen') this.noteRefusal(to, null);
    // T-230: a session just started that does not say idle yet: no miss, the next tick looks again
    // (12-03 02:20: a wake's message waited the whole 30 s pause behind its first try).
    if (r === 'notReady' && !typist && this.inStartGrace(to)) {
      this.retryAt.delete(to);
      return;
    }
    // MSG-RECALL: a draft or a recalled prompt in the box: look again after the usual pause, no
    // miss counted (the session is fine; its box is the owner's).
    if (r === 'inputBusy') {
      if (!this.inputWait.has(to)) {
        this.log(`"${to}": its input box is not empty; messages wait until it is`);
        this.inputWait.set(to, this.now());
      } else if (!this.inputWaitAlerted.has(to) && this.now() - this.inputWait.get(to)! >= this.t.inputWaitAlertMs) {
        // T-165: whatever holds the box (a person's forgotten draft, a paste of ours no longer known
        // as ours), only someone at that terminal can clear it: told once per wait.
        const waiting = this.pending.filter((p) => p.item.to === to).length;
        if (waiting) {
          this.inputWaitAlerted.add(to);
          this.log(`"${to}": ${waiting} message(s) waited ${this.t.inputWaitAlertMs} ms on its input box; reported`);
          this.opts.events.append('send_input_wait', 'engine', { to, waiting });
        }
      }
      this.retryAt.set(to, this.now() + this.t.retryMs);
      return;
    }
    this.inputWait.delete(to);
    this.inputWaitAlerted.delete(to);
    this.boxPrompt.delete(to);
    if (r === 'typed' || r === 'unconfirmed' || r === 'pickerOpen') {
      this.retryAt.delete(to);
      this.misses.delete(to);
      return;
    }
    const n = (this.misses.get(to) ?? 0) + 1;
    this.misses.set(to, n);
    this.retryAt.set(to, this.now() + this.t.retryMs * Math.min(2 ** (n - 1), RETRY_MAX_FACTOR));
    if (n === STUCK_MISSES) {
      this.log(`"${to}": ${n} tries in a row did not type; trying less often`);
      this.opts.events.append('send_stuck', 'engine', { to, misses: n });
    }
  }

  /** Type through the Typist, one attach at a time; a miss holds this target off for a while.
   *  D5: an agent that takes messages itself gets it from its provider (no attach). */
  private typeIn(id: string, items: QueuedSend[], queued: QueuedSend[]): Promise<TypeResult> {
    const item = items[0];
    const text = pasteOf(items);
    // The turn belongs to the first message (its header starts the paste); the others are known too.
    const typedAll = () => {
      this.rememberTyped(item.to, text);
      for (const i of [...items].reverse()) this.opts.ledger?.typed(item.to, i);
    };
    // Check and mark in one synchronous step (MSG-HOLD2): no hold can slip in between.
    if (this.heldOnDisk(queued)) return Promise.resolve('notReady');
    const own = this.opts.engine.deliver?.(item.to, text, {
      ...(item.task && { task: item.task }),
      ...(item.group && { group: item.group }),
      // MSG-RECALL: the id the delivery confirms by, only when the paste carries its mark (a raw
      // command has no header to carry one).
      ...(item.messageId && text.includes(` ⟨m:${item.messageId}⟩`) && { messageId: item.messageId }),
      // Only 지금 보내기 presses chat:sendNow. The boss's words due (T-226) go with Enter, which a busy
      // session's input takes too: Claude Code queues them.
      ...(item.now && !item.raw && { now: true }),
      ...(item.messageId && this.forced.has(item.messageId) && { force: true }),
    });
    if (own) {
      for (const i of items) this.typingItems.add(i);
      return own
        .catch((err: unknown) => {
          this.log(`deliver to ${item.to}: ${err instanceof Error ? err.message : String(err)}`);
          return 'failed' as const;
        })
        .then((r) => {
          for (const i of items) this.typingItems.delete(i);
          // A forced (지금 보내기) try that found the session not ready keeps its force for the next.
          if (item.messageId && r !== 'notReady') this.forced.delete(item.messageId);
          if (r === 'typed' || r === 'unconfirmed' || r === 'pickerOpen') typedAll(); // the paste and its Enter went in
          this.settle(item.to, r);
          return r;
        });
    }
    const run = this.typing.then(async () => {
      let r: TypeResult;
      if (this.heldOnDisk(queued)) return 'notReady' as const; // held while waiting for the Typist
      try {
        for (const i of items) this.typingItems.add(i);
        r = await this.opts.typist.type(id, text, {
          whileWorking: this.cutsIn(item),
          ...(!item.now && this.cutsIn(item) && { queue: true }),
          busy: (() => {
            const s = this.opts.engine.sessionOf(item.to);
            return typeof s === 'object' && s?.status === 'busy';
          })(),
          earlier: this.typedFor(item.to).map((m) => m.text),
          onTyped: typedAll,
        });
      } catch (err) {
        this.log(`type into ${item.to}: ${err instanceof Error ? err.message : String(err)}`);
        r = 'failed';
      }
      for (const i of items) this.typingItems.delete(i);
      this.settle(item.to, r, true); // its notReady may follow a paste (chat.ts typeText): no grace
      return r;
    });
    this.typing = run.catch(() => undefined);
    return run;
  }

  /** The last messages pasted into a project's session, loaded lazily after a daemon restart. */
  private typedFor(to: string): TypedMessage[] {
    const known = this.typed.get(to);
    if (known) return known;
    let messages: TypedMessage[] = [];
    try {
      const raw: unknown = JSON.parse(
        fs.readFileSync(path.join(this.typedDir, `${to}.json`), 'utf-8'),
      );
      if (Array.isArray(raw))
        messages = raw
          .filter(
            (m): m is TypedMessage =>
              !!m &&
              typeof m === 'object' &&
              typeof (m as TypedMessage).text === 'string' &&
              typeof (m as TypedMessage).at === 'number',
          )
          .slice(-TYPED_LIMIT);
    } catch {
      // No history (or an interrupted/old file): this is only a self-healing hint.
    }
    this.typed.set(to, messages);
    return messages;
  }

  private rememberTyped(to: string, text: string): void {
    const messages = [...this.typedFor(to), { text, at: this.now() }].slice(-TYPED_LIMIT);
    this.typed.set(to, messages);
    try {
      writeAtomic(path.join(this.typedDir, `${to}.json`), `${JSON.stringify(messages)}\n`);
    } catch (err) {
      this.log(`typed history ${to}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private enqueue(item: QueuedSend, name = stampName(item.created, '.json')): boolean {
    const file = path.join(this.queueDir, name);
    try {
      writeAtomic(file, JSON.stringify(item));
    } catch (err) {
      this.log(`queue ${item.to}: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
    this.add({ file, item });
    return true;
  }

  private add(p: Pending): void {
    if (this.pending.some((x) => x.file === p.file)) return;
    if (p.item.now) this.retryAt.delete(p.item.to); // 즉시 skips the pause after a miss
    this.pending.push(p);
    this.pending.sort((a, b) => path.basename(a.file).localeCompare(path.basename(b.file)));
    this.schedule(this.t.tickMs);
  }

  private loadQueue(): void {
    let names: string[];
    try {
      names = fs.readdirSync(this.queueDir).filter((n) => n.endsWith('.json'));
    } catch {
      return;
    }
    const loaded: Pending[] = [];
    for (const n of names) {
      const file = path.join(this.queueDir, n);
      if (this.pending.some((p) => p.file === file)) continue;
      let raw: string;
      try {
        raw = fs.readFileSync(file, 'utf-8');
      } catch {
        continue; // taken meanwhile
      }
      const item = parseQueued(raw);
      if (!item) {
        this.log(`${file}: not a queued message; left alone`);
        continue;
      }
      // T-88: a paste an earlier daemon made: its mark is looked for from where it was typed.
      if (item.pasted && item.messageId && !this.pastedAt.has(item.messageId))
        this.pastedAt.set(item.messageId, item.pasted);
      const p = { file, item };
      loaded.push(p);
      this.add(p);
    }
    // T-226: a paste an earlier daemon typed whose mark was not seen yet: looked for again (confirm),
    // never typed again while its turn goes on; its first message (the mark's) first, as it was typed.
    // Only what was read just now: this daemon's own tries carry the guard too (attempt).
    // One that will not be looked for (held, failed) loses its guard: it is a waiting message again.
    for (const p of loaded) {
      const a = p.item.awaiting;
      if (!a || this.awaitingOf(p.item)) continue;
      if (p.item.held || p.item.failed) {
        this.markAwaiting([p.item]);
        continue;
      }
      const items = loaded
        .filter((x) => x.item.to === p.item.to && x.item.awaiting?.id === a.id && !x.item.held && !x.item.failed)
        .map((x) => x.item)
        .sort((x, y) => Number(y.messageId === a.id) - Number(x.messageId === a.id));
      for (const i of items) this.typingItems.add(i);
      this.awaiting.set(p.item.to, [...(this.awaiting.get(p.item.to) ?? []), { id: a.id, items, since: a.since }]);
      this.log(`"${p.item.to}": ⟨m:${a.id}⟩ typed before this start, not seen yet; looked for, not typed again`);
    }
  }

  private schedule(ms: number): void {
    if (this.disposed || this.timer || (!this.pending.length && !this.pickerOpen.size)) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.tick();
    }, ms);
  }

  /** Every 2 s while anything waits: each target's first message, when its session is ready. */
  async tick(): Promise<void> {
    if (this.ticking || this.disposed) return;
    this.ticking = true;
    try {
      // A broken registry is not "every project is gone": no drop, no inbox move until it reads again.
      const problem = this.opts.engine.registryProblem?.() ?? null;
      if (problem !== this.registryHeld) {
        this.registryHeld = problem;
        if (problem) this.log(`messages wait: the project registry is unreadable (${problem})`);
      }
      if (problem) return;
      // T-81: the picker our command opened is closed once its session no longer waits on its terminal.
      // T-141: what waited behind it goes now, not after the held pause (retryMs).
      for (const to of [...this.pickerOpen])
        if (!(await (this.opts.engine.held?.(to) ?? Promise.resolve(false)).catch(() => false))) {
          this.pickerOpen.delete(to);
          // Only the held pause: the one after another miss (a box not empty, say) stays.
          if (this.heldNow.has(to)) this.retryAt.delete(to);
        }
      const names = this.opts.engine.names();
      for (const to of [...new Set(this.pending.map((p) => p.item.to))]) {
        const mine = () => this.pending.filter((p) => p.item.to === to);
        // MSG-HOLD2 + liveness: a message held for editing keeps the boss's later words behind it
        // (their order), while agents' messages and engine notices go past it.
        const beforeHold = () => {
          const line = mine();
          const held = line.findIndex((p) => p.item.held);
          return held < 0 ? line : line.filter((p, i) => i < held || (!p.item.held && !fromOwner(p.item)));
        };
        if (!names.includes(to)) {
          for (const p of mine()) this.drop(p, 'the project is gone');
          continue;
        }
        // S-05: a renewal under way or a session gone makes its compaction nudge stale: dropped.
        const s0 = this.opts.engine.sessionOf(to);
        if (this.opts.engine.renewing(to) || s0 === null || s0 === 'terminal')
          for (const p of mine())
            if (p.item.kind === 'nudge') {
              this.guard({ trigger: 'tick', to, messageId: p.item.messageId, allowed: false, reason: 'stale_nudge' });
              this.drop(p, 'a stale compaction nudge');
            }
        if (!mine().length) continue;
        // D5 (6.3): an agent of a provider this build lacks: its files wait as they are.
        if (this.opts.engine.refuses?.(to, mine()[0].item)?.code === 'unknown_provider') continue;
        const s = this.opts.engine.sessionOf(to);
        if (s === null || s === 'terminal') {
          const reason = s === 'terminal' ? 'terminal' : 'off';
          // T-226: its unconfirmed pastes went with it: nothing to look for in the next session. Not at
          // the first look: a session file caught half written reads as no session, and Claude holds them.
          const gone = this.awaiting.get(to) ?? [];
          for (const w of gone) w.goneAt ??= this.now();
          if (gone.some((w) => this.now() - w.goneAt! < this.t.quietMs)) continue;
          for (const w of gone) {
            for (const i of w.items) this.typingItems.delete(i);
            this.markAwaiting(w.items);
          }
          this.awaiting.delete(to);
          // An inbox delivery's files stay where they are, for the next start, unless its mark is in the
          // transcript it was typed into (the last look, as other messages get; before done(), which
          // forgets the paste offset): then they go where a delivered inbox's go.
          for (const p of beforeHold())
            if (p.item.inbox) {
              const typed = guarded(p.item) && this.readBefore(p.item);
              this.done(p);
              if (typed) this.delivered(p.item);
            } else if (this.readBefore(p.item)) {
              this.done(p);
              this.record(p.item, 'pane', 'already_typed', true);
            }
            else if (fyi(p.item)) continue; // K1: waits in the queue for a later paste, never lost
            else if (this.toInbox(p.item, reason, true)) this.done(p);
          continue;
        }
        for (const p of beforeHold())
          if (p.item.ifIdle && !this.isTyping(p) && this.now() - p.item.created >= this.t.ifIdleMs)
            if (this.toInbox(p.item, 'input_busy', true)) this.done(p);
        // MSG-RECALL: a paste still waiting for its mark: nothing but a 지금 보내기 goes in until it is settled.
        const open = [...(this.awaiting.get(to) ?? [])].filter((w) => !this.confirm(to, s, w));
        for (const w of open) {
          if (w.cut === 'pressed' && this.now() - w.pressedAt! >= this.t.pressAgainMs) delete w.cut;
          if (w.cut === 'asked' && s.status === 'busy' && !this.opts.engine.renewing(to)) await this.pressNow(to, w);
        }
        if (open.length && s.status !== 'busy') continue;
        // TYPIST-STALE: the box that held them back went in (a new prompt in the transcript): look
        // again as soon as the session is ready, not after the pause (11-04: 대기 중 past the answer).
        const boxed = this.boxPrompt.get(to);
        if (boxed !== undefined && this.inputWait.has(to) && s.transcript && (lastPrompt(tail(s.transcript))?.key ?? '') !== boxed) {
          this.boxPrompt.delete(to);
          this.retryAt.delete(to);
        }
        // K1: FYIs never start a paste; they ride in the next one an agent or the engine makes.
        const line = beforeHold().filter(
          (p) =>
            !fyi(p.item) && !p.item.failed && !this.isTyping(p) && (!open.length || (!!p.item.now && !p.item.raw)),
        );
        const first = this.next(to, s, line);
        if (!first) continue;
        // K1: an action-needed notice at the head waits out its window, so its burst is one turn.
        if (first === line[0] && first.item.notice === 'action' && this.now() - first.item.created < this.t.noticeBatchMs)
          continue;
        // TOKEN-GUARD: what the transcript already shows was typed (an unsure submit, a restart
        // between typing and removing the file) leaves the queue without a second paste.
        const guard = !!s.transcript && guarded(first.item);
        let tailText: string | undefined;
        const typedBefore = (p: Pending): boolean => {
          const seen = guard && !!p.item.messageId && this.seen(s.transcript!, p.item.messageId, () => (tailText ??= tail(s.transcript!)));
          if (seen === null) return true; // not looked through yet: not in this tick's paste
          if (!seen) return false;
          this.guard({ trigger: 'tick', to, messageId: p.item.messageId, allowed: false, reason: 'already_typed' });
          this.done(p);
          if (p.item.inbox) this.delivered(p.item);
          else this.record(p.item, 'pane', 'already_typed', true);
          return true;
        };
        if (typedBefore(first)) continue;
        // TG-04: on the idle path, plain agent/engine messages waiting next to each other: one paste.
        // T-306: a retry goes again exactly as it was tried (joins): the box may hold that paste.
        const batch = [first];
        if (first === line[0] && mergeable(first.item)) {
          let bytes = Buffer.byteLength(messageOf(first.item));
          for (const p of line.slice(1)) {
            bytes += Buffer.byteLength(messageOf(p.item)) + 2;
            if (!mergeable(p.item) || !joins(first.item, p.item) || bytes > TEXT_MAX) break;
            batch.push(p);
          }
          // K1: the waiting FYIs go along (after the turn's own first message).
          for (const p of beforeHold().filter((x) => fyi(x.item) && mergeable(x.item))) {
            if (!joins(first.item, p.item) || typedBefore(p)) continue;
            bytes += Buffer.byteLength(messageOf(p.item)) + 2;
            if (bytes > TEXT_MAX) break;
            batch.push(p);
          }
        }
        // T-226: the boss's words due: his other waiting direct ones go along, in the order written, in
        // one paste (a paste into a working session is confirmed only once Claude takes it, and nothing
        // else goes in meanwhile: one after another would come minutes apart). Never past a command;
        // never his room posts or `--if-idle` ones (they wait for idle). Idle too: what waited goes as one.
        if (this.ownerDue(first.item)) {
          let bytes = Buffer.byteLength(messageOf(first.item));
          for (const p of line.slice(line.indexOf(first) + 1)) {
            if (!ownerDirect(p.item)) continue;
            if (p.item.raw || !joins(first.item, p.item)) break;
            if (typedBefore(p)) continue;
            bytes += Buffer.byteLength(messageOf(p.item)) + 2;
            if (bytes > TEXT_MAX) break;
            batch.push(p);
          }
        }
        // ROOM-MODES: the room's 공지 ride with the owner's words too (carriesNotices). T-231: not under
        // words the Lead is asked to pass on as they are, which it would relay too.
        if (carriesNotices(first.item) && !batch.some((p) => p.item.run || (p.item.inbox && p.item.text.includes(RUN_MARK))))
          batch.push(
            ...this.riders(
              to,
              Buffer.byteLength(pasteOf(batch.map((p) => p.item))),
              (p) => !joins(first.item, p.item) || typedBefore(p),
            ),
          );
        const r = await this.attempt(s, batch.map((p) => p.item));
        if (r === 'lost' || r === 'unsubmitted') this.lost(to, batch, r === 'unsubmitted');
        if (r === 'unconfirmed') this.await(to, batch.map((p) => p.item));
        if (r !== 'typed' && r !== 'pickerOpen') continue;
        // T-141: a command typed from the queue (its Lead was busy when sent) that opened a picker:
        // the contact shows held until it closes, as when it went in at once (send).
        if (r === 'pickerOpen') this.pickerOpen.add(to);
        for (const p of batch) {
          this.done(p);
          if (p.item.inbox) this.delivered(p.item);
          else this.record(p.item, 'pane', undefined, true);
        }
      }
    } finally {
      this.ticking = false;
      this.schedule(this.t.tickMs);
    }
  }

  /** MSG-HOLD2: the last look before typing, at the files themselves: a message whose queue file
   *  is gone or says `held` is not typed, nor one no longer in the queue as this try took it (T-226:
   *  cancelled, edited, held, 지금 보내기 pressed, re-addressed while the try waited): the next look
   *  types what is there then. Called in the same synchronous step that
   *  marks the messages as being typed, so a hold either lands before it (and wins) or finds them
   *  being typed (and is refused): never both. `queued`: the try's messages that had a queue file (a
   *  send typed at once has none and cannot be held). */
  private heldOnDisk(queued: QueuedSend[]): boolean {
    for (const item of queued) {
      const p = this.pending.find((x) => x.item === item);
      if (!p) return true;
      let onDisk: QueuedSend | null = null;
      try {
        onDisk = parseQueued(fs.readFileSync(p.file, 'utf-8'));
      } catch {
        /* gone */
      }
      // An edit saved meanwhile (a hold and its save both landed in the wait): the words in hand are
      // stale, so not these; the next tick types the file's.
      if (!onDisk || onDisk.held || onDisk.text !== item.text) {
        if (onDisk) p.item = onDisk;
        return true;
      }
    }
    return false;
  }

  /**
   * MSG-RECALL: another prompt went in instead of this paste (its mark is not in the transcript),
   * or (TYPIST-STALE, `unsubmitted`) the paste stayed in the input box, Enter retries and all.
   * Told to the owner (event send_lost) and tried once more after the pause (the box check first,
   * and the transcript's marks keep a paste that did arrive from going in twice); lost again, the
   * boss's words wait as failed for 다시 보내기, and others keep their slower retries.
   */
  private lost(to: string, batch: Pending[], unsubmitted = false): void {
    const id = batch[0]?.item.messageId;
    const again = !!id && !this.lostOnce.has(id);
    const why = unsubmitted ? 'left unsubmitted in the input box' : 'lost to another prompt';
    this.log(`"${to}": message ${id ?? '?'} ${why}; ${again ? 'trying once more' : 'not again by itself'}`);
    this.opts.events.append('send_lost', 'engine', {
      to,
      ...(id && { messageId: id }),
      again,
      ...(unsubmitted && { unsubmitted: true }),
    });
    if (again) {
      this.lostOnce.add(id);
      return;
    }
    if (id) this.lostOnce.delete(id);
    for (const p of batch) {
      if (!fromApp(p.item) || roomNotice(p.item)) continue; // a 공지 rides again with the next paste
      const item: QueuedSend = { ...p.item, failed: true };
      try {
        writeAtomic(p.file, JSON.stringify(item));
        p.item = item;
      } catch (err) {
        this.log(`queue ${to}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  /** MSG-RECALL: a paste confirmed later by its mark (an `unconfirmed` delivery). */
  private await(to: string, items: QueuedSend[]): void {
    const id = items[0]?.messageId;
    if (!id) return;
    for (const i of items) this.typingItems.add(i);
    this.awaiting.set(to, [
      ...(this.awaiting.get(to) ?? []),
      { id, items, since: this.now(), ...(items[0].now && { cut: 'pressed' as const, pressedAt: this.now() }) },
    ]);
    this.markAwaiting(items, { id, since: this.now() }); // a send typed at once is in the queue only now
  }

  /** T-226: 지금 보내기 on words the session's queue holds: chat:sendNow alone (Claude Code 2.1.334 sends
   *  its whole queue now), no paste; the mark confirms them as before. Not pressed (the box taken, a
   *  picker, the turn just over): asked again at the next look. Pressed, they are `now` ones; the keys
   *  alone do not say the program took the chord, so the press counts for pressAgainMs. */
  private async pressNow(to: string, w: Awaiting): Promise<void> {
    const r = await (this.opts.engine.deliver?.(to, '', { now: true }) ?? Promise.resolve('failed' as const)).catch(
      () => 'failed' as const,
    );
    if (r !== 'unconfirmed') return;
    w.cut = 'pressed';
    w.pressedAt = this.now();
    for (const i of w.items) {
      if (!fromApp(i) || roomNotice(i)) continue;
      i.now = true;
      const p = this.pending.find((x) => x.item === i);
      try {
        if (p) writeAtomic(p.file, JSON.stringify(i));
      } catch (err) {
        this.log(`queue ${to}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  /** T-226: `awaiting` into (or out of) the items and their queue files, so a daemon started before
   *  the mark is seen looks for it instead of typing the paste again (loadQueue). The items change in
   *  place: Awaiting.items and the pending list keep pointing at them. Out: by id too, as a hold or an
   *  edit may have replaced the pending entry's object meanwhile (heldOnDisk). */
  private markAwaiting(items: QueuedSend[], a?: { id: string; since: number }): void {
    for (const i of items) {
      if (a) i.awaiting = a;
      else delete i.awaiting;
      const p = this.pending.find(
        (x) => x.item === i || (!a && !!i.messageId && x.item.messageId === i.messageId && x.item.to === i.to),
      );
      if (!p) continue;
      if (!a) delete p.item.awaiting;
      try {
        const onDisk = parseQueued(fs.readFileSync(p.file, 'utf-8'));
        if (!onDisk || (a && onDisk.text !== i.text)) continue;
        const { awaiting: _a, ...rest } = onDisk;
        writeAtomic(p.file, JSON.stringify(a ? { ...rest, awaiting: a } : rest));
      } catch (err) {
        // Gone meanwhile (heldOnDisk says so next), or not writable: only the restart guard is lost.
        this.log(`queue ${i.to}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  /**
   * MSG-RECALL: the unconfirmed paste of `to`: its mark in the transcript delivers it; the turn over
   * for quietMs with no mark (Claude writes a queued prompt as it takes it, so not at the very
   * instant the turn ends) loses it; else it waits. True once settled either way.
   */
  private confirm(to: string, s: { status?: string; transcript?: string }, w: Awaiting): boolean {
    delete w.goneAt;
    const text = s.transcript ? tail(s.transcript) : '';
    // In the paste's order (its riding FYIs last): lost() names and counts it by its first message.
    const batch = w.items.flatMap((i) => this.pending.filter((p) => p.item === i));
    const settled = () => {
      const left = this.awaiting.get(to)?.filter((x) => x !== w) ?? [];
      if (left.length) this.awaiting.set(to, left);
      else this.awaiting.delete(to);
      for (const i of w.items) this.typingItems.delete(i);
    };
    if (!batch.length) {
      settled(); // its messages left meanwhile (cancelled, moved to the inbox with the session gone)
      return true;
    }
    // Its mark, or (no status, or no transcript: nothing to read it from) awaitMaxMs gone by: the paste
    // and its Enter went in, so it is delivered, never typed again. A turn that goes on is no such case:
    // Claude Code holds the paste until it takes its queue, however long that takes (T-226).
    if (s.status && s.transcript) delete w.silentAt;
    else w.silentAt ??= this.now();
    const capped = w.silentAt !== undefined && this.now() - w.silentAt >= this.t.awaitMaxMs;
    if (capped) this.log(`"${to}": ⟨m:${w.id}⟩ not seen in ${this.t.awaitMaxMs / 60_000} min; taken as delivered`);
    const seen = s.transcript ? this.seen(s.transcript, w.id, () => text) : false;
    if (seen === null && !capped) return false; // not looked through yet: no verdict this tick
    if (capped || seen) {
      settled();
      for (const p of batch) {
        this.done(p);
        if (p.item.inbox) this.delivered(p.item);
        else this.record(p.item, 'pane', undefined, true);
      }
      return true;
    }
    // Busy is no end: a text block at the transcript's end may have a long tool call streaming behind
    // it, and a turn a meta prompt began has no prompt of a person: Claude Code holds the paste until
    // it takes its queue.
    if (!turnEnded(s.status) && (s.status === 'busy' || !(text && turnOver(text, this.now(), this.t.quietMs)))) {
      delete w.overAt;
      return false;
    }
    w.overAt ??= this.now();
    if (this.now() - w.overAt < this.t.quietMs) return false;
    settled();
    this.markAwaiting(w.items);
    this.log(`"${to}": no prompt with ⟨m:${w.id}⟩ by the turn's end`);
    this.settle(to, 'lost');
    this.lost(to, batch);
    return true;
  }

  /** TOKEN-GUARD: `id`'s mark in `file`: always in the tail (never a worse look than the tail
   *  alone), and in everything since its paste (typedSince, each look going on from the last).
   *  A session that moved to another transcript meanwhile (/clear, the session id catching up):
   *  that one is read from its start, as an offset into another file means nothing there (the ids
   *  are random, so a whole file is no wrong match; the look stays bounded).
   *  null: not seen yet, and not everything since the paste looked through (a long gap: the next
   *  tick goes on), so nothing may be judged from it yet. No paste offset at all (a queue file
   *  from before T-88): the tail only. After a restart the offset comes from QueuedSend.pasted. */
  private seen(file: string, id: string, tailText: () => string): boolean | null {
    if (alreadyTyped(tailText(), id)) return true;
    let from = this.pastedAt.get(id);
    if (from && from.file !== file) {
      // Read there before the session moved on: the last look at the old file, to its end.
      const old = typedSince(from.file, from.at, id);
      if (old.typed) return true;
      if (!old.done) {
        this.pastedAt.set(id, { file: from.file, at: old.next });
        return null;
      }
      this.pastedAt.set(id, (from = { file, at: 0 }));
    }
    if (!from) return false;
    const r = typedSince(file, from.at, id);
    this.pastedAt.set(id, { file, at: r.next });
    return r.typed || (r.done ? false : null);
  }

  /** T-226: its mark is in the transcript it was typed into (to its end): read before that session went. */
  private readBefore(item: QueuedSend): boolean {
    const at = item.messageId ? this.pastedAt.get(item.messageId) : undefined;
    if (!at) return false;
    let r = typedSince(at.file, at.at, item.messageId!);
    while (!r.typed && !r.done) r = typedSince(at.file, r.next, item.messageId!);
    return r.typed;
  }

  private done(p: Pending): void {
    if (p.item.messageId) this.pastedAt.delete(p.item.messageId);
    this.pending = this.pending.filter((x) => x !== p);
    this.holdOver(p.item.to);
    try {
      fs.rmSync(p.file, { force: true });
    } catch {
      /* already gone */
    }
  }

  /** T-290 (review F1): a hold ends with the last message it kept waiting (cancelled, moved to the inbox). No
   *  look comes to end it then, and the next hold on that agent would start already reported and already old. */
  private holdOver(to: string): void {
    if (!this.heldNow.has(to) || this.pending.some((p) => p.item.to === to && !fyi(p.item))) return;
    this.heldNow.delete(to);
    this.heldAlerted.delete(to);
  }

  private drop(p: Pending, why: string): void {
    this.log(`message for "${p.item.to}" dropped: ${why}`);
    this.done(p);
  }

  /** Into inbox/<to>/ with its header; false when the file could not be written. */
  private toInbox(item: QueuedSend, reason: string, queued = false): string | null {
    // Never header-less in the inbox: a stale command must not run at the next start.
    const name = stampName(this.now(), '.md');
    const file = path.join(this.inboxDir, item.to, name);
    try {
      writeAtomic(file, messageOf({ ...item, raw: undefined }));
      // The `.md` remains the inbox's real payload. Its sidecar gives the
      // office a stable id and text to edit without changing delivery format.
      if (fromApp(item)) writeAtomic(`${file}.meta.json`, JSON.stringify({ ...item, pasted: undefined, awaiting: undefined }));
    } catch (err) {
      this.log(`inbox ${item.to}: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
    this.record(item, 'inbox', reason, queued);
    return fromApp(item) ? `inbox:${name}` : name;
  }

  /** The inbox files a start-hook delivery typed in: to delivered/. */
  private delivered(item: QueuedSend): void {
    const dir = path.join(this.inboxDir, item.to);
    const files = item.inbox ?? [];
    for (const f of files) {
      // Gone meanwhile (its agent removed with the purge): the folder is not made again.
      if (!fs.existsSync(path.join(dir, f))) continue;
      try {
        fs.mkdirSync(path.join(dir, 'delivered'), { recursive: true, mode: 0o700 });
        fs.renameSync(path.join(dir, f), path.join(dir, 'delivered', f));
        // The sidecar only identifies an editable boss inbox message while it
        // waits. Keep it with the delivered record rather than re-listing it.
        const meta = `${f}.meta.json`;
        try {
          fs.renameSync(path.join(dir, meta), path.join(dir, 'delivered', meta));
        } catch {
          /* Ordinary inbox files have no messenger metadata. */
        }
      } catch {
        /* gone meanwhile */
      }
    }
    this.opts.events.append('inbox_deliver', 'engine', {
      to: item.to,
      file: files.length ? path.join(dir, 'delivered', files[0]) : null,
      count: files.length,
    });
  }

  private record(
    item: QueuedSend,
    delivered: 'pane' | 'queued' | 'inbox',
    reason?: string,
    queued = false,
  ): void {
    this.opts.events.append('send', item.source, {
      ...(item.from && { from: item.from }),
      to: item.to,
      delivered,
      ...(reason && { reason }),
      bytes: Buffer.byteLength(messageOf(item)),
      preview: preview(item.text),
      ...(queued && { queued: true }),
    });
    this.opts.onDelivery?.(item, delivered, reason);
  }

  private log(line: string): void {
    (this.opts.log ?? ((l: string) => console.log(`[agty engine] ${l}`)))(line);
  }
}

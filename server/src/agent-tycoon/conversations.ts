/**
 * The office messenger's server side (T-0043): one TranscriptTail per lead,
 * at most MAX_TAILS per daemon (leads with an open conversation first, and every open one
 * even when they are more), and the conversations each client has open, at most
 * MAX_OPEN_PER_CLIENT. A lead past
 * the tails is listed from a look at its transcript's end, again when it changes (T-186).
 *
 * poll() runs only while someone watches (the office's wake/sleep): each tail
 * stats its file and reads what was appended. A changed tail goes to the
 * clients that have its conversation open (the new items only), and the
 * contact list (last message, latest reply ids) is republished.
 */
import * as fs from 'fs';

import { plainText } from '../../../core/src/agent-tycoon/plainText.js';
import { cutAsked, stripQuestionTags, whatItAsks } from '../../../core/src/agent-tycoon/questionTag.js';
import { koText, refused } from '../../../core/src/agent-tycoon/serverText.js';
import { MESSENGER_OPEN_MAX } from '../../../core/src/constants.js';
import type {
  ChatItem,
  ChatLibraryFile,
  ChatQueued,
  MessengerContact,
} from '../../../core/src/messages.js';
import type { TurnLedger } from './engine/turnLedger.js';
import { sendOutbox } from './files/outbox.js';
import type { WsSend } from './hooks.js';
import { replyPreview } from './push.js';
import { chatFiles, chatHistory, chatSearch, type HistoryCursor } from './transcriptHistory.js';
import {
  CHAT_TAIL_BYTES,
  type LineOptions,
  QUESTION_TOOL,
  type RoomRef,
  type RoomReply,
  RoomTurnFilter,
  TranscriptTail,
} from './transcriptView.js';

export const MAX_OPEN_PER_CLIENT = MESSENGER_OPEN_MAX;
export const MAX_TAILS = 12;
const PREVIEW_MAX = 80;
/** T-242: a question's words in the notice window (about four lines of its bubble). */
export const QUESTION_WORDS_MAX = 240;
const REPLIES_MAX = 50;
/** T-185: the boss's message times a contact carries (the 타임라인's 사장님 row). */
const OWNER_AT_MAX = 50;
/** Claude Code's own user line when a turn is interrupted (Esc): not a message the boss wrote. */
const INTERRUPTED = /^\[Request interrupted by user/;
/** Room replies waiting for the office (a tail loading a big history can read many). */
const ROOM_REPLIES_MAX = 5_000;

/** A lead as the messenger needs it. */
export interface Lead {
  agentId: number;
  key: string;
  name: string;
  /** D3: a Worker's project (the messenger lists it under that project); absent for a Lead. */
  project?: string;
  transcript: string | null;
  /** Its project folder: where the files it sends are kept (T-0105); absent = they are not shown. */
  dir?: string;
  canSend: boolean;
  /** The boss's messages still waiting for it (engine projects). */
  queued?: ChatQueued[];
  /** Its session waits on its terminal; messages are held (messenger.held). */
  held?: boolean;
  /** T-141: the picker held on is one a command of ours opened (messenger.pickerUp). */
  picker?: boolean;
  /** PERM-PROMPT: a permission dialog holds its session: the card. */
  permission?: MessengerContact['permission'];
  /** T-229: its recorded session's transcript is not on disk (MessengerContact.historyGone). */
  historyGone?: boolean;
  /** T-242: it waits on the owner's answer: a turn that ended asking, or the question tool open. */
  question?: 'text' | 'tool';
}

const VIDEO_LINE = /^\[첨부\] [^\n]+ \(video\/[^(),]+, \d+ KB\)$/gm;

/** A message's text for a list or a notice: each video's `[첨부]` line reads "[동영상]", not its path. */
export function listedText(text: string): string {
  return stripQuestionTags(text).replace(VIDEO_LINE, koText('attachment_video_label'));
}

/** T-242: what a text that ends asking asks (core whatItAsks, the card's answer too), one plain line per
 *  line (question tags stripped), about QUESTION_WORDS_MAX characters: the asking line kept (its front
 *  cut when it alone is longer), the lines after it cut at the tail. */
export function questionWords(text: string): string {
  const asked = whatItAsks(text).split('\n').map(plainText).filter(Boolean).join('\n');
  const chars = (s: string) => Array.from(s).length;
  return cutAsked(asked, QUESTION_WORDS_MAX, chars, (line, max) => `…${Array.from(line).slice(1 - max).join('').trimStart()}`);
}

/** T-242: the question lead `kind` waits on, from its newest items: the asking text (or the question
 *  tool's call) and that record's time. */
function questionOf(items: ChatItem[], kind: 'text' | 'tool'): MessengerContact['question'] {
  const asked = [...items]
    .reverse()
    .find((i) => (kind === 'tool' ? i.kind === 'tool' && i.toolName === QUESTION_TOOL : i.kind === 'assistant'));
  if (!asked) return undefined;
  const text = kind === 'tool' ? plainText(asked.desc ?? '') : questionWords(asked.text);
  return { text, at: asked.at, ...(kind === 'tool' && { tool: true }) };
}

/** A contact's summary of its conversation so far. */
export function contactOf(
  lead: Lead,
  items: ChatItem[] | null,
  /** C3: the room whose turn the lead is in (its newest user turn is a room post), if any. */
  room?: RoomRef | null,
  /** ROOM-NOTICE: the lead's newest text reply in that room turn (a masked preview). */
  roomReply?: MessengerContact['roomReply'],
): MessengerContact {
  const c: MessengerContact = {
    agentId: lead.agentId,
    name: lead.name,
    ...(lead.project && { project: lead.project }),
    canSend: lead.canSend,
    ...(lead.held && { held: true }),
    ...(lead.picker && { picker: true }),
    ...(lead.permission && { permission: lead.permission }),
    ...(lead.historyGone && { historyGone: true }),
    ...(room && {
      room: room.name,
      ...(room.id && { roomId: room.id }),
      ...(room.post && { roomPost: room.post }),
      ...(roomReply && { roomReply }),
    }),
    replies: [],
  };
  const found = items ? [...items].reverse().find((i) => i.kind !== 'tool') : undefined;
  // T-227: the boss's newest message still waiting for the agent (a busy one) is the conversation's last.
  const waiting = (lead.queued ?? [])
    .filter((q) => !q.cancelled && q.at > (found?.at ?? 0))
    .reduce<ChatQueued | undefined>((a, q) => (a && a.at >= q.at ? a : q), undefined);
  const last: ChatItem | undefined = waiting ? { kind: 'user', text: waiting.text, at: waiting.at, id: waiting.id } : found;
  if (last) {
    // Markdown marks are not words: the list shows plain text (its first line, or all of it when that line is only marks).
    const text =
      listedText(last.text) ||
      koText(
        last.attachments?.length && last.attachments.every((file) => file.type?.startsWith('video/'))
          ? 'attachment_video_label'
          : 'attachment_label',
      );
    c.preview = (plainText(text.split('\n', 1)[0]) || plainText(text)).slice(0, PREVIEW_MAX);
    c.lastAt = last.at;
    c.lastKind = last.kind;
    if (last.from) c.lastFrom = last.from;
    if (last.fromName) c.lastFromName = last.fromName;
  }
  if (!items) return c;
  const question = lead.question && questionOf(items, lead.question);
  if (question) c.question = question;
  c.replies = items
    .filter((i) => i.kind === 'assistant')
    .slice(-REPLIES_MAX)
    .map((i) => i.id);
  // T-185: when the boss wrote (a user line with no other sender), times only; T-261: and which item each
  // is, so a jump lands on it (two parts of one joined turn share a minute, its notice an earlier one).
  const owner = items.filter((i) => i.kind === 'user' && !i.from && !INTERRUPTED.test(i.text)).slice(-OWNER_AT_MAX);
  if (owner.length) {
    c.ownerAt = owner.map((i) => i.at);
    c.ownerIds = owner.map((i) => i.id);
  }
  return c;
}

/** T-227: a tail's items for its contact: its last message first when tool lines pushed it out of the view. */
function listed(tail: TranscriptTail): ChatItem[] {
  const { items, said } = tail;
  return said && !items.some((i) => i.kind !== 'tool') ? [said, ...items] : items;
}

/** How a lead's lines are read: its sent files are copied into its project folder. */
export function readOptions(lead: Lead, employeeOf?: LineOptions['employeeOf']): LineOptions {
  const dir = lead.dir;
  return {
    ...(dir && dir.startsWith('/') && { outbox: (source: string) => sendOutbox(dir, source, lead.transcript ?? undefined) }),
    ...(employeeOf && { employeeOf }),
  };
}

/** Marks the files of a library page that are gone from the project folder (a path elsewhere is not looked at). */
async function withMissing<T extends { files: ChatLibraryFile[] }>(page: T, dir?: string): Promise<T> {
  const root = dir?.replace(/[\\/]+$/, '');
  if (!root) return page;
  const files = await Promise.all(
    page.files.map(async (file) => {
      const inside =
        !!file.path?.startsWith(root) &&
        /^[\\/]/.test(file.path.slice(root.length)) &&
        !/(^|[\\/])\.\.([\\/]|$)/.test(file.path);
      if (!file.path || !inside) return file;
      const gone = await fs.promises.access(file.path).then(
        () => false,
        () => true,
      );
      return gone ? { ...file, missing: true } : file;
    }),
  );
  return { ...page, files };
}

/** A room reply a tail read. `replayed`: the tail started over (a new file, or a jump past one read)
 *  and read it again from the transcript's past, so it is not news: the room's summary is read
 *  again by the view's rule instead of adding it (roomUnread.ts applyRoomReplies). */
export interface RoomReplyRead {
  member: string;
  reply: RoomReply;
  replayed: boolean;
}

export class Conversations {
  private readonly tails = new Map<string, TranscriptTail>();
  /** T-186: each lead past the tails: what its transcript was (file and stat) and the items at its end. */
  private readonly glances = new Map<
    string,
    { sig: string; file: string | null; ino: number; size: number; items: ChatItem[] }
  >();
  /** Open conversations per client (agentIds). */
  private readonly open = new Map<WsSend, Set<number>>();
  /** What each client was last told canSend and queued are, per agentId. */
  private readonly told = new Map<WsSend, Map<number, string>>();
  private lastLeads = '';
  /** C3: each tail's room-turn filter, and the room it was in when the contacts were last published. */
  private readonly filters = new Map<string, RoomTurnFilter>();
  private readonly toldRoom = new Map<string, string>();
  /** C3: the text replies of room turns the tails read (the DM view hides them, so no delta shows
   *  them): the office adds them to the room list's unread (takeRoomReplies). */
  private roomReplies: RoomReplyRead[] = [];
  /** The replies the poll in progress reads: a tail that starts over replays them (`replayed`). */
  private polled: RoomReplyRead[] = [];
  /** ROOM-NOTICE: each lead's newest text reply in a room turn (preview), and one arrived since the last publish. */
  private readonly lastRoomReply = new Map<string, { room: RoomRef; id: string; text: string }>();
  private roomReplyFresh = false;
  private readonly historyBusy = new Map<WsSend, Set<number>>();
  private readonly searchToken = new Map<WsSend, number>();
  private readonly filesBusy = new Map<WsSend, Set<number>>();
  /** Where each client's last history page stopped, keyed by its oldest item. */
  private readonly cursors = new Map<WsSend, Map<number, HistoryCursor & { id: string }>>();

  constructor(
    private readonly leads: () => Lead[],
    private readonly publish: (contacts: MessengerContact[]) => void,
    private readonly log: (line: string) => void = (l) => console.log(`[agty] messenger: ${l}`),
    /** C3: what the messenger typed, which turn belongs to which room. */
    private readonly ledger?: TurnLedger,
    /** MSG-ALIGN: a run's employee, for the task notices' names. */
    private readonly employeeOf?: LineOptions['employeeOf'],
  ) {}

  /** C3: the room replies the tails read since the last call, oldest first. */
  takeRoomReplies(): RoomReplyRead[] {
    const out = this.roomReplies;
    this.roomReplies = [];
    return out;
  }

  /** C3: the room of lead `name`'s newest turn: what the messenger typed that the transcript has
   *  not shown yet, else what the transcript shows (itself classified by what the messenger typed). */
  private roomOf(lead: Lead): RoomRef | null {
    const typed = this.ledger?.unseen(lead.name);
    return typed ? typed.room : (this.filters.get(lead.key)?.turn ?? null);
  }

  /** The contacts again, now (a turn was just typed: it can end before the next poll). */
  republish(): void {
    const leads = this.leads();
    this.publish(
      leads.map((l) => {
        const room = this.roomOf(l);
        const last = this.lastRoomReply.get(l.key);
        // Only a reply of the turn the contact is in (a newer post must not show the older one's text).
        const mine = room && last && (last.room.post ?? last.room.name) === (room.post ?? room.name);
        const tail = this.tails.get(l.key);
        const items = tail ? listed(tail) : (this.glances.get(l.key)?.items ?? null);
        return contactOf(l, items, room, mine ? { id: last.id, text: last.text } : undefined);
      }),
    );
  }

  /** chatView: open (everything the tail holds now, then appends) or close. */
  view(send: WsSend, agentId: number, on: boolean): void {
    const mine = this.open.get(send) ?? new Set<number>();
    if (!on) {
      mine.delete(agentId);
      this.told.get(send)?.delete(agentId);
      if (!mine.size) this.drop(send);
      return;
    }
    if (!this.leads().some((l) => l.agentId === agentId)) return;
    if (!mine.has(agentId) && mine.size >= MAX_OPEN_PER_CLIENT) {
      this.log(`conversation ${agentId} refused: ${MAX_OPEN_PER_CLIENT} already open`);
      return;
    }
    mine.add(agentId);
    this.open.set(send, mine);
    this.told.get(send)?.delete(agentId); // a fresh full answer below
    this.poll();
  }

  /** PERM-PROMPT: some client has lead `agentId`'s conversation open. */
  viewing(agentId: number): boolean {
    return [...this.open.values()].some((ids) => ids.has(agentId));
  }

  /** A client left. */
  drop(send: WsSend): void {
    this.open.delete(send);
    this.told.delete(send);
    this.historyBusy.delete(send);
    this.searchToken.delete(send);
    this.filesBusy.delete(send);
    this.cursors.delete(send);
  }

  /** One history read per client and lead. The result is always tied to its request id. */
  history(send: WsSend, agentId: number, requestId: string, before?: string, until?: number): void {
    const lead = this.leads().find((l) => l.agentId === agentId);
    if (!lead) {
      send({
        type: 'chatHistoryResult',
        requestId,
        agentId,
        items: [],
        done: false,
        ...refused('conversation_not_found'),
      });
      return;
    }
    let busy = this.historyBusy.get(send);
    if (!busy) this.historyBusy.set(send, (busy = new Set()));
    if (busy.has(agentId)) {
      send({
        type: 'chatHistoryResult',
        requestId,
        agentId,
        items: [],
        done: false,
        ...refused('conversation_loading'),
      });
      return;
    }
    busy.add(agentId);
    let cursors = this.cursors.get(send);
    if (!cursors) this.cursors.set(send, (cursors = new Map()));
    const at = cursors.get(agentId);
    const from = before !== undefined && at?.id === before ? at : undefined;
    void chatHistory(lead.transcript, before, until, from, readOptions(lead, this.employeeOf))
      .then(
        ({ cursor, ...page }) => {
          const oldest = page.items[0]?.id ?? before;
          const kept = !!cursor && !!oldest;
          if (kept) cursors.set(agentId, { ...cursor, id: oldest });
          // T-259: an empty page with a kept cursor read on (the page asks again by itself); without one
          // the next request could not get further: CHAT_SEEK_MAX_BYTES passed without finding its place.
          const error =
            !page.items.length && !page.done && !kept ? koText('history_too_big') : undefined;
          send({ type: 'chatHistoryResult', requestId, agentId, ...page, ...(error && { error }) });
        },
        (error: unknown) =>
          send({
            type: 'chatHistoryResult',
            requestId,
            agentId,
            items: [],
            done: false,
            error: String(error),
          }),
      )
      .finally(() => busy.delete(agentId));
  }

  /** The library (ChatFiles): a page of the files exchanged in this conversation. One scan per client and conversation at a time. */
  files(send: WsSend, agentId: number, requestId: string, before?: string): void {
    const fail = (extra: { error: string } | ReturnType<typeof refused>) =>
      send({ type: 'chatFilesResult', requestId, agentId, files: [], done: false, ...extra });
    const lead = this.leads().find((l) => l.agentId === agentId);
    if (!lead) return fail(refused('conversation_not_found'));
    let busy = this.filesBusy.get(send);
    if (!busy) this.filesBusy.set(send, (busy = new Set()));
    if (busy.has(agentId)) return fail(refused('conversation_loading'));
    busy.add(agentId);
    void chatFiles(lead.transcript, before, readOptions(lead, this.employeeOf))
      .then(
        async (page) => send({ type: 'chatFilesResult', requestId, agentId, ...(await withMissing(page, lead.dir)) }),
        (error: unknown) => fail({ error: String(error) }),
      )
      .finally(() => busy.delete(agentId));
  }

  /** A newer request cancels the previous search for this client. */
  search(send: WsSend, agentId: number, requestId: string, query: string): void {
    const lead = this.leads().find((l) => l.agentId === agentId);
    if (!lead) {
      send({
        type: 'chatSearchResult',
        requestId,
        agentId,
        hits: [],
        truncated: false,
        ...refused('conversation_not_found'),
      });
      return;
    }
    const token = (this.searchToken.get(send) ?? 0) + 1;
    this.searchToken.set(send, token);
    void chatSearch(lead.transcript, query, {
      cancelled: () => this.searchToken.get(send) !== token,
    }).then(
      (page) => {
        if (this.searchToken.get(send) === token)
          send({ type: 'chatSearchResult', requestId, agentId, ...page });
      },
      (error: unknown) => {
        if (this.searchToken.get(send) === token)
          send({
            type: 'chatSearchResult',
            requestId,
            agentId,
            hits: [],
            truncated: false,
            error: String(error),
          });
      },
    );
  }

  /** Tails in use (tests, status). */
  get size(): number {
    return this.tails.size;
  }

  /** Catch every tail up; tell the open conversations and republish the contacts. */
  poll(): void {
    const leads = this.leads();
    const opened = new Set([...this.open.values()].flatMap((s) => [...s]));
    const openLeads = leads.filter((l) => opened.has(l.agentId));
    const tailed = [...openLeads, ...leads.filter((l) => !opened.has(l.agentId))].slice(
      0,
      Math.max(MAX_TAILS, openLeads.length),
    );
    const keep = new Set(tailed.map((l) => l.key));
    for (const key of this.tails.keys())
      if (!keep.has(key)) {
        this.tails.delete(key);
        this.filters.delete(key);
        this.toldRoom.delete(key);
        this.lastRoomReply.delete(key);
      }
    let changed = false;
    const past = new Set(leads.filter((l) => !keep.has(l.key)).map((l) => l.key));
    for (const key of this.glances.keys()) if (!past.has(key)) this.glances.delete(key);
    for (const lead of leads) if (past.has(lead.key) && this.glance(lead)) changed = true;
    for (const lead of tailed) {
      let tail = this.tails.get(lead.key);
      if (!tail) {
        const opts = readOptions(lead, this.employeeOf);
        const roomTurns = new RoomTurnFilter({
          classify: (id) => this.ledger?.classify(id),
          onTurn: (id) => this.ledger?.seen(lead.name, id),
          onReply: (reply) => {
            const read = { member: lead.name, reply, replayed: false };
            this.polled.push(read);
            this.roomReplies.push(read);
            // The same masked one-line preview a push carries; it reaches the contact below.
            const text = replyPreview(reply.item.text);
            if (text) {
              this.lastRoomReply.set(lead.key, { room: reply.room, id: reply.item.id, text });
              this.roomReplyFresh = true;
            }
            if (this.roomReplies.length > ROOM_REPLIES_MAX) this.roomReplies.shift();
          },
        });
        this.filters.set(lead.key, roomTurns);
        const parse = Object.assign((line: string, n: number) => roomTurns.items(line, n, opts), {
          reset: () => roomTurns.reset(),
        });
        this.tails.set(lead.key, (tail = new TranscriptTail(undefined, parse)));
      }
      this.polled = [];
      const delta = tail.poll(lead.transcript);
      if (delta?.reset) for (const read of this.polled) read.replayed = true;
      if (delta) changed = true;
      const room = this.roomOf(lead);
      const told = room ? `${room.id ?? ''}|${room.post ?? ''}|${room.name}` : '';
      if (this.toldRoom.get(lead.key) !== told) {
        this.toldRoom.set(lead.key, told);
        changed = true; // a room turn adds no item: only the contact tells which channel it is in
      }
      for (const [send, ids] of this.open) {
        if (!ids.has(lead.agentId)) continue;
        let told = this.told.get(send);
        if (!told) this.told.set(send, (told = new Map()));
        const fresh = !told.has(lead.agentId);
        const sig = JSON.stringify([lead.canSend, lead.queued]);
        if (!fresh && !delta && told.get(lead.agentId) === sig) continue;
        told.set(lead.agentId, sig);
        const full = fresh || delta?.reset;
        send({
          type: 'chatTranscript',
          agentId: lead.agentId,
          items: full ? tail.items : (delta?.added ?? []),
          canSend: lead.canSend,
          ...(!full && { append: true }),
          ...(lead.queued && { queued: lead.queued }),
        });
      }
    }
    const stale = this.contactsStale(leads);
    if (changed || stale || this.roomReplyFresh) {
      this.roomReplyFresh = false;
      this.republish();
    }
  }

  /** T-186: a lead past MAX_TAILS still lists its last message and its time (the list sorts by it):
   *  the end of its transcript, read again only when the file changed. True when it did. The same
   *  file grown with no message in that end (a long tool run) keeps the message it had. */
  // ponytail: CHAT_TAIL_BYTES per change of an untailed lead; a last message already further back
  // than that at its first look is not seen, and the room-turn filter starts mid-file.
  private glance(lead: Lead): boolean {
    let st: fs.Stats | null = null;
    try {
      st = lead.transcript ? fs.statSync(lead.transcript) : null;
    } catch {
      /* not written yet */
    }
    const sig = st ? `${lead.transcript}|${st.ino}|${st.size}|${st.mtimeMs}` : '';
    const seen = this.glances.get(lead.key);
    if (seen?.sig === sig) return false;
    let items: ChatItem[] = [];
    if (st) {
      const opts = readOptions(lead, this.employeeOf);
      const roomTurns = new RoomTurnFilter({ classify: (id) => this.ledger?.classify(id) });
      const tail = new TranscriptTail(undefined, (line, n) => roomTurns.items(line, n, opts), CHAT_TAIL_BYTES);
      try {
        tail.poll(lead.transcript);
        items = listed(tail);
      } catch {
        /* gone since the stat: none */
      }
      const grown = seen?.file === lead.transcript && seen.ino === st.ino && st.size >= seen.size;
      if (grown && !items.some((i) => i.kind !== 'tool')) items = seen.items;
    }
    this.glances.set(lead.key, { sig, file: lead.transcript, ino: st?.ino ?? -1, size: st?.size ?? 0, items });
    return true;
  }

  /** The lead list itself changed (names, ids, canSend), or the boss's waiting messages (T-227: the last one lists). */
  private contactsStale(leads: Lead[]): boolean {
    const sig = JSON.stringify(
      leads.map((l) => [
        l.agentId,
        l.name,
        l.canSend,
        !!l.held,
        !!l.picker,
        l.project ?? null,
        l.permission ?? null,
        !!l.historyGone,
        (l.queued ?? []).filter((q) => !q.cancelled).map((q) => [q.id, q.text]),
      ]),
    );
    if (sig === this.lastLeads) return false;
    this.lastLeads = sig;
    return true;
  }
}

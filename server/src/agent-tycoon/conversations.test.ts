import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';

import type { MessengerContact } from '../../../core/src/messages.js';
import type { Lead } from './conversations.js';
import { Conversations, listedText, MAX_OPEN_PER_CLIENT, MAX_TAILS, QUESTION_WORDS_MAX, questionWords } from './conversations.js';
import { TurnLedger } from './engine/turnLedger.js';
import { RosterStore } from './roster.js';
import { chatItems } from './transcriptView.js';

const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'agty-conv-'));
const line = (type: 'user' | 'assistant', text: string, n: number) =>
  `${JSON.stringify({
    type,
    uuid: `${type[0]}${String(n).padStart(7, '0')}`,
    timestamp: new Date(Date.UTC(2026, 9, 22, 1, 0, n)).toISOString(),
    message: { content: type === 'user' ? text : [{ type: 'text', text }] },
  })}\n`;

function setup(count: number, ledger?: TurnLedger, employeeOf?: ConstructorParameters<typeof Conversations>[4]) {
  const d = dir();
  const leads: Lead[] = Array.from({ length: count }, (_, i) => {
    const transcript = path.join(d, `lead${i}.jsonl`);
    fs.writeFileSync(transcript, line('user', `hello ${i}`, 1) + line('assistant', `hi ${i}`, 2));
    return {
      agentId: 100 + i,
      key: `engine:lead${i}`,
      name: `lead${i}`,
      transcript,
      canSend: true,
    };
  });
  let contacts: MessengerContact[] = [];
  const logs: string[] = [];
  const conv = new Conversations(
    () => leads,
    (c) => (contacts = c),
    (l) => logs.push(l),
    ledger,
    employeeOf,
  );
  const got: Array<Record<string, unknown>> = [];
  const client = (m: Record<string, unknown>) => got.push(m);
  return { leads, conv, got, client, logs, contacts: () => contacts };
}

describe('messenger conversations', () => {
  it('an open conversation gets everything once, then only appended items', () => {
    const t = setup(2);
    t.conv.view(t.client, 100, true);
    expect(t.got).toHaveLength(1);
    expect(t.got[0]).toMatchObject({ type: 'chatTranscript', agentId: 100, canSend: true });
    expect((t.got[0].items as Array<{ text: string }>).map((i) => i.text)).toEqual([
      'hello 0',
      'hi 0',
    ]);
    t.conv.poll();
    expect(t.got).toHaveLength(1); // nothing new
    fs.appendFileSync(t.leads[0].transcript!, line('assistant', 'done', 3));
    fs.appendFileSync(t.leads[1].transcript!, line('assistant', 'closed one', 3));
    t.conv.poll();
    expect(t.got).toHaveLength(2); // lead1 is not open here
    expect(t.got[1]).toMatchObject({ append: true, items: [{ text: 'done' }] });
    t.conv.view(t.client, 100, false);
    fs.appendFileSync(t.leads[0].transcript!, line('assistant', 'later', 4));
    t.conv.poll();
    expect(t.got).toHaveLength(2);
  });

  it("the boss's queued messages: in every transcript message, and alone when only they changed", () => {
    const t = setup(1);
    t.leads[0].queued = [{ id: 'q1.json', text: '끝나면 알려줘', at: 5 }];
    t.conv.view(t.client, 100, true);
    expect(t.got[0]).toMatchObject({ queued: [{ id: 'q1.json', text: '끝나면 알려줘' }] });
    t.conv.poll();
    expect(t.got).toHaveLength(1); // unchanged
    t.leads[0].queued = [];
    t.conv.poll();
    expect(t.got[1]).toEqual({
      type: 'chatTranscript',
      agentId: 100,
      items: [],
      canSend: true,
      append: true,
      queued: [],
    });
  });

  it('a held lead (its session waits on its terminal) says so in the contacts, on change', () => {
    const t = setup(1);
    t.conv.poll();
    expect(t.contacts()[0].held).toBeUndefined();
    t.leads[0].held = true;
    t.conv.poll();
    expect(t.contacts()[0].held).toBe(true);
  });

  it('T-141: a lead on a picker of ours says so in the contacts (held changes with it)', () => {
    const t = setup(1);
    t.conv.poll();
    expect(t.contacts()[0].picker).toBeUndefined();
    t.leads[0].held = true;
    t.leads[0].picker = true;
    t.conv.poll();
    expect(t.contacts()[0].picker).toBe(true);
  });

  it('contacts: a message that is only a video reads [동영상] in the list', () => {
    const t = setup(1);
    fs.appendFileSync(
      t.leads[0].transcript!,
      line('user', '[첨부] /p/.agty-inbox/clip.mp4 (video/mp4, 2048 KB)', 3),
    );
    t.conv.poll();
    expect(t.contacts()[0].preview).toBe('[동영상]');
    fs.appendFileSync(
      t.leads[0].transcript!,
      line('user', '[첨부] /p/.agty-inbox/a.png (image/png, 2 KB)', 4),
    );
    t.conv.poll();
    expect(t.contacts()[0].preview).toBe('[첨부] /p/.agty-inbox/a.png (image/png, 2 KB)');
  });

  it('contacts: a last message from a peer or the system says so (T-0087)', () => {
    const t = setup(1);
    t.conv.poll();
    expect(t.contacts()[0].lastFrom).toBeUndefined();
    fs.appendFileSync(
      t.leads[0].transcript!,
      line('user', '[agty · ops에게서 · 10-22 14:15]\n규칙 추가했다', 3),
    );
    t.conv.poll();
    expect(t.contacts()[0]).toMatchObject({
      preview: '규칙 추가했다',
      lastKind: 'user',
      lastFrom: 'peer',
      lastFromName: 'ops',
    });
    fs.appendFileSync(t.leads[0].transcript!, line('user', '[agty codex] 작업 a1 끝', 4));
    t.conv.poll();
    const c = t.contacts()[0];
    expect(c.lastFrom).toBe('system');
    expect(c.lastFromName).toBeUndefined();
  });

  it('contacts: a task completion notice is a named peer preview', () => {
    const t = setup(1);
    fs.appendFileSync(
      t.leads[0].transcript!,
      `${JSON.stringify({
        type: 'user',
        origin: { kind: 'task-notification' },
        uuid: 'task0001-0000',
        timestamp: '2026-10-22T01:00:03.000Z',
        message: {
          content: '<task-notification><summary>Finished the report.</summary><result>Saved it.</result></task-notification>',
        },
      })}\n`,
    );
    t.conv.poll();
    expect(t.contacts()[0]).toMatchObject({
      preview: 'Finished the report.',
      lastKind: 'user',
      lastFrom: 'peer',
      lastFromName: '작업 알림',
    });
  });

  it("MSG-ALIGN: a task notice keeps its run's employee after the employee is reused for a newer run", () => {
    const roster = new RosterStore(path.join(dir(), 'roster.json'));
    const first = roster.bind('alpha', 'claude:toolu_old', { provider: 'claude' })!;
    roster.release('claude:toolu_old');
    const again = roster.bind('alpha', 'claude:toolu_new', { provider: 'claude' })!;
    expect(again.id).toBe(first.id); // the same employee, now on a newer run
    const t = setup(1, undefined, (execution) => {
      const e = roster.employeeOf(execution);
      return e && { employeeId: e.id, nameId: e.nameId };
    });
    const notice = (tool: string, n: number) =>
      line(
        'user',
        `<task-notification><tool-use-id>${tool}</tool-use-id><summary>Agent finished</summary></task-notification>`,
        n,
      );
    fs.appendFileSync(t.leads[0].transcript!, notice('toolu_old', 3) + notice('toolu_new', 4) + notice('toolu_none', 5));
    t.conv.view(t.client, 100, true);
    const items = t.got[0].items as Array<{ execution?: string; employee?: unknown }>;
    const named = { employeeId: first.id, nameId: first.nameId };
    expect(items.find((i) => i.execution === 'claude:toolu_old')?.employee).toEqual(named);
    expect(items.find((i) => i.execution === 'claude:toolu_new')?.employee).toEqual(named);
    expect(items.find((i) => i.execution === 'claude:toolu_none')?.employee).toBeUndefined();
  });

  it('contacts: last message, its time and the latest reply ids, closed conversations too', () => {
    const t = setup(2);
    t.conv.poll();
    expect(t.contacts().map((c) => [c.name, c.preview, c.lastKind, c.replies.length])).toEqual([
      ['lead0', 'hi 0', 'assistant', 1],
      ['lead1', 'hi 1', 'assistant', 1],
    ]);
    fs.appendFileSync(t.leads[1].transcript!, line('assistant', 'new reply\nsecond line', 5));
    t.conv.poll();
    const c1 = t.contacts()[1];
    expect(c1.preview).toBe('new reply');
    expect(c1.lastAt).toBe(Date.UTC(2026, 9, 22, 1, 0, 5));
    expect(c1.replies).toHaveLength(2);
    expect(c1.replies[1].startsWith(`${c1.lastAt}-`)).toBe(true);
  });

  it("T-185: contacts carry when the boss wrote (times only), not a peer's or the system's lines", () => {
    const t = setup(1);
    fs.appendFileSync(t.leads[0].transcript!, line('user', '[agty · ops에게서 · 10-22 14:15]\n규칙', 3));
    fs.appendFileSync(t.leads[0].transcript!, line('user', '두 번째 부탁', 4));
    // Claude Code's own line when the boss presses Esc is not a message of his.
    fs.appendFileSync(t.leads[0].transcript!, line('user', '[Request interrupted by user for tool use]', 5));
    t.conv.poll();
    expect(t.contacts()[0].ownerAt).toEqual([Date.UTC(2026, 9, 22, 1, 0, 1), Date.UTC(2026, 9, 22, 1, 0, 4)]);
    // T-261: each time's chat item id, the one the conversation itself holds for that message.
    const own = chatItems(fs.readFileSync(t.leads[0].transcript!, 'utf8')).filter((i) => i.kind === 'user' && !i.from && !i.text.startsWith('[Request interrupted'));
    expect(own.map((i) => i.text)).toEqual(['hello 0', '두 번째 부탁']);
    expect(t.contacts()[0].ownerIds).toEqual(own.map((i) => i.id));
  });

  it('T-185 × T-186: a lead past the tails has ownerAt from its glance, kept through a long tool run', () => {
    const t = setup(MAX_TAILS + 1);
    const past = t.leads[MAX_TAILS];
    const row = () => t.contacts().find((c) => c.name === past.name);
    fs.appendFileSync(past.transcript!, line('user', 'one more', 3));
    t.conv.poll();
    const want = [Date.UTC(2026, 9, 22, 1, 0, 1), Date.UTC(2026, 9, 22, 1, 0, 3)];
    expect(row()?.ownerAt).toEqual(want);
    fs.appendFileSync(
      past.transcript!,
      `${JSON.stringify({ type: 'user', uuid: 'u-tool', timestamp: new Date(Date.UTC(2026, 9, 22, 1, 0, 4)).toISOString(), message: { content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'x'.repeat(300 * 1024) }] } })}\n`,
    );
    t.conv.poll();
    expect(row()?.ownerAt).toEqual(want);
  });

  it('T-227: a tailed lead keeps its last message and time through more tool calls than the view holds, and after a restart', () => {
    const t = setup(2);
    const file = t.leads[0].transcript!;
    t.conv.poll();
    const kept = { preview: 'hi 0', lastAt: Date.UTC(2026, 9, 22, 1, 0, 2) };
    // A working agent: 100 tool calls and no words since its last message.
    for (let n = 3; n < 103; n++)
      fs.appendFileSync(
        file,
        `${JSON.stringify({ type: 'assistant', uuid: `t${String(n).padStart(7, '0')}`, timestamp: new Date(Date.UTC(2026, 9, 22, 1, 0, n)).toISOString(), message: { content: [{ type: 'tool_use', id: `tu${n}`, name: 'Bash', input: { command: 'make' } }] } })}\n`,
      );
    t.conv.poll();
    expect(t.contacts()[0]).toMatchObject(kept);
    // The daemon starts again: the list is read back from the same transcript.
    let contacts: MessengerContact[] = [];
    new Conversations(() => t.leads, (c) => (contacts = c)).poll();
    expect(contacts[0]).toMatchObject(kept);
  });

  it("T-227: the boss's message still waiting for a busy agent is its conversation's last one", () => {
    const t = setup(2);
    t.conv.poll();
    const at = Date.UTC(2026, 9, 22, 1, 0, 9);
    t.leads[0].queued = [{ id: 'q1.json', text: '끝나면 이것도', at }];
    t.conv.poll();
    expect(t.contacts()[0]).toMatchObject({ preview: '끝나면 이것도', lastAt: at, lastKind: 'user' });
    // A cancelled one is not a message any more.
    t.leads[0].queued = [{ id: 'q1.json', text: '끝나면 이것도', at, cancelled: true }];
    t.conv.poll();
    expect(t.contacts()[0]).toMatchObject({ preview: 'hi 0', lastAt: Date.UTC(2026, 9, 22, 1, 0, 2) });
  });

  it(`at most ${MAX_OPEN_PER_CLIENT} open per client; another client has its own`, () => {
    const t = setup(MAX_OPEN_PER_CLIENT + 2);
    for (let i = 0; i <= MAX_OPEN_PER_CLIENT; i++) t.conv.view(t.client, 100 + i, true);
    expect(new Set(t.got.map((m) => m.agentId))).toEqual(
      new Set(Array.from({ length: MAX_OPEN_PER_CLIENT }, (_, i) => 100 + i)),
    );
    expect(t.logs).toEqual([
      `conversation ${100 + MAX_OPEN_PER_CLIENT} refused: ${MAX_OPEN_PER_CLIENT} already open`,
    ]);
    const other: Array<Record<string, unknown>> = [];
    t.conv.view((m) => other.push(m), 100 + MAX_OPEN_PER_CLIENT, true);
    expect(other.map((m) => m.agentId)).toEqual([100 + MAX_OPEN_PER_CLIENT]);
    // Closing one makes room.
    t.conv.view(t.client, 100, false);
    t.conv.view(t.client, 101 + MAX_OPEN_PER_CLIENT, true);
    expect(t.got.at(-1)).toMatchObject({ agentId: 101 + MAX_OPEN_PER_CLIENT });
  });

  it('tails every open conversation when two clients open more leads than MAX_TAILS', () => {
    const t = setup(MAX_OPEN_PER_CLIENT * 2);
    const other: Array<Record<string, unknown>> = [];
    for (let i = 0; i < MAX_OPEN_PER_CLIENT; i++) {
      t.conv.view(t.client, 100 + i, true);
      t.conv.view((m) => other.push(m), 100 + MAX_OPEN_PER_CLIENT + i, true);
    }
    expect(t.conv.size).toBe(MAX_OPEN_PER_CLIENT * 2);
    const last = t.leads.at(-1)!;
    fs.appendFileSync(last.transcript!, line('assistant', 'last open update', 3));
    t.conv.poll();
    expect(other.at(-1)).toMatchObject({ agentId: last.agentId, append: true, items: [{ text: 'last open update' }] });
  });

  it(`at most ${MAX_TAILS} tails per daemon, open conversations first; every contact has its last message (T-186)`, () => {
    const t = setup(MAX_TAILS + 3);
    t.conv.view(t.client, 100 + MAX_TAILS + 2, true); // the last lead, open
    expect(t.conv.size).toBe(MAX_TAILS);
    // A lead past the tails still shows its last message and its time: the list sorts by it.
    expect(t.contacts().map((c) => [c.preview, c.lastAt])).toEqual(
      t.leads.map((_, i) => [`hi ${i}`, Date.UTC(2026, 9, 22, 1, 0, 2)]),
    );
    expect(t.got).toHaveLength(1);
    const past = t.leads[MAX_TAILS + 1];
    fs.appendFileSync(past.transcript!, line('user', `later ${MAX_TAILS + 1}`, 7));
    t.conv.poll();
    expect(t.contacts().find((c) => c.name === past.name)).toMatchObject({
      preview: `later ${MAX_TAILS + 1}`,
      lastAt: Date.UTC(2026, 9, 22, 1, 0, 7),
    });
  });

  it('T-186: a lead past the tails keeps its last message through a long tool run, until its file starts over', () => {
    const t = setup(MAX_TAILS + 1);
    const past = t.leads[MAX_TAILS];
    const file = past.transcript!;
    const row = () => t.contacts().find((c) => c.name === past.name);
    t.conv.poll();
    const kept = { preview: `hi ${MAX_TAILS}`, lastAt: Date.UTC(2026, 9, 22, 1, 0, 2) };
    expect(row()).toMatchObject(kept);
    // A tool call and 300 KB of its output: no message in the end the list looks at.
    fs.appendFileSync(
      file,
      `${JSON.stringify({ type: 'assistant', uuid: 'a-tool', timestamp: new Date(Date.UTC(2026, 9, 22, 1, 0, 3)).toISOString(), message: { content: [{ type: 'tool_use', id: 'tu1', name: 'Bash', input: { command: 'make' } }] } })}\n` +
        `${JSON.stringify({ type: 'user', uuid: 'u-tool', timestamp: new Date(Date.UTC(2026, 9, 22, 1, 0, 4)).toISOString(), message: { content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'x'.repeat(300 * 1024) }] } })}\n`,
    );
    t.conv.poll();
    expect(row()).toMatchObject(kept);
    // A new file (a renew, a new session) starts fresh: none of the old one's message.
    fs.rmSync(file);
    fs.writeFileSync(file, `${JSON.stringify({ type: 'user', uuid: 'u-new', timestamp: new Date(Date.UTC(2026, 9, 22, 1, 0, 5)).toISOString(), message: { content: [{ type: 'tool_result', tool_use_id: 'tu2', content: 'y' }] } })}\n`);
    t.conv.poll();
    expect(row()?.preview).toBeUndefined();
    expect(row()?.lastAt).toBeUndefined();
  });

  it('a lead without a transcript yet: an empty conversation, then its first lines', () => {
    const t = setup(1);
    const file = t.leads[0].transcript!;
    t.leads[0].transcript = null;
    t.conv.view(t.client, 100, true);
    expect(t.got[0]).toMatchObject({ items: [] });
    t.leads[0].transcript = file;
    t.conv.poll();
    expect(t.got[1]).toMatchObject({ items: [{ text: 'hello 0' }, { text: 'hi 0' }] });
    expect(t.got[1].append).toBeUndefined();
  });
});

describe('messenger history requests', () => {
  it('answers one history request per client and lead; refuses an overlapping request', async () => {
    const t = setup(1);
    t.conv.history(t.client, 100, 'first');
    t.conv.history(t.client, 100, 'second');
    expect(t.got[0]).toMatchObject({
      type: 'chatHistoryResult',
      requestId: 'second',
      error: expect.any(String),
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(t.got.find((m) => m.requestId === 'first')).toMatchObject({
      type: 'chatHistoryResult',
      items: [{ text: 'hello 0' }, { text: 'hi 0' }],
      done: true,
    });
  });

  it('answers an unknown lead with an error, reading nothing', async () => {
    const t = setup(1);
    t.conv.history(t.client, 999, 'missing');
    t.conv.search(t.client, 999, 'missing', 'hello');
    t.conv.files(t.client, 999, 'missing');
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(t.got).toMatchObject([
      { type: 'chatHistoryResult', requestId: 'missing', error: expect.any(String) },
      { type: 'chatSearchResult', requestId: 'missing', error: expect.any(String) },
      { type: 'chatFilesResult', requestId: 'missing', files: [], error: expect.any(String) },
    ]);
  });

  it('T-259: after a reconnect deep in a long conversation, older pages go on to the start without an error', async () => {
    const t = setup(1);
    // 20 old messages, a 17 MB stretch without any, then 400 messages each with 60 kB beside it (24 MB).
    const filler = (bytes: number) => JSON.stringify({ type: 'progress', data: 'x'.repeat(bytes) }) + '\n';
    const said = (n: number) => line(n % 2 ? 'assistant' : 'user', `m${n}`, n);
    const rows = [
      ...Array.from({ length: 20 }, (_, n) => said(n)),
      ...Array.from({ length: 272 }, () => filler(64 * 1024)),
      ...Array.from({ length: 400 }, (_, n) => said(20 + n) + filler(60 * 1024)),
    ];
    fs.writeFileSync(t.leads[0].transcript!, rows.join(''));
    const ask = async (client: (m: Record<string, unknown>) => void, requestId: string, before?: string) => {
      t.conv.history(client, 100, requestId, before);
      for (let waited = 0; waited < 20_000; waited += 5) {
        const answer = t.got.find((m) => m.requestId === requestId);
        if (answer) return answer as { items: Array<{ id: string; text: string }>; done: boolean; error?: string };
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      throw new Error(`no answer to ${requestId}`);
    };
    const held: string[] = [];
    let before: string | undefined;
    let request = 0;
    // One socket for four pages: 320 messages, 19 MB from the end.
    for (; request < 4; request++) {
      const page = await ask(t.client, `r${request}`, before);
      held.unshift(...page.items.map((i) => i.text));
      before = page.items[0].id;
    }
    // Every request after it on a new socket (a reconnect each time): no cursor is ever there.
    for (let done = false; !done; request++) {
      expect(request).toBeLessThan(20);
      t.conv.drop(t.client);
      const page = await ask(t.client, `r${request}`, before);
      expect(page.error, `request ${request}`).toBeUndefined();
      expect(page.items.length || page.done, `request ${request}`).toBeTruthy();
      held.unshift(...page.items.map((i) => i.text));
      before = page.items[0]?.id ?? before;
      done = page.done;
    }
    expect(held).toEqual(Array.from({ length: 420 }, (_, n) => `m${n}`));
  });

  it('the library lists the boss\'s attachments and marks one the project folder no longer holds', async () => {
    const t = setup(1);
    const project = dir();
    t.leads[0].dir = project;
    const kept = path.join(project, 'kept.png');
    fs.writeFileSync(kept, 'x');
    const gone = path.join(project, 'gone.png');
    const outside = '/nowhere/else.png';
    fs.writeFileSync(
      t.leads[0].transcript!,
      line('user', `see\n[첨부] ${kept} (image/png, 1 KB)\n[첨부] ${gone} (image/png, 1 KB)\n[첨부] ${outside} (image/png, 1 KB)`, 1),
    );
    t.conv.files(t.client, 100, 'lib');
    await new Promise((resolve) => setTimeout(resolve, 50));
    const result = t.got[0] as { files: Array<{ name: string; missing?: boolean }>; done: boolean };
    expect(result.done).toBe(true);
    expect(result.files.map((f) => [f.name, f.missing])).toEqual([
      ['kept.png', undefined],
      ['gone.png', true],
      ['else.png', undefined], // outside the project folder: not looked at
    ]);
  });
});

describe('C3: a turn answering a room post counts for the room, never for the DM', () => {
  const ROOM = "[사장 · 단톡방 '출시팀' · 10-22 10:05] ⟨m:aaaaaaaa⟩\n@lead0 배포 상태";
  const DM = '[사장 · 메신저 · 10-22 10:09] ⟨m:bbbbbbbb⟩\n개인 질문';
  const ROOM_DELIVERY = {
    messageId: 'aaaaaaaa',
    group: { roomId: 'room0001', roomName: '출시팀', messageId: 'post0001' },
  };
  const write = (t: ReturnType<typeof setup>, ...lines: string[]) =>
    fs.appendFileSync(t.leads[0].transcript!, lines.join(''));

  it('a room-bound reply: no DM reply, the contact names the room, the room gets the reply', () => {
    const t = setup(1);
    t.conv.poll();
    expect(t.contacts()[0].room).toBeUndefined();
    const before = t.contacts()[0].replies;
    write(t, line('user', ROOM, 3), line('assistant', '준비됐어요', 4));
    t.conv.poll();
    const c = t.contacts()[0];
    expect(c.replies).toEqual(before); // not a DM reply: no DM unread
    expect(c.room).toBe('출시팀'); // the end of this turn notifies the room
    expect(c.preview).toBe('hi 0'); // the DM's last message is still the DM's
    const got = t.conv.takeRoomReplies();
    expect(got.map((r) => [r.member, r.reply.room.name, r.reply.item.text])).toEqual([
      ['lead0', '출시팀', '준비됐어요'],
    ]);
    expect(t.conv.takeRoomReplies()).toEqual([]); // taken once
  });

  it('a tail that starts over (new) replays old room replies: they are marked replayed, the live one is not', () => {
    const t = setup(1);
    write(t, line('user', ROOM, 3), line('assistant', '옛 방 답', 4));
    t.conv.poll(); // the first poll reads the file from its end back: a replay
    expect(t.conv.takeRoomReplies().map((r) => [r.reply.item.text, r.replayed])).toEqual([
      ['옛 방 답', true],
    ]);
    write(t, line('assistant', '새 방 답', 5));
    t.conv.poll();
    expect(t.conv.takeRoomReplies().map((r) => [r.reply.item.text, r.replayed])).toEqual([
      ['새 방 답', false],
    ]);
    // P3.2: a jump past one chunk is read forward: its reply is live, the old ones are not told again.
    write(t, line('assistant', 'x'.repeat(300 * 1024), 6));
    t.conv.poll();
    expect(t.conv.takeRoomReplies().map((r) => [r.reply.item.text.slice(0, 3), r.replayed])).toEqual([['xxx', false]]);
  });

  it('a DM-bound reply after it: counted for the DM only, the room mark is gone', () => {
    const t = setup(1);
    write(t, line('user', ROOM, 3), line('assistant', '방 답', 4));
    t.conv.poll();
    expect(t.contacts()[0].room).toBe('출시팀');
    t.conv.takeRoomReplies();
    write(t, line('user', DM, 5), line('assistant', '개인 답', 6));
    t.conv.poll();
    const c = t.contacts()[0];
    expect(c.room).toBeUndefined();
    expect(c.replies).toHaveLength(2); // hi 0 and 개인 답
    expect(c.preview).toBe('개인 답');
    expect(t.conv.takeRoomReplies()).toEqual([]); // a DM turn moves no room's unread
  });

  it('an unbound turn (no header of ours, an old record) is a DM turn, as before', () => {
    const t = setup(1);
    write(t, line('user', '그냥 터미널에서 침', 3), line('assistant', '네', 4));
    t.conv.poll();
    const c = t.contacts()[0];
    expect(c.room).toBeUndefined();
    expect(c.replies).toHaveLength(2);
  });

  describe('what the messenger typed is the record (TurnLedger)', () => {
    it('interleaved: the room reply lands between DM tail polls and never enters the DM', () => {
      const ledger = new TurnLedger();
      const t = setup(1, ledger);
      ledger.onChange = () => t.conv.republish();
      // A system turn (the engine's recovery notice) with its reply: a DM turn, read by the first poll.
      write(
        t,
        line('user', '[agty 자동 복구 · 10-22 09:00] 다시 띄웠다', 3),
        line('assistant', '확인', 4),
      );
      t.conv.poll();
      const dm = t.contacts()[0].replies;
      expect(dm).toHaveLength(2);
      // The messenger types a room post; its turn is not in the transcript yet.
      ledger.typed('lead0', ROOM_DELIVERY);
      expect(t.contacts()[0]).toMatchObject({
        room: '출시팀',
        roomId: 'room0001',
        roomPost: 'post0001',
      });
      // A poll between the user line and the reply, then one after it, then one after a tool line.
      write(t, line('user', ROOM, 5));
      t.conv.poll();
      expect(t.contacts()[0]).toMatchObject({ room: '출시팀', roomPost: 'post0001' });
      write(t, line('assistant', '방 답', 6));
      t.conv.poll();
      write(t, line('assistant', '방 답 2', 7));
      t.conv.poll();
      expect(t.contacts()[0].replies).toEqual(dm); // no room reply is a DM reply
      expect(t.contacts()[0].room).toBe('출시팀');
      expect(t.conv.takeRoomReplies().map((r) => r.reply.item.text)).toEqual(['방 답', '방 답 2']);
      // ROOM-NOTICE: the contact carries the newest reply's preview, with a new id for each.
      expect(t.contacts()[0].roomReply?.text).toBe('방 답 2');
      const newest = t.contacts()[0].roomReply?.id;
      write(t, line('assistant', '방 답 3', 8));
      t.conv.poll();
      expect(t.contacts()[0].roomReply?.text).toBe('방 답 3');
      expect(t.contacts()[0].roomReply?.id).not.toBe(newest);
      // A DM message typed afterwards ends the room turn at once, and its reply is the DM's.
      ledger.typed('lead0', { messageId: 'bbbbbbbb' });
      expect(t.contacts()[0].room).toBeUndefined();
      write(t, line('user', DM, 8), line('assistant', '개인 답', 9));
      t.conv.poll();
      expect(t.contacts()[0].replies).toHaveLength(3);
      expect(t.contacts()[0].room).toBeUndefined();
    });

    it('a turn that ends within one poll: the contact already names the room when it is typed', () => {
      const ledger = new TurnLedger();
      const t = setup(1, ledger);
      ledger.onChange = () => t.conv.republish();
      ledger.typed('lead0', ROOM_DELIVERY);
      // Nothing was polled: the room is known from the typing alone.
      expect(t.contacts()[0].room).toBe('출시팀');
    });

    it('a lead beyond the tailed ones still has its room turn (no tail to read it from)', () => {
      const ledger = new TurnLedger();
      const t = setup(MAX_TAILS + 1, ledger);
      ledger.onChange = () => t.conv.republish();
      t.conv.poll();
      ledger.typed(`lead${MAX_TAILS}`, ROOM_DELIVERY);
      expect(t.contacts()[MAX_TAILS]).toMatchObject({ name: `lead${MAX_TAILS}`, room: '출시팀' });
      expect(t.contacts()[0].room).toBeUndefined();
    });

    it('a joined inbox turn is not a typed room turn: the transcript decides', () => {
      const ledger = new TurnLedger();
      const t = setup(1, ledger);
      ledger.typed('lead0', ROOM_DELIVERY);
      ledger.typed('lead0', { inbox: ['0-1.md'], messageId: 'cccccccc' });
      expect(ledger.current('lead0')).toBeUndefined();
      expect(ledger.unseen('lead0')).toBeUndefined();
      t.conv.poll();
      expect(t.contacts()[0].room).toBeUndefined();
    });
  });
});

describe('MSGQ: question tags stay out of list and notice lines', () => {
  it('a listed line has no tag', () => {
    expect(listedText('Merge now? \u27e8q:merge-order\u27e9')).toBe('Merge now? ');
  });
});

describe('T-242: the question a lead waits on', () => {
  const report = [
    'I ran the tests and fixed **two** of them.',
    '',
    'The other two fail on time zones. Shall I fix them today, or look tomorrow? \u27e8q:tz-fix\u27e9',
  ].join('\n');

  it('its words are the end of the asking text: the last paragraph, plain, without its tag; a long one cut at the front', () => {
    expect(questionWords(report)).toBe('The other two fail on time zones. Shall I fix them today, or look tomorrow?');
    const long = questionWords(`${'word '.repeat(200)}ending?`);
    expect(Array.from(long)).toHaveLength(QUESTION_WORDS_MAX);
    expect(long.startsWith('\u2026')).toBe(true);
    expect(long.endsWith('ending?')).toBe(true);
  });

  it('a question with a list under it keeps the question line first, one plain line per line; code after it is not the question', () => {
    expect(questionWords('I made three.\n\nWhich **one**?\n- red\n- blue\n- green')).toBe('Which one?\n· red\n· blue\n· green'); // plainText draws a list mark as a dot
    expect(questionWords('Shall I apply it?\n```\nx = 1\n```')).toMatch(/^Shall I apply it\?\n/);
    const many = questionWords(`Which one?\n${Array.from({ length: 40 }, (_, i) => `- option ${i} with some words`).join('\n')}`);
    expect(many.startsWith('Which one?\n')).toBe(true);
    expect(many.endsWith('\n\u2026')).toBe(true);
  });

  it("a lead that asks carries the words and the asking record's time, the same for a daemon started again", () => {
    const t = setup(1);
    fs.appendFileSync(t.leads[0].transcript!, line('assistant', report, 3));
    t.conv.poll();
    expect(t.contacts()[0].question).toBeUndefined(); // the lead does not wait (yet)
    t.leads[0].question = 'text';
    t.conv.republish();
    const at = Date.UTC(2026, 9, 22, 1, 0, 3);
    expect(t.contacts()[0].question).toEqual({
      text: 'The other two fail on time zones. Shall I fix them today, or look tomorrow?',
      at,
    });
    // A restart: questions.json gives the question back (question.ts), the transcript its time.
    let again: MessengerContact[] = [];
    const conv = new Conversations(() => t.leads, (c) => (again = c), () => undefined);
    conv.poll();
    expect(again[0].question).toEqual(t.contacts()[0].question);
    expect(t.contacts()[0].preview).toBe('I ran the tests and fixed two of them.'); // the list keeps its first line
  });

  it("a question asked with the question tool: the tool's own question, marked", () => {
    const t = setup(1);
    fs.appendFileSync(
      t.leads[0].transcript!,
      `${JSON.stringify({
        type: 'assistant',
        uuid: 'a0000009',
        timestamp: new Date(Date.UTC(2026, 9, 22, 1, 0, 9)).toISOString(),
        message: {
          content: [
            { type: 'text', text: 'Before I go on:' },
            {
              type: 'tool_use',
              id: 'toolu_q',
              name: 'AskUserQuestion',
              input: { questions: [{ question: 'Which **colour** for the new button?', header: 'Colour', options: [] }] },
            },
          ],
        },
      })}\n`,
    );
    t.leads[0].question = 'tool';
    t.conv.poll();
    t.conv.republish();
    expect(t.contacts()[0].question).toEqual({
      text: 'Which colour for the new button?',
      at: Date.UTC(2026, 9, 22, 1, 0, 9),
      tool: true,
    });
  });
});

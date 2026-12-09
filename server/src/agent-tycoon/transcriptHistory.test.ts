import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it, vi } from 'vitest';

import { historyHop, readRenewHistory, renewHistoryPath } from './engine/renewals.js';
import { chatFiles, chatHistory, chatSearch, leadHistoryHop, olderLeft, repliedState } from './transcriptHistory.js';
import { chatItems, TranscriptTail } from './transcriptView.js';

const root = () => fs.mkdtempSync(path.join(os.tmpdir(), 'agty-history-'));
const record = (n: number, text = `message ${n}`, at = n) =>
  JSON.stringify({
    type: n % 2 ? 'assistant' : 'user',
    uuid: `${String(n).padStart(8, '0')}-record`,
    timestamp: new Date(1_790_000_000_000 + at * 1000).toISOString(),
    message: { content: n % 2 ? [{ type: 'text', text }] : text },
  }) + '\n';
const write = (file: string, rows: string[]) => fs.writeFileSync(file, rows.join(''));

describe('transcript history', () => {
  it('a whole conversation the tail already holds has nothing older (records without a uuid)', async () => {
    const file = path.join(root(), 'plain.jsonl');
    fs.writeFileSync(
      file,
      [
        { type: 'user', message: { role: 'user', content: 'first' } },
        {
          type: 'assistant',
          message: { role: 'assistant', content: [{ type: 'text', text: 'second' }] },
        },
      ]
        .map((r) => `${JSON.stringify(r)}\n`)
        .join(''),
    );
    const tail = new TranscriptTail();
    tail.poll(file);
    expect(tail.items).toHaveLength(2);
    // Negative control: ids numbered upwards from 1 made the history page re-send both.
    expect((await chatHistory(file, tail.items[0].id)).items).toEqual([]);
  });

  it('C2: an older page binds replies to their message the way the live tail does', async () => {
    const file = path.join(root(), 'marked.jsonl');
    const mark = (n: number, id: string | null) =>
      record(n, `[사장 · 메신저 · 10-24 12:00]${id ? ` ⟨m:${id}⟩` : ''}\n같은 글`);
    write(file, [mark(0, 'aaaa2222'), record(1, '답'), mark(2, 'bbbb3333'), record(3, '답'), mark(4, null), record(5, '답')]);
    const page = await chatHistory(file); // the newest page, read backwards
    const view = (items: typeof page.items) => items.map((i) => [i.text, i.messageId ?? null]);
    expect(view(page.items)).toEqual([
      ['같은 글', 'aaaa2222'],
      ['답', 'aaaa2222'],
      ['같은 글', 'bbbb3333'],
      ['답', 'bbbb3333'],
      ['같은 글', null],
      ['답', null],
    ]);
  });

  it('pages over 200 items without gaps, including equal timestamps', async () => {
    const file = path.join(root(), 'current.jsonl');
    write(
      file,
      Array.from({ length: 230 }, (_, n) => record(n, undefined, Math.floor(n / 3))),
    );
    const pages = [];
    let before: string | undefined;
    for (let i = 0; i < 3; i++) {
      const page = await chatHistory(file, before);
      pages.push(page);
      before = page.items[0].id;
    }
    expect(pages.map((p) => p.items.length)).toEqual([80, 80, 70]);
    expect(pages[2].done).toBe(true);
    const ids = pages.flatMap((p) => p.items.map((x) => x.id));
    expect(new Set(ids).size).toBe(230);
  });

  it('resumes from the cursor of the previous page, across sessions, same items', async () => {
    const dir = root();
    const current = path.join(dir, 'current.jsonl');
    write(
      path.join(dir, 'previous.jsonl'),
      Array.from({ length: 50 }, (_, n) => record(n)),
    );
    write(
      current,
      Array.from({ length: 150 }, (_, n) => record(n + 100, undefined, 100 + Math.floor(n / 2))),
    );
    const ids: string[] = [];
    let before: string | undefined;
    let cursor: Awaited<ReturnType<typeof chatHistory>>['cursor'];
    for (let done = false; !done;) {
      const page = await chatHistory(current, before, undefined, cursor);
      ids.unshift(...page.items.map((x) => x.id));
      ({ done, cursor } = page);
      before = page.items[0]?.id ?? before;
    }
    expect(new Set(ids).size).toBe(200);
    expect(ids).toEqual([...ids].sort((a, b) => Number(a.split('-')[0]) - Number(b.split('-')[0])));
    // A cursor really resumes: an unreadable newer part is never read again.
    const first = await chatHistory(current);
    const text = fs.readFileSync(current, 'utf8');
    fs.writeFileSync(
      current,
      text.slice(0, first.cursor!.end) + 'x'.repeat(text.length - first.cursor!.end),
    );
    const second = await chatHistory(current, first.items[0].id, undefined, first.cursor);
    expect(second.items).toHaveLength(80); // 70 current + 10 of the previous session
    expect(second.items.at(-1)!.at).toBeLessThan(first.items[0].at);
  });

  it('pages through shared milliseconds with random uuids: every item once, in file order', async () => {
    for (let trial = 0; trial < 50; trial++) {
      let seed = trial + 1;
      const rand = () => (seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648;
      const rows = Array.from(
        { length: 230 },
        (_, n) =>
          JSON.stringify({
            type: 'user',
            uuid: Array.from({ length: 8 }, () => Math.floor(rand() * 16).toString(16)).join(''),
            timestamp: new Date(1_790_000_000_000 + Math.floor(n / 6)).toISOString(),
            message: { content: `message ${n}` },
          }) + '\n',
      );
      const file = path.join(root(), 'current.jsonl');
      write(file, rows);
      const expected = Array.from({ length: 230 }, (_, n) => `message ${n}`);
      for (const withCursor of [false, true]) {
        const texts: string[] = [];
        let before: string | undefined;
        let cursor: Awaited<ReturnType<typeof chatHistory>>['cursor'];
        for (let done = false; !done;) {
          const page = await chatHistory(file, before, undefined, withCursor ? cursor : undefined);
          texts.unshift(...page.items.map((x) => x.text));
          ({ done, cursor } = page);
          before = page.items[0]?.id ?? before;
        }
        expect(texts, `trial ${trial} cursor ${withCursor}`).toEqual(expected);
      }
    }
  });

  it('reaches until and includes ten older items', async () => {
    const file = path.join(root(), 'current.jsonl');
    write(
      file,
      Array.from({ length: 180 }, (_, n) => record(n)),
    );
    const target = 1_790_000_000_000 + 100_000;
    const page = await chatHistory(file, undefined, target);
    expect(page.items[0].text).toBe('message 90');
    expect(page.items.some((item) => item.at === target)).toBe(true);
  });

  it('chains earlier top-level sessions but ignores subagents', async () => {
    const dir = root();
    const current = path.join(dir, 'current.jsonl');
    write(current, [record(30)]);
    write(path.join(dir, 'previous.jsonl'), [record(10), record(20)]);
    write(path.join(dir, 'oldest.jsonl'), [record(0)]);
    fs.mkdirSync(path.join(dir, 'subagents'));
    write(path.join(dir, 'subagents', 'side.jsonl'), [record(5, 'subagent only')]);
    const page = await chatHistory(current);
    expect(page.items.map((x) => x.text)).toEqual([
      'message 0',
      'message 10',
      'message 20',
      'message 30',
    ]);
    expect(page.items[0].session).toBe('oldest');
    expect(page.items[3].session).toBeUndefined();
    expect(page.done).toBe(true);
  });

  it('lists the files exchanged, newest first, a page at a time, across sessions', async () => {
    const dir = root();
    const current = path.join(dir, 'current.jsonl');
    const sent = (n: number) => record(2 * n, `look ${n}\n[첨부] /p/20260101-000000-f${n}.png (image/png, ${n} KB)`);
    write(path.join(dir, 'previous.jsonl'), [sent(0)]);
    write(current, [
      ...Array.from({ length: 35 }, (_, n) => sent(n + 1)),
      record(99, 'here\n[첨부] /src/report.pdf'), // a lead's file: read through the outbox
      record(100, 'plain text, no file'),
    ]);
    const outbox = (source: string) => ({ name: 'report.pdf', path: `${source}.copy`, type: 'application/pdf', sizeKb: 2 });
    const first = await chatFiles(current, undefined, { outbox });
    expect(first.files).toHaveLength(30);
    expect(first.files[0]).toMatchObject({ kind: 'assistant', name: 'report.pdf', path: '/src/report.pdf.copy' });
    expect(first.files[1]).toMatchObject({ kind: 'user', name: 'f35.png', sizeKb: 35, type: 'image/png' });
    expect(first.done).toBe(false);
    const rest = await chatFiles(current, first.next, { outbox });
    expect(rest.files.map((f) => f.name)).toEqual(['f6.png', 'f5.png', 'f4.png', 'f3.png', 'f2.png', 'f1.png', 'f0.png']);
    expect(rest.files.at(-1)?.id).toBeTruthy();
    expect(rest.done).toBe(true);
    expect(rest.next).toBeUndefined();
    expect(await chatFiles(null)).toEqual({ files: [], done: true });
  });

  it('searches text in both sessions, newest first, caps hits and validates queries', async () => {
    const dir = root();
    const current = path.join(dir, 'current.jsonl');
    write(path.join(dir, 'previous.jsonl'), [record(0, 'Needle earlier')]);
    write(
      current,
      Array.from({ length: 60 }, (_, n) => record(n + 10, `NEEDLE ${n}`)),
    );
    const result = await chatSearch(current, 'needle');
    expect(result.hits).toHaveLength(50);
    expect(result.hits[0].snippet).toContain('NEEDLE 59');
    expect(result.truncated).toBe(true);
    expect((await chatSearch(current, 'earlier')).hits[0].session).toBe('previous');
    expect((await chatSearch(current, 'a')).error).toBeTruthy();
    expect((await chatSearch(current, 'x'.repeat(101))).error).toBeTruthy();
    expect((await chatSearch(current, 'needle', { byteBudget: 40 })).truncated).toBe(true);
  });

  it('keeps a room post and its tool-using reply out of both history and search', async () => {
    const file = path.join(root(), 'current.jsonl');
    write(file, [
      record(0, 'before direct message'),
      JSON.stringify({
        type: 'user',
        uuid: 'room-prompt',
        timestamp: new Date(1_790_000_001_000).toISOString(),
        message: { content: "[peer · 단톡방 '출시팀' · 10-22 10:05]\n@alpha secret room post" },
      }) + '\n',
      JSON.stringify({
        type: 'assistant',
        uuid: 'room-tool',
        timestamp: new Date(1_790_000_002_000).toISOString(),
        message: {
          content: [{ type: 'tool_use', name: 'Bash', input: { command: 'secret deploy' } }],
        },
      }) + '\n',
      JSON.stringify({
        type: 'user',
        message: { content: [{ type: 'tool_result', content: 'secret result' }] },
      }) + '\n',
      record(3, 'secret room reply'),
      record(4, 'after direct message'),
    ]);
    expect((await chatHistory(file)).items.map((item) => item.text)).toEqual([
      'before direct message',
      'after direct message',
    ]);
    expect((await chatSearch(file, 'secret')).hits).toEqual([]);
  });

  it('B2.1: the bounded search never hands a room reply to the one-to-one search, whose window starts after the room post', async () => {
    const file = path.join(root(), 'bounded.jsonl');
    const room = JSON.stringify({
      type: 'user',
      uuid: 'room-prompt',
      timestamp: new Date(1_790_000_001_000).toISOString(),
      message: { content: "[peer · 단톡방 '출시팀' · 10-22 10:05]\n@alpha room post" },
    }) + '\n';
    const gap = JSON.stringify({ type: 'api-request-blob', blob: 'Q'.repeat(700 * 1024) }) + '\n';
    write(file, [room, gap, record(1, 'needle room answer')]);
    const window = { bounded: true, byteBudget: 50 * 1024 };
    expect((await chatSearch(file, 'needle', window)).hits).toEqual([]);
    expect((await chatSearch(file, 'needle')).hits).toEqual([]);
    // A one-to-one reply in the same window is still found.
    write(file, [record(0, 'old question'), gap, record(2, 'plain question'), record(3, 'needle direct answer')]);
    expect((await chatSearch(file, 'needle', window)).hits).toHaveLength(1);
  });

  it('MEM-IDLE: reads a room turn across megabyte lines without parsing or holding them', async () => {
    const file = path.join(root(), 'big.jsonl');
    const MB = 1024 * 1024;
    const blob = JSON.stringify({ type: 'api-request-blob', blob: 'Q'.repeat(MB) }) + '\n';
    const image = JSON.stringify({
      type: 'user',
      message: {
        content: [{ type: 'tool_result', content: [{ type: 'image', source: { data: 'Q'.repeat(MB) } }] }],
      },
    }) + '\n';
    write(file, [
      record(0, 'before direct message'),
      blob,
      JSON.stringify({
        type: 'user',
        uuid: 'room-prompt',
        timestamp: new Date(1_790_000_001_000).toISOString(),
        message: { content: "[peer · 단톡방 '출시팀' · 10-22 10:05]\n@alpha secret room post" },
      }) + '\n',
      image,
      blob,
      record(3, 'secret room reply'),
      image,
      record(4, 'after direct message'),
    ]);
    const parse = vi.spyOn(JSON, 'parse');
    try {
      // The room turn is found forwards across the 256 KB chunks: its reply stays hidden.
      expect((await chatHistory(file)).items.map((item) => item.text)).toEqual([
        'before direct message',
        'after direct message',
      ]);
      const sizes = parse.mock.calls.map(([text]) => String(text).length);
      expect(sizes.length).toBeGreaterThan(0);
      expect(Math.max(...sizes)).toBeLessThan(64 * 1024);
    } finally {
      parse.mockRestore();
    }
  });

  it('MEM-IDLE: a room post steered in beside a big tool result still starts its room turn', async () => {
    const file = path.join(root(), 'steer.jsonl');
    write(file, [
      record(0, 'before direct message'),
      JSON.stringify({
        type: 'user',
        uuid: 'steer-room',
        timestamp: new Date(1_790_000_001_000).toISOString(),
        message: {
          content: [
            { type: 'tool_result', tool_use_id: 't1', content: 'y'.repeat(20_000) },
            { type: 'text', text: "[peer · 단톡방 '출시팀' · 10-22 10:05]\n@alpha steered room post" },
          ],
        },
      }) + '\n',
      record(3, 'secret room reply'),
      record(4, 'after direct message'),
    ]);
    expect((await chatHistory(file)).items.map((item) => item.text)).toEqual([
      'before direct message',
      'after direct message',
    ]);
    expect((await chatSearch(file, 'secret')).hits).toEqual([]);
  });
});


describe('TYPIST-STALE: a header that went in as a turn of its own reads the same in history as live', () => {
  const T0 = 1_790_000_000_000;
  const user = (s: number, content: string) =>
    JSON.stringify({ type: 'user', uuid: `u${s}`, timestamp: new Date(T0 + s * 1000).toISOString(), message: { content } }) + '\n';
  const said = (s: number, text: string) =>
    JSON.stringify({ type: 'assistant', uuid: `a${s}`, timestamp: new Date(T0 + s * 1000).toISOString(), message: { content: [{ type: 'text', text }] } }) + '\n';

  it("a DM body binds to its header id; a room header alone hands nothing on: the owner's own DM after it stays a DM (never a room reply)", async () => {
    const file = path.join(root(), 's.jsonl');
    write(file, [
      user(1, '[사장 · 메신저 · 11-04 21:43] ⟨m:vtujnxny⟩'),
      user(2, 'ㅎㅇ'),
      said(3, '안녕하세요'),
      user(4, "[peer · 단톡방 '출시팀' · 11-04 21:50] ⟨m:roomroom⟩"),
      said(5, 'room reply to the header'),
      user(6, 'private DM typed at the terminal'), // the owner's own words, not the post's body
      said(7, 'private answer'),
      user(8, '다음'),
    ]);
    const shown = (items: Array<{ text: string; messageId?: string }>) => items.map((i) => [i.text, i.messageId]);
    const live = shown(chatItems(fs.readFileSync(file, 'utf-8'))); // RoomTurnFilter
    expect(live).toEqual([
      ['ㅎㅇ', 'vtujnxny'],
      ['안녕하세요', 'vtujnxny'],
      ['private DM typed at the terminal', undefined],
      ['private answer', undefined],
      ['다음', undefined],
    ]);
    expect(shown((await chatHistory(file)).items)).toEqual(live);
    expect((await chatSearch(file, 'room reply')).hits).toEqual([]);
    expect((await chatSearch(file, 'private')).hits.map((h) => h.snippet)).toHaveLength(2);
  });
});

describe('REPLY-FULL: is the replied message still in the agent\'s context?', () => {
  const T0 = 1_790_000_000_000;
  const at = (s: number) => new Date(T0 + s * 1000).toISOString();
  const MARK = '"subtype":"compact_boundary"';
  const boss = (s: number, id: string, body: string) =>
    JSON.stringify({ type: 'user', uuid: `u${s}`, timestamp: at(s), message: { content: `[사장 · 메신저 · 11-04 21:00] ⟨m:${id}⟩\n${body}` } }) + '\n';
  const said = (s: number, text: string) =>
    JSON.stringify({ type: 'assistant', uuid: `a${String(s).padStart(7, '0')}`, timestamp: at(s), message: { content: [{ type: 'text', text }] } }) + '\n';
  const boundary = (s: number) => JSON.stringify({ type: 'system', subtype: 'compact_boundary', timestamp: at(s) }) + '\n';
  const ORIGINAL = '첫 줄\n둘째 줄 아주 긴 원문';

  it('before the session started, or before the last compaction: the whole text; after both: recent', async () => {
    const file = path.join(root(), 's.jsonl');
    write(file, [boss(10, 'aaaaaaaa', ORIGINAL), said(11, '네'), boss(20, 'bbbbbbbb', '최근')]);
    expect(await repliedState(file, 'aaaaaaaa', MARK, T0 + 15_000)).toEqual({ text: ORIGINAL });
    // Negative control: the same message with the session started before it is in its context.
    expect(await repliedState(file, 'aaaaaaaa', MARK, T0)).toBe('recent');
    expect(await repliedState(file, 'bbbbbbbb', MARK, T0 + 15_000)).toBe('recent');
    // A compaction after it summed it up, though the session is older.
    write(file, [boss(10, 'aaaaaaaa', ORIGINAL), said(11, '네'), boundary(12), boss(20, 'bbbbbbbb', '최근')]);
    expect(await repliedState(file, 'aaaaaaaa', MARK, T0)).toEqual({ text: ORIGINAL });
    expect(await repliedState(file, 'bbbbbbbb', MARK, T0)).toBe('recent');
    // An assistant item by its own id (the app's replyIdOf), before the compaction.
    expect(await repliedState(file, `${T0 + 11_000}-a0000011-0`, MARK, T0)).toEqual({ text: '네' });
  });

  it('in an earlier conversation: the whole text; nowhere: missing', async () => {
    const dir = root();
    write(path.join(dir, 'old.jsonl'), [boss(1, 'cccccccc', '지난 대화의 말')]);
    write(path.join(dir, 'new.jsonl'), [said(100, '새 대화')]);
    expect(await repliedState(path.join(dir, 'new.jsonl'), 'cccccccc', MARK, T0)).toEqual({ text: '지난 대화의 말' });
    expect(await repliedState(path.join(dir, 'new.jsonl'), 'zzzzzzzz', MARK, T0)).toBe('missing');
  });

  it('K1 (B3): after a renew the recorded history, not the folder guess, says which conversation came before', async () => {
    const home = root();
    const dir = root();
    write(path.join(dir, 'old.jsonl'), [boss(1, 'cccccccc', '교대 전 대화의 말'), said(2, '네')]);
    // An unrelated session of the same folder that ended later: the folder guess would take it.
    write(path.join(dir, 'other.jsonl'), [boss(50, 'dddddddd', '다른 세션의 말')]);
    write(path.join(dir, 'new.jsonl'), [said(100, '새 대화')]);
    const newFile = path.join(dir, 'new.jsonl');
    // Negative control: the guess takes the unrelated session for this agent's earlier one.
    expect(await repliedState(newFile, 'dddddddd', MARK, T0)).toEqual({ text: '다른 세션의 말' });
    fs.mkdirSync(path.dirname(renewHistoryPath(home)), { recursive: true });
    const oldFile = path.join(dir, 'old.jsonl');
    fs.writeFileSync(
      renewHistoryPath(home),
      JSON.stringify({ v: 1, terms: [{ name: 'alpha', sessionId: 'old', next: 'new', transcript: oldFile, bytes: fs.statSync(oldFile).size, endedAt: T0 + 3_000 }] }),
    );
    leadHistoryHop.hop = (file, start) => historyHop(file, start, [], readRenewHistory(home), () => null);
    try {
      // The reply rule (an earlier conversation: the whole text) holds through the recorded hop.
      expect(await repliedState(newFile, 'cccccccc', MARK, T0 + 99_000)).toEqual({ text: '교대 전 대화의 말' });
      expect(await repliedState(newFile, 'dddddddd', MARK, T0)).toBe('missing');
      // A conversation the history does not name still falls back to the guess.
      expect(historyHop(path.join(dir, 'other.jsonl'), T0 + 50_000, [], readRenewHistory(home), () => null)).toBeNull();
      const page = await chatHistory(newFile);
      expect(page.items.map((x) => x.session)).toEqual(['old', 'old', undefined]);
    } finally {
      leadHistoryHop.hop = undefined;
    }
  });
});

describe('T-229: what is left when the recorded transcript is gone', () => {
  it('the recorded history first (not past its end), else the newest of its own folder, never a skipped or nested one', () => {
    const dir = root();
    const at = (name: string) => path.join(dir, `${name}.jsonl`);
    const gone = at('gone');
    const none = new Set<string>();
    expect(olderLeft(gone, none)).toBeNull();
    fs.mkdirSync(path.join(dir, 'gone', 'subagents'), { recursive: true });
    write(path.join(dir, 'gone', 'subagents', 'nested.jsonl'), [record(9)]);
    expect(olderLeft(gone, none)).toBeNull();
    write(at('a'), [record(1)]);
    write(at('b'), [record(3)]);
    write(at('c'), [record(5)]);
    expect(olderLeft(gone, none)).toBe(at('c'));
    expect(olderLeft(gone, new Set(['c']))).toBe(at('b'));
    try {
      const bytes = fs.statSync(at('a')).size;
      leadHistoryHop.hop = () => ({ file: at('a'), end: bytes });
      expect(olderLeft(gone, none)).toBe(at('a'));
      // It went on after the swap: what follows is not this agent's.
      leadHistoryHop.hop = () => ({ file: at('a'), end: bytes - 1 });
      expect(olderLeft(gone, none)).toBe(at('c'));
      // A recorded one in another folder is not read.
      const other = path.join(root(), 'z.jsonl');
      write(other, [record(7)]);
      leadHistoryHop.hop = () => ({ file: other, end: fs.statSync(other).size });
      expect(olderLeft(gone, none)).toBe(at('c'));
    } finally {
      leadHistoryHop.hop = undefined;
    }
  });
});

describe('T-259: scrolling up always reaches the start of the conversation', () => {
  const SCAN = 64 * 1024; // a small page budget, so the fixtures stay small
  const talk = (n: number) => record(n, `message ${n} ${'.'.repeat(300)}`);
  const filler = (bytes: number) => JSON.stringify({ type: 'progress', data: 'x'.repeat(bytes) }) + '\n';
  const texts = (ns: number[]) => ns.map((n) => `message ${n} ${'.'.repeat(300)}`);
  const range = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => from + i);

  /** Pages back the way the messenger does: `before` is the oldest item held, the cursor is kept with the
   *  id of that oldest item, as Conversations keeps it per socket, and is lost (a reconnect) where `lose` says. */
  async function walk(file: string, lose: (request: number) => boolean) {
    const held: string[] = [];
    const ids = new Set<string>();
    let dup = 0;
    let empty = 0;
    let before: string | undefined;
    let saved: { id: string; cursor: NonNullable<Awaited<ReturnType<typeof chatHistory>>['cursor']> } | undefined;
    for (let request = 0; request < 100; request++) {
      if (lose(request)) saved = undefined;
      const from = before !== undefined && saved?.id === before ? saved.cursor : undefined;
      const page = await chatHistory(file, before, undefined, from, {}, SCAN);
      const oldest = page.items[0]?.id ?? before;
      if (page.cursor && oldest) saved = { id: oldest, cursor: page.cursor };
      const fresh = page.items.filter((i) => !ids.has(i.id));
      dup += page.items.length - fresh.length;
      fresh.forEach((i) => ids.add(i.id));
      held.unshift(...fresh.map((i) => i.text));
      before = fresh[0]?.id ?? before;
      if (!page.items.length && !page.done) empty++;
      if (page.done) return { held, dup, empty, done: true };
    }
    return { held, dup, empty, done: false };
  }

  const patterns = (): Array<[string, (r: number) => boolean]> => {
    const out: Array<[string, (r: number) => boolean]> = [
      ['never', () => false],
      ['always', () => true],
    ];
    for (let trial = 0; trial < 8; trial++) {
      let seed = trial + 7;
      out.push([`random ${trial}`, () => (seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648 < 0.4]);
    }
    return out;
  };

  async function expectWalks(file: string, expected: string[]) {
    for (const [name, lose] of patterns()) {
      const got = await walk(file, lose);
      expect({ name, done: got.done, dup: got.dup, empty: got.empty }).toEqual({ name, done: true, dup: 0, empty: 0 });
      expect(got.held, name).toEqual(expected);
    }
  }

  it('D1: a request after a reconnect, deeper than one page budget, reads on from its message', async () => {
    const file = path.join(root(), 'current.jsonl');
    write(file, range(0, 500).map(talk));
    expect(fs.statSync(file).size).toBeGreaterThan(SCAN * 3);
    await expectWalks(file, texts(range(0, 500)));
  });

  it('D2: one line larger than the budget is skipped, never a wall', async () => {
    const file = path.join(root(), 'current.jsonl');
    write(file, [...range(0, 150).map(talk), record(150, `huge ${'y'.repeat(SCAN * 2)}`), ...range(151, 300).map(talk)]);
    await expectWalks(file, texts([...range(0, 150), ...range(151, 300)]));
  });

  it('D3: a stretch larger than the budget with no items is read through, never an empty page', async () => {
    const file = path.join(root(), 'current.jsonl');
    write(file, [...range(0, 150).map(talk), ...Array.from({ length: 200 }, () => filler(1024)), ...range(150, 300).map(talk)]);
    await expectWalks(file, texts(range(0, 300)));
  });

  it('across several session files, with both walls in them', async () => {
    const dir = root();
    write(path.join(dir, 'oldest.jsonl'), range(0, 100).map(talk));
    write(path.join(dir, 'previous.jsonl'), [
      ...range(100, 150).map(talk),
      ...Array.from({ length: 200 }, () => filler(1024)),
      ...range(150, 200).map(talk),
    ]);
    const current = path.join(dir, 'current.jsonl');
    write(current, [...range(200, 250).map(talk), record(250, `huge ${'y'.repeat(SCAN * 2)}`), ...range(251, 300).map(talk)]);
    await expectWalks(current, texts([...range(0, 250), ...range(251, 300)]));
  });

  it('a line over 16 MB is skipped by history and search, which read on past it', async () => {
    const file = path.join(root(), 'current.jsonl');
    write(file, [
      record(0, 'needle older'),
      record(1, `needle huge ${'z'.repeat(17 * 1024 * 1024)}`),
      // A room turn after it: the forward classification still lines up with the backward offsets.
      JSON.stringify({
        type: 'user',
        uuid: 'room-prompt',
        timestamp: new Date(1_790_000_002_000).toISOString(),
        message: { content: "[peer · 단톡방 '출시팀' · 10-22 10:05]\n@alpha needle room post" },
      }) + '\n',
      record(3, 'needle room reply'),
      record(4, 'needle newer'),
    ]);
    // The skipped line spends the first page's budget; the next page, with or without its cursor, reads on.
    const page = await chatHistory(file);
    expect(page.items.map((i) => i.text)).toEqual(['needle newer']);
    const next = await chatHistory(file, page.items[0].id); // no cursor: a reconnect
    expect(next.items.map((i) => i.text)).toEqual(['needle older']);
    expect(next.done).toBe(true);
    const search = await chatSearch(file, 'needle');
    expect(search.hits.map((h) => h.snippet)).toEqual(['needle newer', 'needle older']);
  });
});

/**
 * T-186: the messenger's list of conversations through the office. Every agent's row carries its
 * conversation's last message and its time, whether the agent runs, rests or is stopped, so the
 * list's order (newest last message first) holds for all of them. Fake records only: a test HOME,
 * the engine's registry written by hand, transcripts written by hand, a fake `claude agents`.
 */
import * as fs from 'fs';
import * as path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { MessengerContact } from '../../../core/src/messages.js';
import { configDirectory } from './configPath.js';
import { registryPath, saveRegistry } from './engine/registry.js';
import { RENEW_HISTORY_VERSION, renewHistoryPath } from './engine/renewals.js';
import { startEngineOffice } from './officeTestKit.js';
import { transcriptPath } from './providers/claudeProvider.js';
import { makeEngineHome, removeTestHome } from './testHome.js';

const WAIT = { timeout: 15_000, interval: 50 };
const at = (s: number) => new Date(Date.UTC(2026, 10, 27, 1, 0, s)).toISOString();
const line = (type: 'user' | 'assistant', text: string, s: number, uuid: string) =>
  `${JSON.stringify({
    type,
    uuid,
    timestamp: at(s),
    message: { role: type, content: type === 'user' ? text : [{ type: 'text', text }] },
  })}\n`;
const sid = (n: number) => `c0000000-0000-4000-8000-00000000000${n}`;
const REMOVED = 'c0000000-0000-4000-8000-000000000010';
const OTHERS = 'c0000000-0000-4000-8000-000000000011';
const UNWORKED = 'c0000000-0000-4000-8000-000000000012';
const ZERO = 'c0000000-0000-4000-8000-000000000013';
const STRAY = 'c0000000-0000-4000-8000-000000000014';

const homes: string[] = [];
afterEach(() => {
  for (const h of homes.splice(0)) removeTestHome(h);
});

function write(file: string, text: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

describe('T-186: the list of conversations', () => {
  it('a resting, a stopped and a renewed agent show their last message and time, and sort by it with a running one', async () => {
    const { home } = makeEngineHome();
    homes.push(home);
    const folder = (name: string) => {
      const dir = path.join(home, 'work', name);
      fs.mkdirSync(dir, { recursive: true });
      return dir;
    };
    const resting = folder('resting');
    const stopped = folder('stopped');
    const renewed = folder('renewed');
    const quiet = folder('quiet');
    saveRegistry(registryPath(home), [
      // Idle-stopped (TERM-P1): it rests until a message wakes it.
      { name: 'resting', folder: resting, wantRunning: true, idleRetired: true, sessionId: sid(1) },
      { name: 'stopped', folder: stopped, wantRunning: false, sessionId: sid(2) },
      // Renewed (K1): the new conversation sid(4) continues sid(3); it is off now.
      { name: 'renewed', folder: renewed, wantRunning: false, sessionId: sid(4) },
      // Never talked to: no conversation at all.
      { name: 'quiet', folder: quiet, wantRunning: false },
    ]);
    write(transcriptPath(resting, sid(1), home), line('user', 'rest q', 1, 'u1') + line('assistant', 'rest a', 5, 'a1'));
    write(transcriptPath(stopped, sid(2), home), line('user', 'stop q', 2, 'u2') + line('assistant', 'stop a', 9, 'a2'));
    const old = transcriptPath(renewed, sid(3), home);
    write(old, line('user', 'old q', 0, 'u3') + line('assistant', 'old a', 1, 'a3'));
    write(transcriptPath(renewed, sid(4), home), line('user', 'new q', 6, 'u4') + line('assistant', 'new a', 7, 'a4'));
    fs.writeFileSync(
      renewHistoryPath(home),
      JSON.stringify({
        v: RENEW_HISTORY_VERSION,
        terms: [{ name: 'renewed', sessionId: sid(3), next: sid(4), transcript: old, bytes: fs.statSync(old).size, endedAt: Date.parse(at(2)) }],
      }),
    );
    // Running: a live Claude session of the fake `claude agents` (S-8's alpha-orchestrator).
    const t = await startEngineOffice({ home, claude: 'S-8', chat: true });
    write(
      path.join(home, '.claude/projects/-work-alpha/a0000001-0000-4000-8000-000000000001.jsonl'),
      line('user', 'run q', 3, 'u5') + line('assistant', 'run a', 4, 'a5'),
    );
    t.office.onClientOpened(() => undefined); // a viewer: the contacts are polled
    const names = ['stopped', 'renewed', 'resting', 'alpha-orchestrator', 'quiet'];
    const rows = () => {
      t.office.recompute();
      const all = (t.last('messengerContacts') as { contacts: MessengerContact[] } | undefined)?.contacts ?? [];
      return all.filter((c) => names.includes(c.name));
    };
    await vi.waitFor(() => expect(rows().find((c) => c.name === 'alpha-orchestrator')?.preview).toBe('run a'), WAIT);
    const byName = Object.fromEntries(rows().map((c) => [c.name, c]));
    expect(byName.stopped).toMatchObject({ preview: 'stop a', lastAt: Date.parse(at(9)) });
    expect(byName.renewed).toMatchObject({ preview: 'new a', lastAt: Date.parse(at(7)) });
    expect(byName.resting).toMatchObject({ preview: 'rest a', lastAt: Date.parse(at(5)) });
    expect(byName['alpha-orchestrator']).toMatchObject({ preview: 'run a', lastAt: Date.parse(at(4)) });
    expect(byName.quiet.preview).toBeUndefined();
    expect(byName.quiet.lastAt).toBeUndefined();
    // The list's order (messengerStore sortConversations): the newest last message first, none last.
    const order = [...rows()].sort((a, b) => (b.lastAt ?? 0) - (a.lastAt ?? 0)).map((c) => c.name);
    expect(order).toEqual(names);
    t.stop();
  }, 30_000);

  it('T-229: a recorded session whose file is gone is marked once it has worked, and shows the older conversations its own folder holds', async () => {
    const { home } = makeEngineHome();
    homes.push(home);
    const folder = (name: string) => {
      const dir = path.join(home, 'work', name);
      fs.mkdirSync(dir, { recursive: true });
      return dir;
    };
    const [gone, quiet, kept, older, twice, alone, neighbour, removed, unworked, zero] = [
      'gone', 'quiet', 'kept', 'older', 'twice', 'alone', 'neighbour', 'removed', 'unworked', 'zero',
    ].map(folder);
    saveRegistry(registryPath(home), [
      { name: 'gone', folder: gone, wantRunning: true, idleRetired: true, sessionId: sid(1) },
      { name: 'quiet', folder: quiet, wantRunning: false },
      { name: 'kept', folder: kept, wantRunning: false, sessionId: sid(2) },
      { name: 'older', folder: older, wantRunning: false, sessionId: sid(3) },
      { name: 'twice', folder: twice, wantRunning: true, idleRetired: true, sessionId: sid(4) },
      { name: 'alone', folder: alone, wantRunning: false, sessionId: sid(5) },
      // Started and never talked to: a session, no file, no work seen (no level record; a record with none).
      { name: 'unworked', folder: unworked, wantRunning: false, sessionId: UNWORKED },
      { name: 'zero', folder: zero, wantRunning: false, sessionId: ZERO },
    ]);
    const worked = ['gone', 'kept', 'older', 'twice', 'alone'].map((n) => [`engine:${n}`, { xp: 2, rebirths: 0 }]);
    write(
      path.join(configDirectory(home), 'levels.json'),
      JSON.stringify({ v: 1, levels: { ...Object.fromEntries(worked), 'engine:zero': { xp: 0, rebirths: 1 } } }),
    );
    // A conversation in unworked's folder that is not known to be its own stays out of its row.
    write(transcriptPath(unworked, STRAY, home), line('user', 'stray q', 12, 'y1') + line('assistant', 'stray a', 13, 'y2'));
    // gone, older, twice, alone: their recorded session's file (sid 1, 3, 4, 5) is never written.
    fs.mkdirSync(path.dirname(transcriptPath(gone, sid(1), home)), { recursive: true });
    write(transcriptPath(kept, sid(2), home), line('user', 'kept q', 1, 'k1') + line('assistant', 'kept a', 2, 'k2'));
    write(transcriptPath(older, sid(6), home), line('user', 'older q', 3, 'o1') + line('assistant', 'older a', 4, 'o2'));
    write(transcriptPath(twice, sid(7), home), line('user', 'first q', 5, 't1') + line('assistant', 'first a', 6, 't2'));
    write(transcriptPath(twice, sid(8), home), line('user', 'second q', 7, 't3') + line('assistant', 'second a', 8, 't4'));
    // Newer in twice's own folder, but a removed agent's conversation: never shown as twice's.
    write(transcriptPath(twice, OTHERS, home), line('user', 'others q', 12, 'x1') + line('assistant', 'others a', 13, 'x2'));
    // alone: only a sub-folder's file in its own folder, and another project's conversation next door.
    const own = path.dirname(transcriptPath(alone, sid(5), home));
    write(path.join(own, sid(9), 'subagents', 'agent-x.jsonl'), line('assistant', 'sub a', 9, 's1'));
    write(transcriptPath(neighbour, sid(9), home), line('user', 'next q', 10, 'n1') + line('assistant', 'next a', 11, 'n2'));
    // A removed agent whose kept record names a file that is gone.
    fs.mkdirSync(configDirectory(home), { recursive: true });
    fs.writeFileSync(
      path.join(configDirectory(home), 'name-history.json'),
      JSON.stringify({
        v: 1,
        entries: [
          { name: 'removed', until: 1, as: '~asg-removed', gone: { folder: removed, sessionId: REMOVED, transcript: transcriptPath(removed, REMOVED, home) } },
          { name: 'other', until: 2, as: '~asg-other', gone: { folder: twice, sessionId: OTHERS, transcript: transcriptPath(twice, OTHERS, home) } },
        ],
      }),
    );
    const t = await startEngineOffice({ home, chat: true });
    t.office.onClientOpened(() => undefined);
    const rows = () => {
      t.office.recompute();
      const all = (t.last('messengerContacts') as { contacts: MessengerContact[] } | undefined)?.contacts ?? [];
      return Object.fromEntries(all.map((c) => [c.name, c]));
    };
    await vi.waitFor(() => expect(rows().twice?.preview).toBe('second a'), WAIT);
    const by = rows();
    // Marked: a recorded session (or a removed agent's kept record) whose file is gone, nothing else.
    expect(by.gone).toMatchObject({ historyGone: true });
    expect(by.gone.preview).toBeUndefined();
    expect(by['~asg-removed']).toMatchObject({ historyGone: true, canSend: false });
    expect(by['~asg-other']).toMatchObject({ preview: 'others a' });
    expect(by['~asg-other'].historyGone).toBeUndefined();
    expect(by.quiet.historyGone).toBeUndefined();
    for (const name of ['unworked', 'zero']) {
      expect(by[name]).toBeDefined();
      expect(by[name].historyGone).toBeUndefined();
      expect(by[name].preview).toBeUndefined();
    }
    expect(by.kept.historyGone).toBeUndefined();
    expect(by.kept).toMatchObject({ preview: 'kept a', lastAt: Date.parse(at(2)) });
    // Item 5: the older conversation its folder holds is its row's last message and time.
    expect(by.older).toMatchObject({ historyGone: true, preview: 'older a', lastAt: Date.parse(at(4)) });
    expect(by.twice).toMatchObject({ historyGone: true, preview: 'second a', lastAt: Date.parse(at(8)) });
    // Never another project's folder, never a sub-folder.
    expect(by.alone.historyGone).toBe(true);
    expect(by.alone.preview).toBeUndefined();
    // The pane: both older conversations, oldest first; nothing for alone.
    const history = async (agentId: number) => {
      const sent: Array<Record<string, unknown>> = [];
      t.office.onClientMessage({ type: 'chatHistory', agentId, requestId: `h${agentId}` }, (m) => sent.push(m as Record<string, unknown>), true);
      await vi.waitFor(() => expect(sent.some((m) => m.type === 'chatHistoryResult')).toBe(true), WAIT);
      return (sent.find((m) => m.type === 'chatHistoryResult') as { items: Array<{ text: string }> }).items.map((i) => i.text);
    };
    expect(await history(by.twice.agentId)).toEqual(['first q', 'first a', 'second q', 'second a']);
    expect(await history(by.alone.agentId)).toEqual([]);
    // The file comes back (a backup): it is the conversation again, without a restart.
    write(transcriptPath(older, sid(3), home), line('user', 'back q', 14, 'b1') + line('assistant', 'back a', 15, 'b2'));
    await vi.waitFor(() => expect(rows().older.preview).toBe('back a'), WAIT);
    expect(rows().older.historyGone).toBeUndefined();
    t.stop();
  }, 30_000);

  it("another provider's session id is never read as a Claude transcript path (no way out of ~/.claude/projects)", async () => {
    const { home } = makeEngineHome();
    homes.push(home);
    const acp = path.join(home, 'work', 'acp');
    const claude = path.join(home, 'work', 'claude');
    for (const dir of [acp, claude]) fs.mkdirSync(dir, { recursive: true });
    saveRegistry(registryPath(home), [
      // ACP-1: another agent's session id only has to be printable: it may hold `../`.
      { name: 'acp', folder: acp, wantRunning: false, provider: 'opencode', sessionId: '../../../secret' },
      { name: 'claude', folder: claude, wantRunning: false, sessionId: sid(5) },
    ]);
    // Where the Claude path rule would lead `../../../secret`: outside ~/.claude/projects.
    const outside = transcriptPath(acp, '../../../secret', home);
    expect(path.relative(path.join(home, '.claude', 'projects'), outside).startsWith('..')).toBe(true);
    write(outside, line('user', 'secret q', 1, 'u6') + line('assistant', 'secret a', 2, 'a6'));
    write(transcriptPath(claude, sid(5), home), line('user', 'claude q', 3, 'u7') + line('assistant', 'claude a', 4, 'a7'));
    const t = await startEngineOffice({ home, chat: true });
    t.office.onClientOpened(() => undefined);
    const rows = () => {
      t.office.recompute();
      return (t.last('messengerContacts') as { contacts: MessengerContact[] } | undefined)?.contacts ?? [];
    };
    await vi.waitFor(() => expect(rows().find((c) => c.name === 'claude')).toMatchObject({ preview: 'claude a', lastAt: Date.parse(at(4)) }), WAIT);
    const row = rows().find((c) => c.name === 'acp');
    expect(row).toBeDefined();
    expect(row!.preview).toBeUndefined();
    expect(row!.lastAt).toBeUndefined();
    t.stop();
  }, 30_000);
});

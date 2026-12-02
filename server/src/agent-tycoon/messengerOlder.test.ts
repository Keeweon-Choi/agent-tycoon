/** T-229: whose conversation an agent at rest shows when its recorded one's file is not there (the review's probes). */
import * as fs from 'fs';
import * as path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { MessengerContact } from '../../../core/src/messages.js';
import { configDirectory } from './configPath.js';
import { LEAD_HISTORY_VERSION, leadHistoryPath } from './engine/leadSwap.js';
import { registryPath, saveRegistry } from './engine/registry.js';
import { RENEW_HISTORY_VERSION, renewHistoryPath } from './engine/renewals.js';
import { startEngineOffice } from './officeTestKit.js';
import { transcriptPath } from './providers/claudeProvider.js';
import { makeEngineHome, removeTestHome } from './testHome.js';
import { leadHistoryHop, olderLeft } from './transcriptHistory.js';

const WAIT = { timeout: 15_000, interval: 50 };
const at = (s: number) => new Date(Date.UTC(2026, 10, 27, 1, 0, s)).toISOString();
const line = (type: 'user' | 'assistant', text: string, s: number) =>
  `${JSON.stringify({ type, uuid: `${text}${s}`, timestamp: at(s), message: { role: type, content: type === 'user' ? text : [{ type: 'text', text }] } })}\n`;
const talk = (who: string, s: number) => line('user', `${who} q`, s) + line('assistant', `${who} a`, s + 1);
const sid = (n: number) => `c0000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
const PID = 'p_aaaaaaaaaa';
const homes: string[] = [];
afterEach(() => {
  for (const h of homes.splice(0)) removeTestHome(h);
});
const write = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

type Rec = Parameters<typeof saveRegistry>[1][number];
async function office(build: (dir: (n: string) => string, home: string) => Rec[], worked?: string[]) {
  const { home } = makeEngineHome();
  homes.push(home);
  const dir = (n: string) => {
    const d = path.join(home, 'work', n);
    fs.mkdirSync(d, { recursive: true });
    return d;
  };
  fs.mkdirSync(configDirectory(home), { recursive: true });
  const recs = build(dir, home);
  saveRegistry(registryPath(home), recs);
  write(
    path.join(configDirectory(home), 'levels.json'),
    JSON.stringify({ v: 1, levels: Object.fromEntries((worked ?? recs.map((r) => r.name)).map((n) => [`engine:${n}`, { xp: 9, rebirths: 0 }])) }),
  );
  const t = await startEngineOffice({ home, chat: true });
  t.office.onClientOpened(() => undefined);
  const rows = () => {
    t.office.recompute();
    const all = (t.last('messengerContacts') as { contacts: MessengerContact[] } | undefined)?.contacts ?? [];
    return Object.fromEntries(all.map((c) => [c.name, c]));
  };
  await vi.waitFor(() => expect(Object.keys(rows()).length).toBeGreaterThanOrEqual(recs.length), WAIT);
  const pane = async (name: string) => {
    const agentId = rows()[name].agentId;
    const sent: Array<Record<string, unknown>> = [];
    t.office.onClientMessage({ type: 'chatHistory', agentId, requestId: 'h' }, (m) => sent.push(m as Record<string, unknown>), true);
    await vi.waitFor(() => expect(sent.some((m) => m.type === 'chatHistoryResult')).toBe(true), WAIT);
    return (sent.find((m) => m.type === 'chatHistoryResult') as { items: Array<{ text: string }> }).items.map((i) => i.text);
  };
  return { ...t, home, dir, rows, pane };
}
const renew = (home: string, terms: unknown[]) => write(renewHistoryPath(home), JSON.stringify({ v: RENEW_HISTORY_VERSION, terms }));

describe('T-229: whose conversation', () => {
  it('a Worker and its Lead share a folder, both files gone, one conversation left: neither shows it', async () => {
    const t = await office((dir, home) => {
      write(transcriptPath(dir('app'), sid(5), home), talk('lead old', 1));
      return [
        { name: 'app', projectId: PID, leadAssignmentId: 'a_aaaaaaaaaa', folder: dir('app'), wantRunning: false, sessionId: sid(1) },
        { name: 'helper', projectId: PID, assignmentId: 'a_bbbbbbbbbb', role: 'worker', folder: dir('app'), wantRunning: false, sessionId: sid(2) },
      ] as Rec[];
    });
    const r = t.rows();
    for (const row of [r.app, r.helper]) {
      expect(row.historyGone).toBe(true); // "no messages left", never the other's words
      expect(row.preview).toBeUndefined();
    }
    expect(await t.pane('app')).toEqual([]);
    t.stop();
  }, 30_000);

  it('the Lead with a gone file never shows a conversation its Worker renewed from (renew-history names the Worker)', async () => {
    const t = await office((dir, home) => {
      const f = transcriptPath(dir('app'), sid(5), home);
      write(f, talk('helper old', 1));
      write(transcriptPath(dir('app'), sid(2), home), talk('helper now', 11));
      renew(home, [{ name: 'helper', sessionId: sid(5), next: sid(2), transcript: f, bytes: fs.statSync(f).size, endedAt: Date.parse(at(5)) }]);
      return [
        { name: 'app', projectId: PID, leadAssignmentId: 'a_aaaaaaaaaa', folder: dir('app'), wantRunning: false, sessionId: sid(1) },
        { name: 'helper', projectId: PID, assignmentId: 'a_bbbbbbbbbb', role: 'worker', folder: dir('app'), wantRunning: false, sessionId: sid(2) },
      ] as Rec[];
    });
    const r = t.rows();
    expect(r.app.preview).toBeUndefined();
    t.stop();
  }, 30_000);

  for (const provider of ['codex', 'opencode'])
    it(`a ${provider} Worker with a UUID session id shows no Claude conversation of the folder and is not marked`, async () => {
      const t = await office((dir, home) => {
        write(transcriptPath(dir('app'), sid(5), home), talk('lead old', 1));
        write(transcriptPath(dir('app'), sid(1), home), talk('lead now', 11));
        return [
          { name: 'app', projectId: PID, leadAssignmentId: 'a_aaaaaaaaaa', folder: dir('app'), wantRunning: false, sessionId: sid(1) },
          { name: 'helper', projectId: PID, assignmentId: 'a_bbbbbbbbbb', role: 'worker', folder: dir('app'), wantRunning: false, provider, sessionId: '019a0000-0000-7000-8000-000000000001' },
        ] as Rec[];
      });
      const r = t.rows();
      expect(r.helper.preview).toBeUndefined();
      expect(r.helper.historyGone).toBeUndefined();
      t.stop();
    }, 30_000);

  it('an inherited conversation is its heir\'s: the hop to it is not skipped', async () => {
    const t = await office((dir, home) => {
      const f = transcriptPath(dir('app'), sid(5), home);
      write(f, talk('inherited', 1));
      renew(home, [{ name: 'app', sessionId: sid(5), next: sid(1), transcript: f, bytes: fs.statSync(f).size, endedAt: Date.parse(at(5)) }]);
      write(
        path.join(configDirectory(home), 'name-history.json'),
        JSON.stringify({ v: 1, entries: [{ name: 'app', until: 2, as: '~a_old', gone: { folder: dir('app'), sessionId: sid(5), transcript: f, deleted: true, inherited: 'app' } }, { name: '~a_old', until: 3, as: 'app' }] }),
      );
      return [{ name: 'app', folder: dir('app'), wantRunning: false, sessionId: sid(1) }] as Rec[];
    });
    expect(t.rows().app.preview).toBe('inherited a');
    t.stop();
  }, 30_000);

  it('a removed agent\'s kept record without a sessionId still keeps its file out', async () => {
    const t = await office((dir, home) => {
      const f = transcriptPath(dir('app'), sid(6), home);
      write(f, talk('removed', 1));
      write(
        path.join(configDirectory(home), 'name-history.json'),
        JSON.stringify({ v: 1, entries: [{ name: 'other', until: 2, as: '~asg-other', gone: { folder: dir('app'), transcript: f } }] }),
      );
      return [{ name: 'app', folder: dir('app'), wantRunning: false, sessionId: sid(1) }] as Rec[];
    });
    expect(t.rows().app.preview).toBeUndefined();
    t.stop();
  }, 30_000);

  it('a conversation a removed agent renewed from is not shown (its kept record names the last one only)', async () => {
    const t = await office((dir, home) => {
      const f = transcriptPath(dir('app'), sid(6), home);
      write(f, talk('removed', 1));
      renew(home, [{ name: 'other', sessionId: sid(6), next: sid(7), transcript: f, bytes: fs.statSync(f).size, endedAt: Date.parse(at(5)) }]);
      write(
        path.join(configDirectory(home), 'name-history.json'),
        JSON.stringify({ v: 1, entries: [{ name: 'other', until: 2, as: '~asg-other', gone: { folder: dir('app'), sessionId: sid(7), transcript: transcriptPath(dir('app'), sid(7), home) } }] }),
      );
      return [{ name: 'app', folder: dir('app'), wantRunning: false, sessionId: sid(1) }] as Rec[];
    });
    expect(t.rows().app).toMatchObject({ historyGone: true });
    expect(t.rows().app.preview).toBeUndefined();
    t.stop();
  }, 30_000);

  it("a conversation once found in another folder and gone from there: its own folder is looked in, not that one", async () => {
    let elsewhere = '';
    const t = await office((dir, home) => {
      elsewhere = path.join(home, '.claude', 'projects', '-elsewhere');
      write(path.join(elsewhere, `${sid(1)}.jsonl`), talk('moved', 20));
      write(path.join(elsewhere, `${sid(8)}.jsonl`), talk('stranger', 10));
      write(transcriptPath(dir('app'), sid(5), home), talk('own old', 1));
      return [{ name: 'app', folder: dir('app'), wantRunning: false, sessionId: sid(1) }] as Rec[];
    });
    expect(t.rows().app.preview).toBe('moved a');
    fs.rmSync(path.join(elsewhere, `${sid(1)}.jsonl`));
    await vi.waitFor(() => expect(t.rows().app.preview).toBe('own old a'), WAIT);
    expect(await t.pane('app')).toEqual(['own old q', 'own old a']);
    t.stop();
  }, 30_000);

  it('two projects Claude encodes into one folder name do not show each other\'s past', async () => {
    const t = await office((dir, home) => {
      const f = transcriptPath(dir('my-app'), sid(5), home);
      write(f, talk('my-app old', 1));
      write(transcriptPath(dir('my-app'), sid(2), home), talk('my-app now', 11));
      renew(home, [{ name: 'dash', sessionId: sid(5), next: sid(2), transcript: f, bytes: fs.statSync(f).size, endedAt: Date.parse(at(5)) }]);
      return [
        { name: 'under', folder: dir('my_app'), wantRunning: false, sessionId: sid(1) },
        { name: 'dash', folder: dir('my-app'), wantRunning: false, sessionId: sid(2) },
      ] as Rec[];
    });
    expect(t.rows().under.preview).toBeUndefined();
    t.stop();
  }, 30_000);

  it('olderLeft: a hop rejected because its file went on is not taken by the folder guess', () => {
    const dir = fs.mkdtempSync(path.join(process.env.TMPDIR ?? '/tmp', 'agty-t229-'));
    const f = path.join(dir, 'a.jsonl');
    write(f, talk('swapped away', 1) + talk('someone else', 20));
    write(path.join(dir, 'b.jsonl'), talk('own', 3));
    try {
      leadHistoryHop.hop = () => ({ file: f, end: 10 });
      expect(path.basename(olderLeft(path.join(dir, 'gone.jsonl'), new Set()) ?? '')).toBe('b.jsonl');
    } finally {
      leadHistoryHop.hop = undefined;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a demoted Lead at rest does not hop into a later Lead\'s term', async () => {
    const t = await office((dir, home) => {
      const s2 = transcriptPath(dir('app'), sid(2), home);
      write(s2, talk('second lead', 10));
      write(
        leadHistoryPath(home),
        JSON.stringify({
          v: LEAD_HISTORY_VERSION,
          terms: [
            { projectId: PID, assignmentId: 'a_cccccccccc', sessionId: sid(1), transcript: transcriptPath(dir('app'), sid(1), home), bytes: 10, endedAt: Date.parse(at(5)) },
            { projectId: PID, assignmentId: 'a_dddddddddd', sessionId: sid(2), transcript: s2, bytes: fs.statSync(s2).size, endedAt: Date.parse(at(15)) },
          ],
        }),
      );
      write(transcriptPath(dir('app'), sid(3), home), talk('third lead', 20));
      return [
        { name: 'app', projectId: PID, leadAssignmentId: 'a_aaaaaaaaaa', folder: dir('app'), wantRunning: false, sessionId: sid(3) },
        { name: 'helper', projectId: PID, assignmentId: 'a_cccccccccc', role: 'worker', folder: dir('app'), wantRunning: false, sessionId: sid(1), resumeAsCopy: true },
      ] as Rec[];
    });
    expect(t.rows().helper.preview).toBeUndefined();
    t.stop();
  }, 30_000);

  it('a session run by hand in the folder is taken (documented ceiling), gone while it is listed live', async () => {
    const t = await office((dir, home) => {
      write(transcriptPath(dir('app'), sid(5), home), talk('own old', 1));
      return [{ name: 'app', folder: dir('app'), wantRunning: false, sessionId: sid(1) }] as Rec[];
    });
    expect(t.rows().app.preview).toBe('own old a');
    write(transcriptPath(t.dir('app'), sid(7), t.home), talk('by hand', 20));
    await vi.waitFor(() => expect(t.rows().app.preview).toBe('by hand a'), WAIT);
    // Claimed: listed by the office as a live session (world.agents) -> out of it again, no mtime change.
    const w = (t.office as unknown as { claudeData: { agents: unknown[]; rooms: unknown[] } | null });
    const base = (t.office as unknown as { world: { agents: Array<Record<string, unknown>> } }).world.agents[0];
    w.claudeData = { rooms: [], agents: [{ ...base, key: 'sid:hand', name: 'hand', sessionId: sid(7), bg: null, transcript: transcriptPath(t.dir('app'), sid(7), t.home) }] };
    await vi.waitFor(() => expect(t.rows().app.preview).toBe('own old a'), WAIT);
    t.stop();
  }, 30_000);
});

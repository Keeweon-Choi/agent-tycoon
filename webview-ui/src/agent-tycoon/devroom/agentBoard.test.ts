import { describe, expect, it } from 'vitest';

import type { EngineProject, RepoWorktree } from '../../../../core/src/messages.js';
import { type LeadState, leadState } from '../messenger/messengerStore.js';
import { bucketOf, inStateSince, projectAgents, resetStateSeen, stateSince, stateWordKey, waitsOnPerson } from './agentBoard.js';
import { chipOf } from './devroomState.js';

describe('the terminal board (DEVROOM-SUBVIEW)', () => {
  it('groups: waiting needs you, a turn is working, recent news is done, old news or off is idle', () => {
    const DONE = 30 * 60_000;
    expect(bucketOf('waiting', DONE * 9, DONE)).toBe('needs');
    expect(bucketOf('thinking', 0, DONE)).toBe('working');
    expect(bucketOf('resting', DONE - 1, DONE)).toBe('done');
    expect(bucketOf('resting', DONE, DONE)).toBe('idle');
    expect(bucketOf('off', 0, DONE)).toBe('idle');
  });

  it("the project's Lead first, then its Workers; nobody else's", () => {
    const p = (name: string, over: Partial<EngineProject> = {}) => ({ name, folder: '/', room: '', wantRunning: true, live: true, ...over }) as EngineProject;
    const engine = [p('w1', { role: 'worker', project: 'shop' }), p('other'), p('shop'), p('w2', { role: 'worker', project: 'other' })];
    expect(projectAgents('shop', engine).map((x) => x.name)).toEqual(['shop', 'w1']);
  });

  it('G14: the rail chip and the card read one state, where they used to disagree', () => {
    const wt = { task: 't1', path: '/w', branch: 'feat/t1', base: 'main', created: '2026-11-06T00:00:00Z', merged: false, ahead: 1, behind: 0 } as RepoWorktree;
    const DONE = 30 * 60_000;
    const both = (row: { state: string; busy: boolean | null }, status: 'working' | 'attention' | null, held = false) => {
      const state = leadState(row, status, held);
      return [chipOf({ wt, wait: null, state, notesSent: false }), bucketOf(state, DONE * 9, DONE)];
    };
    // The plan's case: a tool runs (the dot says working) while the row's busy flag is still false.
    // The rail read rowBusy(row) (false: 쉬는 중), the card leadState (일하는 중).
    expect(both({ state: 'running', busy: false }, 'working')).toEqual(['working', 'working']);
    expect(both({ state: 'running', busy: true }, null)).toEqual(['working', 'working']);
    expect(both({ state: 'running', busy: false }, null, true)).toEqual(['approve', 'needs']);
    expect(both({ state: 'running', busy: false }, null)).toEqual(['idle', 'idle']);
    // A permission the messenger shows as a card is a wait on both sides, before the dot turns.
    const card = { toolId: 'tu-1', tool: 'Bash' } as NonNullable<Parameters<typeof waitsOnPerson>[0]>['permission'];
    expect(both({ state: 'running', busy: true }, 'working', waitsOnPerson({ held: false, permission: card }))).toEqual(['approve', 'needs']);
    expect(waitsOnPerson(undefined)).toBe(false);
  });

  it('T-208: an agent that is off reads off on its card and on its worktree chip, not resting', () => {
    const wt = { task: 't1', path: '/w', branch: 'feat/t1', base: 'main', created: '2026-11-06T00:00:00Z', merged: false, ahead: 1, behind: 0, assignee: 'w1' } as RepoWorktree;
    // The strip still groups it with the resting ones, but its own word is the one the rows under it use.
    expect(stateWordKey('off', bucketOf('off', 0, 1))).toBe('messenger.state.off');
    expect(stateWordKey('resting', 'idle')).toBe('devroom.board.bucket.idle');
    expect(stateWordKey('waiting', 'needs')).toBe('devroom.board.bucket.needs');
    expect(chipOf({ wt, wait: null, state: 'off', notesSent: false })).toBe('off');
    // Nobody on the worktree is idle, not off; a live agent at rest is idle.
    expect(chipOf({ wt: { ...wt, assignee: undefined }, wait: null, state: 'off', notesSent: false })).toBe('idle');
    expect(chipOf({ wt, wait: null, state: 'resting', notesSent: false })).toBe('idle');
  });

  it("T-208: a duration is the daemon's time or a change the page watched, never a first sight", () => {
    resetStateSeen();
    const shown = (id: number, state: LeadState, now: number, lastAt?: number) => {
      const seen = inStateSince(id, state, now);
      return stateSince(state, lastAt, seen.watched ? seen.at : null);
    };
    // First sight while working: no time, and the same on the next look.
    expect(shown(1, 'working', 1_000)).toBeNull();
    expect(shown(1, 'working', 2_000)).toBeNull();
    // Resting to working, watched: the time of the change.
    expect(shown(2, 'resting', 1_000)).toBeNull();
    expect(shown(2, 'working', 5_000)).toBe(5_000);
    expect(shown(2, 'working', 9_000)).toBe(5_000);
    expect(shown(2, 'off', 12_000)).toBe(12_000);
    // A reload is a fresh module state: working again at first sight has no time.
    resetStateSeen();
    expect(shown(2, 'working', 20_000)).toBeNull();
    // Resting keeps the recorded time, even at first sight; it wins over a watched change.
    expect(shown(3, 'resting', 1_000, 700)).toBe(700);
    expect(shown(3, 'working', 2_000, 700)).toBe(2_000);
    expect(shown(3, 'resting', 3_000, 2_500)).toBe(2_500);
    expect(shown(4, 'resting', 1_000, undefined)).toBeNull();
  });
});

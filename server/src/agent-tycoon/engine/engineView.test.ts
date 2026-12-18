/**
 * T-350: the engine project's `down` (why an agent is down, as codes the 켜짐·복구 lines turn into
 * plain words): a resting agent is not stopped; the watch's give-up and a missing program are.
 */
import { describe, expect, it } from 'vitest';

import { koText } from '../../../../core/src/agent-tycoon/serverText.js';
import type { AgentProvider } from './agents/types.js';
import { cannotDown, engineState, gaveDown, type StateCtx } from './engineView.js';
import type { ProjectRecord } from './registry.js';
import type { Live } from './sessionMatch.js';

const record = (name: string, o: Partial<ProjectRecord> = {}): ProjectRecord => ({
  projectId: `id-${name}`,
  name,
  folder: `/w/${name}`,
  wantRunning: true,
  ...o,
});

function state(
  projects: ProjectRecord[],
  o: {
    live?: string[];
    gave?: Record<string, string>;
    ready?: string | null;
    noAgent?: string[];
  } = {},
) {
  const agent = { id: 'claude', ready: () => o.ready ?? null } as unknown as AgentProvider;
  const ctx: StateCtx = {
    projects,
    file: '/r.json',
    broken: null,
    daemonWarnings: [],
    swapUnfinished: '',
    agentChoices: { discover: () => ({}) } as unknown as StateCtx['agentChoices'],
    holder: (p) =>
      o.live?.includes(p.name) ? ({ sessionId: 's', kind: 'background' } as unknown as Live) : null,
    projectOf: () => null,
    gaveUp: (name) => o.gave?.[name],
    agentOf: (p) => (o.noAgent?.includes(p.name) ? undefined : agent),
    agents: () => [],
    unknownProvider: (id) => koText('agent_unknown_start', { id }),
    untrusted: new Set(),
    trusting: new Set(),
    moveAllRun: null,
    restartWait: () => undefined,
    restartWaitMin: 30,
  };
  return Object.fromEntries(engineState(ctx).projects.map((p) => [p.name, p]));
}

describe('why an agent is down (T-350)', () => {
  it('on, resting and turned off have no down; resting keeps its idleRetired', () => {
    const s = state(
      [record('on'), record('rest', { idleRetired: true }), record('off', { wantRunning: false })],
      {
        live: ['on'],
      },
    );
    expect(s.on.down).toBeUndefined();
    expect(s.rest).toMatchObject({ idleRetired: true });
    expect(s.rest.down).toBeUndefined();
    expect(s.off.down).toBeUndefined();
  });

  it('gave: a crash loop and a day cap carry their count, a start error its reason only; downNote stays', () => {
    const s = state([record('loop'), record('day'), record('err')], {
      gave: {
        loop: koText('stopped_n_times', { count: 3 }),
        day: koText('stopped_n_per_day', { count: 7 }),
        err: 'spawn claude ENOENT',
      },
    });
    expect(s.loop.down).toEqual({ kind: 'gave', reason: 'crash_loop', count: 3 });
    expect(s.day.down).toEqual({ kind: 'gave', reason: 'day_cap', count: 7 });
    expect(s.err.down).toEqual({ kind: 'gave', reason: 'start_error' });
    expect(s.err.downNote).toBe(koText('down_gave_up', { why: 'spawn claude ENOENT' }));
  });

  it('cannot: the missing program by its code and name; a provider this build lacks; anything else is other', () => {
    expect(state([record('a')], { ready: koText('codex_missing') }).a.down).toEqual({
      kind: 'cannot',
      reason: 'codex_missing',
      cli: 'codex',
    });
    expect(state([record('a')], { ready: koText('claude_missing') }).a.down).toMatchObject({
      cli: 'claude',
    });
    expect(cannotDown(koText('acp_missing', { name: 'Gemini' }))).toEqual({
      kind: 'cannot',
      reason: 'acp_missing',
      cli: 'Gemini',
    });
    expect(state([record('a', { provider: 'nope' })], { noAgent: ['a'] }).a.down).toEqual({
      kind: 'cannot',
      reason: 'agent_unknown_start',
    });
    expect(cannotDown('something new')).toEqual({ kind: 'cannot', reason: 'other' });
  });

  it('a long raw start error is a start error, not scanned against every text', () => {
    expect(gaveDown(`${koText('stopped_n_times', { count: 3 })} ${'x'.repeat(5000)}`)).toEqual({
      kind: 'gave',
      reason: 'start_error',
    });
  });
});

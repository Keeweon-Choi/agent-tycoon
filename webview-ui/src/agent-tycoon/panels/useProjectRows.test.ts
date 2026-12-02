import { beforeEach, describe, expect, it } from 'vitest';

import type { EngineProject, OfficeOrchestrator, OfficeSnapshot } from '../../../../core/src/messages.js';
import { setLanguage } from '../../i18n/index.js';
import type { ToolActivity } from '../../office/types.js';
import { PLAIN_CONTEXT } from '../ez/activity.js';
import { officeRows } from './useProjectRows.js';

beforeEach(() => setLanguage('ko'));

const orch = (name: string, agentId: number, over: Partial<OfficeOrchestrator> = {}): OfficeOrchestrator => ({
  name,
  dir: `/work/${name}`,
  tab: 'room',
  order: agentId,
  state: 'running',
  busy: false,
  remoteControl: { on: false, url: null },
  compactions: 0,
  alive: true,
  agentId,
  ...over,
});

const office: OfficeSnapshot = {
  type: 'officeSnapshot',
  readOnly: false,
  tabs: [{ name: 'room', kind: 'orch', order: 1 }],
  orchestrators: [orch('alpha', 1), orch('beta', 2), orch('beta-w', 3), orch('gamma', 4, { state: 'off' })],
};
const engine = [{ name: 'beta-w', role: 'worker', project: 'beta' }] as EngineProject[];
const bash: ToolActivity = { toolId: 'b', status: 'Bash: npm test', toolName: 'Bash', done: false };

describe('T-213 officeRows: the rows the summary and the project tab share', () => {
  it('reads each agent with its live tools and waits; a Worker counts for its Lead; Workers get no row', () => {
    const { members, live, rows } = officeRows({
      office,
      engine,
      agentTools: { 2: [bash] },
      reasons: { 1: 'question', 3: 'permission' },
      ctx: PLAIN_CONTEXT,
      runs: [],
      jobs: [],
      codex: [],
      tasks: [],
      contacts: [{ name: 'gamma', lastAt: 1_000 }],
      now: 2_000,
    });
    expect(members.find((m) => m.name === 'beta')?.state).toBe('working');
    expect(live).toEqual([]);
    // The waited-for first (permission and question alike), then the working, the resting, the off.
    expect(rows.map((r) => `${r.name}:${r.state}`)).toEqual(['alpha:question', 'beta:permission', 'gamma:off']);
    expect(rows.find((r) => r.name === 'gamma')?.lastAt).toBe(1_000);
  });

  it('without the live tools a busy Lead does not read as working from them', () => {
    const { members } = officeRows({ office, engine, agentTools: {}, reasons: {}, ctx: PLAIN_CONTEXT, runs: [], jobs: [], codex: [], tasks: [], contacts: [], now: 0 });
    expect(members.find((m) => m.name === 'beta')?.state).toBe('idle');
  });
});

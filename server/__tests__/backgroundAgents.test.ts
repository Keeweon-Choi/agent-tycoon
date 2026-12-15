import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { StateAdapter } from '../../core/src/adapter.js';
import { LevelStore } from '../src/agent-tycoon/levels.js';
import { liveBackgroundAgents } from '../src/agent-tycoon/office/backgroundAgents.js';
import { RosterStore } from '../src/agent-tycoon/roster.js';
import { TempStaff } from '../src/agent-tycoon/tempStaff.js';
import { AgentRuntime } from '../src/agentRuntime.js';
import { AgentStateStore } from '../src/agentStateStore.js';
import {
  BACKGROUND_RECOVERY_FRESH_MS,
  BACKGROUND_RECOVERY_OPEN_TOOL_MAX_MS,
  BACKGROUND_WAITING_MAX_MS,
} from '../src/constants.js';
import {
  recoverBackgroundAgents,
  scanForBackgroundAgentFiles,
  setHookProvider as setFileWatcherHookProvider,
  setSubagentWatch,
  setTeamProvider,
  startFileWatching,
} from '../src/fileWatcher.js';
import { claudeProvider } from '../src/providers/hook/claude/claude.js';
import { claudeTeamProvider } from '../src/providers/hook/claude/claudeTeamProvider.js';
import { SubagentWatch } from '../src/subagentWatch.js';
import {
  newSpawnMarks,
  processTranscriptLine,
  setBackgroundAgentCompletedCallback,
  setBackgroundAgentDetectedCallback,
  setHookProvider,
} from '../src/transcriptParser.js';
import type { AgentState } from '../src/types.js';

const LEAD_SESSION = 'lead-session-1';
const SPAWN_TOOL_ID = 'toolu_01LMvN98KN4sn1fmvftm7vhk';
const SUB_TOOL_ID = 'toolu_sub_01';

function createLeadAgent(projectDir: string): AgentState {
  return {
    id: 1,
    sessionId: LEAD_SESSION,
    isExternal: false,
    projectDir,
    jsonlFile: path.join(projectDir, `${LEAD_SESSION}.jsonl`),
    fileOffset: 0,
    lineBuffer: '',
    activeToolIds: new Set(),
    activeToolStatuses: new Map(),
    activeToolNames: new Map(),
    activeToolDescs: new Map(),
    subagentTools: new Map(),
    activeSubagentToolIds: new Map(),
    activeSubagentToolNames: new Map(),
    backgroundAgentToolIds: new Set(),
    isWaiting: false,
    permissionSent: false,
    hadToolsInTurn: false,
    lastDataAt: 0,
    linesProcessed: 0,
    hookDelivered: false,
    contextTokens: 0,
    maxContextTokens: 200_000,
  } as AgentState;
}

/** Records shaped like the background-agent flow (Claude 2.1.x, teams OFF):
 *  unflagged Agent tool_use, "Async agent launched" result, queue-operation
 *  completion. */
function agentSpawnRecord(): string {
  return JSON.stringify({
    type: 'assistant',
    message: {
      content: [
        {
          type: 'tool_use',
          id: SPAWN_TOOL_ID,
          name: 'Agent',
          input: { description: 'Say hello', subagent_type: 'general-purpose' },
        },
      ],
    },
  });
}

function namedAgentSpawnRecord(): string {
  return JSON.stringify({
    type: 'assistant',
    message: {
      content: [
        {
          type: 'tool_use',
          id: SPAWN_TOOL_ID,
          name: 'Agent',
          input: {
            description: 'ghost writer probe',
            name: 'ghost-writer',
            subagent_type: 'general-purpose',
          },
        },
      ],
    },
  });
}

function asyncLaunchResultRecord(): string {
  return JSON.stringify({
    type: 'user',
    message: {
      content: [
        {
          type: 'tool_result',
          tool_use_id: SPAWN_TOOL_ID,
          content: [
            {
              type: 'text',
              text: 'Async agent launched successfully. (This tool result is internal metadata.)\nagentId: a4cb86c99458dbe55 (internal)',
            },
          ],
        },
      ],
    },
  });
}

function queueOpCompletionRecord(): string {
  return JSON.stringify({
    type: 'queue-operation',
    operation: 'enqueue',
    content: `<task-notification> <task-id>a4cb86c99458dbe55</task-id> <tool-use-id>${SPAWN_TOOL_ID}</tool-use-id> <output>done</output>`,
  });
}

/** Lines for the SPAWN's OWN transcript (watched by the shadow store). */
function subToolUseLine(): string {
  return JSON.stringify({
    type: 'assistant',
    message: {
      content: [
        { type: 'tool_use', id: SUB_TOOL_ID, name: 'Read', input: { file_path: '/tmp/x.ts' } },
      ],
    },
  });
}

function subToolResultLine(): string {
  return JSON.stringify({
    type: 'user',
    message: { content: [{ type: 'tool_result', tool_use_id: SUB_TOOL_ID, content: 'ok' }] },
  });
}

function subTurnDurationLine(): string {
  return JSON.stringify({ type: 'system', subtype: 'turn_duration' });
}

/** A finished sidecar's nested background spawn, either still waiting or ended. */
function nestedBackgroundLines(ended = false): string[] {
  const nestedToolId = 'toolu_nested';
  const nestedTaskId = 'nested-task';
  return [
    JSON.stringify({
      type: 'user',
      message: {
        content: [
          {
            type: 'tool_result',
            tool_use_id: nestedToolId,
            content: `Async agent launched successfully.\nagentId: ${nestedTaskId}`,
          },
        ],
      },
    }),
    JSON.stringify({
      type: 'queue-operation',
      operation: 'enqueue',
      content: ended
        ? `<task-notification><task-id>${nestedTaskId}</task-id><tool-use-id>${nestedToolId}</tool-use-id><output>done</output></task-notification>`
        : `<task-notification><task-id>${nestedTaskId}</task-id><tool-use-id>${nestedToolId}</tool-use-id><summary>Agent "nested" is waiting on its own background work</summary></task-notification>`,
    }),
  ];
}

describe('background spawns (teams OFF) classified by sidecar name', () => {
  let tmpRoot: string;
  let agents: AgentStateStore;
  let watch: SubagentWatch;
  let lead: AgentState;
  let messages: Array<Record<string, unknown>>;
  let completed: Array<{ leadId: number; toolUseId: string }>;
  const waitingTimers = new Map<number, ReturnType<typeof setTimeout>>();
  const permissionTimers = new Map<number, ReturnType<typeof setTimeout>>();
  const pollingTimers = new Map<number, ReturnType<typeof setInterval>>();
  const fileWatchers = new Map<number, fs.FSWatcher>();

  /** Mirrors the agentRuntime wiring for the two transcriptParser callbacks. */
  function wireCallbacks() {
    setBackgroundAgentDetectedCallback((leadId) => {
      recoverBackgroundAgents(leadId, agents);
      scanForBackgroundAgentFiles(
        leadId,
        agents,
        { current: 100 },
        fileWatchers,
        pollingTimers,
        waitingTimers,
        permissionTimers,
        () => {},
        undefined,
      );
    });
    setBackgroundAgentCompletedCallback((leadId, toolUseId) => {
      completed.push({ leadId, toolUseId });
      for (const [id, a] of agents) {
        if (a.leadAgentId === leadId && a.spawnToolUseId === toolUseId) {
          agents.delete(id);
          break;
        }
      }
      watch.removeBySpawn(leadId, toolUseId);
    });
  }

  function seedSidecar(opts?: {
    name?: string;
    transcriptLines?: string[];
    finished?: boolean;
    session?: string;
    taskId?: string;
    toolUseId?: string;
  }): string {
    const subagentsDir = path.join(tmpRoot, opts?.session ?? LEAD_SESSION, 'subagents');
    fs.mkdirSync(subagentsDir, { recursive: true });
    const taskId = opts?.taskId ?? 'a4cb86c99458dbe55';
    const jsonlPath = path.join(subagentsDir, `agent-${taskId}.jsonl`);
    const lines = opts?.transcriptLines ?? [];
    fs.writeFileSync(jsonlPath, lines.length > 0 ? lines.join('\n') + '\n' : '');
    fs.writeFileSync(
      path.join(subagentsDir, `agent-${taskId}.meta.json`),
      JSON.stringify({
        agentType: 'general-purpose',
        description: 'Say hello',
        toolUseId: opts?.toolUseId ?? SPAWN_TOOL_ID,
        spawnDepth: 1,
        ...(opts?.name ? { name: opts.name } : {}),
        ...(opts?.finished ? { finished: true } : {}),
      }),
    );
    return jsonlPath;
  }

  function spawnAndLaunch(): void {
    processTranscriptLine(1, agentSpawnRecord(), agents, waitingTimers, permissionTimers);
    processTranscriptLine(1, asyncLaunchResultRecord(), agents, waitingTimers, permissionTimers);
  }

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-tycoon-bg-'));
    setHookProvider(claudeProvider);
    setFileWatcherHookProvider(claudeProvider);
    setTeamProvider(claudeTeamProvider);
    agents = new AgentStateStore();
    watch = new SubagentWatch(agents);
    setSubagentWatch(watch);
    lead = createLeadAgent(tmpRoot);
    agents.set(1, lead);
    messages = [];
    completed = [];
    agents.on('broadcast', (m) => messages.push(m as Record<string, unknown>));
    wireCallbacks();
  });

  afterEach(() => {
    setBackgroundAgentDetectedCallback(() => {});
    setBackgroundAgentCompletedCallback(() => {});
    watch.dispose();
    setSubagentWatch(null);
    for (const t of pollingTimers.values()) clearInterval(t);
    pollingTimers.clear();
    vi.useRealTimers();
    vi.restoreAllMocks();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  // ── Unnamed spawn = Sub-agent (shadow-watched) ──────────────────────

  it('flags a NAMED spawn as isTeammateSpawn so the webview never creates a Subtask ghost', () => {
    processTranscriptLine(1, namedAgentSpawnRecord(), agents, waitingTimers, permissionTimers);

    const start = messages.find((m) => m.type === 'agentToolStart' && m.toolId === SPAWN_TOOL_ID);
    expect(start).toBeDefined();
    expect(start!.isTeammateSpawn).toBe(true);

    // The async re-broadcast and the turn-end re-send must carry the flag too
    // (a turn can end before the teammate character is discovered).
    processTranscriptLine(1, asyncLaunchResultRecord(), agents, waitingTimers, permissionTimers);
    messages.length = 0;
    processTranscriptLine(
      1,
      JSON.stringify({ type: 'system', subtype: 'turn_duration' }),
      agents,
      waitingTimers,
      permissionTimers,
    );
    for (const m of messages) {
      if (m.type === 'agentToolStart' && m.toolId === SPAWN_TOOL_ID) {
        expect(m.isTeammateSpawn).toBe(true);
      }
    }
  });

  it('does not flag an unnamed spawn as isTeammateSpawn', () => {
    processTranscriptLine(1, agentSpawnRecord(), agents, waitingTimers, permissionTimers);
    const start = messages.find((m) => m.type === 'agentToolStart' && m.toolId === SPAWN_TOOL_ID);
    expect(start).toBeDefined();
    expect(start!.isTeammateSpawn).toBeUndefined();
  });

  it('re-broadcasts the spawn tool flagged runInBackground when the async result lands', () => {
    // The tool_use input OMITS run_in_background on current harnesses, so the
    // original agentToolStart went out unflagged. Without the flagged
    // re-broadcast, the webview removes the Subtask at the first turn-end
    // clear and recreates it at a new tile (the teleport bug).
    seedSidecar();
    spawnAndLaunch();

    const flagged = messages.find(
      (m) =>
        m.type === 'agentToolStart' && m.toolId === SPAWN_TOOL_ID && m.runInBackground === true,
    );
    expect(flagged).toBeDefined();
    expect(flagged!.toolName).toBe('Agent');
  });

  it('watches an unnamed spawn in the shadow store instead of creating a character', () => {
    const jsonlPath = seedSidecar();
    spawnAndLaunch();

    expect(lead.backgroundAgentToolIds.has(SPAWN_TOOL_ID)).toBe(true);
    // No main-store child, so no agentCreated fires and nothing is persisted.
    expect([...agents.values()].some((a) => a.leadAgentId === 1)).toBe(false);
    // The transient Subtask sub-character must LIVE: no ghost-kill.
    expect(
      messages.some((m) => m.type === 'subagentClear' && m.parentToolId === SPAWN_TOOL_ID),
    ).toBe(false);
    expect(watch.isWatching(jsonlPath)).toBe(true);
  });

  it('translates the watched transcript into subagent* messages keyed to the spawn tool', () => {
    vi.useFakeTimers();
    seedSidecar({ transcriptLines: [subToolUseLine(), subToolResultLine()] });
    spawnAndLaunch();

    const start = messages.find((m) => m.type === 'subagentToolStart');
    expect(start).toBeDefined();
    expect(start!.id).toBe(1);
    expect(start!.parentToolId).toBe(SPAWN_TOOL_ID);
    expect(start!.toolId).toBe(SUB_TOOL_ID);
    expect(start!.status).toContain('x.ts');

    // Per-tool dones are DEFERRED to the sub's turn end: emitting them as they
    // happened made the sub-character flap between typing and idle on every
    // tool boundary.
    vi.advanceTimersByTime(400);
    expect(messages.some((m) => m.type === 'subagentToolDone')).toBe(false);

    // Nothing leaks through untranslated: the shadow agent's own lifecycle
    // messages must not reach the webview with a shadow id.
    expect(messages.some((m) => (m.id as number) >= 1_000_000)).toBe(false);
  });

  it('marks sub tools done when the watched transcript ends its turn cleanly', () => {
    // tool_result BEFORE turn_duration: nothing left to clear at turn end, so
    // the done batch must ride the agentStatus:waiting broadcast instead.
    seedSidecar({
      transcriptLines: [subToolUseLine(), subToolResultLine(), subTurnDurationLine()],
    });
    spawnAndLaunch();

    const done = messages.find((m) => m.type === 'subagentToolDone' && m.toolId === SUB_TOOL_ID);
    expect(done).toBeDefined();
    expect(done!.id).toBe(1);
    expect(done!.parentToolId).toBe(SPAWN_TOOL_ID);
  });

  it('synthesizes subagentToolDone for live tools when the watched transcript hits turn end', () => {
    seedSidecar({ transcriptLines: [subToolUseLine(), subTurnDurationLine()] });
    spawnAndLaunch();

    // No tool_result arrived; turn_duration (-> agentToolsClear on the shadow
    // agent) must still resolve the started tool so the sub-character idles.
    const done = messages.find((m) => m.type === 'subagentToolDone' && m.toolId === SUB_TOOL_ID);
    expect(done).toBeDefined();
    expect(done!.id).toBe(1);
    expect(done!.parentToolId).toBe(SPAWN_TOOL_ID);
  });

  it('re-sends a watched spawn tool with toolName + runInBackground at turn end', () => {
    // The Subtask sub-character is the spawn's only representation and MUST be
    // recreatable after the turn-end agentToolsClear.
    seedSidecar();
    spawnAndLaunch();
    processTranscriptLine(
      1,
      JSON.stringify({
        type: 'assistant',
        message: {
          content: [{ type: 'tool_use', id: 'toolu_fg', name: 'Bash', input: { command: 'ls' } }],
        },
      }),
      agents,
      waitingTimers,
      permissionTimers,
    );
    messages.length = 0;
    processTranscriptLine(
      1,
      JSON.stringify({ type: 'system', subtype: 'turn_duration' }),
      agents,
      waitingTimers,
      permissionTimers,
    );
    const resent = messages.find((m) => m.type === 'agentToolStart' && m.toolId === SPAWN_TOOL_ID);
    expect(resent).toBeDefined();
    expect(resent!.toolName).toBe('Agent');
    expect(resent!.runInBackground).toBe(true);
  });

  it('re-sends a watched spawn tool when a new user prompt clears activity (heuristic path)', () => {
    // clearAgentActivity used to re-send background tools WITHOUT toolName/
    // runInBackground -- the webview then failed to recreate the Subtask and
    // the sub-character despawned on the next user prompt.
    seedSidecar();
    spawnAndLaunch();
    messages.length = 0;
    processTranscriptLine(
      1,
      JSON.stringify({ type: 'user', message: { content: 'now do something else' } }),
      agents,
      waitingTimers,
      permissionTimers,
    );
    const resent = messages.find((m) => m.type === 'agentToolStart' && m.toolId === SPAWN_TOOL_ID);
    expect(resent).toBeDefined();
    expect(resent!.toolName).toBe('Agent');
    expect(resent!.runInBackground).toBe(true);
  });

  it('stops the shadow watch when the completion queue-operation lands', () => {
    const jsonlPath = seedSidecar();
    spawnAndLaunch();
    expect(watch.isWatching(jsonlPath)).toBe(true);

    processTranscriptLine(1, queueOpCompletionRecord(), agents, waitingTimers, permissionTimers);

    expect(completed).toEqual([{ leadId: 1, toolUseId: SPAWN_TOOL_ID }]);
    expect(watch.isWatching(jsonlPath)).toBe(false);
    expect(lead.backgroundAgentToolIds.size).toBe(0);
  });

  it('does not double-watch on a re-scan', () => {
    seedSidecar();
    spawnAndLaunch();
    expect(watch.store.size).toBe(1);

    scanForBackgroundAgentFiles(
      1,
      agents,
      { current: 200 },
      fileWatchers,
      pollingTimers,
      waitingTimers,
      permissionTimers,
      () => {},
      undefined,
    );

    expect(watch.store.size).toBe(1);
    expect([...agents.values()].some((a) => a.leadAgentId === 1)).toBe(false);
  });

  // ── Foreground spawns (open Agent tool, no async result) ───────────

  function foregroundResultRecord(): string {
    return JSON.stringify({
      type: 'user',
      message: {
        content: [
          { type: 'tool_result', tool_use_id: SPAWN_TOOL_ID, content: 'Here is my report.' },
        ],
      },
    });
  }

  it('watches a foreground spawn sidecar while its tool is open, even when named', () => {
    // Foreground spawns are within-turn work whatever the sidecar says: they
    // are watched for live activity, never seated as teammates.
    const jsonlPath = seedSidecar({ name: 'ghost-writer' });
    processTranscriptLine(1, agentSpawnRecord(), agents, waitingTimers, permissionTimers);
    // No async launch result: the tool is a live FOREGROUND spawn.
    scanForBackgroundAgentFiles(
      1,
      agents,
      { current: 300 },
      fileWatchers,
      pollingTimers,
      waitingTimers,
      permissionTimers,
      () => {},
      undefined,
    );

    expect(watch.isWatching(jsonlPath)).toBe(true);
    expect([...agents.values()].some((a) => a.leadAgentId === 1)).toBe(false);
  });

  it('stops the foreground watch when the spawn tool completes', () => {
    const jsonlPath = seedSidecar();
    processTranscriptLine(1, agentSpawnRecord(), agents, waitingTimers, permissionTimers);
    scanForBackgroundAgentFiles(
      1,
      agents,
      { current: 300 },
      fileWatchers,
      pollingTimers,
      waitingTimers,
      permissionTimers,
      () => {},
      undefined,
    );
    expect(watch.isWatching(jsonlPath)).toBe(true);

    processTranscriptLine(1, foregroundResultRecord(), agents, waitingTimers, permissionTimers);

    expect(watch.isWatching(jsonlPath)).toBe(false);
    expect(
      messages.some((m) => m.type === 'subagentClear' && m.parentToolId === SPAWN_TOOL_ID),
    ).toBe(true);
  });

  // ── Named spawn = Teammate ──────────────────────────────────────────

  it('creates a teammate named from the sidecar name and badges the lead', () => {
    const jsonlPath = seedSidecar({ name: 'ghost-writer' });
    spawnAndLaunch();

    const teammate = [...agents.values()].find((a) => a.leadAgentId === 1);
    expect(teammate).toBeDefined();
    // The sidecar `name` wins over description/agentType.
    expect(teammate!.agentName).toBe('ghost-writer');
    expect(teammate!.spawnToolUseId).toBe(SPAWN_TOOL_ID);
    expect(teammate!.jsonlFile).toBe(jsonlPath);
    // Derived team: NO teamName (config polling must stay away), but the
    // spawner becomes a Lead.
    expect(teammate!.teamName).toBeUndefined();
    expect(lead.isTeamLead).toBe(true);
    expect(
      messages.some((m) => m.type === 'agentTeamInfo' && m.id === 1 && m.isTeamLead === true),
    ).toBe(true);
    // The transient Subtask sub-character is superseded by the real character.
    expect(
      messages.some((m) => m.type === 'subagentClear' && m.parentToolId === SPAWN_TOOL_ID),
    ).toBe(true);
    expect(watch.isWatching(jsonlPath)).toBe(false);
  });

  it('does not create a second teammate when the sidecar path is spelled differently', () => {
    // Windows only: the same transcript reaches the runtime spelled two ways
    // (hooks carry Claude's `process.cwd()` casing, scanners build from
    // Uri.fsPath's lowercased drive letter). An exact-string already-tracked
    // check missed and adopted the same background agent twice.
    const platformSpy = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
    try {
      const jsonlPath = seedSidecar({ name: 'ghost-writer' });
      spawnAndLaunch();
      const teammates = [...agents.values()].filter((a) => a.leadAgentId === 1);
      expect(teammates).toHaveLength(1);

      // Re-scan with the agent's path stored under the other spelling.
      teammates[0].jsonlFile = jsonlPath.toUpperCase();
      scanForBackgroundAgentFiles(
        1,
        agents,
        { current: 200 },
        fileWatchers,
        pollingTimers,
        waitingTimers,
        permissionTimers,
        () => {},
        undefined,
      );

      expect([...agents.values()].filter((a) => a.leadAgentId === 1)).toHaveLength(1);
    } finally {
      platformSpy.mockRestore();
    }
  });

  it('does not re-send the spawn tool at turn end for a named teammate (no ghost Subtask)', () => {
    seedSidecar({ name: 'ghost-writer' });
    spawnAndLaunch();
    // Add a foreground tool so the turn_duration cleanup branch runs.
    processTranscriptLine(
      1,
      JSON.stringify({
        type: 'assistant',
        message: {
          content: [{ type: 'tool_use', id: 'toolu_fg', name: 'Bash', input: { command: 'ls' } }],
        },
      }),
      agents,
      waitingTimers,
      permissionTimers,
    );
    messages.length = 0;
    processTranscriptLine(
      1,
      JSON.stringify({ type: 'system', subtype: 'turn_duration' }),
      agents,
      waitingTimers,
      permissionTimers,
    );
    expect(messages.some((m) => m.type === 'agentToolStart' && m.toolId === SPAWN_TOOL_ID)).toBe(
      false,
    );
  });

  it('does not re-send the spawn tool on a new user prompt once a teammate exists', () => {
    seedSidecar({ name: 'ghost-writer' });
    spawnAndLaunch();
    messages.length = 0;
    processTranscriptLine(
      1,
      JSON.stringify({ type: 'user', message: { content: 'now do something else' } }),
      agents,
      waitingTimers,
      permissionTimers,
    );
    expect(messages.some((m) => m.type === 'agentToolStart' && m.toolId === SPAWN_TOOL_ID)).toBe(
      false,
    );
  });

  it('removes the teammate when the completion queue-operation lands', () => {
    seedSidecar({ name: 'ghost-writer' });
    spawnAndLaunch();
    expect([...agents.values()].some((a) => a.leadAgentId === 1)).toBe(true);

    processTranscriptLine(1, queueOpCompletionRecord(), agents, waitingTimers, permissionTimers);

    expect(completed).toEqual([{ leadId: 1, toolUseId: SPAWN_TOOL_ID }]);
    expect([...agents.values()].some((a) => a.leadAgentId === 1)).toBe(false);
    expect(lead.backgroundAgentToolIds.size).toBe(0);
  });

  // ── Recovery: spawns this process never saw launch ──────────────────

  /** The lead watched from mid-session (daemon restart, adoption): its
   *  transcript's spawn records are behind the end-of-file offset. */
  function watchLeadFromEof(): void {
    fs.writeFileSync(lead.jsonlFile, agentSpawnRecord() + '\n' + asyncLaunchResultRecord() + '\n');
    lead.fileOffset = fs.statSync(lead.jsonlFile).size;
    startFileWatching(
      1,
      lead.jsonlFile,
      agents,
      fileWatchers,
      pollingTimers,
      waitingTimers,
      permissionTimers,
    );
  }

  function age(file: string, ms: number): void {
    const t = new Date(Date.now() - ms);
    fs.utimesSync(file, t, t);
  }

  it('recovers a running spawn after a restart and shows its live activity', () => {
    const jsonlPath = seedSidecar({ transcriptLines: [subToolUseLine()] });
    watchLeadFromEof();

    expect(lead.backgroundAgentToolIds.has(SPAWN_TOOL_ID)).toBe(true);
    expect(watch.isWatching(jsonlPath)).toBe(true);
    const start = messages.find(
      (m) =>
        m.type === 'agentToolStart' && m.toolId === SPAWN_TOOL_ID && m.runInBackground === true,
    );
    expect(start?.status).toBe('Subtask: Say hello');
    expect(start?.toolName).toBe('Agent');
    expect(
      messages.some((m) => m.type === 'subagentToolStart' && m.parentToolId === SPAWN_TOOL_ID),
    ).toBe(true);

    // The completion still lands on the lead and takes it away.
    processTranscriptLine(1, queueOpCompletionRecord(), agents, waitingTimers, permissionTimers);
    expect(watch.isWatching(jsonlPath)).toBe(false);
    expect(lead.backgroundAgentToolIds.size).toBe(0);
  });

  it('recovers a quiet spawn that has a tool call with no result yet', () => {
    const jsonlPath = seedSidecar({ transcriptLines: [subToolUseLine()] });
    age(jsonlPath, 12 * 60_000); // a long command: nothing written for 12 min
    watchLeadFromEof();
    expect(watch.isWatching(jsonlPath)).toBe(true);
  });

  it('T-277: does not recover a quiet spawn whose calls all have results, though a blob copies a tool_use after its result', () => {
    const use = JSON.parse(subToolUseLine()) as { message: unknown };
    const blob = JSON.stringify({
      type: 'api-request-blob',
      sessionId: 's',
      hash: 'h1',
      message: use.message,
    });
    const jsonlPath = seedSidecar({
      transcriptLines: [subToolUseLine(), subToolResultLine(), blob],
    });
    age(jsonlPath, (BACKGROUND_RECOVERY_FRESH_MS + BACKGROUND_RECOVERY_OPEN_TOOL_MAX_MS) / 2);
    expect(recoverBackgroundAgents(1, agents)).toBe(false);
    expect(lead.backgroundAgentToolIds.size).toBe(0);
  });

  it('recovers a finished spawn that is waiting on its own live background work', () => {
    const nestedToolId = 'toolu_nested';
    const nestedTaskId = 'nested-task';
    const nestedLaunch = JSON.stringify({
      type: 'user',
      message: {
        content: [
          {
            type: 'tool_result',
            tool_use_id: nestedToolId,
            content: `Async agent launched successfully.\nagentId: ${nestedTaskId}`,
          },
        ],
      },
    });
    const nestedWaiting = JSON.stringify({
      type: 'queue-operation',
      operation: 'enqueue',
      content: `<task-notification><task-id>${nestedTaskId}</task-id><tool-use-id>${nestedToolId}</tool-use-id><summary>Agent "nested" is waiting on its own background work</summary></task-notification>`,
    });
    const jsonlPath = seedSidecar({ transcriptLines: [nestedLaunch, nestedWaiting], finished: true });

    watchLeadFromEof();

    expect(lead.backgroundAgentToolIds.has(SPAWN_TOOL_ID)).toBe(true);
    expect(watch.isWatching(jsonlPath)).toBe(true);
  });

  it('does not recover a finished spawn whose waiting nested child has been quiet past the limit', () => {
    const jsonlPath = seedSidecar({ transcriptLines: nestedBackgroundLines(), finished: true });
    age(jsonlPath, BACKGROUND_WAITING_MAX_MS + 1);

    watchLeadFromEof();

    expect(lead.backgroundAgentToolIds.has(SPAWN_TOOL_ID)).toBe(false);
    expect(watch.isWatching(jsonlPath)).toBe(false);
  });

  it('does not recover a finished spawn whose nested child ended', () => {
    const jsonlPath = seedSidecar({ transcriptLines: nestedBackgroundLines(true), finished: true });

    watchLeadFromEof();

    expect(lead.backgroundAgentToolIds.has(SPAWN_TOOL_ID)).toBe(false);
    expect(watch.isWatching(jsonlPath)).toBe(false);
  });

  it('does not read stale finished sidecar transcripts during recovery', () => {
    for (let i = 0; i < 30; i++) {
      const jsonlPath = seedSidecar({
        taskId: `a4cb86c99458d${i.toString(16).padStart(3, '0')}`,
        toolUseId: `toolu_old_${i}`,
        transcriptLines: nestedBackgroundLines(),
        finished: true,
      });
      age(jsonlPath, BACKGROUND_WAITING_MAX_MS + 1);
    }

    expect(claudeTeamProvider.discoverTeammates(tmpRoot, LEAD_SESSION)).toHaveLength(30);
    expect(recoverBackgroundAgents(1, agents)).toBe(false);
  });

  it('shows a resumed spawn again (SendMessage, no new spawn tool_use)', () => {
    const jsonlPath = seedSidecar({ transcriptLines: [subToolUseLine(), subToolResultLine()] });
    spawnAndLaunch();
    processTranscriptLine(1, queueOpCompletionRecord(), agents, waitingTimers, permissionTimers);
    seedSidecar({ transcriptLines: [subToolUseLine(), subToolResultLine()], finished: true });
    expect(watch.isWatching(jsonlPath)).toBe(false);

    // Resume: Claude rewrites the sidecar without `finished`, the transcript runs on.
    seedSidecar({ transcriptLines: [subToolUseLine(), subToolResultLine(), subToolUseLine()] });
    messages.length = 0;
    const send = 'toolu_send_01';
    processTranscriptLine(
      1,
      JSON.stringify({
        type: 'assistant',
        message: {
          content: [{ type: 'tool_use', id: send, name: 'SendMessage', input: { to: 'a4cb' } }],
        },
      }),
      agents,
      waitingTimers,
      permissionTimers,
    );
    processTranscriptLine(
      1,
      JSON.stringify({
        type: 'user',
        message: {
          content: [
            {
              type: 'tool_result',
              tool_use_id: send,
              content: '{"success":true,"resumedAgentId":"a4cb86c99458dbe55"}',
            },
          ],
        },
      }),
      agents,
      waitingTimers,
      permissionTimers,
    );

    expect(watch.isWatching(jsonlPath)).toBe(true);
    expect(
      messages.some(
        (m) =>
          m.type === 'agentToolStart' && m.toolId === SPAWN_TOOL_ID && m.runInBackground === true,
      ),
    ).toBe(true);
  });

  /** Resume a finished spawn through SendMessage (the lead's records only). */
  function resumeViaSendMessage(send: string): void {
    processTranscriptLine(
      1,
      JSON.stringify({
        type: 'assistant',
        message: {
          content: [{ type: 'tool_use', id: send, name: 'SendMessage', input: { to: 'a4cb' } }],
        },
      }),
      agents,
      waitingTimers,
      permissionTimers,
    );
    processTranscriptLine(
      1,
      JSON.stringify({
        type: 'user',
        message: {
          content: [
            {
              type: 'tool_result',
              tool_use_id: send,
              content: '{"success":true,"resumedAgentId":"a4cb86c99458dbe55"}',
            },
          ],
        },
      }),
      agents,
      waitingTimers,
      permissionTimers,
    );
  }

  /** The completion Claude writes for a resumed run: the SendMessage call's id, the agent's task id. */
  function resumeCompletionRecord(send: string, taskId = 'a4cb86c99458dbe55'): string {
    return JSON.stringify({
      type: 'queue-operation',
      operation: 'enqueue',
      content: `<task-notification> <task-id>${taskId}</task-id> <tool-use-id>${send}</tool-use-id> <status>completed</status> </task-notification>`,
    });
  }

  it('ends a resumed spawn on its own completion (notified under the SendMessage id)', () => {
    const jsonlPath = seedSidecar({ transcriptLines: [subToolUseLine(), subToolResultLine()] });
    spawnAndLaunch();
    processTranscriptLine(1, queueOpCompletionRecord(), agents, waitingTimers, permissionTimers);
    seedSidecar({ transcriptLines: [subToolUseLine(), subToolResultLine(), subToolUseLine()] });
    resumeViaSendMessage('toolu_send_01');
    expect(watch.isWatching(jsonlPath)).toBe(true);
    messages.length = 0;

    // Negative control: another task's notification leaves it running.
    processTranscriptLine(
      1,
      resumeCompletionRecord('toolu_other', 'b0ther'),
      agents,
      waitingTimers,
      permissionTimers,
    );
    expect(watch.isWatching(jsonlPath)).toBe(true);
    expect(lead.backgroundAgentToolIds.has(SPAWN_TOOL_ID)).toBe(true);

    processTranscriptLine(
      1,
      resumeCompletionRecord('toolu_send_01'),
      agents,
      waitingTimers,
      permissionTimers,
    );
    expect(watch.isWatching(jsonlPath)).toBe(false);
    expect(lead.backgroundAgentToolIds.size).toBe(0);
    expect(
      messages.some((m) => m.type === 'subagentClear' && m.parentToolId === SPAWN_TOOL_ID),
    ).toBe(true);
  });

  describe('the notice rule (waiting, no tool use id, stopped, killed)', () => {
    const TASK = 'a4cb86c99458dbe55';
    /** A notice in the harness's real shape; the summaries are its English text. */
    function notice(status: string, toolId?: string, summary = 'Agent "Say hello" finished', taskId = TASK): string {
      const id = toolId ? `<tool-use-id>${toolId}</tool-use-id>\n` : '';
      return JSON.stringify({
        type: 'queue-operation',
        operation: 'enqueue',
        content: `<task-notification>\n<task-id>${taskId}</task-id>\n${id}<output-file>/tmp/x/${taskId}.output</output-file>\n<status>${status}</status>\n<summary>${summary}</summary>\n<note>x</note>\n<result>x</result>\n</task-notification>`,
      });
    }
    const waiting = (toolId?: string) =>
      notice('completed', toolId, 'Agent "Say hello" is waiting on its own background work');
    const feed = (...lines: string[]) => {
      for (const l of lines) processTranscriptLine(1, l, agents, waitingTimers, permissionTimers);
    };
    const cleared = () =>
      messages.some((m) => m.type === 'subagentClear' && m.parentToolId === SPAWN_TOOL_ID);

    it('waiting under its own id: still running, its watch kept', () => {
      const jsonlPath = seedSidecar({ transcriptLines: [subToolUseLine(), subToolResultLine()] });
      spawnAndLaunch();
      feed(waiting(SPAWN_TOOL_ID), waiting());
      expect(lead.backgroundAgentToolIds.has(SPAWN_TOOL_ID)).toBe(true);
      expect(watch.isWatching(jsonlPath)).toBe(true);
      expect(cleared()).toBe(false);
      expect(completed).toEqual([]);
    });

    it('waiting, then finished with no tool use id: ended by its task id', () => {
      const jsonlPath = seedSidecar({ transcriptLines: [subToolUseLine(), subToolResultLine()] });
      spawnAndLaunch();
      feed(waiting(SPAWN_TOOL_ID));
      expect(lead.backgroundAgentToolIds.has(SPAWN_TOOL_ID)).toBe(true);
      feed(notice('completed'));
      expect(lead.backgroundAgentToolIds.size).toBe(0);
      expect(watch.isWatching(jsonlPath)).toBe(false);
      expect(cleared()).toBe(true);
      expect(completed).toEqual([{ leadId: 1, toolUseId: SPAWN_TOOL_ID }]);
    });

    it('stopped with no tool use id (the session restarted under it): ended', () => {
      spawnAndLaunch(); // no sidecar: the launch's agentId line alone pairs it
      feed(notice('stopped', undefined, 'Background agent "Say hello" didn\'t finish before the previous session ended'));
      expect(lead.backgroundAgentToolIds.size).toBe(0);
      expect(cleared()).toBe(true);
    });

    it('killed: ended', () => {
      spawnAndLaunch();
      feed(notice('killed', SPAWN_TOOL_ID, 'Agent "Say hello" was stopped'));
      expect(lead.backgroundAgentToolIds.size).toBe(0);
    });

    it("a shell task's notice changes nothing", () => {
      seedSidecar();
      spawnAndLaunch();
      feed(notice('completed', 'toolu_bash', 'Background command "npm test" completed (exit code 0)', 'b9yjffopj'));
      expect(lead.backgroundAgentToolIds.has(SPAWN_TOOL_ID)).toBe(true);
      expect(cleared()).toBe(false);
    });

    it('resumed, waiting under the SendMessage id, then finished with no id: running until the finish', () => {
      const jsonlPath = seedSidecar({ transcriptLines: [subToolUseLine(), subToolResultLine()] });
      spawnAndLaunch();
      feed(notice('completed', SPAWN_TOOL_ID));
      seedSidecar({ transcriptLines: [subToolUseLine(), subToolResultLine(), subToolUseLine()] });
      resumeViaSendMessage('toolu_send_01');
      expect(lead.backgroundAgentToolIds.has(SPAWN_TOOL_ID)).toBe(true);
      feed(waiting('toolu_send_01'), waiting());
      expect(lead.backgroundAgentToolIds.has(SPAWN_TOOL_ID)).toBe(true);
      expect(watch.isWatching(jsonlPath)).toBe(true);
      feed(notice('completed'));
      expect(lead.backgroundAgentToolIds.size).toBe(0);
      expect(watch.isWatching(jsonlPath)).toBe(false);
    });

    it('a spawn only the re-read re-armed is ended by a notice with no id, through its sidecar', () => {
      seedSidecar();
      lead.backgroundAgentToolIds.add(SPAWN_TOOL_ID); // as office.ts merges liveBackgroundAgents()
      feed(waiting('toolu_send_01'));
      expect(lead.backgroundAgentToolIds.has(SPAWN_TOOL_ID)).toBe(true);
      feed(notice('stopped'));
      expect(lead.backgroundAgentToolIds.size).toBe(0);
    });

    it("a resume the re-read counted under the SendMessage id is ended by the task id it paired", () => {
      lead.backgroundAgentToolIds.add('toolu_send_01');
      lead.backgroundTaskIds = new Map([[TASK, 'toolu_send_01']]); // filled by liveBackgroundAgents()
      feed(waiting('toolu_send_01'), waiting());
      expect([...lead.backgroundAgentToolIds]).toEqual(['toolu_send_01']);
      feed(notice('completed'));
      expect(lead.backgroundAgentToolIds.size).toBe(0);
    });

    it('one task held under two ids (sidecar recovery and the re-read): its end ends both', () => {
      seedSidecar();
      lead.backgroundAgentToolIds.add(SPAWN_TOOL_ID).add('toolu_send_01');
      lead.backgroundTaskIds = new Map([[TASK, 'toolu_send_01']]);
      feed(notice('completed', 'toolu_send_01'));
      expect(lead.backgroundAgentToolIds.size).toBe(0);
    });
  });

  it("carries a sub-agent tool call's own description to its subagentToolStart", () => {
    const line = JSON.stringify({
      type: 'assistant',
      message: {
        content: [
          {
            type: 'tool_use',
            id: 'sub_desc',
            name: 'Bash',
            input: { command: 'npm run migrate', description: 'Run the migration' },
          },
        ],
      },
    });
    seedSidecar({ transcriptLines: [line] });
    spawnAndLaunch();
    expect(
      messages.find((m) => m.type === 'subagentToolStart' && m.toolId === 'sub_desc')?.desc,
    ).toBe('Run the migration');
  });

  it("badges a sub-agent with the model its own transcript names (the spawn asked for none)", () => {
    const modelLine = (model: string, id: string) =>
      JSON.stringify({
        type: 'assistant',
        message: {
          model,
          content: [{ type: 'tool_use', id, name: 'Read', input: { file_path: '/tmp/x.ts' } }],
        },
      });
    const jsonlPath = seedSidecar({ transcriptLines: [modelLine('claude-sonnet-5-5', 'sub_a')] });
    spawnAndLaunch();
    expect(
      messages.find((m) => m.type === 'subagentToolStart' && m.toolId === 'sub_a')?.model,
    ).toBe('claude-sonnet-5-5');

    // Resumed: the re-armed spawn carries it at once; an API-error record's <synthetic> is no model.
    processTranscriptLine(1, queueOpCompletionRecord(), agents, waitingTimers, permissionTimers);
    fs.appendFileSync(jsonlPath, modelLine('<synthetic>', 'sub_b') + '\n');
    messages.length = 0;
    resumeViaSendMessage('toolu_send_02');
    const start = messages.find((m) => m.type === 'agentToolStart' && m.toolId === SPAWN_TOOL_ID);
    expect(start?.model).toBe('claude-sonnet-5-5');
  });

  it('does not recover a finished or a stale spawn', () => {
    const jsonlPath = seedSidecar({ transcriptLines: [subToolUseLine()], finished: true });
    watchLeadFromEof();
    expect(watch.isWatching(jsonlPath)).toBe(false);

    // Unfinished but dead: an open call last written an hour ago.
    seedSidecar({ transcriptLines: [subToolUseLine()] });
    age(jsonlPath, 60 * 60_000);
    expect(recoverBackgroundAgents(1, agents)).toBe(false);
    // Unfinished, quiet past the fresh window, nothing open.
    seedSidecar({ transcriptLines: [subToolUseLine(), subToolResultLine()] });
    age(jsonlPath, 10 * 60_000);
    expect(recoverBackgroundAgents(1, agents)).toBe(false);
    expect(lead.backgroundAgentToolIds.size).toBe(0);
    expect(messages.some((m) => m.type === 'agentToolStart')).toBe(false);
  });

  // T-237: a sub-agent's own transcript carries its nested children's ends as delivered notices
  // (an attachment `queued_command`, or a user record from `origin.kind: task-notification`), never
  // as a queue-operation: the nested-child rule must read them, or a finished spawn looks running
  // for an hour after its last write and is recovered at a restart.
  it('does not recover a finished spawn whose nested child ended by a delivered notice', () => {
    const [launch] = nestedBackgroundLines();
    const text = '<task-notification>\n<task-id>nested-task</task-id>\n<tool-use-id>toolu_nested</tool-use-id>\n<status>completed</status>\n<summary>Agent "nested" finished</summary>\n</task-notification>';
    const attachment = JSON.stringify({
      type: 'attachment',
      attachment: { type: 'queued_command', commandMode: 'task-notification', origin: { kind: 'task-notification' }, prompt: text },
    });
    const userNotice = JSON.stringify({ type: 'user', isMeta: true, origin: { kind: 'task-notification' }, message: { role: 'user', content: text } });
    for (const end of [attachment, userNotice]) {
      const jsonlPath = seedSidecar({ transcriptLines: [launch, end], finished: true });
      watchLeadFromEof();
      expect(lead.backgroundAgentToolIds.has(SPAWN_TOOL_ID)).toBe(false);
      expect(watch.isWatching(jsonlPath)).toBe(false);
    }
  });

  it("does not recover a spawn whose end the Lead's transcript already holds", () => {
    const jsonlPath = seedSidecar({ transcriptLines: [subToolUseLine()] }); // fresh, not marked finished
    fs.writeFileSync(lead.jsonlFile, [agentSpawnRecord(), asyncLaunchResultRecord(), queueOpCompletionRecord()].join('\n') + '\n');
    lead.fileOffset = fs.statSync(lead.jsonlFile).size;
    expect(recoverBackgroundAgents(1, agents)).toBe(false);
    expect(lead.backgroundAgentToolIds.size).toBe(0);
    expect(watch.isWatching(jsonlPath)).toBe(false);
    expect(messages.some((m) => m.type === 'agentToolStart')).toBe(false);
  });

  describe('T-237: the run on the roster across a restart', () => {
    /** The office's roster and TempStaff on this store, as the daemon wires them (a start). */
    function office(home: string) {
      const roster = new RosterStore(path.join(home, 'roster.json'), { newId: () => `e${Math.random()}` });
      const temps = new TempStaff({
        roster,
        levels: new LevelStore(path.join(home, 'levels.json'), () => undefined, 60_000),
        projectOf: () => 'alpha',
        nameOf: () => null,
        live: () => true,
        changed: () => undefined,
        runsChanged: () => undefined,
      });
      agents.on('broadcast', (m) => temps.observe(m as Record<string, unknown>));
      agents.on('agentRemoved', (id) => temps.leadGone(id));
      return { roster, temps };
    }
    const EXEC = `claude:${SPAWN_TOOL_ID}`;

    it('an open run the old code left closes on start and stays closed: the Lead holds its end', () => {
      const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agty-t237-'));
      // The old code's roster: the run open (re-armed at an earlier start, its end never seen again).
      new RosterStore(path.join(home, 'roster.json')).bind('alpha', EXEC, { provider: 'claude' });
      // What the koreanair Lead held: the sidecar finished, its nested child ended by a delivered notice
      // (the old nested-child rule read it as running), and the Lead's own completion notice.
      const [launch] = nestedBackgroundLines();
      const end = JSON.stringify({
        type: 'attachment',
        attachment: { type: 'queued_command', origin: { kind: 'task-notification' }, prompt: '<task-notification><task-id>nested-task</task-id><tool-use-id>toolu_nested</tool-use-id><status>completed</status></task-notification>' },
      });
      seedSidecar({ transcriptLines: [launch, end], finished: true });
      const { temps } = office(home);
      fs.writeFileSync(lead.jsonlFile, [agentSpawnRecord(), asyncLaunchResultRecord(), queueOpCompletionRecord()].join('\n') + '\n');
      lead.fileOffset = fs.statSync(lead.jsonlFile).size;
      startFileWatching(1, lead.jsonlFile, agents, fileWatchers, pollingTimers, waitingTimers, permissionTimers);

      const run = temps.runsMessage().runs.find((r) => r.execution === EXEC);
      expect(run?.ended).toBeDefined();
      expect(run?.endedBy).toBe('restart');
      fs.rmSync(home, { recursive: true, force: true });
    });

    it('a run still running stays running across the restart, with its first start', () => {
      const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agty-t237-'));
      const before = office(home);
      spawnAndLaunch();
      const first = before.roster.bindingOf(EXEC)!.binding.started;
      // The shutdown: the office lets go, then the runtime removes every agent.
      before.temps.dispose();
      agents.delete(1);
      // The start: the Lead restored, its sidecar still being written.
      lead = createLeadAgent(tmpRoot);
      agents.set(1, lead);
      seedSidecar({ transcriptLines: [subToolUseLine()] });
      const after = office(home);
      watchLeadFromEof();
      const run = after.temps.runsMessage().runs.find((r) => r.execution === EXEC);
      expect(run).toMatchObject({ started: new Date(first).toISOString(), rebound: true });
      expect(run?.ended).toBeUndefined();
      fs.rmSync(home, { recursive: true, force: true });
    });
  });

  it("never recovers another session's sidecar", () => {
    const other = seedSidecar({ transcriptLines: [subToolUseLine()], session: 'other-session' });
    watchLeadFromEof();
    expect(watch.isWatching(other)).toBe(false);
    expect(lead.backgroundAgentToolIds.size).toBe(0);
    expect(messages.some((m) => m.type === 'agentToolStart')).toBe(false);
  });

  it('recovers nothing for a teammate (it shares its lead session dir)', () => {
    seedSidecar({ transcriptLines: [subToolUseLine()] });
    lead.leadAgentId = 99;
    expect(recoverBackgroundAgents(1, agents)).toBe(false);
  });

  // ── Shared gate ─────────────────────────────────────────────────────

  it('adopts nothing when the sidecar toolUseId matches no live background spawn', () => {
    // Stale sidecar from an earlier run: same shape, dead toolUseId, written
    // long ago (a fresh unfinished one would be recovered as running).
    const subagentsDir = path.join(tmpRoot, LEAD_SESSION, 'subagents');
    fs.mkdirSync(subagentsDir, { recursive: true });
    fs.writeFileSync(path.join(subagentsDir, 'agent-old.jsonl'), '');
    const hourAgo = new Date(Date.now() - 3_600_000);
    fs.utimesSync(path.join(subagentsDir, 'agent-old.jsonl'), hourAgo, hourAgo);
    fs.writeFileSync(
      path.join(subagentsDir, 'agent-old.meta.json'),
      JSON.stringify({ agentType: 'general-purpose', toolUseId: 'toolu_dead', name: 'stale' }),
    );
    spawnAndLaunch();
    expect([...agents.values()].some((a) => a.leadAgentId === 1)).toBe(false);
    expect(watch.isWatching(path.join(subagentsDir, 'agent-old.jsonl'))).toBe(false);
  });
});

describe('Lead spawn rule parity', () => {
  const task = (id: string) => `task-${id}`;
  const use = (id: string, name = 'Agent') => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input: {} }] } });
  const launch = (id: string) => JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: `Async agent launched successfully.\nagentId: ${task(id)}` }] } });
  const notice = (id: string, waiting = false) => JSON.stringify({ type: 'queue-operation', operation: 'enqueue', content: `<task-notification><task-id>${task(id)}</task-id><tool-use-id>${id}</tool-use-id><summary>Agent "x" ${waiting ? 'is waiting on its own background work' : 'finished'}</summary></task-notification>` });
  const turn = (version = '9.9.9', pendingBackgroundAgentCount?: number) => JSON.stringify({ type: 'system', subtype: 'turn_duration', version, ...(pendingBackgroundAgentCount === undefined ? {} : { pendingBackgroundAgentCount }) });
  const sendResult = (id: string, resumed: string) => JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: JSON.stringify({ success: true, resumedAgentId: task(resumed) }) }] } });
  const waits = new Map<number, ReturnType<typeof setTimeout>>();
  const permissions = new Map<number, ReturnType<typeof setTimeout>>();
  let dir: string;
  let store: AgentStateStore;
  let lead: AgentState;
  let broadcasts: Array<Record<string, unknown>>;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agty-spawn-rule-'));
    setHookProvider(claudeProvider);
    setFileWatcherHookProvider(claudeProvider);
    setTeamProvider(claudeTeamProvider);
    store = new AgentStateStore();
    lead = createLeadAgent(dir);
    store.set(1, lead);
    broadcasts = [];
    store.on('broadcast', (message) => broadcasts.push(message as Record<string, unknown>));
    setBackgroundAgentDetectedCallback(() => {});
    setBackgroundAgentCompletedCallback(() => {});
  });
  afterEach(() => {
    setBackgroundAgentDetectedCallback(() => {});
    setBackgroundAgentCompletedCallback(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const feed = (store: AgentStateStore, ...lines: string[]) => {
    for (const line of lines) processTranscriptLine(1, line, store, waits, permissions);
  };

  it('clears an early ended launch, but keeps an early waiting launch outside running', () => {
    feed(store, use('a'), notice('a'), launch('a'));
    expect([...lead.backgroundAgentToolIds]).toEqual([]);
    expect([...lead.activeToolIds]).toEqual([]);
    feed(store, use('b'), notice('b', true), launch('b'));
    expect([...lead.backgroundAgentToolIds]).toEqual(['b']);
    expect([...lead.spawnMarks!.running]).toEqual([]);
  });

  it('re-arms an explicitly resumed old finished sidecar and passes its task to the callback', () => {
    const sidecar = path.join(dir, LEAD_SESSION, 'subagents');
    fs.mkdirSync(sidecar, { recursive: true });
    const file = path.join(sidecar, `agent-${task('a')}.jsonl`);
    fs.writeFileSync(file, '');
    fs.writeFileSync(path.join(sidecar, `agent-${task('a')}.meta.json`), JSON.stringify({ agentType: 'general-purpose', toolUseId: 'a', finished: true }));
    fs.utimesSync(file, 1, 1);
    const detected: Array<string | undefined> = [];
    setBackgroundAgentDetectedCallback((id, resumed) => {
      detected.push(resumed);
      recoverBackgroundAgents(id, store, Date.now(), resumed);
    });
    feed(store, use('a'), launch('a'), notice('a'), use('m', 'SendMessage'), sendResult('m', 'a'));
    expect(detected.at(-1)).toBe(task('a'));
    expect([...lead.backgroundAgentToolIds]).toEqual(['a']);
    expect([...lead.spawnMarks!.running]).toEqual(['a']);
  });

  it('does not resume a SendMessage call whose end arrived first', () => {
    const detected: Array<string | undefined> = [];
    setBackgroundAgentDetectedCallback((_id, resumed) => detected.push(resumed));
    feed(store, use('a'), launch('a'), notice('a'), use('m', 'SendMessage'), notice('m'), sendResult('m', 'a'));
    expect([...lead.backgroundAgentToolIds]).toEqual([]);
    expect(detected.at(-1)).toBeUndefined();
  });

  it('ends a followed run when this CLI version omits its previously shown count', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    feed(store, use('a'), launch('a'), turn('9.9.9', 1), turn());
    expect([...lead.backgroundAgentToolIds]).toEqual([]);
    expect(broadcasts).toContainEqual({ type: 'subagentClear', id: 1, parentToolId: 'a' });
    expect(log).toHaveBeenCalledWith("[Agent Tycoon] Agent 1 background agent no longer pending by Claude Code's count: a");
    log.mockRestore();
  });

  it('keeps unknown and waiting runs, and ignores a count from another version', () => {
    lead.backgroundAgentToolIds.add('restored');
    feed(store, use('a'), launch('a'), turn('9.9.9'), turn('9.9.9', 2), notice('a', true), turn('9.9.9'));
    expect([...lead.backgroundAgentToolIds]).toEqual(['restored', 'a']);
    feed(store, use('b'), launch('b'), turn('10.0.0'));
    expect(lead.backgroundAgentToolIds.has('b')).toBe(true);
  });

  it('clears running on an unpaired wait before a zero-count turn', () => {
    feed(store, use('a'), launch('a'), turn('9.9.9', 1), notice('other', true), turn());
    expect([...lead.backgroundAgentToolIds]).toEqual(['a']);
    expect([...lead.spawnMarks!.running]).toEqual([]);
  });

  it('matches the re-read after every turn end of a mixed Lead transcript', () => {
    const lines = [
      use('a'), use('b'), launch('a'), launch('b'), turn('9.9.9', 2),
      notice('a'), notice('b', true), turn(),
      use('m', 'SendMessage'), sendResult('m', 'b'), turn('9.9.9', 1),
      notice('c'), use('c'), launch('c'), turn('9.9.9', 1),
      notice('b'), turn(), turn(),
    ];
    const prefix: string[] = [];
    for (const line of lines) {
      prefix.push(line);
      feed(store, line);
      if (!line.includes('turn_duration')) continue;
      fs.writeFileSync(lead.jsonlFile, prefix.join('\n') + '\n');
      // The resumed b was waiting and remains live, so recovery needs no sidecar.
      expect(new Set(lead.backgroundAgentToolIds)).toEqual(new Set(liveBackgroundAgents(lead.jsonlFile, Number.MAX_SAFE_INTEGER, new Map(), [], newSpawnMarks())));
    }
  });
});

describe('background spawn persistence & derived team lifecycle', () => {
  function fakeAdapter(initial: unknown[] = []): StateAdapter & { saved: unknown[][] } {
    const saved: unknown[][] = [];
    return {
      saved,
      loadAgents: () => initial as never,
      saveAgents: (agents) => {
        saved.push(agents as unknown[]);
      },
      loadSeats: () => ({}),
      saveSeats: () => {},
      getSetting: <T>(_key: string, defaultValue: T) => defaultValue,
      setSetting: () => {},
    };
  }

  it('persists the lead backgroundAgentToolIds and never the spawned children', () => {
    const store = new AgentStateStore();
    const adapter = fakeAdapter();
    store.setAdapter(adapter);

    const lead = createLeadAgent('/tmp/proj');
    lead.backgroundAgentToolIds.add(SPAWN_TOOL_ID);
    store.set(1, lead);

    const child = createLeadAgent('/tmp/proj');
    child.id = 2;
    child.agentName = 'ghost-writer';
    child.leadAgentId = 1;
    child.spawnToolUseId = SPAWN_TOOL_ID;
    store.set(2, child);

    store.persist();

    const persisted = adapter.saved.at(-1) as Array<Record<string, unknown>>;
    expect(persisted).toHaveLength(1);
    expect(persisted[0].id).toBe(1);
    expect(persisted[0].backgroundAgentToolIds).toEqual([SPAWN_TOOL_ID]);
  });

  it('drops the LEAD badge when the last teammate leaves', () => {
    const store = new AgentStateStore();
    const runtime = new AgentRuntime(store, claudeProvider);
    try {
      const lead = createLeadAgent('/tmp/proj');
      lead.isTeamLead = true;
      store.set(1, lead);
      const teammate = createLeadAgent('/tmp/proj');
      teammate.id = 2;
      teammate.agentName = 'ghost-writer';
      teammate.leadAgentId = 1;
      teammate.spawnToolUseId = SPAWN_TOOL_ID;
      store.set(2, teammate);
      const broadcasts: Array<Record<string, unknown>> = [];
      store.on('broadcast', (m) => broadcasts.push(m as Record<string, unknown>));

      runtime.removeTeammate(2, 'test');

      expect(store.has(2)).toBe(false);
      expect(store.get(1)!.isTeamLead).toBeUndefined();
      const demote = broadcasts.find((m) => m.type === 'agentTeamInfo' && m.id === 1);
      expect(demote).toBeDefined();
      expect(demote!.isTeamLead).toBeUndefined();
    } finally {
      runtime.dispose();
    }
  });

  it('keeps the LEAD badge while other teammates remain', () => {
    const store = new AgentStateStore();
    const runtime = new AgentRuntime(store, claudeProvider);
    try {
      const lead = createLeadAgent('/tmp/proj');
      lead.isTeamLead = true;
      store.set(1, lead);
      for (const [id, name] of [
        [2, 'ghost-writer'],
        [3, 'researcher'],
      ] as const) {
        const teammate = createLeadAgent('/tmp/proj');
        teammate.id = id;
        teammate.agentName = name;
        teammate.leadAgentId = 1;
        teammate.spawnToolUseId = `${SPAWN_TOOL_ID}-${id}`;
        store.set(id, teammate);
      }

      runtime.removeTeammate(2, 'test');

      expect(store.get(1)!.isTeamLead).toBe(true);
    } finally {
      runtime.dispose();
    }
  });

  it('restores the lead set and skips stale child entries (leadAgentId, no teamName)', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-tycoon-bg-restore-'));
    const leadJsonl = path.join(tmpRoot, `${LEAD_SESSION}.jsonl`);
    const childJsonl = path.join(tmpRoot, 'child.jsonl');
    fs.writeFileSync(leadJsonl, '');
    fs.writeFileSync(childJsonl, '');

    const adapter = fakeAdapter([
      {
        id: 1,
        sessionId: LEAD_SESSION,
        terminalName: '',
        isExternal: true,
        jsonlFile: leadJsonl,
        projectDir: tmpRoot,
        backgroundAgentToolIds: [SPAWN_TOOL_ID],
      },
      {
        // Stale background child written by an older build: derived state,
        // must not resurrect as an immortal character.
        id: 2,
        sessionId: LEAD_SESSION,
        terminalName: '',
        isExternal: true,
        jsonlFile: childJsonl,
        projectDir: tmpRoot,
        agentName: 'Say hello',
        leadAgentId: 1,
      },
    ]);

    const store = new AgentStateStore();
    store.setAdapter(adapter);
    const runtime = new AgentRuntime(store, claudeProvider);
    try {
      runtime.restoreExternalAgents();

      expect(store.has(1)).toBe(true);
      expect(store.has(2)).toBe(false);
      expect(store.get(1)!.backgroundAgentToolIds.has(SPAWN_TOOL_ID)).toBe(true);
    } finally {
      runtime.dispose();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("T-237: drops a restored spawn the Lead's transcript shows ended while no one read it", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-tycoon-bg-restore-'));
    const leadJsonl = path.join(tmpRoot, `${LEAD_SESSION}.jsonl`);
    const RUNNING = 'toolu_still_running';
    const launchOf = (id: string) =>
      JSON.stringify({
        type: 'user',
        message: { content: [{ type: 'tool_result', tool_use_id: id, content: `Async agent launched successfully.\nagentId: task-${id}` }] },
      });
    // The ended one launched before the window the restore reads: its notice alone ends it.
    fs.writeFileSync(leadJsonl, [launchOf(RUNNING), queueOpCompletionRecord()].join('\n') + '\n');
    const adapter = fakeAdapter([
      {
        id: 1,
        sessionId: LEAD_SESSION,
        terminalName: '',
        isExternal: true,
        jsonlFile: leadJsonl,
        projectDir: tmpRoot,
        backgroundAgentToolIds: [SPAWN_TOOL_ID, RUNNING],
      },
    ]);
    const store = new AgentStateStore();
    store.setAdapter(adapter);
    const runtime = new AgentRuntime(store, claudeProvider);
    try {
      runtime.restoreExternalAgents();
      expect([...store.get(1)!.backgroundAgentToolIds]).toEqual([RUNNING]);
      expect(adapter.saved.at(-1)).toMatchObject([{ id: 1, backgroundAgentToolIds: [RUNNING] }]);
    } finally {
      runtime.dispose();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});

import * as path from 'path';

import type { HookProvider } from '../../core/src/provider.js';
import { toolPath } from './agent-tycoon/toolPath.js';
import { toolDescription } from './agent-tycoon/transcriptView.js';
import { rememberToolDesc } from './agentState.js';
import type { AgentStateStore } from './agentStateStore.js';
import { SPAWN_EARLY_MAX, TEXT_IDLE_DELAY_MS, TOOL_DONE_DELAY_MS } from './constants.js';
import { updateContextUsage } from './contextUsage.js';
import { readEnv } from './env.js';
import { applyPermissionMode } from './permissionMode.js';
import { isNoResponsePlaceholder } from './providers/hook/claude/claude.js';
import { endQuestion, settleQuestion } from './question.js';
import { hasInlineTeammates, hasPromotedBackgroundAgent } from './teamUtils.js';
import {
  cancelPermissionTimer,
  cancelWaitingTimer,
  clearAgentActivity,
  clearPermission,
  startPermissionTimer,
  startWaitingTimer,
} from './timerManager.js';
import type { AgentState, SpawnMarks } from './types.js';

const debug = readEnv('DEBUG') !== '0';

/** MEM-IDLE: record types newer Claude Code writes that carry nothing we read, some of them a
 *  megabyte each (the API request bodies): recognised by their type field, never parsed. */
const UNPARSED_RECORD_TYPES = ['api-request', 'api-request-blob'];
/** The record types this parser reads. A line naming one of them is parsed even when it also says
 *  `"type":"api-request"`: that can be a nested object (a tool's input or toolUseResult). */
const READ_RECORD_TYPES = ['user', 'assistant', 'progress', 'system', 'queue-operation', 'permission-mode'];

/** The unparsed type of a line that is such a record, judged without JSON.parse. */
function unparsedType(line: string): string | undefined {
  const type = UNPARSED_RECORD_TYPES.find((t) => line.includes(`"type":"${t}"`));
  return type && !READ_RECORD_TYPES.some((t) => line.includes(`"type":"${t}"`)) ? type : undefined;
}
/** Types we do not read that are already expected: never logged. */
const KNOWN_SKIPPABLE_TYPES = new Set(['file-history-snapshot', 'system', 'queue-operation']);
/** Unrecognised record types already logged: one line per type per process. */
const loggedUnknownTypes = new Set<string>();

function noteUnknownType(agentId: number, type: string, keys?: string[]): void {
  if (KNOWN_SKIPPABLE_TYPES.has(type) || loggedUnknownTypes.has(type)) return;
  loggedUnknownTypes.add(type);
  if (debug)
    console.log(
      `[Agent Tycoon] JSONL: Agent ${agentId} - unrecognized record type '${type}'` +
        (keys ? `. Keys: ${keys.join(', ')}` : ' (skipped unparsed)'),
    );
}

/** Empty set used as safe fallback when no HookProvider is registered. */
const EMPTY_EXEMPT_TOOLS: ReadonlySet<string> = new Set();

/** Hook provider: supplies formatToolStatus + team.extractTeamMetadataFromRecord.
 *  Registered once at startup via setHookProvider(). Functions below assume it's set. */
let hookProvider: HookProvider | null = null;

/** Permission-exempt tools come from the active provider. Fail-open if unset. */
function exemptTools(): ReadonlySet<string> {
  return hookProvider?.permissionExemptTools ?? EMPTY_EXEMPT_TOOLS;
}

/** Whether the given tool name spawns a sub-agent according to the active provider. */
function isSubagentTool(toolName: string | null | undefined): boolean {
  if (!toolName || !hookProvider) return false;
  return hookProvider.subagentToolNames.has(toolName);
}

/** Register the HookProvider that owns CLI-specific formatting and team metadata extraction. */
export function setHookProvider(provider: HookProvider): void {
  hookProvider = provider;
}

/** The registered provider, for modules that need it outside line parsing
 *  (fileWatcher seeds context gauges before any line has been read). */
export function getHookProvider(): HookProvider | null {
  return hookProvider;
}

/** Called when a lead's tool_result reports an async agent launch. The host
 *  reacts by scanning the lead's subagents/ sidecars and classifying each
 *  spawn by its sidecar name: named -> teammate character, unnamed -> shadow-
 *  watched sub-agent (fileWatcher.scanForBackgroundAgentFiles). */
let backgroundAgentDetectedCallback: ((leadAgentId: number, resumedTask?: string) => void) | null = null;

export function setBackgroundAgentDetectedCallback(cb: (leadAgentId: number, resumedTask?: string) => void): void {
  backgroundAgentDetectedCallback = cb;
}

/** Called when a queue-operation record marks a background agent finished.
 *  The host removes the teammate character or stops the shadow watch. */
let backgroundAgentCompletedCallback: ((leadAgentId: number, toolUseId: string) => void) | null =
  null;

export function setBackgroundAgentCompletedCallback(
  cb: (leadAgentId: number, toolUseId: string) => void,
): void {
  backgroundAgentCompletedCallback = cb;
}

/** Notify the host that a spawn tool finished, so it can remove the spawn's
 *  teammate character or stop its shadow watch. Exported for hookEventHandler,
 *  which clears foreground tools on the Stop hook. Safe to fire for tools that
 *  never had a watch — the host's lookups simply miss. */
export function notifyBackgroundAgentCompleted(leadAgentId: number, toolUseId: string): void {
  backgroundAgentCompletedCallback?.(leadAgentId, toolUseId);
}

/** Called when a lead's spawn result names a DIFFERENT team than the one it is
 *  latched to. Every CLI run of a session mints a fresh implicit team, so a
 *  resumed lead that spawns again belongs to the new team; the host removes
 *  the defunct team's teammate characters. */
let teamSwitchCallback: ((leadAgentId: number, previousTeamName: string) => void) | null = null;

export function setTeamSwitchCallback(
  cb: (leadAgentId: number, previousTeamName: string) => void,
): void {
  teamSwitchCallback = cb;
}

/** Format a tool status line. Delegates to the active HookProvider's formatToolStatus.
 *  Invariant: a provider is registered before any transcript lines are parsed. */
export function formatToolStatus(toolName: string, input: Record<string, unknown>): string {
  return hookProvider?.formatToolStatus(toolName, input) ?? `Using ${toolName}`;
}

/** A notice's `<task-id>` is the agent id its sidecar transcript is named after: map it to
 *  the live spawn tool id the sidecar records, for a spawn this process did not see launch
 *  (re-armed by recoverBackgroundAgents, the re-read or a restore). */
function sidecarSpawnToolId(agent: AgentState, taskId: string): string | undefined {
  if (agent.backgroundAgentToolIds.size === 0) return undefined;
  return hookProvider?.team
    ?.discoverTeammates(agent.projectDir, agent.sessionId)
    .find(
      (e) =>
        e.toolUseId !== undefined &&
        agent.backgroundAgentToolIds.has(e.toolUseId) &&
        path.basename(e.jsonlPath) === `agent-${taskId}.jsonl`,
    )?.toolUseId;
}

export function processTranscriptLine(
  agentId: number,
  line: string,
  agents: AgentStateStore,
  waitingTimers: Map<number, ReturnType<typeof setTimeout>>,
  permissionTimers: Map<number, ReturnType<typeof setTimeout>>,
): void {
  const agent = agents.get(agentId);
  if (!agent) return;
  const completeBackgroundAgent = (completedToolId: string): void => {
    agent.backgroundAgentToolIds.delete(completedToolId);
    agent.activeSubagentToolIds.delete(completedToolId);
    agent.activeSubagentToolNames.delete(completedToolId);
    agents.broadcast({ type: 'subagentClear', id: agentId, parentToolId: completedToolId });
    agent.activeToolIds.delete(completedToolId);
    agent.activeToolStatuses.delete(completedToolId);
    agent.activeToolNames.delete(completedToolId);
    backgroundAgentCompletedCallback?.(agentId, completedToolId);
    if (!agent.hookDelivered) {
      const toolId = completedToolId;
      setTimeout(() => agents.broadcast({ type: 'agentToolDone', id: agentId, toolId }), TOOL_DONE_DELAY_MS);
    }
  };
  agent.lastDataAt = Date.now();
  agent.linesProcessed++;
  const unparsed = unparsedType(line);
  if (unparsed) return noteUnknownType(agentId, unparsed);
  try {
    const record = JSON.parse(line);

    // -- Agent Teams: extract team metadata via the active provider --
    // The provider reads its CLI's own field names (Claude: record.teamName + record.agentName).
    // Other CLIs would implement this differently or not at all.
    const teamMeta = hookProvider?.team?.extractTeamMetadataFromRecord(record);
    if (teamMeta?.teamName && teamMeta.teamName !== agent.teamName) {
      agent.teamName = teamMeta.teamName;
      agent.teamNameFromTags = true;
      agent.agentName = teamMeta.agentName;
      agent.isTeamLead = undefined;
      agent.leadAgentId = undefined;
      if (debug) {
        console.log(
          `[Agent Tycoon] Agent ${agentId} team metadata: team=${agent.teamName}, role=${agent.agentName ?? 'lead'}`,
        );
      }
      // Link teammates to leads within the same team
      linkTeammates(agentId, agent, agents);

      agents.broadcast({
        type: 'agentTeamInfo',
        id: agentId,
        teamName: agent.teamName,
        agentName: agent.agentName,
        isTeamLead: agent.isTeamLead,
        leadAgentId: agent.leadAgentId,
      });
    }

    // -- Context window usage (drives every agent's context gauge) --
    updateContextUsage(agentId, agent, agents, record, hookProvider);

    // Resilient content extraction: support both record.message.content and record.content
    // Claude Code may change the JSONL structure across versions
    const assistantContent = record.message?.content ?? record.content;
    // WAITING-PERSIST: the main chain's newest assistant text, read at the turn's end.
    if (record.type === 'assistant' && record.isSidechain !== true) {
      const said = assistantText(assistantContent);
      // T-263: the empty-reply placeholder says nothing: it must not end a question that was asked.
      if (said && !isNoResponsePlaceholder(record.message?.model, said)) agent.lastAssistantText = said;
    }

    if (record.type === 'assistant' && Array.isArray(assistantContent)) {
      const blocks = assistantContent as Array<{
        type: string;
        id?: string;
        name?: string;
        input?: Record<string, unknown>;
      }>;
      const hasToolUse = blocks.some((b) => b.type === 'tool_use');

      if (hasToolUse) {
        cancelWaitingTimer(agentId, waitingTimers);
        agent.isWaiting = false;
        endQuestion(agent);
        agent.hadToolsInTurn = true;
        agents.broadcast({ type: 'agentStatus', id: agentId, status: 'active' });
        let hasNonExemptTool = false;
        for (const block of blocks) {
          if (block.type === 'tool_use' && block.id) {
            const toolName = block.name || '';
            const status = formatToolStatus(toolName, block.input || {});
            console.log(
              `[Agent Tycoon] JSONL: Agent ${agentId} - tool start: ${block.id} ${status}`,
            );
            agent.activeToolIds.add(block.id);
            agent.activeToolStatuses.set(block.id, status);
            rememberToolDesc(agent, block.id, toolDescription(block.input));
            agent.activeToolNames.set(block.id, toolName);
            if (!exemptTools().has(toolName)) {
              hasNonExemptTool = true;
            }
            // Detect tmux vs inline team mode from the team provider's spawn predicate.
            if (
              agent.teamName &&
              hookProvider?.team?.isTeammateSpawnCall(toolName, block.input ?? {}) &&
              !agent.teamUsesTmux
            ) {
              agent.teamUsesTmux = true;
              agents.broadcast({
                type: 'agentTeamInfo',
                id: agentId,
                teamName: agent.teamName,
                agentName: agent.agentName,
                isTeamLead: agent.isTeamLead,
                leadAgentId: agent.leadAgentId,
                teamUsesTmux: true,
              });
              for (const [id, teammate] of agents) {
                if (id === agentId || teammate.leadAgentId !== agentId) continue;
                teammate.teamUsesTmux = true;
                agents.broadcast({
                  type: 'agentTeamInfo',
                  id,
                  teamName: teammate.teamName,
                  agentName: teammate.agentName,
                  isTeamLead: teammate.isTeamLead,
                  leadAgentId: teammate.leadAgentId,
                  teamUsesTmux: true,
                });
              }
            }
            // Skip webview message when hooks handle tool visuals (PreToolUse sent it instantly).
            // EXCEPTION: subagent-spawn tools (Task/Agent) ALWAYS use JSONL so the sub-agent
            // character is created with the REAL tool id. SubagentStop and subagentClear use
            // the real id -- a synthetic-id sub-agent from PreToolUse could never be matched.
            // EXCEPTION: inline teammates need JSONL tool events even in hooks mode so their
            // tool activity is displayed correctly.
            const isSubagentSpawn = isSubagentTool(toolName);
            // A spawn call carrying a `name` is a Teammate-to-be: flag it so
            // the webview never creates a Subtask ghost that the teammate
            // character replaces seconds later.
            const isTeammateSpawn =
              isSubagentSpawn &&
              typeof block.input?.name === 'string' &&
              block.input.name.length > 0;
            if (isTeammateSpawn) {
              (agent.teammateSpawnToolIds ??= new Set()).add(block.id);
            }
            const useJsonlToolEvents = agent.hookDelivered && hasInlineTeammates(agentId, agents);
            if (!agent.hookDelivered || useJsonlToolEvents || isSubagentSpawn) {
              const runInBackground = isSubagentSpawn && block.input?.run_in_background === true;
              agents.broadcast({
                type: 'agentToolStart',
                id: agentId,
                toolId: block.id,
                status,
                toolName,
                desc: toolDescription(block.input),
                permissionActive: agent.permissionSent,
                runInBackground,
                isTeammateSpawn: isTeammateSpawn || undefined,
                // agty (T-0041): the model a spawn asked for, for its badge.
                model:
                  isSubagentSpawn && typeof block.input?.model === 'string'
                    ? block.input.model
                    : undefined,
                // agty (DEVROOM-SIDEBAR): what it touches (a watched sub-agent's worktree).
                path: toolPath(block.input, record.cwd),
              });
            }
          }
        }
        // Skip heuristic timer when hooks are active OR for teammates.
        // Teammate tools (WebFetch, WebSearch) are naturally slow; the heuristic
        // produces false positives. Permission on teammates comes from the lead's
        // routed Notification(permission_prompt) hook — slower but accurate.
        if (hasNonExemptTool && !agent.hookDelivered && !agent.leadAgentId) {
          startPermissionTimer(agentId, agents, permissionTimers, exemptTools());
        }
      } else if (blocks.some((b) => b.type === 'text') && !agent.hadToolsInTurn) {
        // Text-only response in a turn that hasn't used any tools.
        // turn_duration handles tool-using turns reliably but is never
        // emitted for text-only turns, so we use a silence-based timer:
        // if no new JSONL data arrives within TEXT_IDLE_DELAY_MS, mark as waiting.
        // Skip when hooks are active — Stop hook handles this exactly.
        if (!agent.hookDelivered) {
          startWaitingTimer(agentId, TEXT_IDLE_DELAY_MS, agents, waitingTimers);
        }
      }
    } else if (record.type === 'assistant' && typeof assistantContent === 'string') {
      // Text-only assistant response (content is a string, not an array)
      if (!agent.hadToolsInTurn && !agent.hookDelivered) {
        startWaitingTimer(agentId, TEXT_IDLE_DELAY_MS, agents, waitingTimers);
      }
    } else if (record.type === 'assistant' && assistantContent === undefined) {
      // Assistant record with no recognizable content structure
      console.warn(
        `[Agent Tycoon] Agent ${agentId}: assistant record has no content. Keys: ${Object.keys(record).join(', ')}`,
      );
    } else if (record.type === 'progress') {
      processProgressRecord(agentId, record, agents, waitingTimers, permissionTimers);
    } else if (record.type === 'user') {
      const content = record.message?.content ?? record.content;
      if (Array.isArray(content)) {
        const blocks = content as Array<{ type: string; tool_use_id?: string; content?: unknown }>;
        const hasToolResult = blocks.some((b) => b.type === 'tool_result');
        if (hasToolResult) {
          for (const block of blocks) {
            if (block.type === 'tool_result' && block.tool_use_id) {
              const completedToolId = block.tool_use_id;
              const completedToolName = agent.activeToolNames.get(completedToolId);
              // SendMessage can resume a finished background spawn: its
              // transcript runs again with no new spawn tool_use to parse.
              if (completedToolName === 'SendMessage') {
                const marks = (agent.spawnMarks ??= newSpawnMarks());
                const resumed = resumedTask(block.content);
                const alreadyEnded = marks.early.delete(completedToolId);
                let rearm: string | undefined;
                if (resumed && !alreadyEnded) {
                  const liveId = agent.backgroundTaskIds?.get(resumed) ?? sidecarSpawnToolId(agent, resumed);
                  if (liveId && agent.backgroundAgentToolIds.has(liveId)) marks.running.add(liveId);
                  else rearm = resumed;
                }
                backgroundAgentDetectedCallback?.(agentId, rearm);
              }

              // Teammate spawn result (newer harnesses: every Agent spawn is a
              // background teammate of an implicit team; the lead's own records
              // carry no team tags, so this result line is the only lead-side
              // signal). Marks the agent as lead so teammate discovery engages,
              // then falls through to normal tool-done handling -- the teammate
              // character replaces the transient Subtask one.
              const teammateSpawn = completedToolName
                ? hookProvider?.team?.extractTeammateSpawnFromToolResult?.(
                    completedToolName,
                    block.content,
                  )
                : null;
              if (
                teammateSpawn &&
                !agent.teamNameFromTags &&
                !agent.leadAgentId &&
                agent.teamName !== teammateSpawn.teamName
              ) {
                // Last-wins for tag-less LEADS: a resumed session's transcript
                // carries spawn results from several team generations (each CLI
                // run mints a fresh session-<8hex> team). Re-latch to the
                // newest team and drop the defunct team's teammates. Tag-
                // derived identity (tmux/inline, teammate sessions) stays.
                //
                // `!agent.leadAgentId` keeps a TEAMMATE that spawns its own
                // named Agent from re-latching itself out of its team: it would
                // flip to the nested team, set isTeamLead, and linkTeammates
                // would then detach it from its real lead (phantom LEAD, broken
                // click-to-focus). An agent that already has a lead is never a
                // re-latch candidate, whatever its teamNameFromTags says.
                if (agent.teamName) {
                  teamSwitchCallback?.(agentId, agent.teamName);
                }
                agent.teamName = teammateSpawn.teamName;
                agent.isTeamLead = true;
                if (debug) {
                  console.log(
                    `[Agent Tycoon] Agent ${agentId} spawned teammate "${teammateSpawn.teammateName}" -> lead of team ${teammateSpawn.teamName}`,
                  );
                }
                linkTeammates(agentId, agent, agents);
                agents.broadcast({
                  type: 'agentTeamInfo',
                  id: agentId,
                  teamName: agent.teamName,
                  agentName: agent.agentName,
                  isTeamLead: agent.isTeamLead,
                  leadAgentId: agent.leadAgentId,
                });
              }

              // Detect background agent launches — keep the tool alive until queue-operation
              const marks = (agent.spawnMarks ??= newSpawnMarks());
              if (
                !teammateSpawn &&
                isSubagentTool(completedToolName) &&
                isAsyncAgentResult(block) &&
                !marks.early.delete(completedToolId)
              ) {
                console.log(
                  `[Agent Tycoon] Agent ${agentId} background agent launched: ${completedToolId}`,
                );
                agent.backgroundAgentToolIds.add(completedToolId);
                if (!marks.waiting.delete(completedToolId)) marks.running.add(completedToolId);
                const taskId = launchTaskId(block);
                if (taskId) (agent.backgroundTaskIds ??= new Map()).set(taskId, completedToolId);
                // Current harnesses OMIT run_in_background from the tool_use
                // input, so the spawn's original agentToolStart went out
                // unflagged. Re-broadcast it flagged now that the result
                // proves it's background: the webview marks the Subtask as
                // background-parented BEFORE the first turn-end clear, or the
                // sub-character gets removed and recreated at a new tile.
                const spawnStatus = agent.activeToolStatuses.get(completedToolId);
                if (spawnStatus) {
                  agents.broadcast({
                    type: 'agentToolStart',
                    id: agentId,
                    toolId: completedToolId,
                    status: spawnStatus,
                    toolName: completedToolName,
                    desc: agent.activeToolDescs.get(completedToolId),
                    runInBackground: true,
                    isTeammateSpawn: agent.teammateSpawnToolIds?.has(completedToolId) || undefined,
                  });
                }
                // Classify the spawn right away (sidecar may lag; the periodic
                // teammate scan retries until it lands).
                backgroundAgentDetectedCallback?.(agentId);
                continue; // don't mark as done yet
              }

              console.log(
                `[Agent Tycoon] JSONL: Agent ${agentId} - tool done: ${block.tool_use_id}`,
              );
              // If the completed tool spawned a subagent, clear its subagent tools
              if (isSubagentTool(completedToolName)) {
                // A spawn recovered as background that was really a
                // foreground one ends here, not with a queue-operation.
                agent.backgroundAgentToolIds.delete(completedToolId);
                marks.running.delete(completedToolId);
                agent.activeSubagentToolIds.delete(completedToolId);
                agent.activeSubagentToolNames.delete(completedToolId);
                agents.broadcast({
                  type: 'subagentClear',
                  id: agentId,
                  parentToolId: completedToolId,
                });
                // Stop the shadow watch on a foreground spawn's transcript.
                backgroundAgentCompletedCallback?.(agentId, completedToolId);
              }
              agent.activeToolIds.delete(completedToolId);
              agent.activeToolStatuses.delete(completedToolId);
              agent.activeToolNames.delete(completedToolId);
              // Send agentToolDone when hooks are off, or for Task/Agent tools
              // (which always use JSONL path for consistent sub-agent lifecycle).
              const isCompletedAgentTool =
                completedToolName === 'Task' || completedToolName === 'Agent';
              const useJsonlToolEvents = agent.hookDelivered && hasInlineTeammates(agentId, agents);
              if (!agent.hookDelivered || useJsonlToolEvents || isCompletedAgentTool) {
                const toolId = completedToolId;
                setTimeout(() => {
                  agents.broadcast({
                    type: 'agentToolDone',
                    id: agentId,
                    toolId,
                  });
                }, TOOL_DONE_DELAY_MS);
              }
            }
          }
          // Every foreground call ended: an approved one ran, so its bubble goes, for agents no
          // hook ends (no hooks, or inline teammates). Hooked agents clear on PostToolUse: this
          // poll can lag the hooks and would drop a bubble a later call is still asking with.
          if (
            (!agent.hookDelivered || agent.leadAgentId !== undefined) &&
            [...agent.activeToolIds].every((id) => agent.backgroundAgentToolIds.has(id))
          ) {
            clearPermission(agent, agentId, agents);
          }
          // All tools completed — allow text-idle timer as fallback
          // for turn-end detection when turn_duration is not emitted
          if (agent.activeToolIds.size === 0) {
            agent.hadToolsInTurn = false;
          }
        } else {
          // New user text prompt — new turn starting
          cancelWaitingTimer(agentId, waitingTimers);
          clearAgentActivity(agent, agentId, agents, permissionTimers);
          agent.hadToolsInTurn = false;
        }
      } else if (typeof content === 'string' && content.trim()) {
        // New user text prompt — new turn starting
        cancelWaitingTimer(agentId, waitingTimers);
        clearAgentActivity(agent, agentId, agents, permissionTimers);
        agent.hadToolsInTurn = false;
      }
    } else if (record.type === 'queue-operation' && record.operation === 'enqueue') {
      // A background agent's notice: endedSpawns says which live spawns it ends (none while it waits).
      const content = record.content as unknown;
      if (typeof content === 'string') {
        const ended = endedSpawns(
          content,
          agent.backgroundAgentToolIds,
          (agent.backgroundTaskIds ??= new Map()),
          (taskId) => sidecarSpawnToolId(agent, taskId),
          (agent.spawnMarks ??= newSpawnMarks()),
        );
        for (const completedToolId of ended) {
          console.log(
            `[Agent Tycoon] Agent ${agentId} background agent done: ${completedToolId}`,
          );
          completeBackgroundAgent(completedToolId);
        }
      }
    } else if (record.type === 'system' && record.subtype === 'turn_duration') {
      cancelWaitingTimer(agentId, waitingTimers);
      cancelPermissionTimer(agentId, permissionTimers);

      // Definitive turn-end: clean up any stale tool state, but preserve background agents.
      // When hooks are active, the Stop hook already handled the status change,
      // but we still perform state cleanup here as a safety net.
      const hasForegroundTools = [...agent.activeToolIds].some(
        (toolId) => !agent.backgroundAgentToolIds.has(toolId),
      );
      if (hasForegroundTools) {
        // Remove only non-background tool state
        for (const toolId of agent.activeToolIds) {
          if (agent.backgroundAgentToolIds.has(toolId)) continue;
          agent.activeToolIds.delete(toolId);
          agent.activeToolStatuses.delete(toolId);
          const toolName = agent.activeToolNames.get(toolId);
          agent.activeToolNames.delete(toolId);
          if (isSubagentTool(toolName)) {
            agent.activeSubagentToolIds.delete(toolId);
            agent.activeSubagentToolNames.delete(toolId);
            // A foreground spawn dropped at turn end without a tool_result:
            // stop its shadow watch too, or it lingers until sessionEnd.
            backgroundAgentCompletedCallback?.(agentId, toolId);
          }
        }
        if (!agent.hookDelivered) {
          agents.broadcast({ type: 'agentToolsClear', id: agentId });
        }
        // Re-send background agent tools so webview keeps their sub-agents alive.
        // toolName + runInBackground are REQUIRED: without them the webview can't
        // recognize the re-sent tool as a subagent spawn and never recreates the
        // Subtask sub-character. Skip tools whose agent was promoted to its own
        // character -- re-sending would spawn a ghost Subtask alongside it.
        for (const toolId of agent.backgroundAgentToolIds) {
          if (hasPromotedBackgroundAgent(agentId, toolId, agents)) continue;
          const status = agent.activeToolStatuses.get(toolId);
          if (status) {
            agents.broadcast({
              type: 'agentToolStart',
              id: agentId,
              toolId,
              status,
              toolName: agent.activeToolNames.get(toolId),
              desc: agent.activeToolDescs.get(toolId),
              runInBackground: true,
              isTeammateSpawn: agent.teammateSpawnToolIds?.has(toolId) || undefined,
            });
          }
        }
      } else if (agent.activeToolIds.size > 0 && agent.backgroundAgentToolIds.size === 0) {
        agent.activeToolIds.clear();
        agent.activeToolStatuses.clear();
        agent.activeToolNames.clear();
        agent.activeSubagentToolIds.clear();
        agent.activeSubagentToolNames.clear();
        if (!agent.hookDelivered) {
          agents.broadcast({ type: 'agentToolsClear', id: agentId });
        }
      }

      if (agent.leadAgentId === undefined && record.isSidechain !== true) {
        const marks = (agent.spawnMarks ??= newSpawnMarks());
        for (const toolId of settledByCount(record, marks)) {
          console.log(`[Agent Tycoon] Agent ${agentId} background agent no longer pending by Claude Code's count: ${toolId}`);
          completeBackgroundAgent(toolId);
        }
        if (marks.pending !== undefined && marks.pending > agent.backgroundAgentToolIds.size) {
          console.log(`[Agent Tycoon] Agent ${agentId}: Claude Code counts ${marks.pending} pending background agents, ${agent.backgroundAgentToolIds.size} followed`);
        }
      }

      agent.isWaiting = true;
      agent.permissionSent = false;
      agent.hadToolsInTurn = false;
      const asked = settleQuestion(agent);
      // Skip status post when hooks already handled it (unless the question changed)
      if (!agent.hookDelivered || asked) {
        agents.broadcast({
          type: 'agentStatus',
          id: agentId,
          status: 'waiting',
          // turn_duration = the turn completed, so this is "Done".
          awaitingInput: false,
          ...(agent.questionOffset !== undefined && { question: true }),
        });
      }
    } else if (record.type === 'permission-mode') {
      applyPermissionMode(agentId, agents, record.permissionMode, permissionTimers);
    } else if (typeof record.type === 'string') {
      // Log the first occurrence of an unrecognized record type to help diagnose issues
      // where Claude Code changes JSONL format.
      noteUnknownType(agentId, record.type, Object.keys(record));
    }
  } catch {
    // Ignore malformed lines
  }
}

function processProgressRecord(
  agentId: number,
  record: Record<string, unknown>,
  agents: AgentStateStore,
  _waitingTimers: Map<number, ReturnType<typeof setTimeout>>,
  permissionTimers: Map<number, ReturnType<typeof setTimeout>>,
): void {
  const agent = agents.get(agentId);
  if (!agent) return;

  const parentToolId = record.parentToolUseID as string | undefined;
  if (!parentToolId) return;

  const data = record.data as Record<string, unknown> | undefined;
  if (!data) return;

  // bash_progress / mcp_progress: tool is actively executing, not stuck on permission.
  // Restart the permission timer to give the running tool another window.
  // Skip when hooks are active — Notification hook handles permission detection exactly.
  const dataType = data.type as string | undefined;
  if (dataType === 'bash_progress' || dataType === 'mcp_progress') {
    if (agent.activeToolIds.has(parentToolId) && !agent.hookDelivered && !agent.leadAgentId) {
      startPermissionTimer(agentId, agents, permissionTimers, exemptTools());
    }
    return;
  }

  // Verify parent is an active subagent-spawning tool (agent_progress handling)
  const parentToolName = agent.activeToolNames.get(parentToolId);
  if (!isSubagentTool(parentToolName)) return;

  const msg = data.message as Record<string, unknown> | undefined;
  if (!msg) return;

  const msgType = msg.type as string;
  const innerMsg = msg.message as Record<string, unknown> | undefined;
  const content = innerMsg?.content;
  if (!Array.isArray(content)) return;

  if (msgType === 'assistant') {
    let hasNonExemptSubTool = false;
    for (const block of content) {
      if (block.type === 'tool_use' && block.id) {
        const toolName = block.name || '';
        const status = formatToolStatus(toolName, block.input || {});
        const desc = toolDescription(block.input);
        const subPath = toolPath(block.input, record.cwd);
        // The sub-agent's own record names its real model (not the spawn's alias).
        const rawModel = innerMsg?.model;
        const subModel = typeof rawModel === 'string' && !rawModel.startsWith('<') ? rawModel : undefined;
        console.log(
          `[Agent Tycoon] Agent ${agentId} subagent tool start: ${block.id} ${status} (parent: ${parentToolId})`,
        );

        // Track sub-tool IDs
        let subTools = agent.activeSubagentToolIds.get(parentToolId);
        if (!subTools) {
          subTools = new Set();
          agent.activeSubagentToolIds.set(parentToolId, subTools);
        }
        subTools.add(block.id);

        // Track sub-tool names (for permission checking)
        let subNames = agent.activeSubagentToolNames.get(parentToolId);
        if (!subNames) {
          subNames = new Map();
          agent.activeSubagentToolNames.set(parentToolId, subNames);
        }
        subNames.set(block.id, toolName);

        if (!exemptTools().has(toolName)) {
          hasNonExemptSubTool = true;
        }

        agents.broadcast({
          type: 'subagentToolStart',
          id: agentId,
          parentToolId,
          toolId: block.id,
          status,
          ...(desc && { desc }),
          ...(subModel && { model: subModel }),
          ...(subPath && { path: subPath }),
        });
      }
    }
    if (hasNonExemptSubTool && !agent.hookDelivered) {
      startPermissionTimer(agentId, agents, permissionTimers, exemptTools());
    }
  } else if (msgType === 'user') {
    for (const block of content) {
      if (block.type === 'tool_result' && block.tool_use_id) {
        console.log(
          `[Agent Tycoon] Agent ${agentId} subagent tool done: ${block.tool_use_id} (parent: ${parentToolId})`,
        );

        // Remove from tracking
        const subTools = agent.activeSubagentToolIds.get(parentToolId);
        if (subTools) {
          subTools.delete(block.tool_use_id);
        }
        const subNames = agent.activeSubagentToolNames.get(parentToolId);
        if (subNames) {
          subNames.delete(block.tool_use_id);
        }

        const toolId = block.tool_use_id;
        setTimeout(() => {
          agents.broadcast({
            type: 'subagentToolDone',
            id: agentId,
            parentToolId,
            toolId,
          });
        }, 300);
      }
    }
    // If there are still active non-exempt sub-agent tools, restart the permission timer
    // (handles the case where one sub-agent completes but another is still stuck)
    let stillHasNonExempt = false;
    for (const [, subNames] of agent.activeSubagentToolNames) {
      for (const [, toolName] of subNames) {
        if (!exemptTools().has(toolName)) {
          stillHasNonExempt = true;
          break;
        }
      }
      if (stillHasNonExempt) break;
    }
    if (stillHasNonExempt && !agent.hookDelivered) {
      startPermissionTimer(agentId, agents, permissionTimers, exemptTools());
    }
  }
}

/**
 * Link teammates within the same team.
 * The lead is the agent with no agentName (or one already marked isTeamLead).
 * Teammates get leadAgentId pointing to the lead. If only named teammates are
 * tracked, linking waits until the lead is detected.
 */
function linkTeammates(_agentId: number, agent: AgentState, agents: AgentStateStore): void {
  const teamName = agent.teamName;
  if (!teamName) return;

  // Find all agents in this team
  const teamAgents: AgentState[] = [];
  for (const a of agents.values()) {
    if (a.teamName === teamName) {
      teamAgents.push(a);
    }
  }

  // Determine lead: always prefer the agent WITHOUT agentName (the real lead has agentName=null).
  // This handles the case where a teammate is detected first and temporarily marked as lead,
  // then the real lead joins later.
  let lead: AgentState | undefined;
  for (const a of teamAgents) {
    if (!a.agentName) {
      lead = a;
      break;
    }
  }
  if (!lead) {
    // No agent without agentName -- an already-marked lead may carry one
    for (const a of teamAgents) {
      if (a.isTeamLead) {
        lead = a;
        break;
      }
    }
  }
  if (!lead) {
    // Every tracked member carries an agentName: they are all teammates and
    // the real lead's session isn't tracked (yet). Don't badge a teammate as
    // LEAD -- this re-runs and links properly once the lead is detected.
    return;
  }

  // Update all team members: mark lead, clear stale lead flags, link teammates
  for (const a of teamAgents) {
    if (a.id === lead.id) {
      a.isTeamLead = true;
      a.leadAgentId = undefined;
    } else {
      a.isTeamLead = false;
      a.leadAgentId = lead.id;
    }
  }
}

const NOTICE_TOOL = /<tool-use-id>(.*?)<\/tool-use-id>/;
const NOTICE_TASK = /<task-id>(.*?)<\/task-id>/;
const NOTICE_SUMMARY = /<summary>([\s\S]*?)<\/summary>/;
/** The harness's own English summary (Claude Code) for a sub-agent that stopped while background
 *  work of its own still runs: it goes on when that work ends and its task id notifies again. */
const WAITING_SUMMARY = ' is waiting on its own background work';

/**
 * K1 (G6): the background spawns among `live` that a `queue-operation` enqueue ends, the one rule
 * the live parser and the re-read (liveBackgroundAgents) share. A notice ends every live spawn its
 * `<tool-use-id>` names or its `<task-id>` pairs with (`spawnOf`, `byTask`): a stopped or finished
 * notice often has no tool use id, and a resumed run's names the SendMessage call. A waiting notice
 * ends none. A notice naming a live spawn pairs its task with it.
 */
export function endedSpawns(
  content: string,
  live: ReadonlySet<string>,
  spawnOf: Map<string, string>,
  byTask?: (taskId: string) => string | undefined,
  marks?: SpawnMarks,
): string[] {
  // The notice's own fields come before `<result>`: the sub-agent's result may quote anything.
  const head = content.split('<result>', 1)[0];
  const toolId = NOTICE_TOOL.exec(head)?.[1];
  const notice = head.includes('<task-notification>');
  const taskId = notice ? NOTICE_TASK.exec(head)?.[1] : undefined;
  if (taskId && toolId && live.has(toolId)) spawnOf.set(taskId, toolId);
  const ids = [toolId, taskId && spawnOf.get(taskId), taskId && byTask?.(taskId)];
  const paired = [...new Set(ids.filter((id): id is string => !!id && live.has(id)))];
  if (NOTICE_SUMMARY.exec(head)?.[1].endsWith(WAITING_SUMMARY)) {
    if (marks) {
      if (notice && paired.length === 0) {
        marks.running.clear();
        if (toolId) marks.waiting.add(toolId);
        if (marks.waiting.size > SPAWN_EARLY_MAX) marks.waiting.delete(marks.waiting.values().next().value!);
      }
      else for (const id of paired) marks.running.delete(id);
    }
    return [];
  }
  if (marks) {
    for (const id of paired) marks.running.delete(id);
    if (notice && toolId && paired.length === 0) {
      // ponytail: the launch record follows its notice within the same parallel batch.
      marks.early.add(toolId);
      if (marks.early.size > SPAWN_EARLY_MAX) marks.early.delete(marks.early.values().next().value!);
    }
  }
  return paired;
}

export function newSpawnMarks(): SpawnMarks {
  return { running: new Set(), early: new Set(), waiting: new Set() };
}

/** The text items of a tool result, either a plain string or text blocks. */
export function textItems(content: unknown): string[] {
  if (typeof content === 'string') return [content];
  if (!Array.isArray(content)) return [];
  return content.flatMap((i) => (typeof (i as { text?: unknown })?.text === 'string' ? [(i as { text: string }).text] : []));
}

/** The task id of a successful SendMessage resume result. */
export const RESUME_RESULT_FIELD = 'resumedAgentId';
export function resumedTask(content: unknown): string | undefined {
  for (const t of textItems(content)) {
    if (!t.includes(RESUME_RESULT_FIELD)) continue;
    try {
      const o = JSON.parse(t.trim()) as { success?: unknown; resumedAgentId?: unknown } | null;
      if (o?.success === true && typeof o.resumedAgentId === 'string') return o.resumedAgentId;
    } catch {
      /* some other tool output */
    }
  }
  return undefined;
}

/** Settle followed running spawns when a version that reported counts now reports zero. */
export function settledByCount(
  rec: { pendingBackgroundAgentCount?: unknown; version?: unknown },
  marks: SpawnMarks,
): string[] {
  const n = rec.pendingBackgroundAgentCount;
  const v = rec.version;
  if (typeof n === 'number' && n > 0 && typeof v === 'string') {
    marks.countedBy = v;
    marks.pending = n;
    return [];
  }
  if (typeof v !== 'string' || v !== marks.countedBy) {
    marks.pending = undefined;
    return [];
  }
  marks.pending = 0;
  const ended = [...marks.running];
  marks.running.clear();
  return ended;
}

const ASYNC_LAUNCH_TEXT = 'Async agent launched successfully.';

/** The task id (`agentId:` line) of an async launch result, the name all its notices carry. */
export function launchTaskId(block: Record<string, unknown>): string | undefined {
  const items = Array.isArray(block.content) ? block.content : [{ text: block.content }];
  for (const { text } of items as Array<{ text?: unknown }>) {
    if (typeof text === 'string' && text.startsWith(ASYNC_LAUNCH_TEXT)) {
      return /^agentId: (\S+)/m.exec(text)?.[1];
    }
  }
  return undefined;
}

/** Check if a tool_result block indicates an async/background agent launch */
export function isAsyncAgentResult(block: Record<string, unknown>): boolean {
  const content = block.content;
  if (Array.isArray(content)) {
    for (const item of content) {
      if (
        typeof item === 'object' &&
        item !== null &&
        typeof (item as Record<string, unknown>).text === 'string' &&
        ((item as Record<string, unknown>).text as string).startsWith(ASYNC_LAUNCH_TEXT)
      ) {
        return true;
      }
    }
  } else if (typeof content === 'string') {
    return content.startsWith(ASYNC_LAUNCH_TEXT);
  }
  return false;
}

/** The text an assistant record says (its last text block), if any. */
function assistantText(content: unknown): string | undefined {
  if (typeof content === 'string') return content.trim() || undefined;
  if (!Array.isArray(content)) return undefined;
  const block = (content as Array<{ type?: unknown; text?: unknown }>)
    .filter((b) => b.type === 'text' && typeof b.text === 'string' && b.text.trim())
    .at(-1);
  return block?.text as string | undefined;
}

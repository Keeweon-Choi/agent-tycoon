/**
 * T-231: a Claude Code sub-agent's own files, as Claude Code 2.1.3xx writes them, for unit and e2e
 * tests (never used at runtime). Beside its Lead's transcript `<session>.jsonl`:
 * `<session>/subagents/agent-<id>.jsonl` (sidechain records: the Lead's prompt first, then the
 * sub-agent's text, tool calls and results; a later message from the Lead is a meta `user` record of
 * origin `coordinator` in Claude Code's template) and `agent-<id>.meta.json` (`toolUseId` names the
 * spawn; `finished: true` once it is done). Node built-ins only, so the e2e helpers can import it.
 */
import * as fs from 'fs';
import * as path from 'path';

/** One step of a sub-agent's run. */
export type SubagentStep =
  | { say: string }
  | { tool: string; input: Record<string, unknown>; result: string; failed?: boolean }
  /** The Lead writes to it while it works (Claude Code's SendMessage). */
  | { lead: string }
  /** T-241: a hook gave it context (`event`, e.g. SubagentStart or PostToolUse:Bash): the hook's output,
   *  its context and the system line, as Claude Code 2.1.339 records them. */
  | { hook: string; context: string };

export interface SubagentSpec {
  /** The hex of `agent-<id>.jsonl`. */
  agentId: string;
  /** The Lead's spawn tool_use id (the run's execution is `claude:<it>`). */
  toolUseId: string;
  prompt: string;
  description?: string;
  agentType?: string;
  /** When its first record was written (ms); each later record one second on. */
  at?: number;
  finished?: boolean;
  steps?: SubagentStep[];
}

/** A Lead's transcript under `projectsRoot` (folder and file made, empty unless it exists). */
export function leadTranscript(projectsRoot: string, project: string, sessionId: string): string {
  const file = path.join(projectsRoot, project, `${sessionId}.jsonl`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (!fs.existsSync(file)) fs.writeFileSync(file, '');
  return file;
}

/** Where a Lead transcript's sub-agents are kept. */
export const subagentsDir = (lead: string): string =>
  path.join(lead.replace(/\.jsonl$/, ''), 'subagents');

const line = (r: Record<string, unknown>) => `${JSON.stringify(r)}\n`;
/** A tool announced in a request (an `api-request-blob` block with no `text`). The strings are made up. */
export const toolAddition = (name: string) => ({
  type: 'tool_addition',
  tool: {
    type: 'tool_definition',
    definition: { name, description: `Runs ${name}.`, input_schema: { type: 'object', properties: {} }, eager_input_streaming: false },
  },
});
const COORDINATOR = (text: string) =>
  `The coordinator sent a message while you were working:\n${text}\n\nAddress this before completing your current task.`;

/** The JSONL lines of `steps`, numbered from `from` (uuids `<agentId>-<n>`), at `at` + n seconds. */
export function subagentLines(
  spec: Pick<SubagentSpec, 'agentId'>,
  steps: SubagentStep[],
  from: number,
  at: number,
): string {
  let n = from;
  const base = () => {
    const i = n++;
    return {
      isSidechain: true,
      agentId: spec.agentId,
      uuid: `${spec.agentId}-${i}`,
      timestamp: new Date(at + i * 1000).toISOString(),
    };
  };
  return steps
    .map((s) => {
      if ('say' in s)
        return line({
          ...base(),
          type: 'assistant',
          message: {
            role: 'assistant',
            content: [{ type: 'text', text: s.say }],
            stop_reason: 'end_turn',
          },
        });
      if ('hook' in s) {
        const event = s.hook.split(':')[0];
        const out = JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: s.context } });
        const ctx = `${s.hook} hook additional context: ${s.context}`;
        const toolUseID = `toolu_${spec.agentId}${n}`;
        const blob = (message: Record<string, unknown>) =>
          line({ type: 'api-request-blob', agentId: spec.agentId, hash: `h${n}`, sessionId: 'sess', message });
        return (
          line({ ...base(), type: 'attachment', attachment: { type: 'hook_success', hookName: s.hook, hookEvent: event, toolUseID, command: 'agty subagent-hook', content: '', stdout: out, stderr: '', exitCode: 0, durationMs: 40 } }) +
          line({ ...base(), type: 'attachment', attachment: { type: 'hook_additional_context', content: [s.context], hookName: s.hook, hookEvent: event, toolUseID }, rendered: [{ content: ctx }], renderedRole: 'system' }) +
          // The copy in the next request, as 2.1.339-340 write it (T-280): the start's beside the tools the
          // sub-agent is given, a tool call's alone, SubagentStop's as a user message's system reminder.
          (event === 'SubagentStart'
            ? blob({ role: 'system', content: [{ type: 'text', text: ctx }, ...['Bash', 'Read', 'Edit', 'Grep'].map(toolAddition)], output_config: { effort: 'high' } })
            : event === 'SubagentStop'
              ? blob({ role: 'user', content: [{ type: 'text', text: `<system-reminder>\n${ctx}\n</system-reminder>` }] })
              : blob({ role: 'system', content: [{ type: 'text', text: ctx }] }))
        );
      }
      if ('lead' in s)
        return line({
          ...base(),
          type: 'user',
          isMeta: true,
          origin: { kind: 'coordinator' },
          message: { role: 'user', content: COORDINATOR(s.lead) },
        });
      const id = `toolu_${spec.agentId}${n}`;
      return (
        line({
          ...base(),
          type: 'assistant',
          message: {
            role: 'assistant',
            content: [{ type: 'tool_use', id, name: s.tool, input: s.input }],
          },
        }) +
        line({
          ...base(),
          type: 'user',
          message: {
            role: 'user',
            content: [
              {
                type: 'tool_result',
                tool_use_id: id,
                content: s.result,
                ...(s.failed && { is_error: true }),
              },
            ],
          },
        }) +
        // Claude Code's own bookkeeping between steps: never a message.
        line({ type: 'api-request', requestId: `req-${n}`, timestamp: new Date(at).toISOString() })
      );
    })
    .join('');
}

/** Writes a sub-agent's transcript and meta beside `lead`. Returns both paths and how many records it holds. */
export function writeSubagent(
  lead: string,
  spec: SubagentSpec,
): { file: string; meta: string; next: number } {
  const dir = subagentsDir(lead);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `agent-${spec.agentId}.jsonl`);
  const meta = path.join(dir, `agent-${spec.agentId}.meta.json`);
  const at = spec.at ?? Date.parse('2026-12-03T01:00:00Z');
  const prompt = line({
    isSidechain: true,
    agentId: spec.agentId,
    uuid: `${spec.agentId}-0`,
    parentUuid: null,
    timestamp: new Date(at).toISOString(),
    type: 'user',
    message: { role: 'user', content: spec.prompt },
  });
  const steps = spec.steps ?? [];
  fs.writeFileSync(file, prompt + subagentLines(spec, steps, 1, at));
  fs.writeFileSync(
    meta,
    JSON.stringify({
      agentType: spec.agentType ?? 'general-purpose',
      description: spec.description ?? '',
      toolUseId: spec.toolUseId,
      spawnDepth: 1,
      ...(spec.finished && { finished: true }),
    }),
  );
  return { file, meta, next: 1 + steps.reduce((k, s) => k + ('tool' in s ? 2 : 1), 0) };
}

/** Appends steps to a written sub-agent (numbering on from `next`). Returns the next number. */
export function appendSubagent(
  file: string,
  spec: Pick<SubagentSpec, 'agentId' | 'at'>,
  steps: SubagentStep[],
  next: number,
): number {
  fs.appendFileSync(
    file,
    subagentLines(spec, steps, next, spec.at ?? Date.parse('2026-12-03T01:00:00Z')),
  );
  return next + steps.reduce((k, s) => k + ('tool' in s ? 2 : 1), 0);
}

/** Marks the sub-agent finished in its meta, as Claude Code does when it is done. */
export function finishSubagent(meta: string): void {
  const j = JSON.parse(fs.readFileSync(meta, 'utf8')) as Record<string, unknown>;
  fs.writeFileSync(meta, JSON.stringify({ ...j, finished: true }));
}

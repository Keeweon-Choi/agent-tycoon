/**
 * The local control channel (T-0019, agent-tycoon/docs/design/agty-cli.md §7): how the
 * `agty` CLI reaches the daemon. ~/.config/agent-tycoon/engine.sock (a Unix
 * socket, 0600, made under another name and renamed into place) on Linux and
 * macOS, a per-user pipe on Windows (configPath.cjs controlEndpoint). Only the same OS user
 * reaches it; the web UI never does. One JSON line per connection each way:
 * {v, cmd, cwd, source, token?, args} in, the CLI's JSON result out.
 *
 * Identity (S7): `token` is the caller's AGTY_AGENT_TOKEN (agentTokens.ts);
 * a valid one makes the caller that project, whatever its cwd, `--from` or
 * source say. Without one the caller is an unidentified local process (S4.1):
 * it sends as UNIDENTIFIED_FROM (never a project's name nor unnamed), and the
 * app's own sources (OWNER_SOURCE) are never accepted here, so nothing that
 * comes over this socket is typed under the owner's header.
 *
 * Owner (SEC-CONTROL, security.md §8): `owner` is the token in `<config>/owner-token`
 * (controlIdentity.cjs). Only it unlocks the owner's commands (worker, project remove, trust,
 * stop-agents, `task mode <m>`, renew and rename of any project; an agent renames only itself); task writes and worktree need it or an agent token. An
 * agent token wins over it. A caller with neither is unidentified and gets the least: never more
 * than an agent. Before
 * this, a missing token meant the owner's power, so an agent that dropped AGTY_AGENT_TOKEN had it.
 * S3-3: a token this daemon issued and later replaced or dropped (a session an earlier conversation
 * left running), or any token it does not know once a start lost its hashes, is never the owner,
 * whatever owner token comes with it. Another daemon's token (a runner's temp HOME) still is.
 * ponytail: same-OS-user processes can read owner-token; a guardrail, not a boundary.
 */
import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';

import { koText } from '../../../../core/src/agent-tycoon/serverText.js';
import type {
  EngineAction,
  EngineActionKind,
  EngineActionResult,
  EngineProject,
} from '../../../../core/src/messages.js';
import { CONTROL_LONG_MS, CONTROL_PERMISSION_MS } from '../../constants.js';
import { CLI_NAME } from '../cliName.js';
import { controlEndpoint } from '../configPath.js';
import { jobDescription } from '../jobNames.js';
import { ALL_GROUP_ID, ALL_GROUP_NAME } from './groups.js';
import { CLAUDE_PTY_PROVIDER } from './registry.js';

const WORKER_OPS: EngineActionKind[] = ['add', 'edit', 'remove', 'start', 'stop', 'restart', 'promote'];
const WORKER_FIELDS = ['project', 'role', 'folder', 'model', 'permissionMode', 'effort', 'title', 'provider', 'inheritFrom'] as const;
const WORKER_USAGE =
  `사용법: ${CLI_NAME} worker list | worker add <프로젝트> <이름> [--role worker|reviewer] [--provider claude|codex] [--folder F] [--model M] [--permission-mode P] [--effort E] [--inherit ~<지운 에이전트>] | worker edit <이름> [같은 옵션] | worker remove <이름> [--purge] | worker start|stop|restart <이름> | worker promote <이름> [--old stop]`;

/** SEC-CONTROL: what an unidentified caller hears when it asks for an owner command. */
export const OWNER_NEEDED = `주인 확인이 안 돼요: 에이전트·작업 밖의 터미널에서 ${CLI_NAME} 를 실행하세요(owner-token)`;

/** S3-3: an owner command from a token that is not a live agent's. */
export const STALE_TOKEN = `이 프로세스의 AGTY_AGENT_TOKEN 은 지금 이 데몬이 아는 에이전트의 것이 아니에요(다시 시작되기 전 세션의 토큰이거나, 이 데몬이 준 적 없는 토큰). 이런 프로세스에서는 이 명령을 쓸 수 없어요. 주인이라면 에이전트·작업 밖의 터미널에서 ${CLI_NAME} 를 실행하세요`;

/** S3-11: an agent's `job`/`codex --project` naming another project. */
export const OTHER_PROJECT_WORK = `에이전트는 자기 프로젝트의 작업만 시작할 수 있어요. 다른 프로젝트의 일은 그 프로젝트의 리드에게 부탁하세요(${CLI_NAME} send <프로젝트> '<부탁>')`;

/** S4.1: the sender an unidentified caller (an `agty job`, a Codex worker) is shown as. Not a
 *  project name (NAME_RE), so it is never the owner's unnamed words nor an agent it does not hold. */
export const UNIDENTIFIED_FROM = '(cli)';

/** T-109: `job --notify` from a caller that is no agent. */
export const NOTIFY_NEEDS_AGENT = `--notify 는 에이전트 세션에서만 쓸 수 있어요(끝났다고 알려 줄 에이전트가 없어요). 사용자 터미널에서는 ${CLI_NAME} jobs 로 확인하세요`;

const RENAME_USAGE = `사용법: ${CLI_NAME} rename [--project <지금 이름>] <새 이름>`;
const PROJECT_USAGE = `사용법: ${CLI_NAME} project remove <프로젝트> [--purge]`;
const MOVE_PTY_USAGE = `사용법: ${CLI_NAME} move-pty <이름> | move-pty --all | move-pty --stop`;
const TRUST_USAGE = `사용법: ${CLI_NAME} trust [--start] <프로젝트 이름 또는 폴더>`;

const REQUEST_MAX = 1024 * 1024;
/** How long a request of these may stay quiet on its socket (every other one: 120 s). */
const LONG_COMMANDS = new Map([
  ['permission-hook', CONTROL_PERMISSION_MS],
  ['move-pty', CONTROL_LONG_MS],
]);
const SOURCE_RE = /^[A-Za-z0-9._:-]{1,64}$/;
/** Sources only the app's authenticated routes inside the daemon may use (the owner's headers). */
export const OWNER_SOURCE = /^(messenger|gui):/;
/** T-241: a sub-agent's id as a hook's `agent_id` gives it (workView.ts AGENT_FILE). */
const SUBAGENT_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** An engine project name (registry NAME_RE). */
const NAME_RE = /^[A-Za-z0-9가-힣][A-Za-z0-9가-힣._-]{0,40}$/;

export function controlPath(
  home = os.homedir(),
  platform: NodeJS.Platform = process.platform,
  user = os.userInfo().username,
): string {
  return controlEndpoint(home, platform, user);
}

export type ControlCode =
  'bad_request' | 'usage' | 'unknown_project' | 'no_project' | 'daemon_error' | 'no_agent';
export type Reply = Record<string, unknown> & { ok: boolean };
export const refuse = (code: string, error: string): Reply => ({ ok: false, code, error });

export interface ControlRequest {
  cmd: string;
  cwd: string;
  source: string;
  /** The caller's AGTY_AGENT_TOKEN, when it sent one (unchecked here). */
  token?: string;
  /** The owner token the owner's CLI sent (unchecked here). */
  owner?: string;
  args: Record<string, unknown>;
}

/** A request line, checked; a refusal when it is not one. */
export function parseControl(line: string): ControlRequest | Reply {
  let j: Record<string, unknown>;
  try {
    j = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return refuse('bad_request', '요청을 읽지 못했습니다');
  }
  if (!j || typeof j !== 'object' || j.v !== 1 || typeof j.cmd !== 'string')
    return refuse('bad_request', '요청을 읽지 못했습니다');
  if (typeof j.cwd !== 'string' || !path.isAbsolute(j.cwd))
    return refuse('bad_request', '현재 폴더가 없습니다');
  const args = j.args && typeof j.args === 'object' ? (j.args as Record<string, unknown>) : {};
  const claimed = typeof j.source === 'string' && SOURCE_RE.test(j.source) ? j.source : 'cli';
  // The owner's sources are the app's; a caller here is at most a local CLI.
  const source = OWNER_SOURCE.test(claimed) ? 'cli' : claimed;
  const token = typeof j.token === 'string' && j.token.length <= 256 ? j.token : undefined;
  const owner = typeof j.owner === 'string' && j.owner.length <= 256 ? j.owner : undefined;
  return { cmd: j.cmd, cwd: j.cwd, source, ...(token && { token }), ...(owner && { owner }), args };
}

/** A sender or project name given on the command line, when it can be one. */
export const projectName = (x: unknown): string | null =>
  typeof x === 'string' && NAME_RE.test(x) ? x : null;

export interface ControlDeps {
  /** Every agent's name (D3: each project's Lead, named as the project, and the Workers). */
  names(): string[];
  /** S7: the agent a AGTY_AGENT_TOKEN was issued to (a Lead or a Worker), or null (forged, stale, none). */
  agentOf?(token: string): string | null;
  /** S3-3: a token that is no agent now but was this daemon's (replaced, dropped, or any unknown
   *  one once its hashes were lost: AgentTokens.wasOurs). Its caller is never the owner. */
  wasOurs?(token: string): boolean;
  /** SEC-CONTROL: `credential` is the owner token (controlIdentity.cjs ownerTokenMatches). None: nobody is the owner. */
  isOwner?(credential: string): boolean;
  /** D3: the project an agent works for (a Lead's is its own name): jobs, Codex tasks and
   *  작업 현황 stay attributed to the project. */
  projectOf?(name: string): string | null;
  /** T-296: the project of Task `id`, or null when there is no such Task. Unset: `--task` is not scoped. */
  taskProject?(id: string): string | null;
  /** D3: `agty worker …`, the office's engine action (the owner's CLI only). */
  engineAction?(req: EngineAction): Promise<EngineActionResult>;
  workers?(): EngineProject[];
  /** The engine project whose folder holds `cwd` (longest wins), or null. */
  projectAt(cwd: string): string | null;
  send(req: {
    to: string;
    text: string;
    ifIdle: boolean;
    from: string | null;
    source: string;
  }): Promise<Reply>;
  /** A room post fans out through the same Messenger queue. */
  groupPost?(req: { room: string; text: string; from: string | null; source: string; owner?: true }): Promise<Reply>;
  groups?(): Reply;
  groupRead?(room: string, n: number): Reply;
  job(req: {
    cmd: string;
    desc?: string | null;
    cwd: string;
    project: string | null;
    tty: boolean;
    path?: string;
    source: string;
    gpu?: { vramGib: number | null; exclusive: boolean; label: string | null };
    /** D6: the task this job becomes an Execution of. */
    task?: string | null;
    /** T-109: the agent (the caller's token) to tell once when it ends. */
    notify?: string;
  }): Reply | Promise<Reply>;
  jobs(all: boolean): Reply;
  /** `agty codex …` (T-0021): start a task, or (no spec) list them. */
  codex(req: {
    spec: string;
    model: string | null;
    effort?: string | null;
    worktree: boolean;
    /** `--name`: the worktree's branch name (`feat/iso-billboard`). */
    name?: string | null;
    /** The user's one-line description: the run's title in its cards and notices. */
    desc?: string | null;
    project: string | null;
    cwd: string;
    path?: string;
    source: string;
    /** D6: the task this Codex task becomes an Execution of. */
    task?: string | null;
  }): Promise<Reply>;
  codexList(all: boolean): Reply;
  /** `agty hw`: the daemon's latest HW sample (`{ok, hw}`), or a `no_sample` refusal. */
  hw(): Promise<Reply>;
  /** Read-only one-screen snapshot for `agty status`. */
  status?(): Promise<Reply> | Reply;
  /** Owner-only bulk stop used immediately before a manager uninstall. */
  stopAgents?(): Promise<Reply> | Reply;
  stop(target: string, source: string): Reply;
  renew(name: string, handoff: string, file: string | null, source: string): Reply;
  /** RENAME: `agty rename`, applied once the agent's turn is over (Engine.rename). */
  rename?(name: string, to: string, source: string): Reply;
  /** C5a: one MCP tool call by `agent` (always the token's agent: mcpTools.ts). */
  mcp?(agent: string, tool: string, input: unknown): Promise<Record<string, unknown>>;
  /** W2: `agty worktree new|list` (taskWorktree.ts); an agent's token keeps it to its project. */
  worktree?(
    args: Record<string, unknown>,
    who: { by: string; project: string | null; agent: string | null },
  ): Promise<Reply>;
  /** AUTO-TRUST: `agty trust [--start]`, Claude's folder trust question answered for a registered
   *  project (by name or folder), then optionally started (Engine.trustProject). */
  trust?(target: { name?: string; folder?: string }, start: boolean): Promise<Reply>;
  /** TERM-P3: `agty move-pty --all` starts the queue that moves every agent into the PTY host; `--stop` ends it. */
  moveAll?(stop: boolean): { ok: true; total?: number } | { ok: false; error?: string };
  /** TERM-P3: a PTY agent's PermissionRequest hook (`agty permission-hook`): the owner's
   *  answer, or null (no answer in time, or no card for it: Claude shows its own dialog). */
  permission?(
    agent: string,
    ask: { tool: string; input: Record<string, unknown>; waitMs?: number; askedAt?: number },
  ): Promise<'allow' | 'deny' | null>;
  /** T-241: a PTY agent's sub-agent hook (`agty subagent-hook`): `event` fired inside its sub-agent
   *  (`agent`: what that sub-agent is to read, the owner's mark announced or his words), or its own at the
   *  end of a spawn (`spawn`, a foreground result) or a sub-agent (`ended`, a background report: what the
   *  owner wrote to it directly); null when there is nothing. */
  subagentHook?(
    agent: string,
    event: string,
    on: { agent: string } | { spawn: string } | { ended: string },
  ): string | null;
  /** `agty task …` (DEV-BOARD): `by` is the caller (its token's project, else its source). */
  task?(
    args: Record<string, unknown>,
    who: { by: string; project: string | null; agent: string | null },
  ): Reply;
}

const str = (x: unknown): string | null => (typeof x === 'string' ? x : null);

/** One CLI request, answered as the CLI prints it (agty-cli.md §4). */
export async function answerControl(req: ControlRequest, d: ControlDeps): Promise<Reply> {
  const a = req.args;
  const unknown = (name: string) =>
    refuse('unknown_project', `'${name}' 프로젝트가 없습니다: ${d.names().join(' ')}`);
  // The token's project wins, then the project the caller stands in; a given
  // name only stands in for neither.
  const agent = req.token && d.agentOf ? d.agentOf(req.token) : null;
  // S3-3: an earlier session's token (or any unknown one after a loss) is this daemon's, unidentified.
  const stale = !agent && !!req.token && !!d.wasOurs?.(req.token);
  // SEC-CONTROL: an agent's token wins; without one, only the owner token makes the owner.
  const owner = !agent && !stale && !!req.owner && !!d.isOwner?.(req.owner);
  // The owner's commands: only a live agent hears its command-specific reason.
  const ownerOnly = (agentWhy: string) =>
    refuse('forbidden', agent ? agentWhy : stale ? STALE_TOKEN : OWNER_NEEDED);
  const here = agent ?? d.projectAt(req.cwd);
  const has = (key: 'from' | 'project') => a[key] !== undefined && a[key] !== null;
  const given = (key: 'from' | 'project') => (has(key) ? projectName(a[key]) : null);
  // D3: a Worker's jobs, Codex tasks and 작업 현황 belong to its project.
  const projectOf = (name: string | null) => (name && d.projectOf ? d.projectOf(name) : name);
  // job, codex: the project the work counts for (its log, its GPU lease, its notices). S3-11: an
  // agent's token names only its own project (a Worker's is its Lead's); the owner and an
  // unidentified caller any registered one.
  const workProject = (): Reply | { project: string | null } => {
    if (!has('project')) return { project: projectOf(here) };
    const name = given('project');
    if (!name || !d.names().includes(name)) return unknown(String(a.project));
    const project = projectOf(name);
    if (agent && project !== projectOf(agent)) return refuse('forbidden', OTHER_PROJECT_WORK);
    return { project };
  };
  // T-296: job, codex --task: with an agent's token the Task is one of its own project (a Worker's is its
  // Lead's), as `agty task` and the MCP Task tools have it. An unknown id keeps the start's own refusal; the
  // owner and an unidentified caller name any Task, as before.
  const foreignTask = (): Reply | null => {
    const id = str(a.task);
    const of = agent && id ? (d.taskProject?.(id) ?? null) : null;
    return of !== null && of !== projectOf(agent)
      ? refuse('out_of_scope', koText('task_other_project', { task: id! }))
      : null;
  };
  // S4.2: an agent token reaches only the rooms it is in, as the MCP room tools (mcpTools.room);
  // an unidentified caller (every `agty job`, a forged token) is in none but the all-members
  // room, so it reaches nothing an agent cannot. Only the owner skips the check. An unknown room
  // is left to the room store to refuse.
  const notMember = (room: string): Reply | null => {
    if (owner || room === ALL_GROUP_ID || room === ALL_GROUP_NAME) return null;
    const list = d.groups?.().groups as Array<{ id?: unknown; name?: unknown; members?: unknown }> | undefined;
    const found = list?.find((g) => g.id === room || g.name === room);
    if (list && !found) return null;
    return agent && Array.isArray(found?.members) && found.members.includes(agent)
      ? null
      : refuse('out_of_scope', `'${room}' 단톡방의 구성원이 아니에요`);
  };
  switch (req.cmd) {
    case 'send': {
      const text = str(a.text);
      const room = str(a.group);
      const to = str(a.to);
      if ((!to && !room) || text === null)
        return refuse('usage', `사용법: ${CLI_NAME} send [--if-idle] [--group <방>] <프로젝트|메시지>`);
      if (to && room) return refuse('usage', '프로젝트와 --group 을 같이 쓸 수 없어요');
      if (has('from') && given('from') === null)
        return refuse('usage', '--from 이름이 올바르지 않습니다');
      if (room) {
        if (!d.groupPost) return refuse('daemon_error', '단톡방을 쓸 수 없어요');
        const outside = notMember(room);
        if (outside) return outside;
        // A room header names its sender: the boss's own name and the app sources are not for the CLI.
        const source = OWNER_SOURCE.test(req.source) ? 'cli' : req.source;
        // E1.5: the owner's post is named for the folder it stands in but is not that agent's count.
        return d.groupPost({ room, text, from: owner || agent ? here ?? given('from') : UNIDENTIFIED_FROM, source, ...(owner && { owner: true as const }) });
      }
      // TOKEN-GUARD (TG-09): an agent's own token naming the target is a self-send (refused by the
      // messenger). The owner standing in the target's own folder sends unnamed, as before.
      // S4.1: an unidentified caller (no agent token, no owner token: every `agty job`) names no
      // agent (cwd, --from) and never sends the owner's unnamed words.
      const from = here ?? given('from');
      return d.send({
        to: to!,
        text,
        ifIdle: a.ifIdle === true,
        from: agent ? from : !owner ? UNIDENTIFIED_FROM : here === to ? null : from,
        // parseControl already refused the app's sources; this guards direct callers too.
        source: OWNER_SOURCE.test(req.source) ? 'cli' : req.source,
      });
    }
    case 'groups': {
      const room = str(a.read);
      if (room) {
        const n = a.n === undefined ? 50 : a.n;
        if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > 500)
          return refuse('usage', '-n 은 1~500 정수예요');
        const outside = notMember(room);
        if (outside) return outside;
        return d.groupRead ? d.groupRead(room, n) : refuse('daemon_error', '단톡방을 읽을 수 없어요');
      }
      return d.groups ? d.groups() : refuse('daemon_error', '단톡방을 읽을 수 없어요');
    }
    case 'job': {
      const cmd = str(a.cmd);
      if (!cmd)
        return refuse('usage', `사용법: ${CLI_NAME} job [-t] [-d <설명>] [--project <이름>] <명령>`);
      let desc: string | null;
      try {
        desc = jobDescription(a.desc);
      } catch {
        return refuse('usage', '설명은 줄바꿈 없이 80자 이하여야 합니다');
      }
      // T-109: --notify tells the caller itself, so it needs an agent identity (a token this
      // daemon issued). The owner's terminal and a job's shell have none: nothing starts.
      if (a.notify === true && !agent) return refuse('no_agent', NOTIFY_NEEDS_AGENT);
      const work = workProject();
      if ('ok' in work) return work;
      const { project } = work;
      const foreign = foreignTask();
      if (foreign) return foreign;
      const gpu = a.gpu && typeof a.gpu === 'object' ? (a.gpu as Record<string, unknown>) : null;
      const vram = gpu?.vramGib ?? null;
      if (gpu && vram !== null && !(typeof vram === 'number' && Number.isFinite(vram) && vram >= 0))
        return refuse('usage', '--vram 은 GiB 숫자입니다');
      const started = await d.job({
        cmd,
        desc,
        cwd: req.cwd,
        project,
        tty: a.tty === true,
        ...(str(a.path) && { path: str(a.path)! }),
        source: req.source,
        ...(str(a.task) && { task: str(a.task) }),
        ...(a.notify === true && agent && { notify: agent }),
        ...(gpu && {
          gpu: {
            vramGib: vram as number | null,
            exclusive: gpu.exclusive === true,
            label: str(gpu.label)?.slice(0, 200) ?? null,
          },
        }),
      });
      // The caller sees who will be told (an older daemon, which ignores the flag, shows none).
      return started.ok && a.notify === true ? { ...started, notify: agent } : started;
    }
    case 'codex': {
      if (a.list === true) return d.codexList(a.all === true);
      const spec = str(a.spec);
      if (!spec)
        return refuse(
          'usage',
          `사용법: ${CLI_NAME} codex [-m <모델>] [-e <강도>] [-d <설명>] [--worktree [--name <브랜치>]] [--project <이름>] <명세 파일>`,
        );
      let desc: string | null;
      try {
        desc = jobDescription(a.desc);
      } catch {
        return refuse('usage', '설명은 줄바꿈 없이 80자 이하여야 합니다');
      }
      const work = workProject();
      if ('ok' in work) return work;
      const { project } = work;
      const foreign = foreignTask();
      if (foreign) return foreign;
      return d.codex({
        spec,
        model: str(a.model),
        effort: str(a.effort),
        worktree: a.worktree === true,
        ...(str(a.name) && { name: str(a.name)! }),
        desc,
        project,
        cwd: req.cwd,
        ...(str(a.path) && { path: str(a.path)! }),
        source: req.source,
        ...(str(a.task) && { task: str(a.task) }),
      });
    }
    case 'jobs':
      return d.jobs(a.all === true);
    case 'hw':
      return d.hw();
    case 'status':
      return d.status ? d.status() : refuse('daemon_error', '상태를 읽을 수 없어요');
    case 'stop-agents':
      // An agent token represents one project.  It must never acquire the
      // owner's ability to stop every project and background job.
      if (!owner) return ownerOnly('에이전트는 모든 작업을 멈출 수 없어요');
      return d.stopAgents
        ? d.stopAgents()
        : refuse('daemon_error', '에이전트를 멈출 수 없어요');
    case 'stop': {
      const target = str(a.target);
      if (!target) return refuse('usage', `사용법: ${CLI_NAME} stop <작업 id 또는 pid>`);
      return d.stop(target, req.source);
    }
    case 'renew': {
      // S4.1: an agent renews itself (or its Workers, below), the owner any; nobody else.
      if (!owner && !agent) return ownerOnly('');
      let name = here;
      if (has('project')) {
        name = given('project');
        if (!name || !d.names().includes(name)) return unknown(String(a.project));
        // S-06: an agent token renews only itself or its own Workers (the owner keeps --project).
        if (!owner && name !== here && projectOf(name) !== here)
          return ownerOnly('에이전트는 다른 프로젝트를 환생시킬 수 없어요');
      }
      if (!name)
        return refuse(
          'no_project',
          '어느 프로젝트인지 모릅니다: 프로젝트 폴더에서 부르거나 --project <이름>을 주세요',
        );
      return d.renew(name, str(a.text) ?? '', str(a.file), req.source);
    }
    case 'rename': {
      // An agent renames itself (its token); the owner anyone; nobody else.
      const to = str(a.to);
      if (!to) return refuse('usage', RENAME_USAGE);
      if (!owner && !agent) return ownerOnly('');
      let name = agent;
      if (has('project')) {
        name = given('project');
        if (!name || !d.names().includes(name)) return unknown(String(a.project));
      }
      if (!name) return refuse('no_project', `어느 에이전트인지 모릅니다: --project <지금 이름>을 주세요`);
      if (!owner && name !== agent) return ownerOnly('에이전트는 다른 에이전트의 이름을 바꿀 수 없어요');
      if (!d.rename) return refuse('daemon_error', '이름을 바꿀 수 없어요');
      const r = d.rename(name, to, req.source);
      return r.ok ? { ok: true, name, to, rename: 'pending' } : r;
    }
    case 'project': {
      // The owner's: a project (its Lead and its Workers) out of the list; --purge its data too.
      if (!owner) return ownerOnly('에이전트는 프로젝트를 지울 수 없어요');
      if (!d.engineAction || !d.workers) return refuse('daemon_error', '프로젝트를 다룰 수 없어요');
      const name = projectName(a.name);
      if (a.op !== 'remove' || !name) return refuse('usage', PROJECT_USAGE);
      if (!d.names().includes(name) || d.workers().some((w) => w.name === name)) return unknown(name);
      const r = await d.engineAction({
        type: 'engineAction',
        requestId: `cli-${Date.now()}`,
        action: 'remove',
        name,
        ...(a.purge === true && { purge: true }),
      });
      return r.ok ? { ok: true, name, action: 'remove', ...(r.note && { note: r.note }) } : refuse('refused', r.error ?? '');
    }
    case 'mcp': {
      // C5a: the MCP adapter's calls. Identity is the token's agent only: no cwd, no --from.
      if (!agent)
        return refuse('no_identity', 'no agent token, or one this daemon did not issue (restart the session)');
      const tool = str(a.tool);
      if (!tool) return refuse('bad_request', 'tool is required');
      if (!d.mcp) return refuse('daemon_error', 'agent tools are not available');
      const result = await d.mcp(agent, tool, a.input);
      return { ok: !('error' in result), result };
    }
    case 'task':
      // Writes are the owner's and an agent's (a Lead reports its own work); a mode change the owner's.
      if (!owner && !agent && !['list', 'show', 'mode'].includes(String(a.op))) return ownerOnly('');
      if (!owner && a.op === 'mode' && a.mode !== undefined && a.mode !== '')
        return ownerOnly('에이전트는 위임 모드를 바꿀 수 없어요');
      return d.task
        ? d.task(a, { by: agent ?? req.source, project: projectOf(here), agent })
        : refuse('daemon_error', '작업 현황을 쓸 수 없어요');
    case 'worktree':
      if (!owner && !agent) return ownerOnly('');
      return d.worktree
        ? d.worktree(a, { by: agent ?? req.source, project: projectOf(here), agent })
        : refuse('daemon_error', 'worktree 를 다룰 수 없어요');
    case 'trust': {
      // A person typed it: an agent (its token) never answers a trust question, as at the MCP tools.
      if (!owner) return ownerOnly('에이전트는 폴더 신뢰에 답할 수 없어요');
      if (!d.trust) return refuse('daemon_error', '폴더 신뢰를 다룰 수 없어요');
      // Exactly one of them: a project name, or an absolute folder (the CLI resolves it).
      const name = projectName(a.name);
      const folder = str(a.folder);
      const target =
        a.folder === undefined && name
          ? { name }
          : a.name === undefined && folder && path.isAbsolute(folder)
            ? { folder }
            : null;
      if (!target) return refuse('usage', TRUST_USAGE);
      return d.trust(target, a.start === true);
    }
    case 'permission-hook': {
      // Only the asking session itself (its token): nobody answers another agent's dialog from here.
      if (!agent || !d.permission) return refuse('forbidden', '에이전트 세션의 권한 요청만 받아요');
      const tool = str(a.tool);
      if (!tool) return refuse('usage', 'tool 이 없습니다');
      const input = a.input && typeof a.input === 'object' && !Array.isArray(a.input) ? (a.input as Record<string, unknown>) : {};
      // FIX-PERM-RESTART: a hook asking again after our restart has only the rest of its time.
      const waitMs = typeof a.waitMs === 'number' && Number.isFinite(a.waitMs) ? a.waitMs : undefined;
      // T-272: when the hook first asked (its card's `since`, kept across our restarts).
      const askedAt = typeof a.askedAt === 'number' && Number.isFinite(a.askedAt) ? a.askedAt : undefined;
      const decision = await d.permission(agent, {
        tool: tool.slice(0, 200),
        input,
        ...(waitMs !== undefined && { waitMs }),
        ...(askedAt !== undefined && { askedAt }),
      });
      return { ok: true, decision };
    }
    case 'subagent-hook': {
      // T-241: only the session the sub-agent runs in (its token): nobody reads another's words.
      if (!agent || !d.subagentHook) return refuse('forbidden', '에이전트 세션의 훅만 받아요');
      const event = str(a.event);
      const ok = (k: 'agent' | 'spawn' | 'ended') => {
        const v = str(a[k]);
        return v && SUBAGENT_ID.test(v) ? v : null;
      };
      const [id, spawn, ended] = [ok('agent'), ok('spawn'), ok('ended')];
      const on = id ? { agent: id } : spawn ? { spawn } : ended ? { ended } : null;
      if (!event || !on || [id, spawn, ended].filter(Boolean).length !== 1)
        return refuse('usage', 'event 와 agent·spawn·ended 중 하나가 필요합니다');
      const context = d.subagentHook(agent, event, on);
      return { ok: true, ...(context && { context }) };
    }
    case 'move-pty': {
      // TERM-P3: the owner moves one agent into our PTY host (the per-agent switch, as an edit).
      if (!owner) return ownerOnly('에이전트는 다른 에이전트를 옮길 수 없어요');
      if (!d.engineAction) return refuse('daemon_error', '에이전트를 옮길 수 없어요');
      if (a.all === true || a.stop === true) {
        if (!d.moveAll) return refuse('daemon_error', '에이전트를 옮길 수 없어요');
        const q = d.moveAll(a.stop === true);
        return q.ok ? { ok: true, ...(q.total !== undefined && { total: q.total }) } : refuse('refused', q.error ?? '');
      }
      const name = projectName(a.name);
      if (!name) return refuse('usage', MOVE_PTY_USAGE);
      if (!d.names().includes(name)) return unknown(name);
      const r = await d.engineAction({
        type: 'engineAction',
        requestId: `cli-${Date.now()}`,
        action: 'edit',
        name,
        provider: CLAUDE_PTY_PROVIDER,
      });
      return r.ok ? { ok: true, name, ...(r.note && { note: r.note }) } : refuse('refused', r.error ?? '');
    }
    case 'worker': {
      // The owner's command: an agent (its token) does not make or change agents (C5/C6 will).
      if (!owner) return ownerOnly('에이전트는 Worker 를 만들거나 바꿀 수 없어요');
      if (!d.engineAction || !d.workers) return refuse('daemon_error', 'Worker 를 다룰 수 없어요');
      const op = str(a.op);
      if (op === 'list') return { ok: true, workers: d.workers() };
      const name = projectName(a.name);
      if (!op || !(WORKER_OPS as string[]).includes(op) || !name)
        return refuse('usage', WORKER_USAGE);
      if (op !== 'add' && !d.workers().some((w) => w.name === name))
        return refuse('unknown_worker', `'${name}' Worker 가 없습니다`);
      const fields: Partial<EngineAction> = {};
      for (const k of WORKER_FIELDS) {
        const v = str(a[k]);
        if (v !== null) (fields as Record<string, string>)[k] = v;
      }
      const r = await d.engineAction({
        type: 'engineAction',
        requestId: `cli-${Date.now()}`,
        action: op as EngineActionKind,
        name,
        ...(op === 'add' && { role: 'worker' }),
        ...fields,
        // D3b: what the old Lead becomes (worker unless --old stop).
        ...(op === 'promote' && { oldLead: a.oldLead === 'stop' ? 'stop' : 'worker' }),
        ...(op === 'remove' && a.purge === true && { purge: true }),
      });
      return r.ok
        ? { ok: true, name, action: op, ...(r.note && { note: r.note }) }
        : refuse('refused', r.error ?? '');
    }
    default:
      return refuse('bad_request', `모르는 명령입니다: ${req.cmd}`);
  }
}

/**
 * Listen; null when another daemon already answers on this path (it keeps it).
 * Each line goes to `handle`, whose answer goes back as one line.
 */
export async function listenControl(
  file: string,
  /** `gone`: aborted when the caller hangs up before its answer (a hook Claude ended); `written` says whether its answer line reached the socket. */
  handle: (req: ControlRequest, gone: AbortSignal, written: Promise<boolean>) => Promise<Reply>,
  log: (line: string) => void = (l) => console.log(`[agty engine] ${l}`),
  platform: NodeJS.Platform = process.platform,
): Promise<net.Server | null> {
  const server = net.createServer((socket) => {
    let buf = '';
    let done = false;
    const hungUp = new AbortController();
    let settleWritten: ((ok: boolean) => void) | null = null;
    socket.on('close', () => {
      hungUp.abort();
      settleWritten?.(false);
    });
    socket.setEncoding('utf-8');
    socket.setTimeout(120_000, () => socket.destroy());
    socket.on('error', () => settleWritten?.(false));
    socket.on('data', (chunk: string) => {
      if (done) return;
      buf += chunk;
      if (buf.length > REQUEST_MAX) {
        done = true;
        socket.end(`${JSON.stringify({ v: 1, ...refuse('bad_request', '요청이 너무 큽니다') })}\n`);
        return;
      }
      const nl = buf.indexOf('\n');
      if (nl === -1) return;
      done = true;
      const req = parseControl(buf.slice(0, nl));
      // TERM-P3: a permission hook waits for the owner, a move for a stop and a resume.
      const long = 'ok' in req ? undefined : LONG_COMMANDS.get(req.cmd);
      if (long) socket.setTimeout(long);
      let written: Promise<boolean> | undefined;
      if (!('ok' in req)) {
        let settled = false;
        written = new Promise<boolean>((resolve) => {
          settleWritten = (ok) => {
            if (settled) return;
            settled = true;
            resolve(ok);
          };
        });
      }
      const answer =
        'ok' in req
          ? Promise.resolve(req)
          : handle(req, hungUp.signal, written!).catch((err: unknown) => {
              log(`control: ${err instanceof Error ? err.message : String(err)}`);
              return refuse('daemon_error', 'agty 데몬에서 오류가 났습니다');
            });
      void answer.then((r) => {
        if (socket.destroyed) {
          settleWritten?.(false);
          return;
        }
        try {
          socket.write(`${JSON.stringify({ v: 1, ...r })}\n`, (err?: Error | null) =>
            settleWritten?.(!err),
          );
          socket.end();
        } catch {
          settleWritten?.(false);
        }
      });
    });
  });
  if (platform === 'win32') {
    // libuv makes the first pipe instance only: a name someone else holds fails here.
    if (!(await listen(server, file))) {
      log(`${file} is taken; agty commands will not reach this daemon`);
      return null;
    }
    return server;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  // An existing folder keeps its mode (often 0775): only the owner may reach or replace the socket.
  fs.chmodSync(path.dirname(file), 0o700);
  if (await answers(file)) {
    log(`${file} already answers (another agty daemon); not taking it over`);
    return null;
  }
  // Made under a private name, 0600, then renamed over a stale socket.
  const tmp = `${file}.${process.pid}.tmp`;
  fs.rmSync(tmp, { force: true });
  if (!(await listen(server, tmp))) {
    log(`cannot listen on ${tmp}`);
    return null;
  }
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, file);
  server.on('close', () => {
    try {
      if (fs.statSync(file).isSocket()) fs.rmSync(file, { force: true });
    } catch {
      /* gone */
    }
  });
  return server;
}

function listen(server: net.Server, at: string): Promise<boolean> {
  return new Promise((resolve) => {
    const onError = () => resolve(false);
    server.once('error', onError);
    server.listen(at, () => {
      server.off('error', onError);
      resolve(true);
    });
  });
}

/** Something accepts connections on `file`. */
function answers(file: string): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.connect(file);
    const end = (v: boolean) => {
      s.destroy();
      resolve(v);
    };
    s.once('connect', () => end(true));
    s.once('error', () => end(false));
    s.setTimeout(500, () => end(false));
  });
}

/**
 * TERM-P1 (ADR-0018): Claude Code run directly in our own PTY host, provider `claude-pty`
 * (protocol `pty`). No `--bg`, `claude attach`, `claude agents` or `claude stop`: the host
 * (ptyhost/) holds the PTY, so the session outlives our daemon's restart, and its sessions count
 * as the engine's held ones (kind 'background': a holder the engine drives, not a person's
 * terminal), so the engine's lifecycle stays as it is.
 *
 * Liveness from files, nothing spawned: the host's terminals.json (terminal id, pid, the
 * assignment) joined by pid to Claude's own ~/.claude/sessions/<pid>.json. Status: the session
 * file first, OSC 7501 from the host where it says more (blocked). Every start is a full one:
 * an interactive `--resume <id>` with flags keeps the id (P0 a), so revive, wake and a new host
 * are all `claude -n <name> --resume <id> [flags]`. The environment is the engine's clean one
 * without CLAUDE* and AI_AGENT (with them Claude wrote no session file and no transcript, P0),
 * plus AGTY_BIN, PATH and AGTY_AGENT_TOKEN as real variables. The permission mode is always given
 * (else the account's default applies, P0).
 *
 * Messages (deliver): a bracketed paste, then Enter as its own write once the paste had time to
 * land and shows in the input box (T-165), unless the session waits on a permission or question (held). The messenger hands over an
 * ordinary message only when the session is idle or busy with background work alone (its main
 * turn over), so a busy session file takes it too (Claude Code starts a new turn, or queues it);
 * a `now` message into a running turn goes with Claude's chat:sendNow chord instead of Enter (T-226:
 * and the boss's words due go with Enter into one).
 * MSG-RECALL (11-01 14:51: the owner's Up in this terminal recalled an older prompt, and our Enter
 * submitted it instead of the new message): the input box is read off the host's mirror first, and
 * a draft or a recalled prompt there makes the message wait (`inputBusy`); viewers' keys wait from
 * that look to Enter (PtyHostClient.typing); and only the transcript's prompt carrying the
 * message's own mark confirms it: another prompt, or none from an idle session, is `lost`. A
 * message without a mark (an inbox delivery) is confirmed by the turn starting, as before.
 *
 * Any install of Claude (TERM-P2): the terminal's pid is Claude's own for the native binary and a
 * launcher that execs (npm's Unix symlink, nvm/asdf/mise, Homebrew), but not for one that starts
 * Claude as its child (npm's Windows .cmd, bun, volta, scoop). So every start names its
 * conversation (`--session-id` we choose, or `--resume <id>`) in the terminal's meta, and a
 * terminal without `<pid>.json` is joined to the live session file with that id; the pid found
 * stays joined (claude-pids.json beside the host's list), so a /clear later does not lose it.
 *
 * TERM-P3: every new Claude agent runs here, and its permission prompts reach the owner through
 * Claude Code's PermissionRequest hook in `--settings` (permissionHooks), never off its screen.
 *
 * TERM-P2, Windows and macOS: the host listens on a named pipe on Windows (protocol.ts). Windows
 * runs the daemon under a Task Scheduler task, and ending the task (an update, a restart from
 * the manager) may end the host and its agents with it: accepted, the engine starts them again
 * with `--resume`, and the first daemon to see their terminals gone logs it once.
 */
import { Terminal as HeadlessTerminal } from '@xterm/headless';
import { spawnSync } from 'child_process';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

import { koText, refused } from '../../../../../../core/src/agent-tycoon/serverText.js';
import { compareVersions } from '../../../../../../core/src/agent-tycoon/versionCompare.js';
import {
  CLAUDE_VERSION_TIMEOUT_MS,
  DIRECT_HOOKS_MIN_VERSION,
  PTY_CLOSE_WAIT_MS,
  PTY_PASTE_BYTES_PER_MS,
  PTY_PASTE_BYTES_PER_MS_WINDOWS,
  PTY_PASTE_ENTER_MS,
  PTY_PASTE_ROWLESS_LOOKS,
  PTY_PASTE_SHOWN_MS,
  PTY_PERMISSION_HOOK_S,
  PTY_PICKER_CONFIRM_MS,
  PTY_SLASH_PICKER_MS,
  PTY_SUBAGENT_HOOK_S,
  PTY_SUBMIT_MS,
  PTY_SUBMIT_RETRIES,
  PTY_SUBMIT_RETRY_MS,
} from '../../../../constants.js';
import {
  boxShown,
  compactingOnScreen,
  draftShown,
  inputBoxTaken,
  onePastePlaceholder,
  partOfText,
  permissionDialog,
  pickerOnScreen,
} from '../../../chat.js';
import { readJson, writeJsonAtomic } from '../../../jsonFile.js';
import { processAlive, sessionFromFile, transcriptPath, turnEnded } from '../../../providers/claudeProvider.js';
import { hostLauncher, listedTerminals, PtyHostClient } from '../../../ptyhost/client.js';
import { readyToType } from '../../../ptyhost/programStatus.js';
import type { TerminalInfo } from '../../../ptyhost/protocol.js';
import { isShellTerminal, ptyhostPaths } from '../../../ptyhost/protocol.js';
import { commandArgv } from '../../../spawnJson.js';
import { versionOf } from '../../agentCapabilities.js';
import { rulesDirFor, writeCombinedRules } from '../../agentRules.js';
import { AGENT_TOKEN_ENV } from '../../agentTokens.js';
import { cleanText, lastPrompt, marksIn, tail, typedSince } from '../../messenger.js';
import type { ProjectRecord } from '../../registry.js';
import { CLAUDE_PTY_PROVIDER } from '../../registry.js';
import type { AgentProvider, DeliverResult, LiveSession, StartResult, StopResult } from '../types.js';
import {
  CLAUDE_CAPABILITIES,
  COMPACT_MARK,
  modelSwitch,
  nameMatches,
  sessionFlags,
  transcriptFillPct,
  TRUST_NEEDED,
  writeMcpConfig,
} from './claude.js';
import { sessionsDir } from './sessions.js';

export { CLAUDE_PTY_PROVIDER };

/** Claude Code's chat:sendNow (ctrl+x ctrl+s), as two key presses (chat.ts SEND_NOW). */
const SEND_NOW = ['\x18', '\x13'] as const;
const SEND_NOW_GAP_MS = 40;

export const PTY_TIMING = {
  enterMs: PTY_PASTE_ENTER_MS,
  shownMs: PTY_PASTE_SHOWN_MS,
  bytesPerMs: PTY_PASTE_BYTES_PER_MS,
  submitMs: PTY_SUBMIT_MS,
  retryMs: PTY_SUBMIT_RETRY_MS,
  retries: PTY_SUBMIT_RETRIES,
  pickerMs: PTY_PICKER_CONFIRM_MS,
  slashMs: PTY_SLASH_PICKER_MS,
  pollMs: 100,
  closeMs: PTY_CLOSE_WAIT_MS,
};

/** Variables that belong to the Claude session that started us, never to an agent's (P0). */
const SESSION_VAR = /^(CLAUDE|AI_AGENT)/i;

/** The agent's environment: `base` without session variables, with our own on top. */
export function ptyEnv(base: NodeJS.ProcessEnv, own: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) if (v !== undefined && !SESSION_VAR.test(k)) env[k] = v;
  return { ...env, ...own };
}

/**
 * TERM-P3: the session's PermissionRequest hook, the CLI beside `agtyBin` on our Node (as the status
 * line): it asks the daemon over the control socket with the session's own AGTY_AGENT_TOKEN and
 * prints the owner's 허용/거부 as the hook's decision, or nothing (Claude then shows its dialog).
 * Given in `--settings` only: no settings file is written (P0 b: it fires for this session only).
 */
export const permissionHooks = (agtyBin: string, node = process.execPath) => ({
  PermissionRequest: [
    {
      matcher: '*',
      hooks: [
        {
          type: 'command',
          command: `"${node}" "${path.join(path.dirname(agtyBin), 'agty')}" permission-hook`,
          timeout: PTY_PERMISSION_HOOK_S,
        },
      ],
    },
  ],
});

/**
 * T-241: the hooks through which the owner's words reach a running sub-agent (`agty subagent-hook`,
 * the same CLI, socket and token as the permission hook): SubagentStart tells the sub-agent the
 * owner's mark, PostToolUse (every tool call of the session; the CLI asks the daemon only for one with
 * an `agent_id`) and SubagentStop hand over its waiting words. The session's own PostToolUse of an Agent
 * call (a foreground run's result) and UserPromptSubmit of a task notification (a background run's
 * report) tell it what the owner wrote to that run directly. Only for a Claude Code that has them all
 * (DIRECT_HOOKS_MIN_VERSION); without them the words go through the agent that started it.
 */
export const subagentHooks = (agtyBin: string, node = process.execPath) => {
  const hook = [
    {
      type: 'command',
      command: `"${node}" "${path.join(path.dirname(agtyBin), 'agty')}" subagent-hook`,
      timeout: PTY_SUBAGENT_HOOK_S,
    },
  ];
  return {
    SubagentStart: [{ hooks: hook }],
    PostToolUse: [{ matcher: '*', hooks: hook }],
    SubagentStop: [{ hooks: hook }],
    UserPromptSubmit: [{ hooks: hook }],
  };
};

/** T-241: whether this `claude --version` output names a Claude Code that has subagentHooks' events. */
export const hasSubagentHooks = (version: string | undefined): boolean =>
  !!version && compareVersions(version, DIRECT_HOOKS_MIN_VERSION) >= 0;

/** `claude` argv in our PTY: the session flags, the permission mode always ('default' unset). */
export function ptyArgs(
  p: ProjectRecord,
  resume: string | undefined,
  agtyBin: string | null,
  mcpConfigFile: string | null,
  subagents = false,
): string[] {
  const extra = agtyBin
    ? { hooks: { ...permissionHooks(agtyBin), ...(subagents && subagentHooks(agtyBin)) } }
    : {};
  return sessionFlags(p, resume, agtyBin, mcpConfigFile, extra, p.permissionMode || 'default');
}

/**
 * Claude's own folder trust for `folder` or one above it (trust is inherited, P0 e), read only
 * from ~/.claude.json; null when that file cannot be read (then the start goes ahead and a
 * dialog, if any, waits in the terminal for a person).
 */
export function folderTrusted(home: string, folder: string): boolean | null {
  let projects: unknown;
  try {
    projects = (JSON.parse(fs.readFileSync(path.join(home, '.claude.json'), 'utf-8')) as { projects?: unknown })
      .projects;
  } catch {
    return null;
  }
  if (!projects || typeof projects !== 'object') return null;
  const all = projects as Record<string, { hasTrustDialogAccepted?: unknown } | undefined>;
  for (let d = path.resolve(folder); ; d = path.dirname(d)) {
    if (all[d]?.hasTrustDialogAccepted === true) return true;
    if (path.dirname(d) === d) return false;
  }
}

const assignmentOf = (p: ProjectRecord): string | undefined => (p.role ? p.assignmentId : p.leadAssignmentId);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** T-165: the box after our paste: empty, a permission dialog in its place that our message does not
 *  quote, any other drawn screen with no input row (`rowless`: a frame caught mid-redraw, or our own
 *  long text whose `❯` row scrolled off the top, a quoted permission screen too), our whole text, one paste's placeholder only (`mine`, remembered), or
 *  anything else. */
type Shown = 'empty' | 'permission' | 'rowless' | 'whole' | 'other' | { mine: string };

export interface ClaudePtyOptions {
  claudePath: string;
  home: string;
  /** The engine's clean environment (cleanEnv, sessionPath applied). */
  env: NodeJS.ProcessEnv;
  systemdRun: string | null;
  agtyBin: string | null;
  /** dist/agty-ptyhost.js, or null when this build has none. */
  hostScript: string | null;
  log: (line: string) => void;
  /** Tests: a client of their own. */
  client?: PtyHostClient;
  timing?: Partial<typeof PTY_TIMING>;
  platform?: NodeJS.Platform;
  /** Tests: Claude Code's `--version` output (default: asked of claudePath, once per file). */
  claudeVersion?: () => string;
}

export class ClaudePtyAgent implements AgentProvider {
  readonly id = CLAUDE_PTY_PROVIDER;
  readonly protocol = 'pty' as const;
  readonly capabilities = CLAUDE_CAPABILITIES;
  readonly compaction = { mark: COMPACT_MARK, fillPct: transcriptFillPct };
  readonly modelSwitch = modelSwitch;
  readonly host: PtyHostClient;
  private readonly t: typeof PTY_TIMING;
  private readonly platform: NodeJS.Platform;
  /** The dead terminals last logged (a host that ended without writing their exit). */
  private loggedGone = '';
  /** TYPIST-STALE: terminal id + text of a paste of ours no Enter has taken yet → what the box
   *  showed once it held our paste (boxShown), only when that is one paste's placeholder and
   *  nothing else (T-165: one placeholder, `[Image #1]` and a placeholder), which only our paste into the
   *  box the lock kept free can have put there; our whole text shown as itself needs no memory
   *  (boxOf knows it), and a draft with ours after it is never remembered. Exactly that reading is
   *  ours in that box, and a placeholder's `#n` is in it, so anyone's later paste reads otherwise. Kept past `unsubmitted` so the next try presses
   *  Enter on it instead of pasting a second copy. ponytail: in memory; after a daemon restart such
   *  a folded draft waits as a person's (the messenger reports a long wait, send_input_wait). */
  private readonly unsent = new Map<string, string>();
  /** T-306: the marks (terminal id + message id) of the pastes answered `unsubmitted`. Gone from the box
   *  at the next try in a session that works, a person's Enter may have queued that paste (its marks come
   *  only when the turn takes it): any paste with one of them is `unconfirmed`, never typed again, also
   *  when the batch changed meanwhile. A text without a mark is never remembered (it comes again as the
   *  same text). ponytail: in memory; across a daemon restart the messenger's guard on disk does it. */
  private readonly leftInBox = new Set<string>();
  /** Terminal id -> Claude's own pid, for a launcher that starts Claude as its child. */
  private found: Record<string, number> | null = null;
  /** Last good parse per pid: Claude Code rewrites its session file in place, so a read can land mid-write
   *  (as ClaudeSessions). Read as no session, the boss's message to a running agent went to its inbox (T-226). */
  private readonly parsed = new Map<number, unknown>();
  /** S3-1: terminals a start was refused for (unreadable session file), logged once each. */
  private readonly unsureLogged = new Set<string>();
  /** T-241: claudePath's version, by its file (path and mtime): read once per install. */
  private version: { key: string; version: string | undefined } | null = null;

  constructor(private readonly o: ClaudePtyOptions) {
    this.platform = o.platform ?? process.platform;
    // Orca's measured paste ingest: ConPTY takes a paste in far slower than a Unix PTY.
    const bytesPerMs = this.platform === 'win32' ? PTY_PASTE_BYTES_PER_MS_WINDOWS : PTY_PASTE_BYTES_PER_MS;
    this.t = { ...PTY_TIMING, bytesPerMs, ...o.timing };
    this.host =
      o.client ??
      new PtyHostClient({
        home: o.home,
        launch: hostLauncher({ home: o.home, hostScript: o.hostScript ?? '', env: o.env, systemdRun: o.systemdRun, log: o.log }),
        log: o.log,
      });
  }

  /** The host's agent terminals whose process is alive (terminals.json; a killed host leaves dead ones). */
  terminals(): TerminalInfo[] {
    // The app's shells live in the same host: never agents.
    const valid = listedTerminals(this.o.home).filter((t) => !isShellTerminal(t));
    const out = valid.filter((t) => processAlive(t.pid));
    this.noteGone(valid.filter((t) => !out.includes(t)));
    // Status (OSC 7501) lives in the host: connect once there is a terminal to hear about.
    if (out.length && !this.host.connected) void this.host.connect(false).catch(() => undefined);
    return out;
  }

  /**
   * Terminals the list still names whose process is gone, with no host connected: the host
   * ended without writing their exit (killed, or on Windows ended with the daemon's task). Logged
   * once per set; the engine starts those agents again with `--resume`.
   */
  private noteGone(gone: TerminalInfo[]): void {
    const key = gone.map((t) => t.id).sort().join(',');
    if (!gone.length || this.host.connected || key === this.loggedGone) return;
    this.loggedGone = key;
    const why =
      this.platform === 'win32'
        ? ' (Windows ends it with the daemon\'s Task Scheduler task)'
        : '';
    this.o.log(
      `PTY host ended with ${gone.length} agent terminal(s)${why}; they start again with --resume`,
    );
  }

  /** Pids our host holds, Claude's own included: the Claude provider leaves them out (one conversation, one holder). */
  pids(): Set<number> {
    return new Set(this.terminals().flatMap((t) => [t.pid, this.session(t)?.pid ?? t.pid]));
  }

  /** A terminal of the host (the chat route joins it instead of `claude attach`). */
  has(id: string): boolean {
    return this.terminals().some((t) => t.id === id);
  }

  private sessionAt(pid: number) {
    try {
      this.parsed.set(pid, JSON.parse(fs.readFileSync(path.join(sessionsDir(this.o.home), `${pid}.json`), 'utf-8')));
    } catch (err) {
      // Torn (half rewritten): what it was, if that process still runs. Anything else: no file, no session.
      if (!(err instanceof SyntaxError)) this.parsed.delete(pid);
    }
    const row = this.parsed.has(pid) ? sessionFromFile(this.parsed.get(pid), pid) : null;
    return row && row !== 'unknown' ? row : null;
  }

  private get foundFile(): string {
    return path.join(ptyhostPaths(this.o.home).dir, 'claude-pids.json');
  }

  /**
   * Claude's session in terminal `t`: its pid's own file, else (a launcher that starts Claude as
   * its child) the pid joined before, else the live file holding the conversation it was started
   * with. ponytail: a person running `claude --resume` on that same conversation elsewhere, before
   * the first join, could be taken for it; a descendant check per platform would rule that out.
   */
  private session(t: TerminalInfo) {
    const own = this.sessionAt(t.pid);
    if (own) return own;
    if (!this.found) {
      let saved: unknown = null;
      try {
        saved = readJson(this.foundFile);
      } catch {
        /* torn or foreign: joined again by session id */
      }
      this.found = saved && typeof saved === 'object' && !Array.isArray(saved) ? (saved as Record<string, number>) : {};
    }
    const joined = this.found[t.id];
    if (Number.isInteger(joined)) {
      const row = this.sessionAt(joined);
      if (row) return row;
    }
    const want = t.meta.session;
    if (!want) return null;
    let files: string[];
    try {
      files = fs.readdirSync(sessionsDir(this.o.home));
    } catch {
      return null;
    }
    for (const f of files) {
      const pid = Number(/^(\d+)\.json$/.exec(f)?.[1]);
      const row = pid > 0 && pid !== t.pid ? this.sessionAt(pid) : null;
      if (row?.sessionId !== want) continue;
      this.found[t.id] = pid;
      const ids = new Set(this.terminals().map((x) => x.id));
      for (const id of Object.keys(this.found)) if (!ids.has(id)) delete this.found[id];
      try {
        writeJsonAtomic(this.foundFile, this.found);
      } catch (err) {
        this.o.log(`claude-pids.json: ${err instanceof Error ? err.message : String(err)}`);
      }
      return row;
    }
    return null;
  }

  live(): LiveSession[] {
    const out: LiveSession[] = [];
    for (const t of this.terminals()) {
      const row = this.session(t);
      if (!row) continue; // not up yet: Claude writes its file within a second
      const osc = this.host.status.get(t.id);
      out.push({
        id: t.id,
        pid: row.pid ?? t.pid,
        cwd: row.cwd,
        kind: 'background',
        sessionId: row.sessionId,
        startedAt: row.startedAt ?? t.startedAt,
        ...(row.name && { name: row.name }),
        ...(row.version && { version: row.version }),
        ...(row.statusAt !== undefined && { statusAt: row.statusAt }),
        // The session file first; OSC says blocked when the file does not (yet).
        status:
          osc?.state === 'blocked'
            ? 'waiting'
            : (row.status || (osc ? (osc.state === 'working' ? 'busy' : readyToType(osc) ? 'idle' : undefined) : undefined)),
        ...(t.meta.assignment && { assignmentId: t.meta.assignment }),
      });
    }
    return out;
  }

  /** S3-1: terminal `t` (no session read) has a session file all the same, for its pid or the one
   *  joined to it: of a shape this build does not know, or readable only now, or one that cannot be
   *  read whole (torn, empty, unreadable) while that process lives. Only a terminal without one
   *  (ENOENT), or whose file cannot be read and whose process is gone (F1, L4), was never up. */
  private unreadable(t: TerminalInfo): boolean {
    return [t.pid, this.found?.[t.id]].some((pid) => {
      if (!Number.isInteger(pid)) return false;
      try {
        const json: unknown = JSON.parse(fs.readFileSync(path.join(sessionsDir(this.o.home), `${pid}.json`), 'utf-8'));
        return sessionFromFile(json, pid as number) !== null;
      } catch (err) {
        return (err as NodeJS.ErrnoException).code !== 'ENOENT' && processAlive(pid as number);
      }
    });
  }

  /** The terminals of `p`'s assignment with no readable session, and those of them whose file is there
   *  all the same (`unreadable`): what `start` closes, and what makes it refuse. */
  private withoutSession(p: ProjectRecord): { mine: TerminalInfo[]; unsure: TerminalInfo[] } {
    const assignment = assignmentOf(p) ?? p.name;
    const mine = this.terminals().filter((t) => t.meta.assignment === assignment && !this.session(t));
    return { mine, unsure: mine.filter((t) => this.unreadable(t)) };
  }

  /** A start of `p` now would be refused as unsure (`StartResult.liveUnsure`): the very test `start` uses. */
  startUnsure(p: ProjectRecord): boolean {
    return this.withoutSession(p).unsure.length > 0;
  }

  /** A live terminal of ours whose session file cannot be read: it may be up and look dead.
   *  `p` (S3-5): only a terminal of its assignment (one stuck agent never holds back the others). */
  liveUnsure(p?: ProjectRecord): boolean {
    const assignment = p && (assignmentOf(p) ?? p.name);
    return this.terminals().some((t) => (!p || t.meta.assignment === assignment) && !this.session(t));
  }

  onChange(cb: () => void): () => void {
    const offs = [this.host.onChange(cb)];
    for (const dir of [sessionsDir(this.o.home), ptyhostPaths(this.o.home).dir])
      try {
        const w = fs.watch(dir, cb);
        w.on('error', () => undefined);
        offs.push(() => w.close());
      } catch {
        /* not there yet: the 30 s refresh reads it */
      }
    return () => offs.forEach((off) => off());
  }

  nameMatches(name: string | null | undefined, base: string): boolean {
    return nameMatches(name, base);
  }

  cliPath(): string | null {
    return fs.existsSync(this.o.claudePath) ? this.o.claudePath : null;
  }

  ready(): string | null {
    if (!this.o.hostScript) return koText('pty_host_missing');
    return fs.existsSync(this.o.claudePath) ? null : koText('claude_missing');
  }

  transcript(s: Pick<LiveSession, 'cwd' | 'sessionId'>): string {
    return transcriptPath(s.cwd, s.sessionId, this.o.home);
  }

  /** T-241: Claude Code's version (`--version`), undefined when it cannot be read: then no subagentHooks. */
  claudeVersion(): string | undefined {
    if (this.o.claudeVersion) return versionOf(this.o.claudeVersion());
    let key: string;
    try {
      key = `${this.o.claudePath}|${fs.statSync(this.o.claudePath).mtimeMs}`;
    } catch {
      return undefined;
    }
    if (this.version?.key !== key) {
      // ponytail: a blocking spawnSync (up to CLAUDE_VERSION_TIMEOUT_MS) on the event loop, once per claude
      // install (its path and mtime); an async probe if a start ever needs to stay responsive meanwhile.
      let out = '';
      try {
        const run = commandArgv(this.o.claudePath, ['--version'], this.platform); // claude.cmd on Windows
        out = spawnSync(run.file, run.args, {
          encoding: 'utf-8',
          timeout: CLAUDE_VERSION_TIMEOUT_MS,
          env: this.o.env,
          windowsVerbatimArguments: run.windowsVerbatimArguments,
        }).stdout ?? '';
      } catch {
        /* unreadable: no version */
      }
      this.version = { key, version: versionOf(out) };
    }
    return this.version.version;
  }

  async start(p: ProjectRecord, o: { resume?: string; token: () => string | null }): Promise<StartResult> {
    // Only a person answers Claude's trust question (in this terminal, or the engine's trust step).
    if (folderTrusted(this.o.home, p.folder) === false) return { ok: false, error: TRUST_NEEDED, needsTrust: true };
    const assignment = assignmentOf(p) ?? p.name;
    // Ours, never up (no session file): the engine found nothing live, so it goes before a new one.
    // S3-1: one whose file is there but unreadable may be a working session: nothing is done.
    const { mine, unsure } = this.withoutSession(p);
    for (const t of mine) if (!unsure.includes(t)) this.unsureLogged.delete(t.id);
    if (unsure.length) {
      const fresh = unsure.filter((t) => !this.unsureLogged.has(t.id));
      fresh.forEach((t) => this.unsureLogged.add(t.id));
      if (fresh.length)
        this.o.log(`"${p.name}": terminal ${fresh.map((t) => t.id).join(', ')} is up but its session file cannot be read; not started, looked at again later`);
      return { ok: false, error: koText('pty_session_unsure'), liveUnsure: true };
    }
    for (const t of mine) await this.host.call('kill', { t: t.id });
    const token = this.o.agtyBin ? o.token() : null;
    const mcp = this.o.agtyBin ? writeMcpConfig(this.o.home, this.o.agtyBin, this.o.log) : null;
    const combined = writeCombinedRules({
      home: this.o.home,
      rulesDir: rulesDirFor(this.o.agtyBin ? path.dirname(this.o.agtyBin) : null),
      role: p.role ?? 'lead',
      specWorkflow: p.specWorkflow === 'speckit',
      projectRulesFile: p.rulesFile,
      name: p.name,
      log: this.o.log,
    });
    // The conversation named up front: the terminal is joined to it whatever launcher runs Claude.
    const session = o.resume ?? randomUUID();
    const args = [
      ...ptyArgs(
        { ...p, rulesFile: combined?.file ?? p.rulesFile },
        o.resume,
        this.o.agtyBin,
        mcp,
        !!this.o.agtyBin && hasSubagentHooks(this.claudeVersion()),
      ),
      ...(o.resume ? [] : ['--session-id', session]),
    ];
    const r = await this.host.spawn({
      file: this.o.claudePath,
      args,
      cwd: p.folder,
      env: ptyEnv(this.o.env, {
        ...(this.o.agtyBin && { AGTY_BIN: this.o.agtyBin }),
        ...(token && { [AGENT_TOKEN_ENV]: token }),
      }),
      meta: { assignment, session },
    });
    if (!r.ok || typeof r.id !== 'string')
      return { ok: false, ...refused('session_start_failed'), detail: r.error?.slice(0, 160) };
    return { ok: true, id: r.id, ...(combined?.playbook && { playbook: combined.playbook }) };
  }

  /** Close the PTY: SIGHUP to claude, SIGKILL after the grace (the host's). */
  async stop(s: LiveSession): Promise<StopResult> {
    const r = s.id ? await this.host.call('kill', { t: s.id }) : { ok: false, error: 'no terminal id' };
    return r.ok ? { ok: true } : { ok: false, ...refused('session_stop_failed'), detail: r.error };
  }

  /** TERM-P3: a move's rollback closes every terminal of the assignment, also one whose Claude has
   *  not written its session file yet (live() leaves it out): only then may `claude --bg` resume it. */
  async closeAll(p: ProjectRecord): Promise<boolean> {
    const assignment = assignmentOf(p) ?? p.name;
    const mine = () => this.terminals().filter((t) => t.meta.assignment === assignment);
    for (const t of mine()) await this.host.call('kill', { t: t.id });
    const end = Date.now() + this.t.closeMs;
    while (mine().length) {
      if (Date.now() > end) return false;
      await sleep(this.t.pollMs);
    }
    return true;
  }

  /** A permission or question only its terminal can answer (the session file or OSC says so), or
   *  T-81 a picker or dialog in the input box's place, whoever opened it (its screen says so). */
  held(s: LiveSession): Promise<boolean> {
    if (this.waiting(s)) return Promise.resolve(true);
    return s.id ? this.steady(s.id, pickerOnScreen, false, (open) => open) : Promise.resolve(false);
  }

  /** Claude Code's chat:sendNow, as two key presses. */
  private async pressSendNow(id: string): Promise<void> {
    await this.host.write(id, SEND_NOW[0]);
    await sleep(SEND_NOW_GAP_MS);
    await this.host.write(id, SEND_NOW[1]);
  }

  /** A permission or question: the session file or OSC says so. */
  private waiting(s: LiveSession): boolean {
    return s.status === 'waiting' || this.host.status.get(s.id ?? '')?.state === 'blocked';
  }

  /** TERM-P1: someone watches this terminal (the engine's idle stop leaves it alone). */
  viewed(s: LiveSession): boolean {
    return !!s.id && this.host.viewers(s.id) > 0;
  }

  /** MSG-RECALL: terminal `id`'s visible screen as the host's mirror has it now (no scrollback:
   *  COMPACT-COFFEE looks every 2 s), or null (no host). */
  private async screen(id: string): Promise<HeadlessTerminal | null> {
    const sub = await this.host.screen(id);
    if (!sub) return null;
    const term = new HeadlessTerminal({ cols: sub.cols, rows: sub.rows, scrollback: 0, allowProposedApi: true });
    await new Promise<void>((r) => term.write(sub.snapshot, r));
    return term;
  }

  private async onScreen<T>(id: string, look: (term: HeadlessTerminal) => T, none: T): Promise<T> {
    const term = await this.screen(id);
    if (!term) return none;
    try {
      return look(term);
    } finally {
      term.dispose();
    }
  }

  /** T-81: onScreen, but a reading that says picker is looked at again pickerMs later and that
   *  second reading is the answer: a frame caught mid-redraw (the input box erased, not drawn yet)
   *  holds nothing back, a picker still drawn holds it back as before. */
  private async steady<T>(id: string, look: (term: HeadlessTerminal) => T, none: T, picker: (r: T) => boolean): Promise<T> {
    const first = await this.onScreen(id, look, none);
    if (!picker(first)) return first;
    await sleep(this.t.pickerMs);
    return this.onScreen(id, look, none);
  }

  /** COMPACT-COFFEE: Claude Code compacts the conversation now (its spinner line on the mirror).
   *  Only a working session is looked at: a compaction is always part of a turn. */
  compacting(s: LiveSession): Promise<boolean> {
    if (!s.id || (this.host.status.get(s.id)?.state !== 'working' && s.status !== 'busy'))
      return Promise.resolve(false);
    return this.onScreen(s.id, compactingOnScreen, false);
  }

  async deliver(
    p: ProjectRecord,
    text: string,
    o: { messageId?: string; now?: boolean; force?: boolean },
  ): Promise<DeliverResult> {
    const assignment = assignmentOf(p) ?? p.name;
    const s = this.live().find((x) => x.assignmentId === assignment);
    if (!s?.id) return 'notReady';
    const id = s.id;
    const osc = () => this.host.status.get(id);
    const fileStatus = () => this.live().find((x) => x.id === id)?.status;
    const working = () => osc()?.state === 'working' || fileStatus() === 'busy';
    // The session's own word on a permission or question, read live.
    const asking = () => fileStatus() === 'waiting' || osc()?.state === 'blocked';
    // busy: the messenger only hands over a message when the main turn is over (background work only),
    // a `now` one, or the boss's words due (T-226).
    const ready = turnEnded(s.status) || s.status === 'busy' || (s.status === undefined && readyToType(osc()));
    const now = !!o.now && s.status === 'busy';
    // A picker (held) is read off the screen in the box check below, with the keys held back.
    if (!ready || this.waiting(s)) return 'notReady';
    const clean = cleanText(text);
    // T-226: nothing to type and `now`: chat:sendNow alone, for what Claude Code's queue holds. Only into an
    // empty box (read off the screen) of a session still working: an idle one queues nothing, a draft
    // would go in with it.
    if (!clean) {
      if (!now) return 'notReady';
      return this.host.typing(id, async () => {
        const box = await this.steady(id, (term) => boxOf(term, clean, undefined), 'taken' as const, (b) => b === 'picker');
        const live = this.live().find((x) => x.id === id);
        if (!live || live.status !== 'busy' || this.waiting(live) || box === 'picker') return 'notReady' as const;
        if (box !== 'free') return 'inputBusy' as const;
        await this.pressSendNow(id);
        return 'unconfirmed' as const;
      });
    }
    const file = this.transcript(s);
    const before = lastPrompt(tail(file));
    // T-88: the mark is looked for in everything written since now, not only the tail (typedSince).
    let from = fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0;
    const key = `${id}\n${clean}`;
    const marks = marksIn(clean).map((m) => `${id}\n${m}`);
    // T-81: a slash command may open a picker, which takes every key: Enter picks its pointed row.
    const slash = clean.startsWith('/');
    const look = () =>
      this.steady(id, (term) => boxOf(term, clean, this.unsent.get(key)), 'free' as const, (box) => box === 'picker');
    const settled = <R extends DeliverResult>(r: R): R => {
      this.unsent.delete(key);
      for (const k of marks) this.leftInBox.delete(k);
      return r;
    };
    // T-141: working before our Enter, a turn running is no sign the command went in without a picker.
    const busy = working();
    // MSG-RECALL: from the box check to Enter, no viewer key goes in (they follow Enter).
    const typed = await this.host.typing(id, async () => {
      // Never onto a draft or a recalled prompt: Enter would submit it, and no key clears a box
      // safely (Esc twice opens the rewind menu, Ctrl+U clears one line), so the message waits;
      // unless the owner said 지금 보내기 on it (force): then a draft there goes in with it.
      // TYPIST-STALE: an earlier message of ours in the box waits too: Up recalls exactly that text,
      // and Enter on it would submit it a second time (an older build's unsubmitted paste looks the same).
      const box = await look();
      // T-81: not even 지금 보내기 types into a picker (opened since the held() look).
      if (box === 'picker') return 'notReady' as const;
      if (!o.force && box === 'taken') return 'inputBusy' as const;
      // This very paste, left by a try whose Enter did not take: Enter only, never a second paste.
      if (box !== 'ours') {
        // T-306: left in the box last time and gone now, in a working session: it may be queued.
        if (busy && marks.some((k) => this.leftInBox.has(k))) return 'unconfirmed' as const;
        // TYPIST-STALE: newlines as LF (Ctrl+J), Claude Code's new line whether or not the paste
        // markers reach it. A Windows ConPTY handed this paste over as keys, so a CR in it was
        // Enter: the header went in as a turn of its own and the body as the next (11-04 21:45).
        const pasted = await this.host.write(id, `\x1b[200~${clean}\x1b[201~`);
        if (!pasted.ok) return 'failed' as const;
        this.unsent.delete(key);
        // Enter on its own, once the paste had time to land (Orca: a 500 ms settle + ingest, 64 B/ms on Windows).
        await sleep(this.t.enterMs + Math.ceil(Buffer.byteLength(clean) / this.t.bytesPerMs));
        // T-165: and once it shows: Claude Code drops an Enter while it checks a paste's image paths.
        // An empty box, or a permission dialog in its place, is looked at again; a screen we cannot
        // read is not waited on. Counted in looks, not by the wall clock (T-147). Only one paste's
        // placeholder is remembered as ours (unsent); anything else but our whole text (a draft the
        // box check could not see, with ours after it) gets one more look (a frame half drawn), then
        // nothing is remembered and Enter goes as ever. So does a drawn screen with no input row that
        // stays so PTY_PASTE_ROWLESS_LOOKS looks running: it cannot be told from our own long text
        // whose `❯` row scrolled off the top (a paste Claude Code did not fold), and waiting on that
        // held every such message back; one such frame alone was caught mid-redraw.
        const after = (term: HeadlessTerminal): Shown => {
          if (!inputBoxTaken(term)) {
            // A permission dialog our own message quotes (its rows on the screen) is our text, not one.
            const d = permissionDialog(term);
            if (d !== null && !partOfText(d, clean)) return 'permission';
            return d !== null || pickerOnScreen(term) ? 'rowless' : 'empty';
          }
          const box = boxShown(term, true);
          return draftShown(term, clean, true, 'text') ? 'whole' : onePastePlaceholder(box) ? { mine: box } : 'other';
        };
        let seen: Shown | null = 'empty';
        let others = 0;
        let rowless = 0;
        let dialog = false;
        let asks = false;
        for (let i = Math.ceil(this.t.shownMs / this.t.pollMs); i > 0; i--) {
          seen = await this.onScreen(id, after, null);
          // The session's own word, read live (as waiting()): also for a screen we cannot read, or a
          // dialog a narrow viewer wraps past the screen test.
          asks = asking();
          if (asks) break;
          if (seen === 'permission') dialog = true;
          rowless = seen === 'rowless' ? rowless + 1 : 0;
          if (seen === null || seen === 'whole' || typeof seen === 'object') break;
          if ((seen === 'other' && ++others > 1) || rowless >= PTY_PASTE_ROWLESS_LOOKS) break;
          await sleep(this.t.pollMs);
        }
        if (typeof seen === 'object' && seen) this.unsent.set(key, seen.mine);
        // Enter would pick the dialog's pointed row (a permission's Yes): one on the screen that our
        // message does not quote, the session waiting on a permission or question, or a screen gone
        // unreadable after a dialog was seen. A dialog seen, then PTY_PASTE_ROWLESS_LOOKS rowless
        // looks, is gone: Enter goes. inputBusy, not notReady: our paste may sit in the box behind
        // the dialog, so the messenger drops a 지금 보내기 (a forced try would paste a second copy onto
        // ours), counts no miss and lets the message wait for the box like any box not free.
        if (asks || seen === 'permission' || (seen === null && dialog)) {
          this.o.log(`"${p.name}": a permission dialog took its input box's place after our paste; no Enter`);
          return 'inputBusy' as const;
        }
        if (seen === 'empty') this.o.log(`"${p.name}": our paste did not show in its input box in ${this.t.shownMs} ms; Enter anyway`);
      }
      if (now) await this.pressSendNow(id);
      else await this.host.write(id, '\r');
      return null;
    });
    if (typed === 'unconfirmed') return settled(typed);
    if (typed) return typed;
    const end = Date.now() + this.t.submitMs;
    // T-141: a slash command into a working session keeps looking for its picker this long (an idle
    // one that turns working started a turn with it: typed at once, as ever).
    const looked = Date.now() + this.t.slashMs;
    let enters = 1;
    let again = Date.now() + this.t.retryMs;
    for (;;) {
      const got = tail(file);
      // MSG-RECALL: only the prompt with this message's own mark is ours; another one that went in
      // meanwhile (a recalled history item) is a lost delivery, never a typed one.
      if (o.messageId) {
        const seen = typedSince(file, from, o.messageId);
        if (seen.typed) return settled('typed');
        from = seen.next;
      }
      // A tail with no prompt at all (one api-request-blob of 256 KB or more over it) changed nothing.
      const last = lastPrompt(got);
      if (o.messageId && last && last.key !== before?.key) {
        // Another prompt a working session took from its queue (the owner typed one into the terminal
        // just before our Enter): ours may sit behind it in that queue, so wait for our mark.
        // So too when it worked before our Enter: what its queue held first may open the next turn.
        if (busy || (last.queued && working())) return settled('unconfirmed');
        // A person's prompt record instead of ours: the history-recall swap (11-01 14:51).
        this.o.log(`"${p.name}": a prompt without ⟨m:${o.messageId}⟩ went in instead of it`);
        return settled('lost');
      }
      if (!o.messageId && !now && working() && !(slash && busy && Date.now() < looked)) return settled('typed');
      if (slash && (await look()) === 'picker') return settled('pickerOpen');
      if (Date.now() >= end) break;
      // TYPIST-STALE: no prompt, no turn, and our paste still whole in the box: Enter again (a
      // composer not ready yet, an Enter a slow paste swallowed), PTY_SUBMIT_RETRIES times at most.
      // T-81: never on a slash command: its picker may be drawn late, and this Enter would pick a row.
      // T-226: in a session that worked before our Enter too (one it queued leaves the box empty).
      if (!slash && !now && enters <= this.t.retries && Date.now() >= again && (!working() || busy)) {
        again = Date.now() + this.t.retryMs;
        await this.host.typing(id, async () => {
          if ((await look()) !== 'ours' || asking()) return;
          enters++;
          this.o.log(`"${p.name}": our paste is still in its input box; Enter again`);
          await this.host.write(id, '\r');
        });
      }
      await sleep(this.t.pollMs);
    }
    // Still in the box (whole, or as it showed after our paste): not delivered. The next try finds
    // it there and presses Enter only; that reading stays remembered for that (never a second copy).
    // T-306: in a session that worked before our Enter too, as the Enter retries above: one busy only
    // with a background sub-agent leaves our paste there, and `unconfirmed` would hold every later
    // message until that sub-agent ends. A paste it queued leaves the box empty: unconfirmed, below.
    const last = !now && (!working() || busy) ? await look() : null;
    if (slash && last === 'picker') return settled('pickerOpen');
    if (last === 'ours') {
      this.o.log(`"${p.name}": our paste stayed in its input box after ${enters} Enter(s)`);
      for (const k of marks) this.leftInBox.add(k);
      return 'unsubmitted';
    }
    // An idle session that stays idle writes the prompt at once: none with our mark is a lost
    // paste. One working now (it was busy, or turned busy after our Enter: a task notification's
    // turn, a Stop hook going on, a slow UserPromptSubmit hook) writes ours when it takes it: the
    // messenger looks for the mark at the turn's end. Read live, never the status before the paste.
    if (o.messageId) {
      if (!now && turnEnded(s.status) && !working()) {
        this.o.log(`"${p.name}": no prompt with ⟨m:${o.messageId}⟩ in ${this.t.submitMs} ms`);
        return settled('lost');
      }
      return settled('unconfirmed');
    }
    this.o.log(`typed into "${p.name}"; no turn start seen in ${this.t.submitMs} ms`);
    return settled('typed');
  }
}

/**
 * TYPIST-STALE: what the input box holds, telling ours from a person's: `free` (empty, or a screen
 * whose shape we cannot judge), `ours` (exactly this message's text; or exactly `mine`, the
 * one-paste placeholder reading the box showed once it held our paste, T-165), else `taken` (a draft, a recalled prompt, an
 * earlier message of ours, anyone's paste, anything more or less than our whole text: never ours
 * to submit), or `picker` (T-81: a picker or dialog in the box's place, pickerOnScreen). Exact means
 * every character but whitespace, the header's ⟨m:…⟩ mark included, which no one types (messenger.ts defang).
 */
function boxOf(term: HeadlessTerminal, text: string, mine: string | undefined): 'free' | 'ours' | 'taken' | 'picker' {
  if (pickerOnScreen(term)) return 'picker';
  if (!inputBoxTaken(term)) return 'free';
  if (draftShown(term, text, true, 'text') || (mine !== undefined && boxShown(term, true) === mine)) return 'ours';
  return 'taken';
}

#!/usr/bin/env node

/**
 * Standalone daemon entry point (`dist/cli.js`, started by `agty`)
 *
 * Starts the Fastify server in standalone mode with SPA serving and WebSocket.
 * Loads all assets (PNGs -> SpriteData) on startup and caches in memory.
 * Each connecting WebSocket client receives the full state on webviewReady.
 */

import * as os from 'os';
import * as path from 'path';

import { findClaude } from './agent-tycoon/agentCli.js';
import { ChatManager } from './agent-tycoon/chat.js';
import { configDirectory } from './agent-tycoon/configPath.js';
import { customFurnitureDir, registerFurnitureRoutes } from './agent-tycoon/customFurniture.js';
import type { EngineMode } from './agent-tycoon/engine/engine.js';
import { readGpuConfig } from './agent-tycoon/engine/gpu.js';
import { AGTY_BIN_DIR, cleanEnv, findSystemdRun } from './agent-tycoon/engine/sessionEnv.js';
import { withWindowsSystemPath } from './agent-tycoon/engine/sessionPath.js';
import { agtyHooks } from './agent-tycoon/hooks.js';
import { findNvidiaSmi } from './agent-tycoon/hw/nvidiaSmi.js';
import { AGTY_PTYHOST, startOffice } from './agent-tycoon/office.js';
import { PlainOffice, restartDaemon } from './agent-tycoon/plainOffice.js';
import { hostLauncher, PtyHostClient } from './agent-tycoon/ptyhost/client.js';
import { type Connector, isConnector, startRemote, testRemoteDeps } from './agent-tycoon/remote/index.js';
import { runSelfTest } from './agent-tycoon/selfTest.js';
import { AgentRuntime } from './agentRuntime.js';
import { AgentStateStore } from './agentStateStore.js';
import { buildAssetCache, loadAllCharacters, loadAllFurniture } from './assetReload.js';
import type { AssetCache, ReloadAssetsSideEffect } from './clientMessageHandler.js';
import { readConfig } from './configPersistence.js';
import {
  AGENT_CLI_RESTART_EXIT_CODE,
  DAEMON_ONLY_ENV,
  MAX_PORT,
  MIN_PORT,
  SHUTDOWN_DEADLINE_MS,
  TERMINAL_DISABLED_BY_FLAG_REASON,
  WILDCARD_HOSTNAMES,
} from './constants.js';
import { FileStateAdapter } from './fileStateAdapter.js';
import { migrateOfficeFolder } from './officeFolder.js';
import { claudeProvider } from './providers/index.js';
import { useQuestionStore } from './question.js';
import { AgentTycoonServer } from './server.js';
import { PtySessionManager } from './terminal/ptySessionManager.js';
import { normalizeHostname } from './wsAuth.js';

// ── Argument parsing ──────────────────────────────────────────

export interface CliArgs {
  /** Unset -> ephemeral (OS-assigned) port, so multiple standalone instances
   *  can run at once without a collision. --port picks a fixed one. */
  port?: number;
  host: string;
  /** False when --no-terminal was passed: the office only watches agents; the
   *  browser can neither launch them nor attach to their terminals. */
  terminal: boolean;
  /** --allowed-host names (repeatable): extra Host names, beyond loopback and a
   *  specific --host, that a tokened browser session is privileged under --
   *  typically a reverse proxy's public name. See wsAuth.privilegedHostnames. */
  allowedHosts: string[];
  /** An old trust flag was supplied; it is accepted but deliberately ignored. */
  legacyTailscaleTrust: boolean;
  /** --rotate-token: replace the persisted server token before starting. */
  rotateToken: boolean;
  /** agty: the office changes nothing (no project, job or repository write). On by
   *  default; --allow-actions turns it off, --read-only back on (the last of the two wins). */
  readOnly: boolean;
  /** agty --allow-chat: logged-in browsers may open `claude attach` on background sessions. */
  chat: boolean;
  /** Host explicitly permits trusted devices to open login shells. */
  allowTerminal: boolean;
  /** agty --allow-approval-requests: a new device may ask a logged-in one (T-0022, off by default). */
  approvalRequests: boolean;
  /** agty --engine auto|on|off: the built-in engine (auto = on). */
  engine: EngineMode;
  /** agty --lhm-port <n>: read LibreHardwareMonitor's data.json on this port (Windows, WSL). */
  lhmPort?: number;
  /** agty --nvidia-smi: the HW sampler may query an NVIDIA GPU with nvidia-smi (off by default). */
  nvidiaSmi?: boolean;
  /** agty --connector (T-0024); unset: ~/.config/agent-tycoon/config.json, else local. */
  connector?: Connector;
  /** agty --direct-port: the HTTPS port the router forwards 443 to (default 18443). */
  directPort?: number;
}

/** Thrown by parseArgs on an invalid --port. Kept separate from process.exit so
 *  the parsing logic stays a pure, unit-testable function -- main() is the only
 *  place that turns a bad argument into an exit code. */
export class CliArgsError extends Error {}

export function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
    host: '127.0.0.1',
    terminal: false,
    allowedHosts: [],
    legacyTailscaleTrust: false,
    rotateToken: false,
    readOnly: true,
    chat: false,
    allowTerminal: false,
    approvalRequests: false,
    engine: 'auto',
  };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--port' || argv[i] === '-p') {
      const raw = argv[i + 1];
      if (raw === undefined) {
        throw new CliArgsError(
          `Missing value for ${argv[i]}: expected an integer between ${MIN_PORT} and ${MAX_PORT}.`,
        );
      }
      const parsed = Number(raw);
      if (!Number.isInteger(parsed) || parsed < MIN_PORT || parsed > MAX_PORT) {
        throw new CliArgsError(
          `Invalid --port "${raw}": must be an integer between ${MIN_PORT} and ${MAX_PORT}.`,
        );
      }
      args.port = parsed;
      i++;
    } else if (argv[i] === '--host' && argv[i + 1]) {
      args.host = argv[i + 1];
      i++;
    } else if (argv[i] === '--allowed-host') {
      const raw = argv[i + 1];
      const name = normalizeHostname(raw);
      if (name === null || (WILDCARD_HOSTNAMES as readonly string[]).includes(name)) {
        throw new CliArgsError(
          raw === undefined
            ? 'Missing value for --allowed-host: expected a host name, e.g. my-mac.tailnet.ts.net.'
            : `Invalid --allowed-host "${raw}": expected a host name, e.g. my-mac.tailnet.ts.net.`,
        );
      }
      args.allowedHosts.push(raw as string);
      i++;
    } else if (argv[i] === '--engine') {
      const raw = argv[i + 1];
      if (raw !== 'auto' && raw !== 'on' && raw !== 'off') {
        throw new CliArgsError(`Invalid --engine "${raw ?? ''}": expected auto, on or off.`);
      }
      args.engine = raw;
      i++;
    } else if (argv[i] === '--connector') {
      const raw = argv[i + 1];
      if (!isConnector(raw)) {
        throw new CliArgsError(
          `Invalid --connector "${raw ?? ''}": expected local, lan, tailscale or direct.`,
        );
      }
      args.connector = raw;
      i++;
    } else if (argv[i] === '--direct-port') {
      const n = Number(argv[i + 1]);
      if (!Number.isInteger(n) || n < MIN_PORT || n > MAX_PORT) {
        throw new CliArgsError(`Invalid --direct-port "${argv[i + 1] ?? ''}".`);
      }
      args.directPort = n;
      i++;
    } else if (argv[i] === '--read-only') {
      args.readOnly = true;
    } else if (argv[i] === '--allow-actions') {
      args.readOnly = false;
    } else if (argv[i] === '--allow-chat') {
      args.chat = true;
    } else if (argv[i] === '--allow-terminal') {
      args.allowTerminal = true;
    } else if (argv[i] === '--allow-approval-requests') {
      args.approvalRequests = true;
    } else if (argv[i] === '--lhm-port') {
      const n = Number(argv[i + 1]);
      if (!Number.isInteger(n) || n < MIN_PORT || n > MAX_PORT) {
        throw new CliArgsError(
          `Invalid --lhm-port "${argv[i + 1] ?? ''}": must be an integer between ${MIN_PORT} and ${MAX_PORT}.`,
        );
      }
      args.lhmPort = n;
      i++;
    } else if (argv[i] === '--nvidia-smi') {
      args.nvidiaSmi = true;
    } else if (argv[i] === '--rotate-token') {
      args.rotateToken = true;
    } else if (argv[i] === '--trust-tailscale-user') {
      // S4: tolerate old service commands, but never turn a header into a session.
      args.legacyTailscaleTrust = true;
      if (argv[i + 1] && !argv[i + 1].startsWith('--')) i++;
    } else if (argv[i] === '--no-terminal') {
      // Retained for scripts that already pass it; it never overrides the
      // separate trusted-device shell opt-in.
      args.terminal = false;
    } else if (argv[i] === '--help') {
      console.log(`Usage: node dist/cli.js [options]  (the Agent Tycoon daemon; agty starts it)

Options:
  --port, -p <number>   Port to listen on (default: OS-assigned ephemeral port)
  --host <string>       Host to bind to (default: 127.0.0.1)
  --allowed-host <name> Allow this reverse-proxy host for browser WebSockets.
                        Repeatable.
  --rotate-token        Replace the server token used only to mint login codes
  --no-terminal         Disable upstream agent terminals
  --allow-terminal      Allow trusted devices to open login shells (default off)
  --read-only           The office changes nothing: no project, job or
                        repository action (default)
  --allow-actions       Allow those actions from the office (the last of
                        these two flags wins)
  --allow-chat          Let logged-in browsers open a Claude background session's
                        terminal (\`claude attach <id>\`; default off)
  --allow-approval-requests
                        Let a device without a session ask a logged-in one to
                        approve it, by typing its code (default off)
  --engine <auto|on|off>
                        Built-in engine: projects whose sessions run as Claude
                        Code background sessions (default auto: on). Its
                        actions also need --allow-actions
  --lhm-port <n>        Read temperatures from LibreHardwareMonitor's web
                        server on this port (Windows, WSL; set by the
                        installer's --hw-sensors step; default 8085)
  --nvidia-smi          Let the HW panel query an NVIDIA GPU with nvidia-smi
                        when no other source has it (default off;
                        "nvidiaSmi" in ~/.config/agent-tycoon/gpu.json,
                        which the H/W screen's switch sets, wins)
  --connector <local|lan|tailscale|direct>
                        How other devices reach the office (default: the
                        connector in ~/.config/agent-tycoon/config.json, else local)
  --direct-port <n>     HTTPS port the router forwards 443 to (default 18443)
  --help                Show this help message`);
      process.exit(0);
    }
  }
  return args;
}

// ── Terminal status reporting ─────────────────────────────────

/**
 * Log one clear line about terminal availability, plus a security warning when
 * a working terminal is bound to a non-loopback address.
 *
 * The reason string matters: the most likely failure (npm >=11.16 gating
 * node-pty's install scripts, so it imports but can't spawn) is invisible
 * otherwise -- the user would just see a + Agent button that does nothing.
 *
 * Opting out with --no-terminal is not a failure, so it gets a quiet
 * confirmation instead of the reinstall hint, and skips the non-loopback shell
 * warning (there is no shell surface to warn about).
 */
function reportTerminalStatus(
  ptyManager: PtySessionManager,
  _host: string,
  _enabledByFlag: boolean,
): void {
  void ptyManager;
  console.log('[Agent Tycoon] Terminal disabled in agty.');
}

async function issueLoginCode(
  server: AgentTycoonServer,
  config: { port: number; token: string },
): Promise<{ code: string; expiresIn: number }> {
  const local = server.createLoginCode();
  if (local) return local;

  // A compatible standalone server may have been reused. Its auth state lives
  // in that process, so ask its bearer-protected endpoint to mint the code.
  const response = await fetch(`http://127.0.0.1:${String(config.port)}/api/login-code`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${config.token}` },
  });
  const body: unknown = await response.json();
  if (
    !response.ok ||
    !body ||
    typeof body !== 'object' ||
    typeof (body as { code?: unknown }).code !== 'string' ||
    typeof (body as { expiresIn?: unknown }).expiresIn !== 'number'
  ) {
    throw new Error('Could not create standalone login code.');
  }
  return body as { code: string; expiresIn: number };
}

// ── Main ──────────────────────────────────────────────────────

/** The installer's malloc settings are the daemon's own: its children never inherit them. */
export function dropDaemonOnlyEnv(env: NodeJS.ProcessEnv = process.env): void {
  for (const key of DAEMON_ONLY_ENV) delete env[key];
}

/** Longest unhandled-rejection reason the safety net logs. */
const REJECTION_LOG_MAX = 500;

async function main(): Promise<void> {
  dropDaemonOnlyEnv();
  // WSL under systemd: the service's PATH has no Windows folder, so netsh.exe / powershell.exe were "not found" and
  // the remote setup misjudged the portproxy (owner 12-18). Linux entries keep precedence.
  const withWindows = withWindowsSystemPath(process.env.PATH);
  if (withWindows !== undefined) process.env.PATH = withWindows;
  // Node 22 ends the process on an unhandled rejection; a daemon must not die for one forgotten
  // .catch (two reached review on 11-06: the /usage probe, the 개발실 runs). Log one short line and
  // keep serving; the cause still gets fixed where it lives.
  process.on('unhandledRejection', (reason) => {
    const text = reason instanceof Error ? `${reason.name}: ${reason.message}` : String(reason);
    console.error(`[Agent Tycoon] unhandled rejection: ${text.slice(0, REJECTION_LOG_MAX)}`);
  });
  if (process.argv.includes('--self-test')) process.exit(runSelfTest(__dirname));
  let args: CliArgs;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`[Agent Tycoon] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }

  // Our office files leave ~/.pixel-agents (2026-11) before anything reads them.
  migrateOfficeFolder();

  // dist/ contains both the CLI bundle and the assets/ + webview/ directories
  const distRoot = __dirname;
  const staticDir = path.join(distRoot, 'webview');

  // ── Load assets on startup (same pipeline as VS Code extension) ──
  // External asset directories are merged at startup too, so directories added
  // in a previous session survive a restart. buildAssetCache is the shared
  // loader used by both the standalone server and the VS Code adapter.
  console.log('[Agent Tycoon] Loading assets...');
  // CH-6b: the user's redrawn furniture is always an asset folder of the daemon.
  const customFurniture = customFurnitureDir();
  const assetCache: AssetCache = await buildAssetCache(
    distRoot,
    readConfig().externalAssetDirectories,
    customFurniture,
  );
  const charCount = assetCache.characters?.characters.length ?? 0;
  const furnitureCount = assetCache.furniture?.catalog.length ?? 0;
  console.log(
    `[Agent Tycoon] Assets loaded: ${charCount} characters, ${furnitureCount} furniture items`,
  );

  // ── Store + adapter (shared settings + standalone-scoped agents/seats) ──
  const store = new AgentStateStore();
  const adapter = new FileStateAdapter({ namespace: 'standalone' });
  store.setAdapter(adapter);
  useQuestionStore(); // WAITING-PERSIST: open questions survive a restart (office/questions.json)

  // ── Create server ──
  const server = new AgentTycoonServer();

  // Terminals for agents this server launches. Construction is cheap -- the
  // native module is resolved (and probed) lazily on first use, so a user who
  // never opens a terminal never pays for it. With --no-terminal, a disabled
  // manager reports "unavailable" through the same plumbing (availability
  // broadcast, session route, launcher), so nothing downstream special-cases it.
  const ptyManager = PtySessionManager.disabled(TERMINAL_DISABLED_BY_FLAG_REASON);

  try {
    // Create runtime first (before server.start, so we can pass it in)
    const runtime = new AgentRuntime(store, claudeProvider);

    // agty chat (T-0014): off unless asked for, and only with a claude to attach.
    // The same attach manager types agty sends (T-0019); nothing runs until used.
    const claudePath = findClaude();
    if (args.chat && !claudePath) console.log('[agty] chat off: claude not found');
    const attach = claudePath
      ? new ChatManager({
          claudePath,
        })
      : undefined;
    const chat = args.chat ? attach : undefined;
    // agty HW (T-0030): nvidia-smi only when asked for (gpu.json's nvidiaSmi, which the H/W
    // screen's switch sets and which wins, else --nvidia-smi) and only when it exists; found but
    // off is shown as such.
    const wantSmi = readGpuConfig().nvidiaSmi ?? args.nvidiaSmi === true;
    const nvidiaSmiFound = findNvidiaSmi();
    const nvidiaSmiPath = wantSmi ? nvidiaSmiFound : null;
    if (wantSmi && !nvidiaSmiPath) console.log('[agty] nvidia-smi: asked for, but not found');

    // agty: characters from Claude Code (+ the engine's projects), started
    // before the server so the first client already sees the whole office.
    const office = await startOffice({
      runtime,
      store,
      readOnly: args.readOnly,
      chat: chat !== undefined,
      attaching: () => (attach?.size ?? 0) > 0,
      engineMode: args.engine,
      typist: attach,
      defaultLayout: assetCache.defaultLayout,
      catalog: () => assetCache.furniture?.catalog ?? [],
      lhmPort: args.lhmPort,
      nvidiaSmi: nvidiaSmiPath,
      nvidiaSmiFound,
      // T-0039: Web Push keys and subscriptions beside the login stores.
      pushFile: path.join(configDirectory(os.homedir()), 'push.json'),
      pushHost: args.allowedHosts[0],
    });
    // TERM-P1: the chat joins PTY-host agents' terminals in the host, not with `claude attach`.
    attach?.usePtyHost(office?.engine?.pty ?? null);

    // AGENT-CLI: no Claude Code at start: the plain office tells its viewers to install it, and
    // restarts the daemon once a look (a viewer connecting, the button) finds it.
    if (!office) {
      const exitForSupervisor = () => void shutdown(AGENT_CLI_RESTART_EXIT_CODE);
      const plain = new PlainOffice({
        find: () => findClaude(),
        // Browser runners play the supervisor (agent-tycoon/test/run-agent-cli.ts); unset in every install.
        restart: async () =>
          process.env.AGTY_TEST_RESTART === 'exit'
            ? (exitForSupervisor(), true)
            : restartDaemon({ binDir: AGTY_BIN_DIR, exitForSupervisor }),
      });
      Object.assign(agtyHooks, plain.hooks());
    }

    // Wire hook events: HTTP POST -> runtime -> hookEventHandler -> agents
    server.onHookEvent((providerId, event) => {
      runtime.handleHookEvent(providerId, event);
    });

    // onReloadAssets side effect: re-run the shared loaders (bundled + external
    // dirs) after an external-asset-directory change, then re-broadcast the
    // updated sprites to the requesting client. Mutates the assetCache object in
    // place so already-open sockets (which captured the same reference) and
    // future webviewReady handshakes both observe the new assets. Only
    // characters/furniture can come from external dirs, so only those two
    // are reloaded and re-sent (mirrors the VS Code reload path).
    const onReloadAssets: ReloadAssetsSideEffect = async (send): Promise<void> => {
      const externalDirs = readConfig().externalAssetDirectories;
      const [characters, furniture] = await Promise.all([
        loadAllCharacters(distRoot, externalDirs),
        loadAllFurniture(distRoot, externalDirs, customFurniture),
      ]);
      assetCache.characters = characters;
      assetCache.furniture = furniture;
      if (characters) {
        send({ type: 'characterSpritesLoaded', characters: characters.characters });
      }
      if (furniture) {
        send({
          type: 'furnitureAssetsLoaded',
          catalog: furniture.catalog,
          sprites: Object.fromEntries(furniture.sprites),
        });
      }
      console.log('[Agent Tycoon] Assets reloaded (external directory change)');
    };

    // agty remote (T-0024): LAN and public listeners, invitations' address.
    const hostToken: { current?: string } = {};
    const remote = startRemote({
      connector: args.connector,
      port: args.port,
      directPort: args.directPort,
      allowedHosts: args.allowedHosts,
      readOnly: args.readOnly,
      configDir: configDirectory(os.homedir()),
      token: hostToken,
      legacyTailscaleTrust: args.legacyTailscaleTrust,
      // Browser runners' fake network (agent-tycoon/test/run-access.ts); unset in every install.
      deps: testRemoteDeps(process.env.AGTY_TEST_REMOTE),
    });

    // CH-6b: save/remove a redrawn furniture item, then every client gets the new catalog.
    const previousRoutes = agtyHooks.registerRoutes;
    agtyHooks.registerRoutes = (app, auth, ...rest) => {
      previousRoutes?.(app, auth, ...rest);
      registerFurnitureRoutes(app, auth, {
        dir: customFurniture,
        catalog: () => assetCache.furniture?.catalog ?? [],
        reload: async () => {
          const furniture = await loadAllFurniture(
            distRoot,
            readConfig().externalAssetDirectories,
            customFurniture,
          );
          assetCache.furniture = furniture;
          if (furniture)
            store.broadcast({
              type: 'furnitureAssetsLoaded',
              catalog: furniture.catalog,
              sprites: Object.fromEntries(furniture.sprites),
            });
        },
      });
    };

    const config = await server.start({
      store,
      runtime,
      embedded: false,
      host: args.host,
      port: args.port,
      staticDir,
      assetCache,
      onReloadAssets,
      ptyManager,
      allowedHosts: args.allowedHosts,
      rotateToken: args.rotateToken,
      chat,
      allowTerminal: args.allowTerminal,
      // ADR-0018: shells in the PTY host, through the engine's client (one of their own with the engine off).
      shellHost:
        args.allowTerminal && AGTY_PTYHOST
          ? (office?.engine?.pty.host ??
            new PtyHostClient({
              home: os.homedir(),
              launch: hostLauncher({
                home: os.homedir(),
                hostScript: AGTY_PTYHOST,
                env: cleanEnv(process.env, os.homedir()),
                systemdRun: findSystemdRun(),
                log: (line) => console.log(`[agty shell] ${line}`),
              }),
              log: (line) => console.log(`[agty shell] ${line}`),
            }))
          : null,
      allowApprovalRequests: args.approvalRequests,
      street: office?.street,
    });
    office?.setDaemonPort(config.port);
    hostToken.current = config.token;
    if (args.rotateToken) {
      console.log(
        '[Agent Tycoon] Server token rotated: URLs carrying the old token no longer grant access. Signed-in devices stay signed in: sign them out from the device list.',
      );
    }

    reportTerminalStatus(ptyManager, args.host, args.terminal);

    // Sync runtime refs with persisted settings BEFORE first scan tick. The
    // runtime's single hooksEnabled ref follows the Claude provider until the
    // scanners grow per-provider awareness alongside the Settings UI.
    runtime.hooksEnabled.current = false;
    runtime.watchAllSessions.current = adapter.getSetting('agent-tycoon.watchAllSessions', false);

    console.log('[Agent Tycoon] Hooks disabled in agty.');

    // Start scanning for external sessions (Claude running in user's terminal)
    const cwd = process.cwd();
    const dirs = claudeProvider.getSessionDirs?.(cwd);
    if (dirs && dirs[0]) {
      const projectDir = dirs[0];
      // agty: the office's providers own the characters; adopting the cwd's
      // sessions as well would duplicate them.
      if (!office) {
        console.log(`[Agent Tycoon] Scanning project dir: ${projectDir}`);
        runtime.startProjectScan(projectDir);
      }
      runtime.startExternalScanning(projectDir);
      runtime.startStaleCheck();
    }

    // The login link is short-lived and keeps the long-lived server token out
    // of browser URLs and history. Only on a terminal: under systemd or nohup
    // stdout is a log, and a code never goes into a log (the installer and
    // agty-login mint their own over /api/login-code).
    if (process.stdout.isTTY) {
      const displayHost =
        args.host === '0.0.0.0' || args.host === '::' || args.host === '' ? '127.0.0.1' : args.host;
      const login = await issueLoginCode(server, config);
      console.log(
        `\n  Agent Tycoon login: http://${displayHost}:${config.port}/login?code=${login.code}\n`,
      );
    } else {
      console.log(
        '[Agent Tycoon] Login link not printed: stdout is not a terminal (POST /api/login-code with the server token mints one).',
      );
    }

    // ── Graceful shutdown ──
    let shuttingDown = false;
    async function shutdown(exitCode = 0): Promise<void> {
      if (shuttingDown) return;
      shuttingDown = true;
      console.log('\nShutting down...');
      // A step that hangs must not hold a deploy until systemd's SIGKILL (10-22).
      setTimeout(() => {
        console.log('Shutdown took too long; exiting');
        process.exit(exitCode);
      }, SHUTDOWN_DEADLINE_MS).unref();
      // Kill child terminals before the runtime tears their agents down, and
      // wait for them: exiting now would cancel the SIGKILL escalation and
      // leave a child that ignores SIGHUP orphaned on a dead server.
      await ptyManager.disposeAll();
      await attach?.disposeAll();
      await remote.dispose();
      office?.dispose();
      runtime.dispose();
      server.stop();
      process.exit(exitCode);
    }

    process.on('SIGINT', () => void shutdown());
    process.on('SIGTERM', () => void shutdown());
  } catch (err) {
    console.error('Failed to start server:', err);
    process.exit(1);
  }
}

// Only auto-run when this file is executed directly (`node dist/cli.js`), not
// when it's imported for its exports (e.g. `parseArgs` in tests) -- importing
// it unconditionally used to start a real server and install real Claude
// hooks as a side effect of module load.
if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

# Server runtime, /ws security and persistence

> Read before touching AgentRuntime, AgentStateStore, the HTTP/WebSocket gate (who may connect; there is no read-only client), hooks-preference persistence, the office folder (formerly ~/.pixel-agents) or state migration.

## Server Runtime

`AgentRuntime` (`server/src/agentRuntime.ts`) is the shared lifecycle core. `server/src/cli.ts` composes it with the `standalone` `StateAdapter` namespace, the WebSocket `MessageTransport` and the PTY `TerminalAdapter` (the VS Code surface that composed it differently was removed on 2026-11-01).

```typescript
export class AgentRuntime {
  constructor(opts: {
    store: AgentStateStore;
    providerRegistry: ProviderRegistry;
    layoutPersistence: LayoutPersistence;
    assetCache: AssetCache;
    config: Pick<AdapterSettings, 'hooksEnabled' | 'watchAllSessions'>;
    callbacks: RuntimeLifecycleCallbacks;
  });
  registerAgent / unregisterAgent / removeAgent / removeTeammate / removeTeammates
  restoreExternalAgents / handleHookEvent
  startProjectScan / startExternalScanning / startStaleCheck
  dispose();
}
```

Owns timer Maps (waiting, permission, text-idle, stale), scanners (project-dir 1 s, external 3 s, stale 30 s), `HookEventHandler`, `SessionRouter`, `DismissalTracker`. Scanners are skipped entirely while hooks are flowing (`hookDelivered` is set on every agent). `RuntimeLifecycleCallbacks` is the only seam between runtime and host.

## AgentStateStore

EventEmitter-backed container in `server/src/agentStateStore.ts`. Typed mutations, typed events (`agentAdded`, `agentRemoved`, `agentUpdated`, `broadcast`). The broadcast layer subscribes once at boot and translates `StoreEvents` into `ServerMessage` over the active transport. **No module under `server/` calls a transport method directly.**

## SessionRouter and DismissalTracker

Two extracted classes that replaced ad-hoc module state. `SessionRouter` owns `session_id → agent_id` mapping, pre-registration event buffering, and pending external sessions. `DismissalTracker` unifies four legacy globals (`dismissedJsonlFiles`, `clearDismissedFiles`, `seededMtimes`, `pendingClearFiles`) into one class with typed reasons.

## HTTP + WebSocket Server

Fastify v5 with `@fastify/cors`, `@fastify/websocket`, and (in standalone) `@fastify/static`:

| Method | Path                     | Purpose                                 |
| ------ | ------------------------ | --------------------------------------- |
| POST   | `/api/hooks/:providerId` | Bearer-authenticated hook event ingress |
| GET    | `/api/health`            | Liveness: `{ ok, version, port, pid }`  |
| GET    | `/ws`                    | Bidirectional protocol channel          |
| GET    | `/*` (standalone only)   | Webview SPA via `@fastify/static`       |

`/ws` and every HTTP route are gated the same way, because messages over the socket launch shells, grant durable machine-wide hook consent and rewrite persisted state.

1. **Who may connect.** Every route outside the public list (`standaloneRouteIsPublic` in `server/src/agent-tycoon/authRoutes.ts`: login pages, health, icons, fonts) needs the host token as a Bearer header or a login session cookie (`standaloneRequestAuthorized`). The `/ws` handshake also needs an allowed Origin/Host (`isAllowedWebSocketOrigin` with `privilegedHostnames`; extra names come from `--allowed-host`), or the socket is closed (`standaloneWsRejection` in `httpServer.ts`). A browser carries its session cookie, named per host (`agty_session_<first 8 hex of the host id in host.json>`, `sessionCookieName` in `server/src/agent-tycoon/auth.ts`; cookies do not separate ports, so two daemons on one browser's `localhost` would otherwise overwrite each other's login). Every reader goes through `auth.sessionIdOf()`, which for one release also reads the old shared `agty_session`; the next cookie this host sets clears that old one only when it names a live session of this host, and signing this device out clears it too in that case. Server tokens never appear in browser URLs (`webview-ui/src/transport/index.ts`). **Never a network position**: peer address, `Host` and `Origin` all ride the channel a proxy speaks, so they can only take access away (the Host allowlist is anti-DNS-rebinding defence in depth), never grant it. **The quick tunnel counts as the internet, not the LAN (T-126, audit S2.1/S2.2)**: cloudflared forwards to a plain-HTTP listener on `127.0.0.1` (`remote/tunnel.ts` `tunnelListener`), so the peer address is always loopback. Its sockets go into both `publicSockets` and `tunnelSockets` (`auth.ts`), and `isInternetListener` (direct or tunnel) replaces the old direct-only test for the refused login routes (passkey, approval), the login page buttons, the direct code lock and the approval's network label, and is excluded from `isLanRequest`; `viaOf` still tells the two apart. The tunnel gets its own `newSecret()` for its path, dropped with the tunnel; direct's long-lived secret is never reused for it (a leaked tunnel link used to keep opening the home listener's login page until the next direct enable, and `rotate` answered `direct_off` while the tunnel was up).
   **The one exception (ADR-0020, MHO v1b): the street key.** Another PC's daemon that paired with this one (`POST /api/street/pair`, public in the gate: an 8-digit pair code the owner got after a fresh step-up, once, 5 minutes, per-client and global limits) gets a street token once, in the pairing reply; both sides keep only the key made from it (`streetKey`). Each summary request is signed with that key (`Authorization: Street <reader host id>.<unix seconds>.<HMAC over method, path, time and both host ids>`, ±2 minutes); the token never crosses again. The gate lets a good signature through for `GET /api/street/summary` only (`STREET_GATE` in `core/src/agent-tycoon/street.ts`); on every other route, HEAD and `/ws` it is a wrong credential. The summary is names, states and a count (`normalizeStreetSummary`). Both sides keep `<settings directory>/street.json` (0600; deleting the read side's row revokes at once). The reading side asks only while a client sends `streetWatch {on: true}`, https only, the neighbour's host id pinned. Code: `server/src/agent-tycoon/street.ts`, `streetRoutes.ts`.
2. **What an accepted socket may do: everything.** Since 10-21 (`6e5a598d`) there is no read-only viewer: `httpServer.ts` sets `privileged = true` for every accepted socket. `readOnlyView` (`wsAuth.ts`) and `refuseReadOnly` (`clientMessageHandler.ts`) are upstream leftovers that never run, so do not build on them; mask a secret where its string is made, and every viewer gets it masked. A remote session (not this PC, not the host token) needs a fresh step-up for dangerous engine actions (S1, `SocketStepUp`) and to open an agent's terminal (`/agty/attach/:id`, closed 4001 `proof` without one, S5.1: its keys reach Claude Code's own mode switch and `/permissions`); the page proves the device and reconnects (`ensureAgentTerminalProof`). Under 패스키 필수 with any passkey on file a device-key step-up counts for nothing, so the Home-Screen handoff code (`POST /api/auth/handoff-code`, a step-up once the QR tab has a device key) needs a passkey tap at that address; a phone with none is refused and told to tap again or type a 기기 추가 short code into the app (`auth.handoff.stepUp`; fail closed, owner decision 11-13). Revoking a device also ends what a synced copy of its passkey let in, to the end of the chain: keys it registered, their passkeys and the keys those made, and the sessions its invites, handoffs and approvals made (`viaPasskey` on the session, the code, the approval and the key). Such a session cannot tie an unbound passkey to a device (`POST /api/auth/passkeys/:id/device`, 403 `passkey_bind_from_copy`): bound to a device outside the chain it would log in alone past the revoke; an unbound passkey it registers logs in only beside a device-key proof. The chain can be long in the ordinary flow (a new Mac that logged in with the iCloud copy of the phone's passkey, and the iPad it invited, go when the old phone is revoked); the confirmation counts only the picked device's own passkeys, and the security record gets one `deviceRevoked` line per key that went with it (detail `chain`, "함께 로그아웃됐어요"). The host token persists in `<office folder>/standalone-token` (0600); `--rotate-token` replaces it, so every URL carrying the old token stops working. Login sessions, device keys and passkeys stay (`sessions.json`, `devices.json`, `passkeys.json` load as they were): sign devices out from the device list (one row, or every other device).

The **hooks preference is persisted only after the install/uninstall settled and the on-disk result agrees** — writing it first strands the user when an uninstall fails: entries still firing, but a persisted hooks-off makes the next startup skip the consent/install path entirely.

Server discovery is written to `<office folder>/server.json` and `<office folder>/servers/<pid>-<port>.json` (port, pid, token, capabilities), 0600, removed on stop (self-only). A second server reuses a live registry entry of the same kind and access, or starts its own. For one release both are also written to `~/.pixel-agents/` (below).

## ClientMessageHandler

Single dispatch point for `ClientMessage`. Each variant calls into `AgentRuntime`, `AgentStateStore`, `LayoutPersistence`, or `FileStateAdapter`, or delegates to host-specific callbacks (`onLaunchAgent`, `onOpenSessionsFolder`, `onExportLayout`, `onImportLayout`, `onSetHooksEnabled`). Both surfaces wire the same handler.

## Engine agents in our PTY host (ADR-0018)

The agty engine (`server/src/agent-tycoon/engine/engine.ts`) drives each agent through the provider its assignment names. Since TERM-P3 every new Claude agent is `claude-pty`: Claude run directly in our PTY host (`server/src/agent-tycoon/ptyhost/`, `agents/claude/claudePty.ts`); `claude` (`claude --bg` + `claude attach`) is the emergency backup, kept as it is until P5 removes it. The tools and agents still see the CLI as `claude` (`registry.ts cliOf`).

- **Moving an agent**: `agty move-pty <name>`, the project card's 새 터미널 방식 switch, or the engine action `edit` with `provider: claude-pty` (one path, `Engine.moveToPty`). Off: only the provider changes. On: refused (`pty_move_busy`) while its turn, a `run_in_background` shell, a background sub-agent (or a count not known yet) or a dialog only its terminal answers is not over (`Engine.stoppable`, the restart-when-idle rule); then `claude stop`, `claude --resume <same id>` in the host, and success only once a host session with that id is idle (`PTY_MOVE_IDLE_MS`); anything short of that restores the record and restarts the old session, with the reason. Back to `claude` only while off.
- **Moving every agent** (owner only): `agty move-pty --all` / `--stop`, or the 모두 새 터미널로 옮기기 button in the 현황판 engine section (`engineMoveAll`, privileged; `engineState.moveAll` = `{done, total}` while it runs). `Engine.moveAll` queues the Claude-mode agents and moves them one at a time through `moveToPty`: off agents, Workers, Leads without Workers, then Leads with Workers (the orchestrators). A running agent is looked at every `PTY_MOVE_ALL_POLL_MS` and moved when idle; past `PTY_MOVE_ALL_WAIT_MS` (30 min) it is skipped with the reason and the queue goes on. One feed line per agent (`pty_move`: moved / skipped / rolled_back + reason), then a summary (`pty_move_all`). A second request while it runs is refused; stop ends it after the agent being moved. ponytail: in memory, so a daemon restart ends it; pressing again skips the agents already moved.
- **Permission prompts** of a PTY agent come from Claude Code's `PermissionRequest` hook, handed over in `--settings` (`claudePty.ts permissionHooks`; no settings file is written). The hook runs `agty permission-hook`, which asks over the control socket with the session's `AGTY_AGENT_TOKEN`; `Office.askPermission` shows the usual PERM-PROMPT card and the owner's 허용/거부 is the decision. No answer within `PTY_PERMISSION_WAIT_MS` (7 days since T-272, so the card stays answerable; the control socket's idle limit for it is `CONTROL_PERMISSION_MS`) or no daemon: no decision, and Claude shows its own dialog in the agent's terminal. The card ends, unanswered, when the PTY terminal of the session that asked closes (a session stopped under a waiting hook), and with chat off there is no card at all: no decision at once. The screen-reading PERM-PROMPT path (`permissionWait.ts`, `claude agents --json`) runs only for remaining `--bg` agents.
- **The owner's words to a running sub-agent** (T-241) take the same road the other way: a PTY agent on Claude Code 2.1.163 or later (`DIRECT_HOOKS_MIN_VERSION`, read from `claude --version`; an older one gets none of these hooks) also has `SubagentStart`, `PostToolUse` and `SubagentStop` hooks in `--settings` (`subagentHooks`) running `agty subagent-hook`. Only a hook fired inside a sub-agent (its input has `agent_id`) asks the daemon, besides the two Lead hooks below; every other call of the session ends in the CLI (on this PC, 12-08: about 78 ms a call against 45 ms for a bare `node`, about 84 ms when the daemon is asked). The CLI's request has a total deadline (5 s for this hook), after which it exits 0 with no output. `office/directWords.ts` gives each sub-agent a mark at its start (memory only, never logged or sent to a page), holds words sent to a run that runs and has a mark, and hands them out once as the next hook's `additionalContext` (`⟨owner <mark>⟩ <words>`); words it cannot hand out (no mark: a Lead without the hooks or a restarted daemon; the run ended; the mark seen in a transcript record that is not a hook's own) go to the spawner as the T-231 relay, taken out of the list first, so never both. Waiting words are kept in `<config>/direct-words.json`; a 2 s sweep runs only while some wait or a Lead is still to be told. Words whose relay is refused `DIRECT_RELAY_TRIES` times, or that nothing took for `DIRECT_WAIT_MAX_MS` (a run whose record never ends), are `dropped`: passed on neither way, and the composer says so. WorkRun `direct` and `words` tell the page; 전해졌어요 means handed over, not acted on (real runs: acted on 5 of 6, see `ownerNote`). The agent that started the run then learns what the owner wrote there (`leadLine`: `DIRECT_LEAD_LINE`, information needing no reply, then the run and the words, never the mark), once per message: from its own `PostToolUse` of the Agent call (a foreground run's result; the CLI asks the daemon for that tool only, with its `tool_use_id`) or its `UserPromptSubmit` of the `<task-notification>` naming the sub-agent (a background run's report); when neither came within `DIRECT_LEAD_GRACE_MS` of the run's end, one engine line (`notice: 'fyi'`). Relayed words need none: the agent passed them on itself.
  - **What the mark guarantees, and what it does not.** It stops text the model reads (a command's output, a web page, a file) from passing as the owner: such text cannot carry a mark it never saw. It does not stop code running in the session: that code can ask the daemon over the control socket with the session's `AGTY_AGENT_TOKEN`, as the hook does (the same trust as every other `agty` command an agent runs), and can read the mark in the sub-agent's transcript, where Claude Code records the hook's context.
  - **The leak guard's limits.** It matches the mark as written (8 hex digits in one piece; a mark re-encoded, split or spelled out is not seen), it looks only while words for that sub-agent wait or a run view asks (`ready`), and on a find it fails safe: the direct way closes for that sub-agent and its words go by the relay.

## ServerAgentState (server/src/types.ts)

Per-agent runtime data: provider reference, session key, transcript-fallback fields (`jsonlFile`, `fileOffset`, `lineBuffer`), tool state Maps and Sets, team fields (`teamName`, `agentName`, `isTeamLead`, `leadAgentId`, `teamUsesTmux`), context usage (`contextTokens`, `maxContextTokens`, `sawMainChainUsage`), and the **`hookDelivered`** flag that suppresses heuristic timers when hooks are flowing.

## Persistence

```
<settings directory>/office/     officeDirectory(home): ~/.config/agent-tycoon/office
  config.json              { standalone, externalAssetDirectories, hooksConsent, hooksEnabled (both per-provider), directories }
  standalone-state.json    { agents, seats }
  layout.json              OfficeLayout
  standalone-token         server token (0600)
  server.json              { port, pid, token, ... } legacy single-target pointer
  servers/<pid>-<port>.json  registry the hook script fans out to
  hooks/claude-hook.js     Bundled hook script (CJS, shebang), when hooks are installed
```

**The move out of `~/.pixel-agents` (2026-11).** That folder is the upstream project's, and its VS Code extension may share it (`vscode-state.json`, its own `server.json`/`servers/` entries and hook). At every start, before anything reads, `migrateOfficeFolder` (`server/src/officeFolder.ts`) copies OUR four files (`config.json`, `standalone-state.json`, `layout.json`, `standalone-token`) into the office folder: per file copy to `<name>.migrating`, compare sha256 with the original, rename (the switch), then count that every original has its twin; a file already in the office folder is never overwritten, so a re-run changes nothing and a run cut short is finished by the next one. Nothing in `~/.pixel-agents` is moved, rewritten or deleted. For one release (`ponytail:` in officeFolder.ts and server.ts):
- every reader falls back to `~/.pixel-agents/<file>` when the office folder lacks it (`officeFileToRead`); writes always go to the office folder;
- a full reset (`agty uninstall --reset`) keeps `~/.pixel-agents/config.json` and `layout.json` (maybe upstream's), so it leaves `<office folder>/pixel-agents-skipped` (`legacyOfficeSkipFile`): with it, the move and the read fallback skip `~/.pixel-agents` and the reset is not undone at the next start;
- the server writes `server.json` and its `servers/` entry to `~/.pixel-agents` too (and removes both on stop), because a Claude session started before the upgrade keeps running the settings.json entry it started with, `~/.pixel-agents/hooks/claude-hook.js`, and that old script only looks there. The new hook script reads the office folder;
- an old `~/.pixel-agents/hooks/claude-hook.js` settings entry counts as ours only while no Pixel Agents extension is installed in the home (hooks-consent.md).
The release after drops the fallback and the dual write, and then deletes only those four files (plus our own `server.json`/`servers/` entries) from `~/.pixel-agents`. Browser `localStorage` is per device and origin; the move does not change the origin, so nothing there moves.

`FileStateAdapter({ namespace })` backs both runtimes. Per-namespace settings: `soundEnabled`, `lastSeenVersion`, `alwaysShowLabels`, `watchAllSessions`, `hooksInfoShown` (the hooks preference is per-provider and machine-global, at the config top level). The `vscode` namespace (config key and `vscode-state.json`) belonged to the removed VS Code extension: a config that still has the key is read, and the next write drops it.

Layout writes are atomic via tmp + rename. Cross-window watching is hybrid (`fs.watch` + 2 s polling). `markOwnWrite()` prevents the watcher from re-reading our own write.

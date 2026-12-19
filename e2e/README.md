# Agent Tycoon e2e tests

Playwright end-to-end tests for the standalone daemon (`node dist/cli.js`) in a headless browser. This README is the single source of truth for what's e2e-tested, what's not, and how to run the suite.

## What this suite covers

Behavioral overview by area. Each area corresponds to a `test.describe` block in the spec files, an `@area:` tag on each test title, and an Allure `epic` label.

Every flow is one path a user walks plus the one refusal that matters, on the standalone daemon with the engine on and the engine fake as `claude` (see "Mocking model & rules"). The seed of each flow is its `standaloneOptions` (agents, scenarios, `firstRun`, `noClaude`, `cliArgs`, `env`); the page is logged in through the daemon's login link, as the installer does.

### Access (`@area:access`)

The first open on a new PC asks how to connect and, once, how new agents ask for permission; the host link logs in, a code adds a second device, sign-out puts it back out.

### Dev room (`@area:devroom`)

A Worker's worktree waiting for review is read in the dev room and merged.

### Files (`@area:files`)

Browse a project's files, preview, download, edit and save.

### Jobs (`@area:jobs`)

A job an agent started shows its progress and log and stops when asked; the 현황판's 타임라인 draws the jobs and sub-agents on one time axis.

### Messenger (`@area:messenger`)

A direct message reaches the agent and its reply is read and kept; a group room post that mentions everyone gathers the replies under it; a permission card is answered with its buttons (never with keys); a conversation Claude retired for idleness wakes with one tap of 깨우기 and is sent nothing.

### Office (`@area:office`)

Add an agent from the office, start, stop and remove it; watch it work, hand work to sub-agents and wait for an answer; the daemon restarts and the page, the agent and the draft are still there; without Claude Code the office says how to install it and picks it up.

### Settings (`@area:settings`)

The screen style and the language stick across a reload, and the messenger works in both styles.

### Terminal (`@area:terminal`)

The conversation opens the agent's own live terminal; closing the tab leaves the agent running.

### Mobile shell (`@area:mobile`)

The office on a phone-sized touch viewport (`PHONE`: 390×844, `hasTouch`): the Dock shows one page at a time, keeps the conversation, answers a permission, and Back stays in the app. Taps use Playwright's real touch input. The gesture state machines (edge swipe, terminal touch, card order) are unit-tested on the webview Node runner.

## What's NOT covered (gaps + deferred)

Scenarios that exist as product behavior but are not in the automated suite. PRs that close a gap should remove the corresponding row.

| Scenario                                                                             | Why not automated                                                                                                    | Tracked        |
| ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- | -------------- |
| External asset directory add/remove via Settings                                     | Needs bundled test asset packs                                                                                       | none           |
| Bypass-permissions startup flag                                                      | Security-sensitive; manual review path                                                                               | none           |
| Mobile key bar (Esc, Tab, arrow slide, paste) above the software keyboard            | Only shows while the iOS/Android keyboard shrinks the visual viewport; headless browsers have no software keyboard   | manual (phone) |
| Terminal long-press selection, copy pill, handles, flick scroll; canvas pinch zoom   | Multi-touch timing gestures; the decision logic is unit-tested (`touchGesture`, `edgeSwipe`), the device feel is not | manual (phone) |
| Mobile card bar long-press reorder                                                   | Long-press + drag on a horizontal scroller; ordering rules unit-tested (`cardBar.test.ts`)                           | manual (phone) |
| Terminal: tap a URL, two-finger pan, trackpad key; verbatim copy and Alt+C           | Gestures and clipboard rules owned by `agent-tycoon/test/run-terminal.ts`, `run-phone-zoom.ts` and the unit tests    | runner         |
| Layout editor, Directories and the launch drawer, the old Settings modal, Debug View | Not reachable in the rebuilt office; the upstream components are a cleanup of their own                              | none           |

The VS Code extension and its e2e suite (spawn paths, lifecycle regressions, teams routing, the hooks-off matrix, layout editor) were removed on 2026-11-01. The suite was rebuilt on 2026-11-13 (T-99) as the core flows above; the rest stays with the runners (`agent-tycoon/test/run-*.ts`).

## Pre-release manual smoke (~20 min)

CI green on this suite is the safety net for behavioral regressions. The checks below are what e2e can't meaningfully assert on (visual polish, real-Claude integration, cross-process behaviors).

**Visual + interactive polish** (after any change touching `renderer.ts`, `spriteCache.ts`, `colorize.ts`, `*.tsx`, CSS, or `editorActions.ts`):

- Pan around the office with middle-mouse drag — characters z-sort correctly against same-row chairs and lower-row desks, no flicker.
- Spawn 3+ agents — matrix spawn animation renders cleanly, characters move smoothly between seats.
- Open the Layout editor — paint floor with HSBC sliders, place + rotate (R) furniture, toggle on/off (T) state, drag-to-move in SELECT, multi-stage Esc unwinds correctly.
- Hover and click characters — overlay text positioning is correct, selection outline crisp, click on a seat reassigns.

**Real Claude Code integration** (mock-claude is a fixture; real Claude's JSONL has edge cases the mock doesn't):

- `node dist/cli.js`, open the printed URL in Chrome, Firefox AND Safari, run a real Claude session in a terminal — confirm characters appear and animate via WebSocket, with a few tool-heavy turns and a permission-requiring tool.
- Use a session with a large pasted image (multi-MB base64 user message) — confirm the "Possible format issue" warning doesn't false-fire and tool tracking still works.
- Test with one MCP server installed — confirm `mcp_progress` records don't break tool status.
- Refresh the browser mid-session — WebSocketTransport reconnects, agents reappear from server state.

**First-run experience** (in a temp HOME, never the real one):

- Start the daemon with an empty office folder — default layout loads, the Intro appears, no console errors.

## Running

```bash
npm run compile && npm run e2e               # full suite

npm run e2e -- --grep "@area:messenger"      # filter by area tag
npm run e2e -- --headed                      # watch chromium

npm run e2e:inventory                        # regenerate the inventory section below
npm run test:report                          # build the Allure dashboard from latest run
npm run test:report:open                     # serve + open the Allure dashboard in a browser
```

## Mocking model & rules

E2E tests drive the daemon through a Claude-like **process boundary**, not by poking internals. The fixture (`e2e/fixtures/standalone.ts` -> `e2e/helpers/standalone.ts` on `server/src/agent-tycoon/testHome.ts`, the same temp HOME the runners use) puts the **engine fake** (`agent-tycoon/test/fake-claude/engine.cjs` + `pty-tui.cjs`) in `<home>/bin/claude` and starts the daemon with `--engine on --allow-actions --allow-chat`. The engine starts each agent as `claude -n <name>` in its own PTY host, so the fake behaves like the real CLI for the parts the daemon observes: the probes (`--version`, `--help`, `-p /usage`), the trust and bypass dialogs, a session file and OSC status, an append-only JSONL transcript, typed prompts and the `PermissionRequest` hook from `--settings`. A scenario is handed to it through `<home>/.claude-mock/scenario-queue.json` (never an environment variable: the engine starts Claude with a clean one); `e2e/fixtures/mock-claude-runner.cjs` plays it.

The builder is `claudeScenario(name)` in `e2e/helpers/mock-claude.ts` (documented in CONTRIBUTING.md -> "Mock claude"). Its verbs for an engine agent:

- `.forAgent(name)` -- the scenario belongs to the session started as `claude -n <name>` and is kept: a restart or `--resume` of that agent plays it again. Probes never claim it.
- `.onPrompt(text)` -- the `.at(ms)` steps after it run when a submitted prompt contains `text`, counted from that prompt; the session is `busy` until the last step, then `idle`. No match: the fake's own echo reply.
- `.at(ms).appendJsonl(record)` -- a transcript record (`buildAssistant*Record`, `buildUserToolResultRecord`, `buildTurnDurationRecord` in `helpers/team.ts`).
- `.at(ms).emitHook(permissionRequest('{{sessionId}}', tool, input))` -- inside a prompt: the session runs its own `PermissionRequest` hook, status `waiting`, the clock stops until the card is answered; `{{permission}}` is `allow` or `deny` in the steps after it.
- `.at(ms).emitHook({ hook_event_name: 'SubagentStart' | 'PostToolUse' | 'SubagentStop', agent_id, ... })` -- inside a prompt: the session runs its own sub-agent hook from `--settings` (T-241) as Claude Code does for that sub-agent, and writes a returned `additionalContext` into the sub-agent's transcript as a `hook_additional_context` record.
- `.at(ms).writeJson / .deletePath / .exit` -- as before. `withoutAutoInit` and `holdOpenFor` mean nothing for an engine session.

Rules for a correct test:

- **Drive behavior through a scenario, not by hand.** Define timed actions with the builder and let the mock perform them. A test body never writes a transcript or fires a hook.
- **Transcripts are append-only.** Existing JSONL lines are never mutated in place; new records appear later in the stream.
- **Seeding state before the daemon starts is setup, not driving.** `standaloneOptions` (`agents`, `scenarios`, `firstRun`, `noClaude`, `cliArgs`, `env`) and `agty(...)` (the CLI as a user of this HOME runs it) are the sanctioned ways in; the fixture also offers `stopHost`/`startHost` for a restart and `loginUrl()`.
- **Assert only on Playwright-visible outcomes** -- the DOM the product already marks (`[data-testid="status-icon-anchor"][data-ring]`, `agent-card`, `party-waiting`, `permission-card`, `<html data-ui-theme lang>`) -- never on the mock's internals. The mock never decides pass/fail.
- **Never touch the real thing.** Each test gets its own temp HOME, port and daemon; nothing reads `~/.claude`, `~/.config/agent-tycoon` or port 18240, and teardown ends only the PTY host and fake sessions of that HOME.

## What to read before adding a test

- `CLAUDE.md` — architecture and message protocol
- `e2e/fixtures/standalone.ts` — fixture lifecycle (temp HOME, own server)
- `e2e/helpers/` — every helper, especially `standalone.ts` (the launcher), `mock-claude.ts`, `messenger.ts`, `office.ts`, `team.ts` (record builders) and `hooks.ts` (`permissionRequest`)
- `server/src/agent-tycoon/testHome.ts` — the temp HOME, the daemon start and the page pins the fixture stands on

When you add a new test:

- Pick a `test.describe` block that matches an existing `@area:` tag, OR add a new area to the "What this suite covers" section above and pick a tag.
- Add `@area:<tag>` to the test title.
- Add Allure `epic` / `feature` / `story` labels matching the area.
- Run `npm run e2e:inventory` and commit the regenerated section.

When you remove a test:

- Run `npm run e2e:inventory` so the inventory drops it.
- If the scenario it tested is now manual or deferred, add a row to "What's NOT covered".

## Test inventory

This section is auto-generated. Do not edit between the markers; CI fails on drift.

<!-- BEGIN:E2E-INVENTORY -->

95 tests total. Generated by `scripts/generate-e2e-inventory.mjs`. Re-run after adding or removing tests.

### `@area:office` (16 tests)

- `e2e/standalone/agent-add-start-stop.spec.ts:23` — an agent added from the office starts, stops, starts again and is removed
- `e2e/standalone/daemon-restart-reconnect.spec.ts:44` — the daemon restarts and the page, the agent and the draft are still there
- `e2e/standalone/dream-bubble.spec.ts:249` — a level-up while the messenger is open plays in a dream bubble: its corner takes no press, a press on the cloud pops it (desktop)
- `e2e/standalone/dream-bubble.spec.ts:313` — with the iso view on, the level-up plays in a dream bubble and a press on alpha still picks alpha (desktop)
- `e2e/standalone/dream-bubble.spec.ts:336` — with the party card not seen the bubble still has its trail, to where a card would be, and no ring (desktop)
- `e2e/standalone/dream-bubble.spec.ts:338` — the same level-up with no window open shows no bubble (desktop)
- `e2e/standalone/dream-bubble.spec.ts:361` — with the party card not seen the bubble still has its trail, at 125 % (desktop at 125 %)
- `e2e/standalone/engine-smoke.spec.ts:38` — a seeded engine agent works through a scenario turn and answers
- `e2e/standalone/office-keys-after-click-map.spec.ts:419` — map: the direction keys after a click on each kind of character
- `e2e/standalone/office-walk-after-click.spec.ts:126` — after a click on an idle employee, D walks that employee (an idle employee)
- `e2e/standalone/office-walk-after-click.spec.ts:140` — after a click on my own character, D walks it (an idle employee)
- `e2e/standalone/office-walk-after-click.spec.ts:177` — after a click on an idle employee on a long walk, the key turns it back (an idle employee on its way)
- `e2e/standalone/office-walk-after-click.spec.ts:221` — after a click on an employee at work, D looks around instead of doing nothing (an employee at work)
- `e2e/standalone/office-watch-work-and-wait.spec.ts:98` — watch an agent work, hand work to sub-agents and wait for an answer
- `e2e/standalone/plain-office-install-claude.spec.ts:18` — without Claude Code the office says how to install it and picks it up once installed
- `e2e/standalone/rest-on-wake.spec.ts:69` — a message that wakes a resting conversation with old compactions plays no 휴식

### `@area:messenger` (25 tests)

- `e2e/standalone/dm-send-reply.spec.ts:66` — a direct message reaches the agent, its turn shows, the reply is read and kept
- `e2e/standalone/group-room-mention.spec.ts:35` — a group room post mentioning everyone gathers both replies under it
- `e2e/standalone/messenger-copy-part.spec.ts:49` — a part of a reply is picked in the sheet and copied alone
- `e2e/standalone/messenger-download-all.spec.ts:44` — several attachments are taken with one 모두 받기, one attachment has none
- `e2e/standalone/messenger-history-gone.spec.ts:93` — a stopped agent whose conversation file was removed says so; one that never talked says 대화 없음 (desktop)
- `e2e/standalone/messenger-history-reconnect.spec.ts:69` — after a reconnect deep in a long conversation, scrolling up still reaches its start
- `e2e/standalone/messenger-list-last-message.spec.ts:39` — a stopped agent keeps its last message and time in the list, which is ordered by it
- `e2e/standalone/messenger-list-last-message.spec.ts:116` — a long tool run and the boss's waiting message keep a working agent's row in the order of last messages (a working agent)
- `e2e/standalone/messenger-list-last-message.spec.ts:192` — is listed under 즐겨찾기 on top; the others stay newest first, and unpinned it goes back by time (a pinned conversation)
- `e2e/standalone/messenger-subagent-runs.spec.ts:300` — a Lead's sub-agents open in a panel beside its conversation (desktop)
- `e2e/standalone/messenger-subagent-runs.spec.ts:486` — the owner writes to a sub-agent through its Lead and sees it passed on (desktop)
- `e2e/standalone/messenger-subagent-runs.spec.ts:555` — the owner writes straight to a running sub-agent and sees it arrive; to an ended one, through its Lead (T-241 desktop)
- `e2e/standalone/messenger-tab-scroll-kept.spec.ts:68` — a conversation scrolled up keeps its place across tabs, the dock and split layouts
- `e2e/standalone/messenger-tab-scroll-kept.spec.ts:147` — a group room scrolled up keeps its place across tabs and split layouts
- `e2e/standalone/messenger-wake-resting.spec.ts:46` — a resting conversation wakes with one tap and is sent nothing (desktop)
- `e2e/standalone/messenger-wake-resting.spec.ts:78` — a wake that fails says why in a toast over the messenger, in both styles (desktop)
- `e2e/standalone/messenger-wake-resting.spec.ts:120` — on a phone the wake button sits beside the state as a 44 px target (phone)
- `e2e/standalone/messenger-wake-resting.spec.ts:131` — on a phone a failed wake says why in a toast on top (phone)
- `e2e/standalone/notice-who-waits.spec.ts:145` — the window shows who waits, answers once and folds each answer to a quiet line (two people wait)
- `e2e/standalone/notice-who-waits.spec.ts:262` — one person is open, the rest are folded; a pick opens in place and an answer brings the top back (five people wait)
- `e2e/standalone/notice-who-waits.spec.ts:328` — a double press on the messenger's card answers the first request only; the second shows after the gap (one agent asks twice)
- `e2e/standalone/notice-who-waits.spec.ts:403` — opens the conversation at the message that holds the question, answers nothing, and the reply still answers (a press on the words of a request)
- `e2e/standalone/notice-who-waits.spec.ts:630` — a press on the chip in the waiting-question card goes to the message that first asked (the quest card names its original question (desktop at 125 %))
- `e2e/standalone/notice-who-waits.spec.ts:638` — a tap on the chip in the waiting-question card folds it and goes to the message that first asked (the quest card names its original question (phone))
- `e2e/standalone/permission-allow-deny.spec.ts:56` — a permission card is answered with 허용 and 거부, never with keys

### `@area:terminal` (5 tests)

- `e2e/standalone/terminal-follow-agent.spec.ts:56` — an agent tab follows its agent to a new session and a press of 다시 연결 is a visible new try
- `e2e/standalone/terminal-follow-agent.spec.ts:126` — with its agent off the pane says so without a button, and 켜기 brings the tab back by itself
- `e2e/standalone/terminal-stepup-tap.spec.ts:37` — the terminal Face ID tap opens the passkey sheet at once and shows its refusal
- `e2e/standalone/terminal-stepup-tap.spec.ts:127` — at an address without passkeys a lost key is said with its way out, no Face ID
- `e2e/standalone/terminal-view-agent.spec.ts:46` — the conversation opens the agent's own live terminal; closing the tab leaves it running

### `@area:jobs` (15 tests)

- `e2e/standalone/board-maximized-open.spec.ts:88` — from the maximized 현황판, the boss's message card opens the 메신저 in front (door) (125 %)
- `e2e/standalone/board-maximized-open.spec.ts:88` — from the maximized 현황판, the boss's message card opens the 메신저 in front (time) (125 %)
- `e2e/standalone/board-maximized-open.spec.ts:88` — from the maximized 현황판, the boss's message card opens the 메신저 in front (door) (scale 1) (at scale 1)
- `e2e/standalone/board-maximized-open.spec.ts:88` — from the maximized 현황판, the boss's message card opens the 메신저 in front (time) (scale 1) (at scale 1)
- `e2e/standalone/board-runs-live.spec.ts:35` — the runs tab lists every run, the tqdm bars move live, the failed run leads the ended
- `e2e/standalone/board-timeline-cards.spec.ts:94` — the boss's message mark opens the conversation at that message, above the loaded part
- `e2e/standalone/board-timeline-cards.spec.ts:94` — the boss's message mark opens the conversation at that message, above the loaded part (125 %) (on the owner's 125 % screen)
- `e2e/standalone/board-timeline-cards.spec.ts:139` — a sub-agent's card says what it was given, its first lines and 더 보기 for the rest
- `e2e/standalone/board-timeline-cards.spec.ts:139` — a sub-agent's card says what it was given, its first lines and 더 보기 for the rest (125 %) (on the owner's 125 % screen)
- `e2e/standalone/board-timeline-period.spec.ts:72` — 7일 and 30일 list the days from the kept records, a past day opens as its chart
- `e2e/standalone/board-timeline-real-data.spec.ts:137` — an hour of work reads apart, every run opens its card (an hour)
- `e2e/standalone/board-timeline-real-data.spec.ts:189` — a day of work on the 오늘 range (a day)
- `e2e/standalone/board-timeline-real-data.spec.ts:205` — nothing yet says so (a fresh office)
- `e2e/standalone/board-timeline.spec.ts:62` — the timeline shows the runs by kind, the failed one as failed, a card per bar and two windows
- `e2e/standalone/jobs-run-stop.spec.ts:15` — a job an agent started shows its progress and log, and stops when asked

### `@area:devroom` (4 tests)

- `e2e/standalone/devroom-branch-view.spec.ts:23` — the branch view draws the trunk, a tip per worktree and today's merge as a loop, and opens the picked one's panes
- `e2e/standalone/devroom-issue-story.spec.ts:78` — the issue view tells a worktree issue as its steps and opens the existing views (desktop)
- `e2e/standalone/devroom-issue-story.spec.ts:146` — the phone lists the issue first and opens its story with a way back (phone)
- `e2e/standalone/devroom-worktree-merge.spec.ts:17` — a Worker worktree waiting for review is read and merged in the dev room

### `@area:files` (1 tests)

- `e2e/standalone/files-browse-preview-edit.spec.ts:17` — browse a project, preview, download, edit and save a file

### `@area:settings` (2 tests)

- `e2e/standalone/settings-style-language.spec.ts:56` — the screen style and the language stick across a reload and the messenger works in them
- `e2e/standalone/start-recovery-lines.spec.ts:32` — start and recovery says in three lines that the office is on, from when, and which agent is really stopped

### `@area:access` (4 tests)

- `e2e/standalone/access-screen.spec.ts:76` — the access screen says how the office is open, offers the saved DuckDNS name and asks before a cut (desktop)
- `e2e/standalone/access-screen.spec.ts:168` — on a phone the 접속 tab is about this phone, and a move without the key says what to do under its button (phone)
- `e2e/standalone/first-run-onboarding.spec.ts:28` — a new PC asks how to connect and, once, how new agents ask for permission
- `e2e/standalone/login-and-device-add.spec.ts:28` — the host link logs in, a code adds a device, sign-out puts it back out

### `@area:mobile` (8 tests)

- `e2e/standalone/board-issue-groups.spec.ts:289` — the picker is a list above the board on a phone; a tap shows that group (phone)
- `e2e/standalone/dream-bubble.spec.ts:367` — a level-up while the messenger's page is open plays in a dream bubble above the composer (phone)
- `e2e/standalone/dream-bubble.spec.ts:401` — with the iso view on, the same level-up plays in a dream bubble (phone)
- `e2e/standalone/messenger-history-gone.spec.ts:162` — the pane says the past conversation is no longer here, each sentence on one line (on a 360 px phone)
- `e2e/standalone/messenger-list-last-message.spec.ts:218` — the phone list has the same 즐겨찾기 head on top (a pinned conversation › on the phone)
- `e2e/standalone/messenger-phone-tool-lines.spec.ts:47` — a Lead's command lines sit close together on a phone, the composer's buttons keep the finger size (phone)
- `e2e/standalone/messenger-subagent-runs.spec.ts:605` — on a phone a Lead's sub-agents come up in a sheet over its conversation (phone)
- `e2e/standalone/phone-dock-pages.spec.ts:88` — the phone Dock shows one page at a time, keeps the conversation, answers a permission and Back stays in the app

### `@area:board` (15 tests)

- `e2e/standalone/board-confirm-flow.spec.ts:113` — issues in review are confirmed one at a time; still wrong goes back to the lead (desktop)
- `e2e/standalone/board-confirm-flow.spec.ts:272` — a row of the list opens its issue: the card moves on from there, his line survives, a put-off row comes back (desktop)
- `e2e/standalone/board-confirm-flow.spec.ts:347` — a pick in a list taller than the window keeps his place: the list scrolls on its own beside the card (desktop)
- `e2e/standalone/board-confirm-flow.spec.ts:399` — still wrong with a picture: it goes up with the answer, rides the note and the lead, and reads back as a chip (desktop)
- `e2e/standalone/board-confirm-flow.spec.ts:490` — a picture of the check opens large in the viewer: before and after a step apart, Esc gives the card back (desktop)
- `e2e/standalone/board-confirm-flow.spec.ts:536` — the viewer on the owner's scaled screen (desktop at 125%)
- `e2e/standalone/board-confirm-flow.spec.ts:552` — on a phone the answers stay above the dock while the card and the queue scroll (phone)
- `e2e/standalone/board-confirm-flow.spec.ts:591` — on a phone a tap on a picture opens the viewer (phone)
- `e2e/standalone/board-confirm-flow.spec.ts:612` — on a phone a pick brings the top of the card into view (phone)
- `e2e/standalone/board-confirm-flow.spec.ts:633` — on a phone a picture chip sits under the line and the answer stays on screen (phone)
- `e2e/standalone/board-issue-groups.spec.ts:177` — the issues by version and by week: words per group, a press shows its cards, the way survives a reload (scale 1) (desktop at scale 1)
- `e2e/standalone/board-issue-groups.spec.ts:177` — the issues by version and by week: words per group, a press shows its cards, the way survives a reload (scale 1.25) (desktop at scale 1.25)
- `e2e/standalone/board-project.spec.ts:29` — the list, the picked project and where each number goes
- `e2e/standalone/board-summary.spec.ts:43` — the sentence, the to-do card and one row per project, each click where it says (a busy office)
- `e2e/standalone/board-summary.spec.ts:150` — everyone rests and nothing waits on the owner (a quiet office)

<!-- END:E2E-INVENTORY -->

## Coverage philosophy

We do not measure e2e via code coverage (too noisy, doesn't map to user-observable scenarios). Coverage is tracked by:

1. **The inventory section above** — every test in the suite with its area tag and file:line.
2. **The "What's NOT covered" gap list** — deliberately maintained; closing a gap removes the corresponding row.
3. **Allure dashboard** — `epic` / `feature` / `story` labels group tests by area without needing this file. Run `npm run test:report` after a suite run, then open `allure-report/allure/index.html` → Behaviors view.

/**
 * D3 / GP-4 shape: dist/cli.js in a temp HOME (the engine fake as `claude`), one
 * project with its Lead and two Workers added and started through `agty worker`.
 * Checks: three sessions and three characters; the messenger lists the project
 * (= its Lead) with its Workers collapsed under it; the project conversation
 * reaches the Lead, a Worker DM that Worker, a room mention only the mentioned
 * Worker, and `agty send <project>` the Lead. Screenshots in agent-tycoon/artifacts/d3/.
 *
 * W1 (the 현황판's 프로젝트 tab): the project is a git clone with a loose change and one task
 * worktree, a second project `beta` has a task of its own. The member card of Worker alpha-a
 * opens its conversation. The 요약 lists the projects only (no Worker card; the Workers'
 * characters stay). The 프로젝트 tab on alpha: its head (name, folder), 이슈 with alpha's task
 * only and the task worktree on its card; picking beta shows beta's task alone; the project and
 * tab are remembered across a reload; on a phone the Dock page does the same and nothing is wider
 * than the screen. Screenshots in agent-tycoon/artifacts/w1/.
 *
 * D3b: "새 에이전트 만들기…" in the 개발실's 새 워크트리 sheet adds alpha-c (a refusal shows in the
 * form; its row in the sheet and its character appear). EX-7a, both modes: 'Lead 로' in alpha-a's
 * member card ⋯ menu (the old Lead goes on as Worker alpha-a), and later
 * `agty worker promote alpha-b --old stop`; sampled every 20 ms meanwhile: never two Leads of
 * alpha on disk, never two live sessions named alpha. The new Lead's first typed message is the
 * swap prompt; `agty send alpha` reaches it. EX-7b: the Lead stopped (its card's 끄기), Worker
 * alpha-b finishes a Task with its own token, then the swap: the new Lead's prompt lists it, the
 * Task keeps its assignee (by assignment id; a Worker's `task done` now hands the Task to review),
 * and the project chat scrolls back into the old
 * Lead's turns. Screenshots in agent-tycoon/artifacts/d3b/.
 *
 * The temp HOME is removed at the end, after the terminal host (which outlives the daemon for up to
 * a minute and writes under ptyhost/) has exited; the wait is bounded.
 *
 *   LIBGL_ALWAYS_SOFTWARE=1 GALLIUM_DRIVER=llvmpipe nice -n 10 taskset -c 4-7 node_modules/.bin/tsx agent-tycoon/test/run-lead-workers.ts <port 18256-18599>
 */
import type { Browser, Page } from '@playwright/test';
import { devices } from '@playwright/test';
import { execFile, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

import { configDirectory } from '../../server/src/agent-tycoon/configPath.js';
import { makeTempRepo } from '../../server/src/agent-tycoon/engine/git/testRepo.js';
import { Worktrees } from '../../server/src/agent-tycoon/engine/git/worktrees.js';
import { joinRegistry } from '../../server/src/agent-tycoon/engine/registry.js';
import { transcriptPath } from '../../server/src/agent-tycoon/providers/claudeProvider.js';
import {
  assertPortFree,
  killFakeSessions,
  launchBrowser,
  makeEngineHome,
  openOfficeWindow,
  REPO_ROOT,
  sparePort,
  startDaemon,
} from '../../server/src/agent-tycoon/testHome.js';

const port = sparePort();
const OUT = path.join(REPO_ROOT, 'agent-tycoon/artifacts/d3');
const OUT_W1 = path.join(REPO_ROOT, 'agent-tycoon/artifacts/w1');
const OUT_D3B = path.join(REPO_ROOT, 'agent-tycoon/artifacts/d3b');
const FONT = '/mnt/c/Windows/Fonts/malgun.ttf';
const FONT_CSS = `@font-face { font-family: 'FS Pixel Sans'; src: url('/__d3/malgun.ttf'); unicode-range: U+1100-11FF, U+3130-318F, U+AC00-D7A3; }`;
const DEADLINE_MS = 540_000;
const AGENTS = ['alpha', 'alpha-a', 'alpha-b'] as const;
let oks = 0;

const check = (ok: unknown, text: string) => {
  if (!ok) throw new Error(`check failed: ${text}`);
  oks++;
  console.log(`ok - ${text}`);
};
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function eventually(what: string, test: () => boolean, timeout = 20_000): Promise<void> {
  for (const end = Date.now() + timeout; ; await wait(200)) {
    if (test()) return;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
  }
}

/** The terminal host of `home` (its pid is in this HOME's ptyhost/host.log): polls `kill -0` every 500 ms for at most `maxMs`. Never kills it. */
async function hostGone(home: string, maxMs = 90_000): Promise<void> {
  let pid = 0;
  try {
    const log = fs.readFileSync(path.join(configDirectory(home), 'ptyhost/host.log'), 'utf8');
    pid = Number([...log.matchAll(/listening, pid (\d+)/g)].pop()?.[1] ?? 0);
  } catch {
    return; // no host was started
  }
  if (!pid) return;
  for (const end = Date.now() + maxMs; Date.now() < end; await wait(500)) {
    try {
      process.kill(pid, 0);
    } catch {
      return; // gone
    }
  }
  console.warn(`terminal host ${pid} still running after ${maxMs} ms`);
}

async function main() {
  await assertPortFree(port);
  fs.mkdirSync(OUT, { recursive: true });
  fs.mkdirSync(OUT_W1, { recursive: true });
  fs.mkdirSync(OUT_D3B, { recursive: true });
  const { home, bin } = makeEngineHome();
  const cfg = configDirectory(home);
  // Our own temp HOME: its daemon's port is the spare one, never the live daemon's.
  fs.writeFileSync(path.join(cfg, 'config.json'), JSON.stringify({ accessChosen: true, port }));
  // W1: alpha is a git clone with committed code, a loose change and one task worktree.
  const repo = makeTempRepo();
  repo.write('src/app.ts', 'export const value = 1;\n');
  repo.git(['add', '-A']);
  repo.git(['commit', '-q', '-m', 'add app']);
  repo.git(['push', '-q', 'origin', 'main']);
  repo.write('src/app.ts', 'export const value = 2; // tuned\n');
  repo.write('notes.md', '# Notes\n');
  const folder = repo.folder;
  const tree = path.join(folder, '.worktrees', 'b');
  fs.mkdirSync(tree, { recursive: true });
  await new Worktrees({
    file: path.join(cfg, 'worktrees.json'),
    run: repo.run,
    log: () => undefined,
  }).create({ name: 'alpha', folder }, 'login', { taskId: 'login' }); // the Task `login` added below owns it
  const betaFolder = path.join(home, 'work', 'beta');
  fs.mkdirSync(betaFolder, { recursive: true });
  fs.mkdirSync(path.join(home, '.claude/sessions'), { recursive: true });
  fs.writeFileSync(
    path.join(cfg, 'projects.json'),
    JSON.stringify({
      v: 2,
      projects: [
        { projectId: 'p_aaaaaaaaaa', name: 'alpha', folder, room: '개발실', leadAssignmentId: 'a_aaaaaaaaaa' },
        { projectId: 'p_bbbbbbbbbb', name: 'beta', folder: betaFolder, room: '개발실', leadAssignmentId: 'a_bbbbbbbbbb' },
      ],
    }),
  );
  fs.writeFileSync(
    path.join(cfg, 'assignments.json'),
    JSON.stringify({
      v: 1,
      assignments: [
        { assignmentId: 'a_aaaaaaaaaa', projectId: 'p_aaaaaaaaaa', role: 'lead', provider: 'claude', wantRunning: true },
        { assignmentId: 'a_bbbbbbbbbb', projectId: 'p_bbbbbbbbbb', role: 'lead', provider: 'claude', wantRunning: false },
      ],
    }),
  );
  const daemon = startDaemon(
    { home, claudePath: path.join(bin, 'claude') },
    port,
    ['--engine', 'on', '--allow-chat', '--allow-actions', '--no-terminal'],
    { FAKE_TURN_MS: '400', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  );
  console.log(`daemon pid ${daemon.child.pid} on ${port}, HOME ${home}`);
  let browser: Browser | undefined;
  const opened: Page[] = [];
  let replier: ReturnType<typeof setInterval> | undefined;
  const deadline = setTimeout(() => {
    console.error('deadline');
    daemon.child.kill('SIGKILL');
  }, DEADLINE_MS);
  try {
    const cli = (...args: string[]) =>
      spawnSync(process.execPath, [path.join(REPO_ROOT, 'agent-tycoon/bin/agty'), ...args], {
        env: { ...process.env, HOME: home, AGTY_OUTPUT: 'json' },
        encoding: 'utf8',
        timeout: 60_000,
      });
    const json = (r: ReturnType<typeof cli>) => JSON.parse(r.stdout || '{}') as Record<string, unknown>;
    // A job (the Lead, a `claude --bg` session) has a jobId; a Worker is a terminal session (`claude -n NAME`) without one.
    type Session = { name: string; jobId?: string; cwd: string; sessionId: string; pid: number };
    const session = (name: string): Session | null => {
      const dir = path.join(home, '.claude/sessions');
      for (const file of fs.readdirSync(dir)) {
        try {
          const parsed = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')) as Session;
          if (parsed.name === name) return parsed;
        } catch {
          /* a fake is writing */
        }
      }
      return null;
    };
    await daemon.loginUrl(); // up
    await eventually('the Lead revived', () => !!session('alpha'));

    // Two Workers through the owner's CLI (the engine action), one in a worktree of the project.
    check(json(cli('worker', 'add', 'alpha', 'alpha-a', '--model', 'sonnet')).ok === true, 'agty worker add alpha alpha-a');
    check(json(cli('worker', 'add', 'alpha', 'alpha-b', '--folder', tree)).ok === true, 'agty worker add alpha alpha-b --folder <worktree>');
    const taken = json(cli('worker', 'add', 'alpha', 'alpha'));
    check(taken.ok === false && String(taken.error).includes('이미 있는 이름'), 'a Worker cannot take the project’s name');
    for (const w of ['alpha-a', 'alpha-b']) check(json(cli('worker', 'start', w)).ok === true, `agty worker start ${w}`);
    await eventually('three sessions', () => AGENTS.every((n) => session(n)));
    const sessions = AGENTS.map((n) => session(n)!);
    check(new Set(sessions.map((s) => s.sessionId)).size === 3 && !!session('alpha')!.jobId, 'three separate sessions (ids); the Lead is a job, the Workers are terminal sessions');
    check(session('alpha-b')!.cwd === tree && session('alpha-a')!.cwd === folder, 'each session in its own folder (alpha-b in the worktree)');
    const listed = json(cli('worker', 'list')).workers as Array<{ name: string; project: string; live: boolean }>;
    check(
      JSON.stringify(listed.map((w) => [w.name, w.project, w.live])) === JSON.stringify([['alpha-a', 'alpha', true], ['alpha-b', 'alpha', true]]),
      'agty worker list: both Workers of alpha, live',
    );
    const stored = JSON.parse(fs.readFileSync(path.join(cfg, 'assignments.json'), 'utf8')) as { v: number; assignments: Array<{ role: string; name?: string }> };
    check(stored.v === 2 && stored.assignments.map((a) => a.name ?? a.role).sort().join() === 'alpha-a,alpha-b,lead,lead', 'assignments.json v2: the two Leads (alpha, beta) and alpha’s two Workers');

    // The fake answers whatever is typed into a session in its transcript.
    let serial = 0;
    const say = (name: string, role: 'user' | 'assistant', text: string) => {
      const s = session(name)!;
      const file = transcriptPath(s.cwd, s.sessionId, home);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const uuid = `${(++serial).toString(16).padStart(8, '0')}-0d30-4000-8000-000000000000`;
      const message = role === 'user' ? { role, content: text } : { role, content: [{ type: 'text', text }] };
      fs.appendFileSync(file, `${JSON.stringify({ type: role, uuid, timestamp: new Date().toISOString(), message })}\n`);
    };
    // The typed log has two shapes: a job's {id, text} and a terminal session's {name, sessionId, text}.
    // `who` is the agent's name at the time of the call (a job id looked up in the session files).
    const rawTyped = () => {
      const file = path.join(home, 'fake-claude-typed.log');
      return fs.existsSync(file)
        ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { id?: string; name?: string; text: string })
        : [];
    };
    const nameOfJob = (jobId: string): string | null => {
      const dir = path.join(home, '.claude/sessions');
      for (const file of fs.readdirSync(dir)) {
        try {
          const parsed = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')) as Session;
          if (parsed.jobId === jobId) return parsed.name;
        } catch {
          /* a fake is writing */
        }
      }
      return null;
    };
    const typed = () => rawTyped().map((t) => ({ who: t.name ?? (t.id ? nameOfJob(t.id) : null), text: t.text }));
    const typedTo = (name: string) => typed().filter((t) => t.who === name);
    let seen = 0;
    replier = setInterval(() => {
      // Only a job's input: a terminal session's fake writes its own transcript (and answers `ok: …`).
      const all = rawTyped();
      for (const item of all.slice(seen)) {
        const name = item.id ? nameOfJob(item.id) : null;
        if (!name) continue;
        say(name, 'user', item.text.replaceAll('\r', '\n'));
        say(name, 'assistant', `${name}: 받았어요`);
      }
      seen = all.length;
    }, 100);

    browser = await launchBrowser();
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    if (fs.existsSync(FONT))
      await context.route('**/__d3/malgun.ttf', (route) => route.fulfill({ body: fs.readFileSync(FONT), contentType: 'font/ttf' }));
    const page = await context.newPage();
    await page.goto(await daemon.loginUrl());
    await page.waitForURL(`http://127.0.0.1:${port}/`);
    await page.addStyleTag({ content: FONT_CSS });
    const names = page.locator('[data-testid="agent-overlay"] [data-testid="agent-name"]');
    for (const n of AGENTS) await names.getByText(n, { exact: true }).first().waitFor({ timeout: 20_000 });
    const labels = (await names.allInnerTexts()).map((l) => l.trim()).sort();
    check(
      JSON.stringify(labels) === JSON.stringify([...AGENTS, 'beta']),
      `three characters in the office, plus beta’s resting Lead: ${labels.join(', ')}`,
    );
    await page.waitForTimeout(800);
    await page.screenshot({ path: path.join(OUT, 'office-three-characters.png') });

    // The messenger: the project's chat; its Workers are in the one 맡긴 일 line under it (T-248).
    await page.getByRole('button', { name: /^메신저/ }).click();
    const messenger = page.getByRole('region', { name: '메신저', exact: true });
    const contacts = messenger.getByRole('list', { name: '연락처' });
    const line = messenger.getByTestId('runs-alpha');
    // A Worker's row stands in the panel the line opens; the list has the Lead's.
    const contact = (n: string) =>
      (n === 'alpha' ? contacts : messenger.getByTestId(`runs-worker-${n}`)).getByRole('button', { name: new RegExp(`^${n}( 안 읽음 \\d+)?$`) });
    const press = async (n: string) => {
      if (n !== 'alpha' && !(await contact(n).isVisible())) await line.click();
      await contact(n).click();
    };
    await contact('alpha').waitFor();
    await line.waitFor();
    check(
      (await messenger.getByTestId('workers-alpha').count()) === 0 &&
        !(await contacts.getByRole('button', { name: /^alpha-a/ }).isVisible()) &&
        (await line.innerText()).includes('Worker 2명'),
      'the messenger lists the project; its two Workers are in the 맡긴 일 line under it',
    );
    await page.screenshot({ path: path.join(OUT, 'messenger-workers-collapsed.png') });
    await line.click();
    await contact('alpha-b').waitFor();
    check(await contact('alpha-a').isVisible(), 'opening the line shows alpha-a and alpha-b in the panel');
    await page.screenshot({ path: path.join(OUT, 'messenger-workers-open.png') });

    const conv = (n: string) => messenger.getByRole('region', { name: `${n} 대화` });
    const sendDm = async (n: string, text: string) => {
      await press(n);
      const box = conv(n).getByRole('textbox', { name: '보낼 글' });
      await box.fill(text);
      await box.press('Enter');
      await eventually(`"${text}" typed`, () => typed().some((t) => t.text.includes(text)));
    };
    await sendDm('alpha', '프로젝트에게 보내는 글');
    check(
      typed().filter((t) => t.text.includes('프로젝트에게 보내는 글')).every((t) => t.who === 'alpha'),
      'the project conversation reaches the Lead’s session',
    );
    await sendDm('alpha-b', 'Worker b 에게만');
    check(
      typed().filter((t) => t.text.includes('Worker b 에게만')).map((t) => t.who).join() === 'alpha-b',
      'a Worker DM reaches only that Worker’s session',
    );
    await conv('alpha-b').getByText(/^ok: /).first().waitFor({ timeout: 20_000 });
    await page.screenshot({ path: path.join(OUT, 'worker-dm.png') });

    // A room with the Lead and both Workers: a mention reaches only the mentioned Worker.
    const rooms = messenger.getByRole('region', { name: '단톡방' });
    await rooms.getByRole('button', { name: '+ 방 만들기' }).click();
    await rooms.getByRole('textbox', { name: '방 이름' }).fill('팀방');
    for (const n of AGENTS) await rooms.getByLabel(n, { exact: true }).check();
    await rooms.getByRole('button', { name: '저장' }).click();
    await rooms.getByRole('button', { name: /^팀방/ }).click();
    const room = messenger.getByTestId(/group-room-screen-/);
    await room.waitFor();
    // MSG-UI2: the header has a member pill; its list names each member.
    await room.getByRole('button', { name: '멤버 3명 보기' }).click();
    const memberNames = await room.getByRole('list', { name: '구성원' }).locator('strong').allTextContents();
    check(
      [...memberNames].sort().join(', ') === 'alpha, alpha-a, alpha-b',
      `a room holds the Lead and both Workers by name (${memberNames.join(', ')})`,
    );
    const before = typed().length;
    const composer = room.getByRole('textbox', { name: '팀방 메시지' });
    await composer.fill('@alpha-a 리뷰 부탁해요');
    await room.getByRole('button', { name: '보내기', exact: true }).click();
    await eventually('the mention typed', () => typed().length > before);
    await wait(1_500); // and nobody else
    const fresh = typed().slice(before);
    check(fresh.length === 1 && fresh[0].who === 'alpha-a' && fresh[0].text.includes("단톡방 '팀방'"), 'a room mention @alpha-a reaches only alpha-a');
    // A room folds the reply under the message ("답글 1개"): open it, then read the Worker's turn.
    await room.getByTestId('thread-fold').first().click();
    await room.getByText(/^ok: /).first().waitFor({ timeout: 20_000 });
    await page.screenshot({ path: path.join(OUT, 'room-mention.png') });

    // `agty send <project>` reaches the Lead.
    const leadBefore = typedTo('alpha').length;
    const sent = json(cli('send', 'alpha', 'CLI 에서 프로젝트에게'));
    check(sent.ok === true, 'agty send alpha');
    await eventually('the CLI message typed', () => typedTo('alpha').length > leadBefore);
    check(typed().filter((t) => t.text.includes('CLI 에서 프로젝트에게')).every((t) => t.who === 'alpha'), 'agty send <project> reaches the Lead’s session');

    const phone = await browser.newContext({ ...devices['iPhone 13'] });
    const phonePage: Page = await phone.newPage();
    await phonePage.goto(await daemon.loginUrl());
    await phonePage.getByRole('button', { name: /^메신저/ }).click();
    await phonePage.getByTestId('runs-alpha').waitFor();
    await phonePage.getByTestId('runs-alpha').click();
    await phonePage.getByTestId('runs-worker-alpha-a').waitFor();
    await phonePage.waitForTimeout(500);
    await phonePage.screenshot({ path: path.join(OUT, 'phone-messenger-workers.png') });
    check(true, 'phone: the 맡긴 일 line opens the sheet with the Workers');
    await phone.close();
    await context.close();

    // ── W1: the 현황판's project list and 프로젝트 tab. A new desktop and a new phone (their own localStorage).
    cli('task', 'add', '알파 로그인 고치기', '--project', 'alpha', '--id', 'login');
    cli('task', 'add', '베타 문서 쓰기', '--project', 'beta');
    const shotW1 = (p: Page, name: string) => p.screenshot({ path: path.join(OUT_W1, `${name}.png`) });
    const newPage = async (opts: Parameters<Browser['newContext']>[0]) => {
      const ctx = await browser!.newContext(opts);
      if (fs.existsSync(FONT))
        await ctx.route('**/__d3/malgun.ttf', (route) => route.fulfill({ body: fs.readFileSync(FONT), contentType: 'font/ttf' }));
      const p = await ctx.newPage();
      opened.push(p);
      await p.goto(await daemon.loginUrl());
      await p.waitForURL(`http://127.0.0.1:${port}/`);
      await p.addStyleTag({ content: FONT_CSS });
      return { ctx, p };
    };
    const BOARD = '[data-hud-window="office"], [aria-label="현황판 화면"]';
    const portrait = (p: Page, name: string) => p.locator(`[data-testid="agent-card"][title="${name}"]`).first();
    /** The member card of `name`: a click on its portrait in the party column. A click before the office has the
     *  character is lost, and a second one on an open card would close it, so look before each click. */
    const openCard = async (p: Page, name: string) => {
      const face = portrait(p, name);
      await face.waitFor({ timeout: 20_000 });
      const card = p.locator(`[data-testid="inspector"][data-agent-id="${await face.getAttribute('data-agent-id')}"]`);
      for (let tries = 0; tries < 8 && !(await card.isVisible()); tries++) {
        await face.click();
        await card.waitFor({ timeout: 3_000 }).catch(() => undefined);
      }
      await card.waitFor({ timeout: 1_000 });
      return card;
    };
    const tab = (p: Page, name: string) => p.locator(BOARD).getByRole('navigation', { name: '개발 메뉴' }).getByRole('button', { name, exact: true });
    /** The 현황판 on its 프로젝트 tab (the window's icon on a PC, the Dock page on a phone: already open). */
    const openProjects = async (p: Page, press: (l: ReturnType<Page['locator']>) => Promise<void>) => {
      const win = p.locator(BOARD);
      if (!(await win.isVisible())) await openOfficeWindow(p);
      const dev = win.getByRole('button', { name: '프로젝트', exact: true });
      if ((await dev.getAttribute('aria-pressed')) !== 'true') await press(dev);
      await win.getByTestId('workbench-body').waitFor();
    };
    /** The picker on a narrow window or a phone, else the project list's row. */
    const pickProject = async (p: Page, name: string, press: (l: ReturnType<Page['locator']>) => Promise<void>) => {
      const win = p.locator(BOARD);
      const picker = win.getByRole('combobox', { name: '개발 프로젝트' });
      if (await picker.isVisible()) await picker.selectOption(name);
      else await press(win.getByTestId('project-list').locator(`[data-testid="summary-row"][data-project="${name}"] [data-testid="summary-row-open"]`));
      await win.locator(`[data-testid="project-head"][data-project="${name}"]`).waitFor();
    };
    /** 이슈 groups its Tasks into weeks and a 백로그 (the new Tasks are in it): open that group. */
    const showBacklog = async (p: Page) => {
      const row = p.locator(BOARD).getByTestId('issue-group').filter({ hasText: '백로그' });
      await row.waitFor();
      if ((await row.getAttribute('aria-pressed')) !== 'true') await row.click();
    };
    const click = (l: ReturnType<Page['locator']>) => l.click();
    const tap = (l: ReturnType<Page['locator']>) => l.tap();

    const { ctx: deskCtx, p: desk } = await newPage({ viewport: { width: 1280, height: 800 } });
    // The member card's 메시지 opens that Worker's conversation (the old 에이전트 tab's chat button).
    const cardA = await openCard(desk, 'alpha-a');
    await cardA.getByTestId('member-chat').click();
    await desk.getByRole('region', { name: 'alpha-a 대화' }).waitFor();
    check(true, 'W1: the member card of Worker alpha-a opens its conversation');
    await desk.locator('[data-hud-id="icon:home"] button').click();
    await desk.getByRole('region', { name: 'alpha-a 대화' }).waitFor({ state: 'hidden' });

    // D3b: the 요약 lists the projects (= their Leads): no Worker card, their characters stay.
    await openOfficeWindow(desk);
    const win = desk.locator('[data-hud-window="office"]');
    const summary = win.getByRole('button', { name: '요약', exact: true });
    if ((await summary.getAttribute('aria-pressed')) !== 'true') await summary.click();
    const projectRows = win.getByTestId('summary-projects').getByTestId('summary-row');
    await projectRows.first().waitFor();
    const listedProjects = await projectRows.evaluateAll((els) => els.map((el) => el.getAttribute('data-project')));
    check(
      [...listedProjects].sort().join() === 'alpha,beta' &&
        (await desk.locator('[data-testid="agent-overlay"] [data-testid="agent-name"]').getByText('alpha-a', { exact: true }).count()) > 0,
      `D3b: the 요약 lists the projects only, no Worker card; the Workers' characters stay (${listedProjects.join(', ')})`,
    );
    await desk.screenshot({ path: path.join(OUT_D3B, 'board-no-worker-cards.png') });

    // 프로젝트 tab: alpha's head, its Task with the task worktree on its card; beta has its own.
    await openProjects(desk, click);
    await pickProject(desk, 'alpha', click);
    check(
      (await win.getByTestId('project-name').innerText()).trim() === 'alpha' && (await win.getByTestId('project-folder').getAttribute('title')) === folder,
      'W1: the project head names alpha and its folder',
    );
    await shotW1(desk, 'desktop-project-head');
    await tab(desk, '이슈').click();
    await showBacklog(desk);
    await win.getByText('알파 로그인 고치기').first().waitFor();
    const chip = win.locator('[data-testid="task-worktree"][data-worktree="login"]');
    await chip.waitFor({ timeout: 20_000 });
    check(
      (await win.getByText('베타 문서 쓰기').count()) === 0 && (await chip.innerText()).includes('login'),
      'W1: 이슈 shows alpha’s Task only, with its task worktree on the card',
    );
    await shotW1(desk, 'desktop-tasks');
    await pickProject(desk, 'beta', click);
    await showBacklog(desk);
    await win.getByText('베타 문서 쓰기').first().waitFor();
    check(
      (await win.getByText('알파 로그인 고치기').count()) === 0 && (await win.getByTestId('task-worktree').count()) === 0,
      'W1: 이슈 follows the picked project (beta: its own Task, no worktree)',
    );
    // Remembered per device: left on beta / 이슈, a reload and the icon bring it back.
    await desk.reload();
    await desk.addStyleTag({ content: FONT_CSS });
    await openProjects(desk, click);
    await win.locator('[data-testid="project-head"][data-project="beta"]').waitFor();
    check((await tab(desk, '이슈').getAttribute('aria-pressed')) === 'true', 'W1: the project and the tab are remembered per device (a reload reopens beta / 이슈)');
    await shotW1(desk, 'desktop-remembered');
    await deskCtx.close();

    // The phone: the Dock between 현황판 and 메신저, a full page.
    const { ctx: phoneCtx, p: ph } = await newPage({ ...devices['iPhone 13'] });
    const dockOrder = await ph.getByTestId('mobile-dock').locator('button[data-dock]').evaluateAll((els) => els.map((el) => el.getAttribute('data-dock')));
    check(
      !dockOrder.includes('workbench') && dockOrder.indexOf('messenger') === dockOrder.indexOf('board') + 1,
      `UI-DASH: the Dock has no 작업실 tab; 메신저 follows 현황판 (${dockOrder.join(', ')})`,
    );
    await ph.locator('[data-dock="board"]').tap();
    await ph.getByLabel('현황판 화면').waitFor();
    await openProjects(ph, tap);
    await pickProject(ph, 'alpha', tap);
    check(
      (await ph.getByTestId('mobile-dock').locator('[aria-current="page"]').getAttribute('data-dock')) === 'board' &&
        (await ph.getByLabel('현황판 화면').getByTestId('project-name').innerText()).trim() === 'alpha',
      'W1: phone: the 현황판 page opens the 프로젝트 tab on alpha (the Dock marks 현황판)',
    );
    await shotW1(ph, 'phone-project-head');
    await tab(ph, '이슈').tap();
    await showBacklog(ph);
    const pBoard = ph.getByLabel('현황판 화면');
    await pBoard.getByText('알파 로그인 고치기').first().waitFor();
    await pBoard.locator('[data-testid="task-worktree"][data-worktree="login"]').waitFor({ timeout: 20_000 });
    check((await pBoard.getByText('베타 문서 쓰기').count()) === 0, 'W1: phone: 이슈 shows alpha’s Task only, with its task worktree');
    await shotW1(ph, 'phone-tasks');
    const overflow = await ph.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    check(overflow <= 0, `W1: phone: nothing wider than the screen (${overflow})`);
    await phoneCtx.close();

    // ── D3b ─────────────────────────────────────────────────────
    const shot = (p: Page, name: string) => p.screenshot({ path: path.join(OUT_D3B, `${name}.png`) });
    const cfgJson = (f: string) => JSON.parse(fs.readFileSync(path.join(cfg, f), 'utf8')) as Record<string, unknown>;
    const assignmentId = (name: string): string => {
      const loaded = joinRegistry(cfgJson('projects.json').projects as unknown[], cfgJson('assignments.json').assignments as unknown[]);
      const p = loaded.projects.find((x) => x.name === name)!;
      return (p.role ? p.assignmentId : p.leadAssignmentId)!;
    };
    const liveNamed = (name: string) => {
      const dir = path.join(home, '.claude/sessions');
      return fs.readdirSync(dir).filter((file) => {
        try {
          const parsed = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')) as Session & { pid: number };
          return parsed.name === name && fs.existsSync(`/proc/${parsed.pid}`);
        } catch {
          return false;
        }
      }).length;
    };
    /** EX-7a's watch while a swap runs: alpha's Leads on disk (a mix that loads as broken has
     *  none) and live sessions answering to "alpha", every 20 ms. */
    const watchSwap = () => {
      const seenMax = { leads: 0, sessions: 0, samples: 0 };
      const timer = setInterval(() => {
        try {
          const loaded = joinRegistry(cfgJson('projects.json').projects as unknown[], cfgJson('assignments.json').assignments as unknown[]);
          const leads = loaded.broken ? 0 : loaded.projects.filter((p) => !p.role && p.projectId === 'p_aaaaaaaaaa').length;
          seenMax.leads = Math.max(seenMax.leads, leads);
        } catch {
          /* a file mid-rename */
        }
        seenMax.sessions = Math.max(seenMax.sessions, liveNamed('alpha'));
        seenMax.samples++;
      }, 20);
      return () => (clearInterval(timer), seenMax);
    };
    const { ctx: d3Ctx, p: d3 } = await newPage({ viewport: { width: 1280, height: 800 } });

    // "+ Worker" is the 개발실's: 워크트리 view, the `+` (새 워크트리), 새 에이전트 만들기…. A refusal in the form
    // (the name check, then the engine's), then alpha-c.
    await d3.locator('[data-hud-id="icon:devroom"]').getByRole('button').click();
    const dev = d3.locator('[data-hud-window="devroom"]');
    await dev.waitFor();
    await dev.getByRole('button', { name: '보여 줄 프로젝트' }).click();
    await dev.getByRole('menuitemradio', { name: 'alpha', exact: true }).click();
    await dev.locator('[data-testid="devroom-view"][data-view="tree"]').click();
    await dev.getByTestId('devroom-new-space').click();
    const sheet = d3.getByTestId('newspace-sheet');
    await sheet.getByRole('button', { name: '새 에이전트 만들기…' }).click();
    const form = d3.getByRole('form', { name: 'alpha 에 Worker 추가' });
    await form.waitFor();
    await form.getByLabel('이름').fill('beta');
    await form.getByRole('button', { name: '추가', exact: true }).click();
    await form.getByRole('alert').waitFor();
    check((await form.getByRole('alert').innerText()).includes('프로젝트 이름'), 'D3b + Worker: a project’s name is refused in the form');
    await form.getByLabel('이름').fill('alpha-c');
    await form.getByLabel('폴더').fill('/tmp');
    await form.getByRole('button', { name: '추가', exact: true }).click();
    await form.getByRole('alert').getByText(/worktree/).waitFor({ timeout: 20_000 });
    check(true, `D3b + Worker: the engine's refusal shows in the form (${await form.getByRole('alert').innerText()})`);
    await form.getByLabel('폴더').fill(folder);
    await form.getByLabel('역할').selectOption('reviewer');
    const modelOptions = await form.getByLabel('모델').locator('option').allInnerTexts();
    const modeOptions = await form.getByLabel('권한 모드').locator('option').allInnerTexts();
    check(modelOptions.length > 1 && modeOptions.includes('plan'), `D3b + Worker: model and permission mode from the CLI's lists (${modelOptions.join('/')}; ${modeOptions.join('/')})`);
    await form.getByLabel('모델').selectOption({ index: 1 });
    await form.getByLabel('권한 모드').selectOption('plan');
    await shot(d3, 'add-worker-form');
    await form.getByRole('button', { name: '추가', exact: true }).click();
    await form.waitFor({ state: 'detached', timeout: 20_000 });
    // Its row in the sheet's agent list (the engine's state), then its character in the office.
    await sheet.locator('[data-testid="newspace-agent"][data-agent="alpha-c"]').waitFor({ timeout: 20_000 });
    await d3.locator('[data-testid="agent-overlay"] [data-testid="agent-name"]').getByText('alpha-c', { exact: true }).first().waitFor({ timeout: 20_000 });
    const listedC = (json(cli('worker', 'list')).workers as Array<{ name: string; role: string; permissionMode?: string }>).find((w) => w.name === 'alpha-c');
    check(listedC?.role === 'reviewer' && listedC.permissionMode === 'plan', 'D3b + Worker: alpha-c added (reviewer, plan): its row in the 개발실 sheet and its character in the office');
    await shot(d3, 'agents-with-alpha-c');
    await sheet.getByRole('button', { name: '취소', exact: true }).last().click();
    await d3.getByTestId('hud-title-devroom').getByRole('button').last().click(); // close the 개발실: it covers the party column
    await dev.waitFor({ state: 'hidden' });

    // EX-7a, oldLead worker, through the member card's ⋯ menu: 'Lead 로' on alpha-a.
    const ids0 = { lead: assignmentId('alpha'), a: assignmentId('alpha-a'), b: assignmentId('alpha-b') };
    const leadSid0 = session('alpha')!.sessionId;
    const cardPromote = await openCard(d3, 'alpha-a');
    await cardPromote.getByTestId('member-more').click();
    await cardPromote.getByRole('menuitem', { name: 'Lead 로', exact: true }).click();
    const dialog = d3.getByRole('alertdialog', { name: /^'alpha-a'(을|를) Lead 로$/ }); // the title's particle follows the name
    await dialog.waitFor();
    check(
      (await dialog.getByLabel("Worker 'alpha-a' 로 계속").isChecked()) && (await dialog.innerText()).includes('@alpha'),
      'D3b: the confirmation says what changes, keeping the old Lead as Worker by default',
    );
    await shot(d3, 'promote-confirm');
    const typedBefore = typed().length;
    let stopWatch = watchSwap();
    await dialog.getByRole('button', { name: 'Lead 로 바꾸기', exact: true }).click();
    await eventually('the swap', () => assignmentId('alpha') === ids0.a && !!session('alpha-a') && !!session('alpha') && session('alpha')!.sessionId !== leadSid0, 60_000);
    await eventually('the new Lead typed into', () => typed().slice(typedBefore).some((x) => x.who === 'alpha'), 30_000);
    let watched = stopWatch();
    check(watched.leads === 1 && watched.sessions <= 1 && watched.samples > 10, `EX-7a (worker): at most one Lead of alpha on disk and one live "alpha" session in ${watched.samples} samples`);
    check(assignmentId('alpha-a') === ids0.lead && liveNamed('alpha') === 1 && liveNamed('alpha-a') === 1, 'EX-7a (worker): alpha is alpha-a’s assignment, the old Lead goes on as Worker alpha-a');
    const firstToNew = typed().slice(typedBefore).find((x) => x.who === 'alpha')!;
    // T-293: behind the engine's marked line (the delivery's own id); when a message that waited comes
    // after it, that line opens a part of its own with the sentence saying how many files follow.
    check(/^\[agty · 보냄 · [^\r\n]*\] ⟨m:[a-z2-7]{8}⟩[\r\n]+(?:받은 편지함에서 기다리던 글 \d+건이에요\.[\r\n]+)?\[agty Lead 교체/.test(firstToNew.text) && firstToNew.text.includes('열린 Task'), 'EX-7a: the new Lead’s first message is the swap prompt (open Tasks listed)');
    console.log(`--- first prompt (EX-7a) ---\n${firstToNew.text.replaceAll('\r', '\n')}\n---`);
    const toNew = typedTo('alpha').length;
    check(json(cli('send', 'alpha', 'EX-7a 뒤 CLI 에서 프로젝트에게')).ok === true, 'agty send alpha after the swap');
    await eventually('the CLI message typed', () => typedTo('alpha').length > toNew, 30_000);
    check(typed().filter((x) => x.text.includes('EX-7a 뒤 CLI 에서')).every((x) => x.who === 'alpha'), 'EX-7a: agty send alpha reaches the new Lead');
    await portrait(d3, 'alpha').waitFor();
    await portrait(d3, 'alpha-a').waitFor();
    await d3.waitForTimeout(1_000);
    await shot(d3, 'party-after-swap');
    check(true, 'D3b: the party column after the swap (screenshot)');

    // EX-7b: the Lead stopped; Worker alpha-b finishes a Task with its own token; then the swap.
    cli('task', 'update', 'login', '--assignee', 'alpha-b');
    const cardLead = await openCard(d3, 'alpha');
    await cardLead.getByTestId('member-stop').click();
    await d3.getByRole('alertdialog').getByRole('button', { name: '끄기', exact: true }).click();
    await eventually('the Lead stopped', () => liveNamed('alpha') === 0, 30_000);
    // alpha-b is a terminal session: its token is a variable of its process, not in an argv. ponytail: Linux (/proc).
    const bToken = fs.readFileSync(`/proc/${session('alpha-b')!.pid}/environ`, 'utf8').split('\0').find((v) => v.startsWith('AGTY_AGENT_TOKEN='))!.slice('AGTY_AGENT_TOKEN='.length);
    const asWorker = spawnSync(process.execPath, [path.join(REPO_ROOT, 'agent-tycoon/bin/agty'), 'task', 'done', 'login'], {
      env: { ...process.env, HOME: home, AGTY_OUTPUT: 'json', AGTY_AGENT_TOKEN: bToken },
      encoding: 'utf8',
      cwd: tree,
      timeout: 60_000,
    });
    check(JSON.parse(asWorker.stdout || '{}').ok === true, `EX-7b: Worker alpha-b finishes its Task (agty task done) with its own token while the Lead is off (${asWorker.stdout.trim().slice(0, 120)})`);
    const termLead = session('alpha') ?? null; // off: none
    const typedBefore2 = typed().length;
    stopWatch = watchSwap();
    // Asynchronous: the 20 ms watch runs in this process meanwhile.
    const cliAsync = (...args: string[]) =>
      new Promise<Record<string, unknown>>((resolve) =>
        execFile(
          process.execPath,
          [path.join(REPO_ROOT, 'agent-tycoon/bin/agty'), ...args],
          { env: { ...process.env, HOME: home, AGTY_OUTPUT: 'json' }, encoding: 'utf8', timeout: 120_000 },
          (_err, stdout) => resolve(JSON.parse(stdout || '{}') as Record<string, unknown>),
        ),
      );
    const promoted = await cliAsync('worker', 'promote', 'alpha-b', '--old', 'stop');
    watched = stopWatch();
    check(promoted.ok === true && termLead === null, `EX-7a (stop): agty worker promote alpha-b --old stop (${String(promoted.error ?? 'ok')})`);
    check(watched.leads === 1 && watched.sessions <= 1, `EX-7a (stop): at most one Lead of alpha and one live "alpha" session in ${watched.samples} samples`);
    check(assignmentId('alpha') === ids0.b && assignmentId('alpha-b') === ids0.a && liveNamed('alpha-b') === 0 && liveNamed('alpha') === 1, 'EX-7a (stop): alpha is alpha-b’s assignment; the old Lead is Worker alpha-b, off');
    // D1: a later ordinary start of the demoted Worker (it holds the old Lead's conversation)
    // continues it as a copy under its own name: still never a second live "alpha".
    stopWatch = watchSwap();
    const later = await cliAsync('worker', 'start', 'alpha-b');
    await eventually('alpha-b live', () => liveNamed('alpha-b') === 1, 30_000);
    watched = stopWatch();
    check(
      later.ok === true && watched.sessions <= 1 && liveNamed('alpha') === 1 && watched.samples > 3,
      `D3b: a later start of the old Lead as Worker alpha-b: one live "alpha" session in ${watched.samples} samples, alpha-b under its own name`,
    );
    await eventually('the second new Lead typed into', () => typed().slice(typedBefore2).some((x) => x.who === 'alpha'), 30_000);
    const second = typed().slice(typedBefore2).find((x) => x.who === 'alpha')!.text.replaceAll('\r', '\n');
    check(/최근 끝난 Task \(24시간, \d+개\):\s+#login 알파 로그인 고치기 · (?:done|review) · 담당 alpha /.test(second), 'EX-7b: the new Lead’s first prompt lists the Task the Worker finished, done or handed to review (its assignee under the name it answers to now)');
    console.log(`--- first prompt (EX-7b) ---\n${second}\n---`);
    const shown = json(cli('task', 'show', 'login', '--json')).task as { status: string; assignee: { assignmentId: string; name: string }; history: unknown[] };
    check((shown.status === 'done' || shown.status === 'review') && shown.assignee.assignmentId === ids0.b && shown.history.length >= 3, 'EX-7b: the Task keeps its status, history and assignee (by assignment id)');
    // The project chat scrolls back into the old Leads' turns.
    await d3.getByRole('button', { name: /^메신저/ }).first().click();
    const msgr = d3.getByRole('region', { name: '메신저', exact: true });
    await msgr.getByRole('list', { name: '연락처' }).getByRole('button', { name: /^alpha( 안 읽음 \d+)?$/ }).click();
    const chat = msgr.getByRole('region', { name: 'alpha 대화' });
    await chat.waitFor();
    const old = chat.getByText('EX-7a 뒤 CLI 에서 프로젝트에게');
    for (const end = Date.now() + 30_000; !(await old.count()) && Date.now() < end; ) {
      await chat.locator('[data-chat-id]').first().scrollIntoViewIfNeeded().catch(() => undefined);
      await chat.evaluate((el) => el.querySelectorAll('*').forEach((n) => ((n as HTMLElement).scrollTop = 0)));
      await d3.waitForTimeout(300);
    }
    check((await old.count()) > 0, 'EX-7b: the project chat scrolls back into the old Lead’s turns');
    await old.first().scrollIntoViewIfNeeded();
    await shot(d3, 'project-chat-scrollback');
    // Every agent has one character (the lobby board no longer lists projects, e18c8bf3).
    const overlayNames = (await d3.locator('[data-testid="agent-overlay"] [data-testid="agent-name"]').allInnerTexts()).map((x) => x.trim());
    check(
      new Set(overlayNames).size === overlayNames.length &&
        ['alpha', 'alpha-a', 'alpha-b', 'alpha-c'].every((n) => overlayNames.includes(n)),
      `D3b: one character per agent (${overlayNames.join(', ')})`,
    );
    await d3Ctx.close();
    console.log(`${oks} ok`);
  } catch (error) {
    // What the pages showed when it failed.
    for (const [i, p] of opened.entries()) await p.screenshot({ path: path.join(OUT, `failure-${i}.png`) }).catch(() => undefined);
    throw error;
  } finally {
    if (replier) clearInterval(replier);
    clearTimeout(deadline);
    await browser?.close();
    await daemon.stop();
    killFakeSessions(home);
    // The terminal host (agty-ptyhost) outlives the daemon and still writes under ptyhost/ until it idles out
    // (about a minute): wait for it, bounded, then remove the HOME. A failure here must not hide the error that got us out.
    await hostGone(home);
    try {
      fs.rmSync(home, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
    } catch (error) {
      console.warn(`could not remove ${home}: ${String(error)}`);
    }
    console.log(fs.existsSync(home) ? `HOME left behind: ${home}` : 'HOME removed');
  }
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);

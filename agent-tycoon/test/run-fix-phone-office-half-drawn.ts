/**
 * T-366 (owner 12-18 17:20, iPhone Chrome: "렌더링도 안되고 캐릭터 프사가 왜안보이지"; the PC sometimes):
 * a flat fog-coloured rectangle round the building and an empty party portrait. An office like the
 * owner's: 25 engine Leads (the engine fake, never a real agent; 6 running, 19 resting) on 3 floors,
 * 6 wearing the built-in bunny sheet, 19 built-in people. dist/cli.js in a temp HOME on its own port,
 * signed in by a login code, the isometric view with its surroundings. Headless Chromium
 * (--disable-gpu) as a 390×844 phone at dpr 3, then headless WebKit as an iPhone 13.
 *
 * Steps: loaded, past the bunny sheet's halving (75 s; FAST=1 skips the wait), zoomed out, the page
 * hidden and shown. At each: the party portraits' opaque px, the office canvas's fog-coloured px, the
 * nameplates, a screenshot; once: every canvas the page sized and the largest (against the iOS area
 * limit). Then the check: the canvases the office paints and keeps, and the portraits, lose their
 * pixels (simulated), and after `contextrestored` and after the page is shown again they must be
 * painted again. ONLY=chromium|webkit runs one browser.
 * Output: agent-tycoon/artifacts/t366/<TAG>-*.png, <TAG>.log, <TAG>.json.
 *
 *   ./node_modules/.bin/tsx agent-tycoon/test/run-fix-phone-office-half-drawn.ts <port 19370-19379> [TAG]
 */
import type { Browser, BrowserContextOptions, Page } from '@playwright/test';
import { devices } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';

import { configDirectory } from '../../server/src/agent-tycoon/configPath.js';
import {
  assertPortFree,
  type Daemon,
  killFakeSessions,
  launchBrowser,
  makeEngineHome,
  removeTestHome,
  REPO_ROOT,
  startDaemon,
} from '../../server/src/agent-tycoon/testHome.js';

const port = Number(process.argv[2]);
if (!(port >= 19370 && port <= 19379)) throw new Error('port must be 19370-19379');
const TAG = process.argv[3] ?? 'after';
const OUT = path.join(REPO_ROOT, 'agent-tycoon/artifacts/t366');
const DEADLINE_MS = 720_000;
const LEADS = [
  'alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta', 'theta', 'iota', 'kappa', 'lambda',
  'mu', 'nu', 'xi', 'omicron', 'pi', 'rho', 'sigma', 'tau', 'upsilon', 'phi', 'chi', 'psi', 'omega',
  'aleph',
];
const BUNNIES = new Set(['alpha', 'delta', 'eta', 'kappa', 'nu', 'pi']);
/** The owner's office: 6 running, the other 19 resting (retired for idleness). */
const RUNNING = 6;
const ROOMS = ['r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7', 'r8'];
/** iOS WebKit: one canvas at most 4096² px; all canvases at most this many bytes (see the report). */
const IOS_MAX_AREA = 16_777_216;

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(what: string, ok: () => unknown, ms = 60_000): Promise<void> {
  for (const end = Date.now() + ms; !(await ok()); await wait(500))
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
}
const lines: string[] = [];
const say = (s: string) => (lines.push(s), console.log(s));
let failed = 0;
function check(ok: unknown, what: string): void {
  say(`${ok ? 'ok' : 'FAIL'} - ${what}`);
  if (!ok) failed++;
}

// Page side: every canvas sized, the largest, and the live ones' total.
const INIT = `
  globalThis.__name = (fn) => fn;
  window.__AGENT_TYCOON_E2E = true;
  (() => {
    const reg = (window.__cv = { refs: [], max: { w: 0, h: 0, kind: '' }, sets: 0 });
    const note = (kind, c) => {
      reg.sets++;
      if (c.width * c.height > reg.max.w * reg.max.h) reg.max = { w: c.width, h: c.height, kind };
    };
    const wrap = (proto, kind) => {
      for (const k of ['width', 'height']) {
        const d = Object.getOwnPropertyDescriptor(proto, k);
        if (!d || !d.set) continue;
        Object.defineProperty(proto, k, {
          ...d,
          set(v) {
            d.set.call(this, v);
            if (!this.__cvSeen) { this.__cvSeen = 1; reg.refs.push({ kind, ref: new WeakRef(this) }); }
            note(kind, this);
          },
        });
      }
    };
    wrap(HTMLCanvasElement.prototype, 'canvas');
    if (window.OffscreenCanvas) wrap(OffscreenCanvas.prototype, 'offscreen');
    const di = CanvasRenderingContext2D.prototype.drawImage;
    // a decoded character sheet (createImageBitmap, then the canvases drawn from it): not the
    // office's own painting, left out of the simulated loss below
    const cib = window.createImageBitmap;
    window.createImageBitmap = async function (...a) { const bm = await cib.apply(this, a); bm.__decoded = true; return bm; };
    CanvasRenderingContext2D.prototype.drawImage = function (src, ...a) {
      if (src && src.__decoded) this.canvas.__decoded = true;
      return di.call(this, src, ...a);
    };
    window.__canvases = () => {
      reg.refs = reg.refs.filter((r) => r.ref.deref());
      const list = reg.refs.map((r) => { const c = r.ref.deref(); return { kind: r.kind, w: c.width, h: c.height, dom: !!c.isConnected }; });
      const px = list.reduce((t, c) => t + c.w * c.h, 0);
      const big = list.filter((c) => c.w * c.h * 4 >= 1048576).sort((a, b) => b.w * b.h - a.w * a.h)
        .map((c) => c.kind + (c.dom ? '(dom)' : '') + ' ' + c.w + 'x' + c.h + ' ' + (c.w * c.h * 4 / 1048576).toFixed(1) + 'MB');
      return { live: list.length, liveMB: +(px * 4 / 1048576).toFixed(1), maxEver: reg.max, sets: reg.sets, big };
    };
  })();
`;

/** Every party portrait: its agent and how many opaque px its canvas holds. */
const portraits = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('[data-portrait]')].map((el) => {
      const c = el.querySelector('canvas');
      if (!c) return { name: el.getAttribute('title') ?? '?', px: -1 };
      const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
      let n = 0;
      for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++;
      return { name: el.getAttribute('title') ?? '?', px: n };
    }),
  );

/** Fog-coloured px of the office canvas (the background's edge colour, day #f2f3fb or night #1c2046):
 *  where no piece shows. */
const fogPx = (page: Page) =>
  page.evaluate(() => {
    const c = document.querySelector<HTMLCanvasElement>('[data-testid="office-canvas"]');
    if (!c) return -1;
    const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4)
      if ((d[i] === 242 && d[i + 1] === 243 && d[i + 2] === 251) || (d[i] === 28 && d[i + 1] === 32 && d[i + 2] === 70)) n++;
    return n;
  });

async function measure(page: Page, name: string, step: string) {
  const pics = await portraits(page);
  const fog = await fogPx(page);
  const plates = await page.evaluate(() =>
    [...document.querySelectorAll('[data-testid="agent-name"]')].filter((e) => e.getClientRects().length).map((e) => {
      const r = e.getBoundingClientRect();
      return `${e.textContent}@${Math.round(r.x)},${Math.round(r.y)}`;
    }),
  );
  const cam = await page.evaluate(() => (window as unknown as { __agentTycoonTestHooks?: { getCamera?: () => unknown } }).__agentTycoonTestHooks?.getCamera?.());
  const blank = pics.filter((p) => p.px <= 0).map((p) => p.name);
  say(`[${name}/${step}] camera ${JSON.stringify(cam)}; fog px ${fog}; portraits ${pics.length}, blank: ${blank.join(',') || 'none'}`);
  say(`[${name}/${step}] nameplates shown ${plates.length}: ${plates.join(' ')}`);
  await page.screenshot({ path: path.join(OUT, `${TAG}-${name}-${step}.png`) });
  return { step, fog, pics, plates, cam };
}

async function look(browser: Browser, name: string, opts: BrowserContextOptions, daemon: Daemon) {
  const ctx = await browser.newContext(opts);
  await ctx.addInitScript(INIT);
  await ctx.addInitScript(() => {
    for (const [k, v] of [
      ['agty.ui-theme', 'modern'],
      ['agty.office-iso', 'on'],
      ['agty.backdrop', 'on'],
      ['agty.camera-mode', 'auto'],
    ])
      try {
        localStorage.setItem(k, v);
      } catch {
        /* about:blank */
      }
  });
  const page = await ctx.newPage();
  const problems: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'warning' || m.type() === 'error') problems.push(m.text().slice(0, 200));
  });
  page.on('pageerror', (e) => problems.push(String(e).slice(0, 300)));
  const opened = Date.now();
  await page.goto(await daemon.loginUrl());
  await page.waitForURL(`http://127.0.0.1:${port}/`);
  await until('25 party members', async () => (await page.locator('[data-portrait]').count()) >= LEADS.length, 90_000)
    .catch(() => say(`[${name}] party members: fewer than ${LEADS.length}`));
  await wait(8_000);
  const steps = [await measure(page, name, 'load')];
  const cv = (await page.evaluate('window.__canvases()')) as {
    live: number; liveMB: number; maxEver: { w: number; h: number; kind: string }; sets: number; big: string[];
  };
  const app = await page.evaluate(() => {
    const h = (window as unknown as { __agentTycoonTestHooks?: Record<string, (...a: unknown[]) => unknown> }).__agentTycoonTestHooks;
    const c = document.querySelector<HTMLCanvasElement>('[data-testid="office-canvas"]');
    return { dpr: devicePixelRatio, canvas: c ? `${c.width}x${c.height}` : null, sheets: h?.loadedPresetSheets?.(), pictures: h?.pictures?.() };
  });
  say(`[${name}] dpr ${app.dpr}, office canvas ${app.canvas}`);
  say(`[${name}] canvases: ${cv.live} live, ${cv.liveMB} MB live; largest ever ${cv.maxEver.kind} ${cv.maxEver.w}x${cv.maxEver.h} = ${cv.maxEver.w * cv.maxEver.h} px (iOS max ${IOS_MAX_AREA})`);
  say(`[${name}] canvases >= 1 MB: ${cv.big.join(', ') || 'none'}`);
  say(`[${name}] picture budget: ${JSON.stringify(app.pictures)}; preset sheets: ${(app.sheets ?? []).length}`);
  // a bunny sheet drawn small for SHEET_MASTER_SHRINK_MS is halved: past it
  if (process.env.FAST !== '1') await wait(Math.max(0, opened + 75_000 - Date.now()));
  steps.push(await measure(page, name, 'after75s'));
  const hooks = (js: string) => page.evaluate(`window.__agentTycoonTestHooks.${js}`);
  await hooks('setZoom(2)');
  await wait(3_000);
  steps.push(await measure(page, name, 'zoomOut'));
  // the page hidden and shown again (a phone app switch): trimPictures lets go of what is unused
  await page.evaluate(() => {
    const set = (v: string) => Object.defineProperty(document, 'visibilityState', { value: v, configurable: true });
    set('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    set('visible');
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await wait(3_000);
  steps.push(await measure(page, name, 'hiddenShown'));
  // SIMULATION (not the browser's own behaviour): every canvas the office paints off the page (not
  // the decoded character sheets) and every portrait loses its pixels, as a GPU reset leaves accelerated canvases (or a canvas WebKit could not back); then
  // what the page is told: Chromium's `contextrestored` on its canvases, or (WebKit, no such event)
  // the page shown again. The office must paint its kept canvases again: the check of T-366.
  const lose = () =>
    page.evaluate(() => {
      const reg = (window as unknown as { __cv: { refs: Array<{ kind: string; ref: WeakRef<HTMLCanvasElement & { __decoded?: boolean }> }> } }).__cv;
      for (const r of reg.refs) {
        const c = r.ref.deref();
        if (!c || r.kind !== 'canvas' || c.__decoded || (c.isConnected && !c.closest('[data-portrait]'))) continue;
        c.getContext('2d')?.clearRect(0, 0, c.width, c.height);
      }
    });
  const baseline = steps[steps.length - 1];
  await lose();
  await wait(2_000);
  steps.push(await measure(page, name, 'lost'));
  await page.evaluate(() => document.querySelector('[data-testid="office-canvas"]')?.dispatchEvent(new Event('contextrestored')));
  await wait(3_000);
  const restored = await measure(page, name, 'restored');
  steps.push(restored);
  await lose();
  await wait(2_000);
  await page.evaluate(() => {
    const set = (v: string) => Object.defineProperty(document, 'visibilityState', { value: v, configurable: true });
    set('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    set('visible');
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await wait(3_000);
  const shown = await measure(page, name, 'shownAgain');
  steps.push(shown);
  const faces = (x: typeof restored) => x.pics.length >= LEADS.length && x.pics.every((p) => p.px > 0);
  check(faces(restored), `${name}: portraits drawn again after contextrestored`);
  check(faces(shown), `${name}: portraits drawn again after the page is shown again`);
  // the background pieces: the fog-coloured area back to what it was (Chromium: a still camera)
  if (name.includes('chromium')) {
    const near = (x: typeof restored) => Math.abs(x.fog - baseline.fog) <= baseline.fog * 0.02;
    check(near(restored), `${name}: background painted again after contextrestored (fog px ${restored.fog} vs ${baseline.fog})`);
    check(near(shown), `${name}: background painted again after the page is shown again (fog px ${shown.fog} vs ${baseline.fog})`);
  }
  say(`[${name}] console warnings/errors: ${problems.join(' | ') || 'none'}`);
  for (const s of steps.slice(0, 4))
    check(s.pics.length >= LEADS.length && s.pics.every((p) => p.px > 0), `${name}/${s.step}: every party portrait has a face`);
  check(cv.maxEver.w * cv.maxEver.h <= IOS_MAX_AREA, `${name}: no canvas past the iOS area limit`);
  await ctx.close();
  return { steps, cv, app, problems };
}

async function main() {
  await assertPortFree(port);
  fs.mkdirSync(OUT, { recursive: true });
  const { home, bin } = makeEngineHome();
  const cfg = configDirectory(home);
  const put = (rel: string, data: unknown) => fs.writeFileSync(path.join(cfg, rel), JSON.stringify(data));
  put('config.json', { accessChosen: true, port });
  // engine ids are base32 (a-z, 2-7)
  const ids = LEADS.map((_, i) => 'abcdefghijklmnopqrstuvwxy'[i].repeat(10));
  const folders = LEADS.map((l) => fs.mkdtempSync(path.join(home, `${l}-`)));
  put('projects.json', {
    v: 2,
    projects: LEADS.map((l, i) => ({ projectId: `p_${ids[i]}`, name: l, folder: folders[i], room: ROOMS[i % ROOMS.length], leadAssignmentId: `a_${ids[i]}` })),
  });
  put('assignments.json', {
    v: 1,
    assignments: LEADS.map((_, i) => ({ assignmentId: `a_${ids[i]}`, projectId: `p_${ids[i]}`, role: 'lead', provider: 'claude-pty', model: 'claude-sonnet-4-5', wantRunning: true, ...(i >= RUNNING && { idleRetired: true }) })),
  });
  put('building.json', {
    version: 1,
    perProject: false,
    floors: [ROOMS.slice(0, 1), ROOMS.slice(1, 5), ROOMS.slice(5)].map((rooms, f) => ({ id: String(f + 1), name: `${f + 1}F`, rooms, characters: [] })),
  });
  put('characters.json', {
    $meta: { v: 3, pinnedAt: new Date().toISOString() },
    ...Object.fromEntries(LEADS.map((l, i) => [l, BUNNIES.has(l) ? { preset: 'builtin-bunny' } : { palette: i % 23, hueShift: 0 }])),
  });
  const daemon = startDaemon(
    { home, claudePath: path.join(bin, 'claude') },
    port,
    ['--engine', 'on'],
    { FAKE_TURN_MS: '240000', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    false,
  );
  const deadline = setTimeout(() => {
    console.error('deadline');
    daemon.child.kill('SIGKILL'); // our own daemon only
    killFakeSessions(home);
    process.exit(2);
  }, DEADLINE_MS);
  const results: Record<string, unknown> = { tag: TAG };
  try {
    await daemon.loginUrl();
    const sessions = () => fs.readdirSync(path.join(home, '.claude/sessions')).length;
    await until('the running sessions', () => fs.existsSync(path.join(home, '.claude/sessions')) && sessions() >= RUNNING, 180_000)
      .catch(() => say(`sessions: ${fs.existsSync(path.join(home, '.claude/sessions')) ? sessions() : 0}`));
    const only = process.env.ONLY ?? '';
    if (only !== 'webkit') {
      const cr = await launchBrowser({ args: ['--disable-gpu'], partyFrame: true });
      try {
        results.chromium = await look(cr, 'iphone-chromium', { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true }, daemon);
      } finally {
        await cr.close();
      }
    }
    if (only !== 'chromium') {
      const wk = await launchBrowser({ webkit: true, partyFrame: true });
      try {
        results.webkit = await look(wk, 'iphone-webkit', { ...devices['iPhone 13'] }, daemon);
      } finally {
        await wk.close();
      }
    }
  } finally {
    clearTimeout(deadline);
    killFakeSessions(home);
    await daemon.stop();
    // the PTY host the engine started outlives the daemon: ours by its temp HOME in its argv
    for (const d of fs.readdirSync('/proc').filter((x) => /^\d+$/.test(x)))
      try {
        if (fs.readFileSync(`/proc/${d}/cmdline`, 'utf-8').includes(`${home}/`)) process.kill(Number(d), 'SIGTERM');
      } catch {
        /* gone */
      }
    removeTestHome(home);
    fs.writeFileSync(path.join(OUT, `${TAG}.log`), lines.join('\n') + '\n');
    fs.writeFileSync(path.join(OUT, `${TAG}.json`), JSON.stringify(results, null, 1));
  }
  say(failed ? `${failed} checks failed` : 'all checks passed');
  if (failed) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

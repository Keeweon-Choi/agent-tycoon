/**
 * T-203 map: after one click on each kind of character the office can show, do the direction keys
 * (W A S D and the arrows) still move something, and where did the letters go? The daemon runs with
 * the flags of the owner's own (--no-terminal --allow-terminal on top of the fixture's --engine on
 * --allow-actions --allow-chat), the office is the page default (top-down, the auto camera), the
 * viewport a desktop one. Every row reloads the page, brings the character on screen, clicks its body
 * on the canvas and holds each key in turn; "moved" is measured (a character's position or the view's
 * pan), never read off a picture. The table is attached to the test (and printed), then every row
 * is checked. Skipped unless T203_MAP=1 (it takes eight minutes) or T203_ONLY=<regex>, which runs only
 * the rows it names; T203_SHOTS=<dir> keeps a screenshot of a
 * character it could not reach.
 */
import type { Page } from '@playwright/test';

import { expect, test } from '../../fixtures/standalone';
import { openConversation } from '../../helpers/messenger';
import { claudeScenario } from '../../helpers/mock-claude';
import { nameplateOf, ringOf } from '../../helpers/office';
import {
  buildAssistantToolUseRecord,
  buildTurnDurationRecord,
  buildUserToolResultRecord,
} from '../../helpers/team';

/** webview-ui/src/constants.ts OWNER_CHARACTER_ID. */
const OWNER = -2_000_000_000;
/** The prompt the engine types into a session it brings back at its start. */
const RECOVERY_PROMPT = '자동 복구';
const ZOOM_OUT_MAX = 6;
const DRAGS_MAX = 6;
/** The most one drag pans, in viewport px. */
const DRAG_PX = 300;
/** The keys in the order pressed: each one undoes the one before, so a walk stays in the room. */
const KEYS = ['d', 'a', 's', 'w', 'ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp'] as const;
const TYPED = 'dasw';
/** World px a character must walk, device px the view must pan, to count as moved. */
const MOVED_PX = 4;
/** Keys walls may stop in a row: one axis (a corridor), two directions of two keys each. A key is
 *  dead for a wall only when the character stood still; one dropped while it walked a way of its own
 *  (a wander) is the T-203 defect, never allowed. */
const WALL_KEYS = 4;

/** A sub-agent's line in the Lead's own transcript (the shape of run-devroom.ts sub()). */
const sub = (parent: string, message: Record<string, unknown>) => ({
  type: 'progress',
  parentToolUseID: parent,
  data: { type: 'agent_progress', message },
});

type Vec = { x: number; y: number };
type Hooks = {
  getCharacters: () => Array<{ id: number; agentName?: string; isSubagent?: boolean }>;
  getCharacterPosition: (id: number) => Vec | null;
  getCharacterTile: (id: number) => {
    col: number;
    row: number;
    state: string;
    queued: number;
    away: boolean;
    rest: string | null;
    restKind: string | null;
  } | null;
  getCameraFollowId: () => number | null;
  getSelectedAgentId: () => number | null;
  getCamera: () => { zoom: number; pan: Vec; cols: number; rows: number };
  isoCharacterBox: (id: number) => { x: number; y: number; w: number; h: number } | null;
  walkAgentTo: (id: number, col: number, row: number) => boolean;
  isTileWalkable: (col: number, row: number) => boolean;
};
type HookWindow = { __agentTycoonTestHooks: Hooks };

const followOf = (page: Page) =>
  page.evaluate(() => (window as unknown as HookWindow).__agentTycoonTestHooks.getCameraFollowId());

/** Where character `id` is drawn (top-down), in viewport px: its body. Null off the canvas. */
const onScreen = async (page: Page, id: number) => {
  const p = await projected(page, id);
  return p?.inside ? { x: p.x, y: p.y } : null;
};
/** Where character `id` is drawn, in viewport px, inside the canvas or not. */
const projected = (page: Page, id: number) =>
  page.evaluate((i) => {
    const h = (window as unknown as HookWindow).__agentTycoonTestHooks;
    const canvas = document.querySelector<HTMLCanvasElement>('[data-testid="office-canvas"]')!;
    const r = canvas.getBoundingClientRect();
    if (localStorage.getItem('agty.office-iso') === 'on') {
      const b = h.isoCharacterBox(i);
      if (!b) return null;
      const at = { x: r.left + b.x + b.w / 2, y: r.top + b.y + b.h / 2 };
      return { ...at, inside: at.x > r.left && at.x < r.right && at.y > r.top && at.y < r.bottom };
    }
    const dpr = window.devicePixelRatio || 1;
    const { zoom: z, pan, cols, rows } = h.getCamera();
    const p = h.getCharacterPosition(i);
    if (!p) return null;
    const ox = Math.floor((canvas.width - cols * 16 * z) / 2) + pan.x;
    const oy = Math.floor((canvas.height - rows * 16 * z) / 2) + pan.y;
    const at = { x: r.left + (ox + p.x * z) / dpr, y: r.top + (oy + (p.y - 8) * z) / dpr };
    const inside = at.x > r.left && at.x < r.right && at.y > r.top && at.y < r.bottom;
    return { ...at, inside };
  }, id);

/** What is under a viewport point (the element a click there lands on). */
const hitAt = (page: Page, at: Vec) =>
  page.evaluate(({ x, y }) => {
    const el = document.elementFromPoint(x, y);
    if (!el) return 'nothing';
    const tid = el.closest('[data-testid]')?.getAttribute('data-testid');
    const win = el.closest('[data-hud-window]')?.getAttribute('data-hud-window');
    return `${el.tagName.toLowerCase()}${tid ? `[${tid}]` : ''}${win ? ` in ${win}` : ''}`;
  }, at);

/** `id` is drawn where a click lands on the canvas (no window over it). */
async function onCanvas(page: Page, id: number): Promise<boolean> {
  const at = await onScreen(page, id);
  return !!at && (await hitAt(page, at)).startsWith('canvas');
}

/** Who has the keyboard. */
const focusOf = (page: Page) =>
  page.evaluate(() => {
    const a = document.activeElement as HTMLElement | null;
    if (!a || a === document.body) return 'body';
    const tid =
      a.getAttribute('data-testid') ?? a.closest('[data-testid]')?.getAttribute('data-testid');
    const win = a.closest('[data-hud-window]')?.getAttribute('data-hud-window');
    const typing =
      a.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(a.tagName) ? ' TYPING' : '';
    const xterm = a.closest('.xterm') ? ' XTERM' : '';
    const label = a.getAttribute('aria-label') ?? '';
    return `${a.tagName.toLowerCase()}${tid ? `[${tid}]` : ''}${label ? `"${label.slice(0, 30)}"` : ''}${win ? ` in ${win}` : ''}${typing}${xterm}`;
  });

/** What is open on screen. */
const openedOf = (page: Page) =>
  page.evaluate(() => {
    const shown = (el: Element) => (el as HTMLElement).offsetParent !== null;
    const out: string[] = [];
    for (const w of Array.from(document.querySelectorAll('[data-hud-window]')))
      if (shown(w)) out.push(`win:${w.getAttribute('data-hud-window')}`);
    for (const i of Array.from(document.querySelectorAll('[data-testid="inspector"]')))
      if (shown(i)) out.push(`inspector:${i.getAttribute('data-agent-id')}`);
    if (Array.from(document.querySelectorAll('[data-testid="owner-menu"]')).some(shown))
      out.push('owner-menu');
    for (const m of Array.from(document.querySelectorAll('[role="menu"],[role="dialog"]')))
      if (shown(m))
        out.push(`${m.getAttribute('role')}:${(m.getAttribute('aria-label') ?? '').slice(0, 20)}`);
    if (Array.from(document.querySelectorAll('.xterm')).some(shown)) out.push('xterm');
    return out.join(' ') || 'nothing';
  });

/** Where the typed letters went: a field or a terminal screen holding them. */
const lettersOf = (page: Page) =>
  page.evaluate((typed) => {
    const out: string[] = [];
    for (const f of Array.from(
      document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input,textarea'),
    ))
      if (f.value.includes(typed.slice(0, 2)))
        out.push(
          `${f.tagName.toLowerCase()}[${f.getAttribute('aria-label') ?? f.className.slice(0, 20)}]="${f.value.slice(-12)}"`,
        );
    for (const rows of Array.from(document.querySelectorAll('.xterm-rows')))
      if ((rows.textContent ?? '').includes(typed.slice(0, 2))) out.push('TERMINAL SCREEN');
    return out.join(' ') || 'nowhere';
  }, TYPED);

const stateOf = (page: Page) =>
  page.evaluate((owner) => {
    const h = (window as unknown as HookWindow).__agentTycoonTestHooks;
    const sel = h.getSelectedAgentId();
    const walker = sel ?? owner;
    const t = h.getCharacterTile(walker);
    return {
      sel,
      walker,
      pos: h.getCharacterPosition(walker),
      pan: h.getCamera().pan,
      /** The walker before the key: its state and the tiles left on its path. */
      was: t
        ? `${t.state}/q${t.queued}${t.away ? '/away' : ''}${t.rest ? `/rest:${t.restKind}:${t.rest}` : ''}`
        : 'none',
    };
  }, OWNER);

/** Hold `key`, then say what moved: `walk` (the selected character, else mine), `pan`, or `-`. */
async function probe(page: Page, key: (typeof KEYS)[number]): Promise<string> {
  const before = await stateOf(page);
  await page.keyboard.down(key);
  await page.waitForTimeout(700);
  await page.keyboard.up(key);
  await page.waitForTimeout(350);
  const after = await stateOf(page);
  const sign = {
    d: [1, 0],
    ArrowRight: [1, 0],
    a: [-1, 0],
    ArrowLeft: [-1, 0],
    s: [0, 1],
    ArrowDown: [0, 1],
    w: [0, -1],
    ArrowUp: [0, -1],
  }[key];
  const along = (from: Vec | null, to: Vec | null) =>
    from && to ? (to.x - from.x) * sign[0]! + (to.y - from.y) * sign[1]! : 0;
  const dist = (from: Vec | null, to: Vec | null) =>
    from && to ? Math.hypot(to.x - from.x, to.y - from.y) : 0;
  if (view.iso) {
    // The isometric keys walk the screen's directions (diagonal on the map): moved at all.
    if (before.walker === after.walker && dist(before.pos, after.pos) > MOVED_PX) return 'walk~';
    if (dist(before.pan, after.pan) > MOVED_PX) return 'pan~';
    return `-(${before.was})`;
  }
  if (before.walker === after.walker && along(before.pos, after.pos) > MOVED_PX) return 'walk';
  if (-along(before.pan, after.pan) > MOVED_PX) return 'pan';
  return `-(${before.was})`;
}

interface Row {
  row: string;
  loadFocus?: string;
  /** Who had the keyboard right before the click. */
  focusBefore?: string;
  clicked: string;
  hit: string;
  opened: string;
  focusAtClick: string;
  focus: string;
  keys: string;
  letters: string;
  error?: string;
}

/** The id of the character named `name` (its nameplate's), or of the first sub-agent (`name` null). */
async function idOf(page: Page, name: string | null): Promise<number | null> {
  if (name !== null) {
    const plate = nameplateOf(page, name);
    await plate.waitFor({ timeout: 30_000 });
    return Number(await plate.getAttribute('data-agent-id'));
  }
  return await page.evaluate(
    () =>
      (window as unknown as HookWindow).__agentTycoonTestHooks
        .getCharacters()
        .find((c) => c.isSubagent)?.id ?? null,
  );
}

/** A fresh page on the auto camera (the fixture pins 'off' for the old runners). */
interface View {
  camera: 'auto' | 'free';
  iso: boolean;
}
let view: View = { camera: 'auto', iso: false };

async function fresh(page: Page): Promise<void> {
  await page.evaluate((v) => {
    localStorage.setItem('agty.camera-mode', v.camera);
    localStorage.setItem('agty.office-iso', v.iso ? 'on' : 'off');
  }, view);
  await page.reload();
  await expect(nameplateOf(page, 'alpha')).toBeVisible({ timeout: 30_000 });
  if (view.camera === 'auto')
    await expect.poll(() => followOf(page), { timeout: 15_000 }).toBe(OWNER);
  await page.mouse.move(5, 400); // no hovered card under the pointer
  await page.waitForTimeout(1_500); // the follow's zoom
}

/** Zoom out with the wheel (no key: a window may hold the keyboard) at a point of the canvas no
 *  window covers, until `id` is drawn where a click reaches it. */
async function bringOnCanvas(page: Page, id: number): Promise<boolean> {
  const box = (await page.getByTestId('office-canvas').boundingBox())!;
  let spot: Vec | null = null;
  for (const x of [box.x + 8, box.x + box.width / 2, box.x + box.width - 8])
    for (const y of [box.y + box.height / 2, box.y + box.height - 40, box.y + 120])
      if (!spot && (await hitAt(page, { x, y })).startsWith('canvas')) spot = { x, y };
  for (let out = 0; spot && out < ZOOM_OUT_MAX && !(await onCanvas(page, id)); out++) {
    await page.mouse.move(spot.x, spot.y);
    await page.mouse.wheel(0, 120);
    await page.waitForTimeout(500);
  }
  // Still not where a click reaches it: drag the floor (a pan) to bring it to that free spot.
  for (let drag = 0; spot && drag < DRAGS_MAX && !(await onCanvas(page, id)); drag++) {
    const p = await projected(page, id);
    if (!p) break;
    const clamp = (v: number) => Math.max(-DRAG_PX, Math.min(DRAG_PX, v));
    await page.mouse.move(spot.x, spot.y);
    await page.mouse.down();
    await page.mouse.move(spot.x + clamp(spot.x - p.x), spot.y + clamp(spot.y - p.y), { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(400);
  }
  await page.mouse.move(5, 400);
  await page.waitForTimeout(800);
  return await onCanvas(page, id);
}

async function clickCharacter(page: Page, id: number): Promise<string> {
  const at = await onScreen(page, id);
  if (!at) throw new Error('off screen at the click');
  const hit = await hitAt(page, at);
  await page.mouse.click(at.x, at.y);
  return hit;
}

/** Everything after the click: what opened, focus, the keys, the letters. */
async function observe(page: Page, row: Row): Promise<void> {
  row.focusAtClick = await focusOf(page);
  await page.waitForTimeout(1_500); // a follow's zoom, a pane's deferred focus (rAF, 250 ms)
  row.opened = await openedOf(page);
  row.focus = await focusOf(page);
  const moved: string[] = [];
  for (const key of KEYS) moved.push(`${key.replace('Arrow', '')}:${await probe(page, key)}`);
  row.keys = moved.join(' ');
  row.letters = await lettersOf(page);
}

const rows: Row[] = [];

async function runRow(
  page: Page,
  name: string,
  target: () => Promise<number | null>,
  opts: {
    before?: () => Promise<void>;
    /** Right before the click, on the character to click. */
    atClick?: (id: number) => Promise<void>;
    after?: (id: number) => Promise<void>;
  } = {},
): Promise<void> {
  const only = process.env['T203_ONLY'];
  if (only && !new RegExp(only).test(name)) return;
  const row: Row = {
    row: name,
    clicked: '',
    hit: '',
    opened: '',
    focusAtClick: '',
    focus: '',
    keys: '',
    letters: '',
  };
  rows.push(row);
  try {
    await fresh(page);
    row.loadFocus = await focusOf(page);
    let id = await target();
    if (id === null) throw new Error('no such character');
    await opts.before?.();
    // A window may cover it: then the first character the canvas still shows (a user clicks one he sees).
    if (!(await bringOnCanvas(page, id))) {
      const t = await page.evaluate(
        (i) => (window as unknown as HookWindow).__agentTycoonTestHooks.getCharacterTile(i),
        id,
      );
      row.error = `not reachable: ${JSON.stringify(t).slice(0, 120)}`;
      const shots = process.env['T203_SHOTS'];
      if (shots)
        await page.screenshot({ path: `${shots}/${name.replace(/[^a-z0-9]+/gi, '-')}.png` });
      id = null;
      for (const other of await page.evaluate(() =>
        (window as unknown as HookWindow).__agentTycoonTestHooks.getCharacters().map((c) => c.id),
      ))
        if (await onCanvas(page, other)) {
          id = other;
          break;
        }
      if (id === null) throw new Error(`${row.error}; no other character on the canvas`);
    }
    row.clicked = String(id);
    await opts.atClick?.(id);
    row.focusBefore = await focusOf(page);
    row.hit = await clickCharacter(page, id);
    await opts.after?.(id);
    await observe(page, row);
  } catch (e) {
    row.error = String(e).split('\n')[0]!.slice(0, 160);
  }
  console.log(`[t203] ${JSON.stringify(row)}`);
}

const hudIcon = (page: Page, id: string) => page.locator(`[data-hud-id="icon:${id}"] button`);

test.use({
  viewport: { width: 1440, height: 900 },
  standaloneOptions: {
    cliArgs: ['--no-terminal', '--allow-terminal'],
    agents: [{ name: 'alpha' }, { name: 'beta' }, { name: 'gamma', running: false }],
    scenarios: [
      // beta works the whole test: a long sub-agent (its own character near beta).
      claudeScenario('long sub-agent')
        .forAgent('beta')
        .onPrompt(RECOVERY_PROMPT)
        .at(300)
        .appendJsonl(
          buildAssistantToolUseRecord('tu-sub', 'Task', {
            description: 'unit tests',
            prompt: 'npm test',
          }),
        )
        .at(600)
        .appendJsonl(
          sub('tu-sub', buildAssistantToolUseRecord('tu-sub-1', 'Bash', { command: 'npm test' })),
        )
        .at(900_000)
        .appendJsonl(buildUserToolResultRecord('tu-sub', 'ok'))
        .at(900_200)
        .appendJsonl(buildTurnDurationRecord())
        .build(),
    ],
  },
});

// Eight minutes for some twenty rows: the diagnostic for the next "the keys do nothing" report, not
// part of the regular suite (office-walk-after-click.spec.ts keeps the cases it found). T203_MAP=1
// or T203_ONLY=<regex> runs it.
const map = process.env['T203_MAP'] || process.env['T203_ONLY'] ? test : test.skip;

map(
  'map: the direction keys after a click on each kind of character @area:office',
  async ({ page, standalone }, testInfo) => {
    test.setTimeout(20 * 60_000);
    expect(standalone.port).not.toBe(18240); // never the real daemon
    await expect(nameplateOf(page, 'alpha')).toBeVisible({ timeout: 30_000 });
    await expect(await ringOf(page, 'alpha')).toHaveAttribute('data-ring', 'idle', {
      timeout: 30_000,
    });
    // At work: its sub-agent's long tool reads as a permission wait after a few seconds (the
    // heuristic), at its desk either way.
    await expect(await ringOf(page, 'beta')).toHaveAttribute('data-ring', /working|permission/, {
      timeout: 30_000,
    });
    // A Worker of alpha's project, started (the engine fake again).
    const added = await standalone.agty(['worker', 'add', 'alpha', 'wk']);
    console.log(
      `[t203] worker add: ${added.code} ${added.stdout.slice(0, 200)} ${added.stderr.slice(0, 200)}`,
    );
    const started = await standalone.agty(['worker', 'start', 'wk']);
    console.log(
      `[t203] worker start: ${started.code} ${started.stdout.slice(0, 200)} ${started.stderr.slice(0, 200)}`,
    );

    const byName = (n: string | null) => () => idOf(page, n);
    const alpha = byName('alpha');
    const subAgent = byName(null);

    await runRow(page, 'lead resting (alpha)', alpha);
    // An idle employee is often on its way somewhere (a wander picks any tile of the floor): the
    // same walk, set off right before the click.
    await runRow(page, 'lead resting, on a long walk at the click (alpha)', alpha, {
      atClick: async (id) => {
        const ok = await page.evaluate((i) => {
          const h = (window as unknown as HookWindow).__agentTycoonTestHooks;
          const t = h.getCharacterTile(i)!;
          const far: Array<{ col: number; row: number; d: number }> = [];
          for (let col = 0; col < 80; col++)
            for (let row = t.row - 3; row <= t.row + 3; row++)
              if (h.isTileWalkable(col, row)) far.push({ col, row, d: Math.abs(col - t.col) });
          far.sort((a, b) => b.d - a.d);
          return far.some((f) => h.walkAgentTo(i, f.col, f.row));
        }, id);
        if (!ok) throw new Error('no long walk for it');
        await page.waitForTimeout(300);
      },
    });
    await runRow(page, 'lead at work (beta)', byName('beta'));
    await runRow(page, 'lead switched off (gamma)', byName('gamma'));
    await runRow(page, 'worker (wk)', byName('wk'));
    await runRow(page, 'sub-agent of beta', subAgent);
    await runRow(page, 'my own character', async () => OWNER);
    await runRow(page, 'alpha clicked twice', alpha, {
      after: async (id) => {
        await page.waitForTimeout(1_500);
        await clickCharacter(page, id);
      },
    });
    await runRow(page, 'alpha, then empty floor', alpha, {
      after: async () => {
        await page.waitForTimeout(1_500);
        const r = (await page.getByTestId('office-canvas').boundingBox())!;
        await page.mouse.click(r.x + 12, r.y + r.height - 12);
      },
    });
    const windows: Array<[string, () => Promise<void>]> = [
      ['현황판', () => hudIcon(page, 'office').click()],
      ['개발실', () => hudIcon(page, 'devroom').click()],
      [
        'messenger (alpha conversation, composer focused)',
        async () => {
          const conv = await openConversation(page, 'alpha');
          await conv.getByRole('textbox', { name: '보낼 글' }).focus();
        },
      ],
      [
        'inspector (beta portrait)',
        async () => {
          await page.locator('[data-testid="agent-card"][title="beta"]').first().click();
          await expect(page.getByTestId('inspector').first()).toBeVisible();
          await page.mouse.move(5, 400);
        },
      ],
      // Last: its tab stays in the workspace for the rows after it.
      [
        'terminal (alpha, 터미널로 보기)',
        async () => {
          const conv = await openConversation(page, 'alpha');
          await conv.getByRole('button', { name: '터미널로 보기' }).click();
          await expect(page.locator('[data-hud-window="terminal"] .xterm-rows')).toContainText(
            'fake Claude Code',
            { timeout: 15_000 },
          );
          await page.waitForTimeout(500);
        },
      ],
    ];
    for (const [label, open] of windows) {
      await runRow(page, `alpha with ${label} open`, alpha, { before: open });
      await runRow(page, `alpha after ${label} closed (home)`, alpha, {
        before: async () => {
          await open();
          await hudIcon(page, 'home').click();
          await page.waitForTimeout(500);
        },
      });
    }

    // The other views: the free camera, the isometric building.
    view = { camera: 'free', iso: false };
    await runRow(page, 'free camera: lead resting (alpha)', alpha);
    await runRow(page, 'free camera: my own character', async () => OWNER);
    view = { camera: 'auto', iso: true };
    await runRow(page, 'iso: lead resting (alpha)', alpha);
    await runRow(page, 'iso: lead at work (beta)', byName('beta'));
    await runRow(page, 'iso: my own character', async () => OWNER);
    view = { camera: 'auto', iso: false };
    // The user clicked into alpha's terminal (typing there), then clicks a character in the office.
    await runRow(page, 'alpha right after a click into its terminal', alpha, {
      before: async () => {
        const conv = await openConversation(page, 'alpha');
        await conv.getByRole('button', { name: '터미널로 보기' }).click();
        await expect(page.locator('[data-hud-window="terminal"] .xterm-rows')).toContainText(
          'fake Claude Code',
          { timeout: 15_000 },
        );
      },
      atClick: async () => {
        await page.locator('[data-hud-window="terminal"] .xterm-screen').first().click();
      },
    });

    const table = [
      '| row | clicked | load focus | focus before | hit | opened | focus at click | focus after | keys | letters | error |',
      '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
      ...rows.map(
        (r) =>
          `| ${r.row} | ${r.clicked} | ${r.loadFocus ?? ''} | ${r.focusBefore ?? ''} | ${r.hit} | ${r.opened} | ${r.focusAtClick} | ${r.focus} | ${r.keys} | ${r.letters} | ${r.error ?? ''} |`,
      ),
    ].join('\n');
    console.log(table);
    await testInfo.attach('t203-map.md', { body: table, contentType: 'text/markdown' });
    // Every row: the click reached a character, the keyboard stayed with the office, the keys moved
    // something (walls may stop up to WALL_KEYS of them, none is dropped while the character walks),
    // and no letter landed anywhere.
    for (const r of rows) {
      expect.soft(r.error, `${r.row}: reached`).toBeUndefined();
      expect.soft(r.focus, `${r.row}: focus`).not.toContain('TYPING');
      const dead = r.keys.split(' ').filter((k) => k.includes(':-'));
      expect
        .soft(dead.length, `${r.row}: dead keys ${dead.join(' ')}`)
        .toBeLessThanOrEqual(WALL_KEYS);
      const dropped = dead.filter((k) => k.includes(':-(walk/'));
      expect.soft(dropped, `${r.row}: keys dropped while it walked`).toEqual([]);
      expect.soft(r.letters, `${r.row}: letters`).toBe('nowhere');
    }
  },
);

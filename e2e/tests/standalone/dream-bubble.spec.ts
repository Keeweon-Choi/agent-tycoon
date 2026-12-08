/**
 * T-255: the dream bubble. While the owner reads the messenger (a desktop window, the phone's page), a
 * real level-up (seeded experience, one turn of alpha's) plays small in front of it: a bubble with
 * alpha's name and "Lv 2" that takes no press, leaves the composer its focus and its place, and is gone
 * within 10 s, through its pop; on a desktop it has a trail to alpha's party card and a ring round
 * the card, on the phone none; after it a click on alpha in the office (top-down or iso) still picks
 * alpha. With no window open the same level-up shows no bubble. Rebirths and rests are the dev
 * trigger's (?fx=1, runners only).
 */
import fs from 'node:fs';
import path from 'node:path';

import type { Locator, Page } from '@playwright/test';

import { expect, PHONE, test } from '../../fixtures/standalone';
import { openConversation, sendMessage } from '../../helpers/messenger';
import { claudeScenario } from '../../helpers/mock-claude';
import { nameplateOf, ringOf } from '../../helpers/office';
import type { LaunchStandaloneOptions } from '../../helpers/standalone';
import { buildAssistantTextRecord, buildTurnDurationRecord } from '../../helpers/team';

const ARTIFACTS = path.join(__dirname, '../../../agent-tycoon/artifacts/t255');
const PROMPT = '알려 줘';
const REPLY = '알겠어요.';
/** Lv 2 starts at 100 XP (server levels.ts); one answered prompt of this scenario adds 20 (measured
 *  in this suite: 85 -> 105), the engine's own start-up prompt none: 85 is one prompt short. */
const XP_SEED = 85;
/** The daemon writes and broadcasts levels this often (LEVELS_FLUSH_MS), with a margin. */
const FLUSH_MS = 6_500;
const ZOOM_OUT_MAX = 6;

const OPTIONS: LaunchStandaloneOptions = {
  agents: [{ name: 'alpha' }],
  scenarios: [
    claudeScenario('alpha answers')
      .forAgent('alpha')
      .onPrompt(PROMPT)
      .at(300)
      .appendJsonl(buildAssistantTextRecord(REPLY))
      .at(400)
      .appendJsonl(buildTurnDurationRecord())
      .build(),
  ],
  // one prompt short of Lv 2
  seed: (home) => {
    const file = path.join(home, '.config', 'agent-tycoon', 'levels.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ v: 1, levels: { 'engine:alpha': { xp: XP_SEED, rebirths: 0 } } }));
  },
};

const xpOf = (home: string): number => {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(home, '.config', 'agent-tycoon', 'levels.json'), 'utf8'));
    return raw.levels?.['engine:alpha']?.xp ?? 0;
  } catch {
    return 0;
  }
};

const bubble = (page: Page) => page.getByTestId('dream-bubble');
const trail = (page: Page) => page.getByTestId('dream-trail');

type PhaseWindow = { dreamPhases: Array<[string, number]> };
/** Every phase the bubble shows, with its time (performance.now(), ms). */
const recordPhases = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as PhaseWindow;
    w.dreamPhases = [];
    let last = '';
    new MutationObserver(() => {
      const phase = document.querySelector('[data-testid="dream-bubble"]')?.getAttribute('data-phase') ?? 'gone';
      if (phase !== last) w.dreamPhases.push([(last = phase), performance.now()]);
    }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-phase'] });
  });
const phasesOf = (page: Page) => page.evaluate(() => (window as unknown as PhaseWindow).dreamPhases);

type FirstWindow = { dreamFirst: string[] | null };
/** Whether the bubble's root and caption showed (computed visibility) in the very callback in
 *  which the bubble was added: before any animation frame, nothing of it may show. */
const watchFirstShow = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as FirstWindow;
    w.dreamFirst = null;
    const seen = new MutationObserver(() => {
      const b = document.querySelector('[data-testid="dream-bubble"]');
      if (!b || w.dreamFirst) return;
      w.dreamFirst = [b, b.querySelector('.dream-cap')!].map((el) => getComputedStyle(el).visibility);
      seen.disconnect();
    });
    seen.observe(document.body, { childList: true, subtree: true });
  });
const firstShow = (page: Page) => page.evaluate(() => (window as unknown as FirstWindow).dreamFirst);

/** The trail canvas draws the ring round alpha's card (its left line, half way down) and squares. */
const ringAndSquares = (page: Page) =>
  page.evaluate(() => {
    const c = document.querySelector<HTMLCanvasElement>('[data-testid="dream-trail"]')!;
    const card = document.querySelector('[data-portrait]')!.getBoundingClientRect();
    const r = c.getBoundingClientRect();
    const k = c.width / r.width;
    const px = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
    const alpha = (x: number, y: number) => px[(Math.round((y - r.top) * k) * c.width + Math.round((x - r.left) * k)) * 4 + 3];
    let squares = 0;
    for (let y = r.top; y < r.bottom; y++)
      for (let x = r.left; x < card.left - 8; x++) if (alpha(x, y) > 0) squares++;
    return { ring: alpha(Math.round(card.left) - 3, card.top + card.height / 2), squares };
  });

/** Stills of the bubble's region taken as fast as the page allows until it has gone, each with
 *  its time after the pop began (ms), laid out on one labelled sheet at `file`. */
async function popSheet(page: Page, file: string): Promise<void> {
  const b = (await bubble(page).boundingBox())!;
  const t = await trail(page).boundingBox();
  const pad = 56;
  const x0 = Math.max(0, b.x - pad);
  const y0 = Math.max(0, b.y - pad);
  const x1 = Math.max(b.x + b.width, t ? t.x + t.width : 0) + pad;
  const y1 = Math.max(b.y + b.height, t ? t.y + t.height : 0) + pad;
  const clip = { x: x0, y: y0, width: Math.min(x1, DESKTOP.width) - x0, height: Math.min(y1, DESKTOP.height) - y0 };
  // from its hold (on every animation frame: the hold is 0.45 s)
  await page.waitForFunction(
    () => ['hold', 'exit'].includes(document.querySelector('[data-testid="dream-bubble"]')?.getAttribute('data-phase') ?? ''),
    null,
    { timeout: 10_000, polling: 'raf' },
  );
  const shots: Array<{ at: number; png: string }> = [];
  while ((await bubble(page).count()) > 0) {
    const at = await page.evaluate(() => performance.now());
    shots.push({ at, png: (await page.screenshot({ clip })).toString('base64') });
  }
  const exitAt = (await phasesOf(page)).find(([p]) => p === 'exit')?.[1];
  expect(exitAt).toBeDefined();
  const kept = shots.filter((s) => s.at >= exitAt! - 100);
  const sheet = await page.context().newPage();
  await sheet.setContent(
    `<body style="margin:0;display:flex;flex-wrap:wrap;gap:8px;padding:8px;width:${4 * (clip.width + 8)}px">` +
      kept
        .map(
          (s) =>
            `<figure style="margin:0;font:14px monospace"><img src="data:image/png;base64,${s.png}" width="${clip.width}"><figcaption>${Math.round(s.at - exitAt!)} ms</figcaption></figure>`,
        )
        .join('') +
      '</body>',
  );
  await sheet.screenshot({ path: file, fullPage: true });
  await sheet.close();
}
const composer = (conv: Locator) => conv.getByRole('textbox', { name: '보낼 글' });

/** alpha has settled after its start and is still one prompt short of Lv 2. */
async function oneTurnShort(page: Page, home: string): Promise<void> {
  await expect(await ringOf(page, 'alpha')).toHaveAttribute('data-ring', 'idle', { timeout: 60_000 });
  await page.waitForTimeout(FLUSH_MS);
  // the engine's start-up turn sometimes counts too (95): still one prompt short
  expect(xpOf(home)).toBeGreaterThanOrEqual(XP_SEED);
  expect(xpOf(home)).toBeLessThan(XP_SEED + 15);
}

/** The bubble is alpha's Lv 2, takes no press, and keeps clear of the focused composer. */
async function expectBubbleOverComposer(page: Page, box: Locator): Promise<void> {
  const b = bubble(page);
  await expect(b).toBeVisible({ timeout: 20_000 });
  await expect(b).toHaveAttribute('data-kind', 'levelUp');
  await expect(b).toContainText('alpha');
  await expect(b).toContainText('Lv 2');
  await expect(b).toHaveCSS('pointer-events', 'none');
  await expect(b).toHaveClass(/ui-world/);
  // a press where it is reaches what is under it
  const under = await b.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return !!hit && !el.contains(hit);
  });
  expect(under).toBe(true);
  expect(await box.evaluate((el) => el === document.activeElement)).toBe(true);
  const [r, c] = [await b.boundingBox(), await box.boundingBox()];
  expect(r && c).toBeTruthy();
  const overlaps = r!.x < c!.x + c!.width && r!.x + r!.width > c!.x && r!.y < c!.y + c!.height && r!.y + r!.height > c!.y;
  expect(overlaps).toBe(false);
}

const DESKTOP = { width: 1280, height: 800 };
// the clips the owner is sent: unscaled (one size for the file, room for both pages)
test.use({ video: { mode: 'on', size: { width: DESKTOP.width, height: PHONE.viewport.height } } });

test.describe('desktop', () => {
  test.use({ viewport: DESKTOP, standaloneOptions: OPTIONS });

  test('a level-up while the messenger is open plays in a dream bubble that takes no press @area:office', async ({
    page,
    standalone,
  }) => {
    expect(standalone.port).not.toBe(18240); // a daemon of our own, never the real one
    await oneTurnShort(page, standalone.tmpHome);
    await recordPhases(page);
    await watchFirstShow(page);
    const conv = await sendMessage(page, 'alpha', PROMPT);
    const box = composer(conv);
    await expectBubbleOverComposer(page, box);
    // the caption never shows alone before the cloud: hidden until the first pose
    expect(await firstShow(page)).toEqual(['hidden', 'hidden']);
    await expect(bubble(page)).toHaveAttribute('data-phase', 'play', { timeout: 5_000 });
    // the trail to alpha's party card and the ring round it
    await expect(trail(page)).toBeVisible();
    await expect(trail(page)).toHaveCSS('pointer-events', 'none');
    await page.waitForTimeout(1_200);
    const drawn = await ringAndSquares(page);
    expect(drawn.ring).toBe(255);
    expect(drawn.squares).toBeGreaterThan(0);
    await page.screenshot({ path: path.join(ARTIFACTS, 'desktop-levelup.png') });
    // 픽셀 감성 (what 설정 > 화면 스타일 sets): the same bubble
    await page.evaluate(() => (document.documentElement.dataset.uiTheme = 'pixel'));
    await page.screenshot({ path: path.join(ARTIFACTS, 'desktop-levelup-pixel.png') });
    await page.evaluate(() => (document.documentElement.dataset.uiTheme = 'modern'));
    // it leaves with its pop: stills of the real one
    await popSheet(page, path.join(ARTIFACTS, 'pop-real.png'));
    await expect(bubble(page)).toHaveCount(0, { timeout: 10_000 });
    await expect(trail(page)).toHaveCount(0);
    const seen = (await phasesOf(page)).map(([p]) => p);
    expect(seen.slice(-2)).toEqual(['exit', 'gone']);
    expect(await box.evaluate((el) => el === document.activeElement)).toBe(true);

    // the office's own picking is undisturbed: a click on alpha picks alpha
    await page.getByRole('button', { name: '메신저 닫기', exact: true }).click();
    const alpha = Number(await nameplateOf(page, 'alpha').getAttribute('data-agent-id'));
    const at = await onScreenAfterZoomOut(page, alpha);
    await page.mouse.click(at.x, at.y);
    await expect.poll(() => followOf(page)).toBe(alpha);
  });

  test('with the iso view on, the level-up plays in a dream bubble and a press on alpha still picks alpha @area:office', async ({
    page,
    standalone,
  }) => {
    await page.evaluate(() => localStorage.setItem('agty.office-iso', 'on'));
    await page.reload();
    await oneTurnShort(page, standalone.tmpHome);
    const conv = await sendMessage(page, 'alpha', PROMPT);
    await expectBubbleOverComposer(page, composer(conv));
    await expect(bubble(page)).toHaveAttribute('data-phase', 'play', { timeout: 5_000 });
    await page.waitForTimeout(1_200);
    await page.screenshot({ path: path.join(ARTIFACTS, 'desktop-levelup-iso.png') });
    await expect(bubble(page)).toHaveCount(0, { timeout: 10_000 });

    // the office's own picking is the office canvas's last frame, never the bubble's
    await page.getByRole('button', { name: '메신저 닫기', exact: true }).click();
    const alpha = Number(await nameplateOf(page, 'alpha').getAttribute('data-agent-id'));
    await page.waitForTimeout(1_000); // the view settles
    const at = await isoBodyOf(page, alpha);
    await page.mouse.click(at.x, at.y);
    await expect.poll(() => followOf(page)).toBe(alpha);
  });

  test('the same level-up with no window open shows no bubble @area:office', async ({ page, standalone }) => {
    await oneTurnShort(page, standalone.tmpHome);
    await sendMessage(page, 'alpha', PROMPT);
    // closed before the level is written and broadcast (LEVELS_FLUSH_MS after the turn)
    await page.getByRole('button', { name: '메신저 닫기', exact: true }).click();
    expect(xpOf(standalone.tmpHome)).toBeLessThan(XP_SEED + 15);
    await page.evaluate(() => {
      const w = window as unknown as { dreamSeen: boolean };
      w.dreamSeen = false;
      new MutationObserver(() => {
        if (document.querySelector('[data-testid="dream-bubble"]')) w.dreamSeen = true;
      }).observe(document.body, { childList: true, subtree: true });
    });
    await expect.poll(() => xpOf(standalone.tmpHome), { timeout: 15_000 }).toBeGreaterThanOrEqual(100);
    await page.waitForTimeout(3_000); // the broadcast, and the moment's start
    expect(await page.evaluate(() => (window as unknown as { dreamSeen: boolean }).dreamSeen)).toBe(false);
  });
});

test.describe('phone', () => {
  test.use({ ...PHONE, standaloneOptions: OPTIONS });

  test("a level-up while the messenger's page is open plays in a dream bubble above the composer @area:mobile", async ({
    page,
    standalone,
  }) => {
    await oneTurnShort(page, standalone.tmpHome);
    await watchFirstShow(page);
    const conv = await sendMessage(page, 'alpha', PROMPT);
    const box = composer(conv);
    await box.tap(); // he goes on typing
    await expectBubbleOverComposer(page, box);
    expect(await firstShow(page)).toEqual(['hidden', 'hidden']);
    await expect(bubble(page)).toHaveAttribute('data-phase', 'play', { timeout: 5_000 });
    await expect(trail(page)).toHaveCount(0); // no party card on a phone: no trail, no ring
    await page.waitForTimeout(1_200);
    await page.screenshot({ path: path.join(ARTIFACTS, 'phone-levelup.png') });
    await expect(bubble(page)).toHaveCount(0, { timeout: 10_000 });
    await expect(await openConversation(page, 'alpha')).toBeVisible();
  });

  test('with the iso view on, the same level-up plays in a dream bubble @area:mobile', async ({ page, standalone }) => {
    await page.evaluate(() => localStorage.setItem('agty.office-iso', 'on'));
    await page.reload();
    await oneTurnShort(page, standalone.tmpHome);
    const conv = await sendMessage(page, 'alpha', PROMPT);
    const box = composer(conv);
    await box.tap();
    await expectBubbleOverComposer(page, box);
    await expect(bubble(page)).toHaveAttribute('data-phase', 'play', { timeout: 5_000 });
    await page.waitForTimeout(1_200);
    await page.screenshot({ path: path.join(ARTIFACTS, 'phone-levelup-iso.png') });
    await expect(bubble(page)).toHaveCount(0, { timeout: 10_000 });
  });
});

type Hooks = {
  getCharacterPosition: (id: number) => { x: number; y: number } | null;
  getCameraFollowId: () => number | null;
  getCamera: () => { zoom: number; pan: { x: number; y: number }; cols: number; rows: number };
  isoCharacterBox: (id: number) => { x: number; y: number; w: number; h: number } | null;
};
type HookWindow = { __agentTycoonTestHooks: Hooks };

const followOf = (page: Page) =>
  page.evaluate(() => (window as unknown as HookWindow).__agentTycoonTestHooks.getCameraFollowId());

/** Where character `id` stands on the office canvas (CSS px), or null off it. */
const onScreen = (page: Page, id: number) =>
  page.evaluate((i) => {
    const h = (window as unknown as HookWindow).__agentTycoonTestHooks;
    const canvas = document.querySelector<HTMLCanvasElement>('[data-testid="office-canvas"]')!;
    const r = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const { zoom: z, pan, cols, rows } = h.getCamera();
    const p = h.getCharacterPosition(i)!;
    const ox = Math.floor((canvas.width - cols * 16 * z) / 2) + pan.x;
    const oy = Math.floor((canvas.height - rows * 16 * z) / 2) + pan.y;
    const at = { x: r.left + (ox + p.x * z) / dpr, y: r.top + (oy + (p.y - 8) * z) / dpr };
    return at.x > r.left && at.x < r.right && at.y > r.top && at.y < r.bottom ? at : null;
  }, id);

async function onScreenAfterZoomOut(page: Page, id: number): Promise<{ x: number; y: number }> {
  await page.mouse.move(640, 700); // the keys reach the office
  for (let out = 0; out < ZOOM_OUT_MAX && !(await onScreen(page, id)); out++) {
    await page.keyboard.press('-');
    await page.waitForTimeout(500);
  }
  await page.waitForTimeout(1_000); // the view settles
  const at = await onScreen(page, id);
  expect(at).not.toBeNull();
  return at!;
}

/** The middle of character `id`'s body as the iso office last drew it (viewport px). */
async function isoBodyOf(page: Page, id: number): Promise<{ x: number; y: number }> {
  const at = await page.evaluate((i) => {
    const b = (window as unknown as HookWindow).__agentTycoonTestHooks.isoCharacterBox(i);
    const r = document.querySelector('[data-testid="office-canvas"]')!.getBoundingClientRect();
    return b && { x: r.left + b.x + b.w / 2, y: r.top + b.y + b.h / 2 };
  }, id);
  expect(at).not.toBeNull();
  return at!;
}

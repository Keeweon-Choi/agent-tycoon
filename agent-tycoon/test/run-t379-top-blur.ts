/**
 * T-379 (owner 12-19 11:06, an iPhone Home-Screen app): the top bar sat right under the status bar,
 * inside the frosted blur iOS 27 draws there (WebKit bug 301994). index.css now clears
 * --agty-status-blur-scale insets in `display-mode: standalone`. Chromium can neither fake env() nor
 * `display-mode`, so the runner sets the two inputs itself: --agty-safe-top-inset (the inset) and
 * --agty-status-blur-scale (1.75 in standalone). "before" pins --agty-safe-top to the bare inset,
 * which is what the old definition computed.
 *
 * dist/cli.js in an isolated HOME on a spare port, headless Chromium (--disable-gpu), 390x844 at 3x,
 * 모던. Checks: on an iPhone (inset 47) every tab's top-bar buttons start at least SHARP_FROM px down
 * and the login card too; on Android (inset 0) the scale adds nothing. Screenshots:
 * agent-tycoon/artifacts/t379/.
 *
 *   ./node_modules/.bin/tsx agent-tycoon/test/run-t379-top-blur.ts <port 18256-18599>
 */
import type { Browser, Page } from '@playwright/test';
import { devices } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';

import {
  assertPortFree,
  launchBrowser,
  makeFakeHome,
  REPO_ROOT,
  sparePort,
  startDaemon,
} from '../../server/src/agent-tycoon/testHome.js';

const port = sparePort();
const OUT = path.join(REPO_ROOT, 'agent-tycoon/artifacts/t379');
const FONT = '/mnt/c/Windows/Fonts/malgun.ttf';
const FONT_CSS = `@font-face { font-family: 'FS Pixel Sans'; src: url('/__t379/malgun.ttf');
  unicode-range: U+1100-11FF, U+3130-318F, U+AC00-D7A3; }`;
/** iPhone 12-14 status bar inset (CSS px) and the owner's screenshot: sharp from about 82 px down. */
const INSET = 47;
const SHARP_FROM = 82;
const BOTTOM = ':root { --agty-safe-bottom: 34px; }';
const EMU = {
  before: `:root { --agty-safe-top: ${INSET}px; }`,
  after: `:root { --agty-safe-top-inset: ${INSET}px; --agty-status-blur-scale: 1.75; }`,
  android: ':root { --agty-safe-top-inset: 0px; --agty-status-blur-scale: 1.75; }',
  plain: ':root { --agty-safe-top-inset: 0px; --agty-status-blur-scale: 1; }',
} as const;
const TABS = ['office', 'board', 'messenger', 'files', 'notices', 'devroom'] as const;

let failed = 0;
function check(ok: unknown, what: string): void {
  console.log(`${ok ? 'ok' : 'FAIL'} - ${what}`);
  if (!ok) failed++;
}

/** The top of the highest visible button in the phone's top bar (CSS px). */
const barTop = (page: Page): Promise<number> =>
  page.evaluate(() => {
    const bar = document.querySelector('[data-testid="mobile-top-bar"]');
    const tops = [...(bar?.querySelectorAll('button') ?? [])]
      .map((b) => b.getBoundingClientRect())
      .filter((r) => r.width > 0)
      .map((r) => r.top);
    return tops.length ? Math.min(...tops) : -1;
  });

async function main() {
  await assertPortFree(port);
  fs.mkdirSync(OUT, { recursive: true });
  const fake = makeFakeHome({ claude: 'R-8', agentsJson: true });
  const daemon = startDaemon(fake, port, ['--allow-chat', '--no-terminal']);
  const font = fs.readFileSync(FONT);
  let browser: Browser | undefined;
  const deadline = setTimeout(() => {
    console.error('aborted: deadline');
    daemon.child.kill('SIGKILL');
    process.exit(1);
  }, 300_000);
  try {
    browser = await launchBrowser();
    const open = async (login: boolean, emu: string) => {
      const ctx = await browser!.newContext({
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 3,
        isMobile: true,
        hasTouch: true,
        userAgent: devices['iPhone 13'].userAgent,
        bypassCSP: true,
      });
      await ctx.route('**/__t379/malgun.ttf', (route) =>
        route.fulfill({ body: font, contentType: 'font/ttf' }),
      );
      await ctx.addInitScript(() => {
        (window as unknown as { __AGENT_TYCOON_E2E: boolean }).__AGENT_TYCOON_E2E = true;
        (window as unknown as { __name: (f: unknown) => unknown }).__name = (f) => f;
        localStorage.setItem('agty.title-scene', 'off');
        localStorage.setItem('agty.ui-theme', 'modern');
      });
      const page = await ctx.newPage();
      if (login) {
        await page.goto(await daemon.loginUrl());
        await page.waitForURL(`http://127.0.0.1:${port}/`);
      } else {
        await page.goto(`http://127.0.0.1:${port}/`);
      }
      await page.addStyleTag({ content: FONT_CSS + BOTTOM + emu });
      await page.evaluate(() => document.fonts.load("16px 'FS Pixel Sans'", '가'));
      return { ctx, page };
    };

    for (const phase of ['before', 'after'] as const) {
      const { ctx, page } = await open(true, EMU[phase]);
      await page.getByTestId('mobile-top-bar').waitFor({ timeout: 30_000 });
      await page.waitForTimeout(1500);
      for (const tab of TABS) {
        if (tab !== 'office') {
          await page.locator(`[data-dock="${tab}"]`).tap();
          await page.waitForTimeout(800);
        }
        const top = await barTop(page);
        await page.screenshot({ path: path.join(OUT, `${phase}-${tab}.png`) });
        if (phase === 'after')
          check(
            top >= SHARP_FROM,
            `iPhone ${tab}: the top bar's buttons start at ${top} px (>= ${SHARP_FROM})`,
          );
        else console.log(`before ${tab}: the top bar's buttons start at ${top} px`);
      }
      await ctx.close();

      // The login page (no session): its card under the same clearance.
      const anon = await open(false, EMU[phase]);
      const card = anon.page.locator('.login').first();
      await card.waitFor({ timeout: 30_000 });
      await anon.page.waitForTimeout(500);
      const cardTop = (await card.boundingBox())?.y ?? -1;
      await anon.page.screenshot({ path: path.join(OUT, `${phase}-login.png`) });
      if (phase === 'after')
        check(
          cardTop >= SHARP_FROM,
          `iPhone login: the card starts at ${cardTop} px (>= ${SHARP_FROM})`,
        );
      else console.log(`before login: the card starts at ${cardTop} px`);
      await anon.ctx.close();
    }

    // Android standalone: no inset, so the standalone scale must add nothing.
    const tops: number[] = [];
    for (const emu of [EMU.plain, EMU.android]) {
      const { ctx, page } = await open(true, emu);
      await page.getByTestId('mobile-top-bar').waitFor({ timeout: 30_000 });
      await page.waitForTimeout(1000);
      tops.push(await barTop(page));
      if (emu === EMU.android)
        await page.screenshot({ path: path.join(OUT, 'android-office.png') });
      await ctx.close();
    }
    check(
      tops[0] === tops[1],
      `Android: the standalone scale adds no gap (${tops[0]} px vs ${tops[1]} px)`,
    );
  } finally {
    clearTimeout(deadline);
    await browser?.close();
    daemon.child.kill('SIGTERM');
  }
  console.log(failed ? `${failed} FAILED` : 'all ok');
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

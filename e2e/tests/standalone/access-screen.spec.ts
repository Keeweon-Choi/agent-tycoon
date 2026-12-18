/**
 * T-342: the 접속 방식 screen answers "how is this office opened from outside?" at one look, in three
 * zones (지금 · 폰·노트북 추가 · 다른 방법). The owner's scene: this PC runs by IP, checked from outside,
 * with a DuckDNS name saved. A test daemon has no outside address, so the screen's status and scan are
 * answered here (page.route) and every switch is intercepted: nothing real is set up. T-351: the
 * phone's tab is about this phone (이 폰 · 접속 방식은 PC에서 · 다른 기기 추가).
 */
import path from 'node:path';

import type { Locator, Page, Route } from '@playwright/test';

import { topBarButton } from '../../../server/src/agent-tycoon/testHome';
import { expect, PHONE, test } from '../../fixtures/standalone';

const ARTIFACTS = path.join(__dirname, '../../../agent-tycoon/artifacts/t342');
const URL_IP = 'https://203.0.113.24/k3v9q2x7/';
const DUCK = 'myoffice.duckdns.org';
const SETUP = /\/api\/agty\/connector\/setup$/;

/** The owner's scene: direct by IP, its outside check passed at 08:10, a DuckDNS name saved. */
function ownerScene(phase?: { kind: string; at: number; total: number }) {
  const checkedAt = new Date().setHours(8, 10, 0, 0);
  return {
    connector: 'direct',
    canonicalUrl: URL_IP,
    lanUrl: null,
    tailscaleHost: null,
    direct: {
      enabled: true,
      url: URL_IP,
      certificate: null,
      ipChangedAt: null,
      name: null,
      ip: '203.0.113.24',
    },
    wsl: null,
    fallbacks: [],
    setup: phase ? { ok: false, steps: [], phase } : null,
    duckdns: { name: DUCK },
    custom: null,
    remoteTest: { ok: true, checkedAt, url: URL_IP, steps: [] },
    mayAct: true,
    maySetup: true,
    start: false,
    relay: null,
    ssh: { port: 22, open: false, banner: '', user: 'me' },
    tailscale: null,
  };
}

/** Answers the screen's reads; `phase` is what the server reports while a switch runs. */
async function mockStatus(
  page: Page,
  phase: () => { kind: string; at: number; total: number } | undefined,
) {
  await page.route(/\/api\/agty\/connector(\?access=1)?$/, (route) =>
    route.fulfill({ json: ownerScene(phase()) }),
  );
  await page.route(/\/api\/agty\/connector\/existing$/, (route) =>
    route.fulfill({ json: { found: [] } }),
  );
}

async function openAccess(page: Page, phone: boolean) {
  await topBarButton(page, '설정', 30_000);
  await page.getByRole('tab', { name: '접속', exact: true }).click();
  if (!phone) await page.getByTestId('access-option').getByRole('button', { name: '열기' }).click();
  const panel = page.getByTestId('access-panel');
  await expect(panel.getByTestId('access-one-click')).toBeVisible({ timeout: 15_000 });
  return panel;
}

test.describe('desktop', () => {
  test.use({ viewport: { width: 1600, height: 1000 } });

  test('the access screen says how the office is open, offers the saved DuckDNS name and asks before a cut @area:access', async ({
    page,
    standalone,
  }) => {
    expect(standalone.port).not.toBe(18240); // a daemon of our own, never the real one
    let phase: { kind: string; at: number; total: number } | undefined;
    await mockStatus(page, () => phase);
    const posts: Array<Record<string, unknown>> = [];
    let finish: (() => void) | undefined;
    await page.route(SETUP, async (route: Route) => {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      posts.push(body);
      // The first press: the server says this page's own way in would be cut.
      if (!body.confirmCut)
        return route.fulfill({ status: 409, json: { error: 'cut', via: 'direct', to: 'duckdns' } });
      // Confirmed: the switch runs (the bar follows the phase), then fails its outside check.
      phase = { kind: 'direct', at: 1, total: 2 };
      await new Promise<void>((resolve) => (finish = resolve));
      phase = undefined;
      return route.fulfill({
        json: {
          ok: false,
          steps: [{ ok: false, text: 'Let’s Encrypt could not reach this PC on port 443' }],
        },
      });
    });

    const panel = await openAccess(page, false);
    const now = panel.getByTestId('access-one-click');
    // 1. 지금: one sentence, the way, the check, the address with its secret path masked.
    await expect(now).toContainText('밖에서 열려 있어요');
    await expect(now.getByTestId('access-current')).toHaveText('직접 열기');
    await expect(now).toContainText('바깥 접속 확인됨 (08:10)');
    await expect(now).toContainText('https://203.0.113.24/•••/');
    await expect(now).not.toContainText('k3v9q2x7');
    // The saved name is a hint here, so its row does not name it again.
    await expect(now).toContainText(`DuckDNS 이름(${DUCK})이 저장돼 있어요`);
    await expect(panel.getByTestId('access-state-duckdns')).toHaveText('');
    await expect(panel.getByTestId('access-state-direct')).toHaveText('사용 중');
    // 2. 폰·노트북 추가: the invitation for the outside address.
    const invite = panel.getByTestId('outside-device-invite');
    await expect(invite.getByTestId('device-code')).toHaveText(/^\d{4} \d{4}$/);
    await expect(invite).toContainText('폰 카메라로 QR을 찍거나');
    // 3. 다른 방법: three rows; the rare ways sit behind 더 보기.
    await expect(panel.getByTestId('access-card-lan')).toHaveCount(0);
    await expect(panel.getByTestId('access-more')).toContainText(
      '같은 와이파이, SSH, 임시 주소 외 3개',
    );
    await page.screenshot({ path: path.join(ARTIFACTS, 'desktop.png') });
    await panel.getByTestId('access-more').click();
    await expect(panel.getByTestId('access-card-lan')).toBeVisible();
    await expect(panel.getByTestId('access-card-local')).toBeVisible();
    // Same Wi-Fi asks before anything opens.
    await panel.getByTestId('access-card-lan').click();
    await panel.getByRole('button', { name: '같은 와이파이 — 이걸로 열기' }).click();
    await expect(page.getByTestId('access-lan-warning')).toBeVisible();
    await page.getByTestId('access-lan-warning').getByRole('button', { name: '취소' }).click();
    expect(posts).toHaveLength(0);
    await panel.getByTestId('access-back').click();

    // The hint's button switches with the saved name (no name or token typed): the server asks first.
    await now.getByRole('button', { name: 'DuckDNS로 바꾸기' }).click();
    const cut = page.getByTestId('access-cut');
    await expect(cut).toContainText('지금 이 연결(직접 열기)로 들어와 있어요');
    expect(posts[0]).toEqual({ choice: 'duckdns' });
    await page.screenshot({ path: path.join(ARTIFACTS, 'desktop-cut.png') });
    await cut.getByRole('button', { name: '그래도 바꾸기' }).click();
    // The DuckDNS page draws one bar while the switch runs.
    const run = panel.getByTestId('access-run-duckdns');
    await expect(run).toContainText('DuckDNS로 바꾸는 중');
    await expect(run).toContainText('1/2', { timeout: 10_000 });
    await expect(run).toContainText('인증서 받는 중');
    expect(posts[1]).toEqual({ choice: 'duckdns', confirmCut: true });
    await page.screenshot({ path: path.join(ARTIFACTS, 'desktop-running.png') });
    finish?.();
    await expect(run).toContainText('DuckDNS로 바꾸지 못했어요');
    await expect(run).toContainText('Let’s Encrypt could not reach this PC on port 443');
    await expect(run).toContainText('지금 주소(203.0.113.24)는 그대로 열려요');
    await expect(run.getByRole('button', { name: '다시 해 보기' })).toBeVisible();
    await page.screenshot({ path: path.join(ARTIFACTS, 'desktop-failed.png') });

    // 픽셀 감성: the same window through the style tokens.
    await page.evaluate(() => localStorage.setItem('agty.ui-theme', 'pixel'));
    await page.reload();
    await openAccess(page, false);
    await page.screenshot({ path: path.join(ARTIFACTS, 'desktop-pixel.png') });
  });
});

test.describe('phone', () => {
  test.use({ ...PHONE });

  test('on a phone the 접속 tab is about this phone, and a move without the key says what to do under its button @area:access', async ({
    page,
    standalone,
  }) => {
    expect(standalone.port).not.toBe(18240); // the fixture starts our own daemon and logs the page in
    const shots = path.join(__dirname, '../../../agent-tycoon/artifacts/t351');
    const here = new URL(page.url()).origin;
    // 1. Before the switch: this phone is open on the outside address itself (T-351 access-phone-now).
    const atHere = `${here}/k3v9q2x7/`;
    let scene: Record<string, unknown> = {
      ...ownerScene(),
      canonicalUrl: atHere,
      direct: { ...ownerScene().direct, url: atHere },
      remoteTest: { ...ownerScene().remoteTest, url: atHere },
    };
    await page.route(/\/api\/agty\/connector(\?access=1)?$/, (route) =>
      route.fulfill({ json: scene }),
    );
    await page.route(/\/api\/agty\/connector\/existing$/, (route) =>
      route.fulfill({ json: { found: [] } }),
    );
    let panel = await openPhoneAccess(page);
    const thisPhone = panel.getByTestId('access-this-phone');
    await expect(thisPhone).toHaveAttribute('data-state', 'outside');
    await expect(thisPhone).toContainText('이 폰은 바깥 주소로 열려 있어요');
    await expect(thisPhone.getByTestId('access-current')).toHaveText('직접 열기');
    await expect(thisPhone).toContainText('바깥 접속 확인됨 (08:10)');
    await expect(thisPhone).toContainText(`${here}/•••/`);
    await expect(thisPhone).not.toContainText('k3v9q2x7');
    await expect(thisPhone).toContainText('집 밖에서도 이 주소 그대로 열려요.');
    // The PC's 지금 card, its DuckDNS hint and the bottom add-device row are not on the phone.
    await expect(panel.getByTestId('access-one-click')).toHaveCount(0);
    await expect(panel.getByRole('button', { name: 'DuckDNS로 바꾸기' })).toHaveCount(0);
    await expect(page.getByTestId('add-device-option')).toHaveCount(0);
    // Changing the way is the PC's: the ways are folded behind 방법 보기, as T-342 drew them.
    const onPc = panel.getByTestId('access-on-pc');
    await expect(onPc).toContainText('접속 방식은 PC에서 바꿔요');
    await expect(onPc).toContainText('폰에서 바꾸면 이 폰의 연결이 끊길 수 있어요');
    await expect(onPc.getByTestId('access-ways-open')).toContainText(
      '방법 보기DuckDNS, Tailscale, 직접 열기 외 6개',
    );
    await expect(panel.getByTestId('access-card-duckdns')).toHaveCount(0);
    // The QR and the 8-digit code are folded behind 다른 기기 추가.
    await expect(panel.getByTestId('outside-device-invite')).toHaveCount(0);
    await expect(panel.getByTestId('access-add-device')).toContainText(
      '이 폰에 QR과 8자리 코드를 띄워요',
    );
    await page.screenshot({ path: path.join(shots, 'phone-now.png') });
    await panel.getByTestId('access-ways-open').click();
    await expect(panel.getByTestId('access-card-duckdns')).toBeVisible();
    await expect(panel.getByTestId('access-state-direct')).toHaveText('사용 중');
    await panel.getByTestId('access-add-device-open').click();
    await expect(panel.getByTestId('outside-device-invite').getByTestId('device-code')).toHaveText(
      /^\d{4} \d{4}$/,
    );

    // 2. The PC moved to DuckDNS; this phone, opened on another address, holds no device key here.
    const duck = `https://${DUCK}/k3v9q2x7`;
    scene = {
      ...ownerScene(),
      canonicalUrl: duck,
      direct: { ...ownerScene().direct, url: duck, name: DUCK },
      remoteTest: { ok: true, checkedAt: new Date().setHours(8, 14, 0, 0), url: duck, steps: [] },
    };
    await page.route(/\/api\/auth\/me$/, async (route) => {
      const real = (await (await route.fetch()).json()) as Record<string, unknown>;
      route.fulfill({
        json: {
          ...real,
          moveTo: duck,
          deviceId: 'a-key-this-browser-lost',
          keyStepUp: true,
          passkeyHere: false,
        },
      });
    });
    const moves: string[] = [];
    await page.route(/\/api\/auth\/move-code$/, (route) => {
      moves.push(route.request().method());
      return route.fulfill({ status: 403, json: { error: 'stepup' } });
    });
    await page.reload();
    panel = await openPhoneAccess(page);
    await expect(thisPhone).toHaveAttribute('data-state', 'moved');
    await expect(thisPhone).toContainText('사무실 주소가 바뀌었어요');
    await expect(thisPhone).toContainText(`이 폰은 옛 주소(${new URL(here).host})로 열려 있어요`);
    await expect(thisPhone).toContainText('새 주소DuckDNS·바깥 접속 확인됨 (08:14)');
    await expect(thisPhone).toContainText(`https://${DUCK}/•••/`);
    await expect(thisPhone).not.toContainText('k3v9q2x7');
    const moveButton = thisPhone.getByRole('button', { name: '이 폰을 새 주소로 옮기기' });
    expect((await moveButton.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    const fallback = thisPhone.getByTestId('access-move-fallback');
    await expect(fallback).toHaveText(
      '안 되면 PC의 접속 방식 창에서 QR을 이 폰 카메라로 찍으세요.',
    );
    await expectRightUnder(moveButton, fallback);
    await page.screenshot({ path: path.join(shots, 'phone-move.png') });

    // 3. The move asks for the step-up; this browser has no key: the failure sits under the button.
    await moveButton.click();
    const failed = thisPhone.getByTestId('access-move-failed');
    await expect(failed).toBeVisible({ timeout: 15_000 });
    expect(moves).toEqual(['POST']);
    await expectRightUnder(moveButton, failed);
    await expect(failed).toContainText('이 폰은 옮기지 못했어요');
    await expect(failed).toContainText(
      '옮기려면 이 폰을 확인하는 열쇠가 필요한데, 이 브라우저에는 없어요',
    );
    await expect(failed).toContainText('PC에서 설정 → 접속 → 접속 방식을 열어요');
    await expect(failed).toContainText(
      'PC 화면의 QR을 이 폰 카메라로 찍어요. 새 주소로 바로 로그인돼요.',
    );
    await expect(failed).toContainText(
      '카메라가 안 되면 새 주소를 열고 PC에 보이는 8자리 코드를 넣으세요.',
    );
    await expect(failed.getByRole('button', { name: '새 주소 열기' })).toBeVisible();
    // No advice to log out (stepup.lostKey stays for every other step-up), and the fallback line made way.
    await expect(panel).not.toContainText('로그아웃');
    await expect(panel.getByTestId('security-relogin')).toHaveCount(0);
    await expect(fallback).toHaveCount(0);
    await expect(moveButton).toBeDisabled();
    await page.screenshot({ path: path.join(shots, 'phone-move-failed.png') });
  });
});

/** 설정 → 접속 on the phone: the tab holds the page itself, 이 폰 first. */
async function openPhoneAccess(page: Page) {
  await topBarButton(page, '설정', 30_000);
  await page.getByRole('tab', { name: '접속', exact: true }).click();
  const panel = page.getByTestId('access-panel');
  await expect(panel.getByRole('heading', { name: '이 폰', exact: true })).toBeVisible({
    timeout: 15_000,
  });
  return panel;
}

/** `below` starts right under `above` (the failure and the fallback line belong to the button). */
async function expectRightUnder(above: Locator, below: Locator) {
  const a = (await above.boundingBox())!;
  const b = (await below.boundingBox())!;
  expect(b.y).toBeGreaterThanOrEqual(a.y + a.height);
  expect(b.y - (a.y + a.height)).toBeLessThanOrEqual(24);
}

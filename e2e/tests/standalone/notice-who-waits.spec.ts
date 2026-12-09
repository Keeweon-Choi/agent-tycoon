/**
 * T-242: the 알림 window answers "who waits for me". Two people wait (a permission and a question): the window
 * shows both and the bell says 2; 허용 reaches the fake Claude as one allow (a press right after the window shows
 * answers nothing, a double press answers once), the quiet line shows and the counts drop; a reply arrives as the
 * owner's message; nobody waits: the empty card and the bell's words. Five people: one open, the others folded
 * without buttons; a pressed folded row opens in place, an answer brings the top one back. Pictures (desktop,
 * pixel style, phone) go to agent-tycoon/artifacts/t242/. One agent with two requests at once: 외 1건, and a double
 * press on the messenger's card answers the first only (the daemon shows no card for a moment after an answer).
 * T-252: a press on the question's bubble opens the messenger on that conversation at the message that holds the
 * question (marked, in view), answers nothing, and the one-line reply still answers afterwards (desktop, pixel
 * style and phone; pictures in agent-tycoon/artifacts/t252/).
 * T-274: the chip of the question tag inside the waiting-question quest card goes to the message that first asked,
 * out of view behind other messages (desktop at 125 %; on a phone the card folds first; agent-tycoon/artifacts/t274/).
 */
import type { Locator, Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';

import { expect, PHONE, test } from '../../fixtures/standalone';
import { permissionRequest } from '../../helpers/hooks';
import { openConversation, sendMessage } from '../../helpers/messenger';
import { claudeScenario } from '../../helpers/mock-claude';
import { ringOf } from '../../helpers/office';
import {
  buildAssistantTextRecord,
  buildAssistantToolUseRecord,
  buildTurnDurationRecord,
  buildUserToolResultRecord,
} from '../../helpers/team';

const ARTIFACTS = path.join(__dirname, '../../../agent-tycoon/artifacts/t242');
const ARTIFACTS_252 = path.join(__dirname, '../../../agent-tycoon/artifacts/t252');
const PUSH = { command: 'git push origin main', description: '원격에 올리기' };
const QUESTION = '로그인 화면 버튼 두 개를 다듬었어요. 새 버튼 색은 지금처럼 보라로 둘까요, 브랜드 파랑으로 바꿀까요?';
const REPLY = '브랜드 파랑으로 바꿔 주세요';
const DESKTOP = { width: 1600, height: 1000 };
const ANSWER_TWO = '네, 맞춰 주세요';

/** An agent that asks to run `cmd` when a prompt says 올려, and says what it was told after. */
const asksPermission = (name: string, cmd: string) =>
  claudeScenario(`${name} asks`)
    .forAgent(name)
    .onPrompt('올려')
    .at(300)
    .appendJsonl(buildAssistantToolUseRecord(`tu-${name}`, 'Bash', { command: cmd }))
    .at(400)
    .emitHook(permissionRequest('{{sessionId}}', 'Bash', { command: cmd })) // waits for 허용 / 거부
    .at(600)
    .appendJsonl(buildUserToolResultRecord(`tu-${name}`, '{{permission}}'))
    .at(700)
    .appendJsonl(buildAssistantTextRecord(`권한 결과: {{permission}}`))
    .at(800)
    .appendJsonl(buildTurnDurationRecord())
    .build();

/** T-242: an agent that asks two permissions at once (parallel tool calls) when a prompt says 올려:
 *  `first` does not hold the turn, `second` does; it says the second answer after. */
const asksTwice = (name: string, first: string, second: string) =>
  claudeScenario(`${name} asks twice`)
    .forAgent(name)
    .onPrompt('올려')
    .at(300)
    .appendJsonl(buildAssistantToolUseRecord(`tu-${name}-1`, 'Bash', { command: first }))
    .at(350)
    .emitHook(permissionRequest('{{sessionId}}', 'Bash', { command: first }), { noWait: true })
    .at(400)
    .appendJsonl(buildAssistantToolUseRecord(`tu-${name}-2`, 'Bash', { command: second }))
    .at(450)
    .emitHook(permissionRequest('{{sessionId}}', 'Bash', { command: second })) // waits for 허용 / 거부
    .at(600)
    .appendJsonl(buildUserToolResultRecord(`tu-${name}-2`, '{{permission}}'))
    .at(700)
    .appendJsonl(buildAssistantTextRecord(`권한 결과: {{permission}}`))
    .at(800)
    .appendJsonl(buildTurnDurationRecord())
    .build();

/** The fake's answers so far: one line per permission request it got an answer to. */
const answersLogged = (tmpHome: string): string[] => {
  try {
    return fs
      .readFileSync(path.join(tmpHome, '.claude-mock', 'actions.log'), 'utf8')
      .split('\n')
      .filter((l) => / permission (allow|deny) /.test(l));
  } catch {
    return [];
  }
};

const bell = (page: Page) => page.locator('[data-testid="cc-seg-notices"]').first();
const panel = (page: Page) => page.getByTestId('notice-panel');
/** A picture, with the pointer moved off the window (a hover would recolour the bell). */
async function shot(target: Page | Locator, name: string, dir = ARTIFACTS): Promise<void> {
  await ('mouse' in target ? target : target.page()).mouse.move(1, 1);
  await target.screenshot({ path: path.join(dir, `${name}.png`) });
}

/** Opens the 알림 window (the bell) unless it shows. */
async function openWindow(page: Page): Promise<Locator> {
  // After a reload the bell may take a click before React holds it, or the
  // window may come back open on its own: retry until it shows.
  await expect(async () => {
    if (!(await panel(page).isVisible())) await bell(page).click();
    await expect(panel(page)).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
  return panel(page);
}

/** The once-per-version "updated" toast lies over the phone's head: close it (it stays closed). */
async function closeUpdateToast(page: Page): Promise<void> {
  const toast = page.getByTestId('update-notice');
  if (await toast.isVisible()) await toast.getByRole('button').first().click();
  await expect(toast).toHaveCount(0);
}

async function idle(page: Page, names: string[]): Promise<void> {
  for (const name of names)
    await expect(await ringOf(page, name)).toHaveAttribute('data-ring', 'idle', { timeout: 60_000 });
}

test.describe('two people wait', () => {
  test.use({
    viewport: DESKTOP,
    standaloneOptions: {
      agents: [{ name: 'alpha' }, { name: 'beta' }],
      scenarios: [
        asksPermission('alpha', PUSH.command),
        claudeScenario('beta asks')
          .forAgent('beta')
          .onPrompt('버튼')
          .at(300)
          .appendJsonl(buildAssistantTextRecord(QUESTION))
          .at(400)
          .appendJsonl(buildTurnDurationRecord())
          .onPrompt('파랑')
          .at(300)
          .appendJsonl(buildAssistantTextRecord('파랑으로 바꿨어요.'))
          .at(400)
          .appendJsonl(buildTurnDurationRecord())
          .build(),
      ],
    },
  });

  test('the window shows who waits, answers once and folds each answer to a quiet line @area:messenger', async ({
    page,
    standalone,
  }) => {
    expect(standalone.port).not.toBe(18240);
    await idle(page, ['alpha', 'beta']);
    await page.waitForTimeout(4_000); // past RESYNC_QUIET_MS: what comes next is news
    // Two jobs end in alpha's folder, one fails: the bottom line counts them (the mockups show it).
    for (const cmd of ['echo ok', 'echo hello; exit 3']) {
      const job = await standalone.agty(['job', cmd], { cwd: standalone.agentFolder('alpha') });
      expect(job.code, job.stderr).toBe(0);
    }
    await sendMessage(page, 'alpha', '원격에 올려 줘');
    await sendMessage(page, 'beta', '버튼 색 정해 줘');
    await expect(await ringOf(page, 'alpha')).toHaveAttribute('data-ring', 'permission', { timeout: 30_000 });
    await page.locator('[data-hud-id="icon:home"] button').click(); // back to the office

    // ── both wait: the bell says 2 and names the first (a permission) ──
    await expect(page.getByTestId('cc-bell-count')).toHaveText('2', { timeout: 30_000 });
    await expect(page.getByTestId('cc-bell-words').first()).toHaveText('alpha 허락을 기다려요');
    const win = await openWindow(page);
    await expect(win.getByTestId('notice-who-count')).toHaveText('2명이 기다려요');
    const rows = win.getByTestId('notice-who-open-row');
    await expect(rows).toHaveCount(2);
    // Permissions first: alpha, then beta's question with its words and a reply field.
    await expect(rows.nth(0)).toContainText('alpha');
    await expect(rows.nth(0)).toContainText('허락을 기다려요');
    await expect(rows.nth(0).getByTestId('notice-who-call')).toContainText(PUSH.command);
    await expect(rows.nth(1)).toContainText('beta');
    await expect(rows.nth(1).getByTestId('notice-who-question')).toContainText('브랜드 파랑으로 바꿀까요?');
    await expect(rows.nth(1).getByTestId('notice-who-send')).toBeDisabled(); // nothing typed
    const ended = win.getByTestId('notice-who-ended');
    await expect(ended).toContainText(/끝난 작업\s*2/, { timeout: 15_000 });
    await expect(ended).toContainText(/실패\s*1\s*echo 작업/); // a job is named by its first word
    await page.waitForTimeout(500);
    await shot(page.getByTestId('control-center'), 'desktop-two');

    // ── the pixel style, from the same tokens ──
    await page.evaluate(() => localStorage.setItem('agty.ui-theme', 'pixel'));
    await page.reload();
    await openWindow(page);
    await expect(page.getByTestId('notice-who-open-row')).toHaveCount(2, { timeout: 30_000 });
    await page.waitForTimeout(500);
    await shot(page.getByTestId('control-center'), 'desktop-pixel');
    await page.evaluate(() => localStorage.setItem('agty.ui-theme', 'modern'));

    // ── the phone: the same window as the 알림 page ──
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await page.locator('[data-dock="notices"]').click();
    await expect(page.getByTestId('notice-who-open-row')).toHaveCount(2, { timeout: 30_000 });
    await expect(page.getByTestId('notice-waiting')).toHaveText('2');
    await closeUpdateToast(page);
    await page.waitForTimeout(500);
    await shot(page, 'phone-two');
    await page.setViewportSize(DESKTOP);
    await page.reload();
    // The bottom line read (it opens the 현황판): the empty card later has none, as its mockup.
    await (await openWindow(page)).getByTestId('notice-who-ended').click();
    await page.locator('[data-hud-id="icon:home"] button').click();

    // ── a press right after the window shows answers nothing (the guard); the next one, once ──
    await openWindow(page); // the open state is remembered: close it, then open it fresh
    await bell(page).click();
    await expect(panel(page)).toHaveCount(0);
    await bell(page).click();
    const allow = panel(page).getByTestId('notice-who-open-row').first().getByTestId('notice-who-allow');
    await allow.click();
    await page.waitForTimeout(1_000);
    await expect(panel(page).getByTestId('notice-who-done')).toHaveCount(0);
    await expect(panel(page).getByTestId('notice-who-count')).toHaveText('2명이 기다려요');
    // A double press: the first answers, the second finds the button busy or gone.
    await allow.dblclick();
    const done = panel(page).getByTestId('notice-who-done');
    await expect(done).toContainText('alpha · 허용했어요', { timeout: 15_000 });
    await expect(panel(page).getByTestId('notice-who-count')).toHaveText('1명이 기다려요');
    await expect(page.getByTestId('cc-bell-count')).toHaveText('1');
    await shot(page.getByTestId('control-center'), 'desktop-answered');
    await expect(done).toHaveCount(0, { timeout: 5_000 }); // 1.5 s, then it leaves

    // ── beta's reply goes as the owner's message ──
    const field = panel(page).getByTestId('notice-who-reply');
    await field.fill(REPLY);
    await panel(page).getByTestId('notice-who-send').click();
    await expect(panel(page).getByTestId('notice-who-done')).toContainText('beta · 답을 보냈어요', { timeout: 15_000 });

    // ── nobody waits: the empty card, the bell's words ──
    await expect(panel(page).getByTestId('notice-who-empty')).toHaveText('기다리는 사람이 없어요', { timeout: 10_000 });
    await expect(page.getByTestId('cc-bell-count')).toHaveCount(0);
    await expect(page.getByTestId('cc-bell-words').first()).toHaveText('기다리는 사람이 없어요');
    await shot(page.getByTestId('control-center'), 'desktop-empty');

    // What reached the fake Claude: one allow, and the reply as the owner's message.
    const alpha = await openConversation(page, 'alpha');
    await expect(alpha.getByText('권한 결과: allow').first()).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(1_000);
    await expect(alpha.getByText('권한 결과: deny')).toHaveCount(0);
    await expect(alpha.getByTestId('quest-record')).toHaveCount(1);
    const beta = await openConversation(page, 'beta');
    await expect(beta.getByText(REPLY).first()).toBeVisible({ timeout: 30_000 });
    await expect(beta.getByText('파랑으로 바꿨어요.').first()).toBeVisible({ timeout: 30_000 });
  });
});

const FIVE = ['alpha', 'beta', 'gamma', 'delta', 'epsilon'];
const COMMANDS = ['git push origin main', 'npm publish', 'rm -rf dist', 'npm run deploy', 'docker compose up -d'];

test.describe('five people wait', () => {
  test.use({
    viewport: { width: 1280, height: 600 },
    standaloneOptions: {
      agents: FIVE.map((name) => ({ name })),
      // alpha asks two at once: 외 1건 in its open part, and in its folded row once another is picked.
      scenarios: FIVE.map((name, i) => (i ? asksPermission(name, COMMANDS[i]) : asksTwice(name, COMMANDS[i], 'git push --tags'))),
    },
  });

  test('one person is open, the rest are folded; a pick opens in place and an answer brings the top back @area:messenger', async ({
    page,
    standalone,
  }) => {
    test.setTimeout(240_000);
    expect(standalone.port).not.toBe(18240);
    await idle(page, FIVE);
    await page.waitForTimeout(4_000);
    // One after another: the first asked waits longest, so it is on top.
    for (const name of FIVE) {
      await sendMessage(page, name, '원격에 올려 줘');
      await expect(await ringOf(page, name)).toHaveAttribute('data-ring', 'permission', { timeout: 30_000 });
    }
    await page.locator('[data-hud-id="icon:home"] button').click();
    await expect(page.getByTestId('cc-bell-count')).toHaveText('5', { timeout: 30_000 });
    const win = await openWindow(page);
    await expect(win.getByTestId('notice-who-count')).toHaveText('5명이 기다려요');
    const open = win.getByTestId('notice-who-open-row');
    const folded = win.getByTestId('notice-who-folded');
    await expect(open).toHaveCount(1);
    await expect(open).toContainText('alpha');
    await expect(open).toContainText('외 1건');
    await expect(folded).toHaveCount(4);
    await expect(folded.nth(0)).toContainText('beta');
    await expect(folded.nth(0)).toContainText('npm publish');
    // Folded rows have no answer buttons: the window holds one 허용 and one 거부.
    await expect(win.getByTestId('notice-who-allow')).toHaveCount(1);
    await expect(win.getByTestId('notice-who-deny')).toHaveCount(1);
    await expect(win.locator('.nw-fade')).toBeVisible(); // more below: the 44 px fade
    await page.waitForTimeout(500);
    await shot(page.getByTestId('control-center'), 'desktop-many');

    // A pick opens that row in place; the top one folds.
    await folded.filter({ hasText: 'delta' }).click();
    await expect(open).toHaveCount(1);
    await expect(open).toContainText('delta');
    await expect(folded.filter({ hasText: 'alpha' })).toHaveCount(1);
    await expect(folded.filter({ hasText: 'alpha' })).toContainText('외 1건');
    await page.waitForTimeout(900); // past the guard
    await shot(page.getByTestId('control-center'), 'desktop-picked');
    await open.getByTestId('notice-who-allow').click();
    await expect(win.getByTestId('notice-who-done')).toContainText('delta · 허용했어요', { timeout: 15_000 });
    await expect(win.getByTestId('notice-who-count')).toHaveText('4명이 기다려요');
    // After the quiet line the top one is open again (and the list is at its top).
    await expect(win.getByTestId('notice-who-done')).toHaveCount(0, { timeout: 5_000 });
    await expect(open).toContainText('alpha');
    await expect(folded).toHaveCount(3);

    // The phone: the same rules, the list scrolls.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await page.locator('[data-dock="notices"]').click();
    await expect(page.getByTestId('notice-who-folded')).toHaveCount(3, { timeout: 30_000 });
    await expect(page.getByTestId('notice-waiting')).toHaveText('4');
    await closeUpdateToast(page);
    await page.waitForTimeout(500);
    await shot(page, 'phone-many');
  });
});

test.describe('one agent asks twice', () => {
  test.use({
    viewport: DESKTOP,
    standaloneOptions: { agents: [{ name: 'alpha' }], scenarios: [asksTwice('alpha', 'git push origin main', 'npm publish')] },
  });

  test("a double press on the messenger's card answers the first request only; the second shows after the gap @area:messenger", async ({
    page,
    standalone,
  }) => {
    expect(standalone.port).not.toBe(18240);
    await idle(page, ['alpha']);
    await page.waitForTimeout(4_000);
    await sendMessage(page, 'alpha', '원격에 올려 줘');
    await expect(await ringOf(page, 'alpha')).toHaveAttribute('data-ring', 'permission', { timeout: 30_000 });
    // The 알림 window: one person, its first request, 외 1건 behind it.
    await page.locator('[data-hud-id="icon:home"] button').click();
    const win = await openWindow(page);
    await expect(win.getByTestId('notice-who-count')).toHaveText('1명이 기다려요', { timeout: 15_000 });
    await expect(win.getByTestId('notice-who-call')).toContainText('git push origin main');
    await expect(win.getByTestId('notice-who-open-row')).toContainText('외 1건');
    await bell(page).click();

    // The messenger's card (no guard of its own): two presses on 허용, paced as a person's double press.
    // Not dblclick(): it lands both within milliseconds, while the first answer is on its way, and the
    // messenger's one-answer-at-a-time rule swallows the second whatever the daemon does. 300 ms later the
    // first answer is done; only the daemon's gap keeps the second request's 허용 from being under the pointer.
    const conv = await openConversation(page, 'alpha');
    const card = conv.getByTestId('permission-card');
    await expect(card.getByTestId('permission-call')).toContainText('git push origin main', { timeout: 15_000 });
    const box = (await card.getByRole('button', { name: '허용', exact: true }).boundingBox())!;
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    await page.mouse.click(x, y);
    await page.waitForTimeout(300);
    await page.mouse.click(x, y); // the same spot, not a locator: the button there is gone, which is the point
    // The fake heard one answer, for the first request; the second still waits.
    await expect.poll(() => answersLogged(standalone.tmpHome).length, { timeout: 15_000 }).toBe(1);
    expect(answersLogged(standalone.tmpHome)[0]).toContain('permission allow');
    expect(answersLogged(standalone.tmpHome)[0]).toContain('git push origin main');
    await page.waitForTimeout(500);
    expect(answersLogged(standalone.tmpHome)).toHaveLength(1);
    // After the gap the second is the card, and is answered on its own.
    await expect(card.getByTestId('permission-call')).toContainText('npm publish', { timeout: 15_000 });
    await card.getByRole('button', { name: '거부', exact: true }).click();
    await expect.poll(() => answersLogged(standalone.tmpHome).length, { timeout: 15_000 }).toBe(2);
    expect(answersLogged(standalone.tmpHome)[1]).toContain('permission deny');
    expect(answersLogged(standalone.tmpHome)[1]).toContain('npm publish');
    await expect(conv.getByText('권한 결과: deny').first()).toBeVisible({ timeout: 30_000 });
  });
});

test.describe('a press on the words of a request', () => {
  test.use({
    viewport: DESKTOP,
    standaloneOptions: {
      agents: [{ name: 'alpha' }],
      scenarios: [
        claudeScenario('alpha history then asks')
          .forAgent('alpha')
          .onPrompt('정리')
          .at(300)
          .appendJsonl(buildAssistantTextRecord('로그인 화면의 위쪽 여백을 정리했어요.'))
          .at(400)
          .appendJsonl(buildAssistantTextRecord('입력칸 두 개의 높이도 맞췄어요.'))
          .at(500)
          .appendJsonl(buildTurnDurationRecord())
          .onPrompt('버튼')
          .at(300)
          .appendJsonl(buildAssistantTextRecord(QUESTION))
          .at(400)
          .appendJsonl(buildTurnDurationRecord())
          .onPrompt('파랑') // the first answer: alpha asks once more
          .at(300)
          .appendJsonl(buildAssistantTextRecord('좋아요. 다른 화면의 버튼도 같은 파랑으로 맞출까요?'))
          .at(400)
          .appendJsonl(buildTurnDurationRecord())
          .build(),
      ],
    },
  });

  test('opens the conversation at the message that holds the question, answers nothing, and the reply still answers @area:messenger', async ({
    page,
    standalone,
  }) => {
    test.setTimeout(240_000);
    expect(standalone.port).not.toBe(18240);
    await idle(page, ['alpha']);
    await page.waitForTimeout(4_000);
    const conv = await sendMessage(page, 'alpha', '정리해 줘');
    await expect(conv.getByText('입력칸 두 개의 높이도 맞췄어요.').first()).toBeVisible({ timeout: 30_000 });
    await idle(page, ['alpha']);
    await sendMessage(page, 'alpha', '버튼 색 정해 줘');
    await expect(conv.getByText('브랜드 파랑으로 바꿀까요?').first()).toBeVisible({ timeout: 30_000 });
    const rowCount = () => conv.locator('[data-chat-id]').count();
    const before = await rowCount();
    await page.locator('[data-hud-id="icon:home"] button').click();
    await expect(page.getByTestId('cc-bell-count')).toHaveText('1', { timeout: 30_000 });

    // The words are one button with the quiet label that says so (no hover needed).
    const win = await openWindow(page);
    const bubble = win.getByTestId('notice-who-question');
    await expect(bubble).toHaveJSProperty('tagName', 'BUTTON');
    await expect(bubble.locator('.nw-go-label')).toHaveText('대화에서 보기');
    await expect(bubble).toHaveCSS('cursor', 'pointer');
    await page.waitForTimeout(500);
    await shot(page.getByTestId('control-center'), 'desktop-modern', ARTIFACTS_252);

    // ── the pixel style, from the same tokens ──
    await page.evaluate(() => localStorage.setItem('agty.ui-theme', 'pixel'));
    await page.reload();
    await expect((await openWindow(page)).getByTestId('notice-who-question')).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(500);
    await shot(page.getByTestId('control-center'), 'desktop-pixel', ARTIFACTS_252);
    await page.evaluate(() => localStorage.setItem('agty.ui-theme', 'modern'));

    // ── the press on the desktop: that message is marked and in view; nothing was answered ──
    const again = await openWindow(page);
    await page.waitForTimeout(900); // past the guard: even then a press on the words answers nothing
    await again.getByTestId('notice-who-question').click();
    const messenger = page.getByRole('region', { name: '메신저', exact: true });
    const opened = messenger.getByRole('region', { name: 'alpha 대화' });
    const marked = opened.locator('[data-chat-id][data-focused="true"]');
    await expect(marked).toContainText('브랜드 파랑으로 바꿀까요?', { timeout: 15_000 });
    await expect(marked).toBeInViewport();
    await expect(opened.getByTestId('question-card')).not.toHaveAttribute('data-folded', 'true'); // the desktop's card stays open
    await expect(opened.getByTestId('question-request')).toBeVisible();
    await shot(page, 'desktop-conversation', ARTIFACTS_252);
    await expect(page.getByTestId('cc-bell-count')).toHaveText('1'); // the request still waits
    expect(await opened.locator('[data-chat-id]').count()).toBe(before); // no new message of the owner's
    await expect(opened.getByText(REPLY)).toHaveCount(0);

    // ── the one-line reply still answers afterwards ──
    const win2 = await openWindow(page);
    await page.waitForTimeout(900); // past the answer guard of the freshly shown request
    await win2.getByTestId('notice-who-reply').fill(REPLY);
    await win2.getByTestId('notice-who-send').click();
    await expect(win2.getByTestId('notice-who-done')).toContainText('alpha · 답을 보냈어요', { timeout: 15_000 });
    await expect(opened.getByText(REPLY).first()).toBeVisible({ timeout: 30_000 });

    // ── the phone: the reply made alpha ask again (a new question); the label fits, nothing scrolls sideways ──
    await expect(win2.getByTestId('notice-who-question')).toContainText('같은 파랑으로 맞출까요?', { timeout: 30_000 });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await page.locator('[data-dock="notices"]').click();
    const phoneBubble = page.getByTestId('notice-who-question');
    await expect(phoneBubble).toContainText('같은 파랑으로 맞출까요?', { timeout: 30_000 });
    await closeUpdateToast(page);
    const fits = await phoneBubble.evaluate((el) => {
      const box = el.getBoundingClientRect();
      const label = el.querySelector('.nw-go-label')!.getBoundingClientRect();
      const root = document.documentElement;
      return {
        inside: label.left >= box.left && label.right <= box.right && label.bottom <= box.bottom,
        sideways: root.scrollWidth > root.clientWidth,
      };
    });
    expect(fits).toEqual({ inside: true, sideways: false });
    await page.waitForTimeout(500);
    await shot(page, 'phone-notice', ARTIFACTS_252);

    // The press: the question's card folds to its head line so the conversation shows; its message is wholly in view.
    await phoneBubble.click();
    const phoneConv = page.getByRole('region', { name: 'alpha 대화' });
    const phoneMarked = phoneConv.locator('[data-chat-id][data-focused="true"]');
    await expect(phoneMarked).toContainText('같은 파랑으로 맞출까요?', { timeout: 15_000 });
    const card = phoneConv.getByTestId('question-card');
    await expect(card).toHaveAttribute('data-folded', 'true');
    await expect(card.getByTestId('quest-fold')).toHaveText('펼치기');
    await expect(card.getByTestId('question-request')).toHaveCount(0);
    await expect
      .poll(async () => {
        const top = (await phoneMarked.boundingBox())!;
        const head = (await phoneConv.locator('header').first().boundingBox())!;
        const foot = (await phoneConv.locator('footer').boundingBox())!;
        return top.y >= head.y + head.height - 1 && top.y + top.height <= foot.y + 1;
      })
      .toBe(true);
    await shot(page, 'phone-conversation', ARTIFACTS_252);
    // 펼치기 opens it again and it stays as the owner left it; folded again, the composer still answers.
    await card.getByTestId('quest-fold').click();
    await expect(card.getByTestId('question-request')).toBeVisible();
    await card.getByTestId('quest-fold').click();
    await expect(card.getByTestId('question-request')).toHaveCount(0);
    const box = phoneConv.getByRole('textbox', { name: '보낼 글' });
    await box.fill(ANSWER_TWO);
    await phoneConv.getByRole('button', { name: '보내기', exact: true }).click();
    await expect(phoneConv.getByText(ANSWER_TWO).first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('cc-bell-count')).toHaveCount(0, { timeout: 30_000 });
  });
});

// ── T-274: the quest card's tag chip goes to the original question ──
const ARTIFACTS_274 = path.join(__dirname, '../../../agent-tycoon/artifacts/t274');
const TAG = '\u27e8q:button-color\u27e9';
const FIRST_MARK = 'FIRSTMSG';
/** A long first message: it ends the turn on a tagged question. */
const FIRST_ASK = [
  `${FIRST_MARK} 로그인 화면을 손봤어요.`,
  '버튼 두 개의 높이와 모서리를 맞췄어요.',
  '입력칸 두 개의 간격도 같게 맞췄어요.',
  '안내 문구의 줄 간격을 한 칸 줄였어요.',
  `새 버튼 색은 지금처럼 보라로 둘까요? ${TAG}`,
].join('\n\n');
const FILLERS = [1, 2, 3, 4, 5, 6].map((n) => ({
  prompt: `채움${n}`,
  reply: [
    `채움답${n} 첫 문단이에요.`,
    '둘째 문단은 조금 더 길게 적어서 줄이 넘어가도록 해요.',
    '셋째 문단으로 마무리해요.',
  ].join('\n\n'),
}));
const ASK_AGAIN = `버튼 색은 보라로 둘까요? ${TAG}`;

const repeatsTheQuestion = claudeScenario('alpha repeats a tagged question')
  .forAgent('alpha')
  .onPrompt('질문시작')
  .at(300)
  .appendJsonl(buildAssistantTextRecord(FIRST_ASK))
  .at(400)
  .appendJsonl(buildTurnDurationRecord());
for (const { prompt, reply } of FILLERS)
  repeatsTheQuestion
    .onPrompt(prompt)
    .at(300)
    .appendJsonl(buildAssistantTextRecord(reply))
    .at(400)
    .appendJsonl(buildTurnDurationRecord());
repeatsTheQuestion
  .onPrompt('다시물어')
  .at(300)
  .appendJsonl(buildAssistantTextRecord(ASK_AGAIN))
  .at(400)
  .appendJsonl(buildTurnDurationRecord());
const CARD_OPTIONS = { agents: [{ name: 'alpha' }], scenarios: [repeatsTheQuestion.build()] };

/** The first message is seen, not only laid out: the element at the centre of its marked words is in its row
 *  (the row's own top edge can lie under the conversation's head while its words are in view). */
const firstRowSeen = (page: Page) =>
  page.evaluate((mark) => {
    const row = Array.from(document.querySelectorAll<HTMLElement>('[data-chat-id]')).find((n) =>
      n.textContent?.includes(mark),
    );
    if (!row) return false;
    const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.textContent?.indexOf(mark) ?? -1;
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + mark.length);
      const r = range.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return !!hit && row.contains(hit);
    }
    return false;
  }, FIRST_MARK);

async function cardChipGoesToTheFirstQuestion(
  page: Page,
  standalone: { port: number },
  phone: boolean,
) {
  test.setTimeout(240_000);
  expect(standalone.port).not.toBe(18240);
  await idle(page, ['alpha']);
  if (phone) await closeUpdateToast(page);
  await page.waitForTimeout(4_000);
  const conv = await sendMessage(page, 'alpha', '질문시작');
  await expect(conv.getByText(FIRST_MARK).first()).toBeVisible({ timeout: 30_000 });
  await expect(await ringOf(page, 'alpha')).toHaveAttribute('data-ring', 'waiting', {
    timeout: 30_000,
  }); // the tagged question waits
  for (const { prompt, reply } of FILLERS) {
    await sendMessage(page, 'alpha', prompt);
    await expect(conv.getByText(reply.split(' ')[0]).first()).toBeAttached({ timeout: 30_000 });
    await idle(page, ['alpha']);
  }
  await sendMessage(page, 'alpha', '다시물어');
  const card = conv.getByTestId('question-card');
  await expect(card.getByTestId('question-request')).toContainText('버튼 색은 보라로 둘까요?', {
    timeout: 30_000,
  });
  // The card shows the one line with the chip, and no raw tag; the first message lies out of view above.
  await expect(card.getByTestId('question-tag')).toHaveCount(1);
  await expect(card.getByTestId('question-request')).not.toContainText('\u27e8q:');
  expect(await firstRowSeen(page)).toBe(false);

  const chip = card.getByTestId('question-tag');
  // The typewriter is done (no 넘기기 left, the last bubble has its chip).
  await expect(conv.getByRole('button', { name: '넘기기' })).toHaveCount(0, { timeout: 15_000 });
  await expect(conv.locator('[data-chat-id]').last().getByTestId('question-tag')).toBeAttached({ timeout: 15_000 });
  await page.waitForTimeout(600);
  await shot(conv, phone ? 'phone' : 'desktop-125', ARTIFACTS_274); // the card with its chip, before the press
  await (phone ? chip.tap() : chip.click());
  await expect.poll(() => firstRowSeen(page), { timeout: 15_000 }).toBe(true);
  if (phone) await expect(card).toHaveAttribute('data-folded', 'true');
  else await expect(card).not.toHaveAttribute('data-folded', 'true');
  await page.waitForTimeout(600); // the row's flash is over
  await shot(conv, phone ? 'phone-after-press' : 'desktop-after-press', ARTIFACTS_274);
}

test.describe('the quest card names its original question (desktop at 125 %)', () => {
  test.use({
    viewport: { width: 1536, height: 864 },
    deviceScaleFactor: 1.25,
    standaloneOptions: CARD_OPTIONS,
  });
  test('a press on the chip in the waiting-question card goes to the message that first asked @area:messenger', async ({
    page,
    standalone,
  }) => cardChipGoesToTheFirstQuestion(page, standalone, false));
});

test.describe('the quest card names its original question (phone)', () => {
  test.use({ ...PHONE, standaloneOptions: CARD_OPTIONS });
  test('a tap on the chip in the waiting-question card folds it and goes to the message that first asked @area:messenger', async ({
    page,
    standalone,
  }) => cardChipGoesToTheFirstQuestion(page, standalone, true));
});

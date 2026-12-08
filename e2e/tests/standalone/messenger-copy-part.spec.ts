/**
 * T-247: on a phone a Lead's reply cannot be selected (a hold opens the app's own sheet), so the sheet has 부분 복사:
 * it turns into a view with the reply's text in a read-only textarea; the owner selects a part with the platform's
 * own handles (here `setSelectionRange`), and 선택한 부분 복사 copies just that part and closes the sheet, also when
 * the press cleared the selection before its click.
 */
import path from 'node:path';

import type { Locator } from '@playwright/test';

import { expect, PHONE, test } from '../../fixtures/standalone';
import { sendMessage } from '../../helpers/messenger';
import { claudeScenario } from '../../helpers/mock-claude';
import { buildAssistantTextRecord, buildTurnDurationRecord } from '../../helpers/team';

const ARTIFACTS = path.join(__dirname, '../../../agent-tycoon/artifacts/t247');
const REPLY = '빌드는 끝났어요. 경고는 없었어요. 배포는 내일 아침에 해도 돼요. 로그는 따로 모아 뒀어요.';
const PART = '경고는 없었어요. 배포는 내일 아침에 해도 돼요.';
/** Longer than MESSAGE_ACTIONS_LONG_PRESS_MS (500). */
const HOLD_MS = 700;

test.use({
  ...PHONE,
  permissions: ['clipboard-read', 'clipboard-write'],
  standaloneOptions: {
    agents: [{ name: 'alpha' }],
    scenarios: [
      claudeScenario('copy part')
        .forAgent('alpha')
        .onPrompt('빌드')
        .at(300)
        .appendJsonl(buildAssistantTextRecord(REPLY))
        .at(600)
        .appendJsonl(buildTurnDurationRecord())
        .build(),
    ],
  },
});

/** A phone's hold: a touch pointer pressed and still for longer than the long-press time. */
async function hold(bubble: Locator): Promise<void> {
  const box = (await bubble.boundingBox())!;
  const at = { pointerType: 'touch', isPrimary: true, bubbles: true, clientX: box.x + 20, clientY: box.y + 10 };
  await bubble.dispatchEvent('pointerdown', at);
  await bubble.page().waitForTimeout(HOLD_MS);
  await bubble.dispatchEvent('pointerup', at);
}

test('a part of a reply is picked in the sheet and copied alone @area:messenger', async ({ page, standalone }) => {
  expect(standalone.port).not.toBe(18240);
  const conv = await sendMessage(page, 'alpha', '빌드 돌려 줘');
  await expect(conv.getByText(REPLY).first()).toBeVisible({ timeout: 30_000 });
  const bubble = conv.locator('[data-side="agent"]').last();

  await hold(bubble);
  const sheet = page.getByTestId('message-sheet');
  await expect(sheet.getByRole('menuitem', { name: '부분 복사' })).toBeVisible();
  await page.screenshot({ path: path.join(ARTIFACTS, '01-sheet.png') });

  await sheet.getByRole('menuitem', { name: '부분 복사' }).tap();
  const text = sheet.getByTestId('copy-part-text');
  const copy = sheet.getByRole('button', { name: '선택한 부분 복사' });
  await expect(sheet.getByText('복사할 부분을 길게 눌러 고르세요')).toBeVisible();
  await expect(text).toHaveValue(REPLY);
  await expect(text).toHaveJSProperty('readOnly', true);
  await expect(copy).toHaveAttribute('aria-disabled', 'true');
  await copy.tap({ force: true }); // nothing chosen (Playwright treats aria-disabled as not enabled): the sheet stays
  await expect(sheet).toBeVisible();
  expect((await copy.boundingBox())!.height).toBeGreaterThanOrEqual(44);

  await text.evaluate((el: HTMLTextAreaElement, part: string) => {
    const from = el.value.indexOf(part);
    el.setSelectionRange(from, from + part.length);
    el.dispatchEvent(new Event('select', { bubbles: true }));
  }, PART);
  await expect(copy).toHaveAttribute('aria-disabled', 'false');
  await page.screenshot({ path: path.join(ARTIFACTS, '02-pick.png') });

  // A phone's press can clear the selection before the click: the part is kept from the pointerdown.
  await copy.dispatchEvent('pointerdown', { pointerType: 'touch', isPrimary: true, bubbles: true, cancelable: true });
  await text.evaluate((el: HTMLTextAreaElement) => {
    el.setSelectionRange(0, 0);
    el.dispatchEvent(new Event('select', { bubbles: true }));
  });
  await expect(copy).toHaveAttribute('aria-disabled', 'true');
  await copy.dispatchEvent('click'); // not click(): its own pointerdown would come after the collapse
  await expect(sheet).toHaveCount(0);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(PART);
});

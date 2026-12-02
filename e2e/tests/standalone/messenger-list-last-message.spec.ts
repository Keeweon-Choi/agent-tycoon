/**
 * T-186: the list of conversations goes by each conversation's last message, the agent on or off. alpha
 * answers first, beta later; beta is then stopped. Its row keeps its reply and the time, never the empty
 * preview, and stays above alpha, which runs with the older reply.
 */
import type { Locator, Page } from '@playwright/test';

import { engineButton } from '../../../agent-tycoon/test/engineRow';
import { expect, PHONE, test } from '../../fixtures/standalone';
import { openMessenger, sendMessage } from '../../helpers/messenger';
import { claudeScenario } from '../../helpers/mock-claude';
import { nameplateOf, ringOf } from '../../helpers/office';
import {
  buildAssistantTextRecord,
  buildAssistantToolUseRecord,
  buildTurnDurationRecord,
} from '../../helpers/team';

const ALPHA_REPLY = '알파가 먼저 답했어요.';
const BETA_REPLY = '베타가 나중에 답했어요.';

const reply = (agent: string, text: string) =>
  claudeScenario(`${agent} reply`)
    .forAgent(agent)
    .onPrompt('답해 줘')
    .at(300)
    .appendJsonl(buildAssistantTextRecord(text))
    .at(400)
    .appendJsonl(buildTurnDurationRecord())
    .build();

test.use({
  standaloneOptions: {
    agents: [{ name: 'alpha' }, { name: 'beta' }],
    scenarios: [reply('alpha', ALPHA_REPLY), reply('beta', BETA_REPLY)],
  },
});

test('a stopped agent keeps its last message and time in the list, which is ordered by it @area:messenger', async ({
  page,
  standalone,
}) => {
  expect(standalone.port).not.toBe(18240); // a daemon of our own, never the real one
  for (const name of ['alpha', 'beta'])
    await expect(await ringOf(page, name)).toHaveAttribute('data-ring', 'idle', { timeout: 45_000 });
  const alpha = await sendMessage(page, 'alpha', '답해 줘');
  await expect(alpha.getByText(ALPHA_REPLY).first()).toBeVisible({ timeout: 20_000 });
  const beta = await sendMessage(page, 'beta', '답해 줘');
  await expect(beta.getByText(BETA_REPLY).first()).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: '메신저 닫기', exact: true }).click(); // its window lies over the card

  // beta is stopped: its conversation is still its last session's.
  const dialog = page.getByRole('alertdialog');
  await (await engineButton(page, 'beta', '끄기')).click();
  await dialog.getByRole('button', { name: '끄기', exact: true }).click();
  await expect(await engineButton(page, 'beta', '켜기')).toBeVisible({ timeout: 15_000 });

  const contacts = (await openMessenger(page)).getByRole('list', { name: '연락처' });
  const row = (name: string) => contacts.locator('li', { has: page.getByText(name, { exact: true }) });
  await expect(row('beta')).toContainText(BETA_REPLY, { timeout: 15_000 });
  await expect(row('beta')).toContainText(/\d\d:\d\d/);
  await expect(row('beta')).not.toContainText('대화 없음');
  await expect(row('alpha')).toContainText(ALPHA_REPLY);
  // Newest last message first: the stopped beta above the running alpha.
  await expect(contacts.locator('li strong')).toHaveText(['beta', 'alpha']);
  await contacts.screenshot({ path: test.info().outputPath('t186-list.png') });
});

/**
 * T-227: a working agent keeps its place. gamma starts work after beta's answer, says one line, then
 * makes more tool calls than the conversation view holds (and keeps working): its row keeps that line
 * and stays above beta. beta answers again; then the boss writes to the busy gamma, the message waits
 * for it (보냄(대기 중)), and that message is gamma's last: its row goes back above beta and shows it.
 */
const STARTED = '작업 시작할게요.';
const AGAIN_REPLY = '베타가 또 답했어요.';
const WAITING = '끝나면 이것도 부탁해';
const TOOL_CALLS = 100;
const work = claudeScenario('gamma long tool run')
  .forAgent('gamma')
  .onPrompt('일해 줘')
  .at(300)
  .appendJsonl(buildAssistantTextRecord(STARTED));
for (let i = 0; i < TOOL_CALLS; i++)
  work.at(600 + i * 20).appendJsonl(
    buildAssistantToolUseRecord(`tu-${i}`, 'Bash', {
      command: i === TOOL_CALLS - 1 ? 'echo last' : `echo ${i}`,
    }),
  );
// Still at work when the test ends: the session stays busy until its last step.
work.at(600_000).appendJsonl(buildTurnDurationRecord());

test.describe('a working agent', () => {
  test.use({
    standaloneOptions: {
      agents: [{ name: 'beta' }, { name: 'gamma' }],
      scenarios: [
        claudeScenario('beta replies')
          .forAgent('beta')
          .onPrompt('답해 줘')
          .at(300)
          .appendJsonl(buildAssistantTextRecord(BETA_REPLY))
          .at(400)
          .appendJsonl(buildTurnDurationRecord())
          .onPrompt('또 답해')
          .at(300)
          .appendJsonl(buildAssistantTextRecord(AGAIN_REPLY))
          .at(400)
          .appendJsonl(buildTurnDurationRecord())
          .build(),
        work.build(),
      ],
    },
  });

  test("a long tool run and the boss's waiting message keep a working agent's row in the order of last messages @area:messenger", async ({
    page,
    standalone,
  }) => {
    expect(standalone.port).not.toBe(18240); // a daemon of our own, never the real one
    for (const name of ['beta', 'gamma'])
      await expect(await ringOf(page, name)).toHaveAttribute('data-ring', 'idle', {
        timeout: 45_000,
      });
    const beta = await sendMessage(page, 'beta', '답해 줘');
    await expect(beta.getByText(BETA_REPLY).first()).toBeVisible({ timeout: 20_000 });
    const gamma = await sendMessage(page, 'gamma', '일해 줘');
    await expect(gamma.getByText(STARTED).first()).toBeVisible({ timeout: 20_000 });
    await page.getByRole('button', { name: '메신저 닫기', exact: true }).click();
    // Its last tool call is under way: every one of them is in its transcript.
    await page.locator('[data-testid="agent-card"][title="gamma"]').first().click();
    await expect(nameplateOf(page, 'gamma').getByTestId('plate-activity')).toHaveAttribute(
      'title',
      'Running: echo last',
      {
        timeout: 20_000,
      },
    );

    const contacts = (await openMessenger(page)).getByRole('list', { name: '연락처' });
    const row = (name: string) =>
      contacts.locator('li', { has: page.getByText(name, { exact: true }) });
    await expect(row('gamma')).toContainText(STARTED, { timeout: 15_000 });
    await expect(row('gamma')).toContainText(/\d\d:\d\d/);
    await expect(contacts.locator('li strong')).toHaveText(['gamma', 'beta']);

    const beta2 = await sendMessage(page, 'beta', '또 답해');
    await expect(beta2.getByText(AGAIN_REPLY).first()).toBeVisible({ timeout: 20_000 });
    await expect(contacts.locator('li strong')).toHaveText(['beta', 'gamma']);

    const gamma2 = await sendMessage(page, 'gamma', WAITING);
    await expect(gamma2.getByText('보냄(대기 중)').first()).toBeVisible({ timeout: 15_000 });
    await expect(row('gamma')).toContainText(WAITING, { timeout: 15_000 });
    await expect(contacts.locator('li strong')).toHaveText(['gamma', 'beta']);
    await contacts.screenshot({ path: test.info().outputPath('t227-list.png') });
  });
});

/**
 * T-227: a pinned conversation is listed under its own 즐겨찾기 head on top, so an old one above
 * newer ones says why; the rest stay newest first. Unpinned, the head goes and it is back in its
 * place by time. On the phone the same list.
 */
const pinScenarios = ['alpha', 'beta', 'gamma'].map((agent) => reply(agent, `${agent} 답장`));

async function answeredInOrder(page: Page): Promise<Locator> {
  for (const name of ['alpha', 'beta', 'gamma'])
    await expect(await ringOf(page, name)).toHaveAttribute('data-ring', 'idle', { timeout: 45_000 });
  // The phone shows one screen at a time: back to the list before the next conversation.
  const toList = async () => {
    const back = (await openMessenger(page)).getByRole('button', { name: '‹ 목록', exact: true });
    if (await back.count()) await back.first().tap();
  };
  // alpha's last message is the oldest, gamma's the newest.
  for (const name of ['alpha', 'beta', 'gamma']) {
    await toList();
    const conv = await sendMessage(page, name, '답해 줘');
    await expect(conv.getByText(`${name} 답장`).first()).toBeVisible({ timeout: 20_000 });
  }
  await toList();
  return openMessenger(page);
}

const pinOf = (messenger: Locator, name: string, label: '즐겨찾기' | '즐겨찾기 해제') =>
  messenger
    .locator('li', { has: messenger.page().getByText(name, { exact: true }) })
    .getByRole('button', { name: label, exact: true });

test.describe('a pinned conversation', () => {
  test.use({ standaloneOptions: { agents: [{ name: 'alpha' }, { name: 'beta' }, { name: 'gamma' }], scenarios: pinScenarios } });

  test('is listed under 즐겨찾기 on top; the others stay newest first, and unpinned it goes back by time @area:messenger', async ({
    page,
    standalone,
  }) => {
    expect(standalone.port).not.toBe(18240); // a daemon of our own, never the real one
    const messenger = await answeredInOrder(page);
    const contacts = messenger.getByRole('list', { name: '연락처' });
    await expect(contacts.locator('li strong')).toHaveText(['gamma', 'beta', 'alpha']);
    await expect(messenger.getByRole('region', { name: '즐겨찾기', exact: true })).toHaveCount(0);

    await pinOf(messenger, 'alpha', '즐겨찾기').click();
    const pinned = messenger.getByRole('region', { name: '즐겨찾기', exact: true });
    await expect(pinned.getByRole('heading')).toHaveText('즐겨찾기1');
    await expect(pinned.getByRole('list', { name: '즐겨찾기 목록' }).locator('li strong')).toHaveText(['alpha']);
    await expect(contacts.locator('li strong')).toHaveText(['gamma', 'beta']);
    await expect(messenger.getByRole('heading', { name: /^개인톡/ })).toHaveText('개인톡2');
    await messenger.screenshot({ path: test.info().outputPath('t227-pinned-desktop.png') });

    await pinOf(messenger, 'alpha', '즐겨찾기 해제').click();
    await expect(pinned).toHaveCount(0);
    await expect(contacts.locator('li strong')).toHaveText(['gamma', 'beta', 'alpha']);
  });

  test.describe('on the phone', () => {
    test.use({ ...PHONE });

    test('the phone list has the same 즐겨찾기 head on top @area:mobile', async ({ page, standalone }) => {
      expect(standalone.port).not.toBe(18240);
      const messenger = await answeredInOrder(page);
      await pinOf(messenger, 'alpha', '즐겨찾기').tap();
      const pinned = messenger.getByRole('region', { name: '즐겨찾기', exact: true });
      await expect(pinned.getByRole('list', { name: '즐겨찾기 목록' }).locator('li strong')).toHaveText(['alpha']);
      await expect(messenger.getByRole('list', { name: '연락처' }).locator('li strong')).toHaveText(['gamma', 'beta']);
      await page.screenshot({ path: test.info().outputPath('t227-pinned-phone.png') });
    });
  });
});

/**
 * T-236: an agent's message with several attachments gets one 모두 받기 (N) that takes every file in a
 * row; one attachment keeps only its own 내려받기. The agent's reply carries `[첨부]` lines for files in
 * its own folder (`{{cwd}}`, the scenario's own template), which the daemon copies to its outbox.
 */
import fs from 'node:fs';
import path from 'node:path';

import { expect, test } from '../../fixtures/standalone';
import { openConversation, openMessenger, sendMessage } from '../../helpers/messenger';
import { claudeScenario } from '../../helpers/mock-claude';
import { ringOf } from '../../helpers/office';
import { buildAssistantTextRecord, buildTurnDurationRecord } from '../../helpers/team';

const SHOTS = path.join(__dirname, '../../../agent-tycoon/artifacts/t236');
const FILES = {
  'report.txt': '보고서\n',
  'notes.md': '# 메모\n',
  'data.csv': 'a,b\n1,2\n',
} as const;
const attach = (...names: string[]) => names.map((name) => `[첨부] {{cwd}}/${name}`).join('\n');

test.use({
  standaloneOptions: {
    agents: [{ name: 'alpha' }],
    scenarios: [
      claudeScenario('three files')
        .forAgent('alpha')
        .onPrompt('세 개')
        .at(300)
        .appendJsonl(buildAssistantTextRecord(`세 개 보냈어요.\n${attach(...Object.keys(FILES))}`))
        .at(400)
        .appendJsonl(buildTurnDurationRecord())
        .onPrompt('한 개')
        .at(300)
        .appendJsonl(buildAssistantTextRecord(`한 개 보냈어요.\n${attach('only.txt')}`))
        .at(400)
        .appendJsonl(buildTurnDurationRecord())
        .build(),
    ],
  },
});

test('several attachments are taken with one 모두 받기, one attachment has none @area:messenger', async ({
  page,
  standalone,
}) => {
  const folder = standalone.agentFolder('alpha');
  for (const [name, body] of Object.entries({ ...FILES, 'only.txt': '혼자\n' }))
    fs.writeFileSync(path.join(folder, name), body);
  const ring = await ringOf(page, 'alpha');
  const messenger = await openMessenger(page);
  await expect(
    messenger
      .getByRole('list', { name: '연락처' })
      .getByRole('button', { name: /^alpha/ })
      .getByTitle('쉼'),
  ).toBeVisible({ timeout: 45_000 });
  await expect(ring).toHaveAttribute('data-ring', 'idle', { timeout: 15_000 });

  const conv = await sendMessage(page, 'alpha', '세 개 보내 줘');
  await expect(conv.getByText('세 개 보냈어요.').first()).toBeVisible({ timeout: 20_000 });
  await expect(conv.getByTestId('bubble-file')).toHaveCount(3);
  const all = conv.getByTestId('bubble-download-all');
  await expect(all).toHaveText('모두 받기 (3)');

  // One press, three downloads: the browser gets each of the three files.
  const downloads = (async () => {
    const got = [];
    for (let i = 0; i < 3; i += 1)
      got.push(await page.waitForEvent('download', { timeout: 15_000 }));
    return got;
  })();
  await all.click();
  await expect(all).toBeDisabled();
  const names = (await downloads).map((d) => d.suggestedFilename());
  // The daemon's outbox copy is named `<date>-<hash>-<name>`; the card's own download keeps it.
  expect(names.map((n) => n.replace(/^\d+-[0-9a-f]+-/, '')).sort()).toEqual(
    Object.keys(FILES).sort(),
  );
  await expect(all).toBeEnabled({ timeout: 10_000 });
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, 'download-all-desktop.png') });

  // A reply with one attachment: its card has 내려받기, nothing else.
  await sendMessage(page, 'alpha', '한 개 보내 줘');
  const reopened = await openConversation(page, 'alpha');
  await expect(reopened.getByText('한 개 보냈어요.').first()).toBeVisible({ timeout: 20_000 });
  await expect(reopened.getByTestId('bubble-file')).toHaveCount(4);
  await expect(reopened.getByTestId('bubble-download-all')).toHaveCount(1);
});

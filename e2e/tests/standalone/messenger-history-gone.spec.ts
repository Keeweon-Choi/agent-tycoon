/**
 * T-229: an agent that has worked and whose conversation file is not there says so instead of 대화 없음.
 * alpha talks, is stopped, and its transcript is then removed in this test's temp HOME: its row says
 * 남은 대화가 없어요 (uncut), its pane says 지난 대화가 남아 있지 않아요 and 메시지를 보내면 새 대화로
 * 시작해요, without 대화의 처음. quiet has a session but never worked: 대화 없음. older's recorded session
 * was never on disk but an older conversation is left in its folder: the row shows that conversation's last
 * message and time, the pane shows it and then 이 뒤의 대화는 남아 있지 않아요. On a 360 px phone each
 * sentence fits one line.
 */
import fs from 'node:fs';
import path from 'node:path';

import type { Locator, Page } from '@playwright/test';

import { engineButton } from '../../../agent-tycoon/test/engineRow';
import { expect, PHONE, test } from '../../fixtures/standalone';
import { openConversation, openMessenger, sendMessage } from '../../helpers/messenger';
import { claudeScenario } from '../../helpers/mock-claude';
import { ringOf } from '../../helpers/office';
import type { LaunchStandaloneOptions } from '../../helpers/standalone';
import { buildAssistantTextRecord, buildTurnDurationRecord } from '../../helpers/team';

const ALPHA_REPLY = '알파가 답했어요.';
const ROW = '남은 대화가 없어요';
const GONE = '지난 대화가 남아 있지 않아요';
const GAP = '이 뒤의 대화는 남아 있지 않아요';
const START = '메시지를 보내면 새 대화로 시작해요';
/** older's recorded session: never written. */
const GONE_SESSION = '7a1e5510-4c0d-4d2b-9d2b-3f1d2c4b5a69';
/** quiet's: started, never talked to. */
const QUIET_SESSION = '9c1e5510-4c0d-4d2b-9d2b-3f1d2c4b5a69';
/** An older conversation of older's, left in its folder (restored from a backup). */
const OLD_SESSION = '0ff1ce00-4c0d-4d2b-9d2b-3f1d2c4b5a69';
const OLD: [string, string] = ['지난주 배포 어땠어?', '지난주 배포는 문제없이 끝났어요.'];

const ARTIFACTS = path.join(__dirname, '../../../agent-tycoon/artifacts/t229');

const claudeFolder = (home: string, folder: string) =>
  path.join(home, '.claude', 'projects', folder.replace(/[^a-zA-Z0-9-]/g, '-'));

/** The office has seen `name` work: its level record has experience. */
function seedWorked(home: string, name: string): void {
  const file = path.join(home, '.config', 'agent-tycoon', 'levels.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ v: 1, levels: { [`engine:${name}`]: { xp: 12, rebirths: 0 } } }));
}

function seedOlder(home: string, name: string): void {
  const file = path.join(claudeFolder(home, path.join(home, 'work', name)), `${OLD_SESSION}.jsonl`);
  const timestamp = new Date(Date.now() - 3 * 60 * 60_000).toISOString();
  const question = { type: 'user', message: { role: 'user', content: [{ type: 'text', text: OLD[0] }] } };
  const lines = [question, buildAssistantTextRecord(OLD[1])].map((r, i) =>
    JSON.stringify({ ...r, sessionId: OLD_SESSION, timestamp, uuid: `${i}-older-${OLD_SESSION}` }),
  );
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${lines.join('\n')}\n`);
}

const OPTIONS: LaunchStandaloneOptions = {
  agents: [
    { name: 'alpha' },
    { name: 'quiet', running: false, sessionId: QUIET_SESSION },
    { name: 'older', sessionId: GONE_SESSION, idleRetired: true },
  ],
  scenarios: [
    claudeScenario('alpha reply')
      .forAgent('alpha')
      .onPrompt('답해 줘')
      .at(300)
      .appendJsonl(buildAssistantTextRecord(ALPHA_REPLY))
      .at(400)
      .appendJsonl(buildTurnDurationRecord())
      .build(),
  ],
  seed: (home) => {
    seedOlder(home, 'older');
    seedWorked(home, 'older');
  },
};

const rowOf = (contacts: Locator, page: Page, name: string) =>
  contacts.locator('li', { has: page.getByText(name, { exact: true }) });

/** A row's words are whole (nothing cut with …). */
async function expectUncut(row: Locator): Promise<void> {
  const cut = await row.getByText(ROW, { exact: true }).evaluate((el) => el.scrollWidth > el.clientWidth);
  expect(cut).toBe(false);
}

test.describe('desktop', () => {
  test.use({ viewport: { width: 1280, height: 800 }, standaloneOptions: OPTIONS });

  test('a stopped agent whose conversation file was removed says so; one that never talked says 대화 없음 @area:messenger', async ({
    page,
    standalone,
  }) => {
    expect(standalone.port).not.toBe(18240); // a daemon of our own, never the real one
    await expect(await ringOf(page, 'alpha')).toHaveAttribute('data-ring', 'idle', { timeout: 45_000 });
    const alpha = await sendMessage(page, 'alpha', '답해 줘');
    await expect(alpha.getByText(ALPHA_REPLY).first()).toBeVisible({ timeout: 20_000 });
    await page.getByRole('button', { name: '메신저 닫기', exact: true }).click(); // its window lies over the card

    const dialog = page.getByRole('alertdialog');
    await (await engineButton(page, 'alpha', '끄기')).click();
    await dialog.getByRole('button', { name: '끄기', exact: true }).click();
    await expect(await engineButton(page, 'alpha', '켜기')).toBeVisible({ timeout: 15_000 });
    // Its conversation file goes, inside this test's own temp HOME.
    const own = claudeFolder(standalone.tmpHome, standalone.agentFolder('alpha'));
    const files = fs.readdirSync(own).filter((f) => f.endsWith('.jsonl'));
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) fs.rmSync(path.join(own, f));

    const contacts = (await openMessenger(page)).getByRole('list', { name: '연락처' });
    await expect(rowOf(contacts, page, 'alpha')).toContainText(ROW, { timeout: 15_000 });
    await expect(rowOf(contacts, page, 'alpha')).not.toContainText(ALPHA_REPLY);
    await expectUncut(rowOf(contacts, page, 'alpha'));
    await expect(rowOf(contacts, page, 'quiet')).toContainText('대화 없음');
    await expect(rowOf(contacts, page, 'quiet')).not.toContainText(ROW);
    // Item 5: what its folder still holds is its row's last message and time (3 h old: a date before 03:00).
    await expect(rowOf(contacts, page, 'older')).toContainText(OLD[1]);
    await expect(rowOf(contacts, page, 'older')).toContainText(/\d\d:\d\d|\d\d-\d\d/);

    const quiet = await openConversation(page, 'quiet');
    await expect(quiet.getByText('대화 기록이 없어요')).toBeVisible({ timeout: 15_000 });
    await expect(quiet.getByTestId('history-gone')).toHaveCount(0);

    const older = await openConversation(page, 'older');
    await expect(older.getByText(OLD[1]).first()).toBeVisible({ timeout: 15_000 });
    const gap = older.getByTestId('history-gone');
    await expect(gap).toContainText(GAP);
    await expect(older.getByText('대화의 처음')).toBeVisible();
    await expect(gap).toContainText(START);
    await expect(gap).not.toContainText(GONE);
    // The gap line comes after the older conversation.
    const below = await older.getByText(OLD[1]).first().evaluate(
      (reply, line) => !!(reply.compareDocumentPosition(line!) & Node.DOCUMENT_POSITION_FOLLOWING),
      await gap.elementHandle(),
    );
    expect(below).toBe(true);
    await page.screenshot({ path: path.join(ARTIFACTS, 'older-desktop.png') });

    const gone = await openConversation(page, 'alpha');
    const note = gone.getByTestId('history-gone');
    await expect(note).toContainText(GONE, { timeout: 15_000 });
    await expect(note).toContainText(START);
    await expect(gone.getByText(ALPHA_REPLY)).toHaveCount(0);
    await expect(gone.getByText('대화의 처음')).toHaveCount(0);
    await page.screenshot({ path: path.join(ARTIFACTS, 'gone-desktop.png') });
  });
});

test.describe('on a 360 px phone', () => {
  test.use({
    ...PHONE,
    viewport: { width: 360, height: 760 },
    standaloneOptions: {
      agents: [{ name: 'gone', sessionId: GONE_SESSION, idleRetired: true }],
      seed: (home) => seedWorked(home, 'gone'),
    },
  });

  test('the pane says the past conversation is no longer here, each sentence on one line @area:mobile', async ({ page, standalone }) => {
    expect(standalone.port).not.toBe(18240);
    const contacts = (await openMessenger(page)).getByRole('list', { name: '연락처' });
    await expect(rowOf(contacts, page, 'gone')).toContainText(ROW, { timeout: 15_000 });
    const conv = await openConversation(page, 'gone');
    const note = conv.getByTestId('history-gone');
    await expect(note).toContainText(GONE, { timeout: 15_000 });
    await expect(note).toContainText(START);
    // One line each: a text that wraps has more than one line box.
    const lines = await note.locator('p').evaluateAll((ps) =>
      ps.map((p) => {
        const range = document.createRange();
        range.selectNodeContents(p);
        return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
      }),
    );
    expect(lines).toEqual([1, 1]);
    await page.screenshot({ path: path.join(ARTIFACTS, 'gone-phone.png') });
  });
});

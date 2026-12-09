/**
 * T-258: a Lead whose conversation already holds compactions (two compact_boundary records) rests,
 * retired by Claude for idleness. A message wakes it: the same conversation resumes and nothing
 * compacts, so no 휴식 (coffee break) plays on its character, in the office or in front of the
 * messenger. REST-ANIM: a 휴식 is only a compaction that happens while the page watches: one the
 * woken conversation makes next (the engine fake's FAKE-COMPACT) still plays.
 */
import fs from 'node:fs';
import path from 'node:path';

import { expect, test } from '../../fixtures/standalone';
import { openConversation, sendMessage } from '../../helpers/messenger';
import type { LaunchStandaloneOptions } from '../../helpers/standalone';
import { buildAssistantTextRecord } from '../../helpers/team';

const SESSION = '7a1e5e55-4c0d-4d2b-9f1d-3f2c4b5a6d70';
const OLD_COMPACTIONS = 2;
/** webview-ui REST_SETTLE_MS: after a (re)connect a rise is replay, not news. */
const REST_SETTLE_MS = 5_000;
const RESTING: LaunchStandaloneOptions = {
  agents: [{ name: 'alpha', sessionId: SESSION, idleRetired: true }],
  seed: (home) => {
    const folder = path.join(home, 'work', 'alpha');
    const file = path.join(
      home,
      '.claude',
      'projects',
      folder.replace(/[^a-zA-Z0-9-]/g, '-'),
      `${SESSION}.jsonl`,
    );
    const timestamp = new Date(Date.now() - 2 * 60 * 60_000).toISOString();
    const boundary = {
      type: 'system',
      subtype: 'compact_boundary',
      compactMetadata: { trigger: 'auto' },
    };
    const question = {
      type: 'user',
      message: { role: 'user', content: [{ type: 'text', text: '정리해 줘' }] },
    };
    const records = [
      question,
      boundary,
      buildAssistantTextRecord('네.'),
      boundary,
      buildAssistantTextRecord('끝.'),
    ];
    const lines = records.map((r, i) =>
      JSON.stringify({ ...r, sessionId: SESSION, timestamp, uuid: `${i}-old-${SESSION}` }),
    );
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${lines.join('\n')}\n`);
  },
};

type Look = {
  t: number;
  state?: string;
  agentId?: number | null;
  compactions?: number;
  compacting?: boolean;
  count?: number;
  partial?: boolean;
};
type Watch = { restLooks: Look[]; restPlays: Array<[number, number]> };

test.use({ viewport: { width: 1280, height: 800 }, standaloneOptions: RESTING });

test('a message that wakes a resting conversation with old compactions plays no 휴식 @area:office', async ({
  page,
  standalone,
}) => {
  expect(standalone.port).not.toBe(18240);
  await page.goto(`${standalone.hostUrl}/?fx=1`);
  // Every alpha row and every agentCompactions frame as the page gets them, and every character a
  // moment plays on (polled: a coffee break lasts seconds).
  await page.evaluate(() => {
    const w = window as unknown as Watch & { __agentTycoonMessages?: unknown[] };
    w.restLooks = [];
    w.restPlays = [];
    const store = w.__agentTycoonMessages!;
    const push = store.push.bind(store);
    store.push = (...items: unknown[]) => {
      for (const m of items as Array<Record<string, unknown>>) {
        const t = Math.round(performance.now());
        if (m.type === 'officeSnapshot')
          for (const o of m.orchestrators as Array<Record<string, unknown>>)
            if (o.name === 'alpha')
              w.restLooks.push({
                t,
                state: o.state as string,
                agentId: o.agentId as number | null,
                compactions: o.compactions as number,
                compacting: o.compacting === true,
              });
        if (m.type === 'agentCompactions')
          w.restLooks.push({
            t,
            agentId: m.id as number,
            count: m.count as number,
            partial: m.partial === true,
          });
      }
      return push(...items);
    };
    setInterval(() => {
      const id = window.__agtyFx?.playing() ?? null;
      const last = w.restPlays.at(-1);
      if (id !== null && last?.[0] !== id) w.restPlays.push([id, Math.round(performance.now())]);
      if (id === null && last && last[0] !== -1)
        w.restPlays.push([-1, Math.round(performance.now())]);
    }, 50);
  });
  const conv = await openConversation(page, 'alpha');
  const state = conv.getByTestId('lead-state');
  await expect(state).toHaveAttribute('data-state', 'off', { timeout: 15_000 });
  // Past the reconnect's settle time: a rise now would be live.
  await page.waitForTimeout(REST_SETTLE_MS + 1_000);
  await sendMessage(page, 'alpha', '다시 시작하자');
  await expect(state).not.toHaveAttribute('data-state', 'off', { timeout: 30_000 });
  // The engine counts the resumed transcript and the character's watcher seeds it within a few looks.
  await page.waitForTimeout(8_000);
  const seen = await page.evaluate(() => {
    const w = window as unknown as Watch;
    return { looks: [...w.restLooks], plays: [...w.restPlays] };
  });
  await test
    .info()
    .attach('rest-looks', { body: JSON.stringify(seen, null, 1), contentType: 'application/json' });
  expect(
    seen.looks.some((l) => l.compactions === OLD_COMPACTIONS || l.count === OLD_COMPACTIONS),
  ).toBe(true);
  expect(seen.plays.filter(([id]) => id !== -1)).toEqual([]);
  // Positive control: a real compaction of the woken conversation is a coffee break.
  await sendMessage(page, 'alpha', 'FAKE-COMPACT');
  await expect
    .poll(
      () =>
        page.evaluate(
          () => (window as unknown as Watch).restPlays.filter(([id]) => id !== -1).length,
        ),
      {
        timeout: 30_000,
      },
    )
    .toBeGreaterThan(0);
});

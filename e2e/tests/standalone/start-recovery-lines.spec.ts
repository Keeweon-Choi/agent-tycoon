/**
 * T-350: 설정 → 접속 → 켜짐·복구 answers "does it come back by itself?" in three lines (지금 / PC를 다시
 * 켜면 / 에이전트). The test daemon runs from this checkout with no install record, as the owner's does:
 * no "소스에서 실행 중" warning, the daemon's own version instead of `?`, and resting agents counted,
 * never listed as stopped. One agent the watch gave up on (its mark seeded as a crash loop leaves it) is
 * the one stopped agent, with 켜기.
 */
import fs from 'node:fs';
import path from 'node:path';

import { configDir } from '../../../server/src/agent-tycoon/engine/events';
import { topBarButton } from '../../../server/src/agent-tycoon/testHome';
import { expect, test } from '../../fixtures/standalone';

test.use({
  viewport: { width: 1600, height: 1000 },
  standaloneOptions: {
    agents: [
      { name: 'alpha' },
      { name: 'resting', sessionId: '5e7a1e55-4c0d-4d2b-9f1d-3f2c4b5a6d71', idleRetired: true },
      { name: 'beta' },
    ],
    // The watch gave up on beta before this daemon started (revive-guard.json, as the engine writes it).
    seed: (home) =>
      fs.writeFileSync(
        path.join(configDir(home), 'revive-guard.json'),
        JSON.stringify({ beta: { attempts: [], gaveUp: '3번 꺼졌어요' } }),
      ),
  },
});

test('start and recovery says in three lines that the office is on, from when, and which agent is really stopped @area:settings', async ({
  page,
  standalone,
}) => {
  expect(standalone.port).not.toBe(18240); // a daemon of our own, never the real one
  await topBarButton(page, '설정', 30_000);
  await page.getByRole('tab', { name: '접속', exact: true }).click();
  const section = page.getByTestId('start-policy-option');

  await expect(section.getByTestId('start-policy-now')).toContainText('사무실이 켜져 있어요');
  await expect(section.getByTestId('start-policy-now')).toContainText(/버전 \d+\.\d+\.\d+/);
  await expect(section.getByTestId('start-policy-now')).not.toContainText('버전 ?');
  await expect(section.getByTestId('start-policy-boot')).toContainText('PC를 다시 켜면');
  await expect(section).not.toContainText('소스에서 실행 중');

  const agents = section.getByTestId('start-policy-agents');
  await expect(agents).toContainText('에이전트 1명이 멈춰 있어요', { timeout: 30_000 });
  await expect(agents).toContainText('쉬는 1명');
  const stopped = agents.getByTestId('start-policy-stopped');
  await expect(stopped.locator('[data-agent]')).toHaveCount(1);
  await expect(stopped.locator('[data-agent="beta"]')).toContainText('자꾸 꺼져서(3번)');
  await expect(
    stopped.locator('[data-agent="beta"]').getByRole('button', { name: '켜기' }),
  ).toBeVisible();
  await expect(stopped.locator('[data-agent="resting"]')).toHaveCount(0);

  await section.getByTestId('start-policy-more').click();
  await expect(
    section.getByTestId('start-policy-facts').locator('[data-fact="run"]'),
  ).toContainText('저장소에서 띄운 사무실');
});

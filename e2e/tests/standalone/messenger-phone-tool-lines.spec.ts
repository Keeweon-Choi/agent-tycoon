/**
 * T-312: on a phone a Lead's command lines sit as close together as on a PC. The phone's 44 px tap rule
 * (webview-ui/src/mobile/touchTargets.css) stood every one-line summary in a 44 px box, so a run of tool
 * lines read as rows far apart (owner 12-16). The composer's buttons keep their 44 px.
 */
import path from 'node:path';

import { expect, PHONE, test } from '../../fixtures/standalone';
import { sendMessage } from '../../helpers/messenger';
import { claudeScenario } from '../../helpers/mock-claude';
import { ringOf } from '../../helpers/office';
import {
  buildAssistantTextRecord,
  buildAssistantToolUseRecord,
  buildTurnDurationRecord,
  buildUserToolResultRecord,
} from '../../helpers/team';

const ARTIFACTS = path.join(__dirname, '../../../agent-tycoon/artifacts/phone-tool-lines');
const STEPS = ['데몬 상태 확인', '빌드 파일 시각 확인', '이벤트 기록 찾기'];
const DONE = '세 가지를 확인했어요.';
/** The phone's finger size: a button keeps it, a command line does not. */
const TAP_PX = 44;

const work = claudeScenario('alpha checks three things').forAgent('alpha').onPrompt('확인해 줘');
STEPS.forEach((description, i) =>
  work
    .at(300 + i * 100)
    .appendJsonl(
      buildAssistantToolUseRecord(`tu-${i}`, 'Bash', { command: `echo ${i}`, description }),
    )
    .at(350 + i * 100)
    .appendJsonl(buildUserToolResultRecord(`tu-${i}`, `${i}`)),
);
work
  .at(700)
  .appendJsonl(buildAssistantTextRecord(DONE))
  .at(800)
  .appendJsonl(buildTurnDurationRecord());

test.describe('phone', () => {
  test.use({
    ...PHONE,
    standaloneOptions: { agents: [{ name: 'alpha' }], scenarios: [work.build()] },
  });

  test("a Lead's command lines sit close together on a phone, the composer's buttons keep the finger size @area:mobile", async ({
    page,
    standalone,
  }) => {
    expect(standalone.port).not.toBe(18240); // a daemon of our own, never the real one
    await expect(await ringOf(page, 'alpha')).toHaveAttribute('data-ring', 'idle', {
      timeout: 45_000,
    });
    const conv = await sendMessage(page, 'alpha', '확인해 줘');
    await expect(conv.getByText(DONE).first()).toBeVisible({ timeout: 20_000 });
    const boxes = [];
    for (const step of STEPS)
      boxes.push((await conv.locator('summary', { hasText: step }).boundingBox())!);
    await page.screenshot({ path: path.join(ARTIFACTS, 'phone.png') });
    for (const box of boxes) expect(box.height).toBeLessThan(TAP_PX);
    expect(boxes[1].y - boxes[0].y).toBeLessThan(TAP_PX);
    expect(boxes[2].y - boxes[1].y).toBeLessThan(TAP_PX);
    const send = await conv.getByRole('button', { name: '보내기', exact: true }).boundingBox();
    expect(send!.height).toBeGreaterThanOrEqual(TAP_PX);
  });
});

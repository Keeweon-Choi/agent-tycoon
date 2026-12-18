/** Selected remote setup on injected facts. */
import * as fs from 'fs';
import * as path from 'path';

import {
  accessCard,
  assertPortFree,
  chooseWay,
  type Daemon,
  launchBrowser,
  makeFakeHome,
  sparePort,
  startDaemon,
} from '../../server/src/agent-tycoon/testHome.js';
import { configDirectory } from '../../server/src/agent-tycoon/configPath.js';

const port = sparePort();
const directPort = sparePort(3);
if (port === directPort) throw new Error('daemon and direct ports must differ');

async function main() {
  await assertPortFree(port, directPort);
  const fake = makeFakeHome({ claude: 'S-8', accessChosen: false, agentsJson: true });
  const configDir = configDirectory(fake.home);
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(
    path.join(configDir, 'config.json'),
    JSON.stringify({ lanIp: '127.0.0.2', directPort }),
  );
  const factsFile = path.join(fake.home, 'remote-facts.json');
  const facts = {
    wsl: null,
    observedIp: null,
    windows: null,
    relay: false,
    ssh: { open: false, banner: '' },
    tailscale: null as unknown,
    setup: {
      natKind: 'cgnat',
      upnp: false,
      wslMode: null,
      relayReady: false,
      tailscaleInstalled: false,
      tailscaleLoggedIn: false,
      cloudflaredInstalled: false,
      platform: 'linux',
    },
  };
  const writeFacts = () => fs.writeFileSync(factsFile, JSON.stringify(facts));
  writeFacts();
  let daemon: Daemon | undefined;
  let browser: Awaited<ReturnType<typeof launchBrowser>> | undefined;
  try {
    daemon = startDaemon(fake, port, ['--no-terminal', '--allow-actions'], {
      AGTY_TEST_REMOTE: factsFile,
    });
    browser = await launchBrowser();
    const page = await browser.newPage();
    await page.goto((await daemon.loginUrl()).replace('127.0.0.1', 'localhost'));
    await page.getByText('접속 방식 고르기').waitFor({ timeout: 20_000 });
    await page.waitForFunction(
      async () => (await (await fetch('/api/auth/me')).json()).deviceId,
      undefined,
      { timeout: 10_000 },
    );
    const panel = page.getByTestId('access-panel');
    // T-342: the first three ways, then the rare ones behind 더 보기.
    await panel.getByTestId('access-more').click();
    const cards = await panel
      .locator('[data-testid^="access-card-"]')
      .evaluateAll((elements) => elements.map((element) => element.getAttribute('data-testid')));
    const expected = [
      'direct',
      'duckdns',
      'tailscale',
      'lan',
      'ssh',
      'tunnel',
      'funnel',
      'custom',
      'local',
    ].map((id) => `access-card-${id}`);
    if (JSON.stringify(cards) !== JSON.stringify(expected))
      throw new Error(`wrong card order: ${cards}`);

    await page.evaluate(() => {
      const w = window as Window & { __opened?: string[] };
      w.__opened = [];
      w.open = ((url?: string | URL) => {
        w.__opened?.push(String(url));
        return null;
      }) as typeof window.open;
    });
    const tail = accessCard(page, 'tailscale');
    await (await chooseWay(page, 'tailscale', 'Tailscale')).click();
    await tail.getByText('Tailscale을 설치하세요').first().waitFor();
    const tailText = await tail.textContent();
    if (!tailText?.includes('curl -fsSL https://tailscale.com/install.sh | sh'))
      throw new Error('missing Linux install copy text');
    await tail.getByRole('button', { name: 'Tailscale 설치 페이지 열기' }).click();
    const opened = await page.evaluate(() => (window as Window & { __opened?: string[] }).__opened);
    if (!opened?.includes('https://tailscale.com/download/linux'))
      throw new Error('wrong Tailscale download URL');

    const direct = accessCard(page, 'direct');
    await (await chooseWay(page, 'direct', '직접 열기')).click();
    await direct.getByText('CGNAT', { exact: false }).first().waitFor();
    // The suggestion opens the Tailscale page in place of the direct one.
    await direct.getByRole('button', { name: 'Tailscale 보기' }).click();
    await tail.waitFor();
    if (await direct.count()) throw new Error('CGNAT suggestion did not open the Tailscale page');

    const ssh = accessCard(page, 'ssh');
    await (await chooseWay(page, 'ssh', 'SSH')).click();
    // The answer arrives after the click: wait for it instead of reading the card at once.
    await ssh
      .getByText(`ssh -N -L ${port}:127.0.0.1:${port}`, { exact: false })
      .first()
      .waitFor({ timeout: 10_000 })
      .catch(() => {
        throw new Error('missing SSH tunnel line');
      });

    await (await chooseWay(page, 'tailscale', 'Tailscale')).click();
    await tail.getByRole('button', { name: '다시 확인' }).waitFor();
    facts.setup.tailscaleInstalled = true;
    facts.setup.tailscaleLoggedIn = true;
    facts.tailscale = {
      Web: {
        'office.test.ts.net:443': { Handlers: { '/': { Proxy: `http://127.0.0.1:${port}` } } },
      },
    };
    writeFacts();
    await tail.getByText('바깥 접속 확인됨', { exact: false }).waitFor({ timeout: 15_000 });
    const saved = JSON.parse(fs.readFileSync(path.join(configDir, 'remote-test.json'), 'utf8')) as {
      ok: boolean;
      url: string;
    };
    if (!saved.ok || saved.url !== 'https://office.test.ts.net/')
      throw new Error('self-test result was not saved');
    // T-342: the move for this device (it opened by another address) and the invitation for a new
    // one share the 폰·노트북 추가 zone: here the move replaces the invitation.
    await page.getByTestId('access-back').click();
    await panel
      .getByRole('button', { name: '이 기기를 바깥 주소로 옮기기' })
      .waitFor({ timeout: 10_000 });
    if (await panel.getByTestId('outside-device-invite').count())
      throw new Error('the invitation showed beside the move');
    console.log(
      'ok - selected cards, guides, suggestion, auto resume, self-test, and registered-device move',
    );
  } finally {
    await browser?.close();
    daemon?.child.kill('SIGKILL');
    fs.rmSync(fake.home, { recursive: true, force: true });
  }
}

void main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

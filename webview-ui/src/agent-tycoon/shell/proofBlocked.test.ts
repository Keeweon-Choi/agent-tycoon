/**
 * 12-19: the owner's Home-Screen app on the direct address carried the browser's login cookie but
 * not its device key, so the terminal's device-key step-up said lostKey and the refused pane offered
 * only "Face ID", which at an address without passkeys can only fail (passkey_not_here). Where no
 * passkey can work the pane says the key's own reason (a lost key with its way out) instead.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { t } from '../../i18n/index.js';

/** /api/auth/me of the owner's app: a device whose key this storage (node: no IndexedDB) lacks. */
const me = { keyStepUp: true, deviceId: 'phone', passkeyHere: false };

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify(me), { status: 200 }));
});
afterEach(() => vi.unstubAllGlobals());

it('a terminal refused for a lost key at an address without passkeys says so, no Face ID', async () => {
  const { ensureShellProof, proofBlocked } = await import('./shellApi.js');
  expect(await ensureShellProof(true)).toBe(false);
  expect(proofBlocked(me.passkeyHere)).toBe(t('stepup.lostKey'));
});

it('a passkey here keeps the Face ID tap', async () => {
  const { ensureShellProof, proofBlocked } = await import('./shellApi.js');
  expect(await ensureShellProof(true)).toBe(false);
  expect(proofBlocked(true)).toBe('');
});

it('each other reason without a passkey here', async () => {
  const { proofBlocked } = await import('./shellApi.js');
  expect(proofBlocked(false, 'required')).toBe(t('stepup.passkeyRequired'));
  expect(proofBlocked(false, 'rate')).toBe(t('stepup.rate'));
  expect(proofBlocked(false, 'noKey')).toBe(t('terminal.noProof'));
  expect(proofBlocked(undefined, 'failed')).toBe(t('terminal.noProof'));
});

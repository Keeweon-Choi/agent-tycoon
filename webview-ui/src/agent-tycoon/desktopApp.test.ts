/**
 * T-235: the desktop app's download notice. With an id from the app it carries 폴더에서 보기, which asks the
 * app (never with a path) to show the file; without one (an older app) it is the plain notice.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { APP_DOWNLOAD_EVENT, REVEAL_DOWNLOAD_COMMAND } from '../constants.js';
import { setLanguage } from '../i18n/index.js';
import { listenForAppDownloads } from './desktopApp.js';
import { agtyGetSnapshot, agtyResetForTests } from './officeStore.js';

const invoke = vi.fn<(cmd: string, args: { id: number }) => Promise<unknown>>();
let stop: () => void;

beforeEach(() => {
  setLanguage('en');
  agtyResetForTests();
  invoke.mockReset();
  const page = new EventTarget();
  vi.stubGlobal('window', {
    __TAURI_INTERNALS__: { invoke },
    addEventListener: page.addEventListener.bind(page),
    removeEventListener: page.removeEventListener.bind(page),
    dispatchEvent: page.dispatchEvent.bind(page),
  });
  stop = listenForAppDownloads();
});

afterEach(() => {
  stop();
  vi.unstubAllGlobals();
});

const download = (detail: Record<string, unknown>) =>
  window.dispatchEvent(new CustomEvent(APP_DOWNLOAD_EVENT, { detail }));

describe('app download notice', () => {
  it('shows in folder through the app by id', () => {
    invoke.mockResolvedValue(undefined);
    download({ name: 'a.txt', ok: true, id: 3 });
    const toast = agtyGetSnapshot().toast;
    expect(toast?.own).toBe(true);
    expect(toast?.open?.label).toBe('Show in folder');
    toast?.open?.run();
    expect(invoke).toHaveBeenCalledWith(REVEAL_DOWNLOAD_COMMAND, { id: 3 });
  });

  it('is the plain notice without an id', () => {
    download({ name: 'a.txt', ok: true });
    const toast = agtyGetSnapshot().toast;
    expect(toast?.text).toContain('a.txt');
    expect(toast?.open).toBeUndefined();
  });

  it('says so when the app cannot find the file', async () => {
    invoke.mockRejectedValue('gone');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    download({ name: 'a.txt', ok: true, id: 0 });
    agtyGetSnapshot().toast?.open?.run();
    await vi.waitFor(() => expect(agtyGetSnapshot().toast?.tone).toBe('error'));
    expect(agtyGetSnapshot().toast?.text).toContain('Could not find the file');
  });
});

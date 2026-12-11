import * as fs from 'fs';
import { createRequire } from 'module';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';

import { approvalsPath, ApprovalStore } from './delegation.js';

const backup = createRequire(__filename)(path.join(__dirname, '../../../../agent-tycoon/bin/agty-backup.js')) as {
  backup(deps: Record<string, unknown>): { file: string };
  restore(deps: Record<string, unknown>, options: { file: string; yes: boolean }): Promise<{ ok: boolean; error?: string }>;
};

let homes: string[] = [];
afterEach(() => {
  for (const home of homes) fs.rmSync(home, { recursive: true, force: true });
  homes = [];
});

describe('delegation modes in backups', () => {
  it('restores modes without restoring a waiting approval', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agty-backup-modes-'));
    const home2 = fs.mkdtempSync(path.join(os.tmpdir(), 'agty-backup-modes-'));
    homes.push(home, home2);
    const approvals = new ApprovalStore(approvalsPath(home));
    expect(approvals.setMode('alpha', 'off')).toBe(true);
    expect(approvals.add({
      id: 'ap_waiting', approver: 'user', project: 'alpha', caller: 'lead', check: 'mode', why: 'confirm',
      input: { title: 'wait' }, createdAt: '2026-10-24T00:00:00.000Z',
    })).toBe(true);

    const made = backup.backup({ home, cwd: home, hostname: 'test-host', now: () => 0, daemonRunning: async () => false });
    const restored = await backup.restore({ home: home2, cwd: home2, hostname: 'test-host', now: () => 0, daemonRunning: async () => false }, { file: made.file, yes: true });
    expect(restored.ok).toBe(true);

    const after = new ApprovalStore(approvalsPath(home2));
    expect(after.mode('alpha')).toBe('off');
    expect(after.list()).toEqual([]);
    expect(after.problem).toBeNull();
  });
});

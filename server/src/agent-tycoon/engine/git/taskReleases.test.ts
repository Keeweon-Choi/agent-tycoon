import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { findGit, gitEnv } from './gitRun.js';
import { RepoManager } from './repoManager.js';
import type { ReleaseTask } from './taskReleases.js';
import { readReleases, ReleaseRecord, taskReleases } from './taskReleases.js';
import type { TempRepo } from './testRepo.js';
import { EMPTY_GITCONFIG, GIT_AVAILABLE, makeTempRepo, recording } from './testRepo.js';

// Real git processes on a possibly starved CPU (the deploy gate).
vi.setConfig({ testTimeout: 60_000 });

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const c of cleanup.splice(0)) c();
});

/** A repository whose own local config holds the identity; tags and commits made at a given time. */
function repo(): TempRepo & { commit: (msg: string, at: string) => string; tag: (name: string, at: string, annotated?: boolean, ref?: string) => void } {
  const r = makeTempRepo();
  cleanup.push(() => r.cleanup());
  r.git(['config', 'user.name', 'Release Test']);
  r.git(['config', 'user.email', 'release-test@localhost']);
  const at = (date: string, args: string[]) =>
    execFileSync(findGit()!, args, {
      cwd: r.folder,
      env: gitEnv({ ...process.env, HOME: path.join(r.root, 'home'), GIT_CONFIG_GLOBAL: EMPTY_GITCONFIG, GIT_CONFIG_NOSYSTEM: '1', GIT_COMMITTER_DATE: date }),
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  return {
    ...r,
    commit: (msg, date) => {
      at(date, ['commit', '-q', '--allow-empty', '-m', msg]);
      return r.git(['rev-parse', 'HEAD']).trim();
    },
    tag: (name, date, annotated = false, ref = 'HEAD') => void at(date, ['tag', ...(annotated ? ['-a', '-m', name] : []), name, ref]),
  };
}

const task = (id: string, status: string, o: Partial<ReleaseTask> = {}): ReleaseTask => ({ id, status, updatedAt: '2026-12-01T00:00:00Z', ...o });

describe.skipIf(!GIT_AVAILABLE)('readReleases', () => {
  it('version-shaped tags only, by creation date, without the leading v', async () => {
    const r = repo();
    r.commit('one', '2026-11-01T10:00:00Z');
    // Annotated: the tag's own date counts, not the commit's.
    r.tag('v0.2.0', '2026-11-05T10:00:00Z', true);
    r.tag('0.1.0-rc.1', '2026-11-02T10:00:00Z');
    r.tag('nightly', '2026-11-06T10:00:00Z', true);
    r.tag('release/1.0.0', '2026-11-06T10:00:00Z', true);
    r.tag('v1.2', '2026-11-06T10:00:00Z', true);
    const tags = await readReleases(r.run, r.folder);
    expect(tags.map((t) => [t.version, t.at])).toEqual([
      // A lightweight tag is dated by its commit.
      ['0.1.0-rc.1', '2026-11-01T10:00:00.000Z'],
      ['0.2.0', '2026-11-05T10:00:00.000Z'],
    ]);
  });
});

describe.skipIf(!GIT_AVAILABLE)('releases are the project\'s own line (merged into HEAD)', () => {
  it('a version tag on a side branch that is not merged is not a release; once merged it is', async () => {
    const r = repo();
    r.commit('c1', '2026-11-01T10:00:00Z');
    r.tag('v0.1.0', '2026-11-01T11:00:00Z', true);
    r.git(['checkout', '-q', '-b', 'upstream-line']);
    r.commit('u1', '2026-11-02T10:00:00Z');
    r.tag('v9.0.0', '2026-11-02T11:00:00Z', true);
    r.git(['checkout', '-q', 'main']);
    expect((await readReleases(r.run, r.folder)).map((t) => t.version)).toEqual(['0.1.0']);
    // An issue whose branch sits only in the foreign release is not shipped in it.
    r.git(['branch', 'feat/foreign', 'upstream-line']);
    const record = new ReleaseRecord(path.join(r.root, 'config', 'task-releases.json'));
    const ask = () => taskReleases({ run: r.run, top: r.folder, project: 'alpha', tasks: [task('T-1', 'done', { branch: 'feat/foreign' })], branchOf: () => undefined, record });
    expect(await ask()).toMatchObject({ shipped: {}, pending: ['T-1'] });
    r.git(['merge', '-q', '--no-ff', '-m', 'merge', 'upstream-line']);
    expect((await readReleases(r.run, r.folder)).map((t) => t.version)).toEqual(['0.1.0', '9.0.0']);
    expect(await ask()).toMatchObject({ shipped: { 'T-1': '9.0.0' }, pending: [] });
  });

  it('an unborn HEAD has no releases', async () => {
    const r = repo();
    expect(await readReleases(r.run, r.folder)).toEqual([]);
  });
});

describe.skipIf(!GIT_AVAILABLE)('taskReleases', () => {
  /** main: c1 (0.1.0) → c2 (0.2.0); `feat/in` off c1 is inside 0.2.0 only through main; `feat/out` past every tag. */
  function project() {
    const r = repo();
    r.commit('c1', '2026-11-01T10:00:00Z');
    r.tag('v0.1.0', '2026-11-01T11:00:00Z', true);
    r.git(['branch', 'feat/early']); // its tip is c1: in 0.1.0
    r.commit('c2', '2026-11-03T10:00:00Z');
    r.git(['branch', 'feat/in']); // c2
    r.tag('v0.2.0', '2026-11-03T11:00:00Z', true);
    r.git(['checkout', '-q', '-b', 'feat/out']);
    r.commit('c3', '2026-11-04T10:00:00Z');
    r.git(['checkout', '-q', 'main']);
    const record = new ReleaseRecord(path.join(r.root, 'config', 'task-releases.json'));
    const rec = recording(r.run);
    const ask = (tasks: ReleaseTask[], worktreeBranch: Record<string, string> = {}, maxLookups?: number) =>
      taskReleases({ run: rec.run, top: r.folder, project: 'alpha', tasks, branchOf: (id) => worktreeBranch[id], record, ...(maxLookups !== undefined && { maxLookups }) });
    return { r, record, rec, ask };
  }

  it('a branch inside a release, one outside every release, a worktree record\'s branch, open work not looked at', async () => {
    const { rec, ask } = project();
    const got = await ask(
      [
        task('T-1', 'done', { branch: 'feat/early' }),
        task('T-2', 'review', { branch: 'feat/in' }),
        task('T-3', 'review', { branch: 'feat/out' }),
        task('T-4', 'done'), // its worktree record names the branch
        task('T-5', 'doing', { branch: 'feat/out' }),
        task('T-6', 'done'), // no branch at all: the page estimates it
        task('T-7', 'done', { branch: 'no-such-branch' }),
      ],
      { 'T-4': 'feat/in' },
    );
    expect(got.releases.map((x) => x.version)).toEqual(['0.1.0', '0.2.0']);
    expect(got.shipped).toEqual({ 'T-1': '0.1.0', 'T-2': '0.2.0', 'T-4': '0.2.0' });
    expect(got.pending).toEqual(['T-3']);
    // No branch name reaches git: only `for-each-ref` with commit ids git printed.
    const argv = rec.calls.flat();
    for (const name of ['feat/early', 'feat/in', 'feat/out', 'no-such-branch']) expect(argv).not.toContain(name);
    expect(rec.calls.every((c) => c[0] === 'for-each-ref')).toBe(true);
    // Asked again with nothing changed: no lookup runs (two listing calls only).
    rec.calls.length = 0;
    expect(await ask([task('T-1', 'done', { branch: 'feat/early' }), task('T-3', 'review', { branch: 'feat/out' })])).toMatchObject({ shipped: { 'T-1': '0.1.0' }, pending: ['T-3'] });
    expect(rec.calls.filter((c) => c.includes('--contains'))).toEqual([]);
  });

  it('a deleted branch keeps its recorded version; a moved tip is looked at again; a new release ends pending', async () => {
    const { r, ask } = project();
    const tasks = [task('T-1', 'done', { branch: 'feat/in' }), task('T-2', 'review', { branch: 'feat/out' })];
    expect(await ask(tasks)).toMatchObject({ shipped: { 'T-1': '0.2.0' }, pending: ['T-2'] });
    r.git(['branch', '-D', 'feat/in']);
    expect((await ask(tasks)).shipped).toEqual({ 'T-1': '0.2.0' });
    // feat/out's work is released in 0.3.0.
    r.git(['merge', '-q', '--ff-only', 'feat/out']);
    r.tag('v0.3.0', '2026-11-05T11:00:00Z', true);
    expect(await ask(tasks)).toMatchObject({ shipped: { 'T-1': '0.2.0', 'T-2': '0.3.0' }, pending: [] });
    // More work on feat/out after 0.3.0: its new tip is in no release.
    r.git(['checkout', '-q', 'feat/out']);
    r.commit('c4', '2026-11-06T10:00:00Z');
    r.git(['checkout', '-q', 'main']);
    expect(await ask(tasks)).toMatchObject({ shipped: { 'T-1': '0.2.0' }, pending: ['T-2'] });
  });

  it('at most maxLookups lookups, the newest issues first; the rest the next time', async () => {
    const { rec, ask } = project();
    const tasks = [
      task('OLD', 'done', { branch: 'feat/early', updatedAt: '2026-11-01T00:00:00Z' }),
      task('NEW', 'done', { branch: 'feat/in', updatedAt: '2026-11-09T00:00:00Z' }),
    ];
    expect((await ask(tasks, {}, 1)).shipped).toEqual({ NEW: '0.2.0' });
    expect(rec.calls.filter((c) => c.includes('--contains'))).toHaveLength(1);
    expect((await ask(tasks, {}, 1)).shipped).toEqual({ NEW: '0.2.0', OLD: '0.1.0' });
  });

  it('a failed lookup is recorded nowhere and answers nothing; the next request looks again', async () => {
    const { r, record, rec } = project();
    let fail = true;
    const run: typeof r.run = (cwd, args, opts) =>
      fail && args.includes('--contains')
        ? Promise.resolve({ code: null, stdout: Buffer.alloc(0), stderr: '', capped: false, timedOut: true })
        : rec.run(cwd, args, opts);
    const tasks = [task('T-2', 'review', { branch: 'feat/out' }), task('T-1', 'done', { branch: 'feat/in' })];
    const ask = () => taskReleases({ run, top: r.folder, project: 'alpha', tasks, branchOf: () => undefined, record });
    // Neither shipped nor pending (the page estimates), and nothing recorded.
    expect(await ask()).toMatchObject({ shipped: {}, pending: [] });
    expect(record.read('alpha')).toEqual({});
    rec.calls.length = 0;
    fail = false;
    expect(await ask()).toMatchObject({ shipped: { 'T-1': '0.2.0' }, pending: ['T-2'] });
    expect(rec.calls.filter((c) => c.includes('--contains'))).toHaveLength(2);
  });

  it('a failed lookup counts toward the cap', async () => {
    const { r, rec, record } = project();
    let contains = 0;
    const run: typeof r.run = (cwd, args, opts) => {
      if (!args.includes('--contains')) return rec.run(cwd, args, opts);
      contains++;
      return Promise.resolve({ code: 128, stdout: Buffer.alloc(0), stderr: 'boom', capped: false, timedOut: false });
    };
    const tasks = [task('A', 'done', { branch: 'feat/in', updatedAt: '2026-11-09T00:00:00Z' }), task('B', 'done', { branch: 'feat/early', updatedAt: '2026-11-08T00:00:00Z' })];
    const got = await taskReleases({ run, top: r.folder, project: 'alpha', tasks, branchOf: () => undefined, record, maxLookups: 1 });
    expect(got).toMatchObject({ shipped: {}, pending: [] });
    expect(contains).toBe(1);
  });

  it('no release: nothing looked at, nothing recorded', async () => {
    const r = repo();
    r.commit('c1', '2026-11-01T10:00:00Z');
    r.git(['branch', 'feat/x']);
    const file = path.join(r.root, 'config', 'task-releases.json');
    const rec = recording(r.run);
    const got = await taskReleases({ run: rec.run, top: r.folder, project: 'alpha', tasks: [task('T-1', 'done', { branch: 'feat/x' })], branchOf: () => undefined, record: new ReleaseRecord(file) });
    expect(got).toEqual({ releases: [], shipped: {}, pending: [] });
    expect(rec.calls).toHaveLength(1);
    expect(fs.existsSync(file)).toBe(false);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('T-285: a file that cannot be read is not written over; the new entry is dropped', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agty-rel-'));
    cleanup.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, 'task-releases.json');
    const record = new ReleaseRecord(file);
    record.write('alpha', { 'T-1': { tip: 'a'.repeat(40), version: '1.0.0' } });
    const before = fs.readFileSync(file, 'utf-8');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    fs.chmodSync(file, 0o000);
    try {
      record.write('beta', { 'T-2': { tip: 'b'.repeat(40) } });
    } finally {
      fs.chmodSync(file, 0o600);
      warn.mockRestore();
    }
    expect(fs.readFileSync(file, 'utf-8')).toBe(before);
  });

  it('an unreadable record is empty', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agty-rel-'));
    cleanup.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, 'task-releases.json');
    fs.writeFileSync(file, '{ not json');
    const record = new ReleaseRecord(file);
    expect(record.read('alpha')).toEqual({});
    record.write('alpha', { 'T-1': { tip: 'a'.repeat(40), version: '1.0.0' } });
    fs.writeFileSync(file, JSON.stringify({ alpha: { 'T-1': { tip: 1 }, 'T-2': { tip: 'b'.repeat(40), version: '2.0.0' } }, beta: [] }));
    expect(record.read('alpha')).toEqual({ 'T-2': { tip: 'b'.repeat(40), version: '2.0.0' } });
    expect(record.read('beta')).toEqual({});
  });
});

describe.skipIf(!GIT_AVAILABLE)('the taskReleases request', () => {
  function manager() {
    const r = repo();
    r.commit('c1', '2026-11-01T10:00:00Z');
    r.git(['branch', 'feat/a']);
    r.tag('v1.0.0', '2026-11-01T11:00:00Z');
    const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'agty-plain-'));
    cleanup.push(() => fs.rmSync(plain, { recursive: true, force: true }));
    const rec = recording(r.run);
    const mgr = new RepoManager({
      projects: () => [
        { name: 'alpha', folder: r.folder },
        { name: 'plain', folder: plain },
      ],
      readOnly: false,
      configDir: path.join(r.root, 'config'),
      run: rec.run,
      pollMs: 60_000,
      tasks: (name) => (name === 'alpha' ? [task('T-1', 'done', { branch: 'feat/a' })] : []),
    });
    cleanup.push(() => mgr.dispose());
    const sent: Array<Record<string, unknown>> = [];
    const handle = (msg: Record<string, unknown>, privileged = true) => mgr.onClientMessage(msg, (m) => void sent.push(m), privileged);
    const answer = async (requestId: string) => {
      await vi.waitFor(() => expect(sent.find((m) => m.requestId === requestId)).toBeDefined(), { timeout: 30_000 });
      return sent.find((m) => m.requestId === requestId)!;
    };
    return { handle, sent, answer, rec };
  }

  it('answers once to the sender: the releases, an unknown project, a folder without a repository', async () => {
    const { handle, answer, sent } = manager();
    expect(handle({ type: 'taskReleases', requestId: 'a', project: 'alpha' })).toBe(true);
    expect(await answer('a')).toEqual({
      type: 'taskReleasesResult',
      requestId: 'a',
      project: 'alpha',
      ok: true,
      releases: [{ version: '1.0.0', at: '2026-11-01T10:00:00.000Z' }],
      shipped: { 'T-1': '1.0.0' },
      pending: [],
    });
    handle({ type: 'taskReleases', requestId: 'b', project: 'nope' });
    expect(await answer('b')).toMatchObject({ ok: false, errorCode: 'project_unregistered' });
    handle({ type: 'taskReleases', requestId: 'c', project: 'plain' });
    expect(await answer('c')).toMatchObject({ ok: false, errorCode: 'git_not_repo' });
    expect(sent).toHaveLength(3);
  });

  it('requests that overlap share one run; a later one runs again', async () => {
    const { handle, answer, rec } = manager();
    const lookups = () => rec.calls.filter((c) => c.includes('--contains')).length;
    const listings = () => rec.calls.filter((c) => c.includes('--sort=-creatordate')).length;
    handle({ type: 'taskReleases', requestId: 'a', project: 'alpha' });
    handle({ type: 'taskReleases', requestId: 'b', project: 'alpha' });
    const [a, b] = [await answer('a'), await answer('b')];
    expect(a).toMatchObject({ ok: true, shipped: { 'T-1': '1.0.0' } });
    expect({ ...b, requestId: 'a' }).toEqual(a);
    expect(b.requestId).toBe('b');
    expect([lookups(), listings()]).toEqual([1, 1]);
    // Settled: the next request is a run of its own (the record answers the lookup, the tags are listed again).
    handle({ type: 'taskReleases', requestId: 'c', project: 'alpha' });
    expect(await answer('c')).toMatchObject({ ok: true, shipped: { 'T-1': '1.0.0' } });
    expect([lookups(), listings()]).toEqual([1, 2]);
  });

  it('a malformed request is dropped; an unprivileged one gets nothing', async () => {
    const { handle, sent } = manager();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    cleanup.push(() => warn.mockRestore());
    for (const msg of [
      { type: 'taskReleases', project: 'alpha' },
      { type: 'taskReleases', requestId: '', project: 'alpha' },
      { type: 'taskReleases', requestId: 'x'.repeat(129), project: 'alpha' },
      { type: 'taskReleases', requestId: 'x', project: '' },
      { type: 'taskReleases', requestId: 'x', project: 7 },
    ])
      expect(handle(msg)).toBe(true);
    handle({ type: 'taskReleases', requestId: 'y', project: 'alpha' }, false);
    await new Promise((res) => setTimeout(res, 300));
    expect(sent).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(5);
  });
});

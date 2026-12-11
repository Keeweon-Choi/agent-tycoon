import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';

const require = createRequire(import.meta.url);
const backup = require('./agty-backup.js');
const MODES_ENTRY = backup.DELEGATION_MODES_ENTRY;

const now = () => Date.UTC(2026, 9, 24, 12, 34, 56);
const allowed = {
  'projects.json': 'projects', 'assignments.json': 'assignments', 'tasks.json': 'tasks',
  'groups/general/posts.json': 'group posts', 'groups/general/thread/a.json': 'nested post',
  'memos.json': 'memos', 'pins.json': 'pins', 'levels.json': 'levels',
  'characters.json': 'characters index', 'characters/ada.json': 'ada', 'characters/sub/bob.json': 'bob',
  'building.json': 'building', 'decor.json': 'decor', 'worktrees.json': 'worktrees',
  'job-history.json': 'history', 'rules-engine.md': 'rules', 'events.jsonl': 'event\n',
  'pixel-agents/layout.json': 'layout',
  // T-285: the owner's own data the backup used to leave out.
  'tasks.archive.jsonl': '{"id":"T-1"}\n', 'rules.md': 'global rules', 'groups.json': 'rooms',
  'review-notes.json': 'notes', 'protected-branches.json': 'branches', 'merge-history.json': 'merges', 'parties.json': 'parties',
  'ez-rules.json': 'ez', 'tracking.json': 'tracking', 'furniture/custom-chair-1/manifest.json': 'furniture manifest',
};

function put(home, relative, content) {
  const file = relative.startsWith('pixel-agents/')
    ? path.join(home, '.config', 'agent-tycoon', 'office', relative.slice('pixel-agents/'.length))
    : path.join(home, '.config', 'agent-tycoon', relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return file;
}

function get(home, relative) {
  return relative.startsWith('pixel-agents/')
    ? path.join(home, '.config', 'agent-tycoon', 'office', relative.slice('pixel-agents/'.length))
    : path.join(home, '.config', 'agent-tycoon', relative);
}

function seed() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agty-backup-'));
  for (const [relative, content] of Object.entries(allowed)) put(home, relative, content);
  for (const relative of [
    'agent-tokens.json', 'devices.json', 'passkeys.json', 'passkeys.json.old', 'sessions.json',
    'push.json', 'tls/key.pem', 'config.json', 'host.json', 'audit.jsonl', 'shells.json',
    'daemon.log', 'approvals.json', 'engine.sock', 'engine.state', 'inbox/message.json', 'queue/message.json',
    'typed/message.json', 'tasks.json.bak', 'projects.json.v0', 'mystery-secret.json',
  ]) put(home, relative, `SECRET-TOKEN-1234 in ${relative}`);
  return home;
}

function deps(home, extra = {}) {
  return { home, cwd: home, now, hostname: 'test-host', daemonRunning: async () => false, ...extra };
}

function archive(file) { return JSON.parse(zlib.gunzipSync(fs.readFileSync(file)).toString('utf8')); }
function writeArchive(file, value) { fs.writeFileSync(file, zlib.gzipSync(Buffer.from(JSON.stringify(value)))); }
function archiveEntry(data) {
  const bytes = Buffer.from(data);
  return { sha256: crypto.createHash('sha256').update(bytes).digest('hex'), size: bytes.length, data: bytes.toString('base64') };
}

function treeHash(root) {
  const parts = [];
  const walk = (directory, prefix = '') => {
    for (const name of fs.readdirSync(directory).sort()) {
      const file = path.join(directory, name); const relative = `${prefix}${name}`; const stat = fs.lstatSync(file);
      if (stat.isDirectory()) walk(file, `${relative}/`);
      else parts.push(`${relative}:${stat.mode & 0o777}:${crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')}`);
    }
  };
  walk(root);
  return crypto.createHash('sha256').update(parts.join('\n')).digest('hex');
}

test('backup contains the allow list only and no seeded secret', () => {
  const home = seed();
  try {
    const result = backup.backup(deps(home));
    const parsed = archive(result.file);
    assert.deepEqual(Object.keys(parsed.files).sort(), Object.keys(allowed).sort());
    assert.equal(parsed.format, backup.BACKUP_FORMAT);
    assert.equal(parsed.v, 1);
    assert.equal(parsed.sha256, crypto.createHash('sha256').update(backup.canonicalJson(parsed.files)).digest('hex'));
    assert.doesNotMatch(zlib.gunzipSync(fs.readFileSync(result.file)).toString('utf8'), /SECRET-TOKEN-1234/);
    assert.equal(fs.statSync(result.file).mode & 0o777, 0o600);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('after a full reset (the skip marker) a backup does not pick the kept ~/.pixel-agents layout up', () => {
  const home = seed();
  try {
    fs.rmSync(get(home, 'pixel-agents/layout.json'));
    const legacy = path.join(home, '.pixel-agents');
    fs.mkdirSync(legacy, { recursive: true });
    fs.writeFileSync(path.join(legacy, 'layout.json'), 'kept');
    assert.equal(archive(backup.backup(deps(home)).file).files['pixel-agents/layout.json'] !== undefined, true);
    fs.writeFileSync(path.join(home, '.config', 'agent-tycoon', 'office', 'pixel-agents-skipped'), '');
    assert.equal(Object.hasOwn(archive(backup.backup(deps(home)).file).files, 'pixel-agents/layout.json'), false);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('backup skips an oversized event log with a notice', () => {
  const home = seed();
  try {
    fs.truncateSync(get(home, 'events.jsonl'), backup.MAX_EVENTS_SIZE + 1);
    const result = backup.backup(deps(home));
    assert.ok(result.skipped.some((line) => line.includes('events.jsonl')));
    assert.equal(Object.hasOwn(archive(result.file).files, 'events.jsonl'), false);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('round trip restores records, saves replaced copies, and writes mode 0600', async () => {
  const home = seed();
  try {
    const made = backup.backup(deps(home));
    for (const relative of Object.keys(allowed)) put(home, relative, `changed: ${relative}`);
    const restored = await backup.restore(deps(home), { file: made.file, yes: true });
    assert.equal(restored.ok, true);
    for (const [relative, content] of Object.entries(allowed)) {
      assert.equal(fs.readFileSync(get(home, relative), 'utf8'), content);
      assert.equal(fs.readFileSync(path.join(restored.savedDirectory, relative), 'utf8'), `changed: ${relative}`);
      assert.equal(fs.statSync(get(home, relative)).mode & 0o777, 0o600);
    }
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('broken archives are refused before config changes', async () => {
  const home = seed();
  try {
    const made = backup.backup(deps(home));
    const original = archive(made.file);
    const cases = [
      ['truncated gzip', (file) => fs.writeFileSync(file, fs.readFileSync(made.file).subarray(0, 12))],
      ['bad JSON', (file) => fs.writeFileSync(file, zlib.gzipSync(Buffer.from('{')))],
      ['wrong format', (file) => writeArchive(file, { ...original, format: 'wrong' })],
      ['wrong version', (file) => writeArchive(file, { ...original, v: 2 })],
      ['file hash', (file) => writeArchive(file, { ...original, files: { ...original.files, 'projects.json': { ...original.files['projects.json'], sha256: '0'.repeat(64) } } })],
      ['top hash', (file) => writeArchive(file, { ...original, sha256: '0'.repeat(64) })],
      ['parent path', (file) => {
        const files = { '../evil': original.files['projects.json'] };
        writeArchive(file, { ...original, files, sha256: crypto.createHash('sha256').update(backup.canonicalJson(files)).digest('hex') });
      }],
      ['absolute path', (file) => {
        const files = { '/evil': original.files['projects.json'] };
        writeArchive(file, { ...original, files, sha256: crypto.createHash('sha256').update(backup.canonicalJson(files)).digest('hex') });
      }],
      ['not allowed', (file) => {
        const files = { 'agent-tokens.json': original.files['projects.json'] };
        writeArchive(file, { ...original, files, sha256: crypto.createHash('sha256').update(backup.canonicalJson(files)).digest('hex') });
      }],
    ];
    for (const [name, make] of cases) {
      const file = path.join(home, `${name.replaceAll(' ', '-')}.gz`);
      make(file);
      const before = treeHash(path.join(home, '.config', 'agent-tycoon'));
      const result = await backup.restore(deps(home), { file, yes: true });
      assert.equal(result.ok, false, name);
      assert.equal(treeHash(path.join(home, '.config', 'agent-tycoon')), before, name);
    }
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('restore refuses a running daemon and previews without --yes', async () => {
  const home = seed();
  try {
    const made = backup.backup(deps(home));
    put(home, 'projects.json', 'changed');
    const before = treeHash(path.join(home, '.config', 'agent-tycoon'));
    const running = await backup.restore(deps(home, { daemonRunning: async () => true }), { file: made.file, yes: true });
    assert.deepEqual(running, { ok: false, error: 'agty 를 멈춘 뒤 다시 하세요' });
    const preview = await backup.restore(deps(home), { file: made.file, yes: false });
    assert.equal(preview.preview, true);
    assert.ok(preview.lines.includes('바꿀 파일: projects.json'));
    assert.equal(treeHash(path.join(home, '.config', 'agent-tycoon')), before);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('restore preview does not create directories in an empty destination home', async () => {
  const source = seed();
  const destination = fs.mkdtempSync(path.join(os.tmpdir(), 'agty-restore-preview-'));
  try {
    const made = backup.backup(deps(source));
    const result = await backup.restore(deps(destination), { file: made.file, yes: false });
    assert.equal(result.preview, true);
    assert.deepEqual(fs.readdirSync(destination), []);
  } finally {
    fs.rmSync(source, { recursive: true, force: true });
    fs.rmSync(destination, { recursive: true, force: true });
  }
});

test('restore --yes into an empty home (a fresh install after uninstall --reset) creates the folders it needs', async () => {
  const source = seed();
  const destination = fs.mkdtempSync(path.join(os.tmpdir(), 'agty-restore-fresh-'));
  try {
    const made = backup.backup(deps(source));
    const result = await backup.restore(deps(destination), { file: made.file, yes: true });
    assert.equal(result.ok, true, result.error);
    for (const [relative, content] of Object.entries(allowed)) assert.equal(fs.readFileSync(get(destination, relative), 'utf8'), content);
  } finally {
    fs.rmSync(source, { recursive: true, force: true });
    fs.rmSync(destination, { recursive: true, force: true });
  }
});

test('a failed replacement restores the already-written originals', async () => {
  const home = seed();
  try {
    const made = backup.backup(deps(home));
    for (const relative of Object.keys(allowed)) put(home, relative, `changed: ${relative}`);
    const changed = treeHash(path.join(home, '.config', 'agent-tycoon'));
    let renames = 0;
    const failingFs = Object.create(fs);
    failingFs.renameSync = (...args) => {
      renames += 1;
      if (renames === 3) throw new Error('simulated rename failure');
      return fs.renameSync(...args);
    };
    const result = await backup.restore(deps(home, { fs: failingFs }), { file: made.file, yes: true });
    assert.equal(result.ok, false);
    for (const [relative] of Object.entries(allowed)) assert.equal(fs.readFileSync(get(home, relative), 'utf8'), `changed: ${relative}`);
    assert.notEqual(result.savedDirectory, undefined);
    assert.notEqual(treeHash(path.join(home, '.config', 'agent-tycoon')), changed, 'saved originals are retained after rollback');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('SPT-P1D: the spec Registry is in the archive by name; the match cache, its temp files and the hash key never are; a restore keeps the UIDs and drops the cache', async () => {
  const home = seed();
  const destination = fs.mkdtempSync(path.join(os.tmpdir(), 'agty-restore-spec-'));
  try {
    const registry = JSON.stringify({ v: 1, projectId: 'p_abcdefghij', docs: { d_aaaaaaaaaa: {} }, items: { r_bbbbbbbbbb: {} } });
    put(home, 'spec/p_abcdefghij/registry.json', registry);
    put(home, 'spec/p_abcdefghij/links.json', '{"v":1}');
    put(home, 'spec/p_abcdefghij/arch.json', '{"v":1,"rev":0}'); // SPT-P4B
    put(home, 'spec/p_abcdefghij/match-cache.json.gz', 'SECRET-TOKEN-1234 cached text');
    put(home, 'spec/p_abcdefghij/match-cache.json.gz.42.tmp', 'SECRET-TOKEN-1234 half written');
    put(home, 'spec/p_abcdefghij/notes.json', 'SECRET-TOKEN-1234 not on the list');
    put(home, 'spec/../spec.key', 'SECRET-TOKEN-1234 key');
    put(home, 'spec/not-an-id/registry.json', 'SECRET-TOKEN-1234 a folder that is no project');
    const made = backup.backup(deps(home));
    const names = Object.keys(archive(made.file).files).filter((n) => n.startsWith('spec'));
    assert.deepEqual(names.sort(), ['spec/p_abcdefghij/arch.json', 'spec/p_abcdefghij/links.json', 'spec/p_abcdefghij/registry.json']);
    assert.doesNotMatch(zlib.gunzipSync(fs.readFileSync(made.file)).toString('utf8'), /SECRET-TOKEN-1234/);
    // An archive that names the cache or the key is refused.
    assert.equal(backup.isAllowedPath('spec/p_abcdefghij/match-cache.json.gz'), false);
    assert.equal(backup.isAllowedPath('spec.key'), false);
    assert.equal(backup.isAllowedPath('spec/p_abcdefghij/../../tasks.json'), false);
    // Into another home: the Registry comes back byte for byte (its UIDs), 0600 in a 0700 folder.
    put(destination, 'spec/p_abcdefghij/match-cache.json.gz', 'stale cache of another registry');
    const restored = await backup.restore(deps(destination), { file: made.file, yes: true });
    assert.equal(restored.ok, true, restored.error);
    const file = get(destination, 'spec/p_abcdefghij/registry.json');
    assert.equal(fs.readFileSync(file, 'utf8'), registry);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.deepEqual(fs.readdirSync(path.dirname(file)).sort(), ['arch.json', 'links.json', 'registry.json']); // the stale cache went: rebuilt on the next read
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(destination, { recursive: true, force: true });
  }
});

test('an archive made by an older version (rules-engine.md) still restores', async () => {
  const source = seed();
  const destination = fs.mkdtempSync(path.join(os.tmpdir(), 'agty-restore-old-'));
  try {
    const files = { 'rules-engine.md': archive(backup.backup(deps(source)).file).files['rules-engine.md'] };
    const file = path.join(destination, 'old.json.gz');
    writeArchive(file, { format: backup.BACKUP_FORMAT, v: 1, createdAt: 'x', host: 'h', files, sha256: crypto.createHash('sha256').update(backup.canonicalJson(files)).digest('hex') });
    const result = await backup.restore(deps(destination), { file, yes: true });
    assert.equal(result.ok, true, result.error);
    assert.equal(fs.readFileSync(get(destination, 'rules-engine.md'), 'utf8'), 'rules');
  } finally {
    fs.rmSync(source, { recursive: true, force: true });
    fs.rmSync(destination, { recursive: true, force: true });
  }
});

test('a file over the size cap is left out and named in skipped', () => {
  const home = seed();
  try {
    fs.truncateSync(get(home, 'tasks.archive.jsonl'), backup.MAX_FILE_SIZE + 1);
    const result = backup.backup(deps(home));
    assert.ok(result.skipped.some((line) => line.includes('tasks.archive.jsonl')), result.skipped.join('|'));
    assert.ok(result.lines.some((line) => line.includes('tasks.archive.jsonl')));
    assert.equal(Object.hasOwn(archive(result.file).files, 'tasks.archive.jsonl'), false);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('a restore refuses a path with a backslash (on Windows it climbs out of the folder) and writes nothing', async () => {
  const home = seed();
  try {
    const original = archive(backup.backup(deps(home)).file);
    for (const bad of ['furniture/..\\..\\x', 'characters/..\\..\\x', 'groups/a\\b']) {
      const files = { [bad]: original.files['projects.json'] };
      const file = path.join(home, 'backslash.gz');
      writeArchive(file, { ...original, files, sha256: crypto.createHash('sha256').update(backup.canonicalJson(files)).digest('hex') });
      const before = treeHash(path.join(home, '.config', 'agent-tycoon'));
      const result = await backup.restore(deps(home), { file, yes: true });
      assert.equal(result.ok, false, bad);
      assert.equal(treeHash(path.join(home, '.config', 'agent-tycoon')), before, bad);
    }
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('a file whose own name has a backslash is left out and named in skipped, so the archive restores', async () => {
  const home = seed();
  const destination = fs.mkdtempSync(path.join(os.tmpdir(), 'agty-restore-bs-'));
  try {
    put(home, 'furniture/a\\b', 'odd name');
    const made = backup.backup(deps(home));
    assert.ok(made.skipped.some((line) => line.includes('furniture/a\\b')), made.skipped.join('|'));
    assert.equal(Object.hasOwn(archive(made.file).files, 'furniture/a\\b'), false);
    const restored = await backup.restore(deps(destination), { file: made.file, yes: true });
    assert.equal(restored.ok, true, restored.error);
    assert.equal(fs.readFileSync(get(destination, 'projects.json'), 'utf8'), 'projects');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(destination, { recursive: true, force: true });
  }
});

test('approvals.json (waiting approvals; modes travel in their own entry) is not backed up, and a restore refuses an archive that names it', async () => {
  const home = seed();
  try {
    const made = backup.backup(deps(home));
    const original = archive(made.file);
    assert.equal(Object.hasOwn(original.files, 'approvals.json'), false);
    const files = { 'approvals.json': original.files['projects.json'] };
    const file = path.join(home, 'approvals.gz');
    writeArchive(file, { ...original, files, sha256: crypto.createHash('sha256').update(backup.canonicalJson(files)).digest('hex') });
    const before = treeHash(path.join(home, '.config', 'agent-tycoon'));
    assert.equal((await backup.restore(deps(home), { file, yes: true })).ok, false);
    assert.equal(treeHash(path.join(home, '.config', 'agent-tycoon')), before);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('backup carries only valid delegation modes, and restore replaces only those modes', async () => {
  const source = seed();
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'agty-modes-empty-'));
  const existing = fs.mkdtempSync(path.join(os.tmpdir(), 'agty-modes-existing-'));
  const broken = fs.mkdtempSync(path.join(os.tmpdir(), 'agty-modes-broken-'));
  try {
    put(source, 'approvals.json', JSON.stringify({
      v: 1,
      approvals: [{ id: 'ap-source', input: { title: 'this call must not enter the archive' } }],
      modes: { alpha: 'off', beta: 'reuse' },
      newWorkers: [{ project: 'alpha', name: 'worker-a', at: 1 }],
    }));
    const made = backup.backup(deps(source));
    const archived = archive(made.file);
    assert.deepEqual(JSON.parse(Buffer.from(archived.files[MODES_ENTRY].data, 'base64').toString('utf8')), {
      v: 1, modes: { alpha: 'off', beta: 'reuse' },
    });
    const bytes = zlib.gunzipSync(fs.readFileSync(made.file)).toString('utf8');
    assert.doesNotMatch(bytes, /ap-source/);
    assert.doesNotMatch(bytes, /this call must not enter the archive/);

    const fresh = await backup.restore(deps(empty), { file: made.file, yes: true });
    assert.equal(fresh.ok, true, fresh.error);
    assert.deepEqual(JSON.parse(fs.readFileSync(get(empty, 'approvals.json'), 'utf8')), {
      v: 1, approvals: [], modes: { alpha: 'off', beta: 'reuse' }, newWorkers: [],
    });

    const local = {
      v: 1,
      approvals: [{ id: 'ap-local', input: { title: 'keep this' } }],
      modes: { alpha: 'reuse', localOnly: 'off' },
      newWorkers: [{ project: 'local', name: 'worker-local', at: 2 }],
      future: 'kept',
    };
    put(existing, 'approvals.json', JSON.stringify(local));
    const replaced = await backup.restore(deps(existing), { file: made.file, yes: true });
    assert.equal(replaced.ok, true, replaced.error);
    assert.deepEqual(JSON.parse(fs.readFileSync(get(existing, 'approvals.json'), 'utf8')), {
      ...local, modes: { alpha: 'off', beta: 'reuse' },
    });
    assert.equal(fs.readFileSync(path.join(replaced.savedDirectory, 'approvals.json'), 'utf8'), JSON.stringify(local));

    put(broken, 'approvals.json', '{broken');
    // Nothing of an unreadable file can be kept, and the preview says so instead of promising it.
    const warned = await backup.restore(deps(broken), { file: made.file });
    assert.ok(warned.lines.includes('approvals.json을 읽을 수 없어 위임 모드만 담아 새로 만듭니다. 지금 파일은 restore-saved 폴더에 남깁니다'));
    assert.equal(warned.lines.some((line) => line.includes('그대로 둡니다')), false);
    const repaired = await backup.restore(deps(broken), { file: made.file, yes: true });
    assert.equal(repaired.ok, true, repaired.error);
    assert.deepEqual(JSON.parse(fs.readFileSync(get(broken, 'approvals.json'), 'utf8')), {
      v: 1, approvals: [], modes: { alpha: 'off', beta: 'reuse' }, newWorkers: [],
    });
    assert.equal(fs.readFileSync(path.join(repaired.savedDirectory, 'approvals.json'), 'utf8'), '{broken');
  } finally {
    fs.rmSync(source, { recursive: true, force: true });
    fs.rmSync(empty, { recursive: true, force: true });
    fs.rmSync(existing, { recursive: true, force: true });
    fs.rmSync(broken, { recursive: true, force: true });
  }
});

test('delegation-mode restore preview explains that approvals and today’s count stay', async () => {
  const source = seed();
  const destination = fs.mkdtempSync(path.join(os.tmpdir(), 'agty-modes-preview-'));
  try {
    put(source, 'approvals.json', JSON.stringify({ v: 1, approvals: [], modes: { alpha: 'off' }, newWorkers: [] }));
    const made = backup.backup(deps(source));
    put(destination, 'approvals.json', JSON.stringify({ v: 1, approvals: [], modes: {}, newWorkers: [] }));
    const before = fs.readFileSync(get(destination, 'approvals.json'), 'utf8');
    const preview = await backup.restore(deps(destination), { file: made.file, yes: false });
    assert.ok(preview.lines.includes('approvals.json의 위임 모드만 되돌리고 대기 중인 승인과 오늘의 새 Worker 수는 그대로 둡니다'));
    assert.equal(preview.lines.includes(`바꿀 파일: ${MODES_ENTRY}`), false);
    assert.equal(fs.readFileSync(get(destination, 'approvals.json'), 'utf8'), before);
  } finally {
    fs.rmSync(source, { recursive: true, force: true });
    fs.rmSync(destination, { recursive: true, force: true });
  }
});

test('a failed delegation-mode replacement puts approvals.json back from the saved folder', async () => {
  const source = seed();
  const destination = fs.mkdtempSync(path.join(os.tmpdir(), 'agty-modes-rollback-'));
  try {
    put(source, 'approvals.json', JSON.stringify({ v: 1, approvals: [], modes: { alpha: 'off' }, newWorkers: [] }));
    const original = archive(backup.backup(deps(source)).file);
    const files = { [MODES_ENTRY]: original.files[MODES_ENTRY] };
    const file = path.join(source, 'modes-only.gz');
    writeArchive(file, { ...original, files, sha256: crypto.createHash('sha256').update(backup.canonicalJson(files)).digest('hex') });
    const local = '{"v":1,"approvals":[{"id":"ap-local"}],"modes":{"local":"off"},"newWorkers":[]}';
    const target = put(destination, 'approvals.json', local);
    let failed = false;
    const failingFs = Object.create(fs);
    failingFs.chmodSync = (name, mode) => {
      if (!failed && name === target) {
        failed = true;
        throw new Error('simulated mode write failure');
      }
      return fs.chmodSync(name, mode);
    };
    const restored = await backup.restore(deps(destination, { fs: failingFs }), { file, yes: true });
    assert.equal(restored.ok, false);
    assert.equal(fs.readFileSync(target, 'utf8'), local);
    assert.equal(fs.readFileSync(path.join(restored.savedDirectory, 'approvals.json'), 'utf8'), local);
  } finally {
    fs.rmSync(source, { recursive: true, force: true });
    fs.rmSync(destination, { recursive: true, force: true });
  }
});

test('verifyArchive refuses malformed delegation-mode entries', () => {
  const home = seed();
  try {
    const original = archive(backup.backup(deps(home)).file);
    for (const [name, payload] of [
      ['third key', JSON.stringify({ v: 1, modes: {}, extra: true })],
      ['auto mode', JSON.stringify({ v: 1, modes: { alpha: 'auto' } })],
      ['array modes', JSON.stringify({ v: 1, modes: [] })],
      ['another version', JSON.stringify({ v: 2, modes: {} })],
      ['empty project name', JSON.stringify({ v: 1, modes: { '': 'off' } })],
      ['mode that is not a name', JSON.stringify({ v: 1, modes: { alpha: 1 } })],
      ['broken JSON', '{'],
    ]) {
      const files = { ...original.files, [MODES_ENTRY]: archiveEntry(payload) };
      const file = path.join(home, `${name}.gz`);
      writeArchive(file, { ...original, files, sha256: crypto.createHash('sha256').update(backup.canonicalJson(files)).digest('hex') });
      assert.throws(() => backup.verifyArchive(backup.realDeps(deps(home)), file), /delegation-modes\.json/, name);
    }
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('an archive without delegation modes leaves approvals.json byte for byte', async () => {
  const source = seed();
  const destination = fs.mkdtempSync(path.join(os.tmpdir(), 'agty-modes-old-'));
  try {
    const made = backup.backup(deps(source));
    const local = '{"v":1,"approvals":[{"id":"ap-local"}],"modes":{"local":"off"},"newWorkers":[]}';
    put(destination, 'approvals.json', local);
    const restored = await backup.restore(deps(destination), { file: made.file, yes: true });
    assert.equal(restored.ok, true, restored.error);
    assert.equal(fs.readFileSync(get(destination, 'approvals.json'), 'utf8'), local);
  } finally {
    fs.rmSync(source, { recursive: true, force: true });
    fs.rmSync(destination, { recursive: true, force: true });
  }
});

test('backup drops unsupported values from delegation modes', () => {
  const home = seed();
  try {
    put(home, 'approvals.json', JSON.stringify({
      v: 1, approvals: [], modes: { good: 'reuse', number: 1, automatic: 'auto', object: { mode: 'off' } }, newWorkers: [],
    }));
    const parsed = archive(backup.backup(deps(home)).file);
    assert.deepEqual(JSON.parse(Buffer.from(parsed.files[MODES_ENTRY].data, 'base64').toString('utf8')), {
      v: 1, modes: { good: 'reuse' },
    });
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

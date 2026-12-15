import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';

import { moveAside, writeJsonAtomic, writeTextAtomic } from './jsonFile.js';

const dirs: string[] = [];
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agty-json-file-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('writeTextAtomic', () => {
  it('writes text, replaces an older file, and leaves no temp file', () => {
    const dir = tempDir();
    const file = path.join(dir, 'state.txt');
    fs.writeFileSync(file, 'old');
    writeTextAtomic(file, new Uint8Array(Buffer.from('new')));
    expect(fs.readFileSync(file, 'utf8')).toBe('new');
    expect(fs.readdirSync(dir)).toEqual(['state.txt']);
  });

  it('makes a missing folder', () => {
    const dir = tempDir();
    const file = path.join(dir, 'missing', 'state.txt');
    writeTextAtomic(file, 'text');
    expect(fs.readFileSync(file, 'utf8')).toBe('text');
  });

  it.skipIf(process.platform === 'win32')('sets 0600 when the process temp file already exists', () => {
    const dir = tempDir();
    const file = path.join(dir, 'state.txt');
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, 'left over', { mode: 0o644 });
    fs.chmodSync(tmp, 0o644);
    writeTextAtomic(file, 'new');
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  });
});

describe('writeJsonAtomic', () => {
  it('keeps object bytes and the indent-zero form', () => {
    const dir = tempDir();
    const objectFile = path.join(dir, 'object.json');
    const compactFile = path.join(dir, 'compact.json');
    writeJsonAtomic(objectFile, { a: 1, b: ['two'] });
    writeJsonAtomic(compactFile, { a: 1 }, 0);
    expect(fs.readFileSync(objectFile, 'utf8')).toBe('{\n  "a": 1,\n  "b": [\n    "two"\n  ]\n}\n');
    expect(fs.readFileSync(compactFile, 'utf8')).toBe('{"a":1}\n');
  });
});

describe('moveAside', () => {
  it('moves a file aside and returns its path', () => {
    const dir = tempDir();
    const file = path.join(dir, 'broken.json');
    fs.writeFileSync(file, 'not json');
    const aside = moveAside(file);
    expect(aside).toMatch(/^.+broken\.json\.corrupt-\d+$/);
    expect(fs.existsSync(file)).toBe(false);
    expect(fs.readFileSync(aside!, 'utf8')).toBe('not json');
  });

  it('returns null for a missing file', () => {
    expect(moveAside(path.join(tempDir(), 'missing.json'))).toBeNull();
  });
});

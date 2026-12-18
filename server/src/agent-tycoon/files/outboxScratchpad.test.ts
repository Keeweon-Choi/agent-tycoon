// T-344: the session scratchpad a Lead's own transcript names (files/outbox.ts sessionScratchpads).
import { spawnSync } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, expect, it } from 'vitest';

import { sendOutbox } from './outbox.js';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
  'base64',
);
const MIB = 1024 * 1024;
const claudeRoot = () => path.join(os.tmpdir(), `claude-${process.getuid!()}`);
let project: string;
let outside: string;
let sessionFolders: string[];

beforeEach(() => {
  sessionFolders = [];
  project = fs.mkdtempSync(path.join(os.tmpdir(), 't344v-p-'));
  outside = fs.mkdtempSync(path.join(os.tmpdir(), 't344v-o-'));
  spawnSync('git', ['init', '-q'], { cwd: project });
});
afterEach(() => {
  for (const folder of sessionFolders) fs.rmSync(folder, { recursive: true, force: true });
  fs.rmSync(project, { recursive: true, force: true });
  fs.rmSync(outside, { recursive: true, force: true });
});

/** A session folder under <tmp>/claude-<uid>/s made by this test; `pad` false leaves the scratchpad out. */
const sessionFolder = () => {
  const sRoot = path.join(claudeRoot(), 's');
  fs.mkdirSync(sRoot, { recursive: true });
  const folder = fs.mkdtempSync(path.join(sRoot, 't344v-'));
  sessionFolders.push(folder);
  return folder;
};
const sessionPad = () => {
  const pad = path.join(sessionFolder(), 'scratchpad');
  fs.mkdirSync(pad);
  return pad;
};
const environment = (pad: string, extra: Record<string, unknown> = {}) => ({
  type: 'attachment',
  attachment: { type: 'environment', snapshot: { scratchpadDirectory: pad, ...extra } },
});
const record = (obj: unknown) => `${JSON.stringify(obj)}\n`;
const transcriptOf = (contents: string | Buffer, name = 'session.jsonl') => {
  const file = path.join(outside, name);
  fs.writeFileSync(file, contents);
  return file;
};
const png = (name: string, folder: string) => {
  const file = path.join(folder, name);
  fs.writeFileSync(file, PNG);
  return file;
};
/** One JSON line of exactly `bytes` bytes, newline included (bytes >= 40). */
const fillerLine = (bytes: number, key = 'message') => {
  const head = `{"type":"user","${key}":"`;
  const tail = '"}\n';
  return head + 'x'.repeat(bytes - head.length - tail.length) + tail;
};
/** Complete lines of exactly `bytes` bytes in all. */
const noise = (bytes: number) => {
  let out = '';
  while (bytes - out.length >= 2000) out += fillerLine(1000);
  return out + fillerLine(bytes - out.length);
};
const allowed = (file: string, transcript?: string) =>
  sendOutbox(project, file, transcript).path !== undefined;

it('allows the record straddling the 1 MiB chunk boundary', () => {
  const pad = sessionPad();
  const file = png('a.png', pad);
  const rec = record(environment(pad));
  const t = transcriptOf(noise(MIB - Math.floor(rec.length / 2)) + rec);
  expect(fs.readFileSync(t).indexOf(rec)).toBeLessThan(MIB);
  expect(fs.readFileSync(t).indexOf(rec) + rec.length).toBeGreaterThan(MIB);
  expect(allowed(file, t)).toBe(true);
});

it('allows the record when a newline is the last byte of chunk one, or the first byte of chunk two', () => {
  const pad = sessionPad();
  const file = png('a.png', pad);
  for (const [i, before] of [MIB, MIB + 1].entries()) {
    const t = transcriptOf(noise(before) + record(environment(pad)), `edge-${i}.jsonl`);
    expect(fs.readFileSync(t)[before - 1]).toBe(10);
    expect(allowed(file, t)).toBe(true);
  }
});

it('allows the record after a line whose 4-byte character is split by the chunk boundary', () => {
  const pad = sessionPad();
  const file = png('a.png', pad);
  const head = '{"type":"user","scratchpadDirectory":"';
  const prefix = noise(MIB - 1000);
  const line = head + 'x'.repeat(1000 - 2 - head.length) + '\u{1F600}' + '"}\n';
  const buf = Buffer.concat([Buffer.from(prefix + line), Buffer.from(record(environment(pad)))]);
  expect(buf.subarray(MIB - 2, MIB + 2).toString('utf8')).toBe('\u{1F600}');
  expect(allowed(file, transcriptOf(buf))).toBe(true);
});

it('allows the record whose own 3-byte character is split by the chunk boundary', () => {
  const pad = sessionPad();
  const file = png('a.png', pad);
  const rec = Buffer.from(record(environment(pad, { note: '\uAC00'.repeat(200) })));
  // The 101st of the 200 characters starts on the last byte of chunk one. The record names the scratchpad, so the
  // characters' alignment moved with the temp path's length (12-18: macOS's /var/folders put one wholly in chunk one).
  const start = MIB - 1 - (rec.indexOf(Buffer.from('\uAC00')) + 3 * 100);
  const buf = Buffer.concat([Buffer.from(noise(start)), rec]);
  const hangul = buf.indexOf(Buffer.from('\uAC00'), MIB - 3);
  expect(hangul).toBeGreaterThan(MIB - 3);
  expect(hangul).toBeLessThan(MIB);
  expect(allowed(file, transcriptOf(buf))).toBe(true);
});

it('CRLF line endings: the record is still read (JSON.parse takes the trailing \\r as whitespace)', () => {
  const pad = sessionPad();
  const file = png('a.png', pad);
  const t = transcriptOf(
    [JSON.stringify({ type: 'user', message: 'hi' }), JSON.stringify(environment(pad)), ''].join(
      '\r\n',
    ),
  );
  expect(allowed(file, t)).toBe(true);
});

it('refuses a symlink inside the named scratchpad pointing outside, as a file or as a folder', () => {
  const pad = sessionPad();
  const secret = png('secret.png', outside);
  fs.symlinkSync(secret, path.join(pad, 'link.png'));
  fs.symlinkSync(outside, path.join(pad, 'dir'));
  const t = transcriptOf(record(environment(pad)));
  expect(allowed(path.join(pad, 'link.png'), t)).toBe(false);
  expect(allowed(path.join(pad, 'dir', 'secret.png'), t)).toBe(false);
  expect(allowed(png('own.png', pad), t)).toBe(true);
});

it('refuses when the named scratchpad folder is itself a symlink to a folder outside <tmp>/claude-<uid>', () => {
  const target = path.join(outside, 'real');
  fs.mkdirSync(target);
  png('x.png', target);
  const pad = path.join(sessionFolder(), 'scratchpad');
  fs.symlinkSync(target, pad);
  const t = transcriptOf(record(environment(pad)));
  expect(allowed(path.join(pad, 'x.png'), t)).toBe(false);
});

// Bites negative control b (drop under(real, root)); the shipped "outside the Claude tmp root" case does not,
// because allowedSource's `inside(<tmp>/claude-<uid>/s)` gate already refuses that fixture's file.
it('refuses another session pad when the named scratchpad is a symlink to an ancestor of the Claude root', () => {
  const link = path.join(outside, 'scratchpad');
  fs.symlinkSync(os.tmpdir(), link);
  const other = png('other.png', sessionPad());
  expect(allowed(other, transcriptOf(record(environment(link))))).toBe(false);
});

it('refuses another session pad when the named scratchpad is a symlink to <tmp>/claude-<uid>/s', () => {
  const pad = path.join(sessionFolder(), 'scratchpad');
  fs.symlinkSync(path.join(claudeRoot(), 's'), pad);
  const other = png('other.png', sessionPad());
  expect(allowed(other, transcriptOf(record(environment(pad))))).toBe(false);
});

it('refuses on the next read after the transcript shrinks to a file without the record', () => {
  const pad = sessionPad();
  const file = png('a.png', pad);
  const t = transcriptOf(
    record({ type: 'user', message: 'x'.repeat(200) }) + record(environment(pad)),
  );
  expect(allowed(file, t)).toBe(true);
  fs.writeFileSync(t + '.new', record({ type: 'user', message: 'short' }));
  fs.renameSync(t + '.new', t);
  expect(allowed(file, t)).toBe(false);
});

it('refuses after another file is renamed over the transcript, even a longer one', () => {
  const pad = sessionPad();
  const file = png('a.png', pad);
  const t = transcriptOf(record(environment(pad)));
  expect(allowed(file, t)).toBe(true);
  fs.writeFileSync(t + '.new', record({ type: 'user', message: 'y'.repeat(2000) }));
  fs.renameSync(t + '.new', t);
  expect(allowed(file, t)).toBe(false);
});

it('refuses, without throwing, a transcript that is a directory or missing', () => {
  const pad = sessionPad();
  const file = png('a.png', pad);
  const dir = path.join(outside, 'dir.jsonl');
  fs.mkdirSync(dir);
  expect(allowed(file, dir)).toBe(false);
  expect(allowed(file, path.join(outside, 'missing.jsonl'))).toBe(false);
});

it.runIf(process.env.T344_FIFO)('fifo child', () => {
  const file = png('a.png', sessionPad());
  // A killed child runs no afterEach: the parent removes these.
  fs.writeFileSync(
    `${process.env.T344_FIFO}.dirs`,
    [project, outside, ...sessionFolders].join('\n'),
  );
  expect(allowed(file, process.env.T344_FIFO)).toBe(false);
});

it.skipIf(process.env.T344_FIFO)(
  'refuses, without hanging, a transcript that is a FIFO (child process, 10 s timeout)',
  () => {
    const fifo = path.join(outside, 'fifo.jsonl');
    expect(spawnSync('mkfifo', [fifo]).status).toBe(0);
    const start = performance.now();
    const child = spawnSync(
      process.execPath,
      [
        path.resolve(process.cwd(), '../node_modules/vitest/vitest.mjs'),
        'run',
        '--pool=threads',
        __filename,
        '-t',
        'fifo child',
      ],
      {
        cwd: process.cwd(),
        env: { ...process.env, T344_FIFO: fifo },
        timeout: 10_000,
        killSignal: 'SIGKILL',
        encoding: 'utf8',
      },
    );
    const ms = Math.round(performance.now() - start);
    // Unblock a reader still stuck in open(2), if any survived.
    try {
      fs.closeSync(fs.openSync(fifo, fs.constants.O_WRONLY | fs.constants.O_NONBLOCK));
    } catch {
      // No reader: nothing stuck.
    }
    for (const dir of fs.readFileSync(`${fifo}.dirs`, 'utf8').split('\n'))
      fs.rmSync(dir, { recursive: true, force: true });
    console.log(`T344 fifo child: status=${child.status} signal=${child.signal} ms=${ms}`);
    expect(child.signal).toBeNull();
    expect(child.status).toBe(0);
    expect(child.stdout).toContain('1 passed');
  },
  30_000,
);

it("allows a file in a scratchpad named by a record of Claude Code's real shape, only with its transcript", () => {
  const pad = sessionPad();
  const file = png('a.png', pad);
  const realRecord = {
    parentUuid: null,
    isSidechain: false,
    type: 'attachment',
    uuid: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    userType: 'external',
    entrypoint: 'cli',
    cwd: project,
    sessionId: crypto.randomUUID(),
    version: '2.1.340',
    gitBranch: 'main',
    dataFlowOn: true,
    attachment: {
      type: 'environment',
      snapshot: {
        workingDirectory: project,
        isWorktree: false,
        isGitRepo: true,
        additionalWorkingDirectories: [],
        platform: 'linux',
        shell: 'bash',
        osVersion: 'Linux',
        scratchpadDirectory: pad,
      },
    },
    rendered: [{ type: 'text', text: `- Scratchpad directory: ${pad}` }],
    renderedRole: 'user',
  };
  const t = transcriptOf(record(realRecord), 'real.jsonl');
  expect(allowed(file)).toBe(false);
  expect(allowed(file, t)).toBe(true);
});

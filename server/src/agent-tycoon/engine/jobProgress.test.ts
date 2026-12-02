import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';

import { parseTqdm, parseTqdmBars, readLogTail, TQDM_SEGMENT_MAX } from './jobProgress.js';

describe('tqdm progress', () => {
  it('takes the last \\r segment of the log', () => {
    const log =
      'epoch 1\r  1%|          | 1/100 [00:00<01:00,  1.00it/s]\r train:  46%|████▌     | 460/1000 [01:23<01:40,  5.41it/s]\n';
    expect(parseTqdm(log)).toEqual({
      label: 'train',
      pct: 46,
      count: '460/1000',
      elapsed: '01:23',
      eta: '01:40',
      rate: '5.41it/s',
      postfix: null,
    });
  });
  it('parses the spec example and a bar without a label', () => {
    expect(parseTqdm('label: 45%|███▌ | 450/1000 [01:23<01:41, 5.4it/s]')).toEqual({
      label: 'label',
      pct: 45,
      count: '450/1000',
      elapsed: '01:23',
      rate: '5.4it/s',
      eta: '01:41',
      postfix: null,
    });
    expect(parseTqdm(' 7%|▋         | 7/100 [00:01<00:13,  6.95it/s]\n')).toEqual({
      label: null,
      pct: 7,
      count: '7/100',
      elapsed: '00:01',
      eta: '00:13',
      rate: '6.95it/s',
      postfix: null,
    });
  });
  it('keeps every printed tqdm field', () => {
    expect(
      parseTqdm('train:  37%|███▋      | 1480/4000 [12:31<21:19,  1.97it/s, loss=0.412]'),
    ).toEqual({
      label: 'train',
      pct: 37,
      count: '1480/4000',
      elapsed: '12:31',
      eta: '21:19',
      rate: '1.97it/s',
      postfix: 'loss=0.412',
    });
    expect(parseTqdm('train:  24%|██▍       | 1.20k/5.00k [00:03<?, ?it/s]')).toEqual({
      label: 'train',
      pct: 24,
      count: '1.20k/5.00k',
      elapsed: '00:03',
      eta: '?',
      rate: '?it/s',
      postfix: null,
    });
  });
  it('returns null when the tail is not a bar', () => {
    expect(parseTqdm('epoch 3 done\n')).toBeNull();
    expect(parseTqdm('')).toBeNull();
  });

  it('guards a long pipe-free segment before the tqdm pattern', () => {
    const line = '{ "event": "log", "values": ' + 'value: detail '.repeat(5_000) + '}';
    expect(line.length).toBeGreaterThan(64 * 1024);
    expect(parseTqdmBars(line)).toEqual([]);
  });

  it('does not parse a bar beyond the documented segment limit', () => {
    const bar = 'train:  24%|██▍       | 24/100 [00:02<00:06, 12.00it/s]';
    expect(parseTqdm(`${'x'.repeat(TQDM_SEGMENT_MAX - bar.length + 1)}${bar}`)).toBeNull();
  });
});

describe('tqdm bars', () => {
  it('keeps sequential bars in first-seen order', () => {
    expect(
      parseTqdmBars(
        'train: 100%|██████████| 100/100 [01:00<00:00, 1.67it/s]\nval:  12%|█▏        | 60/500 [00:10<01:13, 6.00it/s]',
      ),
    ).toMatchObject([
      { label: 'train', pct: 100 },
      { label: 'val', pct: 12 },
    ]);
  });

  it('keeps the last state of one refreshed bar', () => {
    expect(
      parseTqdmBars(
        'train:  12%|█▏        | 12/100 [00:01<00:08, 12.00it/s]\rtrain:  37%|███▋      | 37/100 [00:03<00:05, 12.33it/s]',
      ),
    ).toMatchObject([{ label: 'train', pct: 37, count: '37/100' }]);
  });

  it('groups Lightning epoch names while keeping a validation bar', () => {
    expect(
      parseTqdmBars(
        'Epoch 2: 100%|██████████| 100/100 [01:00<00:00, 1.67it/s]\nEpoch 3:  37%|███▋      | 37/100 [00:20<00:34, 1.85it/s]\nValidation DataLoader 0:  12%|█▏        | 12/100 [00:02<00:15, 6.00it/s]',
      ),
    ).toMatchObject([
      { label: 'Epoch 3', pct: 37 },
      { label: 'Validation DataLoader 0', pct: 12 },
    ]);
  });

  it('strips pseudo-terminal cursor sequences from nested bars', () => {
    const bars = parseTqdmBars(
      'Epoch 3:  37%|███▋      | 37/100 [00:20<00:34, 1.85it/s]\ntrain:  12%|█▏        | 12/100 [00:01<00:08, 12.00it/s]\x1b[A\rtrain:  24%|██▍       | 24/100 [00:02<00:06, 12.00it/s]',
    );
    expect(bars).toMatchObject([
      { label: 'Epoch 3', pct: 37 },
      { label: 'train', pct: 24 },
    ]);
    expect(bars.every((bar) => !bar.label?.includes('\x1b'))).toBe(true);
  });

  it('groups unlabelled bars with the empty key', () => {
    expect(
      parseTqdmBars(
        ' 12%|█▏        | 12/100 [00:01<00:08, 12.00it/s]\r 24%|██▍       | 24/100 [00:02<00:06, 12.00it/s]',
      ),
    ).toMatchObject([{ label: null, pct: 24 }]);
  });

  it.each([
    '37%| done',
    'progress 37% (1480/4000)',
    'https://example.com/a%7Cb|c| 3/4 [x<y]',
    '1480it [00:12, 119.3it/s]',
    '',
  ])('rejects look-alike %j', (line) => {
    expect(parseTqdmBars(line)).toEqual([]);
  });
});

describe('readLogTail', () => {
  it('starts at a line start when the read did not begin at offset 0 (S8.5)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tail-'));
    try {
      const file = path.join(dir, 'job.log');
      const line = 'DB_PASSWORD=made-up-not-real-value\n';
      fs.writeFileSync(file, `${line}${line}${line}`);
      // 40 bytes back from the end falls inside the second line's name.
      const tail = readLogTail(file, 40);
      expect(tail).toBe(line);
      expect(readLogTail(file, 4096)).toBe(`${line}${line}${line}`);
      expect(readLogTail(path.join(dir, 'missing.log'))).toBe('');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

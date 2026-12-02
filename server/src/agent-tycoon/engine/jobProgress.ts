/**
 * Job progress (T-0019): the tail of a job's log, and the tqdm bar in it.
 */
import * as fs from 'fs';

import type { JobProgress } from '../../../../core/src/messages.js';

const LOG_TAIL_BYTES = 8 * 1024;
const ANSI_ESCAPE_PATTERN = /\x1b\[[0-9;?]*[A-Za-z]/g;
const TQDM_MARKER = '%|';
export const TQDM_SEGMENT_MAX = 2_000;
// `[^|]*` can backtrack quadratically on long pipe-free text (64 KB measured at 423 ms); tqdm lines are a few hundred characters.
const TQDM_PATTERN =
  /(?:^|\s)(?:([^|]*?):\s*)?(\d{1,3})%\|[^|]*\|\s*(\d+(?:\.\d+)?[kMG]?\/\d+(?:\.\d+)?[kMG]?)\s*\[([^<\]]*)<([^,\]]*)(?:,\s*([^,\]]*))?(?:,\s*([^\]]*))?\]/;

/**
 * Last 8 KB of a log file, or '' when unreadable. A read that did not begin at offset 0 starts inside a
 * line, and masking cannot see the name a cut `NAME=value` lost, so its first partial line is dropped
 * (S8.5).
 */
export function readLogTail(file: string, bytes = LOG_TAIL_BYTES): string {
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const size = fs.fstatSync(fd).size;
      const len = Math.min(size, bytes);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, size - len);
      const text = buf.toString('utf-8');
      return len < size ? text.slice(text.search(/[\r\n]/) + 1 || text.length) : text;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return '';
  }
}

/**
 * Progress from the tail of a job log: the last non-empty `\r`/`\n` segment,
 * parsed as a tqdm bar `label: 45%|███▌ | 450/1000 [01:23<01:41, 5.4it/s]`.
 */
export function parseTqdm(logTail: string): JobProgress | null {
  const seg = logTail
    .replace(ANSI_ESCAPE_PATTERN, '')
    .split(/[\r\n]/)
    .reverse()
    .find((s) => s.trim());
  return seg ? parseTqdmSegment(seg) : null;
}

/** Every tqdm bar seen in a log tail, retaining first-seen bar order. */
export function parseTqdmBars(logTail: string): JobProgress[] {
  const bars = new Map<string, JobProgress>();
  for (const segment of logTail.replace(ANSI_ESCAPE_PATTERN, '').split(/[\r\n]/)) {
    const progress = parseTqdmSegment(segment);
    if (progress) bars.set(tqdmBarKey(progress.label), progress);
  }
  return [...bars.values()];
}

function parseTqdmSegment(segment: string): JobProgress | null {
  if (!segment.includes(TQDM_MARKER) || segment.length > TQDM_SEGMENT_MAX) return null;
  const m = TQDM_PATTERN.exec(segment);
  if (!m) return null;
  return {
    label: m[1]?.trim() || null,
    pct: Number(m[2]),
    count: m[3] || null,
    elapsed: m[4]?.trim() || null,
    eta: m[5]?.trim() || null,
    rate: m[6]?.trim() || null,
    postfix: m[7]?.trim() || null,
  };
}

/** The stable identity of a bar whose generated label may include a counter. */
export function tqdmBarKey(label: string | null | undefined): string {
  return (label ?? '').replace(/\d+/g, '#').trim();
}

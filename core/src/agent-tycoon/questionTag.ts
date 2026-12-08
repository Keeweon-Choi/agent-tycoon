/**
 * Question tags: an agent ends a question to the owner with `⟨q:name⟩` and, asking it again, writes a
 * one-line summary and the same tag. The messenger draws the tag as a chip that jumps to the message it
 * first appeared in. Pure.
 */

import { ASKED_PARTS_MAX } from '../constants.js';

/** A tag: lower-case English letters, digits and "-", 2 to 24 characters. */
export const QUESTION_TAG = /⟨q:([a-z0-9-]{2,24})⟩/g;

/** Fenced blocks and inline spans: tags in code are examples, not questions. */
export const CODE_CONTENT = /```[\s\S]*?```|`[^`\n]*`/g;

/** Remove markdown marks which do not belong in a question-card request. */
function withoutLineMarks(line: string): string {
  return line.replace(/^\s*(?:>\s*)*(?:#{1,6} )?(?:(?:[-*+•]|\d+[.)]) )?/, '').trim();
}

/** Whether a marked line has words other than its question tags. */
function hasWords(line: string): boolean {
  return withoutLineMarks(line).replace(QUESTION_TAG, '').trim().length > 0;
}

/**
 * The asking parts of a text: each tagged line through its final tag, with markdown marks removed.
 * Tags by themselves borrow the nearest preceding line with words. One pass forward (T-242: the daemon
 * runs it on every contacts republish while a Lead waits), at most `max` parts with words (each one may
 * repeat a borrowed line: an unbounded count of them is a text's length times a line's).
 */
export function askedParts(text: string, max = ASKED_PARTS_MAX): string[] {
  const codeMasked = text.replace(CODE_CONTENT, (content) => content.replace(/[^\n]/g, ' '));
  const lines = text.split('\n');
  const maskedLines = codeMasked.split('\n');
  const parts: string[] = [];
  /** The nearest line above with words, as the scan goes. */
  let previous = '';
  let worded = 0;

  for (let index = 0; index < lines.length && worded < max; index += 1) {
    const tags = [...maskedLines[index].matchAll(QUESTION_TAG)];
    const lastTag = tags.at(-1);
    if (lastTag && lastTag.index !== undefined) {
      const tagEnd = lastTag.index + lastTag[0].length;
      const beforeTag = withoutLineMarks(lines[index].slice(0, lastTag.index));
      const tag = lines[index].slice(lastTag.index, tagEnd);
      if (beforeTag) parts.push(withoutLineMarks(lines[index].slice(0, tagEnd)));
      else parts.push(previous ? `${previous} ${tag}` : tag);
      if (beforeTag || previous) worded += 1;
    }
    if (hasWords(lines[index])) previous = withoutLineMarks(lines[index]);
  }

  return parts;
}

/** A line that asks: it ends with a question mark, trailing marks and white space aside. */
const ASKS = /[?？][\s*_~`'")\]>]*$/;

/**
 * T-242: what a text asks, the one answer the 알림 window, the bell and the messenger's question card
 * share: its tagged parts (`askedParts`; several as a list); else from its last line that ends with a
 * question mark (outside code) to the end ("Which one?" and the list under it); else its last
 * paragraph. The first line is the one that asks. Pure; each caller cuts it with `cutAsked`.
 */
export function whatItAsks(text: string): string {
  // Tagged parts with no words once the tags are out (a tag with nothing above it) ask nothing readable.
  const parts = askedParts(text).filter((part) => stripQuestionTags(part).trim());
  if (parts.length) return parts.length === 1 ? parts[0] : parts.map((part) => `- ${part}`).join('\n');
  const lines = text.split('\n');
  const masked = text.replace(CODE_CONTENT, (content) => content.replace(/[^\n]/g, ' ')).split('\n');
  for (let i = masked.length - 1; i >= 0; i -= 1)
    if (ASKS.test(masked[i].trimEnd()) && masked[i].trim()) return lines.slice(i).join('\n').trim();
  return text.trim().split(/\n\s*\n/).at(-1)?.trim() ?? '';
}

/**
 * What `whatItAsks` gave, cut to `max` in the caller's measure (`size`: characters, units, sentences):
 * the first line, the one that asks, is kept (cut at its front by `cutFront` only when it alone is too
 * long: its question is at its end); the lines after it are cut at the tail, a `…` line where they are.
 */
export function cutAsked(
  asked: string,
  max: number,
  size: (text: string) => number,
  cutFront: (line: string, max: number) => string,
): string {
  const [first, ...rest] = asked.split('\n');
  const kept = [size(first) > max ? cutFront(first, max) : first];
  let used = size(kept[0]);
  for (const line of rest) {
    used += size(`\n${line}`); // each line once: `size` is additive over lines (linear, T-242)
    if (used > max) return `${kept.join('\n')}\n…`;
    kept.push(line);
  }
  return kept.join('\n');
}

/** The text cut at its tags: plain strings between, and `{ tag }` for each tag's name. */
export function splitQuestionTags(text: string): Array<string | { tag: string }> {
  const parts: Array<string | { tag: string }> = [];
  let at = 0;
  for (const m of text.matchAll(QUESTION_TAG)) {
    if (m.index > at) parts.push(text.slice(at, m.index));
    parts.push({ tag: m[1] });
    at = m.index + m[0].length;
  }
  if (at < text.length) parts.push(text.slice(at));
  return parts;
}

/** The text without its tags (previews and notice lines). */
export function stripQuestionTags(text: string): string {
  return text.replace(QUESTION_TAG, '');
}

/** The text a search for this tag looks for. */
export const tagText = (name: string): string => `⟨q:${name}⟩`;

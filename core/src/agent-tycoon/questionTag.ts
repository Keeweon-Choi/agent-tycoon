/**
 * Question tags: an agent ends a question to the owner with `⟨q:name⟩` and, asking it again, writes a
 * one-line summary and the same tag. The messenger draws the tag as a chip that jumps to the message it
 * first appeared in. Pure.
 */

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
 * Tags by themselves borrow the nearest preceding line with words.
 */
export function askedParts(text: string): string[] {
  const codeMasked = text.replace(CODE_CONTENT, (content) => content.replace(/[^\n]/g, ' '));
  const lines = text.split('\n');
  const maskedLines = codeMasked.split('\n');
  const parts: string[] = [];

  for (let index = 0; index < lines.length; index += 1) {
    const tags = [...maskedLines[index].matchAll(QUESTION_TAG)];
    const lastTag = tags.at(-1);
    if (!lastTag || lastTag.index === undefined) continue;

    const tagEnd = lastTag.index + lastTag[0].length;
    const beforeTag = withoutLineMarks(lines[index].slice(0, lastTag.index));
    if (beforeTag) {
      parts.push(withoutLineMarks(lines[index].slice(0, tagEnd)));
      continue;
    }

    const tag = lines[index].slice(lastTag.index, tagEnd);
    let previous = '';
    for (let prior = index - 1; prior >= 0; prior -= 1) {
      if (hasWords(lines[prior])) {
        previous = withoutLineMarks(lines[prior]);
        break;
      }
    }
    parts.push(previous ? `${previous} ${tag}` : tag);
  }

  return parts;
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

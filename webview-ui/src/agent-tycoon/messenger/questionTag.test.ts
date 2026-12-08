import { describe, expect, it } from 'vitest';

import { plainText } from '../../../../core/src/agent-tycoon/plainText.js';
import {
  askedParts,
  cutAsked,
  splitQuestionTags,
  stripQuestionTags,
  tagText,
  whatItAsks,
} from '../../../../core/src/agent-tycoon/questionTag.js';

describe('question tags', () => {
  it('reads a valid name', () => {
    expect(splitQuestionTags('Merge now? \u27e8q:merge-order\u27e9')).toEqual([
      'Merge now? ',
      { tag: 'merge-order' },
    ]);
  });

  it('reads several, in order, with the text between', () => {
    expect(splitQuestionTags('\u27e8q:aa\u27e9 and \u27e8q:b2-c\u27e9.')).toEqual([
      { tag: 'aa' },
      ' and ',
      { tag: 'b2-c' },
      '.',
    ]);
  });

  it('leaves a wrong name as written', () => {
    for (const bad of [
      '\u27e8q:a\u27e9', // 1 character
      `\u27e8q:${'a'.repeat(25)}\u27e9`, // 25 characters
      '\u27e8q:Upper\u27e9',
      '\u27e8q:snake_case\u27e9',
      '\u27e8q:\u27e9',
      '<q:abc>',
      '\u27e8x:abc\u27e9',
    ]) {
      expect(splitQuestionTags(bad)).toEqual([bad]);
    }
    expect(splitQuestionTags(`\u27e8q:${'a'.repeat(24)}\u27e9`)).toEqual([{ tag: 'a'.repeat(24) }]);
  });

  it('strips tags for previews, in plain text too', () => {
    expect(stripQuestionTags('Ship it? \u27e8q:ship-it\u27e9')).toBe('Ship it? ');
    expect(plainText('**Ship it?** \u27e8q:ship-it\u27e9')).toBe('Ship it?');
  });

  it('the search text is the tag as written', () => {
    expect(tagText('ship-it')).toBe('\u27e8q:ship-it\u27e9');
  });

  it('takes a tagged line through its tag', () => {
    expect(askedParts('Completed the draft.\n\nShould I send it now? ⟨q:send-draft⟩')).toEqual([
      'Should I send it now? ⟨q:send-draft⟩',
    ]);
  });

  it('takes every tagged numbered line', () => {
    expect(askedParts('1. Should I add the banner? ⟨q:banner-add⟩\n2. Should I keep the badge? ⟨q:badge-keep⟩')).toEqual([
      'Should I add the banner? ⟨q:banner-add⟩',
      'Should I keep the badge? ⟨q:badge-keep⟩',
    ]);
  });

  it('ignores tags in inline and fenced code', () => {
    expect(askedParts('Use `⟨q:inline-example⟩`.\n\n```\n⟨q:fence-example⟩\n```')).toEqual([]);
  });

  it('borrows the preceding question for a tag on its own line', () => {
    expect(askedParts('Should I send the draft now?\n⟨q:send-draft⟩')).toEqual([
      'Should I send the draft now? ⟨q:send-draft⟩',
    ]);
  });

  it('ends a part at its last tag on the line', () => {
    expect(askedParts('Should I use option A ⟨q:option-a⟩ or option B ⟨q:option-b⟩ after review?')).toEqual([
      'Should I use option A ⟨q:option-a⟩ or option B ⟨q:option-b⟩',
    ]);
  });

  it('drops quote and heading marks from tagged lines', () => {
    expect(askedParts('> Should I close the trial? ⟨q:close-trial⟩\n## Should I rename the panel? ⟨q:rename-panel⟩')).toEqual([
      'Should I close the trial? ⟨q:close-trial⟩',
      'Should I rename the panel? ⟨q:rename-panel⟩',
    ]);
  });
});

describe('T-242: what a text asks (whatItAsks), one answer for the window, the bell and the card', () => {
  const Q = '\u27e8q:pick-color\u27e9';
  it("the owner's case: the tagged line in the middle, not the files after it", () => {
    const text = ['Two mockups are ready.', '', `- Which colour should the buttons be? ${Q}`, '', '**Files**', '- a.png', '- b.png'].join('\n');
    expect(whatItAsks(text)).toBe(`Which colour should the buttons be? ${Q}`);
  });

  it('"Which one?" and the list of five under it (its own paragraph), the question line first', () => {
    const text = ['I made five.', '', 'Which one?', '', '- red', '- blue', '- green', '- black', '- white'].join('\n');
    expect(whatItAsks(text)).toBe('Which one?\n\n- red\n- blue\n- green\n- black\n- white');
  });

  it('a question followed by a fenced block with a blank line in it: the question and the block', () => {
    const text = ['Done.', '', 'Shall I apply this patch?', '```', 'a = 1', '', 'b = 2?', '```'].join('\n');
    expect(whatItAsks(text)).toBe('Shall I apply this patch?\n```\na = 1\n\nb = 2?\n```');
  });

  it('a tag alone on its line borrows the line above it', () => {
    expect(whatItAsks(`Ship it today?\n${Q}\n\nNotes follow.`)).toBe(`Ship it today? ${Q}`);
  });

  it('no question mark at all: the last paragraph', () => {
    expect(whatItAsks('Did the work.\n\nTell me the colour you want.')).toBe('Tell me the colour you want.');
  });

  it('a very long last paragraph is cut at its front by the caller (its end asks), a long list at its tail', () => {
    const long = `${'word '.repeat(100)}done.`;
    expect(whatItAsks(`Hi.\n\n${long}`)).toBe(long);
    const chars = (x: string) => x.length;
    const front = (line: string, max: number) => `\u2026${line.slice(1 - max)}`;
    expect(cutAsked(long, 20, chars, front)).toBe(`\u2026${long.slice(-19)}`);
    const list = whatItAsks(['Which one?', '- red', '- blue', '- green'].join('\n'));
    expect(cutAsked(list, 22, chars, front)).toBe('Which one?\n- red\n\u2026');
  });
  it('a tag with no words above it asks nothing readable: the next rule reads the text', () => {
    expect(whatItAsks(`${Q}\n\nWhich colour should it be?\n- red\n- blue`)).toBe('Which colour should it be?\n- red\n- blue');
    expect(whatItAsks(`${Q}\n\nDone.\n\nTell me the colour.`)).toBe('Tell me the colour.');
  });

  // The daemon reads this on every contacts republish while a Lead waits on a question, so one agent's
  // text must not hold it: a scan back from every tag-only line took 5-7 s on these 100 kB shapes. The
  // bound is loose on purpose (they take milliseconds now), so a busy PC does not fail it.
  it('stays linear on 100 kB of tag-only lines, with and without one line of words above', () => {
    const tagsOnly = `${'\u27e8q:ab\u27e9\n'.repeat(12_500)}`;
    const listed = `Pick one?\n${'- \u27e8q:ab\u27e9\n'.repeat(11_000)}`;
    for (const text of [tagsOnly, listed]) {
      const started = performance.now();
      askedParts(text);
      whatItAsks(text);
      expect(performance.now() - started).toBeLessThan(1_000);
    }
    expect(whatItAsks(listed).split('\n')[0]).toBe('- Pick one? \u27e8q:ab\u27e9');
  });
});

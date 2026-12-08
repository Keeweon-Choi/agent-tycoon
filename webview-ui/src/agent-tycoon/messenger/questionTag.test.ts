import { describe, expect, it } from 'vitest';

import { plainText } from '../../../../core/src/agent-tycoon/plainText.js';
import { askedParts, splitQuestionTags, stripQuestionTags, tagText } from '../../../../core/src/agent-tycoon/questionTag.js';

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

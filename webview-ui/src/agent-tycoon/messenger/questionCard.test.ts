// T-274: the question tag in the waiting-question quest card is the same chip as in a bubble.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, expect, it, vi } from 'vitest';

import { lastAssistant } from './gameMessenger.js';

// Static drawing: the stores are read once (some give no server snapshot).
vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  useSyncExternalStore: (_subscribe: unknown, get: () => unknown) => get(),
}));

let QuestionCard: typeof import('./PermissionCard.js').QuestionCard;

beforeAll(async () => {
  vi.stubGlobal('window', {
    location: { protocol: 'http:', host: 'localhost', search: '?agtyMock=1' },
    addEventListener: () => {},
    removeEventListener: () => {},
    matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
  });
  ({ QuestionCard } = await import('./PermissionCard.js'));
});

const card = (question: string, onQuestionTag?: (name: string) => void) =>
  renderToStaticMarkup(
    createElement(QuestionCard, { agentId: 1, name: 'Lead', question, arrival: 0, onAnswer: null, onQuestionTag }),
  );

it('draws the question tag in the quest card as the chip, with no raw tag left', () => {
  const out = card('Should I merge it? ⟨q:merge-order⟩', () => {});
  expect(out).toContain('data-testid="question-tag"');
  expect(out).toContain('data-tag="merge-order"');
  expect(out).not.toContain('⟨q:');
});

it('draws no chip for an untagged question or without a handler', () => {
  expect(card('Should I merge it?', () => {})).not.toContain('question-tag');
  expect(card('Should I merge it? ⟨q:merge-order⟩')).not.toContain('question-tag');
});

it('lastAssistant is the item the question card reads', () => {
  const items = [
    { id: 'a', kind: 'assistant' as const },
    { id: 'b', kind: 'assistant' as const },
    { id: 'c', kind: 'tool' as const },
  ];
  expect(lastAssistant(items)?.id).toBe('b');
  expect(lastAssistant(undefined)).toBeUndefined();
});

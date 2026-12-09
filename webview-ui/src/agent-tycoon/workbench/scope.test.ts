import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, beforeEach, expect, it, vi } from 'vitest';

import type { BoardTask } from '../../../../core/src/messages.js';
import { setLanguage } from '../../i18n/index.js';
import type { AgtyScope as AgtyScopeType } from '../officeStore.js';
import { scopeToProject } from './workbenchState.js';

// The board's modules read `window` when they load (the transport, the mock switch).
let AgtyScope: typeof AgtyScopeType;
let agtyHandleMessage: typeof import('../officeStore.js').agtyHandleMessage;
let agtyResetForTests: typeof import('../officeStore.js').agtyResetForTests;
let TaskBoardView: typeof import('../taskboard/TaskBoard.js').TaskBoardView;
beforeAll(async () => {
  vi.stubGlobal('window', {
    location: { search: '', host: 'localhost', protocol: 'http:' },
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  });
  ({ AgtyScope, agtyHandleMessage, agtyResetForTests } = await import('../officeStore.js'));
  ({ TaskBoardView } = await import('../taskboard/TaskBoard.js'));
});

beforeEach(() => {
  setLanguage('ko');
  agtyResetForTests();
});

const task = (id: string, project: string): BoardTask => ({
  id,
  project,
  title: `title-${id}`,
  // T-264: work in progress is this week's, the group the board shows first.
  status: 'doing',
  source: 'reported',
  createdAt: '2026-10-24T00:00:00.000Z',
  updatedAt: '2026-10-24T00:00:00.000Z',
  history: [],
});

/** No scope at all is the standalone 업무 window: no provider is rendered. */
const render = (scope: ReturnType<typeof scopeToProject> | null) => {
  const board = createElement(TaskBoardView, { now: 0 });
  return renderToStaticMarkup(
    scope ? createElement(AgtyScope.Provider, { value: scope }, board) : board,
  );
};

it('the standalone task board (no scope) shows every project; only the workbench narrows it', () => {
  agtyHandleMessage({
    type: 'taskBoard',
    tasks: [task('a1', 'alpha'), task('b1', 'beta'), task('a2', 'alpha-a')],
  });
  const all = render(null);
  for (const id of ['a1', 'b1', 'a2']) expect(all).toContain(`title-${id}`);
  const scoped = render(scopeToProject(['alpha', 'alpha-a']));
  expect(scoped).toContain('title-a1');
  expect(scoped).toContain('title-a2');
  expect(scoped).not.toContain('title-b1');
});

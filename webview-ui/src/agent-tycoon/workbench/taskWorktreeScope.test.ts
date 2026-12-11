import { expect, it } from 'vitest';

import { worktreeCandidates } from './taskWorktreeScope.js';

it('T-304: a Task with an assignee offers its worktree to that agent only', () => {
  const names = ['alpha', 'alpha-a', 'alpha-b'];
  expect(worktreeCandidates(names, undefined)).toEqual(names);
  expect(worktreeCandidates(names, 'alpha-a')).toEqual(['alpha-a']);
  // An assignee that is no longer one of the project's agents: nobody is offered (the form keeps its own "nobody" choice).
  expect(worktreeCandidates(names, 'gone')).toEqual([]);
});

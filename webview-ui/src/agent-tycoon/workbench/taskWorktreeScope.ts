import { createContext } from 'react';

import type { RepoWorktree } from '../../../../core/src/messages.js';

/** W2: what the Task tab gives its cards (TaskWorktree.tsx); null outside the 작업실. */
export interface TaskWorktreeScopeValue {
  project: string;
  /** The project's agents (its Lead first). */
  names: string[];
  worktrees: RepoWorktree[] | undefined;
  canAct: boolean;
  /** A repository write of this project is running. */
  busy: boolean;
}

export const TaskWorktreeScope = createContext<TaskWorktreeScopeValue | null>(null);

/** T-304: who the form offers a Task's worktree to. A Task with an assignee goes to that agent only
 *  (the server refuses every other name, T-297), so the others are not offered; none is left when the
 *  assignee is no longer one of the project's agents. */
export const worktreeCandidates = (names: string[], assignee: string | undefined): string[] =>
  assignee === undefined ? names : names.filter((n) => n === assignee);

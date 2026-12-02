import { afterEach, describe, expect, it, vi } from 'vitest';

import type { RunHistoryResult } from '../../../../core/src/messages.js';
import { askRunHistory, runHistoryCame, runHistoryState } from './runHistory.js';

const answer = (requestId: string, from: number, to: number): RunHistoryResult => ({
  type: 'runHistoryResult',
  requestId,
  from,
  to,
  jobs: [],
  codex: [],
  subagents: [],
});

afterEach(() => vi.unstubAllGlobals());

describe('runHistory request (T-228)', () => {
  it('a hidden document asks nothing, not even the first time; the ask is made once it is seen', () => {
    vi.stubGlobal('document', { hidden: true });
    askRunHistory(0, 10);
    // No request left: an answer to the id the ask would have used is not taken.
    runHistoryCame(answer('run-history-1', 0, 10));
    expect(runHistoryState()).toEqual({ from: 0, to: 10, result: null, failed: false });

    vi.stubGlobal('document', { hidden: false });
    askRunHistory(0, 10);
    runHistoryCame(answer('run-history-1', 0, 10));
    expect(runHistoryState()?.result?.requestId).toBe('run-history-1');
  });
});

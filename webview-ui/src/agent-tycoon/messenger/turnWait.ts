import { slashTextProblem } from '../../../../core/src/agent-tycoon/slashText.js';
import type { PendingSend } from './messengerStore.js';

/** T-226: what the waiting footer of line[i] may promise while its agent works, by the engine's own
 *  test: 'bound' when the agent takes typed input mid-turn (`midTurn`: its caps' attach 'pty', the
 *  engine reads the same caps) and no command of his is ahead of or is this one (the messenger's raw
 *  rule: `/` and one safe command line) and none is typed and unconfirmed (nothing goes in until that
 *  one is settled); 'end' otherwise. Behind a held message (open for editing) nothing: it waits for
 *  his decision. */
export function turnWaitOf(
  line: PendingSend[],
  i: number,
  midTurn: boolean,
): 'bound' | 'end' | undefined {
  const ahead = line.slice(0, i + 1);
  if (ahead.some((q, k) => k < i && q.held)) return undefined;
  const command = ahead.some(
    (q) => q.state === 'queued' && q.toRun === undefined && q.text.startsWith('/') && slashTextProblem(q.text) === null,
  );
  const unconfirmed = line.some((q) => q.state === 'queued' && q.typed);
  return midTurn && !command && !unconfirmed ? 'bound' : 'end';
}

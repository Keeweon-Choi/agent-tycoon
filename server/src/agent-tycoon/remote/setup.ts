import type { Step } from './direct.js';
import type { RemoteTestResult } from './setupTest.js';

type SetupFact = import('../../../../core/src/remoteSetupPlan.mjs', { with: { 'resolution-mode': 'import' } }).SetupFact;
type SetupKind = import('../../../../core/src/remoteSetupPlan.mjs', { with: { 'resolution-mode': 'import' } }).SetupKind;
type RemoteChoice = import('../../../../core/src/remoteSetupPlan.mjs', { with: { 'resolution-mode': 'import' } }).RemoteChoice;

export interface SetupOutcome {
  ok: boolean;
  steps: Step[];
  url?: string;
  connector?: 'local' | 'lan' | 'direct' | 'duckdns' | 'tailscale' | 'funnel' | 'tunnel';
  pending?: boolean;
  test?: RemoteTestResult;
  /** How far a running setup has got (the screen's bar): the step about to run, 1-based. */
  phase?: SetupPhase;
}

/** `kind` is the plan step's kind, or 'test' for the outside check; `total` counts that check too. */
export interface SetupPhase { kind: string; at: number; total: number }

type Action = (kind: SetupKind, choice: RemoteChoice) => Promise<{ ok: boolean; url?: string; connector?: SetupOutcome['connector']; steps?: Step[] }>;

/** Both the settings button and the installer use this ordered execution. */
export async function runRemoteSetup(
  facts: SetupFact,
  choice: RemoteChoice,
  action: Action,
  selfTest: (url: string, kind: SetupKind) => Promise<RemoteTestResult>,
  onStep: (step: Step) => void = () => undefined,
  onPhase: (phase: SetupPhase) => void = () => undefined,
): Promise<SetupOutcome> {
  const { remoteSetupPlan } = await import('../../../../core/src/remoteSetupPlan.mjs');
  const steps: Step[] = [];
  const add = (step: Step) => { steps.push(step); onStep(step); };
  const plan = remoteSetupPlan(facts, choice);
  const total = plan.length + 1;
  for (const [index, step] of plan.entries()) {
    if (step.guide || step.suggest) {
      add({ ok: false, text: step.text, guide: step.guide, actions: step.actions, suggest: step.suggest, ...(step.admin ? { admin: step.admin } : {}), ...(step.confirm ? { confirm: true } : {}) });
      // A step the person confirms by hand is not re-checked on a timer: nothing could read its result.
      return { ok: false, pending: !step.suggest && !step.confirm, steps };
    }
    onPhase({ kind: step.kind, at: index + 1, total });
    let result: Awaited<ReturnType<Action>>;
    try { result = await action(step.kind, choice); }
    catch (error) { result = { ok: false, steps: [{ ok: false, text: (error as Error).message }] }; }
    for (const line of result.steps ?? [{ ok: result.ok, text: step.text }]) add(line);
    if (step.kind === 'switch') return { ok: result.ok, steps, connector: result.connector };
    if (!result.ok || !result.url) continue;
    onPhase({ kind: 'test', at: total, total });
    const test = await selfTest(result.url, step.kind);
    for (const line of test.steps) add(line);
    if (test.ok) return { ok: true, steps, url: result.url, connector: result.connector, test };
  }
  return { ok: false, steps };
}

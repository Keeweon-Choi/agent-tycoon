/**
 * T-212: the 현황판's 요약, pure. On top one sentence, a fixed template picked by the first rule that
 * applies (the owner waited for, a blocked issue, a run failed within the hour, somebody works, everyone
 * rests), with what goes on now as a quieter second; below, one row per project, its Lead's and Workers'
 * facts folded into it. Every figure is a count of records the page holds: nothing is guessed from silence.
 */
import type { BoardTask } from '../../../../core/src/messages.js';
import type { TranslationKey } from '../../i18n/index.js';
import type { WaitReason } from '../waiting.js';
import { RUN_CHIPS, type RunKind } from './runsModel.js';
import type { RowState } from './statusTree.js';

export interface OfficeFacts {
  /** Questions and permissions waiting on the owner. */
  waiting: number;
  blocked: number;
  /** Runs that failed within the hour the 타임라인 shows. */
  failed: number;
  /** Named agents at work, Leads and Workers (agentsAtWork). */
  working: number;
  /** Runs going, as the 실행 tab counts them (runsModel.runningCount). */
  running: number;
}

export type SayRank = 'owner' | 'blocked' | 'failed' | 'working' | 'rest';
/** A template and the count it is filled with. */
export interface SayLine {
  key: TranslationKey;
  count: number;
}
export interface Headline {
  rank: SayRank;
  /** The large sentence. */
  top: SayLine;
  /** The quieter ones after it: what goes on now. */
  rest: SayLine[];
}

/** Who works and what runs; nothing when neither (a sentence about rest beside a wait would be untrue). */
function nowLines(f: OfficeFacts): SayLine[] {
  const runs: SayLine = f.running > 0 ? { key: 'summary.say.runs', count: f.running } : { key: 'timeline.say.idle', count: 0 };
  if (f.working > 0) return [{ key: 'summary.say.working', count: f.working }, runs];
  return f.running > 0 ? [runs] : [];
}

export function headline(f: OfficeFacts): Headline {
  const now = nowLines(f);
  const first: [SayRank, number, TranslationKey][] = [
    ['owner', f.waiting, 'summary.say.owner'],
    ['blocked', f.blocked, 'summary.say.blocked'],
    ['failed', f.failed, 'summary.say.failed'],
  ];
  for (const [rank, count, key] of first) if (count > 0) return { rank, top: { key, count }, rest: now };
  if (now.length) return { rank: 'working', top: now[0], rest: now.slice(1) };
  return { rank: 'rest', top: { key: 'summary.say.rest', count: 0 }, rest: [] };
}

/** The agents at work: every named agent whose character works, Leads and Workers alike, so a Worker at
 *  work under a resting Lead is not "everyone rests" above a row that says working. Sub-agents are runs. */
export const agentsAtWork = (members: readonly { state: RowState }[]): number => members.filter((m) => m.state === 'working').length;

// ── One row per project ──────────────────────────────────────

export type ProjectState = 'permission' | 'question' | 'working' | 'idle' | 'off';
const STATE_ORDER: Record<ProjectState, number> = { permission: 0, question: 0, working: 1, idle: 2, off: 3 };

export interface ProjectRow {
  name: string;
  state: ProjectState;
  /** Its issue in progress last changed, and how many more there are. */
  issue: { id: string; title: string; project: string } | null;
  more: number;
  /** What runs for it now, by the 실행 tab's kinds, zero left out. */
  moving: { kind: RunKind; count: number }[];
  blocked: number;
  /** A resting or off project's last recorded message (ms), when the page holds one. */
  lastAt: number | null;
}

export interface RowsInput {
  /** The projects (their Leads' names) in the rooms' order. */
  projects: readonly string[];
  /** Every agent of the office, Leads and Workers: its state as its character shows it and its wait. */
  members: readonly { name: string; state: RowState; wait: WaitReason | null }[];
  /** The project an agent, an issue's or a run's project name belongs to (a Worker's is its Lead's). */
  projectOf: (name: string) => string;
  tasks: readonly Pick<BoardTask, 'id' | 'title' | 'project' | 'status' | 'updatedAt'>[];
  /** The runs going now. */
  live: readonly { project: string | null; kind: RunKind }[];
  /** Each Lead's last message in its conversation (ms). */
  lastAt: ReadonlyMap<string, number>;
}

function stateOf(members: RowsInput['members'], lead: string): ProjectState {
  if (members.some((m) => m.wait === 'permission')) return 'permission';
  if (members.some((m) => m.wait === 'question')) return 'question';
  if (members.some((m) => m.state === 'working')) return 'working';
  return members.find((m) => m.name === lead)?.state === 'off' ? 'off' : 'idle';
}

/** The rows: the waited-for first, then the working, the resting, the off; the rooms' order within each. */
export function projectRows(o: RowsInput): ProjectRow[] {
  const rows = o.projects.map((name): ProjectRow => {
    const state = stateOf(o.members.filter((m) => o.projectOf(m.name) === name), name);
    const mine = o.tasks.filter((x) => o.projectOf(x.project) === name);
    const doing = mine
      .filter((x) => x.status === 'doing')
      .sort((a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0));
    const live = o.live.filter((r) => r.project !== null && o.projectOf(r.project) === name);
    return {
      name,
      state,
      issue: doing[0] ? { id: doing[0].id, title: doing[0].title, project: doing[0].project } : null,
      more: Math.max(0, doing.length - 1),
      moving: RUN_CHIPS.flatMap((kind) => {
        const count = live.filter((r) => r.kind === kind).length;
        return kind !== 'all' && count > 0 ? [{ kind, count }] : [];
      }),
      blocked: mine.filter((x) => x.status === 'blocked').length,
      lastAt: state === 'idle' || state === 'off' ? (o.lastAt.get(name) ?? null) : null,
    };
  });
  // Array.prototype.sort is stable: the rooms' order stays within a state.
  return rows.sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state]);
}

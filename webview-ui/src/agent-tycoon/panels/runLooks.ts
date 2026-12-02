/** T-213: a run's faces and model as its row draws them, for the 실행 tab and the 프로젝트 tab's 지금 움직이는 것. */
import type { AgentAppearance } from '../../components/AgentCard.js';
import { lookByName } from '../characters/looks.js';
import { useGameLooks } from '../game/gameLooks.js';
import { modelBadge, modelName } from '../modelBadges.js';
import { useAgtyStore, virtualAgentId } from '../officeStore.js';
import type { RunItem } from './runsModel.js';

/** A run's faces (its tile and its runner) and its model as a row shows them (the 실행 tab, the 프로젝트 tab). */
export function useRunLooks() {
  const full = useAgtyStore();
  const looks = useGameLooks();
  // The runner of a job is the owner of its project's room; a sub-agent runs as itself; Codex rides a terminal tile.
  const lookOf = (item: RunItem): { face: AgentAppearance | null; runner: AgentAppearance | null } => {
    const s = item.source;
    if (s.kind === 'subagent' && s.run.employeeId) {
      const look = lookByName(`emp:${s.run.employeeId}`, full.characterPresets);
      return { face: look, runner: look };
    }
    if (item.kind !== 'job' || !item.project) return { face: null, runner: null };
    const owner = full.officeSnapshot?.orchestrators.find((o) => o.name === item.project);
    const id = owner ? (owner.agentId ?? virtualAgentId(`orch:${owner.name}`)) : null;
    return { face: null, runner: id !== null ? (looks?.getAppearance(id) ?? null) : null };
  };
  const modelOf = (item: RunItem) => {
    const m = item.source.kind === 'codex' ? item.source.task.model : null;
    return m ? (modelName(modelBadge(m), m) ?? m) : null;
  };
  return { lookOf, modelOf };
}


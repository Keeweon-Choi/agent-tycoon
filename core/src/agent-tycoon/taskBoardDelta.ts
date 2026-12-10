/**
 * T-299: what one change of the Task store did to the board, so a change sends the Tasks that
 * changed and not the whole board (`taskBoardDelta`). One source for the daemon, which makes the
 * delta, and the webview, which applies it.
 */

export interface BoardDelta<T> {
  /** The Tasks that are new or changed, in the board's order. */
  tasks: T[];
  /** The ids that left the board. */
  gone?: string[];
}

/**
 * The delta from `prev` to `next`, or null when applying it to `prev` would not give `next`
 * item for item: a Task that stays must keep its place among the others that stay, and new ones
 * come after all of them (an id twice in either list is null too). A Task counts as changed when
 * `next` holds another object for its id (the store replaces a changed Task and keeps the
 * others). Linear in the number of Tasks.
 */
export function boardDelta<T extends { id: string }>(prev: readonly T[], next: readonly T[]): Required<BoardDelta<T>> | null {
  const before = new Map<string, T>();
  for (const t of prev) {
    if (before.has(t.id)) return null;
    before.set(t.id, t);
  }
  const after = new Set<string>();
  for (const t of next) {
    if (after.has(t.id)) return null;
    after.add(t.id);
  }
  const stay = prev.filter((t) => after.has(t.id));
  const tasks: T[] = [];
  let k = 0;
  let added = false;
  for (const t of next) {
    const old = before.get(t.id);
    if (!old) {
      added = true;
      tasks.push(t);
      continue;
    }
    if (added || stay[k++].id !== t.id) return null;
    if (old !== t) tasks.push(t);
  }
  return { tasks, gone: prev.filter((t) => !after.has(t.id)).map((t) => t.id) };
}

/** `tasks` with `delta` applied: without the `gone` ids, each Task of the delta in the place of
 *  the one with its id, an unknown id appended in the delta's order. Linear. */
export function applyBoardDelta<T extends { id: string }>(tasks: readonly T[], delta: BoardDelta<T>): T[] {
  const gone = new Set(delta.gone ?? []);
  const fresh = new Map(delta.tasks.map((t) => [t.id, t]));
  const out: T[] = [];
  for (const t of tasks) {
    if (gone.has(t.id)) continue;
    const n = fresh.get(t.id);
    out.push(n ?? t);
    fresh.delete(t.id);
  }
  for (const t of fresh.values()) out.push(t);
  return out;
}

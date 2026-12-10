/**
 * T-299: the board delta (core/src/agent-tycoon/taskBoardDelta.ts). Whenever boardDelta gives a
 * delta, applying it to the old board gives the new one item for item; whenever it cannot, null.
 */
import { describe, expect, it } from 'vitest';

import { applyBoardDelta, boardDelta } from '../../../core/src/agent-tycoon/taskBoardDelta.js';

type T = { id: string; status: string; n: number };

/** mulberry32: the same steps on every run. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('boardDelta / applyBoardDelta', () => {
  it('a delta applied to the old board is the new one, a reorder is null (seeded random steps)', () => {
    const rand = rng(299);
    const pick = (n: number) => Math.floor(rand() * n);
    let board: T[] = [];
    let seq = 0;
    let reorders = 0;
    let deltas = 0;
    for (let step = 0; step < 600; step++) {
      const prev = board;
      const next = [...prev];
      const kind = pick(20);
      let reorder = false;
      if (kind < 6 || !next.length) {
        for (let i = 1 + pick(3); i > 0; i--) next.push({ id: `T-${++seq}`, status: 'todo', n: 0 });
      } else if (kind < 13) {
        for (let i = 1 + pick(3); i > 0; i--) {
          const j = pick(next.length);
          next[j] = { ...next[j], status: rand() < 0.4 ? 'done' : 'doing', n: next[j].n + 1 };
        }
      } else if (kind < 15) {
        next.splice(pick(next.length), 1);
      } else if (kind < 18) {
        // The store's archive: the oldest done ones leave, maybe with a change and an add.
        const done = next.filter((t) => t.status === 'done').slice(0, 1 + pick(3));
        const kept = next.filter((t) => !done.includes(t));
        if (kept.length) {
          const j = pick(kept.length);
          kept[j] = { ...kept[j], n: -1 };
        }
        if (rand() < 0.5) kept.push({ id: `T-${++seq}`, status: 'todo', n: 0 });
        next.splice(0, next.length, ...kept);
      } else if (next.length > 1) {
        const i = pick(next.length - 1);
        [next[i], next[i + 1]] = [next[i + 1], next[i]];
        reorder = true;
      }
      const d = boardDelta(prev, next);
      if (reorder) {
        expect(d).toBeNull();
        reorders++;
      } else {
        expect(d).not.toBeNull();
        const out = applyBoardDelta(prev, d!);
        expect(out.length).toBe(next.length);
        out.forEach((t, i) => expect(t).toBe(next[i]));
        expect(d!.tasks.every((t) => !prev.includes(t))).toBe(true);
        deltas++;
      }
      board = next;
    }
    expect(reorders).toBeGreaterThan(10);
    expect(deltas).toBeGreaterThan(300);
  });

  it('a new Task before one that stays, or an id twice, is null', () => {
    const a = { id: 'a' };
    const b = { id: 'b' };
    expect(boardDelta([a], [b, a])).toBeNull();
    expect(boardDelta([a, a], [a])).toBeNull();
    expect(boardDelta([a], [a, { id: 'a' }])).toBeNull();
    expect(boardDelta([a], [a])).toEqual({ tasks: [], gone: [] });
  });

  it('5,000 Tasks with one changed: both well under 50 ms', () => {
    const prev = Array.from({ length: 5000 }, (_, i) => ({ id: `T-${i}`, status: 'todo', n: 0 }));
    const next = [...prev];
    next[2500] = { ...next[2500], n: 1 };
    const t0 = performance.now();
    const d = boardDelta(prev, next)!;
    const t1 = performance.now();
    const out = applyBoardDelta(prev, d);
    const t2 = performance.now();
    expect(d.tasks).toEqual([next[2500]]);
    expect(out[2500]).toBe(next[2500]);
    expect(t1 - t0).toBeLessThan(50);
    expect(t2 - t1).toBeLessThan(50);
  });
});

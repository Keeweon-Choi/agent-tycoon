import { describe, expect, it } from 'vitest';

import {
  DREAM_QUEUE_MAX,
  DREAM_REST_GAP_SEC,
  DREAM_SEC,
  DREAM_WAIT_MAX_SEC,
} from '../../constants.js';
import type { Character } from '../../office/types.js';
import { Director, type FxAction, type FxFactory, type FxWorld } from '../director/director.js';
import { DreamQueue } from './queue.js';

const DT = 0.05;
const OPEN = DREAM_SEC.enter + DREAM_SEC.lead;

/** A director whose moments last `sec` seconds (a coffee break settles after `settle`), a queue
 *  wired to it, and a clock; `run` steps both as the page would (the bubble ticks only while it shows). */
function setup(sec = 3, settle = Infinity) {
  let now = 0;
  const made: string[] = [];
  const make: FxFactory = (req) => {
    made.push(req.kind);
    let t = 0;
    const action: FxAction & { settled: boolean } = {
      moving: true,
      settled: false,
      step: (dt) => {
        t += dt;
        action.settled = t >= settle;
        return t < sec;
      },
      skip: () => {},
      draw: () => {},
    };
    return action;
  };
  const d = new Director(() => false, make);
  const env = { away: true, showable: true };
  const q = new DreamQueue({
    away: () => env.away,
    place: () => (env.showable ? {} : null),
    active: (id) => d.active(id),
    playing: (id) => d.playing(id),
    now: () => now,
  });
  d.gate = q.gate;
  const w: FxWorld = { characters: new Map([1, 2, 3, 4].map((id) => [id, { id } as Character])) };
  const phases: string[] = [];
  q.subscribe(() => {
    const s = q.show();
    phases.push(s ? `${s.id}:${s.phase}` : 'idle');
  });
  const run = (secs: number, ticks = true) => {
    for (let i = 0; i < Math.round(secs / DT); i++) {
      now += DT;
      d.step(w, DT);
      if (ticks && q.show()) q.tick(DT);
    }
  };
  return { d, q, env, made, phases, run, w, at: () => now };
}

describe('the dream queue (T-255)', () => {
  it('the office in view: the gate says yes at once and keeps nothing', () => {
    const s = setup();
    s.env.away = false;
    s.d.play(1, { kind: 'levelUpA', count: 2 });
    s.run(DT);
    expect(s.made).toEqual(['levelUpA']);
    expect(s.q.show()).toBeNull();
    expect(s.phases).toEqual([]);
  });

  it('no room for a bubble (or the character is not drawn), or no bubble wanted: it plays at once', () => {
    const s = setup();
    s.env.showable = false;
    s.d.play(1, { kind: 'levelUpA' });
    s.run(DT);
    expect(s.made).toEqual(['levelUpA']);
    expect(s.q.show()).toBeNull();
  });

  it('an inherit never gets a bubble', () => {
    const s = setup();
    s.d.play(1, { kind: 'inherit', count: 2 });
    s.run(DT);
    expect(s.made).toEqual(['inherit']);
    expect(s.q.show()).toBeNull();
  });

  it('away: the moment waits for the bubble to open, plays in it, and the bubble leaves after it', () => {
    const s = setup(3);
    s.d.play(1, { kind: 'levelUpA', count: 2 });
    s.run(OPEN - 0.1);
    expect(s.made).toEqual([]); // not before the bubble is open
    expect(s.q.show()?.phase).toBe('lead');
    s.run(0.3);
    expect(s.made).toEqual(['levelUpA']);
    expect(s.q.show()?.phase).toBe('play');
    s.run(3 + DREAM_SEC.hold + DREAM_SEC.exit + 0.2);
    expect(s.q.show()).toBeNull();
    expect(s.phases).toEqual(['1:enter', '1:lead', '1:play', '1:hold', '1:exit', 'idle']);
  });

  it('a second level-up waits and opens its bubble after the first has left', () => {
    const s = setup(3);
    s.d.play(1, { kind: 'levelUpA', count: 2 });
    s.run(DT);
    s.d.play(2, { kind: 'rebirthR2', count: 1 });
    s.run(OPEN + 3 + DREAM_SEC.hold + DREAM_SEC.exit);
    expect(s.made).toEqual(['levelUpA']); // 2 still waits for its own bubble
    s.run(OPEN + 0.2);
    expect(s.made).toEqual(['levelUpA', 'rebirthR2']);
    expect(s.phases.filter((p) => p.endsWith('enter'))).toEqual(['1:enter', '2:enter']);
  });

  it('one that waits too long, or past the queue, plays unseen as without a bubble', () => {
    const s = setup(60); // the first moment outlasts every wait
    s.d.play(1, { kind: 'levelUpA' });
    s.run(DT);
    for (let id = 2; id <= 2 + DREAM_QUEUE_MAX; id++) s.d.play(id, { kind: 'levelUpB' });
    s.run(DT);
    expect(s.made).toEqual(['levelUpB']); // the one past the queue
    s.run(DREAM_WAIT_MAX_SEC + 0.2);
    expect(s.made).toEqual(['levelUpB', 'levelUpA', 'levelUpB', 'levelUpB']);
  });

  it('a rest never waits, a level-up cuts a rest bubble short, and one rest bubble per gap', () => {
    const s = setup(30, 10);
    s.d.play(1, { kind: 'levelUpA' });
    s.run(DT);
    s.d.play(2, { kind: 'coffee' }); // a bubble shows: the rest plays at once, unseen
    s.run(DT);
    expect(s.made).toEqual(['coffee']);
    s.run(40); // let both end (the level-up after DREAM_SHOW_MAX_SEC at the latest)
    expect(s.q.show()).toBeNull();

    s.d.play(3, { kind: 'coffee' });
    s.run(OPEN + 1);
    expect(s.q.show()).toMatchObject({ id: 3, kind: 'rest', phase: 'play' });
    s.d.play(4, { kind: 'levelUpC' });
    s.run(DT);
    expect(s.q.show()?.phase).toBe('hold'); // cut short
    s.run(DREAM_SEC.hold + DREAM_SEC.exit + OPEN + 0.2);
    expect(s.q.show()).toMatchObject({ id: 4, kind: 'levelUp', phase: 'play' });
    s.run(40);

    s.d.play(3, { kind: 'coffee' }); // within DREAM_REST_GAP_SEC of the last rest bubble
    s.run(DT);
    expect(s.q.show()).toBeNull();
    expect(s.made.at(-1)).toBe('coffee');
    expect(s.at()).toBeLessThan(DREAM_REST_GAP_SEC);
  });

  it("a rest's bubble leaves once its +1 has shown, not after the walk back", () => {
    const s = setup(30, 5);
    s.d.play(1, { kind: 'coffee' });
    s.run(OPEN + 5 + DREAM_SEC.hold + DREAM_SEC.exit + 0.3);
    expect(s.q.show()).toBeNull();
    expect(s.d.active(1)).not.toBeNull(); // the break goes on in the office
  });

  it('a character that left, or one the owner turns back to the office for, closes the bubble', () => {
    const s = setup(3);
    s.d.play(1, { kind: 'levelUpA' });
    s.run(0.3);
    s.d.skip(s.w, 1); // a tap before it played
    s.run(DREAM_SEC.exit + 0.1);
    expect(s.q.show()).toBeNull();
    s.d.play(2, { kind: 'levelUpA' });
    s.run(0.3);
    s.env.away = false;
    s.run(2 * DT);
    expect(s.made).toEqual(['levelUpA']); // it plays in the office from the next frame
    expect(s.q.show()?.phase).toBe('exit');
  });

  it('never holds a moment for ever: with no bubble ticking, it plays within the ceiling', () => {
    const s = setup(3);
    s.d.play(1, { kind: 'rebirthR1' });
    s.run(DT); // the bubble opens ...
    expect(s.q.show()?.phase).toBe('enter');
    s.run(OPEN + DREAM_WAIT_MAX_SEC - DT, false); // ... and its frames never come (its component died)
    expect(s.made).toEqual([]);
    s.run(0.2, false);
    expect(s.made).toEqual(['rebirthR1']);
  });

  describe('skip (T-257, a press on the bubble)', () => {
    it('pops a bubble in enter, lead, play or hold, and does nothing in exit or with none showing', () => {
      const none = setup();
      none.q.skip();
      expect(none.q.show()).toBeNull();
      const at = { enter: DT, lead: DREAM_SEC.enter + 0.1, play: OPEN + 0.1, hold: OPEN + 1.2 } as const;
      for (const [phase, secs] of Object.entries(at)) {
        const s = setup(1);
        s.d.play(1, { kind: 'levelUpA' });
        s.run(secs);
        expect(s.q.show()?.phase).toBe(phase);
        s.q.skip();
        expect(s.q.show()?.phase).toBe('exit');
        const t = s.q.show()?.t;
        s.q.skip(); // in exit: nothing
        expect(s.q.show()?.phase).toBe('exit');
        expect(s.q.show()?.t).toBe(t);
      }
    });

    it('before the gate said yes: the moment plays at once, no more held', () => {
      const s = setup(3);
      s.d.play(1, { kind: 'levelUpA' });
      s.run(0.5);
      expect(s.made).toEqual([]);
      expect(s.q.show()?.phase).toBe('enter');
      s.q.skip();
      s.run(DT);
      expect(s.made).toEqual(['levelUpA']);
      expect(s.q.show()?.phase).toBe('exit');
    });

    it('the moment goes on while the bubble leaves, and a waiting request opens next', () => {
      const s = setup(3);
      s.d.play(1, { kind: 'levelUpA' });
      s.run(DT);
      s.d.play(2, { kind: 'rebirthR2' });
      s.run(OPEN + 0.2);
      expect(s.made).toEqual(['levelUpA']);
      s.q.skip();
      s.run(DREAM_SEC.exit + 0.2);
      expect(s.made).toEqual(['levelUpA']);
      expect(s.q.show()?.id).toBe(2); // its bubble opened, its moment waits for it
      expect(s.q.show()?.phase).toBe('enter');
      s.run(OPEN + 0.2);
      expect(s.made).toEqual(['levelUpA', 'rebirthR2']);
    });
  });
});

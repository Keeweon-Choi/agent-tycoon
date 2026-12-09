/**
 * T-255: the dream bubble's lifecycle, DOM-free (the Node runner tests it). While the owner looks
 * at something other than the office, a level-up, a rebirth or a rest of a character is held at the
 * director's gate until a bubble has opened, plays in it, and the bubble leaves after it.
 *
 *   wait -> enter -> lead -> play (until the moment is over) -> hold -> exit -> idle
 *
 * The gate says yes from `lead`'s end. One bubble at a time: level-ups and rebirths wait in order
 * (at most DREAM_QUEUE_MAX, at most DREAM_WAIT_MAX_SEC each), a rest never waits and is cut short
 * by a level-up or rebirth, and at most one rest bubble shows per DREAM_REST_GAP_SEC. Whatever its
 * state, a request is let through within its ceiling: a bug here never holds a moment for ever.
 */
import {
  DREAM_QUEUE_MAX,
  DREAM_REST_GAP_SEC,
  DREAM_SEC,
  DREAM_SHOW_MAX_SEC,
  DREAM_WAIT_MAX_SEC,
} from '../../constants.js';
import type { FxAction, FxKind, FxRequest } from '../director/director.js';

export type DreamKind = 'levelUp' | 'rebirth' | 'rest';
export type DreamPhase = 'enter' | 'lead' | 'play' | 'hold' | 'exit';

/** The bubble showing now; `place` is where the page put it (DreamEnv.place). */
export interface DreamShow<P = unknown> {
  /** Counts the bubbles opened (a new one is a new picture). */
  n: number;
  id: number;
  place: P;
  req: FxRequest;
  kind: DreamKind;
  phase: DreamPhase;
  /** Seconds in this phase, and since it opened. */
  t: number;
  age: number;
}

/** What the queue asks of the page (the app's wiring; a fake in tests). */
export interface DreamEnv<P> {
  /** The owner looks at something other than the office, and the bubble is wanted. */
  away(): boolean;
  /** Where a bubble of character `id` goes, or null: none now (not drawn, no room). Asked once,
   *  when it would open. */
  place(id: number, kind: DreamKind): P | null;
  /** The director: the moment playing on `id`, and whether `id` has any queued. */
  active(id: number): FxAction | null;
  playing(id: number): boolean;
  /** A clock in seconds. */
  now(): number;
}

/** Which bubble a moment gets; null: none (계승). */
export function dreamKind(kind: FxKind): DreamKind | null {
  if (kind === 'coffee') return 'rest';
  if (kind.startsWith('levelUp')) return 'levelUp';
  if (kind.startsWith('rebirth')) return 'rebirth';
  return null;
}

const NEXT: Record<DreamPhase, DreamPhase | null> = {
  enter: 'lead',
  lead: 'play',
  play: 'hold',
  hold: 'exit',
  exit: null,
};
const released = (phase: DreamPhase) => phase === 'play' || phase === 'hold' || phase === 'exit';
/** The longest a request can wait at the gate, whatever happens. */
const CEILING_SEC = DREAM_SEC.enter + DREAM_SEC.lead + DREAM_WAIT_MAX_SEC;

interface Waiting {
  id: number;
  req: FxRequest;
  since: number;
}

export class DreamQueue<P = unknown> {
  private cur: (DreamShow<P> & { since: number; seen: FxAction | null }) | null = null;
  private readonly waiting: Waiting[] = [];
  private lastRest = -Infinity;
  private opened = 0;
  private readonly listeners = new Set<() => void>();
  private readonly env: DreamEnv<P>;

  constructor(env: DreamEnv<P>) {
    this.env = env;
  }

  /** The bubble showing now, or null (the component renders nothing). */
  show(): DreamShow<P> | null {
    return this.cur;
  }

  /** Runs `fn` when a bubble opens, changes phase or leaves; returns the unsubscribe. */
  readonly subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };

  /** The director's gate: may request `req` of character `id` become a moment now? */
  readonly gate = (id: number, req: FxRequest): boolean => {
    const now = this.env.now();
    const cur = this.cur;
    if (cur?.req === req) return released(cur.phase) || now - cur.since > CEILING_SEC;
    const kind = dreamKind(req.kind);
    if (!kind) return true;
    const w = this.waiting.findIndex((e) => e.req === req);
    if (w >= 0) {
      if (now - this.waiting[w].since > DREAM_WAIT_MAX_SEC) {
        this.waiting.splice(w, 1);
        return true;
      }
      if (cur) return false;
      this.waiting.splice(w, 1); // its turn: asked again as new
    }
    if (!this.env.away()) return true;
    if (kind === 'rest' && (cur || now - this.lastRest < DREAM_REST_GAP_SEC)) return true;
    if (cur) {
      if (this.waiting.length >= DREAM_QUEUE_MAX) return true;
      this.waiting.push({ id, req, since: now });
      if (cur.kind === 'rest' && cur.phase === 'play') this.to('hold');
      return false;
    }
    const place = this.env.place(id, kind);
    if (place === null) return true;
    if (kind === 'rest') this.lastRest = now;
    this.cur = { n: ++this.opened, id, place, req, kind, phase: 'enter', t: 0, age: 0, since: now, seen: null };
    this.emit();
    return false;
  };

  /** The bubble's own frame (only while one shows): `dt` seconds passed. */
  tick(dt: number): void {
    const cur = this.cur;
    if (!cur) return;
    cur.t += dt;
    cur.age += dt;
    for (let i = this.waiting.length - 1; i >= 0; i--)
      if (!this.env.playing(this.waiting[i].id)) this.waiting.splice(i, 1);
    const env = this.env;
    if (cur.phase === 'enter' || cur.phase === 'lead') {
      // tapped away, gone, or the owner looks at the office again: it plays there, unseen here
      if (!env.playing(cur.id) || !env.away()) return this.to('exit');
      if (cur.t >= DREAM_SEC[cur.phase]) this.to(NEXT[cur.phase]!);
      return;
    }
    if (cur.phase === 'play') {
      const a = env.active(cur.id);
      if (a && !cur.seen) cur.seen = a;
      const over =
        (cur.seen ? a !== cur.seen || cur.seen.settled === true : !env.playing(cur.id)) ||
        !env.away() ||
        cur.age >= DREAM_SHOW_MAX_SEC;
      if (over) this.to('hold');
      return;
    }
    if (cur.t < DREAM_SEC[cur.phase]) return;
    const next = NEXT[cur.phase];
    if (next) return this.to(next);
    this.cur = null;
    this.emit();
  }

  /**
   * T-257: a press on the bubble pops it at once (enter, lead, play, hold; nothing in exit or with
   * none showing). The moment goes on in the office; `exit` is a phase the gate lets through, so a
   * skipped bubble never holds one, and a waiting request opens when it is gone.
   */
  readonly skip = (): void => {
    if (this.cur && this.cur.phase !== 'exit') this.to('exit');
  };

  private to(phase: DreamPhase): void {
    const cur = this.cur!;
    cur.phase = phase;
    cur.t = 0;
    this.emit();
  }

  private emit(): void {
    for (const fn of this.listeners) fn();
  }
}
